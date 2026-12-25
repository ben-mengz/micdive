"""The agent of the desktop app: listens while the microphone is on, and carries out typed tasks as well.

Built from the parts of `skydive_agent.voice`. Reads one command per line from stdin (`mic on`, `mic off`, `text "..."`,
`stop`, `quit`), writes one JSON object per line to stdout. Ends when stdin closes. Environment: as for
`skydive_agent.voice`, and
  APP_VOICE_LANGUAGE   zh, en, ja, ko, yue, or empty: found by itself
  APP_VOICE_DEVICE     name of the microphone, or empty: the one of the system
  APP_SPEECH_ENGINE    sensevoice (default), qwen3 (both on this computer) or cloud (through the app, at SKYDIVE_API_BASE_URL)
  APP_SPEECH_WORDS     JSON list of names that the user often says

`agent.py devices` prints the names of the microphones as a JSON list. `agent.py hear FILE.wav` recognises a recording.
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
from skydive_agent.actions.macos_desktop import BLOCKED, require_desktop
from skydive_agent.agent.consent import ASKED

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


def spoken_words() -> list[str]:
    return json.loads(os.environ.get("APP_SPEECH_WORDS") or "[]")


def choose_speech(fast: Any, tell: Any) -> Any:
    """What recognises the finished sentences. `fast` is SenseVoice."""
    from skydive_agent.audio.engines import ChosenASR, CloudASR, Qwen3ASR

    engine = os.environ.get("APP_SPEECH_ENGINE") or "sensevoice"
    if engine == "qwen3":
        return ChosenASR(fast, Qwen3ASR(spoken_words()), tell)
    if engine == "cloud":
        return ChosenASR(fast, CloudASR(os.environ["SKYDIVE_API_BASE_URL"], os.environ["SKYDIVE_API_TOKEN"]), tell)
    return fast


def words_rule(words: list[str]) -> str:
    """For the model: it can still tell what a misheard name was meant to be."""
    if not words:
        return ""
    return (
        "\nThe user's words come from speech recognition, which mishears names. Names they often say: "
        f"{', '.join(words)}. When something sounds like one of these, it is that name."
    )


async def prepare_speech(asr: Any, report: Any) -> None:
    """Loads the speech recognition. The first time it is downloaded, and this says how far it is."""
    from skydive_agent.audio.asr import resolve_sensevoice_dir
    from skydive_agent.audio.engines import QWEN3_BYTES, qwen3_dir

    folders, wanted = [resolve_sensevoice_dir()], SPEECH_MODEL_BYTES
    if os.environ.get("APP_SPEECH_ENGINE") == "qwen3":
        folders += [qwen3_dir(), qwen3_dir() / "tokenizer"]
        wanted += QWEN3_BYTES
    loading = asyncio.create_task(asr.prewarm())
    shown = -1
    while not loading.done():
        percent = min(99, sum(map(folder_bytes, folders)) * 100 // wanted)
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
        try:
            self._report("state", text="Preparing speech recognition")
            await prepare_speech(self._base.asr, self._report)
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


async def move_overlay(event: Any, bar: Any) -> None:
    """Keep the HUD from eating clicks, and restore it even if no result is emitted."""
    if bar is None:
        return
    if event.type in ("task.stopped", "task.completed"):
        await bar.step_aside(False)
    elif event.type in ("action.emit", "action.result") and event.data["verb"] in voice.HANDS:
        await bar.step_aside(event.type == "action.emit")


async def run(report: Any, commands: "queue.Queue[str]", bar: Any = None) -> None:
    from skydive_agent.agent.runtime import SkyDiveRuntime
    from skydive_agent.api.skydive_session import SkydiveAppSession
    from skydive_agent.audio.engines import reading_along

    class Session(SkydiveAppSession):
        def _spawn_partial_asr_job(self, pcm16k: bytes, gen: int) -> None:
            mark = reading_along.set(True)  # the task that starts here keeps it
            try:
                super()._spawn_partial_asr_job(pcm16k, gen)
            finally:
                reading_along.reset(mark)

    with tempfile.TemporaryDirectory(prefix="micdive-", ignore_cleanup_errors=True) as runs_dir:
        if sys.platform == "darwin":
            require_desktop()
        if not await voice.wait_for_permissions(report, commands):
            return
        install_speech_detector()
        cfg = await asyncio.to_thread(voice.make_config, runs_dir)
        cfg.asr.language = os.environ.get("APP_VOICE_LANGUAGE", "")
        if device := os.environ.get("APP_VOICE_DEVICE"):
            import sounddevice as sd

            sd.default.device = (device, None)
        cfg.agent.extra_instructions += words_rule(spoken_words())
        base = SkyDiveRuntime(cfg)
        base.asr = choose_speech(base.asr, lambda text: report("say", text=text))
        client = voice.LocalClient(report)
        session = Session(client, base)

        def fail(exc: BaseException) -> None:
            report("error", text=str(exc) or type(exc).__name__)
            client.close()

        async def on_event(event: Any) -> None:
            await move_overlay(event, bar)
            if event.type == "action.result" and event.data["verb"] in voice.HANDS:
                asks = (event.data.get("error") or "").startswith(ASKED)
                report("ask" if asks else "act", text=event.data["error" if asks else "verb"])
            if event.type == "action.emit" and event.data["verb"] == "done":
                if text := event.data["args"].get("text"):
                    report("say", text=text)
            elif event.type == "action.emit" and event.data["verb"] not in ("noop", "say"):
                report("action", text=event.data["raw"])
            if event.type == "action.result" and (event.data.get("error") or "").startswith(BLOCKED):
                fail(RuntimeError(event.data["error"]))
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


async def hear(path: str, report: Any) -> None:
    """Reads a recording with the chosen engine alone, so that its failure shows."""
    import wave

    from skydive_agent.audio.asr import LocalSenseVoiceASR
    from skydive_agent.config import load_config

    fast = LocalSenseVoiceASR(load_config().asr)
    fast.cfg.language = os.environ.get("APP_VOICE_LANGUAGE", "")
    failures: list[str] = []
    asr = choose_speech(fast, failures.append)
    with wave.open(path) as file:
        rate, pcm = file.getframerate(), file.readframes(file.getnframes())
    await prepare_speech(asr, report)
    heard = await asr.transcribe(pcm, rate)
    await asr.aclose()
    if failures:
        raise RuntimeError(failures[0].split(": ", 1)[1])
    report("result", text=heard.text, seconds=heard.elapsed_ms / 1000)


def trust_certificates() -> None:
    """The bundled Python on macOS does not find the certificates of the system for its downloads."""
    if sys.platform == "darwin" and "SSL_CERT_FILE" not in os.environ:
        import certifi

        os.environ["SSL_CERT_FILE"] = certifi.where()


def main() -> None:
    trust_certificates()
    if sys.argv[1:] == ["devices"]:
        print(json.dumps(microphones()))
        return
    if sys.argv[1:2] == ["hear"]:
        events, sys.stdout = sys.stdout, sys.stderr

        def tell(kind: str, **data: Any) -> None:
            print(json.dumps({"type": kind, **data}), file=events, flush=True)

        try:
            asyncio.run(hear(sys.argv[2], tell))
        except Exception as exc:
            tell("error", text=str(exc) or type(exc).__name__)
        return
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")  # Windows pipes default to the local code page
    voice.run = run
    voice.main()


if __name__ == "__main__":
    main()
