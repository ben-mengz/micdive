"""Clicks, keys and pictures of one Windows window that may be behind others.

Classic programs take posted messages. Chromium (Electron, so also the microscope twins) and XAML ignore those; such a
window comes to the front for a moment, gets real input, and then the window, the keyboard focus and the pointer of the
user are put back. That waits until the user pauses, so that no key of theirs goes to the wrong window. What the control
list can do through UI Automation needs none of this, see `controls/windows.py`.

Which window takes what, and the way back, follow OpenSkydive (native-win/src and docs/windows-input-spike.md, MIT,
Copyright (c) 2026 OpenSkydive contributors). Written anew in Python; see NOTICE.
"""
from __future__ import annotations

import ctypes
import os
import time
import webbrowser
from contextlib import contextmanager, nullcontext
from ctypes import wintypes
from pathlib import Path
from typing import Any, Iterator

from PIL import Image

from ..actions.windows_executor import (
    WINDOWS_APP_ALIASES, WindowsExecutor, _BITMAPINFO, _BITMAPINFOHEADER, _find_windows_shortcut,
    enable_windows_dpi_awareness, resolve_windows_vk, scroll_pixels_to_ticks,
)
from ..controls.ownership import own_process_ids
from ..types import ActionCommand
from . import Point, Window, between

SKIPPED = {"Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Windows.UI.Core.CoreWindow"}
SMALLEST = (60, 40)
PAUSE_S = 0.4  # the user has pressed nothing for so long
PAUSE_LIMIT_S = 4.0
WM_CHAR, WM_KEYDOWN, WM_KEYUP, WM_MOUSEMOVE = 0x102, 0x100, 0x101, 0x200
WM_MOUSEWHEEL, WM_MOUSEHWHEEL = 0x20A, 0x20E
BUTTONS = {  # down, up, double, flag while it is held
    "left": (0x201, 0x202, 0x203, 0x01), "right": (0x204, 0x205, 0x206, 0x02), "middle": (0x207, 0x208, 0x209, 0x10),
}


def takes_messages(window_class: str) -> bool:
    """False for windows that ignore posted mouse and key messages."""
    return not window_class.startswith((
        "Chrome_", "CefBrowserWindow", "Intermediate D3D Window", "Windows.UI.", "ApplicationFrame", "Microsoft.UI.", "WinUI",
    ))


class _GuiThread(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("flags", wintypes.DWORD), ("active", wintypes.HWND), ("focus", wintypes.HWND),
                ("capture", wintypes.HWND), ("menu", wintypes.HWND), ("move", wintypes.HWND), ("caret", wintypes.HWND),
                ("caret_area", wintypes.RECT)]


class _LastInput(ctypes.Structure):
    _fields_ = [("size", wintypes.UINT), ("time", wintypes.DWORD)]


