"""The command line. `python cli.py --help` lists the commands."""
import argparse
import base64
import json
import os
import sys

from app import run as run_web
from client import (
    crawl_headless,
    describe_error,
    extract_headless,
    get_report,
    get_usage,
    map_headless,
    research_headless,
    search_headless,
    validate_crawl_body,
    validate_extract_body,
    validate_map_body,
    validate_research_body,
    validate_search_body,
)
from functions.tavily_core import split_urls


def _parser():
    parser = argparse.ArgumentParser(
        prog="cli.py", description="Tavily's answers as they are, with no local AI in between."
    )
    commands = parser.add_subparsers(dest="command", required=True, metavar="command")

    def command(name, help, output=True):
        sub = commands.add_parser(name, help=help, description=help)
        if output:
            sub.add_argument(
                "-o", "--output", metavar="FILE",
                help="write to a file instead of the screen: .json for the full answer, .md for reading",
            )
        return sub

    p = command("search", "Search the web")
    p.add_argument("query")
    p.add_argument("--depth", choices=["basic", "advanced", "fast", "ultra-fast"], help="default: basic")
    p.add_argument("--topic", choices=["general", "news", "finance"], help="default: general")
    p.add_argument("--max-results", type=int, default=10, help="0 to 20 (default: 10)")
    p.add_argument("--auto-parameters", action="store_true", help="let Tavily choose depth and topic (up to 2 credits)")
    p.add_argument("--time-range", choices=["day", "week", "month", "year"])
    p.add_argument("--start-date", metavar="YYYY-MM-DD")
    p.add_argument("--end-date", metavar="YYYY-MM-DD")
    p.add_argument("--published-date", action="store_true", help="include publishing dates (news always has them)")
    p.add_argument("--filter-published-date", action="store_true", help="drop results without a date in the range")
    p.add_argument("--max-age-hours", type=int, help="how old a cached page may be: -1 to 720, 0 for live pages")
    p.add_argument("--include-domains", metavar="HOSTS", help="comma-separated, such as example.com,*.gov")
    p.add_argument("--exclude-domains", metavar="HOSTS", help="comma-separated")
    p.add_argument("--domain-mode", choices=["restrict", "prefer"], default="restrict", help="for --include-domains")
    p.add_argument("--country", help="favour results from a country (general topic only)")
    p.add_argument("--language", help="language name or code to favour")
    p.add_argument("--filter-language", action="store_true", help="only results in --language")
    p.add_argument("--exact-match", action="store_true", help='only pages with the "quoted phrases"')
    p.add_argument("--safe-search", action="store_true")
    p.add_argument("--chunks", type=int, help="snippets per source, 1 to 3")
    p.add_argument("--no-raw", action="store_true", help="snippets only, without the full page text")
    p.add_argument("--raw-format", choices=["markdown", "text"], default="markdown", help="default: markdown")
    p.add_argument("--images", action="store_true")
    p.add_argument("--image-descriptions", action="store_true")

    p = command("extract", "Read the text of up to 20 pages")
    p.add_argument("urls", nargs="+", metavar="url")
    p.add_argument("--format", choices=["markdown", "text"], default="markdown", help="default: markdown")
    p.add_argument("--depth", choices=["basic", "advanced"], default="basic", help="default: basic")
    p.add_argument("--query", help="return only the parts about this")
    p.add_argument("--chunks", type=int, help="parts per page, 1 to 5 (with --query)")
    p.add_argument("--images", action="store_true")
    p.add_argument("--timeout", type=int, help="seconds to wait for a page, 1 to 60 (default: 30)")

    p = command("research", "Have Tavily research a question and write a report")
    p.add_argument("query")
    p.add_argument("--model", choices=["mini", "pro", "auto"], default="mini", help="default: mini")
    p.add_argument("--length", choices=["short", "standard", "long"], default="standard", help="default: standard")
    p.add_argument(
        "--citations", choices=["numbered", "mla", "apa", "chicago"], default="numbered", help="default: numbered"
    )
    p.add_argument("--prefer-domains", metavar="HOSTS", help="comma-separated, a soft preference")
    p.add_argument("--block-domains", metavar="HOSTS", help="comma-separated, never used")
    p.add_argument("--schema", metavar="FILE", help="JSON Schema for a structured report")
    p.add_argument("--file", action="append", default=[], help="attach a .txt, .md or .json file (up to 5)")
    p.add_argument("--timeout", type=float, default=900, help="seconds to wait (default: 900)")
    p.add_argument("--quiet", action="store_true", help="no progress lines")

    p = command("report", "Fetch a research report by its id, for example after a timeout")
    p.add_argument("request_id")

    for name, help in (("crawl", "Read a whole site, following its links"), ("map", "List the pages of a site")):
        p = command(name, help)
        p.add_argument("url")
        p.add_argument("--instructions", help="what to look for, in plain words (costs more)")
        p.add_argument("--max-depth", type=int, default=1, help="links away from the start, 1 to 5 (default: 1)")
        p.add_argument("--max-breadth", type=int, default=20, help="links per page, 1 to 500 (default: 20)")
        p.add_argument("--limit", type=int, default=50, help="pages in total, 1 to 1000 (default: 50)")
        p.add_argument("--no-external", action="store_true", help="skip links to other sites")
        p.add_argument("--timeout", type=int, help="seconds, 10 to 150 (default: 150)")
        for option in ("--select-paths", "--exclude-paths", "--select-domains", "--exclude-domains"):
            p.add_argument(option, action="append", metavar="REGEX", help="repeatable")
        if name == "crawl":
            p.add_argument("--depth", choices=["basic", "advanced"], default="basic", help="default: basic")
            p.add_argument("--format", choices=["markdown", "text"], default="markdown", help="default: markdown")
            p.add_argument("--chunks", type=int, help="parts per page, 1 to 5 (with --instructions)")
            p.add_argument("--images", action="store_true")

    command("usage", "Show the credits used and left")

    p = command("web", "Open the page on this computer", output=False)
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--host", default="127.0.0.1", help="0.0.0.0 opens it to your network")
    p.add_argument("--open", action="store_true", help="also open it in the browser")
    return parser


