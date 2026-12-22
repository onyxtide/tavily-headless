// Around the requests: links, history, keyboard, small screens and themes.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { closeBrowser, onPage, startApp } from "./helpers.mjs";

let app;
before(async () => { app = await startApp(); });
after(async () => { await closeBrowser(); await app.stop(); });

test("a link fills in the form but spends nothing", () =>
  onPage(app, async ({ form, sent, page }) => {
    assert.equal(await form.getByLabel("Search the web for").inputValue(), "μπαταρίες");
    assert.equal(await form.getByLabel("News", { exact: true }).isChecked(), true);
    assert.equal(sent.length, 0);
    assert.match(page.url(), /#\/search$/);
  }, { hash: "#/search?input=%CE%BC%CF%80%CE%B1%CF%84%CE%B1%CF%81%CE%AF%CE%B5%CF%82&topic=news" }));

test("an example fills in the form but spends nothing", () =>
  onPage(app, async ({ results, form, sent }) => {
    await results.getByText("Topic: News, Published: In the past week").waitFor(); // what else it fills in
    await results.getByRole("button", { name: /News from the past week/ }).click();
    assert.equal(await form.getByLabel("Search the web for").inputValue(), "European Central Bank interest rates");
    assert.equal(await form.getByLabel("News", { exact: true }).isChecked(), true);
    assert.equal(sent.length, 0);
  }));

test("the last answer of each tab is back after a reload, without a new request", () =>
  onPage(app, async ({ page, results, form, go, run, sent }) => {
    await form.getByLabel("Search the web for").fill("kept");
    await run("Search");
    await results.getByText("10 results").waitFor();
    await go("Map");
    await form.getByLabel("Start from").fill("https://a.example");
    await run("Map");
    await results.getByText("40 links").waitFor();
    await page.reload();
    await results.getByText("40 links").waitFor();
    await go("Search");
    await results.getByText("10 results").waitFor();
    assert.equal(await form.getByLabel("Search the web for").inputValue(), "kept");
    assert.equal(sent.length, 2);
  }));

test("the history brings back an answer together with its request", () =>
  onPage(app, async ({ page, results, form, run }) => {
    const search = async (query) => {
      await form.getByLabel("Search the web for").fill(query);
      await run("Search");
      await results.getByRole("heading", { level: 1, name: query }).waitFor();
    };
    await form.getByLabel("Fast", { exact: true }).check({ force: true });
    await search("the older one");
    await form.getByLabel("Basic", { exact: true }).check({ force: true });
    await search("the newer one");

    const history = page.getByRole("dialog", { name: "History" });
    await page.getByRole("button", { name: "History" }).click();
    await history.waitFor();
    assert.equal(await history.getByRole("listitem").count(), 2);
    await history.getByRole("button", { name: /the older one/ }).first().click();
    await results.getByRole("heading", { level: 1, name: "the older one" }).waitFor();
    assert.equal(await form.getByLabel("Search the web for").inputValue(), "the older one");
    assert.equal(await form.getByLabel("Fast", { exact: true }).isChecked(), true);

    await page.getByRole("button", { name: "History" }).click();
    await history.getByLabel("Find").fill("newer");
    assert.equal(await history.getByRole("listitem").count(), 1);
    await history.getByRole("button", { name: "Delete the newer one" }).click();
    await history.getByLabel("Find").fill("");
    assert.equal(await history.getByRole("listitem").count(), 1);
    await history.getByRole("button", { name: "Delete all" }).click();
    await history.getByRole("button", { name: "Yes, delete all" }).click();
    await history.getByText("Nothing here yet").waitFor();
  }));

test("the keyboard reaches everything, also with a Greek layout", () =>
  onPage(app, async ({ page, form, results, run }) => {
    const active = () => page.evaluate(() => document.activeElement.id);
    await page.keyboard.press("2");
    assert.equal(await form.getByLabel("Pages to read").isVisible(), true);
    await page.keyboard.press("1");
    await page.keyboard.press("/");
    assert.equal(await active(), "search-input");
    await page.keyboard.type("21/12?"); // in a field these are just characters
    assert.equal(await form.getByLabel("Search the web for").inputValue(), "21/12?");
    await page.keyboard.press("Control+Enter");
    await results.getByText("10 results").waitFor();
    await form.getByLabel("Search the web for").blur();
    await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ρ", code: "KeyR", bubbles: true })));
    assert.equal(await results.locator("pre").count(), 1);
    await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "r", code: "KeyR", ctrlKey: true, bubbles: true })));
    assert.equal(await results.locator("pre").count(), 1); // Ctrl+R belongs to the browser
    await page.keyboard.press("r");
    assert.equal(await results.locator("pre").count(), 0);
    await page.keyboard.press("?");
    await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor();
    await page.keyboard.press("3");
    assert.equal(await form.getByLabel("Search the web for").isVisible(), true);
    await page.keyboard.press("Escape");
    await page.keyboard.press("h");
    await page.getByRole("dialog", { name: "History" }).waitFor();
  }));

const distanceFromHeader = async (page, results) => {
  await page.waitForTimeout(150); // the browser may still correct the position
  const { bottom } = await page.locator("header.bar").evaluate((node) => node.getBoundingClientRect());
  return Math.abs((await results.boundingBox()).y - bottom);
};

