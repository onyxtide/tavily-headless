"""What each endpoint accepts, and what is sent on to Tavily."""
import base64

import pytest

from client import (
    validate_crawl_body,
    validate_extract_body,
    validate_map_body,
    validate_research_body,
    validate_search_body,
)


def search(**body):
    return validate_search_body({"query": "batteries", **body})


def extract(**body):
    return validate_extract_body({"urls": ["https://example.com"], **body})


def crawl(**body):
    return validate_crawl_body({"url": "https://example.com", **body})


def research(**body):
    return validate_research_body({"query": "batteries", **body})[1]


# -- every endpoint -------------------------------------------------------


@pytest.mark.parametrize(
    "validate",
    [
        validate_search_body, validate_extract_body, validate_crawl_body,
        validate_map_body, validate_research_body,
    ],
)
def test_a_body_that_is_not_an_object_is_refused(validate):
    with pytest.raises(ValueError, match="JSON object"):
        validate(["query"])


@pytest.mark.parametrize("value", ["false", "False", False, None, ""])
def test_false_in_any_spelling_means_false(value):
    assert "exact_match" not in search(exact_match=value)


def test_a_yes_or_no_option_refuses_other_words():
    with pytest.raises(ValueError, match="exact_match must be true or false"):
        search(exact_match="maybe")


@pytest.mark.parametrize("value", [5, "5", 5.0])
def test_whole_numbers_are_read(value):
    assert search(max_results=value)["max_results"] == 5


@pytest.mark.parametrize("value", ["5.5", 5.5, True, "many", [5]])
def test_anything_else_is_not_a_whole_number(value):
    with pytest.raises(ValueError, match="max_results must be a whole number"):
        search(max_results=value)


def test_a_number_out_of_range_names_the_range():
    with pytest.raises(ValueError, match="max_results must be between 0 and 20"):
        search(max_results=21)


@pytest.mark.parametrize("field", ["query", "language", "country"])
def test_text_options_refuse_other_types(field):
    with pytest.raises(ValueError, match=f"{field} must be text"):
        search(**{field: 5})


# -- search ---------------------------------------------------------------


def test_search_defaults():
    assert search() == {
        "query": "batteries",
        "search_depth": "basic",
        "topic": "general",
        "max_results": 10,
        "include_raw_content": True,
        "include_answer": False,
        "include_favicon": True,
        "include_usage": True,
    }


def test_search_never_asks_for_a_generated_answer():
    assert search(include_answer=True)["include_answer"] is False


def test_auto_parameters_leaves_depth_and_topic_to_tavily():
    sent = search(auto_parameters=True)
    assert sent["auto_parameters"] is True
    assert "search_depth" not in sent
    assert "topic" not in sent


def test_auto_parameters_keeps_an_explicit_choice():
    sent = search(auto_parameters=True, depth="fast", topic="news")
    assert (sent["search_depth"], sent["topic"]) == ("fast", "news")


def test_a_country_fixes_the_topic_that_tavily_would_pick():
    sent = search(auto_parameters=True, country="Greece")
    assert (sent["country"], sent["topic"]) == ("greece", "general")


def test_a_country_needs_the_general_topic():
    with pytest.raises(ValueError, match="country is only available when topic is general"):
        search(country="greece", topic="news")


@pytest.mark.parametrize("country", ["taiwan", "papua new guinea"])
def test_every_documented_country_is_known(country):
    assert search(country=country)["country"] == country


def test_published_dates_follow_tavilys_default_until_chosen():
    assert "include_published_date" not in search(topic="news")
    assert search(topic="news", include_published_date=False)["include_published_date"] is False
    assert search(include_published_date=True)["include_published_date"] is True


def test_restrict_is_the_default_domain_mode_and_needs_no_domains():
    assert "include_domains_mode" not in search(include_domains_mode="restrict")


def test_prefer_mode_needs_domains():
    with pytest.raises(ValueError, match="include_domains_mode=prefer needs include_domains"):
        search(include_domains_mode="prefer")
    sent = search(include_domains_mode="prefer", include_domains=["example.com"])
    assert sent["include_domains_mode"] == "prefer"


@pytest.mark.parametrize(
    "typed, sent",
    [
        ("Example.com", "example.com"),
        ("https://www.example.com/", "www.example.com"),
        ("https://example.com/Blog/?utm=1#top", "example.com/Blog"),
        ("linkedin.com/in", "linkedin.com/in"),
        ("*.gov", "*.gov"),
        ("example.com:443", "example.com"),
    ],
)
def test_domains_can_be_pasted_as_links(typed, sent):
    assert search(include_domains=[typed])["include_domains"] == [sent]


def test_domains_can_be_one_string():
    sent = search(include_domains="a.com, b.com\nc.com  a.com")
    assert sent["include_domains"] == ["a.com", "b.com", "c.com"]


@pytest.mark.parametrize("typed", ["reddit", "https://", "a b.com/x y", "user@example.com"])
def test_a_word_that_is_not_a_domain_is_named(typed):
    with pytest.raises(ValueError, match="exclude_domains: .* is not a domain"):
        search(exclude_domains=[typed])


def test_domain_limits():
    with pytest.raises(ValueError, match="at most 150 domains"):
        search(exclude_domains=[f"site{i}.com" for i in range(151)])


@pytest.mark.parametrize("value", ["2026-13-45", "2026-02-30", "21/12/2026", 20261221])
def test_dates_must_exist(value):
    with pytest.raises(ValueError, match="start_date must be a real date"):
        search(start_date=value)


