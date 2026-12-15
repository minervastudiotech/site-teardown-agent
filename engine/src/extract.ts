import { bodyText, firstRealParagraph, hasEmptyRoot, pickDescription, scriptUrls } from "./describe.ts";
import { decodeEntities, tagAttrs } from "./html.ts";
import { BOTS, type BotAccess, type BotName, type DescriptionSource } from "./types.ts";

export interface RobotGroup {
  agents: string[];
  disallow: string[];
  allow: string[];
}

export interface ParsedRobots {
  groups: RobotGroup[];
  sitemaps: string[];
}

export interface PageExtract {
  title: string | null;
  metaDescription: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImage: string | null;
  jsonLdTypes: string[];
  jsonLdValid: number;
  jsonLdInvalid: number;
  visibleTextChars: number;
  scriptChars: number;
  h1: string | null;
  excerpt: string;
  bodyTextChars: number;
  emptyRoot: boolean;
  scriptSrcCount: number;
  scriptUrls: string[];
  descriptionText: string | null;
  descriptionSource: DescriptionSource | null;
  viewport: string | null;
  telLinks: number;
  tinyFontPx: number | null;
  hasTapTargetHint: boolean;
  assetUrls: string[];
}

export function parseRobots(text: string): ParsedRobots {
  const groups: RobotGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotGroup | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = (rawLine.split("#")[0] ?? "").trim();
    if (!line) continue;
    const splitAt = line.indexOf(":");
    if (splitAt < 0) continue;
    const key = line.slice(0, splitAt).trim().toLowerCase();
    const value = line.slice(splitAt + 1).trim();
    if (key === "user-agent") {
      if (!current || current.disallow.length > 0 || current.allow.length > 0) {
        current = { agents: [], disallow: [], allow: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if (key === "disallow" && current) {
      current.disallow.push(value);
    } else if (key === "allow" && current) {
      current.allow.push(value);
    } else if (key === "sitemap" && value) {
      sitemaps.push(value);
    }
  }
  return { groups, sitemaps };
}

export function botAccess(parsed: ParsedRobots, bot: BotName): BotAccess {
  const name = bot.toLowerCase();
  let matched = parsed.groups.filter((group) => group.agents.includes(name));
  if (matched.length === 0) {
    matched = parsed.groups.filter((group) => group.agents.includes("*"));
  }
  if (matched.length === 0) return "allowed";
  const disallow = matched.flatMap((group) => group.disallow);
  const allow = matched.flatMap((group) => group.allow);
  const blocksAll = disallow.some((rule) => rule === "/" || rule === "/*");
  const allowsAll = allow.some((rule) => rule === "/" || rule === "/*");
  if (blocksAll && !allowsAll) return "blocked";
  return "allowed";
}

export function botsFromRobots(status: number | null, body: string): Record<BotName, BotAccess> {
  const result = {} as Record<BotName, BotAccess>;
  if (status === null) {
    for (const bot of BOTS) result[bot] = "unknown";
    return result;
  }
  if (status === 404 || status === 410) {
    for (const bot of BOTS) result[bot] = "allowed";
    return result;
  }
  if (status !== 200) {
    for (const bot of BOTS) result[bot] = "unknown";
    return result;
  }
  const parsed = parseRobots(body);
  for (const bot of BOTS) result[bot] = botAccess(parsed, bot);
  return result;
}

export function extractPage(html: string, baseUrl: string): PageExtract {
  const title = textContent(matchTag(html, "title"));
  const metas = readMetas(html);
  const h1 = textContent(matchTag(html, "h1"));
  const jsonLd = readJsonLd(html);
  const visible = visibleText(html);
  const scriptChars = scriptLength(html);
  const fonts = fontSizes(html);
  const description = pickDescription(html, metas, jsonLd.description);
  const scripts = scriptUrls(html, baseUrl);
  return {
    title,
    metaDescription: metas.description,
    ogTitle: metas.ogTitle,
    ogDescription: metas.ogDescription,
    ogImage: metas.ogImage,
    jsonLdTypes: jsonLd.types,
    jsonLdValid: jsonLd.valid,
    jsonLdInvalid: jsonLd.invalid,
    visibleTextChars: visible.length,
    scriptChars,
    h1,
    excerpt: firstRealParagraph(html) ?? "",
    bodyTextChars: bodyText(html).length,
    emptyRoot: hasEmptyRoot(html),
    scriptSrcCount: scripts.count,
    scriptUrls: scripts.urls,
    descriptionText: description.text,
    descriptionSource: description.source,
    viewport: metas.viewport,
    telLinks: countTel(html),
    tinyFontPx: fonts,
    hasTapTargetHint: hasTapHint(html),
    assetUrls: assetUrls(html, baseUrl),
  };
}

function matchTag(html: string, tag: string): string | null {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(html);
  return match?.[1] ?? null;
}

function textContent(inner: string | null): string | null {
  if (!inner) return null;
  const text = decodeEntities(inner.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 300) : null;
}

function readMetas(html: string): {
  description: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImage: string | null;
  viewport: string | null;
} {
  let description: string | null = null;
  let ogTitle: string | null = null;
  let ogDescription: string | null = null;
  let ogImage: string | null = null;
  let viewport: string | null = null;
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const attrs = tagAttrs(tag);
    const key = (attrs.name || attrs.property || attrs["http-equiv"] || "").toLowerCase();
    const content = attrs.content || "";
    if (!content) continue;
    if (key === "description" && !description) description = content.slice(0, 400);
    if (key === "og:title" && !ogTitle) ogTitle = content.slice(0, 300);
    if (key === "og:description" && !ogDescription) ogDescription = content.slice(0, 400);
    if (key === "og:image" && !ogImage) ogImage = content.slice(0, 500);
    if (key === "viewport" && !viewport) viewport = content.slice(0, 200);
  }
  return { description, ogTitle, ogDescription, ogImage, viewport };
}

function readJsonLd(html: string): { types: string[]; valid: number; invalid: number; description: string | null } {
  const types: string[] = [];
  let description: string | null = null;
  let valid = 0;
  let invalid = 0;
  const re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const raw = (match[1] || "").replace(/<!--|-->/g, "").trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      collectTypes(parsed, types);
      description = description ?? findDescription(parsed);
      valid += 1;
    } catch {
      invalid += 1;
    }
  }
  return { types: [...new Set(types)].slice(0, 12), valid, invalid, description };
}

