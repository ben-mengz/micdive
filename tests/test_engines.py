import asyncio

import httpx
import pytest

from skydive_agent.audio import engines
from skydive_agent.audio.asr import ASREvent


class Engine:
    def __init__(self, name, error=None):
        self.name, self.error, self.calls = name, error, 0

    async def transcribe(self, pcm, rate):
        self.calls += 1
        if self.error:
            raise self.error
        return ASREvent(text=self.name)


def test_the_chosen_engine_hears_only_finished_sentences():
    async def run():
        fast, chosen = Engine("fast"), Engine("chosen")
        asr = engines.ChosenASR(fast, chosen, pytest.fail)
        mark = engines.reading_along.set(True)
        along = asyncio.create_task(asr.transcribe(b"", 16000))
        engines.reading_along.reset(mark)
        finished = asyncio.create_task(asr.transcribe(b"", 16000))
        assert [(await along).text, (await finished).text] == ["fast", "chosen"]
        assert (fast.calls, chosen.calls) == (1, 1)

    asyncio.run(run())


def test_sensevoice_stands_in_and_the_user_is_told():
    told = []
    asr = engines.ChosenASR(Engine("fast"), Engine("chosen", RuntimeError("HTTP 401")), told.append)
    assert asyncio.run(asr.transcribe(b"", 16000)).text == "fast"
    assert "HTTP 401" in told[0]


def test_cloud_sends_a_wav_and_reports_the_refusal():
    def service(request):
        assert request.headers["authorization"] == "Bearer t" and request.content[:4] == b"RIFF"
        return httpx.Response(200, json={"text": " Codex "}) if len(request.content) < 100 else httpx.Response(502, json={"error": {"message": "no"}})

    async def run():
        asr = engines.CloudASR("http://app/v1", "t", httpx.AsyncClient(transport=httpx.MockTransport(service)))
        assert (await asr.transcribe(b"\0\0", 16000)).text == "Codex"
        with pytest.raises(RuntimeError, match="no"):
            await asr.transcribe(bytes(200), 16000)

    asyncio.run(run())


def test_download_goes_on_where_it_stopped_and_refuses_other_content(tmp_path, monkeypatch):
    import hashlib
    import io

    data, asked = b"0123456789", []

    class Reply(io.BytesIO):
        status = 206

    def urlopen(request, timeout):
        asked.append(request.get_header("Range"))
        return Reply(data[4:])

    monkeypatch.setattr(engines.urllib.request, "urlopen", urlopen)
    part = tmp_path / "x.part"
    part.write_bytes(data[:4])
    engines._fetch("http://x", part, 10, hashlib.sha256(data).hexdigest())
    assert part.read_bytes() == data and asked == ["bytes=4-"]
    with pytest.raises(ValueError):
        engines._fetch("http://x", part, 10, "0" * 64)
    assert not part.exists()
