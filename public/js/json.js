// JSON as one text with its names and numbers in colour. The browser paints the colours over
// the text (CSS Custom Highlight API), so that long answers need no element for every word.
import { el } from "./dom.js";

const TOKENS = /("(?:\\.|[^"\\])*")(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

const inks = globalThis.Highlight && { name: new Highlight(), value: new Highlight() };
if (inks) for (const [kind, ink] of Object.entries(inks)) CSS.highlights.set(`json-${kind}`, ink);

let painted = []; // [pre, ink, range]

export function jsonBlock(text) {
  const pre = el("pre", { class: "source", tabindex: "0" }, text);
  if (!inks) return pre; // an older browser shows it in one colour
  for (const [old, ink, range] of painted) if (!old.isConnected) ink.delete(range);
  painted = painted.filter(([old]) => old.isConnected);
  const node = pre.firstChild;
  for (const { index, 0: whole, 1: quoted, 2: colon } of text.matchAll(TOKENS)) {
    if (quoted && !colon) continue; // texts are read best in the colour of texts
    const ink = colon ? inks.name : inks.value;
    const range = new StaticRange({ startContainer: node, startOffset: index, endContainer: node, endOffset: index + (quoted || whole).length });
    ink.add(range);
    painted.push([pre, ink, range]);
  }
  return pre;
}
