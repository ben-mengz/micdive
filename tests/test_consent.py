"""Nothing is sent, deleted or paid that the user did not ask for."""

import pytest

from skydive_agent.actions.parser import parse_action_line
from skydive_agent.agent.consent import ASKED, objection
from skydive_agent.controls.table import Control, ControlTable

TABLE = ControlTable("Chat", "Chat", 1, [
    Control(1, "field", "Message", (0, 0, 100, 20), "", True, True, False, "", True),
    Control(2, "button", "Send message", (100, 0, 20, 20), None, True, False, False, "", True),
    Control(3, "button", "Delete", (0, 40, 40, 20), None, True, False, False, "", True),
    Control(4, "button", "Set", (60, 40, 40, 20), None, True, False, False, "", True),
    Control(5, "button", "发送", (100, 40, 40, 20), None, True, False, False, "", True),
    Control(6, "button", "Place order", (150, 40, 40, 20), None, True, False, False, "", True),
    Control(7, "link", "How to delete your account and send feedback about it", (0, 90, 90, 20), None, True, False, False, "", True),
])


def ask(line, said, typed=""):
    return objection(parse_action_line(line), said, typed, TABLE, lambda x, y: (x, y))


@pytest.mark.parametrize("line, said, typed", [
    ("press enter", "push to cloud", "push to cloud"),  # an instruction about something else than this chat
    ("press enter", "that would be nice, I think", "that would be nice"),
    ("press enter", "write hello in the chat but don't send it", "hello"),
    ("press enter", "在聊天里写你好，先别发送", "你好"),
    ("press enter", "在 code 里面输入 push to cloud", "push to cloud"),
    ("press enter", "type please send the report", "please send the report"),
    ("click #2", "write hello in the chat", "hello"),
    ("click 110 10", "write hello in the chat", "hello"),
    ("click #5", "把放大倍数调大一档", ""),
    ("click #3", "tidy this up", ""),
    ("click #6", "fill in the form", ""),
    ("hotkey cmd+enter", "write hello", "hello"),
    ("hotkey cmd+backspace", "close the window", ""),
])
def test_waits_for_the_users_word(line, said, typed):
    assert ask(line, said, typed).startswith(ASKED)


@pytest.mark.parametrize("line, said, typed", [
    ("press enter", "send hello to Anna", "hello"),
    ("press enter", "给安娜发个消息说你好", "你好"),
    ("press enter", "search for cats", "cats"),
    ("press enter", "跟 Claude 说把测试跑一遍", "把测试跑一遍"),
    ("press enter", "tell Claude to run the tests", "run the tests"),
    ("press enter", "把加速电压设成十千伏", "10"),
    ("press tab", "write hello", "hello"),
    ("click #2", "send it", ""),
    ("click #5", "把它发送出去", ""),
    ("click #3", "delete this file", ""),
    ("click #4", "set the voltage to ten", "10"),
    ("click #7", "open the article about it", ""),
    ('type "hello"', "write hello", ""),
])
def test_does_what_was_asked(line, said, typed):
    assert ask(line, said, typed) == ""
