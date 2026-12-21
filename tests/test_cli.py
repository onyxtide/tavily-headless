"""The command line, as documented in the README."""
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

import cli

TESTS = Path(__file__).resolve().parent


@pytest.fixture
def run(api, fast, monkeypatch, capsys):
    """Run a command; returns (exit code, stdout, stderr)."""

    def run(*args):
        monkeypatch.setattr(sys, "argv", ["cli.py", *map(str, args)])
        try:
            code = cli.main() or 0
        except SystemExit as stopped:
            code = stopped.code or 0
        out = capsys.readouterr()
        return code, out.out, out.err

    return run


def test_the_first_command_in_the_readme(run, api):
    code, out, _ = run("search", "who is Leo Messi?", "--depth", "basic", "--topic", "news", "--time-range", "week")
    assert code == 0 and json.loads(out)["query"] == "who is Leo Messi?"
    sent = api.requests[0]["body"]
    assert (sent["topic"], sent["time_range"], sent["search_depth"]) == ("news", "week", "basic")
    assert "include_published_date" not in sent


def test_auto_parameters_and_domain_mode(run, api):
    run("search", "x", "--auto-parameters", "--include-domains", "a.com,b.com", "--domain-mode", "prefer")
    sent = api.requests[0]["body"]
    assert "search_depth" not in sent and "topic" not in sent
    assert (sent["include_domains"], sent["include_domains_mode"]) == (["a.com", "b.com"], "prefer")


def test_greek_is_readable_on_screen_and_plain_ascii_in_a_pipe(run, monkeypatch):
    assert '"query": "\\u03bc' in run("search", "μπαταρίες")[1]
    monkeypatch.setattr(sys.stdout, "isatty", lambda: True)
    assert '"query": "μπαταρίες"' in run("search", "μπαταρίες")[1]


def test_greek_survives_an_old_windows_code_page(api):
    env = os.environ | {"PYTHONIOENCODING": "cp437", "PYTHONUTF8": "0"}
    done = subprocess.run(
        [sys.executable, TESTS / "fake_cli.py", api.url, "search", "μπαταρίες", "--max-results", "1"],
        env=env, capture_output=True,
    )
    assert done.returncode == 0, done.stderr
    assert json.loads(done.stdout.decode("utf-8"))["query"] == "μπαταρίες"


def test_extract_takes_many_urls(run, api):
    code, _, _ = run("extract", "https://a.com/x,y", "https://b.com", "--timeout", 20)
    assert code == 0
    sent = api.requests[0]["body"]
    assert (sent["urls"], sent["timeout"]) == (["https://a.com/x,y", "https://b.com"], 20)
    run("extract", "https://a.com,https://b.com")
    assert api.requests[1]["body"]["urls"] == ["https://a.com", "https://b.com"]


def test_a_wrong_option_is_one_line_and_exit_code_2(run):
    code, out, err = run("search", "x", "--max-results", "99")
    assert (code, out) == (2, "")
    assert err.strip() == "error: max_results must be between 0 and 20"


def test_an_api_error_is_one_line_and_exit_code_1(run):
    code, out, err = run("search", "err432")
    assert (code, out) == (1, "")
    assert err.startswith("error: ") and "plan" in err and "Traceback" not in err


def test_a_missing_file_is_one_line(run):
    code, _, err = run("research", "quick", "--file", "nowhere.md")
    assert code == 2 and "nowhere.md" in err and "Traceback" not in err


def test_research_prints_progress_and_the_report(run):
    code, out, err = run("research", "quick")
    assert code == 0 and json.loads(out)["usage"] == {"credits": 16}
    assert "[research] writing" in err
    assert run("research", "quick", "--quiet")[2] == ""


def test_research_that_fails_saves_nothing_and_says_so(run, tmp_path):
    target = tmp_path / "report.md"
    code, _, err = run("research", "quick streamerror", "-o", target)
    assert code == 1 and "An error occurred while streaming" in err
    assert not target.exists()


def test_output_as_markdown_carries_the_sources(run, tmp_path):
    target = tmp_path / "αναφορά.md"
    code, out, err = run("research", "quick", "-o", target)
    text = target.read_text(encoding="utf-8")
    assert (code, out) == (0, "") and str(target) in err
    assert text.startswith("# Solid-state batteries")
    assert "1. [Alpha Cells opens pilot line](https://www.cellnews.example/articles/solid-state-1)" in text


def test_output_as_json(run, tmp_path):
    target = tmp_path / "result.json"
    run("map", "https://a.com", "-o", target)
    assert json.loads(target.read_text(encoding="utf-8"))["base_url"] == "https://a.com"


def test_markdown_output_of_pages_results_and_links(run, tmp_path):
    target = tmp_path / "out.md"
    run("extract", "https://a.com", "-o", target)
    text = target.read_text(encoding="utf-8")
    assert "https://a.com" in text and text.count("# Solid-state batteries in 2026") == 1
    run("search", "batteries", "--max-results", "2", "-o", target)
    text = target.read_text(encoding="utf-8")
    assert "[Solid-state cells reach pilot scale](https://www.cellnews.example/2026/12/1/" in text
    run("map", "https://a.com", "--limit", "2", "-o", target)
    assert target.read_text(encoding="utf-8").split() == ["https://a.com", "https://a.com/docs"]


def test_a_structured_report_is_written_as_json_whatever_the_name(run, tmp_path):
    schema = tmp_path / "schema.json"
    schema.write_text('{"properties": {"company": {"type": "string", "description": "name"}}}')
    target = tmp_path / "report.md"
    run("research", "quick", "--schema", schema, "-o", target)
    assert '"company": "Alpha Cells"' in target.read_text(encoding="utf-8")


def test_a_folder_that_does_not_exist_is_reported_before_credits_are_spent(run, api, tmp_path):
    code, _, err = run("search", "x", "-o", tmp_path / "nowhere" / "out.json")
    assert code == 2 and "nowhere" in err and "Traceback" not in err
    assert api.requests == []


def test_a_report_can_be_fetched_later(run):
    report = json.loads(run("research", "quick", "--quiet")[1])
    code, out, _ = run("report", report["request_id"])
    assert code == 0 and json.loads(out)["content"] == report["content"]
    code, _, err = run("report", "00000000-0000-4000-8000-000000000000")
    assert code == 1 and "not found" in err


def test_running_out_of_time_prints_how_to_fetch_the_report(run):
    code, _, err = run("research", "a long one", "--timeout", "1", "--quiet")
    assert code == 1 and "cli.py report " in err


def test_usage(run):
    code, out, _ = run("usage")
    assert code == 0 and json.loads(out)["key"]["usage"] == 150
