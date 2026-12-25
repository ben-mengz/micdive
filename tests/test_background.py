"""The shared part of working in the background, with an invented system. Nothing here touches a real window."""
import asyncio
from contextlib import nullcontext

import pytest
from PIL import Image

from skydive_agent import background
from skydive_agent.background import Desk, Gone, Window, best_match, between, path_of
from skydive_agent.background.windows import packed, takes_messages, turns
from skydive_agent.controls.actions import execute_on_control
from skydive_agent.controls.provider import ControlProvider
from skydive_agent.controls.table import RawControl, RawWindow, entry_named
from skydive_agent.types import ActionCommand

SEM = Window(1, 10, "EDMORE", "SEM twin", (100, 50, 400, 200))
TEM = Window(2, 10, "EDMORE", "TEM twin", (0, 0, 800, 600))
WORD = Window(3, 20, "Word", "Letter", (0, 0, 1000, 800))


class Invented:
    def __init__(self, *windows):
        self.open = list(windows)
        self.did = []

    def windows(self):
        return list(self.open)

    def find(self, window_id):
        return next((w for w in self.open if w.id == window_id), None)

    def picture(self, window):
        return Image.new("RGB", (int(window.bounds[2]) * 2, int(window.bounds[3]) * 2))

    def launch(self, name):
        if name != "Notes":
            return 0
        self.open.append(Window(9, 90, "Notes", "Notes", (0, 0, 300, 300)))
        return 90

    def hold(self, window):
        return nullcontext()

    def __getattr__(self, what):
        return lambda window, *args: self.did.append((what, window.id, *args))


def desk_with(*windows):
    system = Invented(*windows)
    desk = Desk(system)
    desk.begin()
    return desk, system


def look(desk):
    return desk.capture(max_edge=400, jpeg_quality=60, seq=1)


def act(desk, verb, frame, **args):
    return asyncio.run(desk.execute(ActionCommand(verb, args, verb), frame, "pixel"))


def test_a_click_goes_to_the_window_of_the_screenshot_although_another_one_covers_it():
    desk, system = desk_with(SEM, WORD)
    frame = look(desk)
    assert (frame.width, frame.height) == (400, 200)
    system.open = [WORD, SEM]  # the user goes on in Word
    assert act(desk, "click", frame, x=0, y=0).ok
    assert system.did == [("click", 1, (100, 50), "left", 1)]


def test_the_window_may_move_but_not_change_its_size():
    desk, system = desk_with(SEM)
    frame = look(desk)
    system.open = [Window(1, 10, "EDMORE", "SEM twin", (300, 70, 400, 200))]
    assert act(desk, "click", frame, x=0, y=0).ok
    assert system.did[-1][2] == (300, 70)
    system.open = [Window(1, 10, "EDMORE", "SEM twin", (300, 70, 500, 200))]
    assert "size" in act(desk, "click", frame, x=0, y=0).error


def test_a_dialog_takes_over_until_it_is_closed_and_is_looked_at_before_anything_is_typed():
    desk, system = desk_with(SEM, TEM)
    frame = look(desk)
    act(desk, "click", frame, x=5, y=5)
    dialog = Window(7, 10, "EDMORE", "Save?", (0, 0, 200, 100))
    system.open.insert(0, dialog)
    typed = act(desk, "type", frame, text="hello")
    assert not typed.ok and "another window" in typed.error
    assert [what for what, *_ in system.did] == ["click"]
    assert act(desk, "type", look(desk), text="hello").ok
    system.open.remove(dialog)
    assert desk.current().id == SEM.id


def test_a_window_that_the_user_opens_changes_nothing(monkeypatch):
    desk, system = desk_with(SEM)
    look(desk)
    system.open.insert(0, TEM)
    assert desk.current().id == SEM.id


def test_nothing_is_typed_into_the_next_window_when_its_own_was_closed():
    desk, system = desk_with(SEM, WORD)
    frame = look(desk)
    system.open = [WORD]
    assert not act(desk, "type", frame, text="secret").ok
    assert system.did == []
    assert desk.current().id == WORD.id
    system.open = []
    with pytest.raises(Gone):
        desk.current()


