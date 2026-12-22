"""A stand-in for api.tavily.com, shaped after its documented responses.

Tests and local demos run against it, so they need no API key and spend no
credits. Words inside the query, URL or research question steer it:

    slow2       answer after 2 seconds
    err429      answer with that status (400 401 403 422 429 432 433 434 500)
    noresults   an empty result list
    strange     (search) a result in a form that nobody expects
    evil        page content that tries to run scripts
    huge        page content of about 200 KB
    layout      page content of an old site, which is laid out with tables
    nested      page content that no Markdown parser gets to the end of
    many        a map with 300 links
    bad         (extract) that URL fails

    quick       research without the pauses between steps
    crlf        research events separated by CRLF
    drop        the research connection breaks half way; the task completes 1 s later
    streamerror research reports an error half way
    silent      research stops sending events and never completes
    norecord    the finished research cannot be looked up
    linger      research takes 5 more seconds between its last word and its end
"""
import json
import re
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PAGE = """# Solid-state batteries in 2026

> Pilot lines moved from grams to kilowatt-hours this year.

Energy density keeps climbing, [as this table shows](https://example.org/table), and the
main open question is **cost per kWh**.

## What changed

1. Sulfide electrolytes left the lab
2. Dry coating cut solvent use
   - fewer ovens
   - smaller footprint

| Maker | Chemistry | Wh/kg |
|---|---|---|
| Alpha Cells | sulfide | 410 |
| Beta Energy | oxide | 365 |

```python
def ok(a, b):
    return a < b and b > 0  # keep & compare
```

Inline code like `a < b && c` must read back the same. More at <https://example.org/auto>.
"""

MENU = "[Skip to content](#main)\n\n* [Home](/)\n* [Docs](/docs)\n\n"

# How Tavily tells of an old page whose menus and columns are tables.
LAYOUT = """![](player/back.png)

|  |  |  |  |  |  |  |
| --- | --- | --- | --- | --- | --- | --- |
|  | --- | --- |  | Solid-state batteries | Lesson 30 | In this lesson you will learn why the \
makers of batteries want to replace the liquid between the poles, what keeps them from doing so, \
and how the plants of the coming years will differ from those of today. |

|  |
| --- |
| Working in class [Print the maps](/maps) |

| Maker | 2025 | 2026 | |
| --- | --- | --- | --- |
| Alpha Cells | - | 410 | |
| Beta Energy | - | 365 | |
"""

NAMES = "# Set `raw_content` to *text*\n\nThen it is 2 * 3 times smaller."

EVIL = """
<script>window.__pwned = 'script'</script>
<img src=x onerror="window.__pwned='img'">
<a href="javascript:window.__pwned='link'">bad link</a>
<iframe srcdoc="<script>parent.__pwned='frame'</script>"></iframe>
<form action="https://evil.example"><input name=q><button>Sign in</button></form>
<style>body{display:none}</style>

Line one<br>Line two
"""

REPORT = [
    "# Solid-state batteries: where things stand\n\n",
    "Pilot production started at three makers in 2026 [1][2]. ",
    "Cost remains the blocker, at roughly twice lithium-ion [3].\n\n",
    "## Who is shipping\n\n",
    "- **Alpha Cells** runs a 0.5 GWh line [1]\n- **Beta Energy** ships to drones [2]\n\n",
    "> The bottleneck moved from chemistry to coating speed [4].\n\n",
    "## Cost outlook\n\n",
    "| Year | $/kWh |\n|---|---|\n| 2026 | 210 |\n| 2028 | 140 |\n\n",
    "The gap closes only if dry coating scales [3][5].\n\n",
    "### Assumptions\n\nVolumes double yearly, see `list[0]` and list[0] in the appendix.\n\n",
    "```\nif cost < 100 && volume > 10: buy()\n```\n\n",
    "## Risks\n\nSulfide handling needs dry rooms [2]. ",
    "Recycling routes are unproven [5].\n",
]

STRUCTURED = {
    "company": "Alpha Cells",
    "key_metrics": ["410 Wh/kg", "0.5 GWh line"],
    "financial_details": {"operating_income": -12.5},
    "grid": [[1, 2], [3, 4]],
    "products": [{"name": "A1", "price": 12}, {"name": "B2", "price": 30}],
}

TITLES = [
    "Solid-state cells reach pilot scale",
    "A long headline about batteries that keeps going until it has to wrap on to a second line in most layouts",
    "Dry coating explained",
    "Ποια είναι η κατάσταση των μπαταριών στερεάς κατάστασης",
    "Why sulfides won",
]

_MAKERS = ["Alpha Cells", "Beta Energy", "Gamma Power", "Delta Cells", "Epsilon", "Zeta Storage"]

