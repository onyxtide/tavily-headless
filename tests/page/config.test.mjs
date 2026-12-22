// What the page sends and promises. Run with: node --test "tests/page/*.test.mjs"
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ENDPOINTS, TABS, applies, buildBody, controlsOf, costText, defaultsOf, describe, isChanged, linkFor, mistakeIn, readLink,
  splitUrls, titleOf,
} from "../../public/js/config.js";

const options = (tab, changes = {}) => ({ ...defaultsOf(tab), ...changes });

test("a plain search sends the query and the visible choices", () => {
  assert.deepEqual(buildBody("search", " batteries ", options("search")), {
    query: "batteries", depth: "basic", topic: "general", max_results: 10,
    include_raw: true, raw_format: "markdown", include_published_date: true,
  });
});

test("letting Tavily choose leaves depth and topic out", () => {
  const body = buildBody("search", "x", options("search", { auto_parameters: true }));
  assert.equal(body.auto_parameters, true);
  assert.ok(!("depth" in body) && !("topic" in body));
});

test("an option that does not apply right now is not sent", () => {
  const body = buildBody("search", "x", options("search", {
    topic: "news", country: "greece", filter_by_language: true, include_image_descriptions: true,
    include_domains_mode: "prefer", include_raw: false,
  }));
  for (const key of ["country", "filter_by_language", "include_image_descriptions", "include_domains_mode", "raw_format"]) {
    assert.ok(!(key in body), key);
  }
  assert.equal(body.include_raw, false);
});

test("an option that needs an unused one is not used either", () => {
  const country = controlsOf("search").find((c) => c.key === "country");
  assert.equal(applies("search", country, options("search", { topic: "news" })), false);
  // Tavily picks the topic, so the one that was chosen before does not count.
  assert.equal(applies("search", country, options("search", { topic: "news", auto_parameters: true })), true);
});

test("a changed option is named in a few words", () => {
  const name = (tab, key, value) => describe(controlsOf(tab).find((c) => c.key === key), options(tab, { [key]: value }));
  assert.equal(name("search", "time_range", "week"), "In the past week");
  assert.equal(name("search", "country", "bosnia and herzegovina"), "Bosnia and Herzegovina");
  assert.equal(name("search", "exact_match", true), "Exact phrases");
  assert.equal(name("search", "include_raw", false), "No full text");
  assert.equal(name("crawl", "select_paths", "/docs/.*\n\n/api/.*\n"), "Only these paths: /docs/.*, /api/.*");
  assert.equal(name("research", "files", [{ name: "a.md" }, { name: "b.txt" }]), "a.md, b.txt");
  for (const tab of TABS) {
    for (const c of controlsOf(tab)) if (c.type === "toggle") assert.ok(name(tab, c.key, !c.default), `${tab}: ${c.key}`);
  }
});

test("a structured report needs valid JSON", () => {
  assert.throws(() => buildBody("research", "x", options("research", { output_schema: "{oops" })), /not valid JSON/);
  const body = buildBody("research", "x", options("research", { output_schema: '{"properties":{}}' }));
  assert.deepEqual(body.output_schema, { properties: {} });
});

test("the server's complaints go to the field they are about, in the words of the page", () => {
  const cases = [
    ["search", "include_domains: 'foo' is not a domain. Use a host such as example.com", "include_domains", "'foo' is not a domain. Use a host such as example.com"],
    ["search", "start_date is after end_date", "start_date", "This is after \"Until\""],
    ["search", "query is too long (at most 4,000 characters)", null, "This is too long (at most 4,000 characters)"],
    ["extract", "query is too long (at most 4,000 characters)", "query", "This is too long (at most 4,000 characters)"],
    ["extract", "Not a web address: foo", null, "Not a web address: foo"],
    ["map", "url is required", null, "This is required"],
    ["research", "output_schema.properties.a: type must be one of: object, string", "output_schema", "properties.a: type must be one of: object, string"],
    ["research", "The files hold more than 80,000 words together", "files", "The files hold more than 80,000 words together"],
  ];
  for (const [tab, message, key, text] of cases) assert.deepEqual(mistakeIn(tab, message), { key, text });
  assert.throws(() => buildBody("research", "x", options("research", { output_schema: "{" })), (error) => mistakeIn("research", error.message).key === "output_schema");
});

