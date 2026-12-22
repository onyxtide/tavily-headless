// Search, extract, crawl and map in a real browser. Needs Playwright:
//   npm install --no-save playwright && npx playwright install chromium
//   node --test "tests/browser/*.test.mjs"
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { closeBrowser, onPage, saved, startApp } from "./helpers.mjs";

let app;
before(async () => { app = await startApp(); });
after(async () => { await closeBrowser(); await app.stop(); });

test("Enter runs a search and shows what came back", () =>
  onPage(app, async ({ page, results, form, sent }) => {
    await form.getByLabel("Search the web for").fill("battery pilot lines");
    await page.keyboard.press("Enter");
    await results.getByRole("heading", { level: 1, name: "battery pilot lines" }).waitFor();
    await results.getByText("10 results").waitFor();
    assert.equal(await results.getByRole("article").count(), 10);
    const link = results.getByRole("article").first().getByRole("link").first();
    assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
    assert.equal(await link.getAttribute("target"), "_blank");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.query, "battery pilot lines");
  }));

test("an impatient double click sends one request", () =>
  onPage(app, async ({ results, form, sent }) => {
    await form.getByLabel("Search the web for").fill("slow1");
    await form.getByRole("button", { name: "Search", exact: true }).dblclick();
    await results.getByText("10 results").waitFor();
    assert.equal(sent.length, 1);
  }));

test("a request goes on while another tab is used, and each keeps its own answer", () =>
  onPage(app, async ({ page, results, form, go, run, sent }) => {
    await form.getByLabel("Search the web for").fill("slow2");
    await run("Search");
    await go("Extract");
    assert.equal(await results.getByText("Searching the web").isVisible(), false);
    await form.getByLabel("Pages to read").fill("https://a.example/x\nhttps://b.example/bad");
    await run("Extract");
    await results.getByText("1 page, 1 failed").waitFor();
    await go("Search");
    await results.getByText("10 results").waitFor();
    assert.equal(await form.getByLabel("Search the web for").inputValue(), "slow2");
    await go("Extract");
    await results.getByText("1 page, 1 failed").waitFor();
    assert.equal(sent.length, 2);
    assert.equal(await page.evaluate(() => document.querySelectorAll("[role=alert]:not([hidden])").length), 0);
  }));

test("a cancelled request says so and leaves the form ready", () =>
  onPage(app, async ({ results, form, run }) => {
    await form.getByLabel("Search the web for").fill("slow5");
    await run("Search");
    await results.getByText("Searching the web").waitFor();
    await form.getByRole("button", { name: "Cancel" }).click();
    await results.getByText("Cancelled").waitFor();
    await form.getByLabel("Search the web for").fill("quick one");
    await run("Search");
    await results.getByText("10 results").waitFor();
    assert.equal(await results.getByText("Cancelled").isVisible(), false);
  }));

