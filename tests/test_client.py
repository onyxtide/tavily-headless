"""The library functions: what they send, and how errors read."""
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from client import (
    TavilyError,
    crawl_headless,
    describe_error,
    extract_headless,
    get_usage,
    map_headless,
    search_headless,
)
from fake_client import use_fake_api
from functions import tavily_core as core

ROOT = Path(__file__).resolve().parent.parent


def test_search_is_sent_without_an_answer(api):
    response = search_headless("batteries", include_answer=True)
    sent = api.requests[0]["body"]
    assert sent["include_answer"] is False
    assert (sent["search_depth"], sent["max_results"], sent["include_raw_content"]) == ("basic", 10, True)
    assert response["results"][0]["raw_content"].startswith("# Solid-state")


def test_auto_parameters_really_leaves_the_depth_open(api):
    response = search_headless("batteries", auto_parameters=True)
    assert "search_depth" not in api.requests[0]["body"]
    assert response["auto_parameters"]["search_depth"] == "advanced"


def test_extract_crawl_and_map_pass_through(api):
    assert extract_headless(["https://a.com"], extract_depth="advanced")["results"][0]["url"] == "https://a.com"
    assert crawl_headless("https://a.com", limit=3)["base_url"] == "https://a.com"
    assert map_headless("https://a.com", limit=3)["results"][1] == "https://a.com/docs"
    assert [r["endpoint"] for r in api.requests] == ["extract", "crawl", "map"]


def test_usage(api):
    assert get_usage()["account"]["plan_limit"] == 1000


@pytest.mark.parametrize(
    "word, code, text",
    [
        ("err400", "bad_request", "Tavily rejected the request: Invalid topic."),
        ("err401", "bad_key", "TAVILY_API_KEY"),
        ("err403", "forbidden", "This URL is not supported."),
        ("err422", "bad_request", "query: Input should be a valid string"),
        ("err429", "rate_limited", "Try again in 60 seconds"),
        ("err432", "plan_limit", "plan's set usage limit"),
        ("err433", "plan_limit", "pay-as-you-go limit"),
        ("err434", "unavailable", "Live content fetching"),
        ("err500", "tavily_down", "problem on its side (500)"),
    ],
)
def test_an_api_error_reads_plainly(api, word, code, text):
    with pytest.raises(TavilyError) as caught:
        search_headless(word)
    error = describe_error(caught.value)
    assert (error["status"], error["code"]) == (int(word[3:]), code)
    assert text in error["error"]
    assert "http" not in error["error"]


def test_the_wait_after_too_many_requests_is_passed_on(api):
    with pytest.raises(TavilyError) as caught:
        search_headless("err429")
    assert describe_error(caught.value)["retry_after"] == 60


def test_tavily_gets_a_few_seconds_to_send_its_own_timeout(api, monkeypatch):
    assert extract_headless(["https://slow2.example"], timeout=1)["results"]
    monkeypatch.setattr(core, "READ_SLACK", 0)
    with pytest.raises(Exception) as caught:
        extract_headless(["https://slow2.example"], timeout=1)
    error = describe_error(caught.value)
    assert (error["status"], error["code"]) == (504, "timeout")


def test_no_connection_reads_plainly():
    use_fake_api("http://127.0.0.1:9")
    with pytest.raises(Exception) as caught:
        search_headless("batteries")
    error = describe_error(caught.value)
    assert (error["status"], error["code"]) == (502, "offline")
    assert "Could not reach Tavily" in error["error"]


# -- the API key ----------------------------------------------------------


def key_seen_by(folder, cwd, **env):
    """The key that client.py picks up when `folder` holds the project."""
    env = {k: v for k, v in os.environ.items() if k != "TAVILY_API_KEY"} | env
    code = "import os, client; print(os.environ.get('TAVILY_API_KEY'))"
    return subprocess.run(
        [sys.executable, "-c", code], cwd=cwd, env=env | {"PYTHONPATH": str(folder)},
        capture_output=True, text=True, check=True,
    ).stdout.strip()


@pytest.fixture
def project(tmp_path):
    folder = tmp_path / "project"
    folder.mkdir()
    shutil.copy(ROOT / "client.py", folder)
    shutil.copytree(ROOT / "functions", folder / "functions", ignore=shutil.ignore_patterns("__pycache__"))
    (tmp_path / "elsewhere").mkdir()
    return folder


@pytest.mark.parametrize(
    "content",
    [
        b"TAVILY_API_KEY=tvly-abc\n",
        b"\xef\xbb\xbfTAVILY_API_KEY=tvly-abc\r\n",
        "TAVILY_API_KEY=tvly-abc\r\n".encode("utf-16"),
        b"# key\nexport TAVILY_API_KEY = 'tvly-abc'\n",
    ],
    ids=["plain", "utf-8 with BOM (Notepad)", "utf-16 (PowerShell)", "export and quotes"],
)
def test_env_file_is_read(project, content):
    (project / ".env").write_bytes(content)
    assert key_seen_by(project, project) == "tvly-abc"


def test_env_file_is_found_from_any_folder(project, tmp_path):
    (project / ".env").write_text("TAVILY_API_KEY=tvly-abc")
    assert key_seen_by(project, tmp_path / "elsewhere") == "tvly-abc"


def test_a_real_environment_variable_wins(project):
    (project / ".env").write_text("TAVILY_API_KEY=tvly-abc")
    assert key_seen_by(project, project, TAVILY_API_KEY="tvly-real") == "tvly-real"


@pytest.mark.parametrize("key", ["", "tvly-YOUR_API_KEY"])
def test_a_missing_key_says_where_to_put_it(monkeypatch, key):
    monkeypatch.setenv("TAVILY_API_KEY", key)
    with pytest.raises(RuntimeError) as caught:
        search_headless("batteries")
    error = describe_error(caught.value)
    assert (error["status"], error["code"]) == (400, "no_key")
    assert ".env" in error["error"]
