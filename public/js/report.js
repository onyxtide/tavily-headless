// Research: what the agent is doing, and the report that comes out of it.
import { count } from "./config.js";
import { duration } from "./export.js";
import { button, el, fill, outside, popUpBy, siteOf } from "./dom.js";
import { renderMarkdown } from "./markdown.js";
import { wordsIn } from "./results.js";

const PHASES = ["planning", "searching", "deep_dive", "writing"];

function sourceList(sources, props = {}) {
  return el("ol", { class: "sources", ...props }, sources.map((source) => el("li", {}, outside(source.url, source.title || source.url), el("span", { class: "site" }, siteOf(source.url)))));
}

const listOf = (texts) => el("ul", { class: "queries" }, texts.map((text) => el("li", {}, text)));

const log = (events) =>
  el("ol", { class: "log" }, events.map(({ t, name, text }) => el("li", {}, el("time", {}, duration(t)), el("span", {}, text || name))));

/**
 * The live view. update(task) shows the newest state without moving what is already there.
 * `asData` is for an answer in fields, which arrives as JSON.
 */
export function createLive(asData) {
  const steps = PHASES.map(() => el("li", {}));
  const queries = el("section", { hidden: true });
  const sources = el("section", { hidden: true });
  const paper = el("div", { class: "draft", tabindex: "0", role: "group", "aria-label": "Draft" });
  const draft = el("section", { hidden: true }, el("h2", {}, "Draft"), paper);
  const agent = el("details", { class: "agent", hidden: true }, el("summary", {}, "What the agent reported"), el("div", {}));
  const trouble = el("p", { class: "trouble", role: "status", hidden: true });
  const element = el("div", { class: "live" }, trouble, el("ol", { class: "steps" }, steps), el("div", { class: "findings" }, queries, sources), draft, agent);
  let shown = {};

  return {
    element,
    trouble(text) {
      trouble.textContent = text;
      trouble.hidden = !text;
    },
    update({ progress = {} }) {
      const { phase = "planning", live = true, searches = 0, queries: asked = [], subtopics = [], sources: found = [], sources_count: total = 0, events = [], draft: text = "" } = progress;
      const facts = [
        ["Planning", ""],
        ["Searching", searches ? `${count(searches, "search", "searches")}, ${count(total, "source")} so far` : ""],
        ["Looking deeper", subtopics.length ? subtopics.join(", ") : ""],
        ["Writing", text ? `${count(wordsIn(text), "word")} so far` : ""],
      ];
      const now = PHASES.indexOf(phase === "done" ? "writing" : phase);
      steps.forEach((step, i) => {
        const [name, detail] = facts[i];
        step.className = i === now ? "now" : i < now || detail ? "past" : "";
        if (i === now) step.setAttribute("aria-current", "step");
        else step.removeAttribute("aria-current");
        fill(step, el("strong", {}, name), detail && el("span", {}, detail));
      });
      if (asked.length !== shown.asked) {
        queries.hidden = !asked.length;
        queries.replaceChildren(el("h2", {}, "Searches"), listOf(asked));
      }
      if (found.length !== shown.found) {
        sources.hidden = !found.length;
        sources.replaceChildren(el("h2", {}, "Sources so far"), sourceList(found));
      }
      // Rendering again would drop the text that someone is selecting.
      const selection = getSelection();
      const inUse = !selection.isCollapsed && draft.contains(selection.anchorNode);
      if (text !== shown.text && !inUse) {
        // The newest words stay in sight, until someone scrolls up to read.
        const follows = paper.scrollHeight - paper.clientHeight - paper.scrollTop < 30;
        draft.hidden = !text;
        paper.replaceChildren(asData ? el("pre", { class: "source" }, text) : renderMarkdown(text));
        if (follows) paper.scrollTop = paper.scrollHeight;
        shown.text = text;
      }
      agent.hidden = !events.length;
      agent.lastChild.replaceChildren(log(events));
      shown = { ...shown, asked: asked.length, found: found.length };
      if (!live) this.trouble("The live view has ended, but the research goes on. The report appears here as soon as it is ready.");
    },
  };
}

/* -- citations ------------------------------------------------------------ */

