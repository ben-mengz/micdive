"""Works in one window without taking the mouse, the keyboard or the front window away from the user.

While a `Desk` is switched on, screenshots show only its window, the control table lists that window, and clicks and keys
go straight to the program it belongs to. The user can go on in another program, also on top of that window.

What the system offers for this differs, so each has a module of its own: `macos`, `windows`. Linux has none.
"""
from __future__ import annotations

import asyncio
import io
import math
import os
import re
import sys
import threading
import time
from contextlib import AbstractContextManager
from dataclasses import dataclass
from typing import Any, Protocol

from PIL import Image

from ..types import ActionCommand, ActionResult, ScreenFrame

Point = tuple[float, float]
Rect = tuple[float, float, float, float]
LAUNCH_LIMIT_S = 8.0
LIGHT_S = 2.5
OPENED_BY_ACTION_S = 4.0  # a window that opens later was opened by the user
MAX_LISTED = 12
POINTED = ("click", "double_click", "right_click", "move", "scroll", "drag", "stroke", "circle", "ellipse")
OWN_NAMES = ("micdive", "skydive")  # its own windows are never the one to work in


@dataclass(frozen=True)
class Window:
    id: int
    pid: int
    app: str
    title: str
    bounds: Rect
    bundle: str = ""  # macOS bundle identifier

    def label(self) -> str:
        return f'"{self.title}" ({self.app})' if self.title and self.title != self.app else f'"{self.app}"'


class System(Protocol):
    """What a system has to offer. Points are positions on the screen, as for the mouse."""

    def windows(self) -> list[Window]: ...  # the user's ordinary windows, front to back
    def find(self, window_id: int) -> Window | None: ...  # also when it is on another desktop
    def picture(self, window: Window) -> Image.Image: ...
    def launch(self, name: str) -> int: ...  # process, or 0 when it is not known; must not come to the front
    def open_url(self, url: str) -> int: ...
    def hold(self, window: Window) -> AbstractContextManager[None]: ...  # around everything that is sent to it
    def click(self, window: Window, at: Point, button: str, count: int) -> None: ...
    def drag(self, window: Window, points: list[Point]) -> None: ...
    def move(self, window: Window, at: Point) -> None: ...
    def scroll(self, window: Window, at: Point, dx: int, dy: int) -> None: ...
    def write(self, window: Window, text: str) -> None: ...
    def keys(self, window: Window, keys: list[str]) -> None: ...


class Gone(RuntimeError):
    """The window is closed, or is not the one on the last screenshot."""


