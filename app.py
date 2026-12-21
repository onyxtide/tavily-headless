"""The local server: the page in public/ and the /api endpoints behind it."""
import json
import os
import sys
import threading
import traceback
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit
from uuid import uuid4

from client import (
    PROJECT_DIR,
    MissingKey,
    _get_client,
    crawl_headless,
    describe_error,
    extract_headless,
    get_usage,
    map_headless,
    search_headless,
    validate_crawl_body,
    validate_extract_body,
    validate_map_body,
    validate_research_body,
    validate_search_body,
)
from functions.tavily_core import (
    UUID_RE,
    Refused,
    check_request,
    new_task,
    read_json,
    recovered_task,
    refresh_task,
    run_task,
    task_view,
)

STATIC_DIR = os.path.join(PROJECT_DIR, "public")
CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
}
LOCAL_NAMES = ("127.0.0.1", "localhost", "::1")

MAX_BODY_BYTES = 2_000_000  # five attached files fit
RESEARCH_SECONDS = 900  # after this, status requests ask Tavily directly
MAX_TASKS = 50

ENDPOINTS = {
    "/api/search": lambda body: search_headless(**validate_search_body(body)),
    "/api/extract": lambda body: extract_headless(**validate_extract_body(body)),
    "/api/crawl": lambda body: crawl_headless(**validate_crawl_body(body)),
    "/api/map": lambda body: map_headless(**validate_map_body(body)),
}

_tasks = {}
_tasks_lock = threading.Lock()


def _add_task(task_id, task):
    with _tasks_lock:
        _tasks[task_id] = task
        finished = [k for k, t in _tasks.items() if t["status"] in ("completed", "failed")]
        for old in finished[: max(0, len(_tasks) - MAX_TASKS)]:
            del _tasks[old]


def _change_task(task_id, fields):
    with _tasks_lock:
        if task_id in _tasks:
            _tasks[task_id].update(fields)


def start_research(body):
    query, params, files, files_meta = validate_research_body(body)
    _get_client()  # a missing key is better reported now than by the task
    task_id = uuid4().hex
    _add_task(task_id, new_task(query, params, files_meta))

    def save(fields):
        _change_task(task_id, fields)

    threading.Thread(
        target=run_task,
        args=(save, _get_client, query, params, files, RESEARCH_SECONDS),
        daemon=True,
    ).start()
    return {"request_id": task_id}


def research_status(task_id, tavily_id):
    """The state of a task. Tavily's own id finds it again after a restart of this server."""
    if task_id not in _tasks and UUID_RE.fullmatch(tavily_id):
        _add_task(task_id, recovered_task(tavily_id))
    with _tasks_lock:
        task = dict(_tasks.get(task_id) or {})
    if not task:
        raise Refused(404, "unknown_task", "This server does not know that research. Was it restarted?")
    changed = refresh_task(task, _get_client)
    if changed:
        _change_task(task_id, changed)
        task.update(changed)
    return task_view(task)


class Handler(BaseHTTPRequestHandler):
    server_version = "tavily-headless"
    sys_version = ""

    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    def _send(self, status, body, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _answer(self, work):
        """Send what work() returns as JSON, or the error that it raises."""
        try:
            status, result = work()
        except ConnectionError:  # the browser left before it had sent everything
            raise
        except Exception as exc:
            result = describe_error(exc)
            status = result.pop("status")
            if result["code"] == "internal":
                traceback.print_exc()
        body = json.dumps(result, indent=2, ensure_ascii=False, default=str).encode("utf-8")
        self._send(status, body, CONTENT_TYPES[".json"])

    def _check_host(self):
        """Another website can point its own name at this computer and read our answers.

        The browser then sends that name as Host.
        """
        name = urlsplit("//" + (self.headers.get("Host") or "")).hostname
        if self.server.local_only and name not in LOCAL_NAMES:
            raise Refused(
                403, "wrong_host",
                f"This server only answers to localhost, not to {name}. "
                "Start it with --host 0.0.0.0 to open it to your network",
            )

    def _file(self, path):
        root = os.path.realpath(STATIC_DIR)
        try:
            file = os.path.realpath(os.path.join(root, unquote(path).lstrip("/\\") or "index.html"))
            if os.path.commonpath([root, file]) != root:
                raise FileNotFoundError
            with open(file, "rb") as fh:
                body = fh.read()
        except (OSError, ValueError):  # ValueError: another drive, or a null byte
            self._send(404, b"Not found", CONTENT_TYPES[".txt"])
            return
        kind = CONTENT_TYPES.get(os.path.splitext(file)[1].lower(), "application/octet-stream")
        self._send(200, body, kind)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path.startswith("/api/"):
            self._answer(lambda: self._get(url))
        else:
            self._file(url.path)

    do_HEAD = do_GET

    def _get(self, url):
        self._check_host()
        check_request(self.headers, self.headers.get("Host"), has_body=False)
        if url.path == "/api/research":
            query = parse_qs(url.query)
            return 200, research_status(query.get("id", [""])[0], query.get("tavily_id", [""])[0])
        if url.path == "/api/usage":
            return 200, get_usage()
        raise Refused(404, "not_found", f"There is no {url.path}")

    def do_POST(self):
        self._answer(self._post)

    def _post(self):
        # Read first, even to refuse: closing with unread data breaks the
        # connection before the browser has seen the answer.
        length = int(self.headers.get("Content-Length") or 0)
        raw = b""
        if length <= MAX_BODY_BYTES:
            raw = self.rfile.read(length)
        else:
            while length > 0 and (chunk := self.rfile.read(min(length, 65536))):
                length -= len(chunk)
            raise Refused(413, "too_large", f"The request is larger than {MAX_BODY_BYTES // 1000} KB")
        self._check_host()
        check_request(self.headers, self.headers.get("Host"), has_body=True)
        path = urlsplit(self.path).path
        if path == "/api/research":
            return 201, start_research(read_json(raw))
        if path in ENDPOINTS:
            return 200, ENDPOINTS[path](read_json(raw))
        raise Refused(404, "not_found", f"There is no {path}")


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # On Windows, reusing an address lets two servers share one port unnoticed.
    allow_reuse_address = os.name != "nt"

    def __init__(self, address):
        super().__init__(address, Handler)
        self.local_only = address[0] in LOCAL_NAMES

    def handle_error(self, request, client_address):
        # A browser that cancels a request or closes its tab is not an error.
        if not isinstance(sys.exc_info()[1], ConnectionError):
            super().handle_error(request, client_address)


def run(host="127.0.0.1", port=8000, open_browser=False):
    try:
        server = Server((host, port))
    except OSError as exc:
        raise SystemExit(
            f"error: cannot use port {port} ({exc.strerror}). Try another one: --port {port + 1}"
        ) from None
    url = f"http://{'127.0.0.1' if host in ('', '0.0.0.0') else host}:{port}"
    print(f"Tavily Headless is running at {url} (Ctrl+C stops it)")
    try:
        _get_client()
    except MissingKey as exc:
        print(f"note: {exc}")
    if not server.local_only and not os.getenv("ACCESS_CODE"):
        print("note: everyone on your network can spend your Tavily credits. Set ACCESS_CODE to ask for a code.")
    if open_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    run()
