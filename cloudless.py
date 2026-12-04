"""Start Cloudless on the local machine."""
import argparse
import threading
import time
import urllib.request
import webbrowser

import uvicorn

from cloudless.app import app

URL = "http://127.0.0.1:9119"


def open_when_ready(server):
    while not server.started and not server.should_exit:
        time.sleep(0.1)
    if server.started:
        try:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open(URL, timeout=3) as response:
                if response.status == 200:
                    webbrowser.open(URL)
        except OSError:
            pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run Cloudless at " + URL)
    parser.add_argument("--no-browser", action="store_true", help="Serve without opening a browser tab")
    args = parser.parse_args()
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=9119))
    if not args.no_browser:
        threading.Thread(target=open_when_ready, args=(server,), daemon=True).start()
    try:
        server.run()
    except KeyboardInterrupt:
        pass
