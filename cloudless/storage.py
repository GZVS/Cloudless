"""SQLite storage for Cloudless conversations."""
import os
import sqlite3
import sys
import uuid
from contextlib import contextmanager
from pathlib import Path


def data_directory():
    override = os.environ.get("CLOUDLESS_DATA_DIR")
    if override:
        return Path(override).expanduser()
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "Cloudless"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "Cloudless"
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "cloudless"


class ChatStore:
    def __init__(self, path):
        self.path = path

    @contextmanager
    def connect(self):
        connection = sqlite3.connect(self.path, timeout=5)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        try:
            with connection:
                yield connection
        finally:
            connection.close()

    def initialize(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.executescript("""
                PRAGMA journal_mode = WAL;
                CREATE TABLE IF NOT EXISTS chats (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    model TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                );
                CREATE TABLE IF NOT EXISTS messages (
                    id INTEGER PRIMARY KEY,
                    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
                    content TEXT NOT NULL,
                    model TEXT,
                    status TEXT NOT NULL DEFAULT 'complete'
                );
                CREATE INDEX IF NOT EXISTS messages_by_chat ON messages(chat_id, id);
            """)

    def list_chats(self):
        with self.connect() as db:
            return [dict(row) for row in db.execute(
                "SELECT * FROM chats ORDER BY updated_at DESC, rowid DESC"
            )]

    def get_chat(self, chat_id):
        with self.connect() as db:
            chat = db.execute("SELECT * FROM chats WHERE id = ?", (chat_id,)).fetchone()
            if chat is None:
                return None
            messages = db.execute(
                "SELECT id, role, content, model, status FROM messages WHERE chat_id = ? ORDER BY id",
                (chat_id,),
            )
            return {**dict(chat), "messages": [dict(row) for row in messages]}

    def delete_chat(self, chat_id):
        with self.connect() as db:
            return db.execute("DELETE FROM chats WHERE id = ?", (chat_id,)).rowcount != 0

    def begin_turn(self, chat_id, model, prompt):
        title = " ".join(prompt.split())
        title = title if len(title) <= 52 else title[:51].rstrip() + "…"
        with self.connect() as db:
            if chat_id is None:
                chat_id = uuid.uuid4().hex
                db.execute(
                    "INSERT INTO chats (id, title, model) VALUES (?, ?, ?)",
                    (chat_id, title, model),
                )
            else:
                db.execute(
                    """UPDATE chats SET model = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                       WHERE id = ?""",
                    (model, chat_id),
                )
            db.execute("INSERT INTO messages (chat_id, role, content) VALUES (?, 'user', ?)", (chat_id, prompt))
        return self.get_chat(chat_id)

    def finish_turn(self, chat_id, model, reply, status):
        if not reply:
            return
        with self.connect() as db:
            db.execute(
                "INSERT INTO messages (chat_id, role, model, content, status) VALUES (?, 'assistant', ?, ?, ?)",
                (chat_id, model, reply, status),
            )
            db.execute(
                "UPDATE chats SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
                (chat_id,),
            )