/** Turns [2] into a button that shows source 2, but only outside code and links and only if there is one. */
function linkCitations(prose, sources) {
  const peek = el("span", { class: "popup peek" });
  let cited; // the citation that was clicked
  popUpBy(() => cited, peek);
  const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT, (node) =>
    node.parentElement.closest("a, code, pre") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  for (const node of texts) {
    const parts = node.data.split(/(\[\d{1,3}(?:\s*,\s*\d{1,3})*\])/);
    if (parts.length === 1) continue;
    node.replaceWith(...parts.map((part, i) => {
      if (i % 2 === 0) return part;
      const numbers = part.match(/\d+/g).map(Number);
      if (!numbers.every((n) => sources[n - 1])) return part;
      return el("span", { class: "cites" }, numbers.map((n) => {
        const { title, url } = sources[n - 1];
        const cite = el("button", { type: "button", class: "cite", title: title || url, "aria-label": `Source ${n}: ${title || url}` }, `[${n}]`);
        cite.addEventListener("click", () => {
          peek.replaceChildren(outside(url, title || url), el("span", { class: "site" }, siteOf(url)));
          cite.after(peek); // next in line for the Tab key
          cited = cite;
          peek.showPopover();
        });
        return cite;
      }));
    }));
  }
}

/* -- answers in fields ---------------------------------------------------- */

const nameOf = (key) => {
  const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const isSimple = (value) => value === null || typeof value !== "object";
const show = (value) => (value === null || value === "" ? "none" : String(value));

function table(head, rows) {
  return el("div", { class: "table-frame", tabindex: "0", role: "group", "aria-label": "Table" },
    el("table", {}, head && el("thead", {}, el("tr", {}, head.map((name) => el("th", {}, nameOf(name))))),
      el("tbody", {}, rows.map((cells) => el("tr", {}, cells.map((cell) => el("td", {}, isSimple(cell) ? show(cell) : fields(cell))))))));
}

/** Any JSON value as headings, lists and tables. */
function fields(value) {
  if (isSimple(value)) return el("p", {}, show(value));
  if (Array.isArray(value)) {
    if (!value.length) return el("p", {}, "none");
    if (value.every(Array.isArray)) return table(null, value);
    const isRecord = (item) => !isSimple(item) && !Array.isArray(item);
    if (value.every(isRecord)) {
      const names = [...new Set(value.flatMap(Object.keys))];
      return table(names, value.map((item) => names.map((name) => item[name] ?? null)));
    }
    return el("ul", {}, value.map((item) => el("li", {}, isSimple(item) ? show(item) : fields(item))));
  }
  return el("dl", { class: "fields" }, Object.entries(value).map(([name, inner]) => el("div", {}, el("dt", {}, nameOf(name)), el("dd", {}, isSimple(inner) ? show(inner) : fields(inner)))));
}

/* -- the report ----------------------------------------------------------- */

export function createReport({ data, progress }) {
  const sources = data.sources || [];
  const isText = typeof data.content === "string";
  const prose = isText ? renderMarkdown(data.content) : el("div", { class: "prose" }, fields(data.content));
  if (isText) linkCitations(prose, sources);

  const levelOf = (heading) => +heading.tagName[1];
  const [first, ...others] = prose.querySelectorAll("h2, h3, h4");
  const hasTitle = first && others.every((heading) => levelOf(heading) > levelOf(first));
  const headings = hasTitle ? others : [first, ...others].filter(Boolean);
  const top = Math.min(...headings.map(levelOf));
  const outline = headings.filter((heading) => levelOf(heading) <= top + 1);
  const contents = outline.length > 2 && el("nav", { class: "contents", "aria-labelledby": "contents-title" },
    el("h2", { id: "contents-title" }, "Contents"),
    el("ul", {}, outline.map((heading) => el("li", { class: levelOf(heading) > top && "inner" }, button(heading.textContent, () => {
      heading.tabIndex = -1;
      heading.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      heading.focus({ preventScroll: true });
    }, { class: "text-button" })))));

  const { queries = [], subtopics = [], events = [] } = progress || {};
  return el("div", { class: "report" },
    contents,
    el("article", {}, data.content ? prose : el("p", { class: "nothing" }, "Tavily finished without writing anything.")),
    sources.length > 0 && el("section", {}, el("h2", {}, "Sources"), sourceList(sources)),
    queries.length + subtopics.length > 0 && el("details", { class: "agent" },
      el("summary", {}, "How it was researched"),
      queries.length > 0 && [el("h3", {}, "Searches"), listOf(queries)],
      subtopics.length > 0 && [el("h3", {}, "Looked into"), listOf(subtopics)],
      events.length > 0 && [el("h3", {}, "What the agent reported"), log(events)]),
  );
}

