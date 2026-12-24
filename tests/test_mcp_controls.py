"""The MCP server with the control table: lists, numbered actions, cancellation, clean stdout."""
from __future__ import annotations

import asyncio
import io
import json
import sys

import pytest
from test_control_table import SCREEN, FakeApp

import skydive_agent.mcp_server as mcp
from skydive_agent.controls import ControlProvider
from skydive_agent.types import ActionResult, ScreenFrame


@pytest.fixture
def served(monkeypatch):
    monkeypatch.setenv("SKYDIVE_MCP_DESKTOP_ONLY", "1")
    monkeypatch.setenv("SKYDIVE_MCP_COORD_SPACE", "normalized")
    app = FakeApp()
    monkeypatch.setattr(mcp, "make_platform_executor", lambda **_: app)
    monkeypatch.setattr(mcp, "MacOSExecutor", lambda **_: app)
    srv = mcp.SkydiveMCPServer(controls=ControlProvider(lambda: app, lambda: SCREEN))
    shot = ScreenFrame(jpeg_bytes=b"jpeg", width=1000, height=500, seq=1)

    def capture(*_a, **_k):
        srv._latest_frame, srv._latest_target = shot, srv._target
        return shot

    monkeypatch.setattr(srv, "_capture", capture)
    return srv, app


def _call(srv, name, **args):
    return asyncio.run(srv.handle_tool_call(name, {"settle_ms": 0, **args}))


def test_screenshot_comes_with_the_list(served):
    srv, _ = served
    res = _call(srv, "computer_screenshot")
    assert [c["type"] for c in res["content"]] == ["text", "image"]
    assert '= "5.00" @150,220' in res["content"][0]["text"]


def test_set_and_click_by_number_report_what_changed(served):
    srv, app = served
    listed = _call(srv, "computer_controls")["content"]
    assert len(listed) == 1 and '#2 button "Set"' in listed[0]["text"]
    res = _call(srv, "computer_action", commands=['set #1 "12"', "click #2"])
    text = res["content"][0]["text"]
    assert not res["isError"] and app.applied == "12.00"
    assert 'now reads "12"' in text and "Changed by the last action" in text


def test_a_failed_command_stops_the_rest(served):
    srv, app = served
    _call(srv, "computer_controls")
    res = _call(srv, "computer_action", commands=["click #99", 'type "x"'])
    assert res["isError"] and "1 command(s) were not executed" in res["content"][0]["text"] and app.log == []
    res = _call(srv, "computer_action", commands=["click #2", "frobnicate"])
    assert res["isError"] and "Nothing was executed" in res["content"][0]["text"] and app.log == []


def test_a_list_of_commands_sent_as_text_is_understood(served):
    srv, app = served
    _call(srv, "computer_controls")
    assert not _call(srv, "computer_action", commands='["click #2", "click #1"]')["isError"]
    assert app.log == ["click", "click"]


def test_an_action_is_reported_even_without_a_screenshot_afterwards(served, monkeypatch):
    srv, _ = served
    _call(srv, "computer_controls")

    def refuse(*_a, **_k):
        raise RuntimeError("no screen permission")

    monkeypatch.setattr(srv, "_capture", refuse)
    res = _call(srv, "computer_action", commands="click #2")
    assert not res["isError"] and "No screenshot: no screen permission" in res["content"][0]["text"]


def test_desktop_only_hides_phone_files_and_delegation(served, tmp_path):
    srv, _ = served
    tools = asyncio.run(srv.handle_message({"id": 1, "method": "tools/list"}))["result"]["tools"]
    assert {t["name"] for t in tools} == {"computer_screenshot", "computer_action", "computer_open", "computer_controls"}
    text = json.dumps(tools)
    for word in ("adb", "phone", "Phone", "save_path", "pixel coordinates"):
        assert word not in text
    _call(srv, "computer_screenshot", save_path=str(tmp_path / "x.jpg"), target="phone")
    assert not list(tmp_path.iterdir())
    assert _call(srv, "computer_delegate", goal="x")["isError"]


def test_cancellation_stops_a_running_batch_and_stdout_stays_clean(monkeypatch):
    done: list[str] = []

    class Slow:
        async def execute(self, cmd, frame):
            print("chatter")
            done.append(cmd.raw)
            await asyncio.sleep(0.05)
            return ActionResult(command=cmd, ok=True)

    monkeypatch.setenv("SKYDIVE_CONTROL_TABLE", "0")
    monkeypatch.setattr(mcp, "make_platform_executor", lambda **_: Slow())
    monkeypatch.setattr(mcp, "MacOSExecutor", lambda **_: Slow())
    monkeypatch.setattr(mcp.SkydiveMCPServer, "_capture", lambda *_a, **_k: None)

    def call(i):
        return {"jsonrpc": "2.0", "id": i, "method": "tools/call", "params": {"name": "computer_action", "arguments": {
            "commands": ["click 1 1"] * 20, "return_screenshot": False, "settle_ms": 0}}}

    async def lines():
        yield json.dumps(call(1)).encode()
        yield json.dumps(call(2)).encode()
        await asyncio.sleep(0.12)
        for i in (2, 1):
            yield json.dumps({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": i}}).encode()

    out = io.StringIO()
    monkeypatch.setattr(sys, "stdout", out)
    monkeypatch.setattr(mcp, "_read_stdio_lines", lines)
    asyncio.run(mcp._serve_stdio())
    replies = [json.loads(ln) for ln in out.getvalue().splitlines()]
    assert [r["id"] for r in replies] == [1] and "Stopped" in replies[0]["result"]["content"][0]["text"]
    assert 1 <= len(done) <= 5


def test_without_the_control_table_nothing_mentions_it(monkeypatch):
    monkeypatch.setenv("SKYDIVE_CONTROL_TABLE", "0")
    monkeypatch.setattr(mcp, "make_platform_executor", lambda **_: None)
    monkeypatch.setattr(mcp, "MacOSExecutor", lambda **_: None)
    srv = mcp.SkydiveMCPServer()
    for method in ("initialize", "tools/list"):
        assert "#N" not in json.dumps(asyncio.run(srv.handle_message({"id": 1, "method": method})))


def test_a_list_that_cannot_be_read_says_why(served):
    srv, app = served

    def broken(_deadline):
        raise PermissionError("accessibility is off")

    app.read_window = broken
    assert "accessibility is off" in _call(srv, "computer_controls")["content"][0]["text"]


@pytest.mark.parametrize("between, clicks", [([], 1), (['type "Express"'], 1), (['type "Express"', "press enter"], 2)])
def test_no_click_while_a_dropdown_list_is_open(served, monkeypatch, between, clicks):
    """The first click outside an open list only closes it, so "Save" would be reported as clicked and do nothing."""
    srv, app = served
    done = []

    async def execute(_exe, cmd, _target):
        done.append(cmd.raw)
        return ActionResult(command=cmd, ok=True, note='#1 combobox "Shipping"' if cmd.raw == "click #1" else "")

    monkeypatch.setattr(srv, "_execute", execute)
    out = _call(srv, "computer_action", commands=["click #1", *between, "click #2"])
    assert sum(raw.startswith("click") for raw in done) == clicks
    assert out["isError"] == (clicks == 1)
