"""What the local app and the Firebase functions share.

Request validation, the Tavily client, error messages and the research runner.
It lives in this folder because Firebase uploads only this folder; client.py
imports it from here.
"""
import base64
import binascii
import datetime
import hmac
import itertools
import json
import os
import re
import time
from urllib.parse import unquote, urlsplit

import requests
from requests.adapters import HTTPAdapter
from tavily import TavilyClient
from tavily.errors import TimeoutError as SdkTimeout

SEARCH_DEPTHS = ("basic", "advanced", "fast", "ultra-fast")
TOPICS = ("general", "news", "finance")
TIME_RANGES = ("day", "week", "month", "year")
EXTRACT_DEPTHS = ("basic", "advanced")
CONTENT_FORMATS = ("markdown", "text")
DOMAIN_MODES = ("restrict", "prefer")
RESEARCH_MODELS = ("mini", "pro", "auto")
OUTPUT_LENGTHS = ("short", "standard", "long")
CITATION_FORMATS = ("numbered", "mla", "apa", "chicago")
SCHEMA_TYPES = ("object", "string", "integer", "number", "array")
COUNTRIES = (
    "afghanistan", "albania", "algeria", "andorra", "angola", "argentina",
    "armenia", "australia", "austria", "azerbaijan", "bahamas", "bahrain",
    "bangladesh", "barbados", "belarus", "belgium", "belize", "benin",
    "bhutan", "bolivia", "bosnia and herzegovina", "botswana", "brazil",
    "brunei", "bulgaria", "burkina faso", "burundi", "cambodia", "cameroon",
    "canada", "cape verde", "central african republic", "chad", "chile",
    "china", "colombia", "comoros", "congo", "costa rica", "croatia", "cuba",
    "cyprus", "czech republic", "denmark", "djibouti", "dominican republic",
    "ecuador", "egypt", "el salvador", "equatorial guinea", "eritrea",
    "estonia", "ethiopia", "fiji", "finland", "france", "gabon", "gambia",
    "georgia", "germany", "ghana", "greece", "guatemala", "guinea", "haiti",
    "honduras", "hungary", "iceland", "india", "indonesia", "iran", "iraq",
    "ireland", "israel", "italy", "jamaica", "japan", "jordan", "kazakhstan",
    "kenya", "kuwait", "kyrgyzstan", "latvia", "lebanon", "lesotho",
    "liberia", "libya", "liechtenstein", "lithuania", "luxembourg",
    "madagascar", "malawi", "malaysia", "maldives", "mali", "malta",
    "mauritania", "mauritius", "mexico", "moldova", "monaco", "mongolia",
    "montenegro", "morocco", "mozambique", "myanmar", "namibia", "nepal",
    "netherlands", "new zealand", "nicaragua", "niger", "nigeria",
    "north korea", "north macedonia", "norway", "oman", "pakistan",
    "panama", "papua new guinea", "paraguay", "peru", "philippines",
    "poland", "portugal", "qatar", "romania", "russia", "rwanda",
    "saudi arabia", "senegal", "serbia", "singapore", "slovakia", "slovenia",
    "somalia", "south africa", "south korea", "south sudan", "spain",
    "sri lanka", "sudan", "sweden", "switzerland", "syria", "taiwan",
    "tajikistan", "tanzania", "thailand", "togo", "trinidad and tobago",
    "tunisia", "turkey", "turkmenistan", "uganda", "ukraine",
    "united arab emirates", "united kingdom", "united states", "uruguay",
    "uzbekistan", "venezuela", "vietnam", "yemen", "zambia", "zimbabwe",
)

MAX_URLS = 20
MAX_SITE_PAGES = 1000  # ours, so that a typing slip cannot spend a month of credits
MAX_SITE_SECONDS = 150
MAX_EXTRACT_SECONDS = 60
MAX_PATTERNS = 20
MAX_RESEARCH_DOMAINS = 20
MAX_FILES = 5
MAX_FILE_WORDS = 80000
MAX_FILE_BYTES = 600000
FILE_EXTENSIONS = (".txt", ".md", ".json")

DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
HOST_RE = re.compile(r"(\*\.)?[\w-]+(\.[\w-]+)*")
SCHEME_RE = re.compile(r"[a-z][a-z0-9+.-]*://", re.I)
UUID_RE = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.I)


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------


def _options(body):
    if not isinstance(body, dict):
        raise ValueError("Send the options as a JSON object")
    return body


def _text(value, field, max_len=20000, required=False):
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ValueError(f"{field} must be text")
    value = value.strip()
    if required and not value:
        raise ValueError(f"{field} is required")
    if len(value) > max_len:
        raise ValueError(f"{field} is too long (at most {max_len:,} characters)")
    return value