class WindowsSystem:
    def __init__(self) -> None:
        enable_windows_dpi_awareness()
        # Instances of its own: other modules declare other argument types on the shared ones.
        self.user, self.gdi = ctypes.WinDLL("user32"), ctypes.WinDLL("gdi32")
        self.kernel, self.dwm = ctypes.WinDLL("kernel32"), ctypes.WinDLL("dwmapi")
        h, i, u = ctypes.c_void_p, ctypes.c_int, ctypes.c_uint
        for name, result, arguments in (
            ("GetForegroundWindow", h, []), ("GetWindow", h, [h, u]), ("ChildWindowFromPointEx", h, [h, wintypes.POINT, u]),
            ("GetDC", h, [h]), ("ReleaseDC", i, [h, h]), ("PrintWindow", i, [h, h, u]), ("SetFocus", h, [h]),
            ("PostMessageW", i, [h, u, wintypes.WPARAM, wintypes.LPARAM]), ("SetForegroundWindow", i, [h]),
            ("GetWindowThreadProcessId", u, [h, h]), ("GetClassNameW", i, [h, wintypes.LPWSTR, i]), ("BringWindowToTop", i, [h]),
            ("GetWindowTextW", i, [h, wintypes.LPWSTR, i]), ("GetWindowLongW", ctypes.c_long, [h, i]), ("IsIconic", i, [h]),
            ("IsWindow", i, [h]), ("IsWindowVisible", i, [h]), ("ScreenToClient", i, [h, h]), ("GetWindowRect", i, [h, h]),
            ("AttachThreadInput", i, [u, u, i]), ("GetGUIThreadInfo", i, [u, h]), ("SwitchToThisWindow", None, [h, i]),
            ("ShowWindow", i, [h, i]),
        ):
            function = getattr(self.user, name)
            function.restype, function.argtypes = result, arguments
        for name, result, arguments in (
            ("CreateCompatibleDC", h, [h]), ("CreateDIBSection", h, [h, h, u, h, h, u]), ("SelectObject", h, [h, h]),
            ("DeleteObject", i, [h]), ("DeleteDC", i, [h]),
        ):
            function = getattr(self.gdi, name)
            function.restype, function.argtypes = result, arguments
        self.dwm.DwmGetWindowAttribute.argtypes = [h, u, h, u]
        self.kernel.OpenProcess.restype, self.kernel.OpenProcess.argtypes = h, [u, i, u]
        self.kernel.QueryFullProcessImageNameW.argtypes = [h, u, wintypes.LPWSTR, h]
        self.kernel.CloseHandle.argtypes = [h]
        self._own = own_process_ids()
        self._real = WindowsExecutor(coord_space="pixel")

    # ------------------------------------------------------------- windows
    def _class(self, handle: int) -> str:
        name = ctypes.create_unicode_buffer(128)
        self.user.GetClassNameW(handle, name, 128)
        return name.value

    def _program(self, pid: int) -> str:
        process = self.kernel.OpenProcess(0x1000, False, pid)
        if not process:
            return ""
        try:
            path, size = ctypes.create_unicode_buffer(1024), wintypes.DWORD(1024)
            return Path(path.value).stem if self.kernel.QueryFullProcessImageNameW(process, 0, path, ctypes.byref(size)) else ""
        finally:
            self.kernel.CloseHandle(process)

    def find(self, window_id: int) -> Window | None:
        user = self.user
        if not user.IsWindow(window_id) or not user.IsWindowVisible(window_id) or user.IsIconic(window_id):
            return None
        area = wintypes.RECT()
        user.GetWindowRect(window_id, ctypes.byref(area))
        pid, title = wintypes.DWORD(0), ctypes.create_unicode_buffer(300)
        user.GetWindowThreadProcessId(window_id, ctypes.byref(pid))
        user.GetWindowTextW(window_id, title, 300)
        return Window(int(window_id), int(pid.value), self._program(pid.value), title.value,
                      (float(area.left), float(area.top), float(area.right - area.left), float(area.bottom - area.top)))

    def windows(self) -> list[Window]:
        handles: list[int] = []

        @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        def visit(handle: int, _: int) -> bool:
            handles.append(int(handle))
            return True

        self.user.EnumWindows(visit, 0)
        found = []
        for handle in handles:
            style = self.user.GetWindowLongW(handle, -20)
            # Tool windows and those that let clicks through are decoration; menus have no title and belong to another window
            if not self.user.IsWindowVisible(handle) or style & 0x20 or style & 0x80 or self._class(handle) in SKIPPED:
                continue
            hidden = ctypes.c_int(0)  # on another desktop, or a suspended app
            self.dwm.DwmGetWindowAttribute(handle, 14, ctypes.byref(hidden), 4)
            window = None if hidden.value else self.find(handle)
            if window is None or not window.title or window.pid in self._own:
                continue
            if window.bounds[2] >= SMALLEST[0] and window.bounds[3] >= SMALLEST[1]:
                found.append(window)
        return found

    def picture(self, window: Window) -> Image.Image:
        width, height = int(window.bounds[2]), int(window.bounds[3])
        screen = self.user.GetDC(None)
        memory = self.gdi.CreateCompatibleDC(screen)
        info = _BITMAPINFO()
        info.bmiHeader.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
        info.bmiHeader.biWidth, info.bmiHeader.biHeight = width, -height  # from the top
        info.bmiHeader.biPlanes, info.bmiHeader.biBitCount = 1, 32
        pixels = ctypes.c_void_p()
        bitmap = self.gdi.CreateDIBSection(memory, ctypes.byref(info), 0, ctypes.byref(pixels), None, 0)
        try:
            if not bitmap:
                raise RuntimeError("Windows gives no memory for the picture")
            before = self.gdi.SelectObject(memory, bitmap)
            done = self.user.PrintWindow(window.id, memory, 2)  # PW_RENDERFULLCONTENT: also what the graphics card draws
            data = ctypes.string_at(pixels.value, width * height * 4)
            self.gdi.SelectObject(memory, before)
            if not done:
                raise RuntimeError(f"Windows gives no picture of the window {window.label()}")
            return Image.frombuffer("RGB", (width, height), data, "raw", "BGRX", 0, 1).copy()
        finally:
            if bitmap:
                self.gdi.DeleteObject(bitmap)
            self.gdi.DeleteDC(memory)
            self.user.ReleaseDC(None, screen)

    # ------------------------------------------------------------ programs
    def launch(self, name: str) -> int:
        known = WINDOWS_APP_ALIASES.get(name.lower(), name)
        target = _find_windows_shortcut(known) or _find_windows_shortcut(name) or known
        return self._start(lambda: os.startfile(target, show_cmd=4), name)  # SW_SHOWNOACTIVATE

    def open_url(self, url: str) -> int:
        return self._start(lambda: webbrowser.open(url), url)

    def _start(self, start: Any, name: str) -> int:
        """Starts something and gives the user their window back. The new window tells which program it was."""
        before = {w.id: w.title for w in self.windows()}
        state = self._state()
        try:
            start()
        except OSError:
            return 0
        until = time.monotonic() + 8
        while time.monotonic() < until:
            time.sleep(0.15)
            changed = next((w for w in self.windows() if before.get(w.id) != w.title), None)
            if changed is not None:
                time.sleep(0.3)  # some come to the front only after they have appeared
                self._restore(state)
                return changed.pid
        raise RuntimeError(f"{name} has started but shows no window")

    # --------------------------------------------------- the user's place
    def _state(self) -> tuple[int, int, wintypes.POINT]:
        """Front window, the field with the keyboard in it, pointer."""
        front = int(self.user.GetForegroundWindow() or 0)
        pointer = wintypes.POINT()
        self.user.GetCursorPos(ctypes.byref(pointer))
        return front, self._focus(front), pointer

    def _focus(self, handle: int) -> int:
        """The field of a program that its keys go to. A program keeps it while it is behind others."""
        info = _GuiThread()
        info.size = ctypes.sizeof(info)
        thread = self.user.GetWindowThreadProcessId(handle, None)
        return int(info.focus or 0) if thread and self.user.GetGUIThreadInfo(thread, ctypes.byref(info)) else 0

    @contextmanager
    def _joined(self, *handles: int) -> Iterator[None]:
        """Windows lets a program change the front window only together with the one that has it."""
        me = self.kernel.GetCurrentThreadId()
        threads = {self.user.GetWindowThreadProcessId(handle, None) for handle in handles if handle} - {0, me}
        joined = [thread for thread in threads if self.user.AttachThreadInput(me, thread, True)]
        try:
            yield
        finally:
            for thread in joined:
                self.user.AttachThreadInput(me, thread, False)

    def _to_front(self, handle: int) -> bool:
        for _ in range(4):
            front = int(self.user.GetForegroundWindow() or 0)
            if front == handle:
                return True
            with self._joined(front, handle):
                self.user.SetForegroundWindow(handle)
                self.user.BringWindowToTop(handle)
            if int(self.user.GetForegroundWindow() or 0) == handle:
                return True
            self._real._send_inputs([self._real._mouse_input(1)])  # a movement by nothing lifts the lock on the front window
            time.sleep(0.03)
        return False

    def _restore(self, state: tuple[int, int, wintypes.POINT]) -> None:
        front, focus, _ = state
        if not front or not self.user.IsWindow(front):
            return
        if int(self.user.GetForegroundWindow() or 0) != front:
            self._to_front(front)
        if int(self.user.GetForegroundWindow() or 0) != front:  # a program that runs as administrator
            self.user.SwitchToThisWindow(front, True)
        if focus and self._focus(front) != focus:
            with self._joined(front):
                self.user.SetFocus(focus)

    def _wait_for_pause(self) -> None:
        last = _LastInput()
        last.size = ctypes.sizeof(last)
        until = time.monotonic() + PAUSE_LIMIT_S
        while time.monotonic() < until:
            self.user.GetLastInputInfo(ctypes.byref(last))
            idle = ((self.kernel.GetTickCount() - last.time) & 0xFFFFFFFF) / 1000
            if idle >= PAUSE_S:
                return
            time.sleep(0.05)

    @contextmanager
    def _briefly_in_front(self, window: Window) -> Iterator[None]:
        if int(self.user.GetForegroundWindow() or 0) == window.id:
            pointer = self._state()[2]
            yield
            time.sleep(0.03)
            self.user.SetCursorPos(pointer.x, pointer.y)
            return
        self._wait_for_pause()
        state = self._state()
        try:
            if not self._to_front(window.id):
                raise RuntimeError(f"Windows did not let {window.label()} come to the front, which it needs for a click")
            time.sleep(0.06)
            yield
            time.sleep(0.05)
        finally:
            self.user.SetCursorPos(state[2].x, state[2].y)
            # What it opened itself, such as a list, is closed when it loses the front. The next look shows that.
            self._restore(state)

    def quietly(self, act: Any) -> Any:
        """Runs `act` and puts the front window back if the program took it."""
        state = self._state()
        try:
            return act()
        finally:
            if int(self.user.GetForegroundWindow() or 0) != state[0]:
                self._restore(state)

    # --------------------------------------------------------------- input
    def hold(self, window: Window) -> Any:
        return nullcontext()

    def _part(self, window: Window, at: Point) -> int:
        """The innermost part of the window at a place, whatever lies on top of the window."""
        part = window.id
        for _ in range(32):
            point = wintypes.POINT(round(at[0]), round(at[1]))
            self.user.ScreenToClient(part, ctypes.byref(point))
            inner = int(self.user.ChildWindowFromPointEx(part, point, 7) or 0)  # not the hidden, disabled or see-through ones
            if not inner or inner == part:
                break
            part = inner
        return part

    def _post(self, handle: int, message: int, w: int, l: int) -> None:
        if not self.user.PostMessageW(handle, message, w, l):
            raise RuntimeError("Windows refused the click or key; the program may run as administrator")

    def _place(self, handle: int, at: Point) -> int:
        point = wintypes.POINT(round(at[0]), round(at[1]))
        self.user.ScreenToClient(handle, ctypes.byref(point))
        return packed(point.x, point.y)

    def _really(self, window: Window, *steps: Any) -> None:
        """The same with the real mouse and keyboard, while the window is in front. A number is a pause in seconds."""
        with self._briefly_in_front(window):
            for step in steps:
                time.sleep(step) if isinstance(step, float) else step()

    def _real_move(self, at: Point) -> Any:
        return lambda: self._real._move_abs(round(at[0]), round(at[1]))

    def _real_mouse(self, flags: int, data: int = 0) -> Any:
        return lambda: self._real._send_inputs([self._real._mouse_input(flags, data=data)])

    def _real_keys(self, verb: str, **args: Any) -> Any:
        return lambda: self._real._exec_win32_sync(ActionCommand(verb, args, raw=verb), None)

    def move(self, window: Window, at: Point) -> None:
        part = self._part(window, at)
        self._post(part, WM_MOUSEMOVE, 0, self._place(part, at))

    def click(self, window: Window, at: Point, button: str, count: int) -> None:
        part = self._part(window, at)
        if not takes_messages(self._class(part)):
            press, release = {"right": (0x08, 0x10), "middle": (0x20, 0x40)}.get(button, (0x02, 0x04))
            once = (self._real_mouse(press), 0.02, self._real_mouse(release), 0.03)
            return self._really(window, self._real_move(at), 0.01, *once * count)
        down, up, double, held = BUTTONS.get(button, BUTTONS["left"])
        place = self._place(part, at)
        self._post(part, WM_MOUSEMOVE, 0, place)
        for number in range(count):
            self._post(part, double if number else down, held, place)
            time.sleep(0.02)
            self._post(part, up, 0, place)

    def drag(self, window: Window, points: list[Point]) -> None:
        # Many programs ask for the position of the real pointer while they are dragged in
        way = between(points)
        steps = [step for at in way[1:] for step in (self._real_move(at), 0.01)]
        self._really(window, self._real_move(way[0]), 0.015, self._real_mouse(0x02), 0.02, *steps, self._real_mouse(0x04))

    def scroll(self, window: Window, at: Point, dx: int, dy: int) -> None:
        part = self._part(window, at)
        if not takes_messages(self._class(part)):
            wheel = [self._real_mouse(flags, turn) for flags, turn in turns(dx, dy, 0x0800, 0x1000)]
            return self._really(window, self._real_move(at), 0.01, *wheel)
        for message, turn in turns(dx, dy, WM_MOUSEWHEEL, WM_MOUSEHWHEEL):
            self._post(part, message, (turn & 0xFFFF) << 16, packed(round(at[0]), round(at[1])))
            time.sleep(0.008)

    def write(self, window: Window, text: str) -> None:
        field = self._focus(window.id) or window.id
        if not takes_messages(self._class(field)):
            return self._really(window, self._real_keys("type", text=text))
        for sign in text.replace("\r\n", "\n"):
            if sign in "\n\t":
                self.keys(window, ["enter" if sign == "\n" else "tab"])
                continue
            units = sign.encode("utf-16-le")
            for at in range(0, len(units), 2):
                self._post(field, WM_CHAR, int.from_bytes(units[at:at + 2], "little"), 1)

    def keys(self, window: Window, keys: list[str]) -> None:
        field = self._focus(window.id) or window.id
        codes = [resolve_windows_vk(key, in_combo=len(keys) > 1) for key in keys]
        if None in codes:
            raise ValueError(f"Windows has no key {keys[codes.index(None)]!r}")
        if len(keys) > 1 or not takes_messages(self._class(field)):  # a posted Ctrl does not count as held
            return self._really(window, self._real_keys("hotkey", keys=keys))
        scan = self.user.MapVirtualKeyW(codes[0], 0) << 16
        self._post(field, WM_KEYDOWN, codes[0], 1 | scan)
        self._post(field, WM_KEYUP, codes[0], 1 | scan | 0xC0000000)


def turns(dx: int, dy: int, down: int, right: int) -> list[tuple[int, int]]:
    """Notches of the wheel: (`down` or `right`, amount). Windows counts up as positive, commands count down so."""
    return [(down, -120 if dy > 0 else 120)] * scroll_pixels_to_ticks(dy) + [(right, 120 if dx > 0 else -120)] * scroll_pixels_to_ticks(dx)


def packed(x: int, y: int) -> int:
    """Two positions in one message, negative ones too (a screen to the left of the main one)."""
    return (y & 0xFFFF) << 16 | (x & 0xFFFF)
