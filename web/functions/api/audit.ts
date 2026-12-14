import { runEdgeAudit, type EdgeEnv } from "../../../engine/src/run-edge.ts";

interface Env extends EdgeEnv {}

interface Bucket {
  tokens: number;
  reset: number;
}

const buckets = new Map<string, Bucket>();
const LIMIT = 8;
const WINDOW_MS = 60_000;

export const onRequest: PagesFunction<Env> = async (context) => {
  switch (context.request.method) {
    case "POST":
      return handlePost(context);
    default:
      return new Response("POST JSON {\"url\":\"https://...\"} to audit a page.\n", {
        status: 405,
        headers: { allow: "POST" },
      });
  }
};

async function handlePost(context: EventContext<Env, string, unknown>): Promise<Response> {
  const ip = clientIp(context.request);
  if (!allow(ip)) {
    return new Response("Too many audits from this network. Wait a minute.\n", {
      status: 429,
      headers: { "retry-after": "60", "cache-control": "no-store" },
    });
  }
  const raw = await context.request.text();
  if (raw.length > 8_000) return new Response("Body too large.\n", { status: 413 });
  let url = "";
  try {
    const payload = JSON.parse(raw) as { url?: unknown };
    if (typeof payload.url !== "string") return new Response("JSON body must include a url string.\n", { status: 400 });
    url = payload.url.trim();
  } catch {
    return new Response("JSON body must include a url string.\n", { status: 400 });
  }
  if (!url || url.length > 2_000) return new Response("URL is empty or too long.\n", { status: 400 });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const send = (event: string, data: unknown): void => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
        }
      };
      try {
        const report = await runEdgeAudit(url, context.env, {
          budgetMs: 10_000,
          allowPrivate: false,
          actor: `ip:${ip}`,
          signal: context.request.signal,
          onStage: (label) => send("stage", { label }),
        });
        send("result", report);
      } catch (error) {
        const message = error instanceof Error ? error.message : "audit failed";
        send("error", { message: message.replace(/\b(?:lx|tk)_[A-Za-z0-9_-]{4,}/g, "[redacted]").slice(0, 200) });
      } finally {
        closed = true;
        try {
          controller.close();
        } catch {
          // The client may already have gone.
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function allow(ip: string): boolean {
  const now = Date.now();
  if (buckets.size > 2_000) buckets.clear();
  const bucket = buckets.get(ip);
  if (!bucket || now >= bucket.reset) {
    buckets.set(ip, { tokens: LIMIT - 1, reset: now + WINDOW_MS });
    return true;
  }
  if (bucket.tokens <= 0) return false;
  bucket.tokens -= 1;
  return true;
}

function clientIp(request: Request): string {
  const cf = request.headers.get("cf-connecting-ip");
  if (cf) return cf.trim();
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]?.trim() || "unknown";
  return "local";
}