test("on a phone the answer comes into view by itself", () =>
  onPage(app, async ({ page, results, form, run }) => {
    await form.getByLabel("Search the web for").fill("solid-state batteries");
    await run("Search");
    await results.getByText("10 results").waitFor();
    assert.ok((await distanceFromHeader(page, results)) <= 2, "after a run");
    await page.evaluate(() => scrollTo(0, 0));
    await page.getByRole("button", { name: "History" }).click();
    await page.getByRole("dialog", { name: "History" }).getByRole("button", { name: /^solid-state batteries/ }).click();
    await results.getByText("10 results").waitFor();
    assert.ok((await distanceFromHeader(page, results)) <= 2, "from the history");
  }, { viewport: { width: 390, height: 800 } }));

test("a new answer starts at its top, unless the person has scrolled on", () =>
  onPage(app, async ({ page, results, form, run }) => {
    const search = async (query) => {
      await form.getByLabel("Search the web for").fill(query);
      await run("Search");
    };
    await search("first");
    await results.getByText("10 results").waitFor();
    await page.evaluate(() => scrollTo(0, 1500));
    await search("second slow1");
    await results.getByText("Searching the web").waitFor();
    assert.ok((await distanceFromHeader(page, results)) <= 2, "while it runs");
    await page.evaluate(() => scrollTo(0, 400));
    await results.getByRole("heading", { level: 1, name: "second" }).waitFor();
    assert.ok((await distanceFromHeader(page, results)) > 200, "scrolled on");
  }));

for (const width of [320, 390, 768]) {
  test(`everything fits ${width} px`, () =>
    onPage(app, async ({ page, results, form, go, run }) => {
      const links = page.getByRole("navigation", { name: "Endpoints" }).getByRole("link");
      assert.equal(await links.count(), 5);
      for (const link of await links.all()) {
        const box = await link.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width && box.height >= 40, JSON.stringify(box));
      }
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      for (const [tab, label, button, input, answer] of [
        ["Search", "Search the web for", "Search", "a".repeat(200), "10 results"],
        ["Extract", "Pages to read", "Extract", `https://a.example/${"b".repeat(200)}`, "1 page"],
        ["Map", "Start from", "Map", "https://a.example", "40 links"],
      ]) {
        await go(tab);
        assert.ok((await overflow()) <= 0, `${tab}: empty`);
        await form.getByLabel(label).fill(input);
        await run(button);
        await results.getByText(answer, { exact: true }).waitFor();
        assert.ok((await overflow()) <= 0, `${tab}: answer`);
      }
    }, { viewport: { width, height: 800 } }));
}

test("on paper there is the answer and nothing else", () =>
  onPage(app, async ({ page, results, form, run }) => {
    await form.getByLabel("Search the web for").fill("to print");
    await run("Search");
    await results.getByText("10 results").waitFor();
    await page.emulateMedia({ media: "print" });
    assert.equal(await page.getByRole("banner").isVisible(), false);
    assert.equal(await form.isVisible(), false);
    assert.equal(await results.getByRole("button").count(), 0);
    const { width } = await results.getByRole("article").first().getByRole("heading").boundingBox();
    assert.ok(width > 400, `a headline has ${width} px`);
  }));

test("the theme can be changed and is remembered", () =>
  onPage(app, async ({ page }) => {
    const theme = () => page.evaluate(() => [document.documentElement.dataset.theme, getComputedStyle(document.body).colorScheme]);
    assert.deepEqual(await theme(), ["dark", "dark"]);
    await page.getByRole("button", { name: "Light theme" }).click();
    assert.deepEqual(await theme(), ["light", "light"]);
    await page.reload();
    assert.deepEqual(await theme(), ["light", "light"]);
    await page.getByRole("button", { name: "Dark theme" }).click();
    assert.deepEqual(await theme(), ["dark", "dark"]);
  }));

test("the credits left are one click away", () =>
  onPage(app, async ({ page, results, form, run }) => {
    await form.getByLabel("Search the web for").fill("x");
    await run("Search");
    await results.getByText("10 results").waitFor();
    await page.getByRole("button", { name: "Credits" }).click();
    await page.getByText("588 left of 1,000").waitFor();
    await page.getByText("1 credit since you opened this page").waitFor();
  }));

test("every field has a name, and nothing is reached twice", () =>
  onPage(app, async ({ page, go }) => {
    for (const tab of ["Search", "Extract", "Crawl", "Map", "Research"]) {
      await go(tab);
      await page.evaluate(() => document.querySelectorAll("details").forEach((group) => (group.open = true)));
      const nameless = await page.evaluate(() =>
        [...document.querySelectorAll("input, select, textarea, button")]
          .filter((node) => node.checkVisibility())
          .filter((node) => !(node.labels?.length || node.getAttribute("aria-label") || node.innerText?.trim()))
          .map((node) => node.outerHTML));
      assert.deepEqual(nameless, [], tab);
    }
    const twice = await page.evaluate(() => {
      const ids = [...document.querySelectorAll("[id]")].map((node) => node.id);
      return ids.filter((id, i) => ids.indexOf(id) !== i);
    });
    assert.deepEqual(twice, []);
  }));
