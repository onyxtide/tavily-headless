// The form of every endpoint: its options, what they cost and how they travel in a link.
// The limits are those of functions/tavily_core.py; tests/test_page_options.py compares them.

const COUNTRIES = `afghanistan, albania, algeria, andorra, angola, argentina, armenia, australia, austria,
azerbaijan, bahamas, bahrain, bangladesh, barbados, belarus, belgium, belize, benin, bhutan, bolivia,
bosnia and herzegovina, botswana, brazil, brunei, bulgaria, burkina faso, burundi, cambodia, cameroon, canada,
cape verde, central african republic, chad, chile, china, colombia, comoros, congo, costa rica, croatia, cuba,
cyprus, czech republic, denmark, djibouti, dominican republic, ecuador, egypt, el salvador, equatorial guinea,
eritrea, estonia, ethiopia, fiji, finland, france, gabon, gambia, georgia, germany, ghana, greece, guatemala,
guinea, haiti, honduras, hungary, iceland, india, indonesia, iran, iraq, ireland, israel, italy, jamaica, japan,
jordan, kazakhstan, kenya, kuwait, kyrgyzstan, latvia, lebanon, lesotho, liberia, libya, liechtenstein,
lithuania, luxembourg, madagascar, malawi, malaysia, maldives, mali, malta, mauritania, mauritius, mexico,
moldova, monaco, mongolia, montenegro, morocco, mozambique, myanmar, namibia, nepal, netherlands, new zealand,
nicaragua, niger, nigeria, north korea, north macedonia, norway, oman, pakistan, panama, papua new guinea,
paraguay, peru, philippines, poland, portugal, qatar, romania, russia, rwanda, saudi arabia, senegal, serbia,
singapore, slovakia, slovenia, somalia, south africa, south korea, south sudan, spain, sri lanka, sudan, sweden,
switzerland, syria, taiwan, tajikistan, tanzania, thailand, togo, trinidad and tobago, tunisia, turkey,
turkmenistan, uganda, ukraine, united arab emirates, united kingdom, united states, uruguay, uzbekistan,
venezuela, vietnam, yemen, zambia, zimbabwe`.split(/,\s+/);
const inTitleCase = (name) => name.replace(/\b(?!and\b)[a-z]/g, (letter) => letter.toUpperCase());

const LANGUAGES = [
  "Arabic", "Bulgarian", "Chinese", "Croatian", "Czech", "Danish", "Dutch", "English", "Finnish", "French",
  "German", "Greek", "Hebrew", "Hindi", "Hungarian", "Indonesian", "Italian", "Japanese", "Korean", "Norwegian",
  "Polish", "Portuguese", "Romanian", "Russian", "Serbian", "Slovak", "Spanish", "Swedish", "Thai", "Turkish",
  "Ukrainian", "Vietnamese",
];

const SCHEMA_EXAMPLE = JSON.stringify(
  {
    properties: {
      company: { type: "string", description: "Full name of the company" },
      founded: { type: "integer", description: "Year it was founded" },
      products: { type: "array", description: "Its main products", items: { type: "string" } },
    },
    required: ["company"],
  },
  null,
  2,
);

/* An option:
     type     choice (a few buttons), select, number, date, text, lines (a pattern on each line),
              toggle, schema (JSON) or files
     options  [[value, label, explanation]]
     beside   leaves room for the number that follows on the same line
     needs    other options that have to be filled in or on first
     unless   { other option: [values with which this one does not work] }  */
const FORMATS = [["markdown", "Markdown"], ["text", "Plain text"]];
const READING_DEPTHS = [
  ["basic", "Basic", "Quick, and enough for most pages."],
  ["advanced", "Advanced", "Also reads tables and embedded content, at twice the price."],
];
const IMAGES = { key: "include_images", label: "Images found on the page", type: "toggle", default: false };
const passages = (max, needs) => ({
  key: "chunks_per_source", label: "Passages from each page", type: "number", min: 1, max, default: "",
  placeholder: "3", needs, hint: `1 to ${max}, of at most 500 characters.`,
});

