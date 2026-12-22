// One page of an answer, in full, on a sheet over the list.
import { $, button, copyText, dayOf, el, icon, openDialog, outside, siteOf } from "./dom.js";
import { renderText } from "./markdown.js";

const sheet = $("#reader");
let pages = [];
let at = 0;
let asSource = false;

const step = (by) => {
  if (!pages[at + by]) return;
  at += by;
  show();
};

function show() {
  const { url, title, text, format, date } = pages[at];
  const { activeElement } = document;
  const name = sheet.contains(activeElement) && (activeElement.getAttribute("aria-label") || activeElement.textContent);
  const move = (label, name, by) =>
    el("button", { type: "button", class: "tool", "aria-label": label, disabled: !pages[at + by], onclick: () => step(by) }, icon(name));
  const source = button("Source", () => {
    asSource = !asSource;
    show();
  }, { "aria-pressed": String(asSource) });

  sheet.replaceChildren(
    el("header", {},
      el("p", { class: "from" }, siteOf(url), date && el("time", {}, dayOf(date))),
      el("div", { class: "sheet-tools" },
        pages.length > 1 && [
          move("Previous page", "back", -1),
          el("span", { class: "position" }, `${at + 1} of ${pages.length}`),
          move("Next page", "next", 1),
        ],
        format !== "text" && source,
        button("Copy text", () => copyText(text)),
        el("button", { type: "button", class: "tool", "data-close": true, "aria-label": "Close" }, icon("close")),
      ),
    ),
    el("div", { class: "sheet-body", tabindex: "0" },
      el("h2", { id: "reader-title" }, outside(url, title)),
      asSource ? el("pre", { class: "source" }, text) : renderText(text, format, url),
    ),
  );
  // The buttons are new ones: the keyboard goes back to where it was.
  const again = [...sheet.querySelectorAll("button:not(:disabled)")].find((node) => name && (node.getAttribute("aria-label") || node.textContent) === name);
  (again || $(".sheet-body", sheet)).focus();
}

sheet.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === "ArrowRight") step(1);
  else if (event.key === "ArrowLeft") step(-1);
});

/** `list` holds { url, title, text, format, date }. */
export function openReader(list, index) {
  pages = list;
  at = index;
  asSource = false;
  show();
  openDialog(sheet);
  $(".sheet-body", sheet).focus(); // so that the arrow and Page keys work at once
}