def test_dates_must_be_in_order():
    with pytest.raises(ValueError, match="start_date is after end_date"):
        search(start_date="2026-12-02", end_date="2026-12-01")
    sent = search(start_date="2026-12-01", end_date="2026-12-01")
    assert (sent["start_date"], sent["end_date"]) == ("2026-12-01", "2026-12-01")


def test_image_descriptions_bring_the_images():
    sent = search(include_image_descriptions=True)
    assert sent["include_images"] is sent["include_image_descriptions"] is True


def test_options_that_a_depth_lacks_are_refused():
    with pytest.raises(ValueError, match="chunks_per_source is not available"):
        search(depth="ultra-fast", chunks_per_source=2)
    with pytest.raises(ValueError, match="safe_search is not available"):
        search(depth="fast", safe_search=True)


def test_a_strict_language_filter_needs_a_language():
    with pytest.raises(ValueError, match="filter_by_language needs language"):
        search(filter_by_language=True)
    assert search(language="Greek", filter_by_language=True)["filter_by_language"] is True


def test_raw_content_choices():
    assert search(raw_format="text")["include_raw_content"] == "text"
    assert search(include_raw=False)["include_raw_content"] is False


# -- extract --------------------------------------------------------------


def test_urls_can_be_pasted_as_a_block():
    text = "https://a.com/x,y  b.com/page\nhttps://c.com, https://d.com/p;a=1\n\nhttps://a.com/x,y"
    assert extract(urls=text)["urls"] == [
        "https://a.com/x,y", "https://b.com/page", "https://c.com", "https://d.com/p;a=1",
    ]


@pytest.mark.parametrize("url", ["not a url", "ftp://example.com/x", "https://", "javascript:alert(1)", "word"])
def test_a_wrong_url_is_named(url):
    with pytest.raises(ValueError, match="Not a web address: "):
        extract(urls=["https://fine.com", url])


@pytest.mark.parametrize("urls", [[], "", None, [f"https://a.com/{i}" for i in range(21)]])
def test_extract_takes_1_to_20_urls(urls):
    with pytest.raises(ValueError, match="1 to 20 URLs"):
        extract(urls=urls)


def test_extract_chunks_need_a_query():
    with pytest.raises(ValueError, match="chunks_per_source needs query"):
        extract(chunks_per_source=2)
    sent = extract(query="price", chunks_per_source=2)
    assert (sent["query"], sent["chunks_per_source"]) == ("price", 2)
    assert "chunks_per_source" not in extract(query="price")


def test_extract_timeout():
    assert "timeout" not in extract()
    assert extract(timeout=60)["timeout"] == 60
    with pytest.raises(ValueError, match="timeout must be between 1 and 60"):
        extract(timeout=61)


# -- crawl and map --------------------------------------------------------


def test_crawl_and_map_accept_a_bare_host():
    assert validate_crawl_body({"url": "docs.tavily.com"})["url"] == "https://docs.tavily.com"
    assert validate_map_body({"url": "docs.tavily.com"})["url"] == "https://docs.tavily.com"


def test_crawl_chunks_need_instructions():
    with pytest.raises(ValueError, match="chunks_per_source needs instructions"):
        crawl(chunks_per_source=2)


def test_a_broken_pattern_is_named():
    with pytest.raises(ValueError, match=r"select_paths: '/docs/\(' is not a valid pattern"):
        crawl(select_paths=["/docs/("])


def test_patterns_can_be_one_per_line():
    assert crawl(select_paths="/docs/.*\n\n/blog/.*")["select_paths"] == ["/docs/.*", "/blog/.*"]


@pytest.mark.parametrize("validate", [validate_crawl_body, validate_map_body])
def test_site_timeout_has_a_ceiling_that_the_host_can_lower(validate):
    body = {"url": "https://example.com"}
    assert validate(body)["timeout"] == 150
    assert validate(body, max_timeout=50)["timeout"] == 50
    assert validate({**body, "timeout": 30}, max_timeout=50)["timeout"] == 30
    with pytest.raises(ValueError, match="timeout must be between 10 and 50"):
        validate({**body, "timeout": 100}, max_timeout=50)


# -- research -------------------------------------------------------------


def test_research_domains_are_hosts_only():
    assert research(include_domains=["https://example.com/"])["include_domains"] == ["example.com"]
    with pytest.raises(ValueError, match="include_domains: use a host without a path"):
        research(include_domains=["example.com/blog"])


def test_output_schema_errors_name_the_field():
    with pytest.raises(ValueError, match="output_schema.properties.price needs a description"):
        research(output_schema={"properties": {"price": {"type": "number"}}})
    with pytest.raises(ValueError, match="output_schema.properties.price: type must be"):
        research(output_schema={"properties": {"price": {"type": "float", "description": "x"}}})


def test_output_schema_keeps_what_tavily_documents():
    schema = {
        "title": "Offer", "type": "object",
        "properties": {"price": {"type": "number", "description": "EUR"}}, "required": ["price"],
    }
    assert research(output_schema=schema)["output_schema"] == {
        "properties": schema["properties"], "required": ["price"],
    }


def test_files_are_checked_and_described():
    data = base64.b64encode("δύο λέξεις".encode()).decode()
    _, _, payload, meta = validate_research_body(
        {"query": "x", "files": [{"name": "notes.md", "data": data}]}
    )
    assert payload == [{"name": "notes.md", "data": data, "type": "base64"}]
    assert (meta[0]["name"], meta[0]["words"]) == ("notes.md", 2)
    with pytest.raises(ValueError, match="Files must be .txt, .md or .json"):
        research(files=[{"name": "notes.pdf", "data": data}])
