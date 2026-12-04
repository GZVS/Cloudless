"""FastAPI routes and local inference for Cloudless."""
import json
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .storage import ChatStore, data_directory

STATIC = Path(__file__).with_name("static")
OLLAMA_URL = "http://127.0.0.1:11434"
MODEL_CATALOG = (
    {"id": "phi4-mini:latest", "name": "Phi-4 Mini", "description": "Everyday questions and writing", "size": "2.5 GB", "kind": "Text"},
    {"id": "phi4:latest", "name": "Phi-4", "description": "Larger general-purpose model", "size": "9.1 GB", "kind": "Text"},
    {"id": "phi4-mini-reasoning:latest", "name": "Phi-4 Mini Reasoning", "description": "Compact step-by-step reasoning", "size": "3.2 GB", "kind": "Reasoning"},
    {"id": "phi4-reasoning:latest", "name": "Phi-4 Reasoning", "description": "Complex math and logic", "size": "11 GB", "kind": "Reasoning"},
    {"id": "phi4-reasoning:plus", "name": "Phi-4 Reasoning Plus", "description": "Extended reasoning", "size": "11 GB", "kind": "Reasoning"},
)
ALLOWED_MODELS = {model["id"] for model in MODEL_CATALOG}
DEFAULT_MODEL = MODEL_CATALOG[0]["id"]
OFFLINE = "Cloudless couldn’t reach Ollama. Start Ollama and try again."


class GenerateRequest(BaseModel):
    model: str
    prompt: str = Field(min_length=1, max_length=16000)
    chat_id: Optional[str] = Field(default=None, pattern=r"^[0-9a-f]{32}$")


class DownloadRequest(BaseModel):
    model: str


def event(kind, **fields):
    return json.dumps({"type": kind, **fields}, ensure_ascii=False) + "\n"


