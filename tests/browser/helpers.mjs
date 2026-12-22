// Starts the page against the fake Tavily API and opens it in a browser.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

// require, because import does not look at NODE_PATH, where a global Playwright lives.
const { chromium } = createRequire(import.meta.url)("playwright");
const FAKE_APP = fileURLToPath(new URL("../fake_app.py", import.meta.url));

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** { url, stop } of a new local server. */
export async function startApp(env = {}) {
  const port = await freePort();
  const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  const child = spawn(python, [FAKE_APP, String(port)], { env: { ...process.env, ...env }, stdio: ["ignore", "ignore", "pipe"] });
  let trouble = "";
  child.stderr.on("data", (text) => (trouble += text));
  const url = `http://127.0.0.1:${port}/`;
  const stop = () => new Promise((resolve) => (child.exitCode === null ? child.once("exit", resolve) && child.kill() : resolve()));
  for (let tries = 0; tries < 100; tries++) {
    if (await fetch(url).then((r) => r.ok, () => false)) return { url, stop };
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await stop();
  throw new Error(`The app did not start. ${trouble}`);
}

let browser; // the promise of it, because tests that run side by side share one
export async function closeBrowser() {
  await (await browser)?.close();
  browser = undefined;
}

/**
 * Opens the page in a browser profile of its own and hands `use` its parts.
 * Fails when the page logged an error that the test did not expect.
 */
export async function onPage(app, use, { viewport = { width: 1280, height: 900 }, hash = "", expect = [] } = {}) {
  browser ||= chromium.launch();
  const context = await (await browser).newContext({ viewport, acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    // Chrome itself logs every answer with an error status.
    if (message.type() === "error" && !/^Failed to load resource/.test(message.text())) errors.push(message.text());
  });
  const sent = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST") sent.push({ path, body: request.postDataJSON() });
  });
  try {
    await page.goto(app.url + hash);
    // Every tab keeps its form and its answer in the page. These are the ones in sight.
    const results = page.getByRole("region", { name: "Results" }).locator(".pane:not([hidden])");
    const form = page.getByRole("region", { name: "Request" }).locator("form:not([hidden])");
    const go = async (name) => {
      await page.getByRole("navigation", { name: "Endpoints" }).getByRole("link", { name: new RegExp(`^${name}`) }).click();
      await form.and(page.locator(`[data-tab="${name.toLowerCase()}"]`)).waitFor();
    };
    const run = (name) => form.getByRole("button", { name, exact: true }).click();
    await use({ page, results, form, go, run, sent });
    const unexpected = errors.filter((text) => !expect.some((pattern) => pattern.test(text)));
    if (unexpected.length) throw new Error(`The page logged: ${unexpected.join("\n")}`);
  } finally {
    await context.close();
  }
}

/** The text of the file that `action` makes the page save, and its name. */
export async function saved(page, action) {
  const [download] = await Promise.all([page.waitForEvent("download"), action()]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  return { name: download.suggestedFilename(), text: Buffer.concat(chunks).toString("utf8") };
}