def _site_body(args):
    fields = (
        "url", "instructions", "max_depth", "max_breadth", "limit", "timeout",
        "select_paths", "exclude_paths", "select_domains", "exclude_domains",
    )
    return {**{f: getattr(args, f) for f in fields}, "allow_external": not args.no_external}


def _read_files(paths):
    files = []
    for path in paths:
        with open(path, "rb") as fh:
            data = base64.b64encode(fh.read()).decode()
        files.append({"name": os.path.basename(path), "data": data})
    return files


def _follower(args):
    """Keeps the id of a running research task in args and prints how it goes."""
    said = None

    def on_progress(progress):
        nonlocal said
        args.task_id = progress["request_id"]
        line = f"[research] {progress['phase']}"
        if progress["phase"] in ("searching", "deep_dive", "writing"):
            line += f" ({progress['searches']} searches, {progress['sources_count']} sources)"
        if not progress["live"]:
            line += ", waiting for the finished report"
        if line != said and not args.quiet:
            print(line, file=sys.stderr)
        said = line

    return on_progress


def _prepare(args):
    """Check the options. Returns a function that makes the request."""
    if args.command == "search":
        kwargs = validate_search_body(
            {
                "query": args.query,
                "depth": args.depth,
                "topic": args.topic,
                "max_results": args.max_results,
                "auto_parameters": args.auto_parameters,
                "time_range": args.time_range,
                "start_date": args.start_date,
                "end_date": args.end_date,
                "include_published_date": args.published_date or None,
                "filter_by_published_date": args.filter_published_date,
                "max_age_hours": args.max_age_hours,
                "include_domains": args.include_domains,
                "exclude_domains": args.exclude_domains,
                "include_domains_mode": args.domain_mode,
                "country": args.country,
                "language": args.language,
                "filter_by_language": args.filter_language,
                "exact_match": args.exact_match,
                "safe_search": args.safe_search,
                "chunks_per_source": args.chunks,
                "include_raw": not args.no_raw,
                "raw_format": args.raw_format,
                "include_images": args.images,
                "include_image_descriptions": args.image_descriptions,
            }
        )
        return lambda: search_headless(**kwargs)

    if args.command == "extract":
        kwargs = validate_extract_body(
            {
                "urls": [url for given in args.urls for url in split_urls(given)],
                "format": args.format,
                "extract_depth": args.depth,
                "query": args.query,
                "chunks_per_source": args.chunks,
                "include_images": args.images,
                "timeout": args.timeout,
            }
        )
        return lambda: extract_headless(**kwargs)

    if args.command == "crawl":
        kwargs = validate_crawl_body(
            {
                **_site_body(args),
                "extract_depth": args.depth,
                "format": args.format,
                "chunks_per_source": args.chunks,
                "include_images": args.images,
            }
        )
        return lambda: crawl_headless(**kwargs)

    if args.command == "map":
        kwargs = validate_map_body(_site_body(args))
        return lambda: map_headless(**kwargs)

    if args.command == "research":
        schema = None
        if args.schema:
            with open(args.schema, encoding="utf-8-sig") as fh:
                schema = json.load(fh)
        query, params, files, _ = validate_research_body(
            {
                "query": args.query,
                "model": args.model,
                "output_length": args.length,
                "citation_format": args.citations,
                "include_domains": args.prefer_domains,
                "exclude_domains": args.block_domains,
                "output_schema": schema,
                "files": _read_files(args.file),
            }
        )
        return lambda: research_headless(
            query, timeout=args.timeout, on_progress=_follower(args), files=files, **params
        )

    if args.command == "report":
        return lambda: get_report(args.request_id)
    return get_usage


