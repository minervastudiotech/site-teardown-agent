(function () {
  const config = window.SITE_TEARDOWN || {
    asiHandle: "your-handle",
    examplePrompt: "Tear down https://example.com",
  };
  const handle = String(config.asiHandle || "your-handle").replace(/^@/, "");
  const link = document.getElementById("asi-link");
  const prompt = document.getElementById("asi-prompt");
  const note = document.getElementById("asi-note");
  const form = document.getElementById("audit-form");
  const input = document.getElementById("url");
  const run = document.getElementById("run");
  const progress = document.getElementById("progress");
  const status = document.getElementById("status");
  const results = document.getElementById("results");
  const copyStatus = document.getElementById("copy-status");

  if (link) link.href = config.asiUrl || "https://asi1.ai/ai/" + encodeURIComponent(handle);
  if (prompt) prompt.textContent = config.examplePrompt || "Tear down https://example.com";
  if (note && handle === "your-handle") {
    note.textContent = "The handle is a placeholder until the agent is registered on Agentverse.";
  }

  document.querySelectorAll("[data-url]").forEach((button) => {
    button.addEventListener("click", () => {
      if (!(input instanceof HTMLInputElement)) return;
      if (input.disabled) return;
      input.value = button.getAttribute("data-url") || "";
      void start(input.value.trim());
    });
  });

  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!(input instanceof HTMLInputElement)) return;
    void start(input.value.trim());
  });

  async function start(url) {
    if (!url) return;
    setBusy(true);
    results.hidden = true;
    results.replaceChildren();
    progress.hidden = false;
    let stage = "Auditing the live page";
    const started = performance.now();
    status.textContent = stage + " · 0.0s";
    const timer = window.setInterval(() => {
      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      status.textContent = stage + " · " + seconds + "s";
    }, 100);
    try {
      const response = await fetch("/api/audit", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ url }),
        signal: AbortSignal.timeout(16000),
      });
      if (response.status === 429) throw new Error("Too many audits from this network. Wait a minute and try again.");
      if (!response.ok || !response.body) {
        const text = await response.text();
        throw new Error(text.slice(0, 240) || "The audit request failed.");
      }
      await readStream(response.body, (event, data) => {
        if (event === "stage" && data && typeof data.label === "string") stage = data.label;
        if (event === "result") render(data);
        if (event === "error") throw new Error((data && data.message) || "The audit failed.");
      });
    } catch (error) {
      renderError(error instanceof Error ? error.message : "The audit failed.");
    } finally {
      window.clearInterval(timer);
      setBusy(false);
      progress.hidden = true;
      // Two frames: layout has settled after the progress bar left the flow.
      window.requestAnimationFrame(() => window.requestAnimationFrame(landOnReport));
    }
  }

  function setBusy(busy) {
    if (run instanceof HTMLButtonElement) run.disabled = busy;
    if (input instanceof HTMLInputElement) input.disabled = busy;
  }

  async function readStream(body, onEvent) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() || "";
      for (const part of parts) {
        const eventLine = part.split("\n").find((line) => line.startsWith("event:"));
        const dataLine = part
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
          .join("\n");
        const event = eventLine ? eventLine.slice(6).trim() : "message";
        onEvent(event, dataLine ? JSON.parse(dataLine) : null);
      }
    }
  }

  function render(report) {
    results.hidden = false;
    results.replaceChildren();
    if (!report || report.ok === false) {
      const heading = el("h2", "Not fetched");
      const verdict = el("p", (report && report.verdict) || "That URL was refused.");
      verdict.className = "verdict";
      results.append(heading, verdict);
      heading.id = "report-heading";
      heading.tabIndex = -1;
      return;
    }
    const heading = el("h2", "Teardown result");
    heading.id = "report-heading";
    heading.tabIndex = -1;
    results.append(heading);
    const line = el("div");
    line.className = "scoreline";
    const score = el("p", String(report.score ?? 0));
    score.className = "score";
    const grade = el("p", String(report.grade || ""));
    grade.className = "grade";
    line.append(score, grade);
    const verdict = el("p", report.verdict || "");
    verdict.className = "verdict";
    const meta = el(
      "p",
      [
        report.finalUrl || "",
        report.transport === "luxor" ? "Luxor sandbox" : "Direct fetch",
        report.budget_limited ? "budget_limited" : "",
        (report.durationMs || 0) + " ms",
      ]
        .filter(Boolean)
        .join(" · "),
    );
    meta.className = "meta";
    results.append(line, verdict, meta);
    const legend = renderLegend(report.legend);
    if (legend) results.append(legend);
    const project = report.projectPath;
    if (project) {
      const box = el("aside");
      box.className = "project";
      box.append(el("h2", "Project-path site"), el("p", project.summary || ""));
      const rootOnly = el("p", "Root-only files you can't place here: " + (project.rootOnly || []).join(", ") + ".");
      const alts = document.createElement("ul");
      for (const text of project.alternatives || []) alts.append(el("li", text));
      box.append(rootOnly, el("p", "Do this instead:"), alts);
      results.append(box);
    }
    for (const category of report.categories || []) {
      const row = el("div");
      row.className = "cat";
      row.append(el("strong", category.label || ""), el("span", category.grade || ""), el("p", category.evidence || ""));
      row.lastElementChild.className = "evidence";
      results.append(row);
    }
    const findings = report.findings || [];
    if (findings.length) {
      results.append(el("h2", "What we saw"));
      const list = document.createElement("ul");
      list.className = "findings";
      for (const finding of findings) {
        const item = document.createElement("li");
        const head = el("strong", finding.title || "");
        const evidence = el("code", finding.evidence || "");
        item.append(head, evidence);
        list.append(item);
      }
      results.append(list);
    }
    const fixes = report.fixes || [];
    if (fixes.length) {
      const title = el("h2", "3 copy-paste fixes");
      results.append(title);
      fixes.forEach((fix, index) => {
        const card = el("article");
        card.className = "fix";
        const header = el("header");
        header.append(el("h3", index + 1 + ". " + (fix.title || "Fix")));
        const button = el("button", "Copy");
        button.type = "button";
        button.addEventListener("click", () => copy(fix.code || "", fix.title || "snippet"));
        header.append(button);
        const pre = document.createElement("pre");
        pre.textContent = fix.code || "";
        card.append(header, pre);
        results.append(card);
      });
    }
    const cardHref = window.ScoreCard ? window.ScoreCard.cardUrl(report, location.origin) : null;
    if (cardHref) {
      const share = el("p");
      share.className = "share-card";
      const a = document.createElement("a");
      a.href = cardHref;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = "Share score card";
      share.append(a, el("span", " · a one-page card you can send or print"));
      results.append(share);
    }
    if (report.notes && report.notes.length) {
      const list = document.createElement("ul");
      list.className = "notes";
      for (const note of report.notes) list.append(el("li", note));
      results.append(list);
    }
  }

  function trim(n) {
    return String(Math.round(n * 100) / 100);
  }

  // Every number comes from report.legend, which the engine builds from the same values it scores with.
  function renderLegend(legend) {
    if (!legend || !Array.isArray(legend.rows) || !legend.rows.length) return null;
    const wrap = el("section");
    wrap.className = "legend";
    wrap.setAttribute("aria-label", "How the overall score is computed");
    wrap.append(el("h2", "How the score adds up"));
    const table = document.createElement("table");
    const caption = el("caption", legend.rule || "");
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const name of ["Category", "Score", "Weight", "Points"]) {
      const cell = el("th", name);
      cell.scope = "col";
      headRow.append(cell);
    }
    head.append(headRow);
    const body = document.createElement("tbody");
    for (const row of legend.rows) {
      const tr = document.createElement("tr");
      tr.append(el("th", row.label), el("td", String(row.score)), el("td", row.weight + "%"), el("td", trim(row.contribution)));
      tr.firstElementChild.scope = "row";
      body.append(tr);
    }
    const foot = document.createElement("tfoot");
    const total = document.createElement("tr");
    const label = el("th", "Total " + trim(legend.total) + " → rounded");
    label.colSpan = 3;
    label.scope = "row";
    total.append(label, el("td", String(legend.score)));
    foot.append(total);
    table.append(caption, head, body, foot);
    wrap.append(table);
    return wrap;
  }

  function renderError(message) {
    results.hidden = false;
    const heading = el("h2", "Audit stopped");
    heading.id = "report-heading";
    heading.tabIndex = -1;
    results.replaceChildren(heading, el("p", message));
  }

  // Height of anything pinned to the top of the viewport, so the report heading is not hidden under it.
  function stickyOffset() {
    let offset = 0;
    for (const node of document.querySelectorAll("header, nav, [role=banner]")) {
      const position = getComputedStyle(node).position;
      if (position === "fixed" || position === "sticky") offset = Math.max(offset, node.getBoundingClientRect().height);
    }
    return offset;
  }

  // Land on the verdict once the run is over. The old code focused the whole report from inside render(),
  // before the progress bar was hidden: focus() scrolled the tall section to its middle and hiding the bar
  // then shifted the layout again. This runs after both, once, and moves focus without letting it scroll.
  function landOnReport() {
    const heading = document.getElementById("report-heading");
    if (!(heading instanceof HTMLElement) || results.hidden) return;
    heading.focus({ preventScroll: true });
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    heading.style.scrollMarginTop = stickyOffset() + 8 + "px";
    heading.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  }

  async function copy(code, title) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(code);
      } else {
        const area = document.createElement("textarea");
        area.value = code;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.left = "-9999px";
        document.body.append(area);
        area.select();
        const ok = document.execCommand("copy");
        area.remove();
        if (!ok) throw new Error("copy failed");
      }
      copyStatus.textContent = "Copied " + title;
    } catch {
      copyStatus.textContent = "Copy failed. Select the snippet and copy it manually.";
    }
  }

  function el(tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }
})();
