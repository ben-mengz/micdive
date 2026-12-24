"""Control table: numbering, text form and actions on a numbered control."""
from __future__ import annotations

import asyncio

import pytest

from skydive_agent.actions.parser import parse_action_line
from skydive_agent.controls import ControlProvider, RawControl, RawWindow, TextLabel, format_changes, format_table, same_value
from skydive_agent.controls.actions import execute_on_control
from skydive_agent.controls.table import RefBook, build_table
from skydive_agent.types import ActionCommand, ActionResult, ScreenFrame

SCREEN = (0.0, 0.0, 1000.0, 500.0)


class FakeApp:
    """A window with a temperature field, its Set button and a reading; it also acts as mouse and keyboard."""

    def __init__(self, *, append: bool = False) -> None:
        self.field, self.applied, self.focus, self.selected = "5.00", "5.00", "", False
        self.append = append  # a field that ignores select-all
        self.log: list[str] = []

    def read_window(self, deadline: float) -> RawWindow:
        return RawWindow("Oven", "Oven control", [
            RawControl("field", f"Temperature (C) {self.applied} C actual", (100, 100, 100, 20), "field", self.field),
            RawControl("button", "Set", (210, 100, 40, 20), "set"),
            RawControl("button", "", (300, 100, 20, 20), "icon"),
            RawControl("field", "", (100, 200, 100, 20), "wd", "4.0"),
            RawControl("button", "Elsewhere", (1500, 100, 40, 20), "far"),
        ], [TextLabel("Timer (min)", (20, 200, 70, 20))], pid=7)

    def rect(self, handle):
        return {"field": (100, 100, 100, 20), "set": (210, 100, 40, 20), "wd": (100, 200, 100, 20)}[handle]

    def value(self, handle):
        return self.field if handle == "field" else None

    def scroll_into_view(self, handle):
        return True

    def close(self):
        pass

    async def execute(self, cmd: ActionCommand, frame: ScreenFrame | None = None) -> ActionResult:
        self.log.append(cmd.verb)
        a = cmd.args
        if cmd.verb == "click":
            x, y = a["x"], a["y"] / 2  # normalized 0..1000 on a 1000x500 screen
            self.focus = "field" if 100 <= x <= 200 and 100 <= y <= 120 else ""
            if 210 <= x <= 250 and 100 <= y <= 120:
                self.applied = f"{float(self.field):.2f}"
        elif cmd.verb == "hotkey":
            self.selected = not self.append
        elif cmd.verb == "type" and self.focus == "field":
            self.field = a["text"] if self.selected else self.field + a["text"]
        return ActionResult(command=cmd, ok=True)


def _table(app: FakeApp, book: RefBook | None = None):
    return build_table(app.read_window(0), book or RefBook(), screen=SCREEN)


@pytest.mark.parametrize("line, verb, args", [
    ("click #12", "click", {"ref": 12}),
    ("click [#12] right", "click", {"ref": 12, "button": "right"}),
    ('set #3 "12.5"', "set", {"ref": 3, "text": "12.5"}),
    ("set_value #3 12", "set", {"ref": 3, "text": "12"}),
    ("scroll #4 0 -300", "scroll", {"ref": 4, "dx": 0, "dy": -300}),
])
def test_parse_control_lines(line, verb, args):
    cmd = parse_action_line(line)
    assert cmd is not None and (cmd.verb, cmd.args) == (verb, args)


def test_table_keeps_what_can_be_used_and_names_fields_by_their_label():
    table = _table(FakeApp())
    assert [(c.ref, c.name) for c in table.controls] == [(1, "Temperature (C) 5.00 C actual"), (2, "Set"), (3, "Timer (min)")]
    text = format_table(table, lambda x, y: (x, y * 2))
    assert '#1 field "Temperature (C) 5.00 C actual" = "5.00" @150,220' in text


def test_numbers_stay_when_a_reading_in_the_name_changes():
    app, book = FakeApp(), RefBook()
    before = _table(app, book)
    app.field = app.applied = "12.00"
    after = _table(app, book)
    assert [c.ref for c in before.controls] == [c.ref for c in after.controls]
    assert '#1 field "Temperature (C) 12.00 C actual": = "5.00" -> = "12.00"' in format_changes(before, after)


def test_password_values_never_reach_the_model():
    raw = RawWindow("a", "b", [RawControl("field", "Password", (0, 0, 50, 20), value="hunter2", secure=True)])
    assert "hunter2" not in format_table(build_table(raw, RefBook()), lambda x, y: (x, y))


@pytest.mark.parametrize("wanted, read, same", [
    ("12", "12.00", True), ("12", "12.00 C", True), ("12", "5.0012", False), ("12", "10", False), ("a b", "a b", True),
])
def test_same_value(wanted, read, same):
    assert same_value(wanted, read) is same


