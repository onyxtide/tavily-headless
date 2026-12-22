// The answers of Search, Extract, Crawl and Map as lists to read, filter and pick from.
import { button, copyText, dayOf, el, fill, icon, outside, siteOf } from "./dom.js";
import { count } from "./config.js";
import { renderPassage, renderText, textOf } from "./markdown.js";
import { openReader } from "./reader.js";

const MAX_EXTRACT = 20;

/** Lower case without accents, so that "μπαταριων" finds "μπαταριών". */
const fold = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Roughly. The | and --- of a table are none. */
export const wordsIn = (text) => text.split(/[\s|]+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

function pathOf(url) {
  try {
    const { pathname, search } = new URL(url);
    return decodeURI(pathname + search);
  } catch {
    return url;
  }
}

/** What Tavily found on a page. It joins the passages with [...], also in the middle of a table. */
function passagesOf({ title, content }) {
  let text = (content || "").replace(/¶$/gm, "");
  // Most begin with the title of the page, which stands above them already.
  const [line, heading] = text.match(/^#\s+(.+)\n+/) || [];
  if (line && fold(title || "").includes(fold(textOf(heading)))) text = text.slice(line.length);
  return text
    .replace(/\|\s*\[(?:\.\.\.|…)\]\s*\n\s*\|/g, "|\n| … |\n|")
    .split(/\s*\[(?:\.\.\.|…)\]\s*/)
    .filter(Boolean);
}

/** How many lines the passages take, roughly, on a wide screen. */
const linesIn = (passages) => passages.join("\n").split("\n").reduce((sum, line) => sum + Math.ceil(line.length / 90), 0);

/** One shape for everything that can stand in a list. */
function itemsOf(tab, data, options) {
  if (tab === "map") return data.results.map((url) => ({ url, title: pathOf(url), site: siteOf(url) }));
  const format = options.raw_format || options.format || "markdown";
  return data.results.map((r) => {
    const text = r.raw_content || "";
    const date = new Date(r.published_date || NaN);
    const heading = tab === "search" ? null : text.match(/^#{1,3}\s+(.+)$/m);
    const start = heading ? heading.index + heading[0].length : 0; // what comes before it is a menu
    const path = pathOf(r.url);
    return {
      url: r.url, site: siteOf(r.url), text, format,
      title: r.title || textOf(heading?.[1] || "") || (path === "/" ? siteOf(r.url) : path),
      date: Number.isNaN(+date) ? null : date,
      score: r.score,
      favicon: r.favicon,
      images: r.images,
      passages: tab === "search" ? passagesOf(r) : [],
      preview: tab === "search" ? "" : textOf(text.slice(start, start + 3000)).slice(0, 280),
    };
  });
}

function siteIcon(address) {
  const globe = icon("globe");
  if (!address) return globe;
  const image = el("img", { src: address, alt: "", width: "16", height: "16", loading: "lazy", referrerpolicy: "no-referrer" });
  image.addEventListener("error", () => image.replaceWith(globe));
  return image;
}

export function imageStrip(images) {
  if (!images?.length) return null;
  const strip = el("ul", { class: "images", "aria-label": "Images" }, images.map((image) => {
    const { url, description } = typeof image === "string" ? { url: image } : image;
    const picture = el("img", { src: url, alt: description ? "" : "Image", loading: "lazy", referrerpolicy: "no-referrer" });
    const cell = el("li", {}, outside(url, picture, description && el("span", { title: description }, description)));
    const drop = () => {
      cell.remove();
      if (!strip.childElementCount) strip.remove();
    };
    picture.addEventListener("error", drop);
    // Tavily also lists icons, and the pixels that count the visitors of a page.
    picture.addEventListener("load", () => Math.min(picture.naturalWidth, picture.naturalHeight) < 48 && drop());
    return cell;
  }));
  return strip;
}

function score(value) {
  const bar = el("i", {});
  bar.style.width = `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`;
  return el("span", { class: "score", title: "How well it fits, from 0 to 1" }, el("span", { class: "score-bar", "aria-hidden": "true" }, bar), el("span", { class: "unseen" }, "Relevance "), value.toFixed(2));
}

const SORTS = {
  rank: ["Best match first", () => 0],
  date: ["Newest first", (a, b) => (b.date || 0) - (a.date || 0)],
  site: ["By site", (a, b) => a.site.localeCompare(b.site)],
};

/** Links under the site and first folder that they share. */
function branches(items) {
  const found = new Map();
  for (const item of items) {
    const folder = item.title.match(/^\/[^/?]+(?=\/)/)?.[0] || "";
    const name = item.site + folder;
    found.set(name, [...(found.get(name) || []), item]);
  }
  return found;
}

/**
 * The list of an answer. `send(tab, urls, options)` fills in the form of another endpoint.
 */
export function createList({ tab, data, options }, send) {
  const items = itemsOf(tab, data, options);
  const readable = items.filter((item) => item.text);
  const picked = new Set();
  const element = el("div", { class: `list ${tab}` });

  const pickBox = (item) =>
    el("input", {
      type: "checkbox", "aria-label": `Select ${item.url}`,
      onchange: ({ target }) => {
        if (target.checked) picked.add(item.url);
        else picked.delete(item.url);
        showPicked();
      },
    });

  /** The passages, and a button when there are more than fit between the other results. */
  function passages(item) {
    const block = el("div", { class: "passages" }, item.passages.map((text) => renderPassage(text, item.url)));
    if (linesIn(item.passages) <= 9) return [block];
    const more = button("Show more", () => open(block.classList.contains("short")), { class: "text-button" });
    const open = (whole) => {
      block.classList.toggle("short", !whole);
      more.textContent = whole ? "Show less" : "Show more";
      more.setAttribute("aria-expanded", String(whole));
    };
    open(false);
    block.addEventListener("focusin", () => open(true)); // the keyboard is at a link that may be out of sight
    more.addEventListener("click", () => more.scrollIntoView({ block: "nearest" }));
    return [block, more];
  }

  function row(item) {
    const words = wordsIn(item.text);
    const [found, more] = item.passages.length ? passages(item) : [];
    return el("article", { class: "row" },
      el("div", { class: "pick" }, pickBox(item)),
      el("div", { class: "what" },
        el("p", { class: "from" }, siteIcon(item.favicon), el("span", { class: "site" }, item.site),
          item.date && el("time", { datetime: item.date.toISOString() }, dayOf(item.date)),
          typeof item.score === "number" && score(item.score)),
        el("h2", {}, outside(item.url, item.title)),
        tab !== "search" && el("p", { class: "address" }, item.url),
        found,
        item.preview && items.length > 1 && el("p", { class: "passage preview" }, item.preview),
        el("p", { class: "row-actions" },
          more,
          item.text
            ? items.length === 1 && tab !== "search"
              ? el("span", {}, count(words, "word"))
              : [button("Read the full text", () => openReader(readable, readable.indexOf(item)), { class: "text-button" }), el("span", {}, count(words, "word"))]
            : [button(tab === "search" ? "Extract the full text" : "Try again in Extract", () => send("extract", [item.url]), { class: "text-button" }), el("span", {}, "No text came with it")]),
        imageStrip(item.images),
      ),
    );
  }

  const link = (item) =>
    el("li", {},
      el("label", {}, pickBox(item), el("span", {}, item.title)),
      outside(item.url, icon("open"), el("span", { class: "unseen" }, `Open ${item.url}`)));

  const nodes = new Map(items.map((item) => [item, tab === "map" ? link(item) : row(item)]));
  const texts = new Map();
  const matches = (item, wanted) => {
    if (!texts.has(item)) texts.set(item, fold([item.title, item.url, ...item.passages || [], item.text || ""].join("\n")));
    return texts.get(item).includes(wanted);
  };

  const body = el("div", { class: "rows" });
  const filter = el("input", { type: "search", id: `${tab}-filter`, placeholder: tab === "map" ? "docs/" : "A word in the title or the text", oninput: () => show() });
  const sort = el("select", { id: `${tab}-sort`, onchange: () => show() }, Object.entries(SORTS).map(([value, [label]]) => el("option", { value }, label)));
  const all = el("input", { type: "checkbox", id: `${tab}-all`, onchange: () => {
    for (const item of shown) {
      if (all.checked) picked.add(item.url);
      else picked.delete(item.url);
      nodes.get(item).querySelector("input").checked = all.checked;
    }
    showPicked();
  } });
  let shown = [];

  function show() {
    const wanted = fold(filter.value.trim());
    shown = items.filter((item) => !wanted || matches(item, wanted)).sort(SORTS[sort.value][1]);
    if (!shown.length) body.replaceChildren(el("p", { class: "nothing" }, `Nothing here matches “${filter.value.trim()}”.`));
    else if (tab === "map") {
      body.replaceChildren(...[...branches(shown)].map(([name, group]) =>
        el("details", { class: "branch", open: true },
          el("summary", {}, el("span", {}, name), el("span", { class: "amount" }, String(group.length))),
          el("ul", {}, group.map((item) => nodes.get(item))))));
    } else body.replaceChildren(...shown.map((item) => nodes.get(item)));
    showPicked();
  }

  const bar = el("div", { class: "picked", hidden: true });
  function showPicked() {
    const urls = items.map(({ url }) => url).filter((url) => picked.has(url));
    all.checked = shown.length > 0 && shown.every(({ url }) => picked.has(url));
    all.indeterminate = !all.checked && shown.some(({ url }) => picked.has(url));
    bar.hidden = !urls.length;
    if (!urls.length) return;
    const one = urls.length === 1;
    fill(bar,
      el("span", { class: "amount" }, `${urls.length} selected`),
      urls.length <= MAX_EXTRACT
        ? button(one ? "Extract it" : "Extract these", () => send("extract", urls))
        : el("span", { class: "hint" }, `Extract reads up to ${MAX_EXTRACT} at once`),
      one && button("Crawl it", () => send("crawl", urls)),
      button(one ? "Copy the address" : "Copy the addresses", () => copyText(urls.join("\n"))),
      button("Clear", () => {
        picked.clear();
        for (const node of nodes.values()) node.querySelector("input").checked = false;
        showPicked();
      }, { class: "text-button" }),
    );
  }

  if (items.length > 1) {
    element.append(
      el("div", { class: "sieve" },
        el("label", { class: "all", for: all.id }, all, el("span", {}, "Select all")),
        el("div", { class: "field" }, el("label", { for: filter.id }, "Filter"), filter),
        tab === "search" && el("div", { class: "field" }, el("label", { for: sort.id }, "Sort"), sort),
      ),
    );
  }
  const images = tab === "search" && imageStrip(data.images);
  if (images) element.append(images);
  element.append(body);
  // The only page that was asked for needs no click to be read.
  if (tab === "extract" && items.length === 1 && items[0].text) {
    element.append(renderText(items[0].text, items[0].format, items[0].url));
  }
  if (data.failed_results?.length) {
    const urls = data.failed_results.map(({ url }) => url);
    element.append(
      el("section", { class: "failed" },
        el("h2", {}, "Not read"),
        el("ul", {}, data.failed_results.map(({ url, error }) => el("li", {}, outside(url, url), el("span", {}, error)))),
        options.extract_depth !== "advanced" && button("Try these at advanced depth", () => send("extract", urls, { ...options, extract_depth: "advanced" })),
      ),
    );
  }
  element.append(bar);
  show();
  return element;
}
