// Talks to our own server, and turns whatever goes wrong into a sentence that helps.
import { $, openDialog, store } from "./dom.js";

const HERE = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

export class ApiError extends Error {
  constructor({ code, error, retry_after: retryAfter }) {
    super(error);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

function notJson(status) {
  // Firebase Hosting cuts a request after 60 seconds and answers with a page of its own.
  if (status === 502 || status === 503 || status === 504) {
    return {
      code: "timeout",
      error: "This took longer than the hosted page can wait. Ask for less at once, or run the page on your own computer with python cli.py web",
    };
  }
  return { code: "internal", error: `The server gave an answer that this page cannot read (status ${status})` };
}

const NO_SERVER = {
  code: "no_server",
  error: HERE
    ? "The server behind this page is not running. Start it with python cli.py web"
    : "The server cannot be reached. Check the internet connection and try again",
};

/** GET, or POST when there is a body. Throws an ApiError, or an AbortError when `signal` says stop. */
export async function call(path, { body, signal } = {}) {
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  const code = store.get("tvh.access");
  if (code) headers["X-Access-Code"] = encodeURIComponent(code); // headers are ASCII only
  let response, text;
  try {
    response = await fetch(path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body), signal });
    text = await response.text();
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(NO_SERVER);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ApiError(notJson(response.status));
  }
  if (response.ok) return data;
  if (data.code === "access_code" && (await askForCode(Boolean(code)))) return call(path, { body, signal });
  throw new ApiError(data);
}

let asking;
/** Resolves to true once a code was entered, and to false when the person gives up. */
function askForCode(wasWrong) {
  asking ||= new Promise((resolve) => {
    const dialog = $("#access");
    const input = $("#access-code");
    const problem = $("#access-problem");
    problem.hidden = !wasWrong;
    problem.textContent = wasWrong ? "That code is not right" : "";
    input.value = "";
    let entered = false;
    $("form", dialog).onsubmit = (event) => {
      event.preventDefault();
      entered = true;
      store.set("tvh.access", input.value);
      dialog.close();
    };
    dialog.addEventListener("close", () => {
      asking = undefined;
      resolve(entered);
    }, { once: true });
    openDialog(dialog);
    input.focus();
  });
  return asking;
}