test("a request is named by what was asked", () => {
  assert.equal(titleOf("search", " battery  prices\n"), "battery prices");
  assert.equal(titleOf("extract", "https://www.a.com/x\nhttps://b.com https://c.com"), "a.com/x and 2 more");
  assert.equal(titleOf("map", "https://docs.a.com/"), "docs.a.com");
});

test("only a change from the default counts as changed", () => {
  const depth = controlsOf("search").find((c) => c.key === "depth");
  assert.equal(isChanged(depth, options("search")), false);
  assert.equal(isChanged(depth, options("search", { depth: "fast" })), true);
});

test("the price is shown before the request", () => {
  const price = (tab, input, changes) => costText(tab, input, options(tab, changes));
  assert.equal(price("search", "x"), "1 credit");
  assert.equal(price("search", "x", { depth: "advanced" }), "2 credits");
  assert.equal(price("search", "x", { auto_parameters: true }), "1 or 2 credits");
  assert.equal(price("extract", "https://a.com"), "up to 1 credit");
  assert.equal(price("extract", "https://a.com https://b.com https://c.com https://d.com https://e.com https://f.com", { extract_depth: "advanced" }), "up to 4 credits");
  // 10 pages cost 1 for finding them and 2 for reading them.
  assert.equal(price("crawl", "a.com", { limit: 10 }), "up to 3 credits");
  assert.equal(price("crawl", "a.com", { limit: 10, instructions: "docs", extract_depth: "advanced" }), "up to 6 credits");
  assert.equal(price("map", "a.com", { limit: 100 }), "up to 10 credits");
  assert.equal(price("research", "x", { model: "mini" }), "4 to 110 credits");
  assert.equal(price("research", "x", { model: "pro" }), "15 to 250 credits");
});

test("urls are split like the server splits them", () => {
  assert.deepEqual(
    splitUrls("https://a.com/x,y  b.com/page\nhttps://c.com, https://d.com/p;a=1\n\nhttps://a.com/x,y a.com,b.com"),
    ["https://a.com/x,y", "b.com/page", "https://c.com", "https://d.com/p;a=1", "a.com", "b.com"],
  );
});

test("a link brings back the request, with only what was changed", () => {
  const changes = { depth: "fast", max_results: 5, include_raw: false, include_domains: "a.com, b.com", exact_match: true };
  const link = linkFor("search", "μπαταρίες & κόστος?", options("search", changes));
  assert.match(link, /^#\/search\?/);
  assert.ok(!link.includes("topic"));
  const back = readLink(link);
  assert.equal(back.tab, "search");
  assert.equal(back.input, "μπαταρίες & κόστος?");
  assert.deepEqual(back.options, options("search", changes));
});

test("a link cannot bring in unknown options or tabs", () => {
  assert.equal(readLink("#/nothing?input=x"), null);
  assert.equal(readLink(""), null);
  const back = readLink("#/search?input=x&depth=free&evil=1&max_results=999&topic=news");
  assert.deepEqual(back.options, options("search", { topic: "news" }));
  assert.equal(readLink("#/map").input, null);
});

test("every endpoint has examples that fit its form", () => {
  for (const tab of TABS) {
    assert.ok(ENDPOINTS[tab].examples.length >= 2, tab);
    for (const example of ENDPOINTS[tab].examples) {
      const keys = controlsOf(tab).map((c) => c.key);
      for (const key of Object.keys(example.options || {})) assert.ok(keys.includes(key), `${tab}: ${key}`);
    }
  }
});