def _readable(command, response):
    """The answer as Markdown, for a file that a person will read."""
    if command in ("research", "report"):
        content = response.get("content")
        if not isinstance(content, str):
            return None
        sources = "\n".join(
            f"{i}. [{s.get('title') or s.get('url')}]({s.get('url')})"
            for i, s in enumerate(response.get("sources") or [], 1)
        )
        return f"{content.strip()}\n\n## Sources\n\n{sources}\n" if sources else content
    results = response.get("results")
    if results is None:
        return None
    if command == "map":
        return "\n".join(results) + "\n"
    parts = []
    for result in results:
        text = result.get("raw_content") or result.get("content") or ""
        parts.append(f"[{result.get('title') or result['url']}]({result['url']})\n\n{text.strip()}\n")
    return "\n---\n\n".join(parts)


def _print(response):
    # Readable on a screen; in a pipe plain ASCII, which no console code page can garble.
    print(json.dumps(response, indent=2, ensure_ascii=not sys.stdout.isatty()))


def _write(args, response):
    text = None if args.output.lower().endswith(".json") else _readable(args.command, response)
    if text is None:
        text = json.dumps(response, indent=2, ensure_ascii=False)
    try:
        with open(args.output, "w", encoding="utf-8") as fh:
            fh.write(text)
    except OSError as exc:  # the answer is paid for, so it must not be lost
        print(f"error: could not write {args.output} ({exc.strerror}), so here it is:", file=sys.stderr)
        _print(response)
        return 1
    print(f"Saved to {args.output}", file=sys.stderr)
    return 0


def main(argv=None):
    args = _parser().parse_args(argv)
    if args.command == "web":
        run_web(host=args.host, port=args.port, open_browser=args.open)
        return 0
    try:
        folder = os.path.dirname(os.path.abspath(args.output or "."))
        if not os.path.isdir(folder):
            raise ValueError(f"there is no folder {folder}")
        send = _prepare(args)
    except (ValueError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    try:
        response = send()
    except KeyboardInterrupt:
        task_id = getattr(args, "task_id", None)
        later = f". Tavily may still finish the report: python cli.py report {task_id}" if task_id else ""
        print(f"Stopped{later}", file=sys.stderr)
        return 130
    except Exception as exc:
        print(f"error: {describe_error(exc)['error']}", file=sys.stderr)
        return 1
    if args.output:
        return _write(args, response)
    _print(response)
    return 0


if __name__ == "__main__":
    sys.exit(main())