def _bool(value, field, default=False):
    if value is None or value == "":
        return default
    if isinstance(value, str) and value.lower() in ("true", "false"):
        return value.lower() == "true"
    if not isinstance(value, bool):
        raise ValueError(f"{field} must be true or false")
    return value


def _int(value, field, default, lo, hi):
    if value is None or value == "":
        return default
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, str) and re.fullmatch(r"\s*[+-]?\d{1,9}\s*", value):
        value = int(value)
    if not isinstance(value, int) or isinstance(value, bool):
        raise ValueError(f"{field} must be a whole number")
    if not lo <= value <= hi:
        raise ValueError(f"{field} must be between {lo} and {hi}")
    return value


def _choice(value, field, allowed, default=None):
    if value is None or value == "":
        return default
    if value not in allowed:
        raise ValueError(f"{field} must be one of: {', '.join(allowed)}")
    return value


def _date(value, field):
    if value is None or value == "":
        return None
    try:
        if not DATE_RE.fullmatch(value):
            raise ValueError
        datetime.date.fromisoformat(value)
    except (TypeError, ValueError):
        raise ValueError(f"{field} must be a real date, written YYYY-MM-DD") from None
    return value


def _list(value, field, separator):
    """A list of non-empty strings, from a list or from one block of text."""
    if value is None:
        return []
    if isinstance(value, str):
        value = re.split(separator, value)
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise ValueError(f"{field} must be a list of text")
    return [item.strip() for item in value if item.strip()]


def _domains(value, field, limit, paths=True):
    """Hosts such as example.com, *.gov or, where Tavily allows it, linkedin.com/in."""
    out = []
    for typed in _list(value, field, r"[\s,]+"):
        plain = re.split(r"[?#]", SCHEME_RE.sub("", typed, count=1))[0].rstrip("/")
        host, slash, path = plain.partition("/")
        host = re.sub(r":\d+$", "", host).lower()
        if "." not in host or not HOST_RE.fullmatch(host) or re.search(r"\s", path):
            raise ValueError(f"{field}: '{typed}' is not a domain. Use a host such as example.com")
        if path and not paths:
            raise ValueError(f"{field}: use a host without a path, such as {host}")
        out.append(host + slash + path)
    out = list(dict.fromkeys(out))
    if len(out) > limit:
        raise ValueError(f"{field}: at most {limit} domains")
    return out


def _patterns(value, field):
    out = list(dict.fromkeys(_list(value, field, r"[\r\n]+")))
    for pattern in out:
        if len(pattern) > 500:
            raise ValueError(f"{field}: a pattern is too long (at most 500 characters)")
        try:
            re.compile(pattern)
        except re.error as exc:
            raise ValueError(f"{field}: '{pattern}' is not a valid pattern ({exc})") from None
    if len(out) > MAX_PATTERNS:
        raise ValueError(f"{field}: at most {MAX_PATTERNS} patterns")
    return out


def _url(value):
    """A web address; https:// is added when it is missing."""
    typed = value.strip() if isinstance(value, str) else str(value)
    url = typed if SCHEME_RE.match(typed) else "https://" + typed
    try:
        parts = urlsplit(url)
        host = parts.hostname or ""
    except ValueError:
        host = ""
    if (
        "." not in host
        or not HOST_RE.fullmatch(host)
        or parts.scheme.lower() not in ("http", "https")
        or re.search(r"\s", url)
        or ("@" in parts.netloc and url != typed)  # mailto:me@example.com
    ):
        raise ValueError(f"Not a web address: {typed[:120]}")
    if len(url) > 2000:
        raise ValueError(f"This address is too long: {typed[:120]}…")
    return url


def split_urls(text):
    """Split a pasted block of URLs.

    A comma ends a URL only where the next one starts, because URLs may
    contain commas.
    """
    urls = []
    for word in re.split(r"\s+|,(?=https?://)", text):
        urls += [word] if "/" in word else word.split(",")
    return [url.strip(",;") for url in urls if url.strip(",;")]


def _search_days(body, kwargs):
    kwargs["time_range"] = _choice(body.get("time_range"), "time_range", TIME_RANGES)
    start = kwargs["start_date"] = _date(body.get("start_date"), "start_date")
    end = kwargs["end_date"] = _date(body.get("end_date"), "end_date")
    if start and end and start > end:
        raise ValueError("start_date is after end_date")
    kwargs["max_age_hours"] = _int(body.get("max_age_hours"), "max_age_hours", None, -1, 720)
    kwargs["filter_by_published_date"] = (
        _bool(body.get("filter_by_published_date"), "filter_by_published_date") or None
    )
    # Tavily adds the dates to news by itself, so an unset option stays unset.
    kwargs["include_published_date"] = _bool(
        body.get("include_published_date"), "include_published_date", None
    )