async def _set(app: FakeApp, line: str) -> ActionResult:
    provider = ControlProvider(lambda: app, lambda: SCREEN)
    await provider.snapshot()
    res = await execute_on_control(
        parse_action_line(line), provider, app.execute,
        lambda x, y: provider.to_model(x, y, coord_space="normalized", frame=None), select_all_keys=["ctrl", "a"],
    )
    await provider.aclose()
    return res


def test_set_replaces_the_old_number_and_reads_it_back():
    app = FakeApp()
    res = asyncio.run(_set(app, 'set #1 "12"'))
    assert res.ok and app.field == "12" and 'now reads "12"' in res.note
    assert app.log[:3] == ["click", "hotkey", "type"]


def test_set_reports_a_field_that_does_not_hold_the_number():
    res = asyncio.run(_set(FakeApp(append=True), 'set #1 "12"'))
    assert not res.ok and '5.0012' in res.error


def test_unknown_number_is_an_error_without_a_click():
    app = FakeApp()
    res = asyncio.run(_set(app, "click #99"))
    assert not res.ok and app.log == []


def test_a_reader_that_fails_leaves_the_screenshot_mode():
    def broken():
        raise PermissionError("off")

    async def run():
        provider = ControlProvider(broken, lambda: SCREEN)
        return await provider.snapshot(), provider.last_error

    table, error = asyncio.run(run())
    assert table is None and "off" in error


class _FakeAX:
    """Chrome as seen through the Accessibility API: the request is answered with an error but obeyed, and the page
    shows up only after a few looks."""

    def __init__(self, looks_until_page: int = 3) -> None:
        self.on = False
        self.looks = looks_until_page

    def GetAttribute(self, element, name):
        return self.on if name == "AXEnhancedUserInterface" else None

    def SetAttribute(self, element, name, value):
        if name == "AXEnhancedUserInterface":
            self.on = value
        return False

    def GetEarlyTraversalBatch(self, element):
        if element == "window":
            self.looks -= 1
            return {"role": "AXWindow", "children": ["page"] if self.on and self.looks <= 0 else []}
        return {"role": "AXWebArea", "children": []}


def _mac_reader(monkeypatch, ax):
    from skydive_agent.controls import macos

    monkeypatch.setattr(macos, "_is_chromium", lambda pid: True)
    monkeypatch.setattr(macos, "own_process_ids", lambda: set())
    reader = macos.MacReader.__new__(macos.MacReader)
    reader.ax, reader._web_asked, reader._web_due, reader._first_read = ax, {}, {}, True
    return macos, reader


def test_mac_waits_for_the_page_although_chrome_answers_with_an_error(monkeypatch):
    ax = _FakeAX()
    _, reader = _mac_reader(monkeypatch, ax)
    reader._ask_for_web_controls(7, "app")
    assert ax.on and reader._wait_for_page(7, "window") and not reader._web_due
    reader.close()
    assert not ax.on  # what was switched on is switched off again


def test_mac_later_read_returns_in_time_and_says_the_page_is_missing(monkeypatch):
    macos, reader = _mac_reader(monkeypatch, _FakeAX(looks_until_page=10**6))
    monkeypatch.setattr(macos, "WEB_WAIT_LATER_S", 0.1)
    reader._first_read = False
    reader._ask_for_web_controls(7, "app")
    assert not reader._wait_for_page(7, "window")
    assert 7 in reader._web_due  # the next read looks again


def test_mac_control_cut_to_a_strip_counts_as_scrolled_out():
    from skydive_agent.controls.macos import _cut_off

    assert _cut_off((105, 356, 148, 1)) and not _cut_off((105, 356, 148, 22)) and not _cut_off((5, 5, 1, 1))


def test_mac_shortcut_releases_its_modifier(monkeypatch):
    """macOS keeps the flags of the last event: after cmd+a, typed text would still count as cmd+key."""
    import sys
    import types

    from skydive_agent.actions.executor import MacOSExecutor

    posted: list[dict] = []
    quartz = types.SimpleNamespace(
        kCGEventFlagMaskCommand=1, kCGEventFlagMaskControl=2, kCGEventFlagMaskAlternate=4, kCGEventFlagMaskShift=8,
        kCGEventSourceUserData=0, kCGHIDEventTap=0,
        CGEventCreateKeyboardEvent=lambda source, code, down: {"code": code, "down": down, "flags": None},
        CGEventSetIntegerValueField=lambda event, field, value: None,
        CGEventSetFlags=lambda event, flags: event.update(flags=flags),
        CGEventPost=lambda tap, event: posted.append(event),
    )
    monkeypatch.setitem(sys.modules, "Quartz", quartz)
    MacOSExecutor()._press_keys_sync(["cmd", "shift", "a"])
    assert [(e["code"], e["down"], e["flags"]) for e in posted] == [(0, True, 9), (0, False, 9), (55, False, 0), (56, False, 0)]


