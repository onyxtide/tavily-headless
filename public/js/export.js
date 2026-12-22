// What a finished answer looks like as a file, on the clipboard and in one line.
import { count } from "./config.js";

const isText = (content) => typeof content === "string";
const resultsOf = (data) => data.results || [];

/** The addresses in any answer. */
export const urlsOf = (tab, data) =>
  ((tab === "research" ? data.sources : resultsOf(data)) || []).map((item) => (isText(item) ? item : item?.url)).filter(Boolean);

/** A date as Tavily writes it, as 2026-12-15. */
export function isoDay(text) {
  const date = new Date(text || NaN);
  return Number.isNaN(+date) ? text || "" : date.toISOString().slice(0, 10);
}

export function duration(seconds) {
  if (seconds < 10) return `${seconds.toFixed(1)} s`;
  const whole = Math.round(seconds);
  const [minutes, rest] = [Math.floor(whole / 60), whole % 60];
  return [minutes && `${minutes} min`, rest && `${rest} s`].filter(Boolean).join(" ");
}

/** { headline, details } such as "10 results", "1.2 s", "1 credit". */
export function summaryOf(tab, data) {
  const details = [];
  let headline;
  if (tab === "research") {
    headline = data.unfinished ? "Unfinished report" : isText(data.content) ? "Report" : "Answer in fields";
    details.push(count((data.sources || []).length, "source"));
  } else {
    const word = { search: "result", map: "link" }[tab] || "page";
    headline = resultsOf(data).length ? count(resultsOf(data).length, word) : `No ${word}s`;
    if (data.failed_results?.length) headline += `, ${data.failed_results.length} failed`;
  }
  if (typeof data.response_time === "number") details.push(duration(data.response_time));
  if (typeof data.usage?.credits === "number") details.push(count(data.usage.credits, "credit"));
  return { headline, details };
}

const link = (title, url) => {
  const text = title.replace(/\s+/g, " ").replace(/[\\[\]]/g, "\\$&");
  return `[${text}](${url.replace(/[\s()<>]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`)})`;
};

const OWN_SOURCES = /^#+\s*(sources|references|bibliography|works cited)\b/im;

function reportMarkdown({ content, sources, unfinished }) {
  const parts = [];
  if (unfinished) parts.push("> This report was not finished. It stops where Tavily stopped writing.");
  parts.push(isText(content) ? content.trim() : `\`\`\`json\n${JSON.stringify(content, null, 2)}\n\`\`\``);
  if (sources?.length && !OWN_SOURCES.test(content)) {
    parts.push("## Sources", sources.map((s, i) => `${i + 1}. ${link(s.title || s.url, s.url)}`).join("\n"));
  }
  return parts;
}

function searchMarkdown(data) {
  return [
    `# ${data.query}`,
    ...resultsOf(data).flatMap((r) => [
      `## ${link(r.title || r.url, r.url)}`, isoDay(r.published_date), r.content, r.raw_content,
    ]),
  ];
}

function pagesMarkdown(data) {
  const parts = resultsOf(data).flatMap((r) => [`# ${link(r.url, r.url)}`, r.raw_content]);
  if (data.failed_results?.length) parts.push("# Not read", data.failed_results.map((f) => `- ${f.url}: ${f.error}`).join("\n"));
  return parts;
}

export function toMarkdown(tab, data) {
  const parts =
    tab === "research" ? reportMarkdown(data)
    : tab === "search" ? searchMarkdown(data)
    : tab === "map" ? [resultsOf(data).map((url) => `- <${url}>`).join("\n")]
    : pagesMarkdown(data);
  return parts.filter(Boolean).join("\n\n") + "\n";
}

export const toJson = (data) => JSON.stringify(data, null, 2) + "\n";

function cell(value) {
  let text = value == null ? "" : String(value);
  // A spreadsheet would run text that starts like a formula.
  if (/^[=+\-@\t\r]/.test(text) && typeof value !== "number") text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** For lists: search results and links. The byte order mark makes Excel read it as UTF-8. */
export function toCsv(tab, data) {
  const rows =
    tab === "map"
      ? [["url"], ...resultsOf(data).map((url) => [url])]
      : [
          ["title", "url", "score", "published_date", "snippet"],
          ...resultsOf(data).map((r) => [r.title, r.url, r.score, isoDay(r.published_date), r.content]),
        ];
  return "\ufeff" + rows.map((row) => row.map(cell).join(",") + "\r\n").join("");
}

/** "search battery-prices 2026-12-21.md" */
export function fileName(tab, title, extension, date = new Date()) {
  let words = title.replace(/^https?:\/\//, "").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
  if (words.length > 60) words = words.slice(0, 60).replace(/-[^-]*$/, "");
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  return [tab, words, day].filter(Boolean).join(" ") + `.${extension}`;
}
