"""The Firebase version, with an in-memory Firestore."""
import copy
import json
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

pytest.importorskip("firebase_functions")
pytest.importorskip("firebase_admin")

from flask import Request  # noqa: E402
from google.api_core.exceptions import FailedPrecondition, NotFound  # noqa: E402
from werkzeug.test import EnvironBuilder  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "functions"))

import main  # noqa: E402
import tavily_core as core  # noqa: E402


# -- Firestore, as far as main.py uses it ---------------------------------


def check(value, inside_list=False):
    """Refuse what the real Firestore refuses."""
    if isinstance(value, list):
        assert not inside_list, "Firestore refuses lists inside lists"
        for item in value:
            check(item, True)
    elif isinstance(value, dict):
        for key, item in value.items():
            assert isinstance(key, str) and key, "Firestore keys are non-empty text"
            check(item)
    else:
        assert value is None or isinstance(value, (str, int, float, bool)), type(value)


class Document:
    def __init__(self, table, key):
        self.table, self.id = table, key

    def _put(self, data):
        check(data)
        assert len(json.dumps(data)) < 1_000_000, "Firestore documents end at 1 MiB"
        self.table[self.id] = (copy.deepcopy(data), time.time_ns())

    def get(self):
        data, version = self.table.get(self.id, (None, None))
        return SimpleNamespace(
            exists=data is not None, id=self.id, update_time=version, to_dict=lambda: copy.deepcopy(data)
        )

    def set(self, data):
        self._put(data)

    def update(self, data, option=None):
        if self.id not in self.table:
            raise NotFound(self.id)
        current, version = self.table[self.id]
        if option is not None and option != version:
            raise FailedPrecondition("changed since it was read")
        self._put({**current, **data})

    def delete(self):
        self.table.pop(self.id, None)


class Firestore:
    def __init__(self):
        self.tables = {}

    def collection(self, name):
        table = self.tables.setdefault(name, {})
        return SimpleNamespace(document=lambda key=None: Document(table, key or f"task{len(table) + 1}"))

    def write_option(self, last_update_time):
        return last_update_time


@pytest.fixture
def hosted(api, monkeypatch):
    """The hosted app: hosted.call(...) for HTTP, hosted.work(id) for the background worker."""
    db = Firestore()
    monkeypatch.setattr(main.firestore, "client", lambda: db)
    monkeypatch.setattr(core, "PROGRESS_SECONDS", 0)
    monkeypatch.setattr(core, "FIRST_LOOKS_SECONDS", 0.05)
    monkeypatch.setattr(core, "POLL_SECONDS", 0.1)

    def call(endpoint, method="POST", body=None, query="", headers=None, raw=None, content_type="application/json"):
        builder = EnvironBuilder(
            path=f"/api/{endpoint}", method=method, query_string=query, headers=headers or {},
            data=raw if raw is not None else json.dumps(body) if body is not None else None,
            content_type=content_type if method == "POST" else None,
        )
        response = getattr(main, f"api_{endpoint}")(Request(builder.get_environ()))
        return response.status_code, json.loads(response.get_data() or b"null"), response.headers

    def work(task_id):
        snapshot = db.collection("research_tasks").document(task_id).get()
        main.research_worker.__wrapped__(SimpleNamespace(params={"taskId": task_id}, data=snapshot))

    def start(query, **options):
        status, body, _ = call("research", body={"query": query, **options})
        assert status == 201, body
        return body["request_id"]

    def look(task_id, query=""):
        return call("research", "GET", query=f"id={task_id}{query}")[1]

    return SimpleNamespace(call=call, work=work, start=start, look=look, db=db)


def task_document(hosted, task_id):
    return hosted.db.collection("research_tasks").document(task_id)


# -- direct endpoints -----------------------------------------------------


def test_the_four_direct_endpoints(hosted, api):
    assert hosted.call("search", body={"query": "x"})[1]["results"]
    assert hosted.call("extract", body={"urls": ["https://a.com"]})[1]["results"]
    assert hosted.call("crawl", body={"url": "a.com"})[1]["results"]
    assert hosted.call("map", body={"url": "a.com"})[1]["results"]
    assert [r["endpoint"] for r in api.requests] == ["search", "extract", "crawl", "map"]


def test_answers_come_before_hosting_gives_up_at_60_seconds(hosted, api):
    hosted.call("crawl", body={"url": "a.com"})
    hosted.call("map", body={"url": "a.com"})
    assert [r["body"]["timeout"] for r in api.requests] == [50, 50]
    status, body, _ = hosted.call("crawl", body={"url": "a.com", "timeout": 100})
    assert status == 400 and "between 10 and 50" in body["error"]
    status, body, _ = hosted.call("extract", body={"urls": ["a.com"], "timeout": 60})
    assert status == 400 and "between 1 and 50" in body["error"]


def test_errors_read_the_same_as_on_the_local_server(hosted):
    status, body, _ = hosted.call("search", body={"query": "err429"})
    assert (status, body["code"], body["retry_after"]) == (429, "rate_limited", 60)
    status, body, _ = hosted.call("search", body={"query": "x", "max_results": 99})
    assert (status, body["code"]) == (400, "invalid")
    assert hosted.call("search", raw=b"{oops")[0] == 400