def _search_places(body, kwargs):
    kwargs["include_domains"] = _domains(body.get("include_domains"), "include_domains", 300)
    kwargs["exclude_domains"] = _domains(body.get("exclude_domains"), "exclude_domains", 150)
    if _choice(body.get("include_domains_mode"), "include_domains_mode", DOMAIN_MODES) == "prefer":
        if not kwargs["include_domains"]:
            raise ValueError("include_domains_mode=prefer needs include_domains")
        kwargs["include_domains_mode"] = "prefer"

    country = _text(body.get("country"), "country").lower()
    if country:
        if country not in COUNTRIES:
            raise ValueError(
                f"country: '{country[:60]}' is not on Tavily's list. "
                "Use the English name, such as greece or united states"
            )
        if kwargs["topic"] not in (None, "general"):
            raise ValueError("country is only available when topic is general")
        kwargs.update(country=country, topic="general")

    kwargs["language"] = _text(body.get("language"), "language", 40)
    if _bool(body.get("filter_by_language"), "filter_by_language"):
        if not kwargs["language"]:
            raise ValueError("filter_by_language needs language")
        kwargs["filter_by_language"] = True


def validate_search_body(body):
    body = _options(body)
    # Tavily only picks what we leave out, so its choice needs these two unset.
    auto = _bool(body.get("auto_parameters"), "auto_parameters")
    depth = _choice(body.get("depth"), "depth", SEARCH_DEPTHS, None if auto else "basic")
    raw_format = _choice(body.get("raw_format"), "raw_format", CONTENT_FORMATS, "markdown")
    include_raw = _bool(body.get("include_raw"), "include_raw", True)
    kwargs = {
        "query": _text(body.get("query"), "query", 4000, required=True),
        "auto_parameters": auto or None,
        "search_depth": depth,
        "topic": _choice(body.get("topic"), "topic", TOPICS, None if auto else "general"),
        "max_results": _int(body.get("max_results"), "max_results", 10, 0, 20),
        "include_favicon": True,
        "include_usage": True,
        "exact_match": _bool(body.get("exact_match"), "exact_match") or None,
    }
    _search_days(body, kwargs)
    _search_places(body, kwargs)

    kwargs["chunks_per_source"] = _int(
        body.get("chunks_per_source"), "chunks_per_source", None, 1, 3
    )
    if kwargs["chunks_per_source"] and depth == "ultra-fast":
        raise ValueError("chunks_per_source is not available at ultra-fast depth")
    kwargs["safe_search"] = _bool(body.get("safe_search"), "safe_search") or None
    if kwargs["safe_search"] and depth in ("fast", "ultra-fast"):
        raise ValueError("safe_search is not available at fast or ultra-fast depth")

    descriptions = _bool(body.get("include_image_descriptions"), "include_image_descriptions")
    if descriptions or _bool(body.get("include_images"), "include_images"):
        kwargs["include_images"] = True
        kwargs["include_image_descriptions"] = descriptions or None

    kwargs = {k: v for k, v in kwargs.items() if v not in (None, "", [])}
    kwargs["include_raw_content"] = include_raw and (raw_format == "markdown" or raw_format)
    # Headless guarantee: never request an LLM-generated answer.
    kwargs["include_answer"] = False
    return kwargs


def validate_extract_body(body, max_timeout=MAX_EXTRACT_SECONDS):
    body = _options(body)
    urls = body.get("urls")
    if isinstance(urls, str):
        urls = split_urls(urls)
    if urls is not None and not isinstance(urls, list):
        raise ValueError("urls must be a list of web addresses")
    urls = list(dict.fromkeys(_url(url) for url in urls or []))
    if not 1 <= len(urls) <= MAX_URLS:
        raise ValueError(f"Give 1 to {MAX_URLS} URLs (there are {len(urls)})")
    kwargs = {
        "urls": urls,
        "extract_depth": _choice(
            body.get("extract_depth"), "extract_depth", EXTRACT_DEPTHS, "basic"
        ),
        "format": _choice(body.get("format"), "format", CONTENT_FORMATS, "markdown"),
        "include_favicon": True,
        "include_usage": True,
        "include_images": _bool(body.get("include_images"), "include_images") or None,
        "query": _text(body.get("query"), "query", 4000) or None,
        "chunks_per_source": _int(body.get("chunks_per_source"), "chunks_per_source", None, 1, 5),
        "timeout": _int(body.get("timeout"), "timeout", None, 1, max_timeout),
    }
    if kwargs["chunks_per_source"] and not kwargs["query"]:
        raise ValueError("chunks_per_source needs query")
    return {k: v for k, v in kwargs.items() if v is not None}