# Passages of the page, joined with [...], in the forms that Tavily really sends them.
SNIPPETS = [
    "Makers moved from grams to kilowatt-hours this year. [...] Dry coating cut solvent use and "
    "the footprint of the plant. [...] Cost per kWh is still about twice that of lithium-ion.",
    # Markdown, which starts with the title of the page.
    "# TITLE\u00b6\n## What changed\n- Sulfide electrolytes left the lab\n"
    "- Dry coating cut solvent use, as [the table](/table) shows\n- `a < b` for every Cell<oxide> "
    "[...] \n[![Chart of the cost](/cost.png)](/cost)\n\nCost per kWh: **210 dollars**\n"
    "Lithium-ion: 105 dollars [...] Then run `make`, and after it `cells --all <oxide>",
    # A table that goes on after a gap.
    "## Who is shipping\n| Maker | Chemistry | Wh/kg |\n| --- | --- | --- |\n"
    + "\n".join(f"| {name} | sulfide | {410 - i} |" for i, name in enumerate(_MAKERS))
    + " [...] \n"
    + "\n".join(f"| {name} Asia | oxide | {365 - i} |" for i, name in enumerate(_MAKERS)),
    # A table without its head, and one that lost its lines.
    "| 17 | Αυστρία | 9.107.266 |\n| 18 | Ελβετία | 9.007.798 | [...] | 1η εργασία | --- | --- | "
    "Με τη βοήθεια του πίνακα | --- | σημειώστε τις πιο πυκνοκατοικημένες χώρες.",
]

SITES = ["cellnews.example", "gridreport.example", "labnotes.example", "energeia.example"]

ERRORS = {
    400: "Invalid topic.",
    401: "Unauthorized: missing or invalid API key.",
    403: "This URL is not supported.",
    429: "Your request has been blocked due to excessive requests.",
    432: "This request exceeds your plan's set usage limit.",
    433: "This request exceeds the pay-as-you-go limit.",
    434: "Live content fetching is temporarily unavailable on your plan.",
    500: "Internal Server Error",
}


PIXEL = (
    b"GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\x00\x00\x00!\xf9\x04\x01\x00\x00\x00\x00"
    b",\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"
)


def _error(message):
    return {"detail": {"error": message}}


def _icon(letter):
    hue = ord(letter[0]) * 47 % 360
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
        f'<rect width="32" height="32" rx="6" fill="hsl({hue} 45% 45%)"/>'
        '<text x="16" y="22" font-family="sans-serif" font-size="17" font-weight="700" '
        f'text-anchor="middle" fill="#fff">{letter.upper()}</text></svg>'
    )


def _picture(seed):
    hue = seed * 67 % 360
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200">'
        f'<rect width="300" height="200" fill="hsl({hue} 35% 40%)"/>'
        f'<circle cx="{90 + seed * 23 % 120}" cy="100" r="54" fill="hsl({hue} 45% 62%)"/></svg>'
    )


