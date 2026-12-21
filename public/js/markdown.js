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

marked.use({ renderer: { checkbox: ({ checked }) => (checked ? "☑ " : "☐ ") } });

/** Markdown as an element of class "prose". Relative links are resolved against `address`. */
export function renderMarkdown(text, address) {
  const tokens = marked.lexer(text);
  // The page has headings of its own above these.
  marked.walkTokens(tokens, (token) => {
    if (token.type === "heading") token.depth = Math.min(6, token.depth + 1);
  });
  base = address;
  const prose = el("div", { class: "prose" }, DOMPurify.sanitize(marked.parser(tokens), RULES));
  for (const table of prose.querySelectorAll("table")) {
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

/** Page text in the format that was asked for. */
export const renderText = (text, format, address) =>
  format === "text" ? el("div", { class: "prose plain" }, text) : renderMarkdown(text, address);
