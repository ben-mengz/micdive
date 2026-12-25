"""No test observes or injects into a real desktop: all platform state is mocked."""
import asyncio

import pytest

from skydive_agent.actions import executor, macos_desktop as desktop
from skydive_agent.types import ActionCommand, ScreenFrame

ACTIVE = {"kCGSSessionOnConsoleKey": True, "kCGSessionLoginDoneKey": True}
CTX = (42, "org.edmore", 1, 1234)
FRAME = ScreenFrame(b"mock", 100, 100, desktop_context=CTX)


@pytest.mark.parametrize("session,pid,bundle,display,window,reason", [
    ({**ACTIVE, "CGSSessionScreenIsLocked": True}, 42, "org.edmore", 1, 1234, "locked"),
    (None, 42, "org.edmore", 1, 1234, "could not be verified"),
    ({**ACTIVE, "kCGSSessionOnConsoleKey": False}, 42, "org.edmore", 1, 1234, "inactive"),
    ({**ACTIVE, "kCGSessionLoginDoneKey": False}, 42, "org.edmore", 1, 1234, "incomplete"),
    (ACTIVE, 42, "com.apple.loginwindow", 1, 1234, "security interface"),
    (ACTIVE, 42, "com.apple.SecurityAgent", 1, 1234, "security interface"),
    (ACTIVE, 42, "org.edmore", 1, None, "window could not be verified"),
])
def test_secure_or_unverified_desktop_is_blocked(session, pid, bundle, display, window, reason):
    with pytest.raises(desktop.DesktopBlocked, match=reason):
        desktop.desktop_context(session, pid, bundle, display, window)


def test_same_desktop_context_is_accepted():
    assert desktop.desktop_context(ACTIVE, *CTX) == CTX


@pytest.mark.parametrize("current", [
    (43, "other.app", 1, 1234),
    (42, "org.edmore", 2, 1234),
    (42, "org.edmore", 1, 5678),
])
def test_revalidation_rejects_context_change(monkeypatch, current):
    monkeypatch.setattr(desktop, "read_desktop_context", lambda: current)
    with pytest.raises(desktop.DesktopBlocked, match="changed since observation"):
        desktop.require_desktop(CTX)


def test_absolute_coordinate_cannot_start_without_verified_frame(monkeypatch):
    # The synchronous path rejects before even importing or calling Quartz.
    monkeypatch.setattr(executor, "require_desktop", lambda *_: pytest.fail("unverified frame should fail first"))
    with pytest.raises(desktop.DesktopBlocked, match="no verified local screenshot"):
        executor.MacOSExecutor()._exec_quartz_sync("click", {"x": 20, "y": 30}, None)


def test_absolute_click_rechecks_after_initial_permission_check(monkeypatch):
    # Front window changes in the interval before the input thread begins.
    checks = []
    def verify(expected=None):
        checks.append(expected)
        if expected is not None:
            raise desktop.DesktopBlocked(desktop.BLOCKED + "foreground window changed")
        return CTX
    monkeypatch.setattr(executor, "require_desktop", verify)
    monkeypatch.setattr(executor, "check_macos_permissions", lambda: {"quartz_available": True, "accessibility": True})
    monkeypatch.setattr(executor.sys, "platform", "darwin")
    result = asyncio.run(executor.MacOSExecutor().execute(ActionCommand("click", {"x": 20, "y": 30}, "click 20 30"), FRAME))
    assert not result.ok and "foreground window changed" in result.error
    assert checks == [None, CTX]


def test_locked_screen_prevents_capture_before_quartz(monkeypatch):
    def locked(*_):
        raise desktop.DesktopBlocked(desktop.BLOCKED + "screen is locked")
    monkeypatch.setattr(executor, "require_desktop", locked)
    monkeypatch.setattr(executor, "_capture_via_quartz", lambda **_: pytest.fail("must not capture lock screen"))
    monkeypatch.setattr(executor.sys, "platform", "darwin")
    with pytest.raises(desktop.DesktopBlocked, match="locked"):
        executor.capture_macos_screen()


def test_capture_records_context_and_refuses_a_change_mid_capture(monkeypatch):
    monkeypatch.setattr(executor.sys, "platform", "darwin")
    monkeypatch.setattr(executor, "_capture_via_quartz", lambda **kwargs: ScreenFrame(b"mock", 100, 100))
    monkeypatch.setattr(desktop, "read_desktop_context", lambda: CTX)
    assert executor.capture_macos_screen().desktop_context == CTX
    states = iter([CTX, (42, "org.edmore", 1, 5678)])
    monkeypatch.setattr(desktop, "read_desktop_context", lambda: next(states))
    with pytest.raises(desktop.DesktopBlocked, match="changed since observation"):
        executor.capture_macos_screen()


def test_ax_direct_scroll_and_press_cannot_bypass_guard(monkeypatch):
    from skydive_agent.controls.macos import MacReader
    from skydive_agent.controls import macos
    reader = MacReader.__new__(MacReader)
    reader._desktop_context = CTX
    def locked(*_):
        raise desktop.DesktopBlocked(desktop.BLOCKED + "screen is locked")
    monkeypatch.setattr(macos, "require_desktop", locked)
    for act in (reader.rect, reader.scroll_into_view, reader.press):
        with pytest.raises(desktop.DesktopBlocked, match="locked"):
            act(object())


def test_foreground_window_must_overlap_selected_display():
    from types import SimpleNamespace as NS
    display = NS(origin=NS(x=1470, y=0), size=NS(width=1920, height=1080))
    assert desktop.intersects_display({"X": 1500, "Y": 20, "Width": 800, "Height": 600}, display)
    assert desktop.intersects_display({"X": 1400, "Y": 20, "Width": 800, "Height": 600}, display)
    assert not desktop.intersects_display({"X": 100, "Y": 20, "Width": 800, "Height": 600}, display)
    assert not desktop.intersects_display(None, display)


def test_quartz_unavailable_does_not_fall_back_to_wrong_display(monkeypatch):
    import sys
    from types import SimpleNamespace
    monkeypatch.setattr(executor.sys, "platform", "darwin")
    monkeypatch.setattr(executor, "_capture_via_quartz", lambda **_: None)
    monkeypatch.setattr(desktop, "read_desktop_context", lambda: CTX)
    monkeypatch.setitem(sys.modules, "Quartz", SimpleNamespace(CGGetActiveDisplayList=lambda *_: (0, (1, 2), 2)))
    monkeypatch.setattr(executor.subprocess, "run", lambda *_a, **_kw: pytest.fail("must not capture other display"))
    with pytest.raises(desktop.DesktopBlocked, match="could not capture the verified display"):
        executor.capture_macos_screen()
