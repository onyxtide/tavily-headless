"""tavily-headless as a library: Tavily's answers, passed through untouched."""
import os

from functions.tavily_core import (  # noqa: F401 (some are only passed on)
    MissingKey,
    ResearchDetached,
    ResearchFailed,
    TavilyError,
    describe_error,
    fetch_research,
    fetch_usage,
    make_client,
    run_research,
    validate_crawl_body,
    validate_extract_body,
    validate_map_body,
    validate_research_body,
    validate_search_body,
)

PROJECT_DIR = os.path.dirname(os.path.abspath(__file__))


def _load_env():
    """Read .env from the current folder and from this one. Real environment variables win."""
    for folder in (os.getcwd(), PROJECT_DIR):
        try:
            with open(os.path.join(folder, ".env"), "rb") as fh:
                raw = fh.read()
        except OSError:
            continue
        # Notepad adds a byte order mark, and > in PowerShell writes UTF-16.
        utf16 = raw[:2] in (b"\xff\xfe", b"\xfe\xff")
        for line in raw.decode("utf-16" if utf16 else "utf-8-sig", errors="replace").splitlines():
            name, equals, value = line.strip().removeprefix("export ").partition("=")
            name = name.strip()
            if equals and name and not name.startswith("#") and not os.environ.get(name):
                os.environ[name] = value.strip().strip("\"'")


_load_env()


def _get_client():
    return make_client(os.getenv("TAVILY_API_KEY"))


def search_headless(query, search_depth=None, max_results=10, include_raw_content=True, **extra):
    """Search. The depth is basic, unless auto_parameters=True leaves it to Tavily."""
    # Headless guarantee: an LLM answer is never requested, even if a caller asks for one.
    extra["include_answer"] = False
    if search_depth is None and not extra.get("auto_parameters"):
        search_depth = "basic"
    return _get_client().search(
        query=query,
        search_depth=search_depth,
        max_results=max_results,
        include_raw_content=include_raw_content,
        **extra,
    )


def extract_headless(urls, format="markdown", **extra):
    return _get_client().extract(urls=urls, format=format, **extra)


def crawl_headless(url, **extra):
    return _get_client().crawl(url, **extra)


def map_headless(url, **extra):
    return _get_client().map(url, **extra)


def research_headless(query, model="auto", timeout=900, on_progress=None, **extra):
    """Run a research task and return Tavily's record of it: content, sources, usage.

    on_progress(snapshot) is called every 2 seconds or so with the phase, the
    searches, the sources and the draft. Raises ResearchFailed (with .partial)
    if the report was not finished, and ResearchDetached (with .request_id) if
    it was still being written after `timeout` seconds; get_report() fetches it
    later.
    """
    return run_research(_get_client(), query, model, extra, on_progress, timeout)


def get_report(request_id):
    """Tavily's record of a research task, finished or not (see its status)."""
    return fetch_research(_get_client(), request_id)


def get_usage():
    """Credits used and left, for the key and for the plan."""
    return fetch_usage(_get_client())
