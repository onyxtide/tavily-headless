// The answer side of an endpoint: what is running, what went wrong and what came back.
import { ENDPOINTS, applies, controlsOf, describe, isChanged, linkFor, titleOf, withChanges } from "./config.js";
import { button, copyText, el, fill, menu, momentOf, saveFile } from "./dom.js";
import { duration, fileName, summaryOf, toCsv, toJson, toMarkdown, urlsOf } from "./export.js";
import { jsonBlock } from "./json.js";
import { createLive, createReport } from "./report.js";
import { createList } from "./results.js";

const MAX_JSON = 300_000;

/** Addresses and commands inside our own messages. */
const linked = (text) =>
  text.split(/(app\.tavily\.com|python cli\.py web)/).map((part, i) => {
    if (i % 2 === 0) return part;
    return part.startsWith("app") ? el("a", { href: `https://${part}/`, target: "_blank", rel: "noopener noreferrer" }, part) : el("code", {}, part);
  });

/** "Depth: Advanced, Published: In the past week" */
function optionsOf(tab, options) {
  const all = withChanges(tab, options);
  return controlsOf(tab)
    .filter((control) => control.type !== "files" && applies(tab, control, all) && isChanged(control, all))
    .map((control) => {
      if (control.type === "schema") return control.label;
      return control.type === "choice" || control.type === "select" ? `${control.label}: ${describe(control, all)}` : describe(control, all);
    });
}

function chosenByTavily({ auto_parameters: chosen }) {
  if (!chosen) return null;
  const label = (key, value) => controlsOf("search").find((control) => control.key === key).options.find(([v]) => v === value)?.[1];
  const words = [label("topic", chosen.topic), label("depth", chosen.search_depth)].filter(Boolean);
  return words.length ? `Tavily chose ${words.join(" and ")}` : null;
}