def _site(body, max_timeout):
    """The options that crawl and map share."""
    kwargs = {
        "url": _url(_text(body.get("url"), "url", required=True)),
        "max_depth": _int(body.get("max_depth"), "max_depth", 1, 1, 5),
        "max_breadth": _int(body.get("max_breadth"), "max_breadth", 20, 1, 500),
        "limit": _int(body.get("limit"), "limit", 50, 1, MAX_SITE_PAGES),
        "allow_external": _bool(body.get("allow_external"), "allow_external", True),
        "timeout": _int(body.get("timeout"), "timeout", max_timeout, 10, max_timeout),
        "include_usage": True,
    }
    instructions = _text(body.get("instructions"), "instructions", 4000)
    if instructions:
        kwargs["instructions"] = instructions
    for field in ("select_paths", "exclude_paths", "select_domains", "exclude_domains"):
        patterns = _patterns(body.get(field), field)
        if patterns:
            kwargs[field] = patterns
    return kwargs


def validate_crawl_body(body, max_timeout=MAX_SITE_SECONDS):
    body = _options(body)
    kwargs = _site(body, max_timeout)
    kwargs["extract_depth"] = _choice(
        body.get("extract_depth"), "extract_depth", EXTRACT_DEPTHS, "basic"
    )
    kwargs["format"] = _choice(body.get("format"), "format", CONTENT_FORMATS, "markdown")
    kwargs["include_favicon"] = True
    if _bool(body.get("include_images"), "include_images"):
        kwargs["include_images"] = True
    chunks = _int(body.get("chunks_per_source"), "chunks_per_source", None, 1, 5)
    if chunks:
        if "instructions" not in kwargs:
            raise ValueError("chunks_per_source needs instructions")
        kwargs["chunks_per_source"] = chunks
    return kwargs


def validate_map_body(body, max_timeout=MAX_SITE_SECONDS):
    return _site(_options(body), max_timeout)


def _files(files):
    """Returns (what Tavily gets, what we show about it)."""
    if not files:
        return [], []
    if not isinstance(files, list) or len(files) > MAX_FILES:
        raise ValueError(f"Attach at most {MAX_FILES} files")
    payload, meta = [], []
    for file in files:
        name = file.get("name") if isinstance(file, dict) else None
        data = file.get("data") if isinstance(file, dict) else None
        if not isinstance(name, str) or not name.lower().endswith(FILE_EXTENSIONS):
            raise ValueError("Files must be .txt, .md or .json")
        try:
            raw = base64.b64decode(data, validate=True)
        except (TypeError, binascii.Error):
            raise ValueError(f"{name}: the content must be base64") from None
        if not raw:
            raise ValueError(f"{name} is empty")
        payload.append({"name": name, "data": data, "type": "base64"})
        words = len(raw.decode("utf-8", errors="replace").split())
        meta.append({"name": name, "words": words, "bytes": len(raw)})
    if sum(m["bytes"] for m in meta) > MAX_FILE_BYTES:
        raise ValueError(f"The files are larger than {MAX_FILE_BYTES // 1000} KB together")
    if sum(m["words"] for m in meta) > MAX_FILE_WORDS:
        raise ValueError(f"The files hold more than {MAX_FILE_WORDS:,} words together")
    return payload, meta


def _output_schema(schema):
    if not schema:
        return None
    if not isinstance(schema, dict):
        raise ValueError("output_schema must be a JSON object")
    properties = schema.get("properties")
    if not isinstance(properties, dict) or not properties:
        raise ValueError("output_schema needs a non-empty 'properties' object")
    for name, spec in properties.items():
        field = f"output_schema.properties.{name}"
        if not isinstance(spec, dict) or spec.get("type") not in SCHEMA_TYPES:
            raise ValueError(f"{field}: type must be one of: {', '.join(SCHEMA_TYPES)}")
        if not isinstance(spec.get("description"), str) or not spec["description"].strip():
            raise ValueError(f"{field} needs a description")
    out = {"properties": properties}
    required = schema.get("required")
    if required:
        if not isinstance(required, list) or any(name not in properties for name in required):
            raise ValueError("output_schema.required must list names from 'properties'")
        out["required"] = required
    return out


def validate_research_body(body):
    """Returns (query, params, files for Tavily, what we show about the files)."""
    body = _options(body)
    query = _text(body.get("query"), "query", required=True)
    params = {
        "model": _choice(body.get("model"), "model", RESEARCH_MODELS, "auto"),
        "output_length": _choice(
            body.get("output_length"), "output_length", OUTPUT_LENGTHS, "standard"
        ),
        "citation_format": _choice(
            body.get("citation_format"), "citation_format", CITATION_FORMATS, "numbered"
        ),
        "output_schema": _output_schema(body.get("output_schema")),
    }
    for field in ("include_domains", "exclude_domains"):
        params[field] = _domains(body.get(field), field, MAX_RESEARCH_DOMAINS, paths=False)
    payload, meta = _files(body.get("files"))
    return query, params, payload, meta


# ---------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------


class MissingKey(RuntimeError):
    pass


class Refused(RuntimeError):
    """A request that our own server turns down."""

    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code = status, code