function findDescription(node: unknown, depth = 0): string | null {
  if (depth > 6 || !node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findDescription(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const record = node as Record<string, unknown>;
  const own = record["description"];
  if (typeof own === "string") {
    const text = own.replace(/\s+/g, " ").trim();
    if (text.length >= 20) return text.slice(0, 400);
  }
  return findDescription(record["@graph"], depth + 1);
}

function collectTypes(node: unknown, out: string[]): void {
  if (Array.isArray(node)) {
    for (const item of node) collectTypes(item, out);
    return;
  }
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  const kind = record["@type"];
  if (typeof kind === "string") out.push(kind);
  else if (Array.isArray(kind)) {
    for (const item of kind) if (typeof item === "string") out.push(item);
  }
  if (record["@graph"]) collectTypes(record["@graph"], out);
}

function visibleText(html: string): string {
  const stripped = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/?noscript\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(stripped).replace(/\s+/g, " ").trim().slice(0, 20_000);
}

function scriptLength(html: string): number {
  let total = 0;
  const re = /<script\b[\s\S]*?<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) total += match[0].length;
  return total;
}

function countTel(html: string): number {
  return html.match(/href\s*=\s*["']tel:/gi)?.length ?? 0;
}

function fontSizes(html: string): number | null {
  const re = /font-size\s*:\s*(\d+(?:\.\d+)?)px/gi;
  let smallest: number | null = null;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const size = Number(match[1]);
    if (!Number.isFinite(size)) continue;
    if (smallest === null || size < smallest) smallest = size;
  }
  return smallest !== null && smallest < 12 ? smallest : null;
}

function hasTapHint(html: string): boolean {
  const re = /min-(?:height|width|block-size|inline-size)\s*:\s*(\d+)px/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    if (Number(match[1]) >= 40) return true;
  }
  return false;
}

function assetUrls(html: string, baseUrl: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const tags = html.match(/<(?:script|img|link|iframe|source)\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const attrs = tagAttrs(tag);
    const rel = (attrs.rel || "").toLowerCase();
    const tagName = /^<([a-z0-9]+)/i.exec(tag)?.[1]?.toLowerCase() || "";
    let raw = "";
    if (tagName === "link") {
      if (!(rel.includes("stylesheet") || rel.includes("preload"))) continue;
      raw = attrs.href || "";
    } else {
      raw = attrs.src || "";
    }
    if (!raw || raw.startsWith("data:") || raw.startsWith("blob:")) continue;
    try {
      const absolute = new URL(raw, baseUrl);
      if (absolute.protocol !== "http:" && absolute.protocol !== "https:") continue;
      if (seen.has(absolute.href)) continue;
      seen.add(absolute.href);
      found.push(absolute.href);
      if (found.length >= 40) break;
    } catch {
      continue;
    }
  }
  return found;
}