class Desk:
    """The window that is worked in, and everything that is done there."""

    def __init__(self, system: System) -> None:
        self.system = system
        self.window: Window | None = None
        self._known: set[int] = set()  # windows of its program that were there before the last action
        self._came_from: list[Window] = []  # windows that opened the present one
        self._shown: tuple[int, Point] | None = None  # window and size of the last screenshot
        self._light: tuple[float, Point] | None = None
        self._acted = -OPENED_BY_ACTION_S
        self._busy = threading.RLock()

    # --------------------------------------------------------- which window
    def begin(self) -> None:
        """A new request is about the window that the user has in front."""
        with self._busy:
            front = next(iter(self._windows()), None)
            if front is not None:
                self._take(front)

    def current(self) -> Window:
        """The window as it is now. A dialog that its program opened takes its place until it is closed."""
        with self._busy:
            if self.window is None:
                self.begin()
            if self.window is None:
                raise Gone("no window is open to work in")
            mine = [w for w in self._windows() if w.pid == self.window.pid]
            new = next((w for w in mine if w.id not in self._known), None)
            self._known.update(w.id for w in mine)
            if new is not None and time.monotonic() - self._acted < OPENED_BY_ACTION_S:
                self._came_from.append(self.window)
                self.window = new
                return new
            now = self.system.find(self.window.id)
            while now is None and self._came_from:
                now = self.system.find(self._came_from.pop().id)
            now = now or next(iter(mine), None)
            if now is None:  # closed: the next screenshot shows the user's front window
                self.window = None
                self.begin()
                if self.window is None:
                    raise Gone("no window is open to work in")
                return self.window
            self.window = now
            return now

    def _windows(self) -> list[Window]:
        return [w for w in self.system.windows() if not any(own in w.app.lower() for own in OWN_NAMES)]

    def _take(self, window: Window) -> None:
        self.window = window
        self._came_from.clear()
        self._known = {w.id for w in self._windows() if w.pid == window.pid} | {window.id}

    def open(self, name: str, aliases: tuple[str, ...] = ()) -> Window:
        """Goes to the window of that name, or starts the program behind the user's windows."""
        for wanted in (name, *aliases):
            if (found := best_match(wanted, self._windows())) is not None:
                with self._busy:
                    self._take(found)
                return found
        pid = next(filter(None, (self.system.launch(wanted) for wanted in (*aliases, name))), 0)
        if not pid:
            raise Gone(f'there is no program or window called "{name}"')
        return self._wait_for(pid, name)

    def open_url(self, url: str) -> Window:
        return self._wait_for(self.system.open_url(url), url)

    def _wait_for(self, pid: int, name: str) -> Window:
        until = time.monotonic() + LAUNCH_LIMIT_S
        while True:
            found = next((w for w in self._windows() if w.pid == pid), None)
            if found is not None:
                with self._busy:
                    self._take(found)
                return found
            if time.monotonic() > until:
                raise Gone(f'"{name}" has started but shows no window')
            time.sleep(0.1)

    def note(self) -> str:
        """For the model: where it works, and what else is open."""
        window = self.current()
        others = [w for w in self._windows() if w.id != window.id]
        lines = [f"You work in the window {window.label()}, in the background. The screenshot shows only this window."]
        if others:
            lines.append("Other open windows, front to back: " + ", ".join(w.label() for w in others[:MAX_LISTED])
                         + '. Go to one with open_app "its name".')
        return "\n".join(lines)

    # ------------------------------------------------------------- seeing
    def capture(self, *, max_edge: int, jpeg_quality: int, seq: int) -> ScreenFrame:
        window = self.current()
        picture = self.system.picture(window).convert("RGB")
        longest = max(picture.size)
        if longest > max_edge:
            picture = picture.resize(tuple(max(1, round(side * max_edge / longest)) for side in picture.size), Image.Resampling.LANCZOS)
        data = io.BytesIO()
        picture.save(data, format="JPEG", quality=jpeg_quality)
        self._shown = (window.id, window.bounds[2:])
        return ScreenFrame(data.getvalue(), picture.width, picture.height, seq=seq, desktop_context=context_of(window))

    def light(self) -> Point | None:
        """Where it has just acted, if the user can see that place."""
        if self._light is None or time.monotonic() - self._light[0] > LIGHT_S or self.window is None:
            return None
        x, y = self._light[1]
        top = next((w for w in self.system.windows() if inside((x, y), w.bounds)), None)
        return (x, y) if top is not None and top.id == self.window.id else None

    # ------------------------------------------------------------- acting
    def acts(self) -> None:
        """Something is about to be done in the window, which may open another one."""
        self._acted = time.monotonic()

    async def execute(self, cmd: ActionCommand, frame: ScreenFrame | None, coord_space: str,
                      aliases: tuple[str, ...] = ()) -> ActionResult:
        started = time.perf_counter()

        def result(ok: bool, error: str | None = None, note: str = "") -> ActionResult:
            return ActionResult(command=cmd, ok=ok, error=error, note=note, elapsed_ms=(time.perf_counter() - started) * 1000)

        try:
            if cmd.verb == "open_app":
                return result(True, note=f"now working in {(await asyncio.to_thread(self.open, str(cmd.args['text']), aliases)).label()}")
            if cmd.verb == "open_url":
                url = str(cmd.args["text"]).strip()
                url = url if "://" in url else f"https://{url}"
                return result(True, note=f"now working in {(await asyncio.to_thread(self.open_url, url)).label()}")
            await asyncio.to_thread(self._act, cmd.verb, cmd.args, frame, coord_space)
            return result(True)
        except Exception as exc:
            return result(False, str(exc) or type(exc).__name__)

    def _act(self, verb: str, args: dict[str, Any], frame: ScreenFrame | None, coord_space: str) -> None:
        with self._busy:
            window = self.current()
            if frame is None or self._shown is None or context_of(window) != frame.desktop_context:
                raise Gone("another window has opened since the last screenshot; look at it first")
            if verb in POINTED:
                if max(abs(a - b) for a, b in zip(self._shown[1], window.bounds[2:])) > 2:
                    raise Gone("the window has changed its size since the last screenshot; look at it first")

            def at(x: Any, y: Any) -> Point:
                width, height = (1000, 1000) if coord_space == "normalized" else (frame.width, frame.height)
                left, top, wide, high = window.bounds
                return (left + min(max(float(x) / width, 0), 1) * (wide - 1), top + min(max(float(y) / height, 0), 1) * (high - 1))

            points = path_of(verb, args, at)
            self.acts()
            if points:
                self._light = (time.monotonic(), points[-1])
            with self.system.hold(window):
                if verb in ("click", "right_click", "double_click"):
                    button = "right" if verb == "right_click" else str(args.get("button", "left")).lower()
                    self.system.click(window, points[0], button, 2 if verb == "double_click" else 1)
                elif verb == "move":
                    self.system.move(window, points[0])
                elif verb == "scroll":
                    self.system.scroll(window, points[0], int(args.get("dx", 0)), int(args.get("dy", 0)))
                elif verb in ("drag", "stroke", "circle", "ellipse"):
                    self.system.drag(window, points)
                elif verb == "type":
                    self.system.write(window, str(args.get("text", "")))
                elif verb in ("press", "hotkey"):
                    keys = [str(key).strip().lower() for key in args.get("keys", []) if str(key).strip()]
                    if not keys:
                        raise ValueError(f"{verb} needs a key")
                    self.system.keys(window, keys)
                else:
                    raise ValueError(f"{verb} is not possible in the background; use drag for a movement with the button held")