class TavilyError(RuntimeError):
    """An error answer from the Tavily API."""

    CODES = {
        400: "bad_request", 401: "bad_key", 403: "forbidden", 404: "not_found",
        422: "bad_request", 429: "rate_limited", 432: "plan_limit", 433: "plan_limit",
        434: "unavailable",
    }

    def __init__(self, status, detail="", retry_after=None):
        self.status, self.detail, self.retry_after = status, detail, retry_after
        self.code = self.CODES.get(status, "tavily_down" if status >= 500 else "tavily_error")
        super().__init__(self._message())

    def _message(self):
        status, detail = self.status, self.detail.strip()
        if status in (400, 422):
            return f"Tavily rejected the request: {detail or 'it gave no reason'}"
        if status == 401:
            return "Tavily did not accept the API key. Check the value of TAVILY_API_KEY"
        if status == 429:
            wait = f"Try again in {self.retry_after} seconds" if self.retry_after else "Wait a little and try again"
            return f"Too many requests in a short time. {wait}"
        if status in (432, 433):
            return f"{detail or 'Your Tavily plan has no credits left for this.'} You can change the limits at app.tavily.com"
        if status >= 500:
            extra = "" if detail in ("", "Internal Server Error") else f": {detail}"
            return f"Tavily had a problem on its side ({status}){extra}. Try again in a moment"
        return detail or f"Tavily answered with status {status}"


class ResearchFailed(RuntimeError):
    """The report was not finished. `partial` holds what had been written, if anything."""

    def __init__(self, message, request_id=None, partial=None, code="research_failed"):
        super().__init__(message)
        self.request_id, self.partial, self.code = request_id, partial, code


class ResearchDetached(TimeoutError):
    """We stopped waiting while Tavily was still working. The report can be fetched later."""

    def __init__(self, request_id, partial=None):
        super().__init__(
            "Tavily is still working on this report. "
            f"Fetch it later with: python cli.py report {request_id}"
        )
        self.request_id, self.partial = request_id, partial


def describe_error(exc):
    """Any error as {status, code, error}: an HTTP status, a word for the page, a plain message."""
    if isinstance(exc, TavilyError):
        out = {"status": exc.status, "code": exc.code, "error": str(exc)}
        if exc.retry_after:
            out["retry_after"] = exc.retry_after
        return out
    if isinstance(exc, Refused):
        return {"status": exc.status, "code": exc.code, "error": str(exc)}
    if isinstance(exc, MissingKey):
        return {"status": 400, "code": "no_key", "error": str(exc)}
    if isinstance(exc, ResearchFailed):
        return {"status": 502, "code": exc.code, "error": str(exc)}
    if isinstance(exc, ResearchDetached):
        return {"status": 504, "code": "detached", "error": str(exc)}
    if isinstance(exc, (requests.Timeout, SdkTimeout)):
        message = "Tavily did not answer in time. Try again, or ask for less at once"
        return {"status": 504, "code": "timeout", "error": message}
    if isinstance(exc, requests.RequestException):
        message = "Could not reach Tavily. Check the internet connection and try again"
        return {"status": 502, "code": "offline", "error": message}
    if isinstance(exc, ValueError):
        return {"status": 400, "code": "invalid", "error": str(exc)}
    return {"status": 500, "code": "internal", "error": f"Something went wrong here: {exc}"}


# ---------------------------------------------------------------------------
# The Tavily client
# ---------------------------------------------------------------------------

CONNECT_SECONDS = 10
READ_SECONDS = 60
READ_SLACK = 10


class _Adapter(HTTPAdapter):
    """Sensible waiting times.

    The SDK uses one number as the limit that it sends to Tavily, the time to
    connect and the time to wait for an answer. Connecting gets its own short
    limit, and the answer a few more seconds, so that Tavily can still report
    its own timeout.
    """

    def send(self, request, timeout=None, **kwargs):
        if not isinstance(timeout, tuple):
            timeout = (CONNECT_SECONDS, (timeout or READ_SECONDS) + READ_SLACK)
        return super().send(request, timeout=timeout, **kwargs)


def _error_detail(response):
    try:
        body = response.json()
    except ValueError:
        return ""
    detail = body.get("detail") or body.get("error") if isinstance(body, dict) else ""
    if isinstance(detail, dict):
        detail = detail.get("error")
    if isinstance(detail, list):  # 422: one entry for each wrong field
        detail = "; ".join(
            f"{'.'.join(str(p) for p in item.get('loc', []) if p != 'body')}: {item.get('msg')}"
            for item in detail
            if isinstance(item, dict)
        )
    return detail if isinstance(detail, str) else ""


def _raise_for_error(response, *args, **kwargs):
    """Runs on every answer, because the SDK drops the reason of several errors."""
    if response.status_code >= 400:
        retry_after = response.headers.get("Retry-After", "")
        raise TavilyError(
            response.status_code,
            _error_detail(response),
            int(retry_after) if retry_after.isdigit() else None,
        )


