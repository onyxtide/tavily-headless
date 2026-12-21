"""The local server, spoken to over HTTP."""
import time

import pytest

import app
from functions import tavily_core as core

pytestmark = pytest.mark.usefixtures("fast")


def wait_for(page, path, done=("completed", "failed"), seconds=15):
    end = time.time() + seconds
    while time.time() < end:
        status, task = page.get(path)
        assert status == 200, task
        if task["status"] in done:
            return task
        time.sleep(0.1)
    raise AssertionError(f"still {task['status']} after {seconds}s")


# -- pages and files ------------------------------------------------------


def test_the_page_is_served(page):
    status, body, headers = page.request("GET", "/")
    assert status == 200 and b"<title>" in body
    assert headers["Content-Type"] == "text/html; charset=utf-8"
    assert headers["X-Content-Type-Options"] == "nosniff"
    assert headers["X-Frame-Options"] == "DENY"
    assert headers["Cache-Control"] == "no-cache"


def test_head_requests_get_the_headers_only(page):
    status, body, headers = page.request("HEAD", "/")
    assert (status, body) == (200, b"")
    assert int(headers["Content-Length"]) > 0


def test_files_outside_the_public_folder_stay_private(page, tmp_path, monkeypatch):
    (tmp_path / "public").mkdir()
    (tmp_path / "public" / "a.txt").write_text("open")
    (tmp_path / "public-private").mkdir()
    (tmp_path / "public-private" / "key.txt").write_text("SECRET")
    monkeypatch.setattr(app, "STATIC_DIR", str(tmp_path / "public"))
    assert page.get("/a.txt") == (200, b"open")
    for path in ("/../public-private/key.txt", "/%2e%2e/public-private/key.txt", "/..%5cpublic-private%5ckey.txt"):
        status, body = page.get(path)
        assert status == 404 and b"SECRET" not in body


def test_an_unknown_api_path_answers_in_json(page):
    assert page.get("/api/nothing")[0] == 404
    status, body = page.post("/api/nothing", {})
    assert (status, body["code"]) == (404, "not_found")


# -- requests -------------------------------------------------------------


def test_the_four_direct_endpoints(page, api):
    assert page.post("/api/search", {"query": "batteries"})[1]["results"]
    assert page.post("/api/extract", {"urls": "https://a.com"})[1]["results"]
    assert page.post("/api/crawl", {"url": "a.com"})[1]["base_url"] == "https://a.com"
    assert page.post("/api/map", {"url": "a.com"})[1]["results"]
    assert [r["endpoint"] for r in api.requests] == ["search", "extract", "crawl", "map"]


def test_greek_goes_there_and_back(page):
    assert page.post("/api/search", {"query": "μπαταρίες"})[1]["query"] == "μπαταρίες"


def test_a_wrong_option_is_explained(page, api):
    status, body = page.post("/api/search", {"query": "x", "max_results": 99})
    assert (status, body["code"]) == (400, "invalid")
    assert body["error"] == "max_results must be between 0 and 20"
    assert api.requests == []


@pytest.mark.parametrize("raw", [b"{not json", b"", b"\xff\xfe"])
def test_a_broken_body_is_explained(page, raw):
    status, body, _ = page.request("POST", "/api/search", raw=raw, headers={"Content-Type": "application/json"})
    assert status == 400 and "JSON" in body["error"]


def test_a_body_that_is_too_large_is_refused(page, monkeypatch):
    monkeypatch.setattr(app, "MAX_BODY_BYTES", 100)
    status, body = page.post("/api/search", {"query": "x" * 200})
    assert (status, body["code"]) == (413, "too_large")


def test_api_errors_keep_their_status(page):
    status, body = page.post("/api/search", {"query": "err429"})
    assert (status, body["code"], body["retry_after"]) == (429, "rate_limited", 60)
    status, body = page.post("/api/search", {"query": "err500"})
    assert (status, body["code"]) == (500, "tavily_down")


# -- other websites must not spend credits --------------------------------


def test_another_site_cannot_use_the_server(page, api):
    body = {"query": "x"}
    assert page.post("/api/search", body, Origin="https://evil.example")[0] == 403
    assert page.post("/api/search", body, **{"Sec-Fetch-Site": "cross-site"})[0] == 403
    assert page.request("POST", "/api/search", raw=b'{"query":"x"}', headers={"Content-Type": "text/plain"})[0] == 415
    assert api.requests == []
    assert page.post("/api/search", body, Origin=f"http://127.0.0.1:{page.port}")[0] == 200


def test_a_domain_that_points_at_this_computer_is_refused(page):
    status, body = page.get("/api/usage", Host="evil.example")
    assert (status, body["code"]) == (403, "wrong_host")
    assert page.get("/", Host=f"localhost:{page.port}")[0] == 200


