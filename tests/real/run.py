"""Works in an Electron window that another program covers, on a real macOS or Windows desktop.

    python tests/real/run.py --electron PATH [--out FOLDER]

Opens two windows for about a minute. The real pointer should not move and the covering window should keep the keyboard.
The screen must be unlocked. Not collected by pytest.
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from PIL import Image

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parents[1] / "src"))
state: dict = {}


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write((HERE / "page.html").read_bytes())

    def do_POST(self):
        state.update(json.loads(self.rfile.read(int(self.headers["Content-Length"]))), at=time.time())
        self.send_response(204)
        self.end_headers()

    def log_message(self, *_):
        pass


def user_place():
    """Pointer and front program or window."""
    if sys.platform == "darwin":
        import AppKit
        import Quartz

        at = Quartz.CGEventGetLocation(Quartz.CGEventCreate(None))
        # A fresh answer of the window server; NSWorkspace needs a running event loop
        front = next((w for w in Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionOnScreenOnly, 0)
                      if w[Quartz.kCGWindowLayer] == 0 and w.get(Quartz.kCGWindowAlpha, 1) > 0), {})
        del AppKit
        return (round(at.x), round(at.y)), int(front.get("kCGWindowNumber", 0))
    import ctypes
    from ctypes import wintypes

    at = wintypes.POINT()
    ctypes.windll.user32.GetCursorPos(ctypes.byref(at))
    return (at.x, at.y), int(ctypes.windll.user32.GetForegroundWindow() or 0)


async def main() -> int:
    options = argparse.ArgumentParser()
    options.add_argument("--electron", required=True)
    options.add_argument("--out", type=Path, default=Path(tempfile.mkdtemp(prefix="micdive-real-")))
    options = options.parse_args()
    options.out.mkdir(parents=True, exist_ok=True)

    os.environ.update(SKYDIVE_MCP_DESKTOP_ONLY="1")
    from skydive_agent import background
    from skydive_agent.mcp_server import SkydiveMCPServer

    pages = ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=pages.serve_forever, daemon=True).start()
    environment = {**os.environ, "MICDIVE_URL": f"http://127.0.0.1:{pages.server_port}/", "MICDIVE_DATA": str(options.out / "electron")}
    target = subprocess.Popen([options.electron, str(HERE / "main.cjs")], env=environment, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    cover = None
    results = []
    try:
        for _ in range(150):
            if state:
                break
            await asyncio.sleep(0.1)
        await asyncio.sleep(1)
        log = open(options.out / "cover.jsonl", "w+")
        cover = subprocess.Popen([sys.executable, str(HERE / "cover.py"), "150"], stdout=log)
        await asyncio.sleep(3)

        background.enable()
        server = SkydiveMCPServer()

        async def call(tool, **arguments):
            answer = await server.handle_tool_call(tool, arguments)
            words = "\n".join(c["text"] for c in answer["content"] if c["type"] == "text")
            picture = next((c["data"] for c in answer["content"] if c["type"] == "image"), None)
            return words, Image.open(io.BytesIO(base64.b64decode(picture))) if picture else None

        listing, picture = await call("computer_open", app="MicDive target")
        picture.save(options.out / "first.png")
        (options.out / "first.txt").write_text(listing, encoding="utf-8")
        print(listing)

        def number(name):
            found = re.search(rf'#(\d+) \S+ "{re.escape(name)}[^"]*"', listing)
            return found.group(1) if found else "999"

        def place(name):
            found = re.search(rf'#\d+ \S+ "{re.escape(name)}[^"]*".*@(\d+),(\d+)', listing)
            return (int(found.group(1)), int(found.group(2))) if found else (0, 0)

        def lamp(image):
            """Is the lamp green on the picture?"""
            pixels = image.convert("RGB").resize((image.width // 4, image.height // 4)).getdata()
            return sum(1 for r, g, b in pixels if g > 130 and r < 60 and b < 60) > 50

        scale = picture.width / 760

        def middle(name):
            return round(state[name][0] * picture.width), round(state[name][1] * picture.height)

        async def check(name, commands, right):
            nonlocal listing
            before, began = user_place(), time.time()
            words, image = await call("computer_action", commands=commands)
            took = time.time() - began
            await asyncio.sleep(0.35)
            after = user_place()
            log.flush()
            log_text = (options.out / "cover.jsonl").read_text()
            noticed = [e["what"] for e in map(json.loads, filter(None, log_text.splitlines())) if e["t"] >= began]
            good = bool(right(image))
            results.append({"name": name, "ok": good, "seconds": round(took, 2), "pointer_stays": before[0] == after[0],
                            "front_stays": before[1] == after[1], "cover_noticed": noticed})
            print(json.dumps(results[-1]), "" if good else words.split("\n#", 1)[0] + "\n" + json.dumps(state), flush=True)
            image and image.save(options.out / f"{len(results):02}.png")
            listing = words if re.search(r"^#\d+ ", words, re.M) else listing

        await check("button from the list", f"click #{number('Beam on')}", lambda image: state["beam"] == 1 and state["trusted"])
        await check("the picture of the covered window is up to date", "wait 300", lambda image: lamp(image))
        await check("button by position", "click {} {}".format(*place("Beam on")), lambda _: state["beam"] == 2)
        await check("double click", f"double_click #{number('Twice')}", lambda _: state["twice"] == 1)
        await check("check box", f"click #{number('Lock')}", lambda _: state["lock"])
        await check("field from the list and Enter", [f'set #{number("Voltage")} "12.5"', "press enter"],
                    lambda _: state["voltage"] == "12.5" and state["entered"] == "12.5")
        await check("number field", f'set #{number("Current")} "42"', lambda _: state["current"] == "42")
        await check("typing after a click", ["click {} {}".format(*place("Voltage")), "press end", 'type " kV ä中"'],
                    lambda _: state["voltage"] == "12.5 kV ä中")
        await check("list: which entries", f"click #{number('Detector')}", lambda _: state["detector"] == "SE")
        await check("list: choose", f'set #{number("Detector")} "BSE"', lambda _: state["detector"] == "BSE" and state.get("changed") == "BSE")
        slider = middle("slider")
        await check("slider by dragging", "drag {} {} {} {}".format(round(slider[0] - 80 * scale), slider[1], round(slider[0] + 60 * scale), slider[1]),
                    lambda _: state["focus"] > 60)
        pad = middle("pad")
        await check("drawing on the pad", "drag {} {} {} {}".format(pad[0] - 40, pad[1], pad[0] + 60, pad[1]), lambda _: state["path"] > 50)
        await check("right click", "right_click {} {}".format(*pad), lambda _: state["menu"] == 1)
        await check("scroll", "scroll {} {} 0 120".format(*middle("long")), lambda _: state["scroll"] > 0)
        log.close()
    finally:
        for process in (cover, target):
            if process is not None and process.poll() is None:
                process.terminate()
        pages.shutdown()
    good = sum(r["ok"] for r in results)
    (options.out / "results.json").write_text(json.dumps(results, indent=1))
    print(f"{good}/{len(results)} right; pointer moved in {sum(not r['pointer_stays'] for r in results)}, "
          f"front window changed in {sum(not r['front_stays'] for r in results)}; pictures in {options.out}")
    return 0 if results and good == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
