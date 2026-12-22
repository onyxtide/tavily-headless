"""The page's options and the server's checks must agree."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from client import (
    validate_crawl_body,
    validate_extract_body,
    validate_map_body,
    validate_research_body,
    validate_search_body,
)
from functions.tavily_core import COUNTRIES

CONFIG = Path(__file__).resolve().parent.parent / "public" / "js" / "config.js"
VALIDATE = {
    "search": validate_search_body,
    "extract": validate_extract_body,
    "crawl": validate_crawl_body,
    "map": validate_map_body,
    "research": validate_research_body,
}
SCRIPT = """
import { ENDPOINTS, TABS, buildBody, controlsOf, defaultsOf } from %s;
const sample = (c) => {
  if (c.type === "toggle") return !c.default;
  if (c.options) return String((c.options.find(([value]) => value !== String(c.default) && value) || [])[0]);
  if (c.type === "number") return c.max;
  if (c.type === "date") return "2026-12-01";
  if (c.type === "schema") return '{"properties":{"a":{"type":"string","description":"x"}}}';
  return c.key.includes("domains") && c.type === "text" ? "a.com, b.com" : "text";
};
const out = [];
for (const tab of TABS) {
  const input = tab === "search" || tab === "research" ? "x" : "https://a.com";
  const body = (options, text = input) => buildBody(tab, text, { ...defaultsOf(tab), ...options });
  const sampleOf = (key) => [key, sample(controlsOf(tab).find((c) => c.key === key))];
  out.push({ tab, name: "defaults", body: body({}) });
  for (const e of ENDPOINTS[tab].examples) out.push({ tab, name: e.input, body: body(e.options, e.input) });
  for (const c of controlsOf(tab)) {
    if (c.type === "files") continue;
    const needed = Object.fromEntries((c.needs || []).map(sampleOf).filter(([key]) => !defaultsOf(tab)[key]));
    const [, value] = sampleOf(c.key);
    out.push({ tab, name: c.key, before: body(needed), body: body({ ...needed, [c.key]: value }) });
  }
}
console.log(JSON.stringify(out));
"""


def node(script):
    """What a script that imports the page's configuration prints, read as JSON."""
    done = subprocess.run(
        ["node", "--input-type=module", "-e", script % json.dumps(CONFIG.as_uri())],
        capture_output=True, encoding="utf-8",
    )
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node.js")
def test_everything_the_page_can_send_is_accepted():
    requests = node(SCRIPT)
    assert len(requests) > 50
    for request in requests:
        label = f"{request['tab']}: {request['name']}"
        try:
            VALIDATE[request["tab"]](request["body"])
        except ValueError as exc:
            pytest.fail(f"{label}: {exc}")
        # An option that changes nothing in the request is a broken switch.
        assert request["body"] != request.get("before"), label


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node.js")
def test_the_page_offers_every_country():
    script = """
    import { controlsOf } from %s;
    const { options } = controlsOf("search").find((c) => c.key === "country");
    console.log(JSON.stringify(options.map(([value]) => value).filter(Boolean)));
    """
    assert tuple(node(script)) == COUNTRIES