def test_other_sites_cannot_use_it(hosted, api):
    body = {"query": "x"}
    status, _, headers = hosted.call("search", body=body, headers={"Origin": "https://evil.example"})
    assert status == 403 and "Access-Control-Allow-Origin" not in headers
    assert hosted.call("search", raw=b'{"query":"x"}', content_type="text/plain")[0] == 415
    assert hosted.call("search", "GET")[0] == 405
    assert api.requests == []


def test_the_sites_own_page_can_use_it_behind_hosting(hosted):
    # Hosting forwards to the function under another host name and names the site here.
    headers = {"Origin": "https://my-app.web.app", "Host": "api-search-abc.a.run.app", "X-Forwarded-Host": "my-app.web.app"}
    assert hosted.call("search", body={"query": "x"}, headers=headers)[0] == 200


def test_access_code(hosted, api, monkeypatch):
    monkeypatch.setenv("ACCESS_CODE", "s3cret")
    for endpoint in ("search", "extract", "crawl", "map", "research"):
        status, body, _ = hosted.call(endpoint, body={"query": "x", "url": "a.com", "urls": "a.com"})
        assert (status, body["code"]) == (401, "access_code")
    assert api.requests == []
    assert hosted.call("search", body={"query": "x"}, headers={"X-Access-Code": "s3cret"})[0] == 200


def test_the_plan_is_only_shown_behind_an_access_code(hosted, monkeypatch):
    status, body, _ = hosted.call("usage", "GET")
    assert (status, body["code"]) == (403, "usage_private")
    monkeypatch.setenv("ACCESS_CODE", "s3cret")
    status, body, _ = hosted.call("usage", "GET", headers={"X-Access-Code": "s3cret"})
    assert body["account"]["plan_limit"] == 1000


# -- research -------------------------------------------------------------


def test_research_from_start_to_report(hosted):
    task_id = hosted.start("quick", model="mini")
    assert hosted.look(task_id)["status"] == "pending"
    hosted.work(task_id)
    task = hosted.look(task_id)
    assert task["status"] == "completed"
    assert task["result"]["usage"] == {"credits": 16}
    assert task["result"]["request_id"] == task["tavily_id"]
    assert "draft" not in task["progress"]


def test_a_structured_report_with_lists_in_lists(hosted):
    schema = {"properties": {"company": {"type": "string", "description": "name"}}}
    task_id = hosted.start("quick", output_schema=schema)
    hosted.work(task_id)
    assert hosted.look(task_id)["result"]["content"]["grid"] == [[1, 2], [3, 4]]


def test_a_schema_with_lists_in_lists(hosted, api):
    prop = {"type": "string", "description": "size", "enum": ["S", "M"], "examples": [["S"], ["M"]]}
    task_id = hosted.start("quick", output_schema={"properties": {"size": prop}})
    hosted.work(task_id)
    assert api.requests[-1]["body"]["output_schema"]["properties"]["size"] == prop


def test_a_trigger_that_fires_twice_starts_one_research(hosted, api):
    task_id = hosted.start("quick")
    hosted.work(task_id)
    hosted.work(task_id)
    assert [r["endpoint"] for r in api.requests] == ["research"]


def test_a_failure_half_way_keeps_the_draft_apart(hosted):
    task_id = hosted.start("quick streamerror")
    hosted.work(task_id)
    task = hosted.look(task_id)
    assert task["status"] == "failed" and "Who is shipping" in task["partial"]["content"]
    assert "result" not in task


def test_research_longer_than_a_function_may_run_still_arrives(hosted, monkeypatch):
    monkeypatch.setattr(main, "WORKER_SECONDS", 0.5)
    task_id = hosted.start("a long one")
    hosted.work(task_id)
    assert hosted.look(task_id)["status"] == "running"
    end = time.time() + 10
    while (task := hosted.look(task_id))["status"] == "running" and time.time() < end:
        time.sleep(0.1)
    assert task["status"] == "completed" and task["result"]["content"]


def test_a_worker_that_was_killed_does_not_leave_the_task_running(hosted):
    task_id = hosted.start("quick")
    hosted.work(task_id)
    done = hosted.look(task_id)
    long_ago = time.time() - 600
    lost = {"status": "running", "result_json": None, "updated_at": long_ago}
    task_document(hosted, task_id).update(lost)
    assert hosted.look(task_id)["result"]["content"] == done["result"]["content"]
    task_document(hosted, task_id).update({**lost, "tavily_id": None})
    task = hosted.look(task_id)
    assert task["status"] == "failed" and "Run it again" in task["error"]


def test_a_worker_that_never_starts_is_reported(hosted):
    task_id = hosted.start("quick")
    task_document(hosted, task_id).update({"updated_at": time.time() - 600})
    task = hosted.look(task_id)
    assert task["status"] == "failed" and "research_worker" in task["error"]


def test_files_reach_tavily_and_are_deleted(hosted, api):
    files = [{"name": "notes.md", "data": "zrTPjc6/"}]
    task_id = hosted.start("quick", files=files)
    assert hosted.db.tables["research_files"]
    hosted.work(task_id)
    assert api.requests[-1]["body"]["files"][0]["name"] == "notes.md"
    assert not hosted.db.tables["research_files"]


def test_an_unknown_task(hosted):
    status, body, _ = hosted.call("research", "GET", query="id=nothing")
    assert (status, body["code"]) == (404, "unknown_task")
    assert hosted.call("research", "GET")[0] == 400


def test_the_worker_has_time_to_stop_before_firebase_stops_it():
    assert main.WORKER_SECONDS + core.STALL_SECONDS < 540
