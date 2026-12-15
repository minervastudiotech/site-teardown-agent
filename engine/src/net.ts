export const MAX_HTML_BYTES = 1_500_000;
export const MAX_TEXT_BYTES = 200_000;
const MAX_REDIRECTS = 4;
const DOH_TIMEOUT_MS = 1_200;

const USER_AGENT = "SiteTeardownAgent/1.0 (+https://merryshipmas.com; public page audit)";

export interface ResolvedTarget {
  ok: true;
  url: URL;
}

export interface RejectedTarget {
  ok: false;
  reason: string;
}

export type Target = ResolvedTarget | RejectedTarget;

export interface BodyRead {
  bytes: Uint8Array;
  truncated: boolean;
}

export interface DocumentFetch {
  finalUrl: string;
  status: number | null;
  ttfbMs: number | null;
  loadMs: number | null;
  bytes: number;
  truncated: boolean;
  html: string;
  error?: string;
}

export interface TextFetch {
  status: number | null;
  body: string;
  bytes: number;
  error?: string;
}

export function validateUrlShape(raw: string): Target {
  const text = raw.trim();
  if (!text || text.length > 2000) {
    return { ok: false, reason: "URL is empty or longer than 2000 characters." };
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: "That is not a valid URL." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "Only http and https URLs can be audited." };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "URLs that include credentials are refused." };
  }
  if (!url.hostname) {
    return { ok: false, reason: "The URL has no host." };
  }
  return { ok: true, url };
}

export function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return true;
  if (
    host === "localhost" ||
    host === "localhost.localdomain" ||
    host === "metadata.google.internal" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localdomain") ||
    host.endsWith(".home.arpa")
  ) {
    return true;
  }
  if (/^\d+$/.test(host)) {
    const n = Number(host);
    if (Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff) {
      const ip = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
      return isPrivateIp(ip);
    }
  }
  return isPrivateIp(host);
}

export function isPrivateIp(ip: string): boolean {
  const value = ip.trim().toLowerCase();
  if (value.includes(":")) return isPrivateIpv6(value);
  return isPrivateIpv4(value);
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    if (n > 255) return false;
    nums.push(n);
  }
  const a = nums[0] ?? 0;
  const b = nums[1] ?? 0;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 255 && b === 255 && nums[2] === 255 && nums[3] === 255) return true;
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, "");
  if (bare === "::" || bare === "::1") return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(bare);
  if (mapped?.[1]) return isPrivateIpv4(mapped[1]);
  const head = bare.split(":")[0] || "0";
  const first = Number.parseInt(head, 16);
  if (!Number.isFinite(first)) return false;
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  return false;
}

