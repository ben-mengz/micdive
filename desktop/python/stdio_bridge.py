"""Connects AI programs that start their MCP servers themselves (stdio) to the running app. Starts the app if needed.

`stdio_bridge.py <connection file>`; the app writes that file: {"url", "token", "start": [command, ...]}.
Only the Python standard library, so that it starts at once.
"""
from __future__ import annotations

import json
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from typing import Any

START_LIMIT_S = 30
_direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # 127.0.0.1 never goes through a proxy
_write_lock = threading.Lock()
_session: dict[str, str] = {}


def connection(path: str) -> dict[str, Any]:
    with open(path, encoding="utf-8") as file:
        return json.load(file)


def send(path: str, message: dict[str, Any]) -> bytes:
    to = connection(path)
    request = urllib.request.Request(
        to["url"],
        data=json.dumps(message).encode(),
        headers={
            "Authorization": f"Bearer {to['token']}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            **_session,
        },
    )
    with _direct.open(request) as reply:  # no time limit: the user may take a while to allow it
        if session := reply.headers.get("Mcp-Session-Id"):
            _session["Mcp-Session-Id"] = session
        return reply.read()


def send_and_start_app(path: str, message: dict[str, Any]) -> bytes:
    try:
        return send(path, message)
    except urllib.error.HTTPError:
        raise
    except OSError:
        subprocess.Popen(connection(path)["start"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(START_LIMIT_S * 2):
        time.sleep(0.5)
        try:
            return send(path, message)
        except urllib.error.HTTPError:
            raise
        except OSError:
            pass
    raise TimeoutError("MicDive did not start. Open it by hand, and check that its MCP server is switched on.")


def forward(path: str, message: dict[str, Any]) -> None:
    try:
        first = message.get("method") == "initialize"
        body = (send_and_start_app if first else send)(path, message)
    except Exception as exc:
        why = "MicDive was restarted; reconnect this MCP server" if getattr(exc, "code", 0) == 404 else str(exc)
        body = json.dumps({"jsonrpc": "2.0", "id": message.get("id"), "error": {"code": -32000, "message": why}}).encode()
    if message.get("id") is not None and message.get("method") and body:
        with _write_lock:
            sys.stdout.buffer.write(body.replace(b"\n", b" ") + b"\n")
            sys.stdout.buffer.flush()


def main() -> None:
    path = sys.argv[1]
    running = []
    for line in sys.stdin.buffer:
        if not line.strip():
            continue
        message = json.loads(line)
        if message.get("method") == "initialize":
            forward(path, message)  # everything else needs the session it opens
        else:  # in the background, so that a cancellation passes a running call
            thread = threading.Thread(target=forward, args=(path, message), daemon=True)
            thread.start()
            running.append(thread)
    for thread in running:
        thread.join(5)


if __name__ == "__main__":
    main()