def make_client(api_key):
    api_key = (api_key or "").strip()
    if not api_key or api_key == "tvly-YOUR_API_KEY":
        raise MissingKey(
            "There is no Tavily API key yet. Put TAVILY_API_KEY=tvly-... in the .env file "
            "of this project. Keys are at app.tavily.com"
        )
    client = TavilyClient(api_key=api_key)
    client.session.hooks["response"].append(_raise_for_error)
    client.session.mount("https://", _Adapter())
    client.session.mount("http://", _Adapter())
    return client


def fetch_usage(client):
    """Credits used and left, for the key and the plan."""
    return client.session.get(client.base_url + "/usage", timeout=20).json()


def fetch_research(client, request_id):
    """Tavily's record of a research task, whatever its status."""
    if not UUID_RE.fullmatch(request_id or ""):
        raise ValueError(f"Not a research id: {request_id}")
    return client.session.get(
        f"{client.base_url}/research/{request_id}",
        # Not in every SDK version, so this call does not go through the SDK.
        params={"include_usage": "true"},
        timeout=20,
    ).json()


# ---------------------------------------------------------------------------
# Who may use our endpoints
# ---------------------------------------------------------------------------


def check_request(headers, host, has_body):
    """Refuse what other websites send through a visitor's browser, and a missing access code.

    `host` is the name that the page itself is served under.
    """
    site = headers.get("Sec-Fetch-Site")  # every current browser says where a request is from
    origin = headers.get("Origin")
    if site not in (None, "same-origin", "none") or (
        site is None and origin and urlsplit(origin).netloc != host
    ):
        raise Refused(403, "cross_site", "Other websites cannot use this server")
    if has_body and "application/json" not in (headers.get("Content-Type") or ""):
        raise Refused(415, "not_json", "Send JSON, with Content-Type: application/json")
    code = os.getenv("ACCESS_CODE", "")
    # The page sends the code percent-encoded, because headers are ASCII.
    given = unquote(headers.get("X-Access-Code") or "")
    if code and not hmac.compare_digest(given.encode(), code.encode()):
        raise Refused(401, "access_code", "This page needs an access code")


def read_json(raw):
    try:
        return json.loads(raw)
    except ValueError:
        raise ValueError("The request body is not valid JSON") from None


# ---------------------------------------------------------------------------
# Research
# ---------------------------------------------------------------------------

PROGRESS_SECONDS = 2  # between two progress reports
STALL_SECONDS = 90  # of silence, after which the stream counts as broken
FIRST_LOOKS = 5  # looks for the finished record in quick succession...
FIRST_LOOKS_SECONDS = 2
POLL_SECONDS = 5  # ...and then at this pace
MAX_ERRORS = 24  # failed looks in a row (two minutes) before we stop waiting
LOST_SECONDS = 150  # without a sign of life, after which a task's runner counts as gone
MAX_TASK_SECONDS = 3600

MAX_DRAFT = 200000
MAX_EVENTS = 40
MAX_SOURCES = 60


def sse_events(chunks):
    """Yields (event name, data as JSON or None) from the raw bytes of a server-sent event stream."""
    rest = b""
    name, data = "message", []
    for chunk in itertools.chain(chunks, [b"\n\n"]):
        *lines, rest = (rest + chunk).split(b"\n")
        for line in lines:
            line = line.rstrip(b"\r").decode("utf-8", errors="replace")
            field, _, value = line.partition(":")
            if field == "event":
                name = value.strip()
            elif field == "data":
                data.append(value.strip())
            elif not line:  # a blank line ends an event
                text = "\n".join(data)
                if text == "[DONE]":
                    name = "done"
                if data or name == "done":
                    try:
                        yield name, json.loads(text)
                    except ValueError:
                        yield name, None
                name, data = "message", []