def test_an_access_code_guards_the_api_but_not_the_page(page, api, monkeypatch):
    monkeypatch.setenv("ACCESS_CODE", "κωδικός-1")
    for status, body in (page.post("/api/search", {"query": "x"}), page.get("/api/research?id=x"), page.get("/api/usage")):
        assert (status, body["code"]) == (401, "access_code")
    assert api.requests == []
    assert page.get("/")[0] == 200
    # Headers carry ASCII only, so the page sends the code percent-encoded.
    code = "%CE%BA%CF%89%CE%B4%CE%B9%CE%BA%CF%8C%CF%82-1"
    assert page.post("/api/search", {"query": "x"}, **{"X-Access-Code": code})[0] == 200


# -- research -------------------------------------------------------------


def test_research_from_start_to_report(page):
    status, started = page.post("/api/research", {"query": "quick", "model": "mini"})
    assert status == 201
    task = wait_for(page, f"/api/research?id={started['request_id']}")
    assert task["status"] == "completed"
    assert task["result"]["usage"] == {"credits": 16}
    assert task["result"]["request_id"] == task["tavily_id"]
    assert "draft" not in task["progress"]
    assert 0 < task["elapsed"] < 15


def test_research_shows_the_draft_while_it_runs(page):
    _, started = page.post("/api/research", {"query": "batteries"})
    end = time.time() + 15
    while time.time() < end:
        task = page.get(f"/api/research?id={started['request_id']}")[1]
        if (task.get("progress") or {}).get("draft"):
            break
        time.sleep(0.1)
    assert task["status"] == "running"
    assert task["progress"]["draft"].startswith("# Solid-state")
    assert task["tavily_id"]


def test_research_that_fails_half_way_is_not_shown_as_complete(page):
    _, started = page.post("/api/research", {"query": "quick streamerror"})
    task = wait_for(page, f"/api/research?id={started['request_id']}")
    assert task["status"] == "failed"
    assert "An error occurred while streaming" in task["error"]
    assert "Who is shipping" in task["partial"]["content"]
    assert "result" not in task


def test_research_that_is_refused_says_why(page):
    _, started = page.post("/api/research", {"query": "err432"})
    task = wait_for(page, f"/api/research?id={started['request_id']}")
    assert (task["status"], task["error_code"]) == ("failed", "plan_limit")


def test_research_longer_than_our_limit_still_arrives(page, monkeypatch):
    monkeypatch.setattr(app, "RESEARCH_SECONDS", 0.5)
    _, started = page.post("/api/research", {"query": "a long one"})
    path = f"/api/research?id={started['request_id']}"
    end = time.time() + 5
    while (page.get(path)[1].get("progress") or {}).get("live") is not False:
        assert time.time() < end, "the page never hears that the live view has ended"
        time.sleep(0.05)
    task = wait_for(page, path)
    assert task["status"] == "completed"
    assert task["result"]["content"]


def test_research_survives_a_restart_of_the_server(page):
    _, started = page.post("/api/research", {"query": "quick"})
    path = f"/api/research?id={started['request_id']}"
    tavily_id = wait_for(page, path)["tavily_id"]
    app._tasks.clear()
    status, body = page.get(path)
    assert (status, body["code"]) == (404, "unknown_task")
    assert core.task_view(core.recovered_task(tavily_id))["progress"] == {"live": False}
    task = wait_for(page, f"{path}&tavily_id={tavily_id}")
    assert task["result"]["request_id"] == tavily_id


def test_old_tasks_are_forgotten(page, monkeypatch):
    monkeypatch.setattr(app, "MAX_TASKS", 3)
    ids = []
    for _ in range(5):
        ids.append(page.post("/api/research", {"query": "quick"})[1]["request_id"])
        wait_for(page, f"/api/research?id={ids[-1]}")
    assert len(app._tasks) <= 3
    assert page.get(f"/api/research?id={ids[-1]}")[0] == 200
    assert page.get(f"/api/research?id={ids[0]}")[0] == 404


def test_usage(page):
    assert page.get("/api/usage")[1]["account"]["current_plan"] == "Researcher"


# -- starting the server --------------------------------------------------


def test_a_port_in_use_is_explained(page):
    with pytest.raises(SystemExit) as stopped:
        app.run(port=page.port)
    assert f"--port {page.port + 1}" in str(stopped.value)


def test_a_reader_that_leaves_makes_no_noise(page, capfd):
    import socket

    with socket.create_connection(("127.0.0.1", page.port)) as sock:
        body = b'{"query":"slow1 huge"}'
        sock.sendall(
            b"POST /api/search HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n"
            b"Content-Length: %d\r\n\r\n" % len(body) + body
        )
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, b"\x01\x00\x00\x00\x00\x00\x00\x00")
    time.sleep(1.8)
    assert "Traceback" not in capfd.readouterr().err


def test_core_limits_hold_for_the_local_server():
    assert app.RESEARCH_SECONDS >= 900
    assert core.MAX_SITE_SECONDS == 150
