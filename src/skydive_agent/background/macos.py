"""Clicks, keys and pictures of one macOS window that may be behind others.

Events go to the program of the window instead of the event stream of the desktop, so the pointer and the front window
stay as they are. Programs on Chromium (Electron, so also the microscope twins) ignore such events unless they come by
the private SkyLight framework in a certain order.

The way it is done is taken from OpenSkydive (native/Sources/OSDNative, MIT, Copyright (c) 2026 OpenSkydive
contributors), which follows Cua Driver for the SkyLight part (https://github.com/trycua/cua, libs/cua-driver, MIT,
Copyright (c) 2026 Cua AI, Inc.). Written anew in Python; see NOTICE. Without SkyLight the public way is used.
"""
from __future__ import annotations

import ctypes
import subprocess
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from PIL import Image

from ..actions.esc_monitor import SYNTHETIC_EVENT_TAG
from ..controls.ownership import own_process_ids
from . import Point, Window, between

POPUP_LAYER = 101  # open menus and lists are windows of their own
SMALLEST = (60, 40)
RECORD_BYTES = 0xF8


class SkyLight:
    """The private functions. `ready` is False when this macOS does not have them."""

    def __init__(self) -> None:
        self.ready = False
        try:
            lib = ctypes.CDLL("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight")
            graphics = ctypes.CDLL("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
            self._post = _function(lib.SLEventPostToPid, None, ctypes.c_int32, ctypes.c_void_p)
            self._post_record = _function(lib.SLPSPostEventRecordTo, ctypes.c_int32, ctypes.c_void_p, ctypes.c_void_p)
            self._connection = _function(lib.CGSMainConnectionID, ctypes.c_uint32)
            self._owner = _function(lib.SLSGetWindowOwner, ctypes.c_int32, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p)
            self._process = _function(lib.SLSGetConnectionPSN, ctypes.c_int32, ctypes.c_uint32, ctypes.c_void_p)
            place = getattr(graphics, "CGEventSetWindowLocation", None) or lib.CGEventSetWindowLocation
            self._place = _function(place, None, ctypes.c_void_p, ctypes.c_double, ctypes.c_double)
            self._sign = _function(lib.SLEventSetAuthenticationMessage, None, ctypes.c_void_p, ctypes.c_void_p)
        except (OSError, AttributeError):
            return
        self.ready = True
        self._message = self._message_factory()

    @staticmethod
    def _message_factory() -> Any:
        """Makes the signature that Chromium wants on a key (macOS 15 and later)."""
        runtime = ctypes.CDLL("/usr/lib/libobjc.A.dylib")
        find_class = _function(runtime.objc_getClass, ctypes.c_void_p, ctypes.c_char_p)
        selector = _function(runtime.sel_registerName, ctypes.c_void_p, ctypes.c_char_p)(b"messageWithEventRecord:pid:version:")
        method = _function(runtime.class_getClassMethod, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p)
        cls = find_class(b"SLSEventAuthenticationMessage")
        if not cls or not method(cls, selector):
            return None
        send = ctypes.cast(runtime.objc_msgSend, ctypes.CFUNCTYPE(
            ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int32, ctypes.c_uint32))
        return lambda record, pid: send(cls, selector, record, pid, 0)

    def post(self, event: Any, pid: int, local: Point | None = None, key: bool = False) -> None:
        address = _address(event)
        if local is not None:
            self._place(address, *local)
        if key and self._message is not None:
            # A CGEvent holds the pointer to its record after the 16 bytes of every CF object and a number.
            record = ctypes.c_void_p.from_address(address + 24).value
            message = self._message(record, pid) if record else None
            if message:
                self._sign(address, message)
        self._post(pid, address)

    def tell(self, window: int, *records: tuple[int, dict[int, int]]) -> bool:
        """Sends notices about `window` to its program only: (kind, other bytes)."""
        owner, process = ctypes.c_uint32(0), (ctypes.c_uint32 * 2)()
        if self._owner(self._connection(), window, ctypes.byref(owner)) or not owner.value:
            return False
        if self._process(owner.value, process):
            return False
        for kind, extra in records:
            record = bytearray(RECORD_BYTES)
            record[0x04], record[0x08] = RECORD_BYTES, kind
            record[0x3C:0x40] = window.to_bytes(4, "little")
            for place, value in extra.items():
                record[place] = value
            if self._post_record(process, (ctypes.c_char * RECORD_BYTES).from_buffer(record)):
                return False
        return True

    def activate(self, window: int, active: bool) -> bool:
        """The program believes that it came to the front, or left it. Nothing on the screen changes."""
        return self.tell(window, (0x0D, {0x8A: 1 if active else 2}))

    def make_key(self, window: int) -> None:
        filled = {place: 0xFF for place in range(0x20, 0x30)}
        self.tell(window, (0x01, {**filled, 0x3A: 0x10}), (0x02, {**filled, 0x3A: 0x10}))


def _function(function: Any, result: Any, *arguments: Any) -> Any:
    function.restype, function.argtypes = result, arguments
    return function


def _address(event: Any) -> int:
    import objc

    return objc.pyobjc_id(event)


class MacSystem:
    def __init__(self) -> None:
        import AppKit
        import Quartz

        self.kit, self.quartz = AppKit, Quartz
        self.sky = SkyLight()
        self._own = own_process_ids()
        self._chromium: dict[int, bool] = {}
        self._clicks = 1000

    # ------------------------------------------------------------- windows
    def _list(self, option: int, window: int = 0) -> Iterator[tuple[dict[str, Any], Window]]:
        q = self.quartz
        for info in q.CGWindowListCopyWindowInfo(option, window) or []:
            box = info.get(q.kCGWindowBounds) or {}
            yield info, Window(
                id=int(info.get(q.kCGWindowNumber, 0)), pid=int(info.get(q.kCGWindowOwnerPID, 0)),
                app=str(info.get(q.kCGWindowOwnerName) or ""), title=str(info.get(q.kCGWindowName) or ""),
                bounds=(float(box.get("X", 0)), float(box.get("Y", 0)), float(box.get("Width", 0)), float(box.get("Height", 0))),
            )

    def _with_bundle(self, window: Window) -> Window:
        app = self.kit.NSRunningApplication.runningApplicationWithProcessIdentifier_(window.pid)
        return Window(**{**window.__dict__, "bundle": str(app.bundleIdentifier() or "") if app is not None else ""})

    def windows(self) -> list[Window]:
        q = self.quartz
        found = self._list(q.kCGWindowListOptionOnScreenOnly | q.kCGWindowListExcludeDesktopElements)
        return [
            self._with_bundle(window) for info, window in found
            if int(info.get(q.kCGWindowLayer, -1)) == 0 and float(info.get(q.kCGWindowAlpha, 1)) > 0
            and window.bounds[2] >= SMALLEST[0] and window.bounds[3] >= SMALLEST[1] and window.pid not in self._own
        ]

    def find(self, window_id: int) -> Window | None:
        found = self._list(self.quartz.kCGWindowListOptionIncludingWindow, window_id)
        return next((self._with_bundle(window) for _, window in found if window.id == window_id), None)

    def _front_window(self, pid: int) -> int:
        """The window the user works in, if it belongs to this program, else 0."""
        front = self.kit.NSWorkspace.sharedWorkspace().frontmostApplication()
        if front is None or front.processIdentifier() != pid:
            return 0
        return next((w.id for w in self.windows() if w.pid == pid), 0)

    def picture(self, window: Window) -> Image.Image:
        q = self.quartz
        on_screen = self._list(q.kCGWindowListOptionOnScreenOnly)
        menus = [w.id for info, w in on_screen if w.pid == window.pid and info.get(q.kCGWindowLayer) == POPUP_LAYER]
        area = q.CGRectMake(*window.bounds)
        image = None
        if hasattr(q, "CGWindowListCreateImageFromArray"):
            image = q.CGWindowListCreateImageFromArray(area, [*menus, window.id], q.kCGWindowImageBoundsIgnoreFraming)
        if image is not None and q.CGImageGetWidth(image) > 1:
            size = (q.CGImageGetWidth(image), q.CGImageGetHeight(image))
            data = q.CGDataProviderCopyData(q.CGImageGetDataProvider(image))
            return Image.frombuffer("RGB", size, bytes(data), "raw", "BGRX", q.CGImageGetBytesPerRow(image), 1).copy()
        with tempfile.TemporaryDirectory(prefix="micdive-") as folder:
            path = Path(folder) / "window.png"
            subprocess.run(["screencapture", "-x", "-o", f"-l{window.id}", str(path)], check=True, timeout=5)
            if not path.is_file():
                raise RuntimeError(f"macOS gives no picture of the window {window.label()}")
            with Image.open(path) as shot:
                return shot.convert("RGB")

    # ------------------------------------------------------------ programs
    def launch(self, name: str) -> int:
        path = self.kit.NSWorkspace.sharedWorkspace().fullPathForApplication_(name)
        return self._open_behind(str(path), ["-a", str(path)]) if path else 0

    def open_url(self, url: str) -> int:
        workspace = self.kit.NSWorkspace.sharedWorkspace()
        browser = workspace.URLForApplicationToOpenURL_(self.kit.NSURL.URLWithString_(url))
        if browser is None:
            raise RuntimeError(f"no program opens {url}")
        return self._open_behind(str(browser.path()), [url])

    def _open_behind(self, app: str, what: list[str]) -> int:
        done = subprocess.run(["open", "-g", *what], capture_output=True, text=True, timeout=15)
        if done.returncode:
            raise RuntimeError(done.stderr.strip() or f"{app} could not be opened")
        bundle = self.kit.NSBundle.bundleWithPath_(app)
        name = bundle.bundleIdentifier() if bundle is not None else None
        for _ in range(50):
            running = self.kit.NSRunningApplication.runningApplicationsWithBundleIdentifier_(name) if name else []
            if running:
                return int(running[0].processIdentifier())
            time.sleep(0.1)
        raise RuntimeError(f"{app} did not start")

    # --------------------------------------------------------------- input
    def is_chromium(self, pid: int) -> bool:
        from ..controls.macos import _is_chromium

        if pid not in self._chromium:
            self._chromium[pid] = _is_chromium(pid)
        return self._chromium[pid]

    def _by_skylight(self, window: Window) -> bool:
        return self.sky.ready and self.is_chromium(window.pid)

    @contextmanager
    def hold(self, window: Window) -> Iterator[None]:
        """Chromium takes clicks and keys only in a window that it believes to be the active one."""
        if not self._by_skylight(window):
            yield
            return
        front = self._front_window(window.pid)
        if front == window.id:  # the user has it in front, so it is active
            yield
            return
        if not front:
            self.sky.activate(window.id, True)
            time.sleep(0.12)  # it drops the next notice while it still handles this one
        self.sky.make_key(window.id)
        time.sleep(0.05)
        try:
            yield
            time.sleep(0.06)
        finally:
            if front:  # another window of the same program, for example the chat: the user goes on typing there
                self.sky.make_key(front)
            else:
                self.sky.activate(window.id, False)

    def _mouse(self, window: Window, kind: str, at: Point, *, count: int = 0, number: int = 0, before: Point | None = None,
               pressed: bool = False) -> None:
        """One mouse event at a place on the screen. `at` (-1, -1) means outside of everything."""
        q, kit = self.quartz, self.kit
        outside = at == (-1, -1)
        local = at if outside else (at[0] - window.bounds[0], at[1] - window.bounds[1])
        if self._by_skylight(window):
            button = {"Left": q.kCGMouseButtonLeft, "Right": q.kCGMouseButtonRight, "Other": q.kCGMouseButtonCenter}.get(
                next((name for name in ("Right", "Other") if kind.startswith(name)), "Left"))
            event = q.CGEventCreateMouseEvent(
                q.CGEventSourceCreate(q.kCGEventSourceStateHIDSystemState), getattr(q, f"kCGEvent{kind}"), at, button)
            for field, value in {
                0: number, 1: count, 3: button, 7: 3, 40: window.pid, 51: window.id, 58: number, 91: window.id, 92: window.id,
            }.items():
                q.CGEventSetIntegerValueField(event, field, value)
            q.CGEventSetFlags(event, 0)
        else:
            # Meant for a window of another program, so AppKit counts the height from the top of the main screen.
            height = q.CGDisplayBounds(q.CGMainDisplayID()).size.height
            event = kit.NSEvent.mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure_(
                getattr(kit, f"NSEventType{kind}"), (local[0], height - local[1]), 0, kit.NSProcessInfo.processInfo().systemUptime(),
                window.id, None, number, count, 1.0 if pressed else 0.0,
            ).CGEvent()
            for field, value in {40: window.pid, 91: window.id, 92: window.id}.items():
                q.CGEventSetIntegerValueField(event, field, value)
        if before is not None:
            q.CGEventSetIntegerValueField(event, q.kCGMouseEventDeltaX, round(at[0] - before[0]))
            q.CGEventSetIntegerValueField(event, q.kCGMouseEventDeltaY, round(at[1] - before[1]))
        q.CGEventSetIntegerValueField(event, q.kCGEventSourceUserData, SYNTHETIC_EVENT_TAG)
        if self._by_skylight(window):
            self.sky.post(event, window.pid, local)
        else:
            q.CGEventPostToPid(window.pid, event)

    def _next_number(self) -> int:
        self._clicks += 1
        return self._clicks

    def _wake(self, window: Window, at: Point) -> None:
        """Before a press: the pointer arrives, and Chromium gets the first click, which it ignores, outside of the page."""
        self._mouse(window, "MouseMoved", at)
        time.sleep(0.015)
        if self._by_skylight(window):
            number = self._next_number()
            self._mouse(window, "LeftMouseDown", (-1, -1), count=1, number=number, pressed=True)
            self._mouse(window, "LeftMouseUp", (-1, -1), count=1, number=number)
            time.sleep(0.1)

    def move(self, window: Window, at: Point) -> None:
        self._mouse(window, "MouseMoved", at)

    def click(self, window: Window, at: Point, button: str, count: int) -> None:
        kind = {"right": "Right", "middle": "Other"}.get(button, "Left")
        self._wake(window, at)
        for click in range(1, count + 1):
            number = self._next_number()
            self._mouse(window, f"{kind}MouseDown", at, count=click, number=number, pressed=True)
            time.sleep(0.022)
            self._mouse(window, f"{kind}MouseUp", at, count=click, number=number)
            if click < count:
                time.sleep(0.05)

    def drag(self, window: Window, points: list[Point]) -> None:
        if len(points) < 2:
            raise ValueError("a drag needs two places")
        self._wake(window, points[0])
        number = self._next_number()
        self._mouse(window, "LeftMouseDown", points[0], count=1, number=number, pressed=True)
        time.sleep(0.025)
        way = between(points)
        for before, at in zip(way, way[1:]):
            self._mouse(window, "LeftMouseDragged", at, count=1, number=number, before=before, pressed=True)
            time.sleep(0.01)
        self._mouse(window, "LeftMouseUp", points[-1], count=1, number=number)

    def scroll(self, window: Window, at: Point, dx: int, dy: int) -> None:
        q = self.quartz
        if not self.sky.ready:
            raise RuntimeError("this macOS does not let a window behind others be scrolled; use the keys pagedown and pageup")
        self._mouse(window, "MouseMoved", at)
        time.sleep(0.015)
        steps = max(1, min(30, round(max(abs(dx), abs(dy)) / 60)))
        source = q.CGEventSourceCreate(q.kCGEventSourceStateHIDSystemState)
        for step in range(steps):  # whole pixels that add up
            down, right = (round(total * (step + 1) / steps) - round(total * step / steps) for total in (dy, dx))
            event = q.CGEventCreateScrollWheelEvent(source, q.kCGScrollEventUnitPixel, 2, -down, -right)
            q.CGEventSetLocation(event, at)
            for field, value in {40: window.pid, 51: window.id, 91: window.id, 92: window.id}.items():
                q.CGEventSetIntegerValueField(event, field, value)
            self.sky.post(event, window.pid, (at[0] - window.bounds[0], at[1] - window.bounds[1]))
            time.sleep(0.012)

    def _key(self, window: Window, code: int, down: bool, flags: int = 0, text: str = "") -> None:
        q = self.quartz
        event = q.CGEventCreateKeyboardEvent(None, code, down)
        q.CGEventSetFlags(event, flags)
        if text:
            q.CGEventKeyboardSetUnicodeString(event, len(text.encode("utf-16-le")) // 2, text)
        q.CGEventSetIntegerValueField(event, q.kCGEventSourceUserData, SYNTHETIC_EVENT_TAG)
        q.CGEventSetIntegerValueField(event, 51, window.id)
        if self._by_skylight(window):
            self.sky.post(event, window.pid, key=True)
        else:
            q.CGEventPostToPid(window.pid, event)

    def write(self, window: Window, text: str) -> None:
        from ..actions.executor import MAC_KEYCODES

        for sign in text.replace("\r\n", "\n"):
            special = {"\n": "return", "\r": "return", "\t": "tab"}.get(sign)
            if special:
                self.keys(window, [special])
                continue
            # A page may look at the key as well as at the character
            code = MAC_KEYCODES.get("space" if sign == " " else sign.lower(), 0)
            flags = self.quartz.kCGEventFlagMaskShift if sign.isascii() and sign.isupper() else 0
            for down in (True, False):
                self._key(window, code, down, flags, sign)
                time.sleep(0.004)

    def keys(self, window: Window, keys: list[str]) -> None:
        from ..actions.executor import MAC_KEYCODES, MODIFIER_ALIASES

        q = self.quartz
        masks = {"cmd": q.kCGEventFlagMaskCommand, "ctrl": q.kCGEventFlagMaskControl, "alt": q.kCGEventFlagMaskAlternate,
                 "shift": q.kCGEventFlagMaskShift}
        flags = 0
        main = ""
        for key in keys:
            if key in MODIFIER_ALIASES:
                flags |= masks[MODIFIER_ALIASES[key]]
            else:
                main = key
        if main not in MAC_KEYCODES:
            raise ValueError(f"macOS has no key {main or '+'.join(keys)!r}")
        for down in (True, False):
            self._key(window, MAC_KEYCODES[main], down, flags)
            time.sleep(0.02)
