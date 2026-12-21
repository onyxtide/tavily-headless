// Small helpers for building and moving things on the page.

export const $ = (selector, root = document) => root.querySelector(selector);

/** Replaces what is in `node`. Children that are null, false or "" are left out. */
export function fill(node, ...children) {
  node.replaceChildren(...children.flat(Infinity).filter((child) => child != null && child !== false && child !== ""));
}

/** el("button", { class: "button", onclick: run }, "Run") */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? "" : value);
  }
  fill(node, children);
  return node;
}

export function icon(name) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  node.setAttribute("class", "icon");
  node.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  node.append(use);
  return node;
}

export const button = (text, onclick, props = {}) => el("button", { type: "button", class: "button", onclick, ...props }, text);

/** A link to a page that is not ours. */
export const outside = (url, ...children) => el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, ...children);

let toastTimer;
export function toast(text) {
  const node = $("#toast");
  node.textContent = text;
  node.classList.add("shown");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove("shown"), 2500);
}

/** For screen readers only. */
export const announce = (text) => ($("#news").textContent = text);

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Browsers offer the clipboard to https and localhost only.
    const area = el("textarea", { class: "unseen" });
    area.value = text;
    (document.querySelector("dialog[open]") || document.body).append(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    if (!copied) return toast("The browser did not allow copying");
  }
  toast("Copied");
}

export function saveFile(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  el("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function placeBy(anchor, panel) {
  const at = anchor.getBoundingClientRect();
  const { style } = panel;
  const onTheRight = at.left + at.width / 2 > innerWidth / 2;
  style.left = onTheRight ? "auto" : `${Math.max(8, at.left)}px`;
  style.right = onTheRight ? `${Math.max(8, document.documentElement.clientWidth - at.right)}px` : "auto";
  const above = at.bottom + 200 > innerHeight && at.top > innerHeight / 2;
  style.top = above ? "auto" : `${at.bottom + 6}px`;
  style.bottom = above ? `${innerHeight - at.top + 6}px` : "auto";
}

/**
 * Makes `panel` a popover that opens inside the window next to `anchorOf()` and stays there
 * while the page scrolls. The browser closes it on Esc and on a click elsewhere.
 */
export function popUpBy(anchorOf, panel, onOpen = () => {}) {
  panel.popover = "auto";
  const follow = () => {
    if (panel.matches(":popover-open")) placeBy(anchorOf(), panel);
    else removeEventListener("scroll", follow);
  };
  panel.addEventListener("beforetoggle", (event) => {
    if (event.newState !== "open") return;
    placeBy(anchorOf(), panel);
    addEventListener("scroll", follow, { passive: true });
    onOpen();
  });
}

/** Makes `opener` open and close `panel`. */
export function attachPopup(opener, panel, onOpen) {
  popUpBy(() => opener, panel, onOpen);
  opener.popoverTargetElement = panel;
}

/** A button that opens a short list of actions: [[label, action], ...] */
export function menu(label, items) {
  const panel = el("div", { class: "popup menu" });
  const opener = button(label, null, { class: "button opens" });
  panel.append(
    ...items.map(([text, action]) =>
      button(text, () => {
        panel.hidePopover();
        action();
      }, { class: "menu-item" })),
  );
  attachPopup(opener, panel);
  return [opener, panel];
}

/** Opens a dialog. It closes on Esc, on its close buttons and on a click beside it. */
export function openDialog(dialog) {
  if (dialog.open) return;
  if (!dialog.dataset.ready) {
    dialog.dataset.ready = "yes";
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog || event.target.closest("[data-close]")) dialog.close();
    });
  }
  dialog.showModal();
}

export const store = {
  get(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Storage is full or switched off: the page works, it only forgets.
    }
  },
};

export const siteOf = (url) => {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
};

export function dayOf(date) {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/** "14:05" today, "20 Dec, 14:05" on other days. */
export function momentOf(at) {
  const date = new Date(at);
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === new Date().toDateString()) return time;
  return `${date.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${time}`;
}
