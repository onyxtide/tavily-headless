import json
import sys
import threading
from http.client import HTTPConnection
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]

from fake_client import use_fake_api  # noqa: E402
from fake_tavily import FakeTavily  # noqa: E402


@pytest.fixture
def api():
    """A fresh fake Tavily API. `api.requests` lists what it was sent."""
    server = FakeTavily().start()
    use_fake_api(server.url)
    yield server
    server.shutdown()
    server.server_close()


@pytest.fixture
def fast(monkeypatch):
    """Research without the pauses that only matter with the real API."""
    from functions import tavily_core as core

    monkeypatch.setattr(core, "PROGRESS_SECONDS", 0)
    monkeypatch.setattr(core, "FIRST_LOOKS_SECONDS", 0.05)
    monkeypatch.setattr(core, "POLL_SECONDS", 0.1)


class Page:
    """Talks to the local server the way the page does."""

    def __init__(self, port):
        self.port = port

    def request(self, method, path, body=None, headers=None, raw=None):
        connection = HTTPConnection("127.0.0.1", self.port, timeout=20)
        headers = dict(headers or {})
        if body is not None:
            raw = json.dumps(body).encode()
            headers.setdefault("Content-Type", "application/json")
        connection.request(method, path, raw, headers)
        response = connection.getresponse()
        data = response.read()
        connection.close()
        if response.headers.get("Content-Type", "").startswith("application/json") and data:
            data = json.loads(data)
        return response.status, data, response.headers

    def post(self, path, body, **headers):
        return self.request("POST", path, body, headers)[:2]

    def get(self, path, **headers):
        return self.request("GET", path, headers=headers)[:2]


@pytest.fixture
def page(api):
    import app

    server = app.Server(("127.0.0.1", 0))
    threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
    yield Page(server.server_port)
    server.shutdown()
    server.server_close()