test("Tavily's refusals are told in plain words", () =>
  onPage(app, async ({ results, form, run }) => {
    const fail = async (query) => {
      await form.getByLabel("Search the web for").fill(query);
      await run("Search");
      const alert = results.getByRole("alert");
      await alert.getByRole("button").first().waitFor();
      return alert;
    };
    let alert = await fail("err401");
    assert.match(await alert.innerText(), /did not accept the API key/);
    alert = await fail("err432");
    assert.match(await alert.innerText(), /exceeds your plan's set usage limit/);
    assert.equal(await alert.getByRole("link", { name: "app.tavily.com" }).getAttribute("href"), "https://app.tavily.com/");
    alert = await fail("err429");
    assert.match(await alert.innerText(), /Too many requests/);
    assert.equal(await alert.getByRole("button", { name: /Try again in \d+ s/ }).isDisabled(), true);
    assert.doesNotMatch(await alert.innerText(), /60 seconds/); // the button counts, the text cannot
    assert.doesNotMatch(await results.innerText(), /Client Error|for url/);
  }));

test("an earlier answer stays when the next request fails", () =>
  onPage(app, async ({ results, form, run }) => {
    await form.getByLabel("Search the web for").fill("first");
    await run("Search");
    await results.getByText("10 results").waitFor();
    await form.getByLabel("Search the web for").fill("err500");
    await run("Search");
    await results.getByRole("alert").getByRole("button", { name: "Try again" }).waitFor();
    assert.equal(await results.getByRole("heading", { level: 1, name: "first" }).isVisible(), true);
  }));

test("a wrong option is explained at its own field", () =>
  onPage(app, async ({ page, form, run }) => {
    await form.getByLabel("Search the web for").fill("x");
    await form.getByText("Sites", { exact: true }).click();
    await form.getByLabel("Search these sites").fill("not a domain");
    await form.getByText("Sites", { exact: true }).click(); // closed again
    await run("Search");
    await form.getByText(/'not' is not a domain/).waitFor();
    const field = form.getByLabel("Search these sites");
    assert.equal(await field.isVisible(), true);
    assert.equal(await field.getAttribute("aria-invalid"), "true");
    assert.equal(await field.evaluate((node) => node === document.activeElement), true);
    await field.fill("a.com");
    assert.equal(await field.getAttribute("aria-invalid"), null);
    await page.getByText(/'not' is not a domain/).waitFor({ state: "hidden" });
  }));

test("an impossible number in a closed group is shown, not swallowed", () =>
  onPage(app, async ({ form, run, sent }) => {
    await form.getByLabel("Search the web for").fill("x");
    await form.getByText("Dates", { exact: true }).click();
    await form.getByLabel("Oldest stored copy, in hours").fill("9999");
    await form.getByText("Dates", { exact: true }).click();
    await run("Search");
    assert.equal(await form.getByLabel("Oldest stored copy, in hours").isVisible(), true);
    assert.equal(sent.length, 0);
  }));

test("options show their price, what was changed, and can be reset", () =>
  onPage(app, async ({ page, form, run, results, sent }) => {
    await form.getByText("1 credit", { exact: true }).waitFor();
    await form.getByLabel("Advanced", { exact: true }).check({ force: true });
    await form.getByText("2 credits", { exact: true }).waitFor();
    await form.getByText("Country and language").click();
    assert.equal(await form.getByLabel("Leave other languages out").isVisible(), false);
    await form.getByLabel("Favour pages in").fill("Greek");
    await form.getByLabel("Leave other languages out").check({ force: true });
    await form.getByLabel("Favour pages from").selectOption("greece");
    await form.locator("summary", { hasText: "Country and language" }).getByText(/Greece/).waitFor();
    await form.getByLabel("News", { exact: true }).check({ force: true });
    assert.equal(await form.getByLabel("Favour pages from").isDisabled(), true);
    await form.getByLabel("Search the web for").fill("x");
    await run("Search");
    await results.getByText("10 results").waitFor();
    const { body } = sent[0];
    assert.deepEqual([body.depth, body.topic, body.language, body.filter_by_language, body.country], ["advanced", "news", "Greek", true, undefined]);
    // They are still there after a reload, and gone after a reset.
    await page.reload();
    assert.equal(await form.getByLabel("News", { exact: true }).isChecked(), true);
    await form.getByRole("button", { name: "Reset options" }).click();
    assert.equal(await form.getByLabel("General", { exact: true }).isChecked(), true);
    assert.equal(await form.getByLabel("Search the web for").inputValue(), "x");
    assert.equal(await form.getByRole("button", { name: "Reset options" }).isVisible(), false);
  }));

test("the full text opens in a reader that nothing in it can break", () =>
  onPage(app, async ({ page, results, form, run }) => {
    await form.getByLabel("Search the web for").fill("evil");
    await run("Search");
    await results.getByRole("article").nth(1).getByRole("button", { name: /Read/ }).click();
    const reader = page.getByRole("dialog");
    await reader.getByText("Pilot lines moved from grams").waitFor();
    assert.equal(await page.evaluate(() => window.__pwned), undefined);
    assert.equal(await reader.locator("form, iframe, script, style, input").count(), 0);
    assert.equal(await reader.locator('a[href^="javascript"]').count(), 0);
    assert.deepEqual(
      await reader.evaluate((node) => [...node.querySelectorAll("*")].flatMap((n) => n.getAttributeNames()).filter((name) => name.startsWith("on"))),
      [],
    );
    assert.match(await reader.locator("pre").first().innerText(), /return a < b and b > 0/);
    assert.ok((await reader.locator("code").allInnerTexts()).includes("a < b && c"));
    assert.equal(await reader.locator("blockquote").count(), 1);
    assert.equal(await reader.getByRole("link", { name: "https://example.org/auto" }).count(), 1);
    assert.equal(await reader.locator("table").count(), 1);
    // To the next page and back, with the keyboard.
    const title = await reader.getByRole("heading").first().innerText();
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction((old) => document.querySelector("dialog[open] h2").innerText !== old, title);
    await page.keyboard.press("ArrowLeft");
    await reader.getByRole("heading", { name: title }).waitFor();
    await page.keyboard.press("Escape");
    await reader.waitFor({ state: "hidden" });
    // Chrome reports the onerror="" of the page while DOMPurify is taking it out.
  }, { expect: [/^Executing inline event handler violates/] }));

test("the passages of a result read as text, whatever Markdown they came in", () =>
  onPage(app, async ({ results, form, run }) => {
    await form.getByLabel("Search the web for").fill("x");
    await run("Search");
    const result = results.getByRole("article").nth(1);
    await result.waitFor();
    assert.deepEqual(await result.getByRole("listitem").allInnerTexts(), [
      "Sulfide electrolytes left the lab",
      "Dry coating cut solvent use, as the table shows",
      "a < b for every Cell<oxide>",
    ]);
    const text = await result.innerText();
    assert.match(text, /Cost per kWh: 210 dollars\nLithium-ion: 105 dollars/);
    assert.doesNotMatch(text, /[#*`\]¶]/);
    assert.equal(await result.getByRole("link", { name: "the table" }).getAttribute("href"), "https://www.gridreport.example/table");
    assert.deepEqual(await result.locator("code").allInnerTexts(), ["a < b", "make", "cells --all <oxide>"]); // cut off by Tavily
    // The title is told once, the titles stay the only headings, and a passage brings no pictures.
    assert.equal(text.match(/A long headline about batteries/g).length, 1);
    assert.equal(await result.getByRole("heading").count(), 1);
    assert.equal(await result.locator(".passage").locator("img, a:empty, p:empty").count(), 0);
  }));

test("a table in a passage stays a table, after a gap and without its head too", () =>
  onPage(app, async ({ results, form, run }) => {
    await form.getByLabel("Search the web for").fill("x");
    await run("Search");
    const [split, headless] = [2, 3].map((i) => results.getByRole("article").nth(i));
    await split.waitFor();
    assert.equal(await split.getByRole("table").count(), 1);
    assert.deepEqual(await split.getByRole("columnheader").allInnerTexts(), ["Maker", "Chemistry", "Wh/kg"]);
    const rows = await split.getByRole("row").allInnerTexts();
    assert.deepEqual(rows.slice(6, 9).map((row) => row.trim()), ["Zeta Storage\tsulfide\t405", "…", "Alpha Cells Asia\toxide\t365"]);
    assert.deepEqual((await headless.getByRole("row").allInnerTexts()), ["17\tΑυστρία\t9.107.266", "18\tΕλβετία\t9.007.798"]);
    assert.doesNotMatch(await headless.innerText(), /---/);
  }));

test("a long result is cut short until someone wants to read it", () =>
  onPage(app, async ({ page, results, form, run }) => {
    await form.getByLabel("Search the web for").fill("x");
    await run("Search");
    const long = results.getByRole("article").nth(2);
    const more = long.getByRole("button", { name: "Show more" });
    await more.waitFor();
    assert.equal(await results.getByRole("article").first().getByRole("button", { name: "Show more" }).count(), 0);
    const last = long.getByRole("cell", { name: "Zeta Storage Asia" });
    const inSight = () => last.evaluate((node) => node.getBoundingClientRect().bottom <= node.closest(".passages").getBoundingClientRect().bottom + 1);
    assert.equal(await inSight(), false);
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    await more.click();
    assert.equal(await inSight(), true);
    await long.getByRole("button", { name: "Show less" }).click();
    assert.equal(await inSight(), false);
    // On paper nothing can be opened, so everything is.
    await page.emulateMedia({ media: "print" });
    assert.equal(await inSight(), true);
  }));

test("pictures come with a caption, and without the pixels that count visitors", () =>
  onPage(app, async ({ results, form, run }) => {
    await form.getByLabel("Search the web for").fill("x");
    await form.getByText("Page content", { exact: true }).click();
    await form.getByLabel("Images", { exact: true }).check({ force: true });
    await form.getByLabel("Describe the images").check({ force: true });
    await run("Search");
    const strip = results.getByRole("list", { name: "Images" });
    await strip.first().getByRole("link", { name: "Chart 0", exact: true }).waitFor(); // not said twice
    const own = results.getByRole("article").first().getByRole("list", { name: "Images" });
    await own.locator("li").nth(1).waitFor({ state: "detached" });
    assert.equal(await own.locator("img").count(), 1);
  }));

test("a crawled page is introduced by its heading and first words, not by its menu", () =>
  onPage(app, async ({ results, form, go, run }) => {
    await go("Crawl");
    await form.getByLabel("Start from").fill("https://a.example");
    await run("Crawl");
    const row = results.getByRole("article").nth(1);
    await row.getByRole("link", { name: "Solid-state batteries in 2026" }).waitFor();
    assert.match(await row.locator(".preview").innerText(), /^Pilot lines moved from grams/);
    const names = results.getByRole("article").nth(2);
    await names.getByRole("link", { name: "Set raw_content to text" }).waitFor();
    assert.equal(await names.locator(".preview").innerText(), "Then it is 2 * 3 times smaller.");
  }));

test("a page that is laid out with tables reads as text", () =>
  onPage(app, async ({ page, results, form, go, run }) => {
    await go("Extract");
    await form.getByLabel("Pages to read").fill("https://a.example/layout\nhttps://b.example/layout");
    await run("Extract");
    const row = results.getByRole("article").first();
    await row.getByText("59 words").waitFor(); // the | and --- are none
    assert.match(await row.locator(".preview").innerText(), /^Solid-state batteries Lesson 30 In this lesson/);
    await row.getByRole("button", { name: "Read the full text" }).click();
    const reader = page.getByRole("dialog");
    assert.deepEqual(await reader.getByRole("row").allInnerTexts(), ["Maker\t2025\t2026", "Alpha Cells\t-\t410", "Beta Energy\t-\t365"]);
    assert.match(await reader.innerText(), /Solid-state batteries\n+Lesson 30\n+In this lesson[^]*\n+Working in class/);
    assert.equal(await reader.getByRole("link", { name: "Print the maps" }).getAttribute("href"), "https://a.example/maps");
  }));

test("a page that is too odd for the parser is shown as it came, and spoils nothing else", () =>
  onPage(app, async ({ page, results, form, go, run }) => {
    await go("Extract");
    await form.getByLabel("Pages to read").fill("https://a.example/nested\nhttps://b.example/nested");
    await run("Extract");
    await results.getByRole("article").nth(1).waitFor();
    await results.getByRole("article").first().getByRole("button", { name: "Read the full text" }).click();
    await page.getByRole("dialog").getByText("At the bottom").waitFor();
  }));

test("results can be filtered and sorted", () =>
  onPage(app, async ({ results, form, run }) => {
    await form.getByLabel("Search the web for").fill("x");
    await run("Search");
    const first = results.getByRole("article").first();
    await first.waitFor();
    const top = await first.innerText();
    await results.getByLabel("Sort").selectOption({ label: "Newest first" });
    assert.notEqual(await first.innerText(), top);
    await results.getByLabel("Filter").fill("μπαταριων"); // without the accent
    assert.equal(await results.getByRole("article").count(), 2);
    await results.getByLabel("Filter").fill("zzz");
    await results.getByText("Nothing here matches").waitFor();
    await results.getByLabel("Filter").fill("");
    assert.equal(await results.getByRole("article").count(), 10);
  }));

test("answers can be copied and saved", () =>
  onPage(app, async ({ page, results, form, run }) => {
    await form.getByLabel("Search the web for").fill("Battery prices");
    await run("Search");
    const pick = async (menu, item) => {
      await results.getByRole("button", { name: menu, exact: true }).click();
      await page.getByRole("button", { name: item, exact: true }).click();
    };
    const day = new Date().toLocaleDateString("sv");
    const markdown = await saved(page, () => pick("Save", "Markdown"));
    assert.equal(markdown.name, `search battery-prices ${day}.md`);
    assert.match(markdown.text, /^# Battery prices\n/);
    const csv = await saved(page, () => pick("Save", "CSV for Excel"));
    assert.equal(csv.text.trim().split("\r\n").length, 11);
    const json = await saved(page, () => pick("Save", "JSON"));
    assert.equal(JSON.parse(json.text).results.length, 10);
    // Twice in a row: the labels must not get stuck.
    for (let i = 0; i < 2; i++) await pick("Copy", "Addresses");
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(clipboard.trim().split("\n").length, 10);
    await page.getByRole("status").getByText("Copied").first().waitFor();
    assert.equal(await results.getByRole("button", { name: "Copy", exact: true }).count(), 1);
    await pick("Copy", "Link to this request");
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /#\/search\?input=Battery\+prices$/);
  }));

test("a menu stays with its button while the page scrolls", () =>
  onPage(app, async ({ page, results, form, run }) => {
    await form.getByLabel("Search the web for").fill("x");
    await run("Search");
    const opener = results.getByRole("button", { name: "Copy", exact: true });
    await opener.click();
    const item = page.getByRole("button", { name: "Addresses", exact: true });
    const distance = async () => (await item.boundingBox()).y - (await opener.boundingBox()).y;
    const before = await distance();
    await page.mouse.move(800, 600);
    await page.mouse.wheel(0, 60);
    await page.waitForFunction(() => scrollY >= 60);
    await page.waitForTimeout(100);
    assert.ok(Math.abs((await distance()) - before) < 2);
    await page.keyboard.press("Escape");
    await item.waitFor({ state: "hidden" });
  }));

test("the JSON view is exactly what Tavily sent", () =>
  onPage(app, async ({ page, results, form, run }) => {
    await form.getByLabel("Search the web for").fill("x");
    const [response] = await Promise.all([page.waitForResponse("**/api/search"), run("Search")]);
    await results.getByRole("button", { name: "Raw JSON" }).click();
    const shown = JSON.parse(await results.locator("pre").innerText());
    assert.deepEqual(shown, await response.json());
    // Names and numbers have a colour of their own.
    const coloured = await page.evaluate(() => ["name", "value"].map((kind) => CSS.highlights.get(`json-${kind}`)?.size > 0));
    assert.deepEqual(coloured, [true, true]);
    await results.getByRole("button", { name: "Raw JSON" }).click();
    assert.equal(await results.getByRole("article").count(), 10);
  }));

test("links that a map found go to Extract and Crawl", () =>
  onPage(app, async ({ page, results, form, go, run }) => {
    await go("Map");
    await form.getByLabel("Start from").fill("docs.example.com");
    await run("Map");
    await results.getByText("40 links").waitFor();
    await results.getByRole("checkbox", { name: /docs\/intro/ }).check();
    await page.getByRole("button", { name: "Crawl it" }).waitFor();
    await results.getByRole("checkbox", { name: /blog\/2026\/launch/ }).check();
    await results.getByText("2 selected").waitFor();
    assert.equal(await page.getByRole("button", { name: "Crawl it" }).count(), 0);
    await page.getByRole("button", { name: "Extract these" }).click();
    assert.equal(
      await form.getByLabel("Pages to read").inputValue(),
      "https://docs.example.com/docs/intro\nhttps://docs.example.com/blog/2026/launch",
    );
    assert.match(page.url(), /#\/extract$/);
  }));

test("no results is an answer too", () =>
  onPage(app, async ({ results, form, run }) => {
    await form.getByLabel("Search the web for").fill("noresults");
    await run("Search");
    await results.getByText("No results", { exact: true }).waitFor();
    assert.equal(await results.getByRole("alert").count(), 0);
  }));

test("an answer in an unexpected form is shown as it came", () =>
  onPage(app, async ({ page, results, form, run }) => {
    await form.getByLabel("Search the web for").fill("strange");
    await run("Search");
    await results.getByText("This page cannot lay out this answer").waitFor();
    assert.deepEqual(JSON.parse(await results.locator("pre").innerText()).results, [null]);
    const json = await saved(page, async () => {
      await results.getByRole("button", { name: "Save", exact: true }).click();
      await page.getByRole("button", { name: "JSON", exact: true }).click();
    });
    assert.deepEqual(JSON.parse(json.text).results, [null]);
  }, { expect: [/^TypeError/] }));

test("a stopped server is named as the problem", async () => {
  const own = await startApp();
  await onPage(own, async ({ results, form, run }) => {
    await own.stop();
    await form.getByLabel("Search the web for").fill("x");
    await run("Search");
    await results.getByRole("alert").getByText("python cli.py web").waitFor();
  });
});

test("a server with an access code asks for it once", async () => {
  const own = await startApp({ ACCESS_CODE: "κωδικός 1" });
  try {
    await onPage(own, async ({ page, results, form, run }) => {
      await form.getByLabel("Search the web for").fill("x");
      await run("Search");
      const dialog = page.getByRole("dialog", { name: "Access code" });
      await dialog.getByLabel("Access code").fill("wrong");
      await page.keyboard.press("Enter");
      await dialog.getByText("That code is not right").waitFor();
      await dialog.getByLabel("Access code").fill("κωδικός 1");
      await page.keyboard.press("Enter");
      await results.getByText("10 results").waitFor();
      await page.reload();
      await run("Search");
      await results.getByText("10 results").waitFor();
    });
  } finally {
    await own.stop();
  }
});
