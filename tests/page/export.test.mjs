// What ends up in files and on the clipboard.
import assert from "node:assert/strict";
import { test } from "node:test";

import { duration, fileName, summaryOf, toCsv, toMarkdown, urlsOf } from "../../public/js/export.js";

const search = {
  query: "batteries",
  results: [
    { title: 'Cells, "pilot"', url: "https://a.com/1", content: "Snippet\nline two", raw_content: "# Page", score: 0.9, published_date: "Tue, 15 Dec 2026 17:00:00 GMT" },
    { title: "=HYPERLINK(1)", url: "https://b.com/2", content: null, score: 0.5 },
  ],
  response_time: 1.234,
  usage: { credits: 1 },
};
const report = {
  content: "# Title\n\nText [1].",
  sources: [{ title: "First [draft]", url: "https://a.com/(x)" }, { url: "https://b.com" }],
  usage: { credits: 16 },
};

test("a report is saved with its sources, so that [1] means something", () => {
  assert.equal(
    toMarkdown("research", report),
    "# Title\n\nText [1].\n\n## Sources\n\n1. [First \\[draft\\]](https://a.com/%28x%29)\n2. [https://b.com](https://b.com)\n",
  );
});

test("a report that lists its own sources gets no second list", () => {
  const own = "Text [1].\n\n### References\n[1] First: https://a.com/x";
  assert.equal(toMarkdown("research", { ...report, content: own }), own + "\n");
});

test("an unfinished report says so in the file", () => {
  assert.match(toMarkdown("research", { ...report, unfinished: true }), /^> This report was not finished/);
});

test("a structured report is saved as JSON inside the Markdown", () => {
  const text = toMarkdown("research", { content: { company: "Alpha" }, sources: [] });
  assert.equal(text, '```json\n{\n  "company": "Alpha"\n}\n```\n');
});

test("search results as Markdown keep title, link, snippet and page", () => {
  const text = toMarkdown("search", search);
  assert.match(text, /^# batteries\n/);
  assert.match(text, /## \[Cells, "pilot"\]\(https:\/\/a.com\/1\)/);
  assert.match(text, /Snippet\nline two/);
  assert.match(text, /\n# Page/);
});

test("pages that failed are listed too", () => {
  const text = toMarkdown("extract", { results: [{ url: "https://a.com", raw_content: "Hi" }], failed_results: [{ url: "https://b.com", error: "Blocked" }] });
  assert.match(text, /https:\/\/b.com/);
  assert.match(text, /Blocked/);
});

test("CSV opens in Excel: quoted, with a byte order mark, and without live formulas", () => {
  const csv = toCsv("search", search);
  assert.ok(csv.startsWith("\ufefftitle,url,score,published_date,snippet\r\n"));
  assert.ok(csv.includes('"Cells, ""pilot""",https://a.com/1,0.9,2026-12-15,"Snippet\nline two"\r\n'));
  assert.ok(csv.includes("'=HYPERLINK(1),https://b.com/2,0.5,,\r\n"));
  assert.equal(toCsv("map", { results: ["https://a.com/1"] }), "\ufeffurl\r\nhttps://a.com/1\r\n");
});

test("urls of any answer", () => {
  assert.deepEqual(urlsOf("search", search), ["https://a.com/1", "https://b.com/2"]);
  assert.deepEqual(urlsOf("map", { results: ["https://a.com"] }), ["https://a.com"]);
  assert.deepEqual(urlsOf("research", report), ["https://a.com/(x)", "https://b.com"]);
});

test("file names say what is inside", () => {
  const day = new Date("2026-12-21T10:00:00");
  assert.equal(fileName("research", "Solid-state batteries: where are we?", "md", day), "research solid-state-batteries-where-are-we 2026-12-21.md");
  assert.equal(fileName("search", "Μπαταρίες στερεάς κατάστασης", "json", day), "search μπαταρίες-στερεάς-κατάστασης 2026-12-21.json");
  assert.equal(fileName("map", "https://docs.tavily.com/", "csv", day), "map docs-tavily-com 2026-12-21.csv");
  assert.equal(fileName("search", "///", "md", day), "search 2026-12-21.md");
  assert.ok(fileName("search", "word ".repeat(60), "md", day).length < 90);
});

test("one line says what came back", () => {
  assert.deepEqual(summaryOf("search", search), { headline: "2 results", details: ["1.2 s", "1 credit"] });
  assert.deepEqual(summaryOf("extract", { results: [{}], failed_results: [{}], response_time: 0.8, usage: { credits: 0 } }), {
    headline: "1 page, 1 failed", details: ["0.8 s", "0 credits"],
  });
  assert.deepEqual(summaryOf("map", { results: [], response_time: 2 }), { headline: "No links", details: ["2.0 s"] });
  assert.deepEqual(summaryOf("research", report), { headline: "Report", details: ["2 sources", "16 credits"] });
});

test("an answer without its list can still be named and saved", () => {
  assert.equal(summaryOf("search", { query: "x" }).headline, "No results");
  assert.equal(toMarkdown("search", { query: "x" }), "# x\n");
  assert.equal(toMarkdown("map", {}), "\n");
  assert.equal(toCsv("map", {}), "\ufeffurl\r\n");
});

test("durations never read as 60 seconds", () => {
  assert.deepEqual([1.23, 12.4, 59.7, 119.8, 125].map(duration), ["1.2 s", "12 s", "1 min", "2 min", "2 min 5 s"]);
});