class _Run:
    """One research task, as its event stream tells it."""

    def __init__(self, on_progress):
        self.on_progress = on_progress
        self.started = time.time()
        self.reported = 0.0
        self.request_id = None
        self.live = True  # there is a stream to follow
        self.finished = False  # the whole report has arrived
        self.phase = "planning"
        self.searches = 0
        self.queries, self.subtopics, self.events = [], [], []
        self.sources, self.seen = [], set()
        self.parts, self.structured = [], None
        self.final_sources = None

    def content(self):
        return self.structured if self.structured is not None else "".join(self.parts)

    def partial(self):
        """What there is of the report so far."""
        if not self.content():
            return None
        return {"content": self.content(), "sources": self.final_sources or self.sources}

    def event(self, name, text):
        if text:
            at = round(time.time() - self.started, 1)
            self.events = [*self.events, {"t": at, "name": name, "text": text}][-MAX_EVENTS:]

    def _source(self, source):
        url = source.get("url") if isinstance(source, dict) else None
        if isinstance(url, str) and url and url not in self.seen:
            self.seen.add(url)
            if len(self.sources) < MAX_SOURCES:
                self.sources.append(
                    {"url": url, "title": source.get("title") or url, "favicon": source.get("favicon")}
                )

    def _tool_call(self, call):
        name, text = call.get("name") or "", call.get("arguments") or ""
        if name == "WebSearch":
            self.phase = "searching"
            self.searches += 1
            for query in call.get("queries") or []:
                if isinstance(query, str) and query not in self.queries and len(self.queries) < 40:
                    self.queries.append(query)
        elif name == "ResearchSubtopic":
            self.phase = "deep_dive"
            if text and text not in self.subtopics and len(self.subtopics) < 20:
                self.subtopics.append(text)
        elif name == "Generating":
            self.phase = "writing"
        self.event(name, text)

    def read(self, delta):
        """Take in one step of the stream."""
        tools = delta.get("tool_calls")
        if isinstance(tools, dict):
            for call in tools.get("tool_call") or []:
                if isinstance(call, dict):
                    self._tool_call(call)
            for answer in tools.get("tool_response") or []:
                if isinstance(answer, dict):
                    for source in answer.get("sources") or []:
                        self._source(source)
                    self.event(answer.get("name") or "", answer.get("arguments") or "")
        content = delta.get("content")
        if content:
            self.phase = "writing"
            if isinstance(content, str):
                self.parts.append(content)
            else:
                self.structured = content
        if isinstance(delta.get("sources"), list):  # sent once, after the last word
            self.final_sources = delta["sources"]
            self.finished = bool(self.content())
            for source in self.final_sources:
                self._source(source)

    def snapshot(self):
        out = {
            "request_id": self.request_id,
            "phase": self.phase,
            "live": self.live,
            "searches": self.searches,
            "queries": list(self.queries),
            "subtopics": list(self.subtopics),
            "sources_count": len(self.seen),
            "sources": list(self.sources),
            "events": list(self.events),
        }
        draft = self.content()
        if draft:
            if not isinstance(draft, str):
                draft = json.dumps(draft, indent=2, ensure_ascii=False)
            out["draft"] = draft[:MAX_DRAFT]
        return out

    def report(self, force=False):
        now = time.time()
        if self.on_progress and (force or now - self.reported >= PROGRESS_SECONDS):
            self.reported = now
            self.on_progress(self.snapshot())


def _open_stream(client, query, model, options):
    """Start a task. Returns (its id, the streaming response).

    The id is in the x-request-id header: the ids inside the events do not work
    with GET /research/{id}. The SDK hides that header, so this call does not go
    through its research().
    """
    data = {"input": query, "model": model, "stream": True, "citation_format": "numbered", **options}
    response = client.session.post(
        client.base_url + "/research",
        data=json.dumps({k: v for k, v in data.items() if v not in (None, [], {})}),
        stream=True,
        timeout=(CONNECT_SECONDS, STALL_SECONDS),
    )
    request_id = response.headers.get("x-request-id", "")
    return (request_id if UUID_RE.fullmatch(request_id) else None), response


def _follow(run, response, give_up_at):
    """Read the stream to its end. Returns the error that Tavily reported in it, if any."""
    for name, payload in sse_events(response.iter_content(chunk_size=None)):
        if name == "done":
            run.finished = bool(run.content())
            return None
        if isinstance(payload, dict):
            if payload.get("object") == "error" or name == "error":
                return str(payload.get("error") or "")
            choices = payload.get("choices") or [{}]
            run.read(choices[0].get("delta") or {})
            run.report()
        if time.time() > give_up_at:
            return None
    return None


def _settle(client, run, give_up_at, problem):
    """Tavily's own record of the finished task, which also has the credits used.

    The record can lag a few seconds behind the stream. If it never shows up but
    the stream was complete, the streamed report counts.
    """
    looks = missing = errors = 0
    while True:
        if run.finished and (looks == FIRST_LOOKS or not run.request_id):
            return {
                "request_id": run.request_id, "status": "completed",
                "content": run.content(), "sources": run.final_sources or run.sources, "usage": None,
            }
        if not run.request_id or missing == FIRST_LOOKS:
            raise ResearchFailed(
                problem or "The report stopped before it was finished", run.request_id, run.partial()
            )
        if looks and (time.time() > give_up_at or errors == MAX_ERRORS):
            raise ResearchDetached(run.request_id, run.partial())
        if looks:
            run.report()
            time.sleep(FIRST_LOOKS_SECONDS if looks < FIRST_LOOKS else POLL_SECONDS)
        looks += 1
        try:
            record = fetch_research(client, run.request_id)
        except TavilyError as exc:
            if exc.status == 404:
                missing += 1
            elif exc.status == 429 or exc.status >= 500:
                errors += 1
            elif not run.finished:
                raise ResearchFailed(str(exc), run.request_id, run.partial(), exc.code) from exc
        except requests.RequestException:
            errors += 1
        else:
            errors = 0
            if record.get("status") == "completed":
                return record
            if record.get("status") == "failed" and not run.finished:
                raise ResearchFailed(
                    problem or record.get("error") or "Tavily could not finish this research",
                    run.request_id, run.partial(),
                )


