"""The hosted version: the same endpoints as app.py, as Firebase functions.

A research task can take longer than one request may last. api_research stores
it in Firestore, research_worker runs it, and the page asks api_research how it
is going.
"""
import json
import os

from firebase_admin import firestore, initialize_app
from firebase_functions import firestore_fn, https_fn, params
from google.api_core.exceptions import FailedPrecondition

from tavily_core import (
    UUID_RE,
    Refused,
    check_request,
    describe_error,
    fetch_usage,
    make_client,
    new_task,
    read_json,
    recovered_task,
    refresh_task,
    run_task,
    task_view,
    validate_crawl_body,
    validate_extract_body,
    validate_map_body,
    validate_research_body,
    validate_search_body,
)

initialize_app()

TAVILY_API_KEY = params.SecretParam("TAVILY_API_KEY")
REGION = "us-central1"

# Firebase Hosting drops a request after 60 seconds, so Tavily gets less.
MAX_SECONDS = 50
# The platform stops research_worker at 540 seconds. A stalled stream can hold
# it up to STALL_SECONDS (90) longer than this.
WORKER_SECONDS = 430

# Firestore refuses lists inside lists, which these can contain, so they are
# stored as JSON text.
JSON_FIELDS = ("params", "result", "partial")


def _client():
    return make_client(TAVILY_API_KEY.value)


def _reply(req, methods, work):
    """Answer with what work() returns, or with the error that it raises."""
    try:
        if req.method not in methods:
            raise Refused(405, "wrong_method", f"{req.method} is not possible here")
        # Hosting calls the function under another name and passes the site's own along.
        host = req.headers.get("X-Forwarded-Host") or req.headers.get("Host")
        check_request(req.headers, host, has_body=req.method == "POST")
        status, result = work()
    except Exception as exc:
        result = describe_error(exc)
        status = result.pop("status")
        if result["code"] == "internal":
            print(f"{req.path}: {exc!r}")
    return https_fn.Response(
        json.dumps(result, ensure_ascii=False, default=str),
        status=status,
        headers={"Cache-Control": "no-store"},
        content_type="application/json; charset=utf-8",
    )


@https_fn.on_request(region=REGION, timeout_sec=60, secrets=[TAVILY_API_KEY])
def api_search(req: https_fn.Request) -> https_fn.Response:
    def work():
        return 200, _client().search(**validate_search_body(read_json(req.data)), timeout=MAX_SECONDS)

    return _reply(req, ["POST"], work)


@https_fn.on_request(region=REGION, timeout_sec=60, secrets=[TAVILY_API_KEY])
def api_extract(req: https_fn.Request) -> https_fn.Response:
    def work():
        return 200, _client().extract(**validate_extract_body(read_json(req.data), MAX_SECONDS))

    return _reply(req, ["POST"], work)


@https_fn.on_request(region=REGION, timeout_sec=60, secrets=[TAVILY_API_KEY])
def api_crawl(req: https_fn.Request) -> https_fn.Response:
    def work():
        return 200, _client().crawl(**validate_crawl_body(read_json(req.data), MAX_SECONDS))

    return _reply(req, ["POST"], work)


@https_fn.on_request(region=REGION, timeout_sec=60, secrets=[TAVILY_API_KEY])
def api_map(req: https_fn.Request) -> https_fn.Response:
    def work():
        return 200, _client().map(**validate_map_body(read_json(req.data), MAX_SECONDS))

    return _reply(req, ["POST"], work)


@https_fn.on_request(region=REGION, timeout_sec=60, secrets=[TAVILY_API_KEY])
def api_usage(req: https_fn.Request) -> https_fn.Response:
    def work():
        if not os.getenv("ACCESS_CODE"):
            raise Refused(403, "usage_private", "Set an ACCESS_CODE to see your credits on the hosted page")
        return 200, fetch_usage(_client())

    return _reply(req, ["GET"], work)


# ---------------------------------------------------------------------------
# Research
# ---------------------------------------------------------------------------


def _pack(fields):
    return {
        f"{k}_json" if k in JSON_FIELDS else k: json.dumps(v) if k in JSON_FIELDS and v is not None else v
        for k, v in fields.items()
    }


def _unpack(document):
    return {
        k.removesuffix("_json"): json.loads(v) if k.endswith("_json") and v else v
        for k, v in document.items()
    }


@https_fn.on_request(region=REGION, timeout_sec=60, secrets=[TAVILY_API_KEY])
def api_research(req: https_fn.Request) -> https_fn.Response:
    def start():
        query, options, files, files_meta = validate_research_body(read_json(req.data))
        db = firestore.client()
        ref = db.collection("research_tasks").document()
        # Files get their own document: they can come close to Firestore's limit
        # of 1 MiB, and the task is rewritten with every progress report.
        if files:
            db.collection("research_files").document(ref.id).set({"files": files})
        ref.set(_pack(new_task(query, options, files_meta)))
        return 201, {"request_id": ref.id}

    def status():
        task_id, tavily_id = req.args.get("id", ""), req.args.get("tavily_id", "")
        if not task_id or "/" in task_id:
            raise ValueError("id is required")
        ref = firestore.client().collection("research_tasks").document(task_id)
        snapshot = ref.get()
        if snapshot.exists:
            task = _unpack(snapshot.to_dict())
        elif UUID_RE.fullmatch(tavily_id):
            task = recovered_task(tavily_id)
        else:
            raise Refused(404, "unknown_task", "This research is not stored here")
        changed = refresh_task(task, _client)
        if changed:
            task.update(changed)
            if snapshot.exists:
                ref.update(_pack(changed))
        return 200, task_view(task)

    return _reply(req, ["GET", "POST"], lambda: status() if req.method == "GET" else start())


@firestore_fn.on_document_created(
    document="research_tasks/{taskId}",
    region=REGION,
    timeout_sec=540,
    memory=512,
    secrets=[TAVILY_API_KEY],
)
def research_worker(event: firestore_fn.Event) -> None:
    db = firestore.client()
    task_id = event.params["taskId"]
    ref = db.collection("research_tasks").document(task_id)
    files_ref = db.collection("research_files").document(task_id)

    # Firebase may deliver an event twice. Only the run that changes the fresh
    # task goes on, so one question is never paid for twice.
    snapshot = ref.get()
    task = _unpack(snapshot.to_dict() or {})
    if task.get("status") != "pending":
        return
    try:
        ref.update({"status": "running"}, option=db.write_option(last_update_time=snapshot.update_time))
    except FailedPrecondition:
        return

    def save(fields):
        try:
            ref.update(_pack(fields))
        except Exception as exc:
            if fields.get("status") in ("completed", "failed"):
                raise
            print(f"progress of {task_id} not saved: {exc!r}")  # the next report will do

    files = (files_ref.get().to_dict() or {}).get("files") if task.get("files_meta") else None
    try:
        run_task(save, _client, task["query"], task["params"], files, WORKER_SECONDS)
    finally:
        if files:
            files_ref.delete()