const SITE_MAIN = [
  { key: "limit", label: "Max pages", type: "number", min: 1, max: 1000, default: 50 },
  { key: "max_depth", label: "Max levels", type: "number", min: 1, max: 5, default: 1, hint: "1 stays one click from the start." },
  { key: "max_breadth", label: "Max links", type: "number", min: 1, max: 500, default: 20, hint: "From each page." },
];
const INSTRUCTIONS = {
  key: "instructions", label: "Look for", type: "text", rows: 3, default: "",
  placeholder: "Pages about the Python SDK",
  hint: "In plain words. Finding pages then costs twice as much.",
};
const pattern = (key, label, placeholder) => ({ key, label, type: "lines", default: "", placeholder, hint: "One regular expression on each line." });
const PATHS = {
  title: "Paths and domains",
  controls: [
    { key: "allow_external", label: "Include links to other sites", type: "toggle", default: true, off: "No other sites" },
    pattern("select_paths", "Only these paths", "/docs/.*"),
    pattern("exclude_paths", "Never these paths", "/admin/.*"),
    pattern("select_domains", "Only these domains", "^docs\\.example\\.com$"),
    pattern("exclude_domains", "Never these domains", "^private\\.example\\.com$"),
  ],
};
const SITE_TIME = {
  title: "Time limit",
  controls: [{
    key: "timeout", label: "Seconds at most", type: "number", min: 10, max: 150, default: "", placeholder: "150",
    hint: "10 to 150. A hosted copy of this page stops at 50.",
  }],
};

