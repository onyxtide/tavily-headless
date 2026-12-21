// Research in a real browser: live progress, failures, reloads and the history.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { closeBrowser, onPage, saved, startApp } from "./helpers.mjs";

let app;
before(async () => { app = await startApp(); });
after(async () => { await closeBrowser(); await app.stop(); });

const RESEARCH = { hash: "#/research" };
const ask = async ({ form, run }, question) => {
  await form.getByLabel("Question").fill(question);
  await run("Start research");
};

// Most of the time these wait for the fake agent, so they run side by side.
describe("research", { concurrency: true }, () => {
  test("research shows its steps while it runs and a report with working citations at the end", () =>
    onPage(app, async (on) => {
      const { page, results, sent } = on;
      await ask(on, "Where do solid-state batteries stand?");
      await results.getByText("solid state battery pilot line 2026").waitFor();
      await results.getByText("Alpha Cells opens pilot line").first().waitFor();
      await results.getByRole("heading", { name: "Draft" }).waitFor({ timeout: 20000 });
      await results.getByText("5 sources", { exact: true }).waitFor({ timeout: 20000 });
      assert.equal(sent.length, 1);

      const report = results.getByRole("article");
      // [1] to [5] are sources. `list[0]` and list[0] are not.
      const cited = await report.getByRole("button", { name: /^Source \d/ }).allInnerTexts();
      assert.deepEqual([...new Set(cited)].sort(), ["[1]", "[2]", "[3]", "[4]", "[5]"]);
      assert.match(await report.innerText(), /see list\[0\] and list\[0\] in the appendix/);
      assert.match(await report.locator("pre").innerText(), /if cost < 100 && volume > 10: buy\(\)/);

      await report.getByRole("button", { name: /^Source 3/ }).first().click();
      const link = report.getByRole("link", { name: /Battery cost tracker 2026/ });
      assert.equal(await link.getAttribute("href"), "https://www.labnotes.example/articles/solid-state-3");
      await page.keyboard.press("Escape");
      await link.waitFor({ state: "hidden" });

      await results.getByRole("navigation", { name: "Contents" }).getByRole("button", { name: "Cost outlook" }).click();
      assert.ok(await results.getByRole("heading", { name: "Cost outlook" }).isVisible());

      const file = await saved(page, async () => {
        await results.getByRole("button", { name: "Save", exact: true }).click();
        await page.getByRole("button", { name: "Markdown", exact: true }).click();
      });
      assert.match(file.name, /^research where-do-solid-state-batteries-stand .*\.md$/);
      assert.match(file.text, /## Sources\n\n1\. \[Alpha Cells opens pilot line\]/);
    }, RESEARCH));

  test("a research that fails half way is not passed off as finished", () =>
    onPage(app, async (on) => {
      const { page, results } = on;
      await ask(on, "quick streamerror");
      await results.getByRole("alert").getByText(/error occurred while streaming.*\. What was written until then is below/).waitFor({ timeout: 20000 });
      await results.getByText("Unfinished report").waitFor();
      await results.getByText("Pilot production started at three makers").waitFor();
      const file = await saved(page, async () => {
        await results.getByRole("button", { name: "Save", exact: true }).click();
        await page.getByRole("button", { name: "Markdown", exact: true }).click();
      });
      assert.match(file.text, /^> This report was not finished/);
    }, RESEARCH));

  test("a broken connection does not lose the report", () =>
    onPage(app, async (on) => {
      await ask(on, "quick drop");
      await on.results.getByText("5 sources", { exact: true }).waitFor({ timeout: 20000 });
      assert.equal(await on.results.getByRole("alert").count(), 0);
    }, RESEARCH));

  test("when the live view ends before the research does, the page says how it goes on", () =>
    onPage(app, async (on) => {
      await ask(on, "quick drop");
      await on.results.getByText(/live view has ended/).waitFor();
      await on.results.getByText("5 sources", { exact: true }).waitFor({ timeout: 20000 });
      assert.equal(await on.results.getByText(/live view has ended/).count(), 0);
    }, RESEARCH));

  test("a reload keeps watching the same research", () =>
    onPage(app, async (on) => {
      const { page, results, sent } = on;
      await ask(on, "A question that survives a reload");
      await results.getByText("solid state battery pilot line 2026").waitFor();
      await page.reload();
      await results.getByText("solid state battery pilot line 2026").waitFor();
      await results.getByText("5 sources", { exact: true }).waitFor({ timeout: 20000 });
      await results.getByRole("heading", { level: 1, name: "A question that survives a reload" }).waitFor();
      assert.equal(sent.length, 1);
    }, RESEARCH));

  test("watching can stop at any moment, and the report waits in the history", () =>
    onPage(app, async (on) => {
      const { page, results, form } = on;
      await ask(on, "Stop watching this one");
      await results.getByText("Planning").first().waitFor();
      await form.getByRole("button", { name: "Stop watching" }).click();
      await results.getByText(/goes on without you/).waitFor();
      assert.equal(await form.getByRole("button", { name: "Start research" }).isEnabled(), true);
      await page.getByRole("button", { name: "History" }).click();
      const history = page.getByRole("dialog", { name: "History" });
      await history.getByRole("button", { name: /^Stop watching this one/ }).click();
      await results.getByText("5 sources", { exact: true }).waitFor({ timeout: 20000 });
    }, RESEARCH));

  test("other tabs work while a research runs, and the finished report announces itself", () =>
    onPage(app, async (on) => {
      const { page, results, form, go, run } = on;
      await ask(on, "Running in the background");
      await results.getByText("Planning").first().waitFor();
      await go("Search");
      await form.getByLabel("Search the web for").fill("x");
      await run("Search");
      await results.getByText("10 results").waitFor();
      await page.getByRole("navigation", { name: "Endpoints" }).getByRole("link", { name: "Research ready" }).waitFor({ timeout: 25000 });
      assert.equal(await results.getByText("10 results").isVisible(), true);
      await go("Research");
      await results.getByText("5 sources", { exact: true }).waitFor();
    }, RESEARCH));

  test("the draft follows the newest words until someone scrolls up to read", () =>
    onPage(app, async (on) => {
      const { page, results } = on;
      await ask(on, "A draft to follow");
      const draft = results.getByRole("group", { name: "Draft" });
      const left = () => draft.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop);
      const overflows = (by) => page.waitForFunction((by) => {
        const node = document.querySelector("[aria-label=Draft]");
        return node && node.scrollHeight - node.clientHeight > by;
      }, by, { timeout: 20000 });
      await overflows(0);
      assert.ok((await left()) < 2, "it follows");
      await draft.evaluate((node) => (node.scrollTop = 0));
      const height = await draft.evaluate((node) => node.scrollHeight);
      await page.waitForFunction((old) => document.querySelector("[aria-label=Draft]")?.scrollHeight > old, height);
      assert.equal(await draft.evaluate((node) => node.scrollTop), 0, "it stays");
    }, { ...RESEARCH, viewport: { width: 1280, height: 500 } }));

  test("a structured answer is laid out by its fields", () =>
    onPage(app, async (on) => {
      const { results, form } = on;
      await form.getByText("Fields instead of a report").first().click();
      await form.getByRole("button", { name: "Insert an example" }).click();
      await ask(on, "quick structured linger");
      const draft = results.getByRole("group", { name: "Draft" });
      await draft.waitFor({ timeout: 20000 });
      assert.equal(JSON.parse(await draft.locator("pre").innerText()).company, "Alpha Cells");
      await results.getByText("Answer in fields").waitFor({ timeout: 20000 });
      await results.getByText("JSON schema", { exact: true }).waitFor();
      const answer = results.getByRole("article");
      assert.match(await answer.innerText(), /Alpha Cells/);
      assert.match(await answer.innerText(), /operating income/i);
      assert.equal(await answer.locator("table").count(), 2);
      assert.doesNotMatch(await answer.innerText(), /\[object Object\]/);
    }, RESEARCH));

  test("files go along with the question, and unusable ones are refused at once", () =>
    onPage(app, async (on) => {
      const { form, sent } = on;
      await form.getByText("Your files").click();
      const picker = form.getByLabel("Text to use as well");
      await picker.setInputFiles([
        { name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("Σημειώσεις") },
        { name: "photo.png", mimeType: "image/png", buffer: Buffer.from("x") },
      ]);
      await form.getByText(/photo\.png.*\.txt, \.md or \.json/).waitFor();
      await form.getByRole("listitem").getByText("notes.md").waitFor();
      await ask(on, "quick files");
      await on.results.getByText("5 sources", { exact: true }).waitFor({ timeout: 20000 });
      const [file] = sent[0].body.files;
      assert.equal(file.name, "notes.md");
      assert.equal(Buffer.from(file.data, "base64").toString("utf8"), "Σημειώσεις");
      await form.getByRole("button", { name: "Remove notes.md" }).click();
      assert.equal(await form.getByRole("listitem").count(), 0);
    }, RESEARCH));
});
