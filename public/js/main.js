// Puts the page together: tabs, links, header and keyboard.
import { ENDPOINTS, TABS, count, readLink } from "./config.js";
import { call } from "./api.js";
import { $, attachPopup, el, fill, icon, openDialog, store } from "./dom.js";
import { openHistory } from "./history.js";
import { listRuns } from "./storage.js";
import { createTab } from "./tab.js";

const NAME = "tavily-headless";
const tabs = {};
const links = {};
const scrolls = {};
let active;
let credits = 0;

/* -- tabs ------------------------------------------------------------------ */

function go(tab) {
  location.hash = `#/${tab}`; // the browser tells of this a moment later
  activate(tab);
}

function setState(tab, state) {
  // An answer that arrives in sight needs no mark.
  const seen = tab === active && !document.hidden;
  if (seen && state !== "running") state = "idle";
  links[tab].dataset.state = state;
  $(".unseen", links[tab]).textContent = { running: "running", done: "ready", failed: "failed" }[state] || "";
  if (document.hidden && state === "done") document.title = `${ENDPOINTS[tab].label} is ready | ${NAME}`;
}

function setTitle() {
  document.title = `${ENDPOINTS[active].label} | ${NAME}`;
}

/** The answer may be below the form, or its top out of sight. */
const bringIntoView = (tab) => tabs[tab].pane.element.scrollIntoView();

/** Fills in the form of another endpoint with addresses from an answer. */
function send(tab, urls, changes) {
  const { form } = tabs[tab];
  form.fill({ input: urls.join("\n"), options: changes });
  go(tab);
  scrollTo(0, 0);
  form.focusRun();
}

for (const tab of TABS) {
  const { form, pane } = (tabs[tab] = createTab(tab, {
    send,
    onState: (state) => {
      setState(tab, state);
      if (state !== "running" || tab !== active) return;
      if (matchMedia("(pointer: coarse)").matches) document.activeElement.blur(); // puts the keyboard of a phone away
      bringIntoView(tab);
    },
    onFinish: ({ data }) => (credits += data?.usage?.credits || 0),
  }));
  links[tab] = el("a", { href: `#/${tab}` }, icon(tab), el("span", {}, ENDPOINTS[tab].label), " ", el("span", { class: "unseen" }));
  $(".tabs").append(links[tab]);
  $(".request").append(form.element);
  $(".answers").append(pane.element);
}
// The last answer of every tab comes back when the tab is first opened.
const past = listRuns().then((runs) => new Map(runs.reverse().map((run) => [run.tab, run])));

function activate(tab) {
  if (tab === active) return;
  if (active) scrolls[active] = scrollY;
  const isFirst = !(tab in scrolls);
  active = tab;
  for (const name of TABS) {
    tabs[name].form.element.hidden = tabs[name].pane.element.hidden = name !== tab;
    if (name === tab) links[name].setAttribute("aria-current", "page");
    else links[name].removeAttribute("aria-current");
  }
  if (links[tab].dataset.state !== "running") setState(tab, "idle");
  setTitle();
  store.set("tvh.tab", tab);
  scrollTo(0, scrolls[tab] || 0);
  if (isFirst) {
    scrolls[tab] = 0;
    past.then((runs) => runs.has(tab) && tabs[tab].pane.isEmpty() && tabs[tab].show(runs.get(tab)));
  }
}

function followLink() {
  const link = readLink(location.hash);
  if (!link) {
    const last = store.get("tvh.tab");
    return location.replace(`#/${TABS.includes(last) ? last : TABS[0]}`);
  }
  activate(link.tab);
  if (link.input !== null) {
    tabs[link.tab].form.fill(link);
    history.replaceState(null, "", `#/${link.tab}`); // from here on the form counts, not the link
  }
}
addEventListener("hashchange", followLink);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  if (links[active].dataset.state !== "running") setState(active, "idle");
  setTitle();
});

/* -- header ---------------------------------------------------------------- */

