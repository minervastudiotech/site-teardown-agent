import { decodeEntities, tagAttrs } from "./html.ts";
import type { DescriptionSource } from "./types.ts";

const DESCRIPTION_MIN_CHARS = 20;
const PARAGRAPH_MIN_CHARS = 50;
const PARAGRAPH_MIN_WORDS = 8;
// Text inside these never counts as page copy: controls, navigation, page chrome, hidden content.
const SKIP_TAGS = new Set(["button", "a", "nav", "header", "footer", "script", "noscript", "svg", "style", "template", "select", "dialog"]);
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const BLOCK_BLOBS = /<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1\s*>/gi;

export interface DescriptionPick {
  text: string | null;
  source: DescriptionSource | null;
}

/** Meta description, then og:description, then a JSON-LD description, then the first real paragraph. */
export function pickDescription(
  html: string,
  metas: { description: string | null; ogDescription: string | null },
  jsonLdDescription: string | null,
): DescriptionPick {
  const ordered: Array<[DescriptionSource, string | null]> = [
    ["meta", metas.description],
    ["og", metas.ogDescription],
    ["jsonld", jsonLdDescription],
  ];
  for (const [source, value] of ordered) {
    const text = (value ?? "").replace(/\s+/g, " ").trim();
    if (text.length >= DESCRIPTION_MIN_CHARS) return { text: clipWords(text, 160), source };
  }
  const paragraph = firstRealParagraph(html);
  return paragraph ? { text: clipWords(paragraph, 160), source: "paragraph" } : { text: null, source: null };
}

export function clipWords(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return (space > 40 ? cut.slice(0, space) : cut).trim();
}

export function isRealSentence(text: string): boolean {
  if (text.length < PARAGRAPH_MIN_CHARS) return false;
  if (text.split(" ").length < PARAGRAPH_MIN_WORDS) return false;
  if (!/^[\p{L}\p{N}"'“(]/u.test(text)) return false;
  const letters = (text.match(/[\p{L}\s]/gu) || []).length;
  if (letters / text.length < 0.7) return false;
  if (text === text.toUpperCase()) return false;
  return /[.!?…]["'”’)\]]?$/.test(text) || text.length >= 80;
}

/** First real paragraph of body copy, preferring <main>/<article>. Skips controls, nav and page chrome. */
export function firstRealParagraph(html: string): string | null {
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, " ").replace(BLOCK_BLOBS, " ");
  const tagRe = /<(\/?)([a-z][a-z0-9-]*)\b([^>]*)>/gi;
  const stack: Array<{ name: string; skip: boolean; main: boolean }> = [];
  let skipDepth = 0;
  let mainDepth = 0;
  let current: { text: string; main: boolean } | null = null;
  const inMain: string[] = [];
  const elsewhere: string[] = [];
  const finish = (): void => {
    if (!current) return;
    const text = decodeEntities(current.text).replace(/\s+/g, " ").trim();
    if (isRealSentence(text)) (current.main ? inMain : elsewhere).push(text);
    current = null;
  };
  const addText = (raw: string): void => {
    if (current && skipDepth === 0) current.text += raw;
  };
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(cleaned))) {
    addText(cleaned.slice(last, match.index));
    last = tagRe.lastIndex;
    const closing = match[1] === "/";
    const name = (match[2] || "").toLowerCase();
    const attrText = match[3] || "";
    if (closing) {
      let index = stack.length - 1;
      while (index >= 0 && stack[index]?.name !== name) index -= 1;
      if (index < 0) continue;
      while (stack.length > index) {
        const popped = stack.pop();
        if (!popped) break;
        if (popped.skip) skipDepth -= 1;
        if (popped.main) mainDepth -= 1;
        if (popped.name === "p") finish();
      }
      continue;
    }
    if (VOID_TAGS.has(name) || attrText.trim().endsWith("/")) {
      if (name === "br") addText(" ");
      continue;
    }
    if (name === "p") finish();
    const attrs = tagAttrs("<" + name + " " + attrText + ">");
    const skip =
      SKIP_TAGS.has(name) ||
      (attrs["aria-hidden"] || "").toLowerCase() === "true" ||
      (attrs.role || "").toLowerCase() === "button" ||
      Object.hasOwn(attrs, "hidden") ||
      /(^|\s)hidden\s*(=|>|\s|$)/i.test(attrText);
    const main = name === "main" || name === "article";
    stack.push({ name, skip, main });
    if (skip) skipDepth += 1;
    if (main) mainDepth += 1;
    if (name === "p" && skipDepth === 0) current = { text: "", main: mainDepth > 0 };
  }
  addText(cleaned.slice(last));
  finish();
  const pick = inMain[0] ?? elsewhere[0];
  return pick ? clipWords(pick, 180) : null;
}

/** Page text with scripts, styles, noscript, svg and head removed. Links and buttons still count. */
export function bodyText(html: string): string {
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(BLOCK_BLOBS, " ")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(stripped).replace(/\s+/g, " ").trim();
}

export function hasEmptyRoot(html: string): boolean {
  const re =
    /<(div|main|section)\b[^>]*\bid\s*=\s*["'](?:root|__next|app|__nuxt|svelte|react-root|q-app)["'][^>]*>\s*(?:<!--[\s\S]*?-->\s*)*<\/\1\s*>/i;
  return re.test(html);
}

export function scriptUrls(html: string, baseUrl: string): { urls: string[]; count: number } {
  const urls: string[] = [];
  const seen = new Set<string>();
  let count = 0;
  const tags = html.match(/<(?:script|link)\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const attrs = tagAttrs(tag);
    let raw = "";
    if (/^<link/i.test(tag)) {
      const rel = (attrs.rel || "").toLowerCase();
      const scriptLink = rel.includes("modulepreload") || (rel.includes("preload") && (attrs.as || "").toLowerCase() === "script");
      if (!scriptLink) continue;
      raw = attrs.href || "";
    } else {
      raw = attrs.src || "";
      if (raw) count += 1;
    }
    if (!raw || raw.startsWith("data:") || raw.startsWith("blob:")) continue;
    try {
      const absolute = new URL(raw, baseUrl);
      if (absolute.protocol !== "http:" && absolute.protocol !== "https:") continue;
      if (seen.has(absolute.href)) continue;
      seen.add(absolute.href);
      if (urls.length < 20) urls.push(absolute.href);
    } catch {
      continue;
    }
  }
  return { urls, count };
}

export interface ShellSignals {
  fetchError?: string;
  status: number | null;
  bodyTextChars: number;
  emptyRoot: boolean;
  scriptSrcCount: number;
  scriptChars: number;
  htmlBytes: number;
  jsBytes: number;
}

/** True when the HTML is a thin JavaScript shell: little text, plus an empty mount point or far more script than page. */
export function detectJsShell(f: ShellSignals): boolean {
  if (f.fetchError || f.status === null || f.status >= 400) return false;
  if (f.bodyTextChars >= 200) return false;
  if (f.scriptSrcCount === 0 && f.scriptChars < 500) return false;
  const heavyBundle = f.jsBytes >= 100_000 && f.jsBytes > f.htmlBytes * 5;
  const scriptHeavy = f.scriptChars > Math.max(f.bodyTextChars * 8, 1_000);
  return f.emptyRoot || heavyBundle || scriptHeavy;
}
