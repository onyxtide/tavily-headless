"""Research: a finished report is only ever a finished report."""
import time

import pytest

from client import ResearchDetached, ResearchFailed, get_report, research_headless
from functions import tavily_core as core

pytestmark = pytest.mark.usefixtures("api", "fast")

LAST_LINE = "Recycling routes are unproven [5]."


def test_the_report_is_tavilys_own_record():
    report = research_headless("quick")
    assert report["status"] == "completed"
    assert report["usage"] == {"credits": 16}
    assert report["content"].strip().endswith(LAST_LINE)
    assert len(report["sources"]) == 5


def test_progress_shows_the_work_as_it_happens():
    seen = []
    research_headless("quick", on_progress=seen.append)
    assert [seen[0]["phase"], seen[-1]["phase"]] == ["planning", "done"]
    assert {"planning", "searching", "deep_dive", "writing"} <= {s["phase"] for s in seen}
    last = seen[-1]
    assert (last["searches"], last["sources_count"]) == (4, 5)
    assert last["queries"][0] == "solid state battery pilot line 2026"
    assert last["subtopics"] == ["Cost outlook for solid-state cells"]
    assert last["draft"].strip().endswith(LAST_LINE)
    assert last["events"][0]["text"] == "Planning the research"


def test_a_snapshot_does_not_change_afterwards():
    seen = []
    research_headless("quick", on_progress=seen.append)
    assert seen[0]["events"] == [] and seen[0]["queries"] == []


def test_events_may_end_with_crlf():
    seen = []
    research_headless("quick crlf", on_progress=seen.append)
    assert "searching" in {s["phase"] for s in seen}


def test_an_error_half_way_is_a_failure_that_keeps_the_draft():
    with pytest.raises(ResearchFailed, match="An error occurred while streaming") as caught:
        research_headless("quick streamerror")
    assert "Who is shipping" in caught.value.partial["content"]
    assert LAST_LINE not in caught.value.partial["content"]
    assert caught.value.partial["sources"]


def test_a_broken_connection_is_picked_up_again():
    seen = []
    report = research_headless("quick drop", on_progress=seen.append)
    assert report["content"].strip().endswith(LAST_LINE)
    assert "connection" in seen[-1]["events"][-1]["text"].lower()
    # From then on there is nothing to watch, only to wait for.
    assert [seen[0]["live"], seen[-2]["live"]] == [True, False]


def test_an_unbroken_stream_is_live_to_the_end():
    seen = []
    research_headless("quick", on_progress=seen.append)
    assert all(s["live"] for s in seen)


def test_a_finished_stream_counts_even_if_the_record_is_missing():
    report = research_headless("quick norecord")
    assert report["content"].strip().endswith(LAST_LINE)
    assert report["usage"] is None
    assert len(report["sources"]) == 5


def test_a_half_stream_without_a_record_is_a_failure():
    with pytest.raises(ResearchFailed) as caught:
        research_headless("quick drop norecord")
    assert "Pilot production" in caught.value.partial["content"]


def test_running_out_of_time_does_not_lose_the_report(api):
    with pytest.raises(ResearchDetached) as caught:
        research_headless("a long one", timeout=1)
    request_id = caught.value.request_id
    assert request_id in str(caught.value)
    assert get_report(request_id)["status"] == "in_progress"
    end = time.time() + 10
    while (report := get_report(request_id))["status"] != "completed" and time.time() < end:
        time.sleep(0.1)
    assert report["content"].strip().endswith(LAST_LINE)


def test_a_silent_stream_is_not_waited_on_for_ever(monkeypatch):
    monkeypatch.setattr(core, "STALL_SECONDS", 0.5)
    started = time.time()
    with pytest.raises(ResearchDetached):
        research_headless("quick silent", timeout=1)
    assert time.time() - started < 5


def test_structured_output_stays_structured():
    schema = {"company": {"type": "string", "description": "name"}}
    report = research_headless("quick", output_schema={"properties": schema})
    assert report["content"]["company"] == "Alpha Cells"


def test_a_refused_start_is_the_api_error():
    from client import TavilyError

    with pytest.raises(TavilyError) as caught:
        research_headless("err432")
    assert caught.value.status == 432


def test_an_unknown_report_says_so():
    from client import TavilyError

    with pytest.raises(TavilyError) as caught:
        get_report("00000000-0000-4000-8000-000000000000")
    assert caught.value.status == 404