export const ENDPOINTS = {
  search: {
    label: "Search",
    about: "Ranked pages from the live web, with their full text. Tavily's own AI answer is never requested.",
    input: { label: "Search the web for", placeholder: "solid-state battery pilot lines", rows: 2, enter: true },
    run: "Search",
    busy: "Searching the web",
    main: [
      {
        key: "depth", label: "Depth", type: "choice", default: "basic", unless: { auto_parameters: [true] },
        options: [
          ["basic", "Basic", "Good relevance, with one summary of each page."],
          ["advanced", "Advanced", "Best relevance, with the most fitting passages. Costs 2 credits."],
          ["fast", "Fast", "Quicker, with several passages from each page."],
          ["ultra-fast", "Ultra-fast", "The quickest, with one summary of each page."],
        ],
      },
      {
        key: "topic", label: "Topic", type: "choice", default: "general", beside: true, unless: { auto_parameters: [true] },
        options: [["general", "General"], ["news", "News"], ["finance", "Finance"]],
      },
      { key: "max_results", label: "Results", type: "number", min: 0, max: 20, default: 10 },
      {
        key: "auto_parameters", label: "Let Tavily choose depth and topic", type: "toggle", default: false,
        hint: "It may choose advanced depth, which costs 2 credits.",
      },
    ],
    groups: [
      {
        title: "Dates",
        controls: [
          {
            key: "time_range", label: "Published", type: "select", default: "",
            options: [["", "At any time"], ["day", "In the past day"], ["week", "In the past week"], ["month", "In the past month"], ["year", "In the past year"]],
          },
          { key: "start_date", label: "From", type: "date", default: "" },
          { key: "end_date", label: "Until", type: "date", default: "" },
          {
            key: "filter_by_published_date", label: "Only pages with a known date", type: "toggle", default: false,
            hint: "Otherwise pages whose date Tavily cannot tell may slip in.",
          },
          {
            key: "max_age_hours", label: "Oldest stored copy, in hours", type: "number", min: -1, max: 720, default: "",
            placeholder: "Tavily decides", hint: "0 reads every page live, -1 uses only stored copies.",
          },
        ],
      },
      {
        title: "Sites",
        controls: [
          { key: "include_domains", label: "Search these sites", type: "text", default: "", placeholder: "example.com, *.gov, linkedin.com/in" },
          {
            key: "include_domains_mode", label: "How strictly", type: "choice", default: "restrict", needs: ["include_domains"],
            options: [["restrict", "Only these", "Nothing from other sites."], ["prefer", "Prefer these", "The rest of the web is searched too."]],
          },
          { key: "exclude_domains", label: "Leave these sites out", type: "text", default: "", placeholder: "reddit.com, quora.com" },
        ],
      },
      {
        title: "Country and language",
        controls: [
          {
            key: "country", label: "Favour pages from", type: "select", default: "", unless: { topic: ["news", "finance"] },
            options: [["", "Any country"], ...COUNTRIES.map((name) => [name, inTitleCase(name)])],
            hint: "Works with the General topic only.",
          },
          { key: "language", label: "Favour pages in", type: "text", default: "", placeholder: "Any language", suggestions: LANGUAGES },
          { key: "filter_by_language", label: "Leave other languages out", type: "toggle", default: false, needs: ["language"] },
        ],
      },
      {
        title: "Page content",
        controls: [
          { key: "include_raw", label: "Full text of every page", type: "toggle", default: true, off: "No full text" },
          { key: "raw_format", label: "Text format", type: "choice", options: FORMATS, default: "markdown", needs: ["include_raw"] },
          { ...passages(3), unless: { depth: ["ultra-fast"] } },
          { key: "include_published_date", label: "Publication dates", type: "toggle", default: true, off: "No dates" },
          { key: "include_images", label: "Images", type: "toggle", default: false },
          { key: "include_image_descriptions", label: "Describe the images", type: "toggle", default: false, needs: ["include_images"] },
        ],
      },
      {
        title: "Matching",
        controls: [
          {
            key: "exact_match", label: "Exact phrases", type: "toggle", default: false,
            hint: "Pages must contain what you put in quotes, such as \"dry coating\".",
          },
          {
            key: "safe_search", label: "Safe search", type: "toggle", default: false, unless: { depth: ["fast", "ultra-fast"] },
            hint: "Not available at Fast and Ultra-fast depth.",
          },
        ],
      },
    ],
    examples: [
      { note: "News from the past week", input: "European Central Bank interest rates", options: { topic: "news", time_range: "week" } },
      { note: "Pages from Greece, in Greek", input: "πρόγραμμα φεστιβάλ Επιδαύρου", options: { country: "greece", language: "Greek" } },
      { note: "An exact phrase, with the best passages", input: "\"dry coating\" battery electrodes", options: { depth: "advanced", exact_match: true } },
    ],
  },

  extract: {
    label: "Extract",
    about: "The clean text of up to 20 pages, as it stands on the site.",
    input: { label: "Pages to read", placeholder: "https://example.com\nhttps://example.org/article", rows: 4, url: true, hint: "One address on each line." },
    run: "Extract",
    busy: "Reading the pages",
    main: [
      { key: "extract_depth", label: "Depth", type: "choice", options: READING_DEPTHS, default: "basic" },
      { key: "format", label: "Text format", type: "choice", options: FORMATS, default: "markdown" },
    ],
    groups: [
      {
        title: "Focus",
        controls: [
          {
            key: "query", label: "Keep only what is about", type: "text", default: "", placeholder: "career statistics",
            hint: "You get the passages that fit best instead of the whole page.",
          },
          passages(5, ["query"]),
        ],
      },
      {
        title: "Images and time limit",
        controls: [
          IMAGES,
          { key: "timeout", label: "Seconds at most", type: "number", min: 1, max: 60, default: "", placeholder: "Tavily decides", hint: "1 to 60. A hosted copy of this page stops at 50." },
        ],
      },
    ],
    examples: [
      { note: "A whole article", input: "https://en.wikipedia.org/wiki/Solid-state_battery" },
      { note: "Only the parts about one thing", input: "https://en.wikipedia.org/wiki/Lionel_Messi", options: { query: "career statistics", extract_depth: "advanced" } },
    ],
  },

  crawl: {
    label: "Crawl",
    about: "Follows the links of a site and brings back the text of every page it finds.",
    input: { label: "Start from", placeholder: "https://docs.tavily.com", url: true, enter: true },
    run: "Crawl",
    busy: "Walking through the site",
    main: SITE_MAIN,
    groups: [
      { title: "What to look for", controls: [INSTRUCTIONS, passages(5, ["instructions"])] },
      {
        title: "Reading",
        controls: [
          { key: "extract_depth", label: "Depth", type: "choice", options: READING_DEPTHS, default: "basic" },
          { key: "format", label: "Text format", type: "choice", options: FORMATS, default: "markdown" },
          IMAGES,
        ],
      },
      PATHS,
      SITE_TIME,
    ],
    examples: [
      { note: "Twenty pages about one subject", input: "https://docs.tavily.com", options: { limit: 20, instructions: "Pages about the Python SDK" } },
      { note: "One part of a site", input: "https://docs.tavily.com", options: { limit: 10, max_depth: 2, select_paths: "/documentation/api-reference/.*" } },
    ],
  },

  map: {
    label: "Map",
    about: "Lists the addresses of a site without reading its pages. Pick some and send them to Extract or Crawl.",
    input: { label: "Start from", placeholder: "https://docs.tavily.com", url: true, enter: true },
    run: "Map",
    busy: "Collecting the addresses",
    main: SITE_MAIN,
    groups: [{ title: "What to look for", controls: [INSTRUCTIONS] }, PATHS, SITE_TIME],
    examples: [
      { note: "Up to 100 addresses", input: "https://docs.tavily.com", options: { limit: 100, max_depth: 2 } },
      { note: "Only the pages of the site itself", input: "https://docs.tavily.com", options: { allow_external: false } },
    ],
  },

  research: {
    label: "Research",
    about: "An agent searches many sources and writes a report with citations. You can watch it work.",
    input: { label: "Question", placeholder: "What has to happen before solid-state batteries reach electric cars?", rows: 5 },
    run: "Start research",
    busy: "Researching",
    main: [
      {
        key: "model", label: "Model", type: "choice", default: "auto",
        options: [
          ["auto", "Auto", "Tavily decides by how broad the question is."],
          ["mini", "Mini", "For one focused question. 4 to 110 credits."],
          ["pro", "Pro", "For a broad question with several parts. 15 to 250 credits."],
        ],
      },
      { key: "output_length", label: "Length", type: "choice", default: "standard", options: [["short", "Short"], ["standard", "Standard"], ["long", "Long"]] },
    ],
    groups: [
      {
        title: "Citations",
        controls: [{
          key: "citation_format", label: "Citation style", type: "choice", default: "numbered",
          options: [["numbered", "Numbered"], ["mla", "MLA"], ["apa", "APA"], ["chicago", "Chicago"]],
        }],
      },
      {
        title: "Sites",
        controls: [
          { key: "include_domains", label: "Prefer these sites", type: "text", default: "", placeholder: "nature.com, europa.eu", hint: "Up to 20. Other sites are still used." },
          { key: "exclude_domains", label: "Never use these sites", type: "text", default: "", placeholder: "reddit.com, quora.com", hint: "Up to 20." },
        ],
      },
      {
        title: "Fields instead of a report",
        controls: [{
          key: "output_schema", label: "JSON schema", type: "schema", default: "", example: SCHEMA_EXAMPLE,
          hint: "Every field needs a type and a description.",
        }],
      },
      {
        title: "Your files",
        controls: [{ key: "files", label: "Text to use as well", type: "files", default: [], hint: "Up to 5 .txt, .md or .json files, 600 KB together." }],
      },
    ],
    examples: [
      { note: "An open question", input: "What has to happen before solid-state batteries reach electric cars?" },
      { note: "A long comparison", input: "Compare the five largest European airlines by passengers, fleet and profit", options: { model: "pro", output_length: "long" } },
      { note: "Fields instead of a report", input: "Tavily, the search API company", options: { model: "mini", output_schema: SCHEMA_EXAMPLE } },
    ],
  },
};