const showHistory = () =>
  openHistory((run) => {
    go(run.tab);
    tabs[run.tab].form.restore(run);
    tabs[run.tab].show(run);
    bringIntoView(run.tab);
  });
$("#open-history").addEventListener("click", showHistory);

const showShortcuts = () => openDialog($("#shortcuts"));
$("#open-shortcuts").addEventListener("click", showShortcuts);
if (/Mac|iPhone|iPad/.test(navigator.platform)) $("#run-keys").textContent = "⌘ Enter";

const root = document.documentElement;
const themeButton = $("#theme");
function setTheme(theme) {
  const other = theme === "dark" ? "light" : "dark";
  root.dataset.theme = theme;
  themeButton.setAttribute("aria-label", other === "light" ? "Light theme" : "Dark theme");
  $("use", themeButton).setAttribute("href", other === "light" ? "#i-sun" : "#i-moon");
}
themeButton.addEventListener("click", () => {
  setTheme(root.dataset.theme === "dark" ? "light" : "dark");
  try {
    localStorage.setItem("tvh.theme", root.dataset.theme);
  } catch {
    // Storage is switched off: the choice lasts until the next visit.
  }
});
setTheme(root.dataset.theme);

/* -- credits --------------------------------------------------------------- */

const number = (n) => n.toLocaleString("en");

function gauge(name, used, limit) {
  if (typeof used !== "number") return null;
  return el("div", { class: "gauge" },
    el("p", {}, el("span", {}, name), el("strong", {}, limit ? `${number(Math.max(0, limit - used))} left of ${number(limit)}` : `${number(used)} used`)),
    limit > 0 && el("meter", { min: 0, max: limit, value: used, high: limit * 0.9, "aria-label": `${name}: used` }));
}

let usage; // { at, data }: Tavily answers this question only a few times a minute
async function showCredits() {
  const panel = $("#credits");
  const here = el("p", {}, `${count(credits, "credit")} since you opened this page`);
  const link = el("a", { href: "https://app.tavily.com/", target: "_blank", rel: "noopener noreferrer" }, "Manage them at app.tavily.com");
  panel.replaceChildren(el("p", { class: "hint" }, "Asking Tavily…"), here);
  try {
    if (!usage || Date.now() - usage.at > 60_000) usage = { at: Date.now(), data: await call("/api/usage") };
    const { key = {}, account = {} } = usage.data;
    const parts = TABS.map((tab) => [ENDPOINTS[tab].label, key[`${tab}_usage`]]).filter(([, used]) => used);
    fill(panel,
      gauge(`${account.current_plan || "Tavily"} plan`, account.plan_usage, account.plan_limit),
      account.paygo_limit > 0 && gauge("Pay as you go", account.paygo_usage, account.paygo_limit),
      gauge("This API key", key.usage, key.limit),
      parts.length > 0 && el("dl", { class: "parts" }, parts.map(([name, used]) => el("div", {}, el("dt", {}, name), el("dd", {}, number(used))))),
      here, link,
    );
  } catch (error) {
    panel.replaceChildren(el("p", {}, error.message), here, link);
  }
}
attachPopup($("#open-credits"), $("#credits"), showCredits);

/* -- keyboard -------------------------------------------------------------- */

const KEYS = { r: () => tabs[active].pane.toggleJson(), h: showHistory };

addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || $("dialog[open]")) return;
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    return tabs[active].form.submit();
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest?.("textarea, select, input:not([type=checkbox], [type=radio])")) return;
  // With a Greek or Russian layout the key says ρ or к, and only the code says R.
  const letter = /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : event.code.replace(/^Key/, "").toLowerCase();
  const digit = /^[1-5]$/.test(event.key) ? event.key : event.code.match(/^Digit([1-5])$/)?.[1];
  if (event.key === "?") showShortcuts();
  else if (event.key === "/") tabs[active].form.focus();
  else if (digit && !event.shiftKey) go(TABS[digit - 1]);
  else if (KEYS[letter]) KEYS[letter]();
  else return;
  event.preventDefault();
});

followLink();
