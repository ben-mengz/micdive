"""Voice control hears everything in the room, so what cannot be taken back needs the user's own word for it.

Sending, deleting and paying are carried out only when what was just said asks for it. This is checked here, in code,
because a model that misheard something would also misjudge whether it was asked.
"""
from __future__ import annotations

import re
from typing import Any

from ..controls.table import Control, ControlTable
from ..types import ActionCommand

ASKED = "Not done"  # how the errors of this check begin


def _words(english: str, chinese: str) -> re.Pattern[str]:
    return re.compile(rf"\b(?:{english})\b|(?:{chinese})", re.IGNORECASE)


# What it is: the names of controls that do it, what the user says to ask for it, and what to say when they did not.
_KINDS = {
    "send": (
        _words(r"send|post|submit|repl(?:y|ies)|publish|tweet|share|comment|commit|push|merge|deploy|approve|invite",
               "发送|发出|提交|发布|发表|回复|分享|推送|合并|批准|邀请"),
        _words(r"sen[dt]|post|submit|reply|publish|tweet|share|comment|e-?mail|message|tell|answer|ask|commit|push|merge"
               r"|deploy|approve|invite", "发送|发出|发给|发个|发一|发到|发掉|提交|发布|发表|回复|回答|分享|告诉|推送|合并|批准|邀请"),
        "send it",
    ),
    "delete": (
        _words(r"delete|remove|erase|discard|don'?t save|move to (?:trash|bin)|empty (?:trash|bin)|format|uninstall|reset all",
               "删除|移除|清空|抹掉|丢弃|不保存|不存储|移到废纸篓|格式化|卸载"),
        _words(r"delete|remove|erase|discard|don'?t save|trash|bin|empty|format|uninstall|reset|get rid of",
               "删|移除|清空|抹掉|丢|不保存|不存|废纸篓|回收站|格式化|卸载|重置"),
        "delete it",
    ),
    "pay": (
        _words(r"pay|buy|purchase|place (?:the |your )?order|order now|check ?out|subscribe|donate|transfer",
               "付款|支付|购买|下单|结账|订阅|转账|捐款"),
        _words(r"pay|buy|purchase|order|check ?out|subscribe|donate|transfer",
               "付款|支付|付钱|买|下单|结账|订阅|转账|捐"),
        "buy it",
    ),
}
# Enter after a text sends a message, starts a search or opens an address. "Push to cloud" asks for none of these.
_ENTER = _words(
    r"sen[dt]|post|submit|reply|publish|tweet|share|comment|e-?mail|message|tell|answer|ask|enter|return|search|find|look (?:it |this |that )?up|look for|google|go to|open|visit|navigate|browse|run|execute|confirm|apply"
    r"|rename|start|launch|call",
    "发送|发出|发给|发个|发一|发到|发掉|提交|发布|发表|回复|回答|分享|告诉|跟.{1,12}说|对.{1,12}说|问一?下|回车|搜|查|找|打开|访问|前往|运行|执行|确认|确定|应用|重命名|启动|叫做|命名",
)
_NOT = re.compile(
    r"\b(?:don'?t|do not|never|not|without|before)\b(?:\W+\w+){1,3}|(?:先别|别|不要|不用|先不|不能|不许)[^，。,.;；]{1,6}", re.IGNORECASE,
)
_LETTERS = re.compile(r"[^\W\d_]{2}")
_ENTER_KEYS = {"enter", "return", "kp_enter"}


def _kind_of(name: str) -> str:
    # The name of a list entry or a link can be a whole sentence; a button that does it says so in a few words.
    if len(name.split()) > 5 or len(name) > 40:
        return ""
    return next((kind for kind, (names, _, _) in _KINDS.items() if names.search(name)), "")


def _allows(said: str, kind: str) -> bool:
    if kind == "delete" and re.search(r"\bdon'?t save\b|不保存|不存", said, re.IGNORECASE):
        return True
    return bool(_KINDS[kind][1].search(_NOT.sub(" ", said)))


def _target(command: ActionCommand, table: ControlTable | None, to_model: Any) -> Control | None:
    if table is None:
        return None
    if "ref" in command.args:
        return table.get(int(command.args["ref"]))
    if "x" not in command.args or "y" not in command.args:
        return None
    x, y = float(command.args["x"]), float(command.args["y"])
    hit = []
    for control in table.controls:
        left, top = to_model(control.rect[0], control.rect[1])
        right, bottom = to_model(control.rect[0] + control.rect[2], control.rect[1] + control.rect[3])
        if control.onscreen and left <= x <= right and top <= y <= bottom:
            hit.append(((right - left) * (bottom - top), control))
    return min(hit, key=lambda pair: pair[0])[1] if hit else None


def objection(command: ActionCommand, said: str, typed: str, table: ControlTable | None, to_model: Any) -> str:
    """Why `command` has to wait for the user's word, or nothing.

    `said` are the words the request consists of, `typed` is what was typed for it so far. Dictated words ask for nothing:
    in "write please send the report" the user has not asked to send it.
    """
    for dictated in filter(None, (typed.strip(), str(command.args.get("text", "")).strip())):
        said = re.sub(rf"(?<![a-z]){re.escape(dictated)}(?![a-z])", " ", said, flags=re.IGNORECASE)
    verb, args = command.verb, command.args
    if verb in ("click", "double_click"):
        control = _target(command, table, to_model)
        kind = _kind_of(control.name) if control is not None and control.role not in ("field", "combobox") else ""
        if kind and not _allows(said, kind):
            return f'{ASKED}: nobody asked for "{control.name}". Say "{_KINDS[kind][2]}" if you want it.'
        return ""
    keys: set[str] = set()
    if verb in ("press", "hotkey"):
        given = args.get("keys") or args.get("key") or []
        keys = {str(key).lower() for key in ([given] if isinstance(given, str) else given)}
    if keys & {"delete", "backspace", "forwarddelete"} and keys & {"cmd", "command", "shift", "ctrl", "control"}:
        return "" if _allows(said, "delete") else f'{ASKED}: this deletes something. Say "delete it" if you want it.'
    text = str(args.get("text", "")) if verb == "type" else ""
    if keys & _ENTER_KEYS or re.search(r"[\r\n]", text):
        focused = next((c for c in table.controls if c.focused and c.role == "field"), None) if table is not None else None
        content = f"{typed} {text} {(focused.value or '') if focused is not None else ''}"
        if _LETTERS.search(content) and not _ENTER.search(_NOT.sub(" ", said)):
            return f'{ASKED}: the text is written but not sent. Say "send it" if you want it sent.'
    return ""
