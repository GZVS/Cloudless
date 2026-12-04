# Cloudless

Cloudless is an on-device browser workspace for Microsoft's Phi-4 text models. It uses FastAPI to serve the interface, Ollama to run models locally, and SQLite to save conversations on your computer.

![Cloudless running Phi-4 locally, with the conversation and model library visible](docs/cloudless.jpg)

## Quick start

### 1. Start Ollama

Install [Ollama](https://ollama.com/download) and **Python 3.9 or later**. Open the Ollama app on macOS or Windows. If Ollama is installed as a command-line tool and its service is down, run this in a separate terminal and leave it open.

~~~sh
ollama serve
~~~

Cloudless connects to Ollama at **http://127.0.0.1:11434**. Run `ollama list` to check that the service is responding and see which models are installed.

### 2. Install a Phi-4 model

Choose one of these commands, or download a model in the Cloudless **Model library** after starting the app.

| Model | Command | Approximate download |
| --- | --- | --- |
| Phi-4 Mini | `ollama pull phi4-mini` | 2.5 GB |
| Phi-4 (14B) | `ollama pull phi4` | 9.1 GB |

If either model is already installed, Cloudless detects it automatically. For a terminal-only check before opening Cloudless, run `ollama run phi4-mini "What is 17 + 25?"`. [Ollama quickstart](https://docs.ollama.com/quickstart) · [Phi-4 Mini](https://ollama.com/library/phi4-mini) · [Phi-4](https://ollama.com/library/phi4)

### 3. Start Cloudless

Clone the repository and open its folder.

~~~sh
git clone https://github.com/GZVS/Cloudless.git
cd Cloudless
~~~

**Windows PowerShell**

~~~powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe cloudless.py
~~~

**macOS or Linux**

~~~sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python cloudless.py
~~~

Cloudless opens **[http://127.0.0.1:9119](http://127.0.0.1:9119)** in your browser. Select an installed model and send a message. Keep the Cloudless terminal open while you chat, and press Ctrl+C when you're done. Add `--no-browser` to the launch command to open the address yourself.

## Troubleshooting

| What you see | What to check |
| --- | --- |
| **Ollama offline** | Start Ollama, run `ollama list` to confirm it's responding, then click **Refresh model library** in Cloudless. |
| **Download required** | Download the selected model in Cloudless or use its `ollama pull` command, then refresh the library. |
| **Port 9119 is already in use** | If Cloudless is already running, open its existing tab. Otherwise stop the service using port 9119 and start Cloudless again. |
| **Replies are slow or the model fails to load** | Try **Phi-4 Mini**. The download size describes disk space, and inference requires additional available memory. |

## Local data

Cloudless v0.1 supports text chat with Phi-4 Mini, Phi-4, Phi-4 Mini Reasoning, Phi-4 Reasoning, and Phi-4 Reasoning Plus. Each reply uses a 4,096-token runtime context. The full conversation stays in SQLite even when it exceeds that context.

Once dependencies and model files are downloaded, chat can run offline. Ollama manages model files separately from the chat database.

| Operating system | Default chat database |
| --- | --- |
| macOS | `~/Library/Application Support/Cloudless/cloudless.sqlite3` |
| Windows | `%LOCALAPPDATA%\Cloudless\cloudless.sqlite3` |
| Linux | `$XDG_DATA_HOME/cloudless/cloudless.sqlite3` or `~/.local/share/cloudless/cloudless.sqlite3` |

Set `CLOUDLESS_DATA_DIR` before launch to choose another data directory.

## About

Created by **Georgios Zacharidis**. [GitHub](https://github.com/GZVS) · [LinkedIn](https://www.linkedin.com/in/zacharidis/)