def context_of(window: Window) -> tuple[int, str, int, int]:
    return window.pid, window.bundle or window.app or "?", 1, window.id


def inside(point: Point, area: Rect) -> bool:
    return area[0] <= point[0] < area[0] + area[2] and area[1] <= point[1] < area[1] + area[3]


def path_of(verb: str, args: dict[str, Any], at: Any) -> list[Point]:
    """The places a command touches, on the screen."""
    if verb == "drag":
        return [at(args["x1"], args["y1"]), at(args["x2"], args["y2"])]
    if verb == "stroke":
        return [at(*point[:2]) for point in args.get("points") or []]
    if verb in ("circle", "ellipse"):
        cx, cy = float(args["cx"]), float(args["cy"])
        rx, ry = (args["r"], args["r"]) if verb == "circle" else (args["rx"], args["ry"])
        turn = math.radians(float(args.get("angle", 0)))
        points = []
        for step in range(37):
            along = 2 * math.pi * step / 36
            x, y = float(rx) * math.cos(along), float(ry) * math.sin(along)
            points.append(at(cx + x * math.cos(turn) - y * math.sin(turn), cy + x * math.sin(turn) + y * math.cos(turn)))
        return points
    return [at(args["x"], args["y"])] if verb in POINTED else []


def between(points: list[Point], step: float = 12) -> list[Point]:
    """`points` with more on the way, as a hand would move."""
    way = [points[0]]
    for (x1, y1), (x2, y2) in zip(points, points[1:]):
        parts = max(1, min(40, round(math.hypot(x2 - x1, y2 - y1) / step)))
        way.extend((x1 + (x2 - x1) * i / parts, y1 + (y2 - y1) * i / parts) for i in range(1, parts + 1))
    return way


def best_match(name: str, windows: list[Window]) -> Window | None:
    """The frontmost window that goes by `name`: the program, or words of its title."""
    wanted = name.strip().strip("\"'").lower()
    words = re.findall(r"\w+", wanted)
    if not words:
        return None

    def has(text: str) -> bool:
        there = re.findall(r"\w+", text.lower())
        return all(word in there for word in words)

    for fits in (
        lambda w: wanted in (w.app.lower(), w.title.lower()),
        lambda w: has(w.title),
        lambda w: has(w.app),
        lambda w: has(f"{w.title} {w.app}"),
    ):
        if (found := next((w for w in windows if fits(w)), None)) is not None:
            return found
    return None


_desk: Desk | None = None


def current() -> Desk | None:
    """The desk in use, or None: then the mouse, the keyboard and the whole screen are used."""
    return _desk


def enable() -> bool:
    """Switches it on where the system allows it, unless SKYDIVE_BACKGROUND=0."""
    global _desk
    if _desk is None and os.environ.get("SKYDIVE_BACKGROUND", "1").strip() != "0":
        if sys.platform == "darwin":
            from .macos import MacSystem

            _desk = Desk(MacSystem())
        elif sys.platform == "win32":
            from .windows import WindowsSystem

            _desk = Desk(WindowsSystem())
    return _desk is not None
