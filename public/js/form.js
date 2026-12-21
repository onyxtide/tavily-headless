// The request side: one form for each endpoint, built from config.js.
import { ENDPOINTS, applies, changesOf, controlsOf, costText, describe, isChanged, mistakeIn, withChanges } from "./config.js";
import { button, el, icon, store } from "./dom.js";

const MAX_FILES = 5;
const MAX_FILE_BYTES = 600_000;

function toBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/* Every builder returns { node, inputs, get, set }. `node` holds the inputs, without label and hint. */

function textInput(control, id) {
  const input =
    control.rows || control.type === "lines" || control.type === "schema"
      ? el("textarea", { id, rows: control.rows || (control.type === "schema" ? 8 : 2) })
      : el("input", { id, type: control.type === "number" || control.type === "date" ? control.type : "text", autocomplete: "off" });
  if (control.placeholder) input.placeholder = control.placeholder;
  if (control.type !== "text" || control.key.includes("domains")) {
    input.spellcheck = false;
    input.autocapitalize = "off";
  }
  const isNumber = control.type === "number";
  if (isNumber) {
    input.min = control.min;
    input.max = control.max;
    if (control.min >= 0) input.inputMode = "numeric"; // that keypad has no minus sign
  }
  const node = el("div", {}, input);
  if (control.suggestions) {
    input.setAttribute("list", `${id}-list`);
    node.append(el("datalist", { id: `${id}-list` }, control.suggestions.map((value) => el("option", { value }))));
  }
  if (control.example) {
    node.append(
      button("Insert an example", () => {
        input.value = control.example;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, { class: "text-button" }),
    );
  }
  return {
    node,
    inputs: [input],
    get: () => (isNumber && input.value !== "" ? Number(input.value) : input.value),
    set: (value) => (input.value = value),
  };
}

function choiceInput(control, id) {
  const inputs = control.options.map(([value]) => el("input", { type: "radio", name: id, value }));
  return {
    node: el("div", { class: "segments" }, inputs.map((input, i) => el("label", {}, input, el("span", {}, control.options[i][1])))),
    inputs,
    get: () => inputs.find((input) => input.checked)?.value ?? control.default,
    set: (value) => inputs.forEach((input) => (input.checked = input.value === value)),
  };
}

function selectInput(control, id) {
  const input = el("select", { id }, control.options.map(([value, label]) => el("option", { value }, label)));
  return { node: input, inputs: [input], get: () => input.value, set: (value) => (input.value = value) };
}

function toggleInput(control, id) {
  const input = el("input", { type: "checkbox", role: "switch", id });
  return { node: input, inputs: [input], get: () => input.checked, set: (value) => (input.checked = value) };
}

function filesInput(control, id, complain) {
  let files = [];
  const input = el("input", { type: "file", id, multiple: true, accept: ".txt,.md,.json" });
  const list = el("ul", { class: "files" });
  const show = (chosen) => {
    files = chosen;
    list.replaceChildren(...files.map((file) => el("li", {},
      el("span", {}, file.name),
      el("span", { class: "size" }, `${Math.ceil(file.size / 1000)} KB`),
      el("button", {
        type: "button", class: "tool", "aria-label": `Remove ${file.name}`,
        onclick: () => change(files.filter((other) => other !== file)),
      }, icon("close")),
    )));
  };
  const change = (chosen) => {
    show(chosen);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const add = async (chosen) => {
    const problems = [];
    const good = [...files];
    for (const file of chosen) {
      const together = good.reduce((sum, { size }) => sum + size, file.size);
      if (!/\.(txt|md|json)$/i.test(file.name)) problems.push(`${file.name} is not a .txt, .md or .json file.`);
      else if (!file.size) problems.push(`${file.name} is empty.`);
      else if (good.some(({ name }) => name === file.name)) problems.push(`${file.name} is there already.`);
      else if (good.length === MAX_FILES) problems.push(`${file.name} is one too many: ${MAX_FILES} files at most.`);
      else if (together > MAX_FILE_BYTES) problems.push(`${file.name} does not fit: ${MAX_FILE_BYTES / 1000} KB together at most.`);
      else good.push({ name: file.name, size: file.size, data: await toBase64(file) });
    }
    change(good);
    complain(problems.join(" "));
  };
  input.addEventListener("change", () => {
    const chosen = [...input.files];
    input.value = ""; // so that the same file can be chosen again
    add(chosen);
  });
  const node = el("div", {
    class: "drop",
    ondragover: (event) => event.preventDefault(),
    ondrop: (event) => {
      event.preventDefault();
      add([...event.dataTransfer.files]);
    },
  }, input, list);
  return { node, inputs: [input], get: () => files, set: show };
}

const BUILDERS = { choice: choiceInput, select: selectInput, toggle: toggleInput, files: filesInput };

function createField(control, id) {
  const hint = el("p", { class: "hint", id: `${id}-hint` }, control.hint);
  const mistake = el("p", { class: "mistake", id: `${id}-mistake`, hidden: true });
  const complain = (text) => {
    mistake.textContent = text;
    mistake.hidden = !text;
    for (const input of inputs) {
      if (text) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }
  };
  const { node, inputs, get, set } = (BUILDERS[control.type] || textInput)(control, id, complain);
  for (const input of inputs) input.setAttribute("aria-describedby", `${hint.id} ${mistake.id}`);

  let element;
  if (control.type === "choice") {
    element = el("fieldset", { class: `field ${control.beside ? "beside" : ""}` }, el("legend", {}, control.label), node, hint, mistake);
  } else if (control.type === "toggle") {
    element = el("div", { class: "field toggle" }, el("label", { for: id }, node, el("span", {}, control.label)), hint, mistake);
  } else {
    element = el("div", { class: `field ${control.type}` }, el("label", { for: id }, control.label), node, hint, mistake);
  }
  return {
    control, element, inputs, get, set, complain,
    refresh(tab, options) {
      // An option that needs another one first appears with it. One that does not go
      // together with the others stays in sight, switched off.
      element.hidden = Boolean(control.needs) && !applies(tab, { needs: control.needs }, options);
      const off = !applies(tab, control, options);
      element.classList.toggle("off", off);
      for (const input of inputs) input.disabled = off;
      const chosen = control.options?.find(([value]) => value === options[control.key]);
      hint.textContent = chosen?.[2] || control.hint || "";
      hint.hidden = !hint.textContent;
    },
  };
}

/**
 * The form of an endpoint. onRun() is called when the person wants to send it, and
 * onStop() when they want to end what is running.
 */
export function createForm(tab, { onRun, onStop }) {
  const { input: ask, main, groups, run } = ENDPOINTS[tab];
  const fields = new Map(controlsOf(tab).map((control) => [control.key, createField(control, `${tab}-${control.key}`)]));
  const place = (controls) => controls.map(({ key }) => fields.get(key).element);

  const input = createField(
    { key: "input", type: "text", label: ask.label, placeholder: ask.placeholder, hint: ask.hint, rows: ask.rows },
    `${tab}-input`,
  );
  const [box] = input.inputs;
  input.element.classList.add("ask");
  if (ask.url) Object.assign(box, { inputMode: "url", autocapitalize: "off", spellcheck: false });

  const summaries = groups.map(() => el("span", { class: "changes" }));
  const price = el("span", { class: "price" });
  const reset = button("Reset options", () => {
    fill({ options: withChanges(tab, {}) });
    box.focus();
  }, { class: "text-button" });
  const start = el("button", { type: "submit", class: "button primary" }, run);
  const stop = button("Cancel", () => onStop());

  const element = el("form", { class: "form", novalidate: true, "data-tab": tab },
    el("div", { class: "form-fields" },
      input.element,
      el("div", { class: "main-options" }, place(main)),
      groups.map((group, i) => el("details", { class: "group" }, el("summary", {}, el("span", {}, group.title), summaries[i]), el("div", { class: "group-fields" }, place(group.controls)))),
      reset,
    ),
    el("div", { class: "form-run" }, start, stop, price),
  );

  const read = () => ({
    input: box.value,
    options: Object.fromEntries([...fields].map(([key, field]) => [key, field.get()])),
  });

  function refresh() {
    const { input: text, options } = read();
    for (const field of fields.values()) field.refresh(tab, options);
    input.refresh(tab, options);
    groups.forEach(({ controls }, i) => {
      const changed = controls.filter((control) => applies(tab, control, options) && isChanged(control, options));
      summaries[i].textContent = changed.map((control) => describe(control, options)).join(", ");
    });
    price.textContent = costText(tab, text, options);
    reset.hidden = !controlsOf(tab).some((control) => isChanged(control, options));
    store.set(`tvh.input.${tab}`, text);
    store.set(`tvh.options.${tab}`, changesOf(tab, options));
  }

  /** Shows a field wherever it hides, with what is wrong about it. */
  function flag(field, text) {
    const group = field.element.closest("details");
    if (group) group.open = true;
    field.complain(text);
    field.inputs[0].focus();
    field.element.scrollIntoView({ block: "nearest" });
  }

  function fill({ input: text, options }) {
    if (text !== undefined) box.value = text;
    if (options) for (const [key, field] of fields) if (key in options) field.set(options[key]);
    for (const field of [input, ...fields.values()]) field.complain("");
    refresh();
  }

  function submit() {
    if (start.getAttribute("aria-disabled")) return;
    if (!box.value.trim()) return flag(input, "This cannot be empty");
    for (const field of fields.values()) {
      const wrong = field.inputs.find((node) => !node.disabled && !node.checkValidity());
      if (wrong) return flag(field, wrong.validationMessage);
    }
    onRun(read());
  }

  element.addEventListener("submit", (event) => {
    event.preventDefault();
    submit();
  });
  element.addEventListener("input", (event) => {
    [input, ...fields.values()].find(({ inputs }) => inputs.includes(event.target))?.complain("");
    refresh();
  });
  if (ask.enter) {
    box.enterKeyHint = "go";
    box.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      submit();
    });
  }

  fill({ input: store.get(`tvh.input.${tab}`, ""), options: withChanges(tab, store.get(`tvh.options.${tab}`, {})) });

  const api = {
    element, submit,
    /** `options` may hold only some of them: the others stay as they are. */
    fill,
    /** The form as it was for an earlier run. */
    restore: (run) => fill({ input: run.input, options: withChanges(tab, run.options) }),
    focus: () => box.focus(),
    focusRun: () => start.focus({ preventScroll: true }),
    /** Shows an error of the server at the field that it is about. */
    explain(message) {
      const { key, text } = mistakeIn(tab, message);
      flag(fields.get(key) || input, text);
    },
    busy(stopLabel) {
      if (stopLabel) start.setAttribute("aria-disabled", "true");
      else start.removeAttribute("aria-disabled");
      stop.textContent = stopLabel || "";
      stop.hidden = !stopLabel;
    },
  };
  api.busy(null);
  return api;
}