async function hostResolvesPrivate(hostname: string, signal: AbortSignal | undefined): Promise<boolean> {
  if (isPrivateHostname(hostname)) return true;
  if (isIpLiteral(hostname)) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOH_TIMEOUT_MS);
  const onAbort = (): void => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const endpoint = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=A`;
    const response = await fetch(endpoint, {
      headers: { accept: "application/dns-json" },
      signal: controller.signal,
    });
    if (!response.ok) return false;
    const data = (await response.json()) as { Answer?: { type?: number; data?: string }[] };
    for (const answer of data.Answer || []) {
      if ((answer.type === 1 || answer.type === 28) && answer.data && isPrivateIp(answer.data)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function isIpLiteral(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "");
  return host.includes(":") || /^\d+\.\d+\.\d+\.\d+$/.test(host);
}

export async function resolveTarget(
  raw: string,
  allowPrivate: boolean,
  signal?: AbortSignal,
  cache: Map<string, boolean> = new Map(),
): Promise<Target> {
  const shape = validateUrlShape(raw);
  if (!shape.ok) return shape;
  if (allowPrivate) return shape;
  const host = shape.url.hostname;
  let blocked = cache.get(host);
  if (blocked === undefined) {
    blocked = await hostResolvesPrivate(host, signal);
    cache.set(host, blocked);
  }
  if (blocked) {
    return { ok: false, reason: "That host is not a public website." };
  }
  return shape;
}

function remainingMs(deadline: number): number {
  return Math.max(0, deadline - Date.now());
}

function timeoutSignal(ms: number, parent?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(Math.max(1, ms));
  if (!parent) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([parent, timeout]);
  return timeout;
}

async function readLimited(response: Response, maxBytes: number): Promise<BodyRead> {
  const reader = response.body?.getReader();
  if (!reader) return { bytes: new Uint8Array(), truncated: false };
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    if (total + value.byteLength > maxBytes) {
      chunks.push(value.slice(0, Math.max(0, maxBytes - total)));
      truncated = true;
      await reader.cancel();
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, truncated };
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

export async function fetchDocument(
  start: URL,
  deadline: number,
  allowPrivate: boolean,
  signal: AbortSignal | undefined,
  cache: Map<string, boolean>,
): Promise<DocumentFetch> {
  const started = performance.now();
  try {
    const response = await follow(start, deadline, allowPrivate, signal, cache, true);
    if (!response) {
      return {
        finalUrl: start.href,
        status: null,
        ttfbMs: null,
        loadMs: null,
        bytes: 0,
        truncated: false,
        html: "",
        error: "too many redirects",
      };
    }
    const ttfbMs = Math.max(0, Math.round(performance.now() - started));
    const body = await readLimited(response.response, MAX_HTML_BYTES);
    const loadMs = Math.max(ttfbMs, Math.round(performance.now() - started));
    return {
      finalUrl: response.finalUrl,
      status: response.response.status,
      ttfbMs,
      loadMs,
      bytes: body.bytes.byteLength,
      truncated: body.truncated,
      html: decode(body.bytes),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "fetch failed";
    return {
      finalUrl: start.href,
      status: null,
      ttfbMs: null,
      loadMs: null,
      bytes: 0,
      truncated: false,
      html: "",
      error: message.slice(0, 180),
    };
  }
}

export async function fetchText(
  rawUrl: string,
  deadline: number,
  allowPrivate: boolean,
  signal: AbortSignal | undefined,
  cache: Map<string, boolean>,
): Promise<TextFetch> {
  const target = await resolveTarget(rawUrl, allowPrivate, signal, cache);
  if (!target.ok) return { status: null, body: "", bytes: 0, error: target.reason };
  const left = remainingMs(deadline);
  if (left < 200) return { status: null, body: "", bytes: 0, error: "budget spent" };
  try {
    const response = await follow(target.url, deadline, allowPrivate, signal, cache, false);
    if (!response) return { status: null, body: "", bytes: 0, error: "too many redirects" };
    const body = await readLimited(response.response, MAX_TEXT_BYTES);
    return { status: response.response.status, body: decode(body.bytes), bytes: body.bytes.byteLength };
  } catch (error) {
    const message = error instanceof Error ? error.message : "fetch failed";
    return { status: null, body: "", bytes: 0, error: message.slice(0, 160) };
  }
}

interface Followed {
  response: Response;
  finalUrl: string;
}

async function follow(
  start: URL,
  deadline: number,
  allowPrivate: boolean,
  signal: AbortSignal | undefined,
  cache: Map<string, boolean>,
  acceptHtml: boolean,
): Promise<Followed | null> {
  let current = start;
  const seen = new Set<string>();
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (seen.has(current.href)) return null;
    seen.add(current.href);
    const left = remainingMs(deadline);
    if (left < 150) throw new Error("fetch budget spent");
    const response = await fetch(current.href, {
      method: "GET",
      redirect: "manual",
      headers: {
        accept: acceptHtml ? "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8" : "*/*",
        "user-agent": USER_AGENT,
      },
      signal: timeoutSignal(Math.min(left, acceptHtml ? 6_000 : 3_500), signal),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) return { response, finalUrl: current.href };
      const next = new URL(location, current);
      const checked = await resolveTarget(next.href, allowPrivate, signal, cache);
      if (!checked.ok) throw new Error(checked.reason);
      current = checked.url;
      continue;
    }
    return { response, finalUrl: current.href };
  }
  return null;
}

export async function headContentLength(
  rawUrl: string,
  deadline: number,
  allowPrivate: boolean,
  signal: AbortSignal | undefined,
  cache: Map<string, boolean>,
): Promise<number | null> {
  const target = await resolveTarget(rawUrl, allowPrivate, signal, cache);
  if (!target.ok) return null;
  const left = remainingMs(deadline);
  if (left < 200) return null;
  try {
    const response = await fetch(target.url.href, {
      method: "HEAD",
      redirect: "manual",
      headers: { "user-agent": USER_AGENT },
      signal: timeoutSignal(Math.min(left, 1_200), signal),
    });
    await response.body?.cancel();
    if (response.status < 200 || response.status >= 400) return null;
    const header = response.headers.get("content-length");
    if (header === null || header.trim() === "") return null;
    const length = Number(header);
    return Number.isFinite(length) && length >= 0 ? length : null;
  } catch {
    return null;
  }
}

export const MAX_SCRIPT_MEASURE_BYTES = 2_500_000;

export interface SizeProbe {
  bytes: number;
  /** The script was larger than the cap, so bytes is a lower bound. */
  capped: boolean;
}

/**
 * Size a script by streaming it and counting decoded bytes, stopping at the cap.
 * Same SSRF checks as every other fetch (target resolved, redirects re-checked).
 * Used when HEAD gives no content-length, which is normal for compressed responses.
 */
export async function measureScriptBytes(
  rawUrl: string,
  deadline: number,
  allowPrivate: boolean,
  signal: AbortSignal | undefined,
  cache: Map<string, boolean>,
): Promise<SizeProbe | null> {
  const target = await resolveTarget(rawUrl, allowPrivate, signal, cache);
  if (!target.ok) return null;
  if (remainingMs(deadline) < 400) return null;
  try {
    const followed = await follow(target.url, deadline, allowPrivate, signal, cache, false);
    if (!followed) return null;
    const { response } = followed;
    if (response.status < 200 || response.status >= 400 || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const reader = response.body.getReader();
    let bytes = 0;
    let capped = false;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes >= MAX_SCRIPT_MEASURE_BYTES) {
        capped = true;
        await reader.cancel();
        break;
      }
    }
    return { bytes, capped };
  } catch {
    return null;
  }
}

export async function mapPool<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item === undefined) continue;
      results[index] = await task(item);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}