export const TABS = Object.keys(ENDPOINTS);

export const controlsOf = (tab) => [...ENDPOINTS[tab].main, ...ENDPOINTS[tab].groups.flatMap((group) => group.controls)];

export const defaultsOf = (tab) => Object.fromEntries(controlsOf(tab).map((control) => [control.key, control.default]));

const isSet = (value) => value !== undefined && value !== "" && value !== false && !(Array.isArray(value) && !value.length);

export const isChanged = (control, options) =>
  control.type === "files" ? options.files.length > 0 : options[control.key] !== control.default;

/** Does this option do anything with the others as they are now? */
export function applies(tab, control, options) {
  const inUse = (key) => {
    const other = controlsOf(tab).find((c) => c.key === key);
    return applies(tab, other, options) ? options[key] : undefined;
  };
  return (
    (control.needs || []).every((key) => isSet(inUse(key))) &&
    Object.entries(control.unless || {}).every(([key, values]) => !values.includes(inUse(key)))
  );
}

/** A few words for the closed group that holds a changed option. */
export function describe(control, options) {
  const value = options[control.key];
  switch (control.type) {
    case "toggle": return value ? control.label : control.off;
    case "choice":
    case "select": return control.options.find(([v]) => v === value)[1];
    case "schema": return "On";
    case "files": return value.map((file) => file.name).join(", ");
    case "lines": return `${control.label}: ${value.trim().split(/\s*\n\s*/).join(", ")}`;
    default: return `${control.label}: ${value}`;
  }
}

/** Splits a pasted block of addresses. A comma ends one only where the next one starts. */
export function splitUrls(text) {
  const words = text.split(/\s+|,(?=https?:\/\/)/).flatMap((word) => (word.includes("/") ? [word] : word.split(",")));
  return [...new Set(words.map((word) => word.replace(/^[,;]+|[,;]+$/g, "")).filter(Boolean))];
}

