// Builds the shareable score card link (/card/#d=<base64url JSON>) from a real audit report.
// The plain-fix sentences mirror fetch-agent/plain.py so the card says the same thing as the chat reply.
(function (root) {
  "use strict";

  var BOT_NAMES = { GPTBot: "ChatGPT", ClaudeBot: "Claude", PerplexityBot: "Perplexity", "Google-Extended": "Google's AI" };
  var BOTS = Object.keys(BOT_NAMES);
  var HEAVY_JS_BYTES = 300000;

  // [id, impact, sentence]
  var CHECKS = [
    ["ai_blocked", 96, "Unblock {names} in your robots file so they can read and recommend your site."],
    ["thin_text", 90, "Put your main message in the page text itself, not only in scripts, so search and AI can read it."],
    ["no_llms", 70, "Add an llms.txt file so AI assistants can read and recommend you."],
    ["jsonld_broken", 76, "Fix your business data tags, because search engines currently cannot read them."],
    ["no_jsonld", 72, "Add business data tags so Google and AI assistants know who you are and what you offer."],
    ["slow_server", 68, "Speed up your site, because visitors leave when a page takes more than a second or two to appear."],
    ["no_title", 65, "Give the page a clear title so people and search engines know what it is."],
    ["no_viewport", 62, "Make the page fit phone screens, since most visitors browse on mobile."],
    ["no_description", 60, "Write a one-line page summary so search results show a clear pitch for you."],
    ["js_shell_heavy", 66, "Your page loads as an empty shell and the real site arrives later in heavy scripts, so slim down the app code and put the key content in the page itself."],
    ["js_shell", 58, "Your page loads as an empty shell and fills in with scripts afterwards, so show the key content in the page itself."],
    ["heavy_page", 55, "Shrink your images and scripts so the page loads faster, especially on phones."],
    ["no_sitemap", 50, "Publish a sitemap so search engines can find all of your pages."],
    ["no_robots", 45, "Add a robots file that welcomes search engines and AI crawlers."],
    ["no_share_card", 40, "Add a share title and image so your links look good when shared on social apps."],
    ["tiny_text", 35, "Enlarge the smallest text so it is easy to read on a phone."],
    ["small_buttons", 30, "Make buttons and links bigger so they are easy to tap on a phone."],
    ["no_call_link", 10, "Add a tap-to-call link so customers on a phone can reach you in one tap."],
  ];
  var BY_ID = {};
  CHECKS.forEach(function (c) { BY_ID[c[0]] = { id: c[0], impact: c[1], sentence: c[2] }; });
  var FIX_ID_TO_CHECK = { "robots-blocked": "ai_blocked", answer: "thin_text", jsonld: "no_jsonld", head: "no_description", robots: "no_robots", llms: "no_llms", "robots-meta": "no_robots" };
  var PROJECT_ALTS = {
    no_robots: "Your site sits in a sub-folder, so a robots file can't go here. Add a robots tag to your page header instead.",
    no_sitemap: "The domain's main sitemap isn't yours to place, so link a sitemap from your page header.",
    no_llms: "Add an llms.txt guide inside your folder and link it from your page header, so AI assistants can find it.",
  };
  var NOTHING = "Nothing big to fix. Keep your pages and files up to date.";

  function num(v) { return typeof v === "number" && isFinite(v) ? v : 0; }
  function hasNum(v) { return typeof v === "number" && isFinite(v); }

  function failingIds(facts) {
    var bots = facts.bots || {};
    var out = [];
    if (BOTS.some(function (b) { return bots[b] === "blocked"; })) out.push("ai_blocked");
    if (num(facts.visibleTextChars) < 120) out.push("thin_text");
    if (facts.llmsStatus !== 200) out.push("no_llms");
    var valid = num(facts.jsonLdValid), invalid = num(facts.jsonLdInvalid);
    if (valid === 0) out.push(invalid > 0 ? "jsonld_broken" : "no_jsonld");
    var ttfb = hasNum(facts.ttfbMs) ? facts.ttfbMs : null, load = hasNum(facts.loadMs) ? facts.loadMs : null;
    if ((ttfb !== null && ttfb > 1000) || (load !== null && load > 3000)) out.push("slow_server");
    if (!facts.title) out.push("no_title");
    if (!facts.viewport) out.push("no_viewport");
    if (!facts.metaDescription) out.push("no_description");
    if (facts.jsShell) out.push(num(facts.jsBytes) >= HEAVY_JS_BYTES ? "js_shell_heavy" : "js_shell");
    if (num(facts.pageWeightBytes) > 1500000 || num(facts.requestCount) > 50) out.push("heavy_page");
    if (facts.sitemapStatus !== 200) out.push("no_sitemap");
    if (facts.robotsStatus !== 200) out.push("no_robots");
    if (!(facts.ogTitle && facts.ogDescription && facts.ogImage)) out.push("no_share_card");
    if (facts.tinyFontPx !== null && facts.tinyFontPx !== undefined) out.push("tiny_text");
    if (!facts.hasTapTargetHint) out.push("small_buttons");
    if (!(num(facts.telLinks) > 0)) out.push("no_call_link");
    return out;
  }

  function joinNames(items) {
    if (items.length <= 1) return items.join("");
    return items.slice(0, -1).join(", ") + " and " + items[items.length - 1];
  }

  function plainFixes(report) {
    var facts = report.facts;
    var ids;
    if (facts && typeof facts === "object" && Object.keys(facts).length) ids = failingIds(facts);
    else ids = (report.fixes || []).map(function (f) { return FIX_ID_TO_CHECK[f && f.id]; }).filter(Boolean);
    var seen = {};
    var checks = ids.filter(function (id) { if (seen[id] || !BY_ID[id]) return false; seen[id] = true; return true; })
      .map(function (id) { return BY_ID[id]; })
      .sort(function (a, b) { return b.impact - a.impact || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); });
    if (!checks.length) return [NOTHING];
    var project = report.projectPath && typeof report.projectPath === "object";
    return checks.slice(0, 3).map(function (c) {
      if (project && PROJECT_ALTS[c.id]) return PROJECT_ALTS[c.id];
      if (c.sentence.indexOf("{names}") === -1) return c.sentence;
      var bots = (facts && facts.bots) || {};
      var names = BOTS.filter(function (b) { return bots[b] === "blocked"; }).map(function (b) { return BOT_NAMES[b]; });
      return c.sentence.replace("{names}", joinNames(names.length ? names : ["AI assistants"]));
    });
  }

  function siteOf(report) {
    var raw = String(report.finalUrl || report.requestedUrl || "");
    try {
      var u = new URL(raw);
      var path = u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "");
      return (u.host.replace(/^www\./, "") + path).slice(0, 120);
    } catch (e) {
      return raw.slice(0, 120);
    }
  }

  /** Returns the card payload, or null when the report is not a scored audit. */
  function buildCardPayload(report, auditedAt) {
    if (!report || report.ok === false || !Array.isArray(report.categories) || !report.categories.length) return null;
    if (report.facts && report.facts.fetchError) return null;
    var legendRows = report.legend && Array.isArray(report.legend.rows) ? report.legend.rows : null;
    var categories = report.categories.map(function (c) {
      var row = legendRows && legendRows.find(function (r) { return r.id === c.id; });
      return {
        name: String(c.label || c.id),
        weight: row ? row.weight : null,
        score: c.score,
        grade: c.grade,
        note: typeof c.evidence === "string" ? c.evidence.slice(0, 200) : "",
      };
    });
    if (categories.some(function (c) { return typeof c.weight !== "number"; })) return null;
    return {
      site: siteOf(report),
      score: report.score,
      grade: report.grade,
      verdict: String(report.verdict || ""),
      categories: categories,
      fixes: plainFixes(report),
      audited_at: auditedAt || new Date().toISOString(),
    };
  }

  function encodePayload(payload) {
    var bytes = new TextEncoder().encode(JSON.stringify(payload));
    var binary = "";
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function decodePayload(value) {
    var base64 = String(value).replace(/-/g, "+").replace(/_/g, "/");
    while (base64.length % 4) base64 += "=";
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function cardUrl(report, origin, auditedAt) {
    var payload = buildCardPayload(report, auditedAt);
    if (!payload) return null;
    return String(origin || "").replace(/\/$/, "") + "/card/#d=" + encodePayload(payload);
  }

  var api = { buildCardPayload: buildCardPayload, encodePayload: encodePayload, decodePayload: decodePayload, cardUrl: cardUrl, plainFixes: plainFixes };
  root.ScoreCard = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