class _FakeList:
    """The native list of the Mac test: opened over its field at the top of the screen, "Small" is scrolled out above
    the visible part (in the menu bar) and "Medium" lies under the scroll arrow. Boxes as macOS reported them: the
    list's box is its visible part, its window is larger by the shadow, its entries go on beyond both."""

    ROWS = {"Small": 18, "Medium": 42, "Large": 66, "Huge": 90}

    def __init__(self, native: bool = True) -> None:
        self.native, self.pressed = native, []

    @staticmethod
    def _box(x, y, w, h):
        from types import SimpleNamespace

        return SimpleNamespace(left=x, top=y, right=x + w, bottom=y + h)

    def GetRect(self, element):
        return self._box(1000, self.ROWS[element], 170, 24)

    def GetOnScreenWindows(self):
        from types import SimpleNamespace

        windows = [SimpleNamespace(layer=24, bounds=self._box(0, 0, 1470, 33))]
        if self.native:
            windows.append(SimpleNamespace(layer=101, bounds=self._box(925, -42, 320, 236)))
        return windows

    def GetEarlyTraversalBatch(self, element):
        early = {"hidden": False, "subrole": "", "title_ui_element": None, "help": "", "enabled": True, "children": []}
        if element == "list":
            return {**early, "role": "AXMenu", "rect": self._box(1000, 33, 170, 86) if self.native else self._box(1000, 18, 170, 96), "children": list(self.ROWS)}
        return {**early, "role": "AXMenuItem", "rect": self.GetRect(element)}

    def GetLateTraversalBatch(self, element, role=None):
        return {"title": element, "description": "", "placeholder": "", "value": None, "expanded": None, "identifier": ""}

    def PerformAction(self, element, action):
        self.pressed.append((element, action))
        return True


@pytest.mark.parametrize("native, in_view", [(True, {"Large", "Huge"}), (False, {"Large", "Huge"})])
def test_mac_entries_outside_the_visible_part_of_a_list_count_as_scrolled_out(monkeypatch, native, in_view):
    import time

    macos, reader = _mac_reader(monkeypatch, _FakeList(native))
    controls: list[RawControl] = []
    window = (0, 33, 1470, 60 if native else 900)  # a native list may reach beyond the window, a page's menu may not
    assert reader._walk("list", window, controls, [], time.monotonic() + 5)
    assert [c.name for c in controls] == ["Small", "Medium", "Large", "Huge"]
    assert {c.name for c in controls if c.onscreen} == in_view


class ListApp(FakeApp):
    """One entry of a list that is scrolled out above it; `scrolls` and `presses` say what the app can do about it."""

    def __init__(self, *, scrolls: bool, presses: bool = False, listed_in_view: bool = False) -> None:
        super().__init__()
        self.y, self.scrolls, self.presses, self.listed = -30, scrolls, presses, listed_in_view
        self.clicks: list[float] = []

    def read_window(self, deadline: float) -> RawWindow:
        shown, self.listed = self.listed, False
        return RawWindow("Oven", "Oven control", [
            RawControl("menuitem", "Small", (100, 100 if shown else self.y, 100, 20), "jeol", onscreen=shown or self.y >= 0),
        ], pid=7)

    def rect(self, handle):
        return (100, self.y, 100, 20)

    def scroll_into_view(self, handle):
        if self.scrolls:
            self.y = 60
        return True  # apps say so even when nothing moved

    def press(self, handle):
        return self.presses

    async def execute(self, cmd, frame=None):
        self.clicks.append(cmd.args["y"] / 2)
        return ActionResult(command=cmd, ok=True)


@pytest.mark.parametrize("app, ok, clicks", [
    (ListApp(scrolls=True), True, [70]),  # brought into view, then clicked where it is now
    (ListApp(scrolls=False, presses=True), True, []),  # chosen without the mouse
    (ListApp(scrolls=False), False, []),  # an error, no click beside the list
    (ListApp(scrolls=False, listed_in_view=True), False, []),  # it moved out after the list was read
])
def test_an_entry_out_of_view_is_never_clicked_blindly(app, ok, clicks):
    async def run():
        provider = ControlProvider(lambda: app, lambda: SCREEN)
        table = await provider.snapshot()
        cmd = ActionCommand("click", {"ref": table.controls[0].ref}, raw="click #1")
        try:
            return await execute_on_control(cmd, provider, app.execute,
                                            lambda x, y: provider.to_model(x, y, coord_space="normalized", frame=None),
                                            select_all_keys=["cmd", "a"])
        finally:
            await provider.aclose()

    res = asyncio.run(run())
    assert res.ok is ok and app.clicks == clicks, res
    assert ok or "out of view" in res.error