/** onStop(), onRetry(), onExample(example), send(tab, urls, options) */
export function createPane(tab, { onStop, onRetry, onExample, send }) {
  const { about, examples, busy } = ENDPOINTS[tab];
  const stop = button("Cancel", onStop);
  const elapsed = el("span", { class: "elapsed", "aria-hidden": "true" });
  const progress = el("div", { class: "progress", hidden: true }, el("span", { class: "pulse", "aria-hidden": "true" }), el("strong", { role: "status" }), elapsed, stop);
  const problem = el("div", { class: "problem", role: "alert", hidden: true });
  const remark = el("p", { class: "remark", hidden: true });
  const body = el("div", { class: "pane-body" });
  const element = el("div", { class: "pane", "data-tab": tab }, progress, problem, remark, body);

  let answer = null;
  let filled = false; // with something better than the examples
  let json = null; // the button, while there is an answer
  let clock, countdown;

  function welcome() {
    body.replaceChildren(
      el("div", { class: "welcome" },
        el("h1", {}, about),
        el("p", {}, "Examples to start from. A click fills in the form and sends nothing."),
        el("ul", { class: "examples" }, examples.map((example) =>
          el("li", {}, el("button", { type: "button", onclick: () => onExample(example) },
            el("span", { class: "example-note" }, example.note),
            el("span", { class: "example-input" }, example.input),
            example.options && el("span", { class: "example-options" }, optionsOf(tab, example.options).join(", ")))))),
      ),
    );
  }

  const title = (input) => el("h1", { class: "asked" }, titleOf(tab, input));

  function render(asJson) {
    const { input, options, files, data, at } = answer;
    const { headline, details } = summaryOf(tab, data);
    const name = titleOf(tab, input);
    const save = (extension, text, type) => saveFile(fileName(tab, name, extension, new Date(at)), text, type);
    json = button("Raw JSON", () => {
      render(!asJson);
      json.focus({ preventScroll: true });
    }, { "aria-pressed": String(asJson) });
    const used = [...optionsOf(tab, options), chosenByTavily(data), files?.length && `Files: ${files.join(", ")}`].filter(Boolean);

    const head = el("header", { class: "answer-head" },
      title(input),
      el("ul", { class: "facts" }, el("li", { class: "headline" }, headline), details.map((fact) => el("li", {}, fact)), el("li", {}, momentOf(at))),
      used.length > 0 && el("p", { class: "used" }, used.join(", ")),
      el("div", { class: "toolbar" },
        json,
        menu("Copy", [
          ["Markdown", () => copyText(toMarkdown(tab, data))],
          ["JSON", () => copyText(toJson(data))],
          ["Addresses", () => copyText(urlsOf(tab, data).join("\n"))],
          ["Link to this request", () => copyText(location.href.replace(/#.*/, "") + linkFor(tab, input, withChanges(tab, options)))],
        ]),
        menu("Save", [
          ["Markdown", () => save("md", toMarkdown(tab, data), "text/markdown")],
          ["JSON", () => save("json", toJson(data), "application/json")],
          ...(tab === "search" || tab === "map" ? [["CSV for Excel", () => save("csv", toCsv(tab, data), "text/csv")]] : []),
          ...(tab === "research" ? [["Print or PDF", () => print()]] : []),
        ]),
      ),
    );
    let view = null;
    try {
      if (!asJson) view = tab === "research" ? createReport(answer) : createList(answer, send);
    } catch (error) {
      console.error(error); // an answer in a new form is still worth its credits
    }
    if (view) return body.replaceChildren(head, view);
    const text = JSON.stringify(data, null, 2);
    fill(body,
      head,
      !asJson && el("p", { class: "remark" }, "This page cannot lay out this answer, so here it is as Tavily sent it."),
      text.length > MAX_JSON && el("p", { class: "remark" }, `Only the first ${MAX_JSON.toLocaleString("en")} of ${text.length.toLocaleString("en")} characters are shown. The saved file has all of them.`),
      jsonBlock(text.slice(0, MAX_JSON)),
    );
  }

  function clear() {
    clearInterval(countdown);
    problem.hidden = remark.hidden = true;
  }

  welcome();
  return {
    element,
    /** A request is on its way since `since`. An earlier answer stays in sight, but steps back. */
    start({ input, at }, stopLabel) {
      clear();
      progress.hidden = false;
      progress.querySelector("strong").textContent = busy;
      stop.textContent = stopLabel;
      const tick = () => {
        const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
        elapsed.textContent = seconds < 60 ? `${seconds} s` : duration(seconds);
      };
      clearInterval(clock);
      clock = setInterval(tick, 1000);
      tick();
      body.classList.add("stale");
      if (!filled) body.replaceChildren(title(input));
    },
    stop() {
      progress.hidden = true;
      clearInterval(clock);
      body.classList.remove("stale");
      if (!filled) welcome();
    },
    /** The live view of a research, in place of an earlier report. */
    live({ input, options }) {
      answer = json = null;
      filled = true;
      const view = createLive(Boolean(options.output_schema));
      body.classList.remove("stale");
      body.replaceChildren(title(input), view.element);
      return view;
    },
    /** { input, options, files, at, data, progress, error } */
    show(next) {
      clear();
      answer = next.data ? next : null;
      json = null;
      filled = true;
      body.classList.remove("stale");
      if (answer) render(false);
      else body.replaceChildren(title(next.input));
      if (next.error) this.complain(next.error);
    },
    complain({ message, retryAfter }) {
      clear();
      const again = button("Try again", onRetry);
      // The button counts the seconds down, so the sentence need not name them.
      const text = retryAfter ? message.replace(/\s*Try again in \d+ seconds$/, "") : message;
      problem.replaceChildren(el("p", {}, linked(text)), again);
      problem.hidden = false;
      if (!retryAfter) return;
      let left = retryAfter;
      const tick = () => {
        again.disabled = left > 0;
        again.textContent = left > 0 ? `Try again in ${left} s` : "Try again";
        if (left-- <= 0) clearInterval(countdown);
      };
      tick();
      countdown = setInterval(tick, 1000);
    },
    remark(...parts) {
      clear();
      remark.replaceChildren(...parts);
      remark.hidden = false;
    },
    isEmpty: () => !filled && progress.hidden,
    toggleJson: () => json?.click(),
  };
}
