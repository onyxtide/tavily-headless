// The history sheet: past requests of this browser, by day.
import { ENDPOINTS, titleOf } from "./config.js";
import { $, button, dayOf, el, icon, openDialog } from "./dom.js";
import { deleteRuns, listRuns } from "./storage.js";

const sheet = $("#history");
const body = $(".sheet-body", sheet);

function dayName(at) {
  const day = new Date(at).toDateString();
  if (day === new Date().toDateString()) return "Today";
  if (day === new Date(Date.now() - 86_400_000).toDateString()) return "Yesterday";
  return dayOf(new Date(at));
}

/** onOpen(run) puts a run back on the page. */
export async function openHistory(onOpen) {
  let runs = await listRuns();
  const list = el("div", {});
  const find = el("input", { type: "search", id: "history-find", oninput: () => show() });
  const footer = el("footer", {});

  function entry(run) {
    const name = titleOf(run.tab, run.input);
    const time = new Date(run.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    return el("li", { class: run.status },
      el("button", { type: "button", class: "entry", onclick: () => {
        sheet.close();
        onOpen(run);
      } },
        icon(run.tab),
        el("span", { class: "entry-name" }, name),
        el("span", { class: "entry-facts" }, [ENDPOINTS[run.tab].label, run.headline, ...run.details, time].map((fact) => el("span", {}, fact)))),
      el("button", { type: "button", class: "tool", "aria-label": `Delete ${name}`, onclick: async () => {
        await deleteRuns([run.id]);
        runs = runs.filter((other) => other !== run);
        show();
      } }, icon("delete")));
  }

  function show() {
    const wanted = find.value.trim().toLowerCase();
    const found = runs.filter(({ input }) => input.toLowerCase().includes(wanted));
    const days = new Map();
    for (const run of found) days.set(dayName(run.at), [...(days.get(dayName(run.at)) || []), run]);
    list.replaceChildren(...[...days].map(([day, group]) => el("section", {}, el("h3", {}, day), el("ul", {}, group.map(entry)))));
    if (!runs.length) list.replaceChildren(el("p", { class: "nothing" }, "Nothing here yet. Every answer you get is kept here, so that you can go back to it without paying again."));
    else if (!found.length) list.replaceChildren(el("p", { class: "nothing" }, "Nothing here matches."));
    footer.hidden = !runs.length;
    search.hidden = !runs.length;
    askFirst();
  }

  function askFirst() {
    footer.replaceChildren(
      el("p", {}, "Kept in this browser only, the last 60 requests."),
      button("Delete all", () => {
        footer.replaceChildren(
          el("p", {}, "Delete every answer in this list?"),
          button("Yes, delete all", async () => {
            await deleteRuns(runs.map(({ id }) => id));
            runs = [];
            show();
          }),
          button("Keep them", askFirst, { class: "text-button" }),
        );
        footer.querySelector("button").focus();
      }),
    );
  }

  const search = el("div", { class: "field" }, el("label", { for: find.id }, "Find"), find);
  body.replaceChildren(search, list, footer);
  show();
  openDialog(sheet);
}
