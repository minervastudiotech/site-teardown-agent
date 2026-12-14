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
      input.value = button.getAttribute("data-url") || "";
      input.focus();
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
      focusResults();
      return;
    }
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
    for (const category of report.categories || []) {
      const row = el("div");
      row.className = "cat";
      row.append(el("strong", category.label || ""), el("span", category.grade || ""), el("p", category.evidence || ""));
      row.lastElementChild.className = "evidence";
      results.append(row);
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
    if (report.notes && report.notes.length) {
      const list = document.createElement("ul");
      list.className = "notes";
      for (const note of report.notes) list.append(el("li", note));
      results.append(list);
    }
    focusResults();
  }

  function renderError(message) {
    results.hidden = false;
    results.replaceChildren(el("h2", "Audit stopped"), el("p", message));
    focusResults();
  }

  function focusResults() {
    if (results instanceof HTMLElement) results.focus();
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
