"""Speech recognition that the user can choose: Qwen3-ASR on this computer, or a service in the cloud.

While somebody is speaking, SenseVoice goes on reading along, because it answers in about 0.1 s. The chosen engine hears each
finished sentence once, and what it understood counts.
"""
from __future__ import annotations

import asyncio
import contextvars
import hashlib
import os
import threading
import time
import urllib.request
from pathlib import Path
from typing import Any, Callable

import httpx
import numpy as np

from .asr import ASREvent, default_local_asr_dir, pcm_to_wav

# Qwen3-ASR 0.6B (Apache-2.0) in the ONNX form made for sherpa-onnx, at a fixed revision.
_REVISION = "68818b2313fe77bd06f6a7c5068ff3ef59d02b8a"
_REPOSITORY = f"csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/{_REVISION}"
_HOSTS = ("https://huggingface.co", "https://hf-mirror.com")
QWEN3_FILES = {  # name: (bytes, SHA-256)
    "conv_frontend.onnx": (44148281, "d22dc4423e0940e49884e903d2ea2f7e5567c14fc1aed97e4e26d6b8f208ef9e"),
    "encoder.int8.onnx": (182491662, "60748d3e6744a57c9c91e1b17424a6c2990567e8adceb0783940c03ed98fa9d9"),
    "decoder.int8.onnx": (755914231, "4f6885be5959ae26af3089d38ee7972c5fafbeeb1cf8d5e76eab6d8b61ca5771"),
    "tokenizer/merges.txt": (1671853, "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5"),
    "tokenizer/tokenizer_config.json": (12487, "4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c"),
    "tokenizer/vocab.json": (2776833, "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910"),
}
QWEN3_BYTES = sum(size for size, _ in QWEN3_FILES.values())

# True in the tasks that read along while somebody is still speaking.
reading_along: contextvars.ContextVar[bool] = contextvars.ContextVar("reading_along", default=False)


def qwen3_dir() -> Path:
    return default_local_asr_dir().with_name("qwen3-asr-0.6b")


def _fetch(url: str, part: Path, size: int, sha256: str) -> None:
    """Goes on where an interrupted download stopped."""
    have = part.stat().st_size if part.is_file() else 0
    if have < size:
        request = urllib.request.Request(url, headers={"User-Agent": "MicDive", **({"Range": f"bytes={have}-"} if have else {})})
        with urllib.request.urlopen(request, timeout=30) as reply, part.open("ab" if reply.status == 206 else "wb") as out:
            while chunk := reply.read(1 << 20):
                out.write(chunk)
    digest = hashlib.sha256()
    with part.open("rb") as file:
        while chunk := file.read(1 << 20):
            digest.update(chunk)
    if digest.hexdigest() != sha256:
        if part.stat().st_size >= size:  # not merely cut off
            part.unlink()
        raise ValueError("the download is incomplete or damaged")


def ensure_qwen3(folder: Path) -> None:
    for name, (size, sha256) in QWEN3_FILES.items():
        file = folder / name
        if file.is_file() and file.stat().st_size == size:
            continue
        file.parent.mkdir(parents=True, exist_ok=True)
        part = file.with_name(file.name + ".part")
        problem: Exception | None = None
        for host in _HOSTS:
            try:
                _fetch(f"{host}/{_REPOSITORY}/{name}", part, size, sha256)
                part.replace(file)
                break
            except Exception as exc:
                problem = exc
        else:
            raise RuntimeError(f"Qwen3-ASR could not be downloaded ({name}): {problem}") from problem


class Qwen3ASR:
    """On this computer: about 1 GB to download, 1.4 GB of memory, roughly 1 s for a sentence."""

    name = "local:qwen3-asr-0.6b-int8"

    def __init__(self, words: list[str]) -> None:
        self._words = words
        self._lock = threading.Lock()
        self._recognizer: Any = None

    def _load(self) -> Any:
        with self._lock:
            if self._recognizer is None:
                import sherpa_onnx

                folder = qwen3_dir()
                ensure_qwen3(folder)
                self._recognizer = sherpa_onnx.OfflineRecognizer.from_qwen3_asr(
                    conv_frontend=str(folder / "conv_frontend.onnx"),
                    encoder=str(folder / "encoder.int8.onnx"),
                    decoder=str(folder / "decoder.int8.onnx"),
                    tokenizer=str(folder / "tokenizer"),
                    num_threads=max(2, min(4, os.cpu_count() or 4)),
                    hotwords=",".join(word.replace(",", " ") for word in self._words),
                )
            return self._recognizer

    def _transcribe(self, pcm: bytes, rate: int) -> str:
        recognizer = self._load()
        with self._lock:
            stream = recognizer.create_stream()
            stream.accept_waveform(rate, np.frombuffer(pcm, np.int16).astype(np.float32) / 32768)
            recognizer.decode_stream(stream)
            return stream.result.text.strip()

    async def prewarm(self) -> None:
        await asyncio.to_thread(self._load)

    async def transcribe(self, pcm: bytes, rate: int) -> ASREvent:
        started = time.perf_counter()
        text = await asyncio.to_thread(self._transcribe, pcm, rate)
        return ASREvent(text=text, elapsed_ms=(time.perf_counter() - started) * 1000)

    async def aclose(self) -> None:
        pass


class CloudASR:
    """A service, reached through the app, which adds the address, the key and the user's words. It takes a WAV, returns `text`."""

    name = "cloud"

    def __init__(self, url: str, token: str, client: httpx.AsyncClient | None = None) -> None:
        self._url = url
        self._headers = {"Authorization": f"Bearer {token}", "Content-Type": "audio/wav"}
        self._client = client or httpx.AsyncClient(timeout=httpx.Timeout(20, connect=5), trust_env=False)

    async def prewarm(self) -> None:
        pass

    async def transcribe(self, pcm: bytes, rate: int) -> ASREvent:
        started = time.perf_counter()
        reply = await self._client.post(f"{self._url}/audio/transcriptions", content=pcm_to_wav(pcm, rate), headers=self._headers)
        data = reply.json()
        if reply.status_code >= 400:
            raise RuntimeError(data["error"]["message"])
        return ASREvent(text=data["text"].strip(), elapsed_ms=(time.perf_counter() - started) * 1000)

    async def aclose(self) -> None:
        await self._client.aclose()


class ChosenASR:
    """SenseVoice reads along, `chosen` hears the finished sentence. If `chosen` fails, SenseVoice stands in and `tell` says so."""

    def __init__(self, fast: Any, chosen: Any, tell: Callable[[str], None]) -> None:
        self._fast, self._chosen, self._tell = fast, chosen, tell
        self.name = chosen.name

    async def prewarm(self) -> None:
        await self._fast.prewarm()
        await self._chosen.prewarm()

    async def transcribe(self, pcm: bytes, rate: int) -> ASREvent:
        if reading_along.get():
            return await self._fast.transcribe(pcm, rate)
        try:
            return await self._chosen.transcribe(pcm, rate)
        except Exception as exc:
            self._tell(f"The chosen speech recognition failed, SenseVoice was used: {str(exc) or type(exc).__name__}")
            return await self._fast.transcribe(pcm, rate)

    async def aclose(self) -> None:
        await self._fast.aclose()
        await self._chosen.aclose()