def run_research(client, query, model="auto", options=None, on_progress=None, time_limit=900):
    """Run one research task and return Tavily's record of it, untouched.

    on_progress(snapshot) hears about the phase, searches, sources and the draft
    at most every PROGRESS_SECONDS. Raises ResearchFailed or ResearchDetached.
    """
    run = _Run(on_progress)
    give_up_at = run.started + time_limit
    run.report(force=True)
    run.request_id, response = _open_stream(client, query, model, options or {})
    run.report(force=True)
    problem = None
    try:
        with response:
            problem = _follow(run, response, give_up_at)
    except requests.RequestException:
        run.event("Connection", "The connection broke, waiting for the finished report")
    if not run.finished:
        run.live = False
        run.report(force=True)
    record = _settle(client, run, give_up_at, problem)
    run.phase = "done"
    run.report(force=True)
    return record


# -- stored tasks: a dict in the local server, a Firestore document when hosted


def new_task(query, params, files_meta):
    now = time.time()
    return {
        "status": "pending", "query": query, "params": params, "files_meta": files_meta,
        "tavily_id": None, "created_at": now, "updated_at": now,
    }


def _completed(record, **fields):
    now = time.time()
    return {**fields, "status": "completed", "result": record, "updated_at": now, "finished_at": now}


def _failed(message, code="research_failed", partial=None, **fields):
    now = time.time()
    return {
        **fields, "status": "failed", "error": message, "error_code": code, "partial": partial,
        "updated_at": now, "finished_at": now,
    }


def run_task(save, get_client, query, params, files, time_limit):
    """Run a stored research task. save(fields) is called with whatever changes."""
    last = {}

    def on_progress(snapshot):
        last.update(snapshot)
        tavily_id = snapshot.pop("request_id")
        save({"status": "running", "tavily_id": tavily_id, "progress": snapshot, "updated_at": time.time()})

    options = {k: v for k, v in params.items() if k != "model"}
    if files:
        options["files"] = files
    try:
        record = run_research(
            get_client(), query, params["model"], options, on_progress, time_limit
        )
        progress = {k: v for k, v in last.items() if k not in ("request_id", "draft", "live")}
        save(_completed(record, progress=progress))
    except ResearchDetached:
        save({"detached": True, "updated_at": time.time()})
    except ResearchFailed as exc:
        save(_failed(str(exc), exc.code, exc.partial))
    except Exception as exc:
        error = describe_error(exc)
        save(_failed(error["error"], error["code"]))


def recovered_task(tavily_id):
    """A stand-in for a task that this server no longer knows but Tavily does."""
    return {
        "status": "running", "tavily_id": tavily_id, "progress": {"live": False},
        "detached": True, "updated_at": 0,
    }


def refresh_task(task, get_client):
    """Ask Tavily about a task that nobody here is running any more.

    That is one that outlived our time limit, or whose process was stopped.
    Returns the fields that changed.
    """
    if task["status"] not in ("pending", "running"):
        return {}
    now = time.time()
    if now - task["updated_at"] < (POLL_SECONDS if task.get("detached") else LOST_SECONDS):
        return {}
    if not task.get("tavily_id"):
        if task["status"] == "pending":
            return _failed(
                "The background worker did not start. Check that the research_worker function is deployed"
            )
        return _failed("The server stopped before Tavily took this task. Run it again")
    if now - task.get("created_at", now) > MAX_TASK_SECONDS:
        return _failed("Tavily did not finish this report within an hour")
    waiting = {"detached": True, "updated_at": now, "misses": 0}
    try:
        record = fetch_research(get_client(), task["tavily_id"])
    except TavilyError as exc:
        misses = task.get("misses", 0) + 1
        if exc.status == 404 and misses == 3:
            return _failed("Tavily has no report with this id")
        return {**waiting, "misses": misses if exc.status == 404 else 0}
    except requests.RequestException:
        return waiting
    if record.get("status") == "completed":
        return _completed(record)
    if record.get("status") == "failed":
        return _failed(record.get("error") or "Tavily could not finish this research")
    return waiting


def task_view(task):
    """What the page sees of a stored task."""
    view = {
        k: v for k, v in task.items() if v is not None and k not in ("detached", "misses", "updated_at")
    }
    if task.get("created_at"):
        view["elapsed"] = round((task.get("finished_at") or time.time()) - task["created_at"], 1)
    return view
