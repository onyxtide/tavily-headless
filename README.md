# tavily-headless

[Tavily](https://tavily.com)'s web API as a page, a command line and a small
Python library. Answers come through exactly as Tavily returns them: no AI runs
here, and Tavily's own AI answer to a search is never requested.

## Start

You need Python 3.9 or newer and a key from [app.tavily.com](https://app.tavily.com).

```
pip install -r requirements.txt
```

Copy `.env.example` to `.env` and put your key in it. Then:

```
python cli.py web --open
```

The page opens at http://127.0.0.1:8000. The key stays in `.env` and never
reaches the browser.

To look around without a key and without spending credits, start it with made-up
answers: `python tests/fake_app.py`.

## The page

| Tab | What it does |
|---|---|
| Search | Ranked pages from the live web, with their full text |
| Extract | The clean text of up to 20 pages |
| Crawl | Follows the links of a site and reads every page it finds |
| Map | Lists the addresses of a site without reading them |
| Research | An agent searches many sources and writes a report with citations |

- **Every tab works on its own.** A request goes on while you use another tab,
  and each tab keeps its answer.
- **The price is next to the button** before you send anything. Credits in the
  header shows what is left of your plan.
- **History** keeps the last 60 requests with their answers, in this browser
  only. Opening one costs nothing.
- **Lists** can be filtered, and search results sorted. Read a page in full in
  the reader, or tick some and send them to Extract or Crawl.
- **Research** shows its searches, sources and draft while the agent works. It
  survives a reload, and after a restart of the server the report is fetched
  from Tavily. Citations open their source, and a JSON schema gives you fields
  instead of a report.
- **Copy and Save** give you Markdown, JSON, CSV for Excel, the addresses, a
  link to the same request, and a printable report. Raw JSON shows exactly what
  Tavily sent.

It has a dark and a light theme, and it works on phones and with the keyboard:

| Key | |
|---|---|
| `1` to `5` | go to a tab |
| `/` | go to the input |
| `Ctrl` `Enter` | run the request |
| `R` | show the JSON |
| `H` | history |
| `←` `→` | previous and next page in the reader |
| `?` | all shortcuts |
| `Esc` | close what is open |

### On your network, or with an access code

`python cli.py web --host 0.0.0.0` opens the page to your network. Everyone who
can reach it can then spend your credits, so put a code in `.env` as well:

```
ACCESS_CODE=something-only-you-know
```

The page asks for it once and remembers it in that browser.

## Command line

```
python cli.py search "who is Leo Messi?" --topic news --time-range week
python cli.py search "battery prices" --include-domains reuters.com,ft.com --depth advanced -o results.md
python cli.py extract https://en.wikipedia.org/wiki/Lionel_Messi --query "career stats"
python cli.py crawl https://docs.tavily.com --instructions "Pages about the Python SDK" --limit 30
python cli.py map https://docs.tavily.com --limit 100 --no-external
python cli.py research "latest developments in AI" --model pro --length long -o report.md
python cli.py research "compare these vendors" --schema schema.json --file notes.md
python cli.py report <id>
python cli.py usage
```

`python cli.py search --help` lists every option of a command. Answers are
printed as JSON. With `-o` they go to a file: `.json` for the full answer,
anything else for Markdown.

Research prints its progress while it runs (`--quiet` turns that off). If you
stop it, or if it takes longer than `--timeout`, Tavily may still finish the
report. `report` with the id that was printed fetches it.

## Library

```python
from client import (
    search_headless, extract_headless, crawl_headless, map_headless,
    research_headless, get_report, get_usage,
)

search_headless("who is Leo Messi?", topic="news")
extract_headless(["https://example.com"], extract_depth="advanced")
crawl_headless("https://docs.tavily.com", limit=30)
map_headless("https://docs.tavily.com")
report = research_headless("latest developments in AI", model="pro", output_length="long")
print(report["content"], report["sources"], report["usage"])
```

Further arguments go to Tavily as they are, apart from `include_answer`, which
is always off. What can go wrong:

- `MissingKey`: there is no `TAVILY_API_KEY`.
- `TavilyError`: Tavily refused. It has `.status`, `.code` and the reason.
- `ResearchFailed`: the report was not finished. `.partial` holds what there is.
- `ResearchDetached`: Tavily is still writing. `get_report(error.request_id)`
  fetches the report later.

## What it costs

As in Tavily's documentation in December 2026:

| | Credits |
|---|---|
| Search | 1, or 2 at advanced depth |
| Extract | 1 for every 5 pages that were read, 2 at advanced depth |
| Map | 1 for every 10 pages, 2 with instructions |
| Crawl | the price of the map plus the price of the extraction |
| Research | 4 to 110 with `mini`, 15 to 250 with `pro` |

So a crawl of 10 pages costs 3 credits, or 5 at advanced depth. Our own limit of
1,000 pages for a crawl or map is there to keep a slip of the finger cheap.

## Host it on Firebase

The same page runs on Firebase Hosting, with the endpoints as Python functions.
You need a Firebase project on the Blaze plan with a Firestore database (in
production mode, because only the functions use it), the
[Firebase CLI](https://firebase.google.com/docs/cli) and Python 3.12.

The CLI reads the functions with the Python in `functions/venv`, so make that
once:

```
cd functions
python3.12 -m venv venv
venv/bin/pip install -r requirements.txt
cd ..
```

On Windows these are `py -3.12 -m venv venv` and
`venv\Scripts\pip install -r requirements.txt`.

**Anyone who knows the address of the page can spend your credits, unless you set
an access code.** To do that, make a file `functions/.env` with the line
`ACCESS_CODE=...` before you deploy. Git ignores that file. A hosted page without
a code does not show your credits.

```
firebase login
firebase use <your-project-id>
firebase functions:secrets:set TAVILY_API_KEY
firebase deploy
```

The page is then at `https://<your-project-id>.web.app`.

What is different from the page on your own computer:

- Hosting ends a request after 60 seconds, so Tavily gets 50. Large crawls
  belong on your own computer.
- A research task is a document in the Firestore collection `research_tasks`.
  The function `research_worker` follows it live for about seven minutes. After
  that the page asks Tavily for the finished report, for up to an hour.
- Questions and reports stay in that collection until you delete them. Attached
  files are deleted as soon as the task has ended.

## How it is put together

| | |
|---|---|
| `functions/tavily_core.py` | checks of the options, error messages and the research runner, for both servers |
| `client.py` | the library |
| `cli.py` | the command line |
| `app.py` | the local server |
| `functions/main.py` | the same endpoints as Firebase functions |
| `public/` | the page: HTML, CSS and JavaScript modules, without a build step |
| `tests/` | tests, and a stand-in for Tavily's API |

The page talks to `POST /api/search`, `/api/extract`, `/api/crawl`, `/api/map`
and `/api/research`, `GET /api/research?id=...` and `GET /api/usage`. Errors come
back as `{"code": "...", "error": "..."}` with a fitting status.

The page loads its own files from your server only. Site icons and pictures in the
answers come from the web. The files in `public/vendor` and `public/fonts` are the
work of others and keep their own licences, which are next to them:
[marked](https://github.com/markedjs/marked) 18.4.2 (MIT),
[DOMPurify](https://github.com/cure53/DOMPurify) 3.5.2 (Apache 2.0 or MPL 2.0),
and the fonts [Commissioner](https://github.com/kosbarts/Commissioner) and
[Literata](https://github.com/googlefonts/literata) (OFL 1.1).

## Tests

They run against the stand-in, so they need no key.

```
pip install -r requirements-dev.txt
python -m pytest
node --test "tests/page/*.test.mjs"
```

The browser tests also need Playwright:

```
npm install --no-save playwright
npx playwright install chromium
node --test "tests/browser/*.test.mjs"
```

Node has to be version 22 or newer.

## Licence

See [LICENSE](LICENSE).
