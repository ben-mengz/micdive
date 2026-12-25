"""Voice control: what is said in several breaths belongs together, and a stop word stops."""

import asyncio
import json
import os
import queue
from unittest.mock import AsyncMock

import pytest

from skydive_agent import voice
from skydive_agent.agent.runtime import SkyDiveRuntime
from skydive_agent.api.skydive_session import _TAKES_BACK, SkydiveAppSession, _join_spoken
from skydive_agent.audio.asr import MockASR
from skydive_agent.config import AppConfig
from skydive_agent.types import ActionCommand, ActionResult


def make_session(tmp_path, act_while_speaking):
    cfg = AppConfig()
    cfg.context.runs_dir = str(tmp_path)
    cfg.agent.act_while_speaking = act_while_speaking
    session = SkydiveAppSession(voice.LocalClient(lambda kind, **data: None), SkyDiveRuntime(cfg, llm=object(), asr=MockASR()))
    session.runtime.submit_text = AsyncMock()
    return session


def goals(session):
    return [call.args[0] for call in session.runtime.submit_text.await_args_list]


def test_second_breath_is_added_to_the_unfinished_task(tmp_path):
    async def scenario():
        session = make_session(tmp_path, True)
        await session._start_task("set the quantity to 37", source="voice")
        await session._start_task("save the order", source="voice")
        await session._close_active_tasks("done", outcome="completed")
        await session._start_task("open the menu", source="voice")
        return goals(session)

    first, second, third = asyncio.run(scenario())
    assert first == "set the quantity to 37"
    assert second.startswith("set the quantity to 37\nsave the order\n")
    assert third == "open the menu"


def test_without_the_setting_new_words_replace_the_task(tmp_path):
    async def scenario():
        session = make_session(tmp_path, False)
        await session._start_task("set the quantity to 37", source="voice")
        await session._start_task("save the order", source="voice")
        return goals(session)

    assert asyncio.run(scenario()) == ["set the quantity to 37", "save the order"]


def test_what_is_done_belongs_to_its_request_only(tmp_path):
    async def scenario():
        session = make_session(tmp_path, True)
        runtime = session.runtime
        await session._start_task("open the valve", source="voice")
        runtime.done_so_far.append(["click #3", "ok"])
        await session._start_task("turn on the beam", source="voice")
        same_request = runtime._done_note()
        await session._close_active_tasks("done", outcome="completed")
        await session._start_task("close the valve", source="voice")
        return same_request, runtime._done_note()

    same_request, new_request = asyncio.run(scenario())
    assert "click #3 -> ok" in same_request
    assert new_request == ""


def test_one_sentence_is_passed_on_unchanged():
    assert _join_spoken(["save"]) == "save"


@pytest.mark.parametrize("text", ["No, the other one", "wait", "Stop it", "不对", "等一下", "停"])
def test_words_that_take_back_keep_the_task_paused(text):
    assert _TAKES_BACK.match(text)


@pytest.mark.parametrize("text", ["Note the value", "now save", "then save it", "然后保存"])
def test_other_words_let_it_go_on(text):
    assert not _TAKES_BACK.match(text)


@pytest.mark.parametrize("text,stops", [("Stop.", True), ("停下来。", True), ("Never mind!", True), ("Stop the recording", False)])
def test_stop_words(text, stops):
    assert voice.is_stop_word(text) is stops


def test_spoken_stop_cancels_the_task():
    async def scenario():
        client = voice.LocalClient(lambda kind, **data: None)
        for final in (False, True):
            await client.send_text(json.dumps({"type": "live.transcript", "data": {"text": "Stop.", "final": final}}))
        assert client.inbox.qsize() == 1  # only once the word is certain
        return json.loads((await client.receive())["text"])

    assert asyncio.run(scenario())["type"] == "computer.input.nack"


def test_esc_twice_ends_voice_control():
    async def scenario():
        client = voice.LocalClient(lambda kind, **data: None)
        await client.send_text(json.dumps({"type": "live.state", "data": {"on": True}}))
        await client.send_text(json.dumps({"type": "live.state", "data": {"on": False}}))
        return client.inbox.qsize(), (await client.receive())["type"]

    assert asyncio.run(scenario()) == (1, "websocket.disconnect")


def test_no_proxy_entry_that_httpx_rejects_is_dropped(monkeypatch):
    monkeypatch.setenv("NO_PROXY", "localhost,::1,[::1]")
    voice.drop_bracketed_no_proxy()
    assert os.environ["NO_PROXY"] == "localhost,::1"


def test_names_the_outermost_app():
    processes = """\
    1     0 /sbin/launchd
  100     1 /Applications/Some Chat.app/Contents/MacOS/Some Chat
  200   100 /Applications/Some Chat.app/Contents/Frameworks/Helper.app/Contents/MacOS/Helper
  300   200 /Users/me/.local/bin/uv
  400   300 /Users/me/python/bin/python3.12
"""
    assert voice.responsible_app(processes, 400) == "Some Chat"
    assert voice.responsible_app(processes, 1) == ""


def test_the_voice_rules_reach_the_model(tmp_path):
    session = make_session(tmp_path, True)
    session.runtime.cfg.agent.extra_instructions = voice.VOICE_RULES
    assert session.runtime._system_prompt().endswith(voice.VOICE_RULES)


def test_waits_until_everything_is_allowed(monkeypatch):
    answers = iter([["Accessibility", "Screen Recording"], ["Screen Recording"], ["Screen Recording"], []])
    monkeypatch.setattr(voice, "missing_permissions", lambda: next(answers))
    monkeypatch.setattr(voice, "ask_for_permissions", lambda missing: " and ".join(missing))
    monkeypatch.setattr(voice.asyncio, "sleep", AsyncMock())
    told = []
    assert asyncio.run(voice.wait_for_permissions(lambda kind, text: told.append((kind, text)), queue.Queue()))
    assert told == [("needs", "Accessibility and Screen Recording"), ("needs", "Screen Recording")]


def test_the_user_can_give_up_waiting(monkeypatch):
    monkeypatch.setattr(voice, "missing_permissions", lambda: ["Accessibility"])
    monkeypatch.setattr(voice, "ask_for_permissions", lambda missing: "")
    monkeypatch.setattr(voice.asyncio, "sleep", AsyncMock())
    commands = queue.Queue()
    commands.put("quit")
    assert not asyncio.run(voice.wait_for_permissions(lambda kind, text: None, commands))


def test_nothing_starts_before_the_sentence_ends(tmp_path, monkeypatch):
    monkeypatch.setattr(voice, "ensure_silero", lambda: "")
    cfg = voice.make_config(str(tmp_path))
    assert not cfg.agent.early_action_on_partial and cfg.agent.heard_not_typed


def test_the_same_button_can_be_clicked_twice(tmp_path):
    """"Two steps up" needs it."""

    async def scenario():
        runtime = make_session(tmp_path, True).runtime
        runtime.executor.execute = AsyncMock(side_effect=lambda action, frame: ActionResult(command=action))
        for _ in range(2):
            assert (await runtime._execute(ActionCommand("click", {"x": 20, "y": 5}, "click 20 5"))).ok
        assert runtime.executor.execute.await_count == 2

    asyncio.run(scenario())