def stream(body):
    return StreamingResponse(
        body, media_type="application/x-ndjson",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


def ensure_supported(model):
    if model not in ALLOWED_MODELS:
        raise HTTPException(422, "Choose a Phi-4 model from the library.")


async def installed_models(client):
    response = await client.get("/api/tags", timeout=3)
    response.raise_for_status()
    names = set()
    for model in response.json()["models"]:
        name = model.get("name") or model.get("model")
        if isinstance(name, str) and not model.get("remote_host") and not model.get("remote_model"):
            names.add(name if ":" in name else name + ":latest")
    return names


def create_app(database_path=None, ollama_transport=None):
    store = ChatStore(database_path or data_directory() / "cloudless.sqlite3")
    active_chats = set()
    downloads = set()

    @asynccontextmanager
    async def lifespan(app):
        store.initialize()
        async with httpx.AsyncClient(
            base_url=OLLAMA_URL, timeout=httpx.Timeout(300, connect=3),
            trust_env=False, transport=ollama_transport,
        ) as client:
            app.state.ollama = client
            yield

    app = FastAPI(title="Cloudless", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])
    app.mount("/static", StaticFiles(directory=STATIC), name="static")

    @app.middleware("http")
    async def local_requests(request: Request, call_next):
        if request.method in {"POST", "DELETE"}:
            origin = request.headers.get("origin")
            expected_origin = "http://" + request.headers.get("host", "")
            if origin and origin != expected_origin:
                return JSONResponse({"detail": "Open this action from the Cloudless tab."}, status_code=403)
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; style-src 'self'; script-src 'self'; "
            "img-src 'self'; connect-src 'self'; frame-ancestors 'none'; "
            "base-uri 'none'; form-action 'self'; object-src 'none'"
        )
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/")
    async def index():
        return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})

    @app.get("/api/models")
    async def models():
        online = True
        try:
            found = await installed_models(app.state.ollama)
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            found = set()
            online = False
        return {
            "online": online,
            "default": DEFAULT_MODEL,
            "models": [{**model, "installed": model["id"] in found} for model in MODEL_CATALOG],
        }

    @app.get("/api/chats")
    def chats():
        return store.list_chats()

    @app.get("/api/chats/{chat_id}")
    def chat(chat_id: str):
        result = store.get_chat(chat_id)
        if result is None:
            raise HTTPException(404, "Conversation not found.")
        return result

    @app.delete("/api/chats/{chat_id}", status_code=204)
    async def delete_chat(chat_id: str):
        if chat_id in active_chats:
            raise HTTPException(409, "Stop the current reply before deleting this conversation.")
        if not store.delete_chat(chat_id):
            raise HTTPException(404, "Conversation not found.")

    @app.post("/api/download")
    async def download(request: DownloadRequest):
        model = request.model
        ensure_supported(model)
        if model in downloads:
            raise HTTPException(409, "This model is already downloading.")
        downloads.add(model)

        async def progress():
            try:
                async with app.state.ollama.stream(
                    "POST", "/api/pull", json={"model": model, "stream": True},
                    timeout=httpx.Timeout(300, connect=3),
                ) as response:
                    response.raise_for_status()
                    async for line in response.aiter_lines():
                        if not line:
                            continue
                        chunk = json.loads(line)
                        if chunk.get("error"):
                            yield event("error", message=str(chunk["error"]))
                            return
                        if chunk.get("status") == "success":
                            yield event("done")
                            return
                        yield event("progress", status=chunk.get("status", "Downloading"),
                                    total=chunk.get("total"), completed=chunk.get("completed"))
                    yield event("error", message="Ollama ended the download before it finished. Try again.")
            except (httpx.ConnectError, httpx.ConnectTimeout):
                yield event("error", message=OFFLINE)
            except (httpx.HTTPError, ValueError, TypeError):
                yield event("error", message="The download stopped. Check Ollama and try again.")
            finally:
                downloads.discard(model)

        return stream(progress())

    @app.post("/api/generate")
    async def generate(request: GenerateRequest):
        ensure_supported(request.model)
        prompt = request.prompt.strip()
        if not prompt:
            raise HTTPException(422, "Enter a message first.")
        client = app.state.ollama
        try:
            found = await installed_models(client)
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as error:
            raise HTTPException(503, OFFLINE) from error
        if request.model not in found:
            raise HTTPException(409, "Download the selected model before sending a message.")
        if request.chat_id:
            if request.chat_id in active_chats:
                raise HTTPException(409, "This conversation already has a reply in progress.")
            if store.get_chat(request.chat_id) is None:
                raise HTTPException(404, "Conversation not found.")
        chat_data = store.begin_turn(request.chat_id, request.model, prompt)
        chat_id = chat_data["id"]
        history = [{"role": message["role"], "content": message["content"]} for message in chat_data["messages"]]
        active_chats.add(chat_id)

        async def reply():
            pieces = []
            status = "stopped"
            try:
                yield event("start", chat_id=chat_id, title=chat_data["title"])
                async with client.stream(
                    "POST", "/api/chat",
                    json={"model": request.model, "messages": history, "stream": True,
                          "options": {"num_ctx": 4096}},
                ) as response:
                    response.raise_for_status()
                    async for line in response.aiter_lines():
                        if not line:
                            continue
                        chunk = json.loads(line)
                        if chunk.get("error"):
                            status = "interrupted"
                            yield event("error", message=str(chunk["error"]))
                            return
                        content = (chunk.get("message") or {}).get("content", "")
                        if isinstance(content, str) and content:
                            pieces.append(content)
                            yield event("token", text=content)
                        if chunk.get("done"):
                            status = "complete"
                            store.finish_turn(chat_id, request.model, "".join(pieces), status)
                            yield event("done")
                            return
                    status = "interrupted"
                    yield event("error", message="Ollama disconnected before the reply finished.")
            except (httpx.HTTPError, ValueError, TypeError):
                status = "interrupted"
                yield event("error", message="The reply stopped. Check Ollama and try again.")
            finally:
                try:
                    if status != "complete":
                        store.finish_turn(chat_id, request.model, "".join(pieces), status)
                finally:
                    active_chats.discard(chat_id)

        return stream(reply())

    return app


app = create_app()
