// Text from the web and from Tavily, made into page content that cannot do anything.
import { el } from "./dom.js";

const { DOMPurify, marked } = globalThis;

const RULES = {
  USE_PROFILES: { html: true },
  RETURN_DOM_FRAGMENT: true,
  FORBID_TAGS: ["style", "form", "input", "button", "select", "textarea", "video", "audio", "source", "dialog"],
  FORBID_ATTR: ["style", "class", "id", "name", "srcset", "tabindex", "popover", "popovertarget"],
};

let base; // the address that relative links in the text belong to
const absolute = (address) => {
  try {
    const url = new URL(address, base);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A" && node.hasAttribute("href")) {
    const url = absolute(node.getAttribute("href"));
    node.removeAttribute("href");
    if (!url) return;
    node.setAttribute("href", url);
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  } else if (node.tagName === "IMG") {
    const url = node.getAttribute("src") || "";
    if (!url.startsWith("data:")) node.setAttribute("src", absolute(url) || "");
    node.setAttribute("loading", "lazy");
    node.setAttribute("referrerpolicy", "no-referrer");
  }
});

const checkbox = ({ checked }) => (checked ? "☑ " : "☐ ");
marked.use({ renderer: { checkbox } });

// A passage of a search result is a scrap of a page: lines rather than paragraphs, headings that say
// nothing about our own page, and <T> that is text more often than a tag.
const scraps = new marked.Marked({
  breaks: true,
  renderer: {
    checkbox,
    heading({ tokens }) {
      return `<p><strong>${this.parser.parseInline(tokens)}</strong></p>`;
    },
    hr: () => "",
    image: () => "",
  },
  tokenizer: { html: () => undefined, tag: () => undefined },
});

const isBlank = (cell) => !cell.querySelector("img") && /^[\s-]*$/.test(cell.textContent);

/**
 * Old pages are laid out with tables, which arrive as rows of blank cells around some text.
 * Takes out what is blank. What then has no head and is one column, or one row of long texts,
 * was no table: its cells come back as blocks.
 */
function tidyTable(table) {
  if (table.querySelector("[colspan], [rowspan], table")) return table;
  for (const row of [...table.rows]) if ([...row.cells].every(isBlank)) row.remove();
  const rows = [...table.rows].map((row) => [...row.cells]);
  const filled = new Set(rows.flatMap((cells) => cells.flatMap((cell, i) => (isBlank(cell) ? [] : i))));
  for (const cells of rows) cells.forEach((cell, i) => filled.has(i) || cell.remove());
  if (table.tHead?.rows.length) return table;
  table.tHead?.remove();
  if (filled.size > 1 && (rows.length > 1 || table.textContent.length < 200)) return table;
  return rows.flat().filter((cell) => !isBlank(cell)).map((cell) => el("div", { class: "cell" }, ...cell.childNodes));
}

/**
 * An element of class "prose" with what is safe of the HTML that `parse` makes of a text.
 * Relative links belong to `address`. A text that cannot be parsed, such as thousands of
 * quotes within each other, stays as it came.
 */
function proseOf(parse, text, address) {
  let html;
  try {
    html = parse(text);
  } catch {
    return el("div", { class: "prose plain" }, text);
  }
  base = address;
  const prose = el("div", { class: "prose" }, DOMPurify.sanitize(html, RULES));
  for (const table of prose.querySelectorAll("table")) {
    const tidy = tidyTable(table);
    if (tidy !== table) {
      table.replaceWith(...tidy);
      continue;
    }
    const frame = el("div", { class: "table-frame", tabindex: "0", role: "group", "aria-label": "Table" });
    table.replaceWith(frame);
    frame.append(table);
  }
  // A picture that cannot be loaded leaves its description.
  prose.addEventListener("error", ({ target }) => {
    if (target.tagName === "IMG") target.replaceWith(target.alt);
  }, true);
  return prose;
}

export const renderMarkdown = (text, address) =>
  proseOf((source) => {
    const tokens = marked.lexer(source);
    // The page has headings of its own above these.
    marked.walkTokens(tokens, (token) => {
      if (token.type === "heading") token.depth = Math.min(6, token.depth + 1);
    });
    return marked.parser(tokens);
  }, text, address);

const ROW = /^\s*\|.*\|\s*$/;
const RULE = /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/; // under the head: | --- | --- |

/** Rows that lost the head of their table get an empty one, because Markdown knows no table without. */
function mendTables(text) {
  const lines = text.split("\n").map((line) => (RULE.test(line) ? line : line.replace(/(?:\|\s*:?-{3,}:?\s*)+(?=\||$)/g, "")));
  return lines.flatMap((line, i) => {
    if (!ROW.test(line) || ROW.test(lines[i - 1] || "") || RULE.test(lines[i + 1] || "")) return line;
    const columns = line.split("|").length - 2;
    const head = `|${" |".repeat(columns)}`;
    return RULE.test(line) ? [head, line] : [head, `|${"-|".repeat(columns)}`, line];
  }).join("\n");
}

/** A passage that ends within `code gets the mark that would have closed it. */
function closeCode(text) {
  const marks = text.includes("```") ? [] : text.slice(text.lastIndexOf("\n\n") + 1).match(/`+/g) || [];
  return marks.length % 2 ? text + marks.at(-1) : text;
}

/** One passage of a search result, or null when it was nothing but pictures. */
export function renderPassage(text, address) {
  const prose = proseOf((source) => scraps.parse(closeCode(mendTables(source))), text, address);
  // What is left around a picture, from the inside out.
  for (const node of [...prose.querySelectorAll("a, strong, p, li")].reverse()) {
    if (!node.textContent.trim()) node.remove();
  }
  prose.classList.add("passage");
  return prose.textContent.trim() ? prose : null;
}

/** What Markdown says, on one line and without its marks. */
export function textOf(markdown) {
  let text = markdown;
  try {
    const html = scraps.parse(markdown).replaceAll("<br>", "\n");
    // A document that is not shown runs and loads nothing, and only its text is used.
    text = new DOMParser().parseFromString(html, "text/html").body.textContent;
  } catch {
    // As it came, then.
  }
  return text.replace(/(?:^|\s)-{3,}(?=\s|$)/g, " ").replace(/\s+/g, " ").trim();
}

/** Page text in the format that was asked for. */
export const renderText = (text, format, address) =>
  format === "text" ? el("div", { class: "prose plain" }, text) : renderMarkdown(text, address);
