// One endpoint: its form, its answer, and the request between them. Every tab lives on
// its own, so a request goes on while another tab is in use.
import { ENDPOINTS, buildBody, changesOf, withChanges } from "./config.js";
import { call } from "./api.js";
import { announce, button } from "./dom.js";
import { summaryOf } from "./export.js";
import { createForm } from "./form.js";
import { createPane } from "./pane.js";
import { answerOf, saveRun } from "./storage.js";

const WATCH_SECONDS = 1.5;
const AWAY_SECONDS = 5; // while the page is in the background or the server does not answer
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

const pause = (seconds, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, seconds * 1000);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });

/**
 * send(tab, urls, options) fills in the form of another endpoint.
 * onState(state) hears "running", "done", "failed" or "idle", and onFinish(run) of every answer.
 */
export function createTab(tab, { send, onState, onFinish }) {
  const isResearch = tab === "research";
  const stopLabel = isResearch ? "Stop watching" : "Cancel";
  let current = null; // the AbortController of what is running

  const form = createForm(tab, { onRun: run, onStop: () => current?.abort("by the person") });
  const pane = createPane(tab, {
    send,
    onStop: () => current?.abort("by the person"),
    onRetry: () => form.submit(),
    onExample: (example) => {
      form.fill({ input: example.input, options: withChanges(tab, example.options || {}) });
      form.focusRun();
    },
  });

  /** Does `work(signal)` with everything around it that shows it is running. */
  async function during(run, work) {
    const controller = (current = new AbortController());
    const { signal } = controller;
    form.busy(stopLabel);
    pane.start(run, stopLabel);
    onState("running");
    let state = "idle";
    let after = () => {};
    try {
      state = await work(signal);
    } catch (error) {
      if (signal.reason === "replaced") return;
      if (signal.aborted) after = () => pane.remark(...stoppedText(run));
      else if (error.code === "invalid") after = () => form.explain(error.message);
      else {
        state = "failed";
        after = () => pane.complain(error);
      }
    }
    current = null;
    form.busy(null);
    pane.stop();
    after();
    onState(state);
  }

  function stoppedText(run) {
    if (run.status !== "running") return ["Cancelled. Tavily may still count its credits."];
    return ["The research goes on without you, and its report will be in the history. ", button("Watch again", () => watch(run), { class: "text-button" })];
  }

  function run({ input, options }) {
    let body;
    try {
      body = buildBody(tab, input, options);
    } catch (error) {
      return form.explain(error.message);
    }
    const run = {
      id: newId(), tab, input: input.trim(), options: changesOf(tab, options),
      files: options.files?.map(({ name }) => name), at: Date.now(),
    };
    return during(run, async (signal) => {
      if (!isResearch) return finish(run, { data: await call(`/api/${tab}`, { body, signal }) });
      const { request_id: id } = await call("/api/research", { body, signal });
      Object.assign(run, { id, status: "running", headline: "Running", details: [] });
      saveRun(run);
      return follow(run, signal);
    });
  }

  function finish(run, answer) {
    const summary = answer.data ? summaryOf(tab, answer.data) : { headline: "Failed", details: [] };
    Object.assign(run, summary, { status: answer.error ? "failed" : "done" });
    saveRun(run, answer);
    pane.show({ ...run, ...answer });
    onFinish(answer);
    announce([ENDPOINTS[tab].label, summary.headline, ...summary.details].join(", "));
    return answer.error ? "failed" : "done";
  }

  /** Follows a research until its end. The server does the work, so this can start over at any time. */
  async function follow(run, signal) {
    const live = pane.live(run);
    while (true) {
      let task;
      try {
        task = await call(`/api/research?${new URLSearchParams({ id: run.id, tavily_id: run.tavily_id || "" })}`, { signal });
      } catch (error) {
        if (signal.aborted) throw error;
        if (["no_server", "timeout", "internal", "offline"].includes(error.code)) {
          live.trouble(`${error.message}. The page keeps trying.`);
          await pause(AWAY_SECONDS, signal);
          continue;
        }
        return finish(run, { error: { message: error.message } });
      }
      live.trouble("");
      if (task.tavily_id && task.tavily_id !== run.tavily_id) {
        run.tavily_id = task.tavily_id;
        saveRun(run);
      }
      const { status, progress, result, partial } = task;
      if (status === "completed") return finish(run, { data: result, progress });
      if (status === "failed") {
        const message = partial ? `${task.error.replace(/[.\s]+$/, "")}. What was written until then is below` : task.error;
        return finish(run, { data: partial && { ...partial, unfinished: true }, progress, error: { message } });
      }
      live.update(task);
      await pause(document.hidden ? AWAY_SECONDS : WATCH_SECONDS, signal);
    }
  }

  const watch = (run) => during(run, (signal) => follow(run, signal));

  return {
    form, pane,
    /** Puts an earlier run back on the screen. A research that was not finished is followed again. */
    async show(run) {
      const watched = isResearch ? current : null;
      watched?.abort("replaced"); // that report goes on to the history by itself
      if (run.status === "running") return watch(run);
      const answer = (await answerOf(run.id)) || { error: { message: "This answer is no longer in the browser" } };
      if (watched) {
        current = null;
        form.busy(null);
        pane.stop();
        onState("idle");
      }
      pane.show({ ...run, ...answer });
    },
  };
}
