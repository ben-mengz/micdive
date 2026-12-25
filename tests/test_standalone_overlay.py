"""Standalone desktop agent must restore the overlay after interruption."""
import asyncio
import importlib.util
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, call

import pytest

spec = importlib.util.spec_from_file_location("desktop_agent", Path(__file__).parents[1] / "desktop" / "python" / "agent.py")
agent = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent)


@pytest.mark.parametrize("ending", ["task.completed", "task.stopped"])
def test_interrupted_action_restores_overlay(ending):
    bar = SimpleNamespace(step_aside=AsyncMock())

    async def scenario():
        await agent.move_overlay(SimpleNamespace(type="action.emit", data={"verb": "click"}), bar)
        await agent.move_overlay(SimpleNamespace(type=ending, data={}), bar)

    asyncio.run(scenario())
    assert bar.step_aside.await_args_list == [call(True), call(False)]


def test_normal_action_restores_overlay_and_nonhand_event_leaves_it_alone():
    bar = SimpleNamespace(step_aside=AsyncMock())

    async def scenario():
        await agent.move_overlay(SimpleNamespace(type="action.emit", data={"verb": "click"}), bar)
        await agent.move_overlay(SimpleNamespace(type="action.emit", data={"verb": "say"}), bar)
        await agent.move_overlay(SimpleNamespace(type="action.result", data={"verb": "click"}), bar)
        await agent.move_overlay(SimpleNamespace(type="task.stopped", data={}), None)

    asyncio.run(scenario())
    assert bar.step_aside.await_args_list == [call(True), call(False)]