/** The request as the server wants it. */
export function buildBody(tab, input, options) {
  const body = tab === "extract" ? { urls: splitUrls(input) } : { [ENDPOINTS[tab].input.url ? "url" : "query"]: input.trim() };
  for (const control of controlsOf(tab)) {
    let value = options[control.key];
    if (typeof value === "string") value = value.trim();
    if (!applies(tab, control, options)) continue;
    // A switch that is off by default says nothing new when it is off.
    if (value === false && !control.default) continue;
    if (value !== false && !isSet(value)) continue;
    if (control.type === "schema") {
      try {
        value = JSON.parse(value);
      } catch (error) {
        throw new Error(`output_schema: This is not valid JSON. ${error.message}`);
      }
    }
    body[control.key] = value;
  }
  return body;
}

/** Where an error of the server belongs: { key, text }. The key is null for the main input. */
export function mistakeIn(tab, message) {
  const find = (key) => controlsOf(tab).find((control) => control.key === key);
  if (/^(The files|Files|Attach)/.test(message)) return { key: "files", text: message };
  const [, key, sign, rest] = message.match(/^([a-z_]+)([:.]| ) ?(.*)$/s) || [];
  if (!find(key) && !["query", "url", "urls"].includes(key)) return { key: null, text: message };
  const text = (sign === " " ? `This ${rest}` : rest).replace(/\b[a-z]+(_[a-z]+)+\b/g, (word) => (find(word) ? `"${find(word).label}"` : word));
  return { key: find(key) ? key : null, text };
}

/** What a request is called in the page, the history and in file names. */
export function titleOf(tab, input) {
  if (!ENDPOINTS[tab].input.url) return input.trim().replace(/\s+/g, " ");
  const [first = "", ...others] = splitUrls(input);
  const name = first.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  return others.length ? `${name} and ${others.length} more` : name;
}

export const count = (n, word, words = `${word}s`) => `${n.toLocaleString("en")} ${n === 1 ? word : words}`;
const credits = (n) => count(n, "credit");

/** What the request will cost, as far as that is known beforehand. */
export function costText(tab, input, options) {
  const perFive = options.extract_depth === "advanced" ? 2 : 1;
  const finding = Math.ceil(options.limit / 10) * (options.instructions?.trim() ? 2 : 1);
  switch (tab) {
    case "search":
      if (options.auto_parameters) return "1 or 2 credits";
      return credits(options.depth === "advanced" ? 2 : 1);
    case "extract": {
      const pages = splitUrls(input).length;
      return pages ? `up to ${credits(Math.ceil(pages / 5) * perFive)}` : `${credits(perFive)} for 5 pages`;
    }
    case "crawl": return `up to ${credits(finding + Math.ceil(options.limit / 5) * perFive)}`;
    case "map": return `up to ${credits(finding)}`;
    default: return { mini: "4 to 110 credits", pro: "15 to 250 credits", auto: "4 to 250 credits" }[options.model];
  }
}

function parse(control, text) {
  switch (control.type) {
    case "toggle": return { true: true, false: false }[text];
    case "choice":
    case "select": return control.options.some(([value]) => value === text) ? text : undefined;
    case "number": return /^-?\d+$/.test(text) && +text >= control.min && +text <= control.max ? +text : undefined;
    case "date": return /^\d{4}-\d\d-\d\d$/.test(text) ? text : undefined;
    case "files": return undefined;
    default: return text;
  }
}

/** Only what differs from the defaults. Files stay out: they are too large to keep. */
export const changesOf = (tab, options) =>
  Object.fromEntries(
    controlsOf(tab).filter((c) => c.type !== "files" && isChanged(c, options)).map((c) => [c.key, options[c.key]]),
  );

/** The defaults with these changes, of which the unknown and impossible ones are dropped. */
export function withChanges(tab, changes) {
  const options = defaultsOf(tab);
  for (const control of controlsOf(tab)) {
    if (!Object.hasOwn(changes, control.key)) continue;
    const value = parse(control, String(changes[control.key]));
    if (value !== undefined) options[control.key] = value;
  }
  return options;
}

export function linkFor(tab, input, options) {
  const query = new URLSearchParams({ input, ...changesOf(tab, options) });
  return `#/${tab}?${query}`;
}

/** { tab, input, options } of a link to a request, or null. Without an input it is a link to the tab. */
export function readLink(hash) {
  const [, tab, query] = hash.match(/^#\/(\w+)(?:\?(.*))?$/) || [];
  if (!TABS.includes(tab)) return null;
  const found = new URLSearchParams(query);
  return { tab, input: found.get("input"), options: withChanges(tab, Object.fromEntries(found)) };
}