class _Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def _reply(self, obj, status=200, headers=None):
        self._send(json.dumps(obj).encode(), status, "application/json", headers)

    def _send(self, body, status, content_type, headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def _asset(self, path):
        return f"{self.server.url}/{path}"

    # -- GET --------------------------------------------------------------

    def do_GET(self):
        url = urlparse(self.path)
        parts = url.path.strip("/").split("/")
        if parts[0] == "_requests":
            self._reply(self.server.requests)
        elif parts[0] == "icon":
            self._send(_icon(parts[1]).encode(), 200, "image/svg+xml")
        elif parts[0] == "picture":
            self._send(_picture(int(parts[1])).encode(), 200, "image/svg+xml")
        elif parts[0] == "pixel":
            self._send(PIXEL, 200, "image/gif")
        elif parts[0] == "usage":
            self._reply(
                {
                    "key": {
                        "usage": 150, "limit": 1000, "search_usage": 100, "extract_usage": 25,
                        "crawl_usage": 15, "map_usage": 7, "research_usage": 3,
                    },
                    "account": {
                        "current_plan": "Researcher", "plan_usage": 412, "plan_limit": 1000,
                        "paygo_usage": 0, "paygo_limit": 0,
                    },
                }
            )
        elif parts[0] == "research":
            self._research_record(parts[1], parse_qs(url.query))
        else:
            self._reply(_error("Not Found"), 404)

    def _research_record(self, request_id, query):
        self.server.looks += 1
        task = self.server.research.get(request_id)
        if not task or task["hidden"]:
            self._reply(_error("Research task not found"), 404)
        elif task["status"] == "failed":
            self._reply({"request_id": request_id, "status": "failed", "response_time": 3})
        elif task["status"] != "completed":
            self._reply({"request_id": request_id, "status": "in_progress", "response_time": 1}, 202)
        else:
            record = {
                "request_id": request_id, "created_at": "2026-12-21T10:00:00Z",
                "status": "completed", "content": task["content"],
                "sources": self._sources(), "response_time": 12,
            }
            if query.get("include_usage") == ["true"]:
                record["usage"] = {"credits": 16}
            self._reply(record)

    # -- POST -------------------------------------------------------------

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        endpoint = self.path.strip("/")
        self.server.requests.append({"endpoint": endpoint, "body": body})
        words = " ".join(str(body.get(k) or "") for k in ("query", "url", "input", "urls"))
        slow = re.search(r"slow(\d+)", words)
        if slow:
            time.sleep(int(slow.group(1)))
        if "err422" in words:
            return self._reply(
                {"detail": [{"loc": ["body", "query"], "msg": "Input should be a valid string"}]}, 422
            )
        failing = re.search(r"err(\d{3})", words)
        if failing:
            status = int(failing.group(1))
            retry = {"Retry-After": "60"} if status == 429 else None
            return self._reply(_error(ERRORS[status]), status, retry)
        answer = getattr(self, f"_{endpoint}", None)
        if answer is None:
            return self._reply(_error("Not Found"), 404)
        answer(body, words)

    def _content(self, words):
        if "nested" in words:
            return "> " * 5000 + "At the bottom"
        return (LAYOUT if "layout" in words else PAGE) + (EVIL if "evil" in words else "") + ("lorem ipsum dolor " * 11000 if "huge" in words else "")

    def _search(self, body, words):
        results = []
        for i in range(0 if "noresults" in words else body.get("max_results", 10)):
            site = SITES[i % 4]
            result = {
                "title": TITLES[i % 5],
                "url": f"https://www.{site}/2026/12/{i + 1}/solid-state?ref=search&i={i}",
                "content": SNIPPETS[i % 4].replace("TITLE", TITLES[i % 5]),
                "score": round(0.98 - i * 0.045, 5),
                "favicon": self._asset(f"icon/{site[0]}"),
                "raw_content": self._content(words) if body.get("include_raw_content") else None,
            }
            if body.get("include_images"):
                # Whatever stood on the page, the pixels that count its visitors included.
                result["images"] = [self._asset(f"picture/{i + 5}"), self._asset("pixel")]
            if body.get("include_published_date") or body.get("topic") == "news":
                result["published_date"] = f"Tue, {10 + i} Dec 2026 17:00:00 GMT" if i % 3 != 2 else None
            results.append(result)
        if "strange" in words:
            results = [None]
        images = []
        if body.get("include_images"):
            images = [{"url": self._asset(f"picture/{i}"), "description": f"Chart {i}"} for i in range(5)]
            if not body.get("include_image_descriptions"):
                images = [image["url"] for image in images]
        out = {
            "query": body["query"], "answer": None, "images": images, "results": results,
            "response_time": 1.23, "request_id": str(uuid.uuid4()),
        }
        depth = body.get("search_depth", "basic")
        if body.get("auto_parameters"):
            depth = body.get("search_depth", "advanced")
            out["auto_parameters"] = {"topic": body.get("topic", "news"), "search_depth": depth}
        if body.get("include_usage"):
            out["usage"] = {"credits": 2 if depth == "advanced" else 1}
        self._reply(out)

    def _extract(self, body, words):
        results, failed = [], []
        for url in body["urls"]:
            if "bad" in url:
                failed.append({"url": url, "error": "Failed to retrieve content"})
            else:
                results.append(
                    {
                        "url": url, "raw_content": self._content(words),
                        "favicon": self._asset("icon/" + urlparse(url).netloc.replace("www.", "")[0]),
                        "images": [self._asset("picture/7")] if body.get("include_images") else [],
                    }
                )
        self._reply(
            {
                "results": results, "failed_results": failed, "response_time": 0.8,
                "usage": {"credits": len(results) // 5}, "request_id": str(uuid.uuid4()),
            }
        )

    def _site(self, body, count):
        base = body["url"].rstrip("/")
        paths = [
            "", "/docs", "/docs/intro", "/docs/api", "/docs/api/search", "/docs/api/extract",
            "/docs/sdk/python", "/docs/sdk/js", "/blog", "/blog/2026/launch", "/blog/2026/pricing",
            "/about", "/legal/privacy",
        ]
        urls = [base + path for path in paths]
        if body.get("allow_external", True):
            urls.append("https://github.com/example/repo")
        urls += [f"{base}/docs/page/{i}" for i in range(count)]
        return base, urls[: min(count, body.get("limit", 50))]

    def _crawl(self, body, words):
        base, urls = self._site(body, 0 if "noresults" in words else 14)
        results = [
            {
                "url": url, "favicon": self._asset("icon/d"),
                "raw_content": ["Short page.", MENU + self._content(words), NAMES][i % 3],
            }
            for i, url in enumerate(urls)
        ]
        self._reply(
            {
                "base_url": base, "results": results, "response_time": 9.1,
                "usage": {"credits": 5}, "request_id": str(uuid.uuid4()),
            }
        )

    def _map(self, body, words):
        base, urls = self._site(body, 0 if "noresults" in words else 300 if "many" in words else 40)
        self._reply(
            {
                "base_url": base, "results": urls, "response_time": 2.2,
                "usage": {"credits": 4}, "request_id": str(uuid.uuid4()),
            }
        )

    # -- research ---------------------------------------------------------

    def _sources(self):
        titles = [
            "Alpha Cells opens pilot line", "Beta Energy field report", "Battery cost tracker 2026",
            "Coating speed is the new chemistry", "Recycling solid electrolytes: a review",
        ]
        return [
            {
                "url": f"https://www.{SITES[i % 4]}/articles/solid-state-{i + 1}", "title": title,
                "favicon": self._asset(f"icon/{SITES[i % 4][0]}"),
            }
            for i, title in enumerate(titles)
        ]

    def _research(self, body, words):
        request_id = str(uuid.uuid4())
        structured = bool(body.get("output_schema"))
        task = self.server.research[request_id] = {
            "status": "in_progress",
            "content": STRUCTURED if structured else "".join(REPORT),
            "hidden": "norecord" in words,
        }
        sources = self._sources()
        end = b"\r\n\r\n" if "crlf" in words else b"\n\n"
        pause = 0.01 if "quick" in words else 0.45

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("x-request-id", request_id)
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()

        def chunk(data):
            self.wfile.write(b"%x\r\n" % len(data) + data + b"\r\n")
            self.wfile.flush()

        def send(payload):
            chunk(b"data: " + json.dumps(payload).encode() + end)
            time.sleep(pause)

        def delta(**fields):
            send({"object": "chat.completion.chunk", "choices": [{"delta": {"role": "assistant", **fields}}]})

        def step(kind, name, text, **fields):
            delta(tool_calls={"type": kind, kind: [{"name": name, "id": "1", "arguments": text, **fields}]})

        try:
            step("tool_call", "Planning", "Planning the research")
            if "silent" in words:
                time.sleep(3600)
            step("tool_response", "Planning", "Split into makers, cost and risk")
            for i, query in enumerate(
                [
                    "solid state battery pilot line 2026", "solid state battery cost per kWh",
                    "dry coating electrode throughput", "sulfide electrolyte dry room requirements",
                ]
            ):
                step("tool_call", "WebSearch", "Searching the web", queries=[query])
                step("tool_response", "WebSearch", f"Read {i + 3} pages", sources=sources[i : i + 2])
            step("tool_call", "ResearchSubtopic", "Cost outlook for solid-state cells")
            step("tool_response", "ResearchSubtopic", "Cost outlook done")
            step("tool_call", "Generating", "Writing the report")
            for i, part in enumerate([STRUCTURED] if structured else REPORT):
                if i == 4 and "streamerror" in words:
                    task["status"] = "failed"
                    send({"object": "error", "error": "An error occurred while streaming the research task"})
                    return chunk(b"")
                if i == 4 and "drop" in words:
                    threading.Timer(1, lambda: task.update(status="completed")).start()
                    self.close_connection = True
                    return None
                delta(content=part)
            if "linger" in words:
                time.sleep(2.5)
                step("tool_response", "Generating", "Checking the report")
                time.sleep(2.5)
            delta(sources=sources)
            task["status"] = "completed"
            chunk(b"event: done" + end)
            chunk(b"")
        except OSError:  # the reader went away; Tavily carries on without it
            if "silent" not in words:
                threading.Timer(1, lambda: task.update(status="completed")).start()


class FakeTavily(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, port=0):
        super().__init__(("127.0.0.1", port), _Handler)
        self.url = f"http://127.0.0.1:{self.server_port}"
        self.requests = []  # every POST: {"endpoint", "body"}
        self.research = {}
        self.looks = 0  # GET /research/{id} calls

    def handle_error(self, request, client_address):
        pass  # readers that go away are part of the tests

    def start(self):
        threading.Thread(target=self.serve_forever, args=(0.02,), daemon=True).start()
        return self


if __name__ == "__main__":
    server = FakeTavily(int(sys.argv[1]) if len(sys.argv) > 1 else 9100)
    print(f"Fake Tavily API: {server.url}")
    server.serve_forever()