def test_open_app_finds_a_window_by_its_title_or_starts_the_program():
    desk, system = desk_with(WORD, SEM, TEM)
    assert "SEM twin" in act(desk, "open_app", None, text="sem twin").note
    assert desk.current().id == SEM.id
    assert act(desk, "open_app", None, text="Notes").ok
    assert desk.current().id == 9
    assert not act(desk, "open_app", None, text="Nothing").ok


def test_its_own_windows_are_never_the_one_to_work_in():
    desk, _ = desk_with(Window(5, 50, "MicDive", "MicDive", (0, 0, 500, 500)), WORD)
    assert desk.current().id == WORD.id
    assert "MicDive" not in desk.note()


def test_the_light_shows_only_what_the_user_can_see():
    desk, system = desk_with(SEM, WORD)
    act(desk, "click", look(desk), x=10, y=10)
    assert desk.light() is not None
    system.open = [WORD, SEM]
    assert desk.light() is None


def test_names_of_windows():
    windows = [WORD, TEM, SEM]
    assert best_match("EDMORE", windows) is TEM
    assert best_match("EDMORE SEM", windows) is SEM
    assert best_match("wor", windows) is None
    assert best_match("", windows) is None


def test_names_of_entries():
    assert entry_named("save as", ["Save", "Save As…"]) == 1
    assert entry_named("10 kV", ["5 kV", "10 kV", "110 kV"]) == 1
    assert entry_named("kV", ["5 kV", "10 kV"]) is None


def test_ways():
    assert len(between([(0, 0), (120, 0)])) == 11
    ring = path_of("circle", {"cx": 10, "cy": 10, "r": 5}, lambda x, y: (x, y))
    assert ring[0] == pytest.approx(ring[-1]) and ring[0] == (15, 10)


def test_windows_messages():
    assert takes_messages("Edit") and not takes_messages("Chrome_RenderWidgetHostHWND")
    assert packed(-1, 2) == 0x2FFFF
    assert turns(0, 120, 1, 2) == [(1, -120)] * 2
    assert turns(-60, 0, 1, 2) == [(2, -120)]


class Reader:
    def __init__(self):
        self.calls = []

    def read_window(self, deadline):
        return RawWindow("EDMORE", "SEM twin", [
            RawControl("combobox", "Detector", (110, 60, 50, 20), handle="list", value="SE"),
            RawControl("button", "Beam", (110, 90, 50, 20), handle="beam"),
            RawControl("field", "Voltage", (110, 120, 50, 20), handle="field", value="5"),
        ], pid=10)

    def rect(self, handle):
        return {"list": (110, 60, 50, 20), "beam": (110, 90, 50, 20), "field": (110, 120, 50, 20)}[handle]

    def value(self, handle):
        return "10"

    def entries(self, handle):
        return ["SE", "BSE"] if handle == "list" else None

    def choose(self, handle, entry):
        return f'chose "{entry}"' if entry == "BSE" else f'no single entry is called "{entry}"'

    def push(self, handle):
        self.calls.append(handle)
        return handle == "beam" or None

    def fill(self, handle, text):
        return True


def test_controls_without_the_pointer(monkeypatch):
    desk, _ = desk_with(SEM)
    monkeypatch.setattr(background, "_desk", desk)
    reader = Reader()
    pointer = []

    async def execute(cmd):
        pointer.append(cmd.verb)
        return __import__("skydive_agent.types", fromlist=["ActionResult"]).ActionResult(cmd)

    async def run():
        provider = ControlProvider(lambda: reader, lambda: desk.current().bounds)
        table = await provider.snapshot()
        number = {c.name: c.ref for c in table.controls}

        async def do(verb, name, **args):
            cmd = ActionCommand(verb, {"ref": number[name], **args}, verb)
            return await execute_on_control(cmd, provider, execute, lambda x, y: (x, y), select_all_keys=["cmd", "a"])

        results = [await do("click", "Detector"), await do("set", "Detector", text="BSE"), await do("set", "Detector", text="X"),
                   await do("click", "Beam"), await do("set", "Voltage", text="10"), await do("right_click", "Beam")]
        await provider.aclose()
        return results

    entries, chosen, unknown, pressed, filled, right = asyncio.run(run())
    assert "SE | BSE" in entries.note
    assert chosen.ok and 'chose "BSE"' in chosen.note
    assert not unknown.ok
    assert pressed.ok and filled.ok and "now reads" in filled.note
    assert right.ok and pointer == ["right_click"]
