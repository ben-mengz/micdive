"""The agent of the desktop app: listens while the microphone is on, and carries out typed tasks as well.

Built from the parts of `skydive_agent.voice`. Reads one command per line from stdin (`mic on`, `mic off`, `text "..."`,
`stop`, `quit`), writes one JSON object per line to stdout. Ends when stdin closes. Environment: as for
`skydive_agent.voice`, and
  APP_VOICE_LANGUAGE   zh, en, ja, ko, yue, or empty: found by itself
  APP_VOICE_DEVICE     name of the microphone, or empty: the one of the system

`agent.py devices` prints the names of the microphones as a JSON list.
"""
from __future__ import annotations

import asyncio
import json
import os
import queue
import shutil
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

from skydive_agent import voice

SPEECH_MODEL_BYTES = 239_600_000  # model.int8.onnx and tokens.txt


def install_speech_detector() -> None:
    """The installer brings the small detector along; `voice` looks for it where it would download it to."""
    from skydive_agent.config import _default_user_data_dir

    brought = Path(__file__).with_name("silero_vad.onnx")
    wanted = _default_user_data_dir() / "models" / brought.name
    if brought.is_file() and not wanted.is_file():
        wanted.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(brought, wanted)


def microphones() -> list[str]:
    import sounddevice as sd

    names = [d["name"] for d in sd.query_devices() if d["max_input_channels"] > 0]
    return list(dict.fromkeys(names))


def folder_bytes(folder: Path) -> int:
    total = 0
    for file in folder.glob("*") if folder.is_dir() else ():
        try:
            total += file.stat().st_size
        except FileNotFoundError:  # just renamed
            pass
    return total


async def prepare_speech(asr: Any, model_dir: Path, report: Any) -> None:
    """Loads the speech recognition. The first time it is downloaded, and this says how far it is."""
    loading = asyncio.create_task(asr.prewarm())
    shown = -1
    while not loading.done():
        percent = min(99, folder_bytes(model_dir) * 100 // SPEECH_MODEL_BYTES)
        if percent != shown and percent < 99:
            shown = percent
            report("state", text=f"Downloading speech recognition: {percent}%")
        await asyncio.wait([loading], timeout=0.5)
    await loading


class Ears:
    """The microphone, switched on and off."""

    def __init__(self, base: Any, client: voice.LocalClient, report: Any, fail: Any) -> None:
        self._base, self._client, self._report, self._fail = base, client, report, fail
        self._task: asyncio.Task[None] | None = None

    def on(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._listen())

    async def off(self) -> None:
        if self._task is not None:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
            self._task = None
            self._client.post("live.stop")
            self._report("state", text="Microphone off")

    async def _listen(self) -> None:
        from skydive_agent.audio.asr import resolve_sensevoice_dir

        try:
            self._report("state", text="Preparing speech recognition")
            await prepare_speech(self._base.asr, resolve_sensevoice_dir(self._base.cfg.asr.local_model_dir), self._report)
            self._client.post("live.start")
            wav = os.environ.get("SKYDIVE_VOICE_WAV")
            silent = not wav  # a microphone that macOS refuses delivers zeros instead of an error
            started = time.monotonic()
            ready = False
            async for pcm in voice.recording(wav) if wav else voice.microphone():
                if silent and any(pcm):
                    silent = False
                elif silent and time.monotonic() - started > voice.SILENCE_LIMIT_S:
                    if sys.platform == "darwin":
                        voice.open_settings("Microphone")
                    raise RuntimeError("The microphone delivers no sound. Is it allowed for this app, and switched on?")
                self._report("level", value=voice.loudness(pcm))
                if not ready:
                    ready = True
                    self._report("ready", text="Listening")
                self._client.inbox.put_nowait(
                    {"type": "websocket.receive", "bytes": voice.MEDIA_HEADER.pack(voice.AUDIO, 0.0, 0) + pcm}
                )
        except Exception as exc:
            self._fail(exc)


async def run(report: Any, commands: "queue.Queue[str]", bar: Any = None) -> None:
    from skydive_agent.agent.runtime import SkyDiveRuntime
    from skydive_agent.api.skydive_session import SkydiveAppSession

    with tempfile.TemporaryDirectory(prefix="micdive-", ignore_cleanup_errors=True) as runs_dir:
        if not await voice.wait_for_permissions(report, commands):
            return
        install_speech_detector()
        cfg = await asyncio.to_thread(voice.make_config, runs_dir)
        cfg.asr.language = os.environ.get("APP_VOICE_LANGUAGE", "")
        if device := os.environ.get("APP_VOICE_DEVICE"):
            import sounddevice as sd

            sd.default.device = (device, None)
        base = SkyDiveRuntime(cfg)
        client = voice.LocalClient(report)
        session = SkydiveAppSession(client, base)

        def fail(exc: BaseException) -> None:
            report("error", text=str(exc) or type(exc).__name__)
            client.close()

        async def on_event(event: Any) -> None:
            if event.type in ("action.emit", "action.result") and event.data["verb"] in voice.HANDS:
                if bar is not None:
                    await bar.step_aside(event.type == "action.emit")
                if event.type == "action.result":
                    report("act", text=event.data["verb"])
            if event.type == "action.emit" and event.data["verb"] == "done":
                if text := event.data["args"].get("text"):
                    report("say", text=text)
            elif event.type == "action.emit" and event.data["verb"] not in ("noop", "say"):
                report("action", text=event.data["raw"])
            if event.type == "action.result" and "Accessibility permission" in (event.data.get("error") or ""):
                missing = voice.missing_permissions()
                fail(PermissionError(voice.ask_for_permissions(missing) if missing else event.data["error"]))

        session.runtime.on_event(on_event)
        client.post("session.create", modes=["drive"], mode="drive", live=False)
        ears = Ears(base, client, report, fail)

        async def obey() -> None:
            while True:
                try:
                    command = commands.get_nowait()
                except queue.Empty:
                    await asyncio.sleep(0.05)
                    continue
                if command == "quit":
                    client.close()
                    return
                if command == "mic on":
                    ears.on()
                elif command == "mic off":
                    await ears.off()
                elif command.startswith("text "):
                    client.post("input.text.append", text=json.loads(command[5:]))
                elif command == "stop":
                    client.post("computer.input.nack", scope="user")

        helper = asyncio.create_task(obey())
        try:
            await session.run()
        finally:
            helper.cancel()
            await asyncio.gather(helper, return_exceptions=True)
            await ears.off()
            await base.aclose()


def main() -> None:
    if sys.argv[1:] == ["devices"]:
        print(json.dumps(microphones()))
        return
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")  # Windows pipes default to the local code page
    voice.run = run
    voice.main()


if __name__ == "__main__":
    main()
