"""What voice control shows: sizes, buttons, and that it gets out of the way."""

import asyncio
import queue
import threading
import time

import numpy as np
import pytest

from skydive_agent import voice
from skydive_agent.overlay import look


def run(drop, start, seconds):
    for i in range(int(seconds * 30)):
        picture = drop.frame(start + i / 30)
    return picture


def test_buttons_are_where_they_are_drawn():
    drop = look.Drop(1)
    drop.tell("ready", "Listening", 0)
    picture = run(drop, 0, 2)
    assert picture.shape == (drop.height, drop.width, 4)
    for name, (x, y) in drop._buttons().items():
        assert drop.button(x, y) == name
        assert picture[int(y), int(x), 3] > 200
    assert drop.button(5, 5) == ""
    assert picture[5, 5, 3] == 0


def test_a_long_message_fits():
    drop = look.Drop(1)
    drop.tell("needs", "Please switch on Microscopy Hackathon 3 under Accessibility and Screen Recording. " * 3, 0)
    run(drop, 0, 3)
    x, y, width, height = drop._pill()
    assert len(drop.lines) > 3
    assert x >= 0 and x + width <= drop.width and y - 2 * look.ABOVE_PILL >= 0 and y + height <= drop.height


def test_what_was_said_stays_while_it_works_then_it_listens_again():
    drop = look.Drop(1)
    drop.tell("ready", "Listening", 0)
    drop.tell("heard", "Save it.", 1)
    drop.tell("state", "Working", 2)
    run(drop, 2, 4)
    assert (drop.mode, drop.lines) == ("acting", ["Save it."])
    drop.tell("state", "Listening", 6)
    assert (drop.mode, drop.lines) == ("listening", ["Listening"])


def test_it_is_calm_only_in_silence():
    drop = look.Drop(1)
    drop.tell("ready", "Listening", 0)
    run(drop, 0, 2)
    assert drop.calm(2)
    drop.level = 0.8
    run(drop, 2, 0.2)
    assert not drop.calm(2.2)


def test_the_end_of_long_speech_is_shown():
    face = look.font_for("a", 14)
    text = look.newest("one two three " * 20 + "last", face, 100)
    assert text.startswith("…") and text.endswith("last") and face.getlength(text) <= 100


def test_the_light_appears_only_while_it_works():
    halo = look.Halo(1)
    assert halo.frame(0, (10, 10)) is None
    halo.tell("act", "click", 1)
    pictures = [halo.frame(1 + i / 30, (10, 10)) for i in range(120)]
    assert pictures[10] is not None and pictures[-1] is None


@pytest.mark.parametrize("amplitude, low, high", [(0, 0, 0), (0.1, 0.5, 1)])
def test_loudness(amplitude, low, high):
    samples = (np.sin(np.arange(720) / 5) * amplitude * 32767).astype(np.int16)
    assert low <= voice.loudness(samples.tobytes()) <= high


def test_it_steps_aside_before_a_click():
    from skydive_agent.overlay import VoiceOverlay

    overlay = VoiceOverlay.__new__(VoiceOverlay)
    overlay.aside = overlay._is_aside = False

    async def scenario():
        waiting = asyncio.create_task(overlay.step_aside(True))
        await asyncio.sleep(0.03)
        assert overlay.aside and not waiting.done()
        overlay._is_aside = True
        await asyncio.wait_for(waiting, 0.1)

    asyncio.run(scenario())


def test_windows_hides_interactive_surface_before_ack():
    from unittest.mock import Mock
    from skydive_agent.overlay.screen import WindowsWindow
    bar = WindowsWindow.__new__(WindowsWindow)
    bar.clickable = bar.shown = True
    bar.screen, bar.id = Mock(), 17
    bar.draw(None, 0, 0, [])
    bar.screen.user.ShowWindow.assert_called_once_with(17, 0)
    assert not bar.shown


def test_overlay_timeout_blocks_action():
    import asyncio
    import pytest
    from skydive_agent.overlay import VoiceOverlay
    overlay = VoiceOverlay.__new__(VoiceOverlay)
    overlay.aside = overlay._is_aside = False
    with pytest.raises(TimeoutError):
        asyncio.run(overlay.step_aside(True))
    assert not overlay.aside


def test_a_message_during_a_click_does_not_bring_it_back():
    from skydive_agent.overlay import VoiceOverlay

    class Screen:
        def __init__(self):
            self.solid = []

        def draw(self, picture, x, y, solid):
            self.solid.append(bool(solid))

        def events(self, bar):
            return []

        def pointer(self):
            return (0, 0)

        def hide(self):
            pass

        close = hide

    overlay = VoiceOverlay.__new__(VoiceOverlay)
    overlay.updates, overlay.commands = queue.Queue(), queue.Queue()
    overlay.level, overlay.x, overlay.y = 0.0, 0, 0
    overlay.aside, overlay._is_aside = True, False
    overlay.drop, overlay.halo = look.Drop(1), look.Halo(1)
    overlay.screen = overlay.bar = overlay.glow = Screen()
    for kind, text in (("state", "Listening"), ("task", "Save it."), ("state", "Listening again")):
        overlay.updates.put((kind, text))
    worker = threading.Thread(target=time.sleep, args=(0.4,))
    worker.start()
    overlay.show(worker)
    assert overlay.screen.solid and not any(overlay.screen.solid)
