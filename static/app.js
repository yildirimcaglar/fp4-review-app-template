// The review app's page. It shows everything from the cases and the agents as plain text, so neither
// can add links, images, or buttons to the page.
const $ = id => document.getElementById(id);
const STATUS = { new: "New", running: "Working", needs_review: "Needs you", closed: "Closed", failed: "Stopped" };
const STEPS = ["Received", "Agents working", "Your decision", "Closed"];
const PAGE_SIZE = 25, MAX_START = 10;      // cases per page, and the most cases that can be started at once
const ATTENTION = { needs_review: 0, failed: 1, running: 2, new: 3, closed: 4 };
let config, cases = [], filter = "all", pageNumber = 1, selected = new Set();
let current = null, record = null, source = null, sourceCase = null, loading = 0;

// ---- helpers ----

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined && text !== null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function newWorkspace() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join("");
}

let workspace = "";
function loadWorkspace(fresh) {
  let saved = "";
  try { saved = localStorage.getItem("workspace") || ""; } catch (e) {}
  workspace = fresh || !/^[0-9a-f]{32}$/.test(saved) ? newWorkspace() : saved;
  try { localStorage.setItem("workspace", workspace); } catch (e) {}
}

async function api(path, body) {
  const options = { headers: { "X-Workspace": workspace } };
  if (body !== undefined) {
    options.method = "POST";
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Something went wrong. Try again.");
  return data;
}

function verdictTag(verdict) {
  if (verdict === "none") return el("span", "No violation", "tag ok");
  if (verdict === "unclear") return el("span", "Unclear", "tag ask");
  const tier = config.tiers.find(t => t.id === verdict);
  return tier ? el("span", `${tier.id} ${tier.name}`, `tag l${tier.level}`) : el("span", verdict, "tag");
}

function ruleButton(id) {
  const rule = config.rules[id];
  if (!rule) return el("strong", id);
  const b = el("button", `${id} ${rule.title}`, "rule");
  b.type = "button";
  b.addEventListener("click", () => {
    const tier = config.tiers.find(t => t.id === rule.tier);
    $("rule-title").textContent = `${id} ${rule.title}`;
    $("rule-tier").textContent = tier ? `${tier.id} ${tier.name}` : rule.tier;
    $("rule-text").textContent = rule.text;
    $("rule").showModal();
  });
  return b;
}

function outcomeLabel(id) {
  return (config.outcomes.find(o => o.id === id) || { label: id }).label;
}

// Show text with the quoted parts marked.
function marked(text, quotes) {
  const out = document.createDocumentFragment();
  const found = quotes.map(q => [text.indexOf(q), q.length]).filter(([at]) => at >= 0).sort((a, b) => a[0] - b[0]);
  let end = 0;
  for (const [at, length] of found) {
    if (at < end) continue;
    out.append(text.slice(end, at), el("mark", text.slice(at, at + length)));
    end = at + length;
  }
  out.append(text.slice(end));
  return out;
}

// ---- the queue ----

async function loadQueue() {
  cases = await api("/api/cases");
  drawQueue();
}

// The cases that match the filter and the search, in the chosen order.
function visible() {
  const words = $("search").value.trim().toLowerCase(), sort = $("sort").value;
  const shown = cases.filter(c => (filter === "all" || c.status === filter) &&
    `${c.title} ${c.subtitle} ${c.id}`.toLowerCase().includes(words));
  if (sort === "attention") shown.sort((a, b) => ATTENTION[a.status] - ATTENTION[b.status]);
  if (sort === "updated") shown.sort((a, b) => (b.updated || "").localeCompare(a.updated || ""));
  return shown;      // "id" keeps the order from load_cases()
}

// A time as "5 min ago", "3 h ago", or a date.
function ago(time) {
  if (!time) return "";
  const minutes = Math.round((Date.now() - new Date(time)) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
  return new Date(time).toLocaleDateString();
}

function statusTag(c) {
  if (c.status === "closed" && c.verdict) return verdictTag(c.verdict);
  return el("span", STATUS[c.status], c.status === "needs_review" ? "tag ask" : c.status === "failed" ? "tag l3" : "tag");
}

function drawQueue() {
  const groups = [["all", "All"], ["needs_review", "Needs you"], ["running", "Working"], ["new", "New"],
                  ["failed", "Stopped"], ["closed", "Closed"]];
  $("filters").replaceChildren(...groups.map(([id, name]) => {
    const count = id === "all" ? cases.length : cases.filter(c => c.status === id).length;
    const b = el("button", name);
    b.append(" ", el("span", String(count), id === "needs_review" && count ? "count alert" : "count"));
    b.type = "button";
    b.setAttribute("aria-pressed", String(filter === id));
    b.addEventListener("click", () => { filter = id; pageNumber = 1; drawQueue(); });
    return b;
  }));

  const shown = visible(), pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  pageNumber = Math.min(pageNumber, pages);
  const first = (pageNumber - 1) * PAGE_SIZE, onPage = shown.slice(first, first + PAGE_SIZE);
  const startable = new Set(cases.filter(c => ["new", "failed"].includes(c.status)).map(c => c.id));
  for (const id of [...selected]) if (!startable.has(id)) selected.delete(id);

  $("rows").replaceChildren(...onPage.map(c => {
    const tr = el("tr"), check = el("td", undefined, "check"), name = el("td"), link = el("a", c.title);
    tr.dataset.status = c.status;
    if (startable.has(c.id)) {
      const box = el("input");
      box.type = "checkbox";
      box.checked = selected.has(c.id);
      box.setAttribute("aria-label", `Select ${c.title}`);
      box.addEventListener("change", () => { box.checked ? selected.add(c.id) : selected.delete(c.id); drawBulk(onPage, startable); });
      check.append(box);
    }
    link.href = `#case=${encodeURIComponent(c.id)}`;
    name.append(link, " ", el("span", c.id, "id"));
    const status = el("td");
    status.append(statusTag(c));
    tr.append(check, name, el("td", c.subtitle, "narrow-hide muted"), status,
              el("td", ago(c.updated), "narrow-hide updated small muted"));
    tr.addEventListener("click", event => { if (event.target.tagName !== "INPUT" && event.target.tagName !== "A") location.hash = link.hash; });
    return tr;
  }));
  // the Updated column appears only when a case on this page has been updated
  document.querySelector("table.cases").classList.toggle("no-updates", !onPage.some(c => c.updated));
  $("no-rows").hidden = onPage.length > 0;
  $("page-info").textContent = shown.length ? `${first + 1} to ${first + onPage.length} of ${shown.length}` : "";
  $("prev-page").disabled = pageNumber <= 1;
  $("next-page").disabled = pageNumber >= pages;
  drawBulk(onPage, startable);
}

function drawBulk(onPage, startable) {
  const canSelect = onPage.filter(c => startable.has(c.id));
  $("select-page").disabled = !canSelect.length;
  $("select-page").checked = canSelect.length > 0 && canSelect.every(c => selected.has(c.id));
  $("start-selected").hidden = !selected.size;
  $("start-selected").disabled = !selected.size || selected.size > MAX_START;
  $("start-selected").textContent = selected.size ? `Start ${selected.size} selected` : "Start selected";
  $("bulk-note").textContent = selected.size > MAX_START ? `You can start at most ${MAX_START} cases at once.` : "";
}

async function startSelected() {
  const ids = [...selected];
  $("start-selected").disabled = true;
  let started = 0, problem = "";
  for (const id of ids) {
    try { await api(`/api/cases/${encodeURIComponent(id)}/run`, {}); started++; selected.delete(id); }
    catch (e) { problem = e.message; }
  }
  await loadQueue();
  $("bulk-note").textContent = `Started ${started} of ${ids.length}.` + (problem ? ` ${problem}` : "");
}

// ---- one case ----

async function open(id, focus = true) {
  const request = ++loading;
  const data = await api(`/api/cases/${encodeURIComponent(id)}`);
  if (request !== loading) return;
  if (current !== id) $("decision-card").replaceChildren();
  current = id;
  record = data.record;
  drawCase(data.case);
  drawCaseNav();
  if (focus) { $("content").focus({ preventScroll: true }); window.scrollTo(0, 0); }
  if (record.status === "running") listen(); else stopListening();
}

function stopListening() {
  if (source) source.close();
  source = sourceCase = null;
}

function listen() {
  if (source && sourceCase === current) return;
  stopListening();
  const id = current;
  sourceCase = id;
  source = new EventSource(`/api/cases/${encodeURIComponent(id)}/stream?workspace=${workspace}&after=${record.events.length}`);
  const mine = source;
  source.onmessage = message => {
    if (mine !== source || current !== id) return;
    record.events.push(JSON.parse(message.data));
    drawActivity();
    drawProgress();
  };
  const refresh = () => {
    if (mine !== source) return;
    stopListening();
    // a new stream starts from the number of events the page already has
    setTimeout(() => { if (current === id) { open(id, false).catch(() => {}); loadQueue().catch(() => {}); } }, 300);
  };
  source.addEventListener("done", refresh);
  source.onerror = () => { if (mine === source) { stopListening(); setTimeout(() => { if (current === id) open(id, false).catch(() => {}); }, 2000); } };
}

function drawCase(item) {
  const r = record.result, quotes = (r ? r.findings : []).filter(f => f.status !== "not_broken").map(f => f.quote).filter(Boolean);
  $("case-title").textContent = item.title;
  $("case-sub").textContent = [item.subtitle, item.id].filter(Boolean).join(", ");
  $("item-title").textContent = `The ${config.item}`;
  $("fields").replaceChildren(...item.fields.flatMap(f => {
    const dd = el("dd");
    dd.append(marked(String(f.value), quotes));
    return [el("dt", f.label), dd];
  }));
  drawSteps();
  drawProgress();
  drawDecision(item);
  drawEvidence();
  drawActivity();
  $("history-card").hidden = !record.history.length;
  $("history").replaceChildren(...record.history.map(h => {
    const li = el("li", h.text);
    li.append(el("div", new Date(h.time).toLocaleString(), "small muted"));
    return li;
  }));
  fitColumns();
}

// Before the agents start, the left column is empty, so the case gets the full width.
function fitColumns() {
  const left = document.querySelector(".columns > div:first-child");
  document.querySelector(".columns").classList.toggle("single", ![...left.children].some(card => !card.hidden));
}

function drawSteps() {
  const now = { new: 0, running: 1, failed: 1, needs_review: 2, closed: 3 }[record.status];
  const reviewed = record.history.some(h => h.text.startsWith("The reviewer"));
  $("steps").replaceChildren(...STEPS.map((name, n) => {
    let text = name;
    if (n === 2 && now === 3 && !reviewed) text = "No decision needed";
    const s = el("span", text, n < now ? "done" : n === now ? "now" : "");
    s.setAttribute("role", "listitem");
    if (n === now) s.setAttribute("aria-current", "step");
    return s;
  }));
  $("status").textContent = {
    new: `The agents haven't looked at this ${config.item} yet.`,
    running: "The agents are working. You don't need to do anything yet.",
    needs_review: "The agents need your decision.",
    closed: record.result && record.result.outcome ? record.result.outcome : "This case is closed.",
    failed: `The agents stopped before they finished. ${record.error || ""}`,
  }[record.status];
  $("start").hidden = !["new", "failed"].includes(record.status);
  $("start").textContent = record.status === "failed" ? "Start again" : "Start the review";
}

function drawDecision(item) {
  const card = $("decision-card"), r = record.result;
  const key = `${item.id}:${record.status}:${r ? r.request_id : ""}`;
  card.hidden = !r || record.status === "running";
  if (card.hidden) { card.dataset.key = ""; return; }
  // don't clear what the reviewer is typing
  if (card.dataset.key === key && card.childElementCount) return;
  card.dataset.key = key;
  const asking = record.status === "needs_review";
  card.className = (asking ? "card ask" : "card") + (arriving ? " arrive" : "");
  card.replaceChildren();

  const verdict = asking ? r.verdict : r.final_verdict || r.verdict;
  const head = el("div", undefined, "row");
  head.append(el("h3", asking ? "Your decision" : "Result"), verdictTag(verdict));
  card.append(head, el("p", r.summary));
  if (!asking && r.final_verdict && r.final_verdict !== r.verdict) {
    const p = el("p", "The agents proposed ", "muted");
    p.append(verdictTag(r.verdict), ". The reviewer changed it.");
    card.append(p);
  }
  if (r.rules.length) {
    const p = el("p", "Rules the agents found broken: ");
    r.rules.forEach((id, n) => p.append(n ? ", " : "", ruleButton(id)));
    card.append(p);
  }
  if (r.confidence) card.append(el("p", `The agents' confidence: ${r.confidence}`, "muted"));
  if (!asking) return;

  if (r.why_review) card.append(el("p", `Why you were asked: ${r.why_review}`));
  if (r.action) {
    const box = el("div", undefined, "proposal");
    box.append(el("strong", "Proposed action: "), r.action, el("div", "Nothing happens unless you approve it.", "small muted"));
    card.append(box);
  }

  const form = el("form"), buttons = el("div", undefined, "actions"), error = el("p", "", "error");
  error.setAttribute("role", "alert");
  const approve = el("button", "Approve", "primary"), disagree = el("button", "Choose a different outcome");
  approve.type = disagree.type = "button";
  const choice = el("div");
  const outcomeText = el("label", "What is the correct outcome?"), outcome = el("select");
  const reasonText = el("label", "Why? The agents will use your reason in later cases."), reason = el("textarea");
  outcome.id = "outcome"; outcomeText.htmlFor = "outcome";
  reason.id = "reason"; reasonText.htmlFor = "reason"; reason.maxLength = 2000;
  outcome.append(new Option("Choose one", ""), ...config.outcomes.map(o => new Option(o.label, o.id)));
  const save = el("button", "Save my decision", "primary");
  save.type = "submit";
  choice.append(outcomeText, outcome, reasonText, reason);
  const saveRow = el("div", undefined, "actions");
  saveRow.append(save);
  choice.append(saveRow);
  choice.hidden = Boolean(r.action);
  if (r.action) buttons.append(approve, disagree);
  form.append(buttons, choice, error);
  card.append(form);

  form.addEventListener("input", () => { error.textContent = ""; });
  disagree.addEventListener("click", () => { choice.hidden = false; disagree.hidden = true; outcome.focus(); });
  const send = async body => {
    error.textContent = "";
    for (const b of [approve, disagree, save]) b.disabled = true;
    try {
      await api(`/api/cases/${encodeURIComponent(item.id)}/decision`, { request_id: r.request_id, ...body });
      await open(item.id, false);
      loadQueue();
    } catch (e) {
      error.textContent = e.message;
      for (const b of [approve, disagree, save]) b.disabled = false;
    }
  };
  approve.addEventListener("click", () => send({ approved: true }));
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!outcome.value || !reason.value.trim()) { error.textContent = "Choose an outcome, and give your reason."; return; }
    send({ approved: false, outcome: outcome.value, reason: reason.value });
  });
}

function drawEvidence() {
  const r = record.result, show = r && record.status !== "running";
  $("evidence-card").hidden = !show || !r.findings.length;
  $("precedent-card").hidden = !show || !r.precedents.length;
  if (!show) return;
  const order = { broken: 0, unclear: 1, not_broken: 2 };
  const names = { broken: ["Broken", "tag l3"], unclear: ["Unclear", "tag ask"], not_broken: ["Not broken", "tag ok"] };
  const boxes = [...r.findings].sort((a, b) => order[a.status] - order[b.status]).map(f => {
    const box = el("div", undefined, "finding"), head = el("div", undefined, "row");
    const [name, cls] = names[f.status] || [f.status, "tag"];
    head.append(ruleButton(f.rule), el("span", name, cls));
    box.append(head, el("p", f.evidence));
    if (f.quote) box.append(el("p", `“${f.quote}”`, "quote"));
    if (f.source) box.append(el("p", `Source: ${f.source}`, "small muted"));
    box.append(el("p", `Found by: ${f.agent}`, "small muted"));
    return box;
  });
  // the rules that were not broken are one click away, so the problems are easy to see
  const problems = r.findings.filter(f => f.status !== "not_broken").length, fine = boxes.slice(problems);
  const wasOpen = Boolean($("evidence").querySelector("details.fine[open]"));
  $("evidence").replaceChildren(...boxes.slice(0, problems));
  if (!problems) $("evidence").append(el("p", "The agents found no broken or unclear rules."));
  if (fine.length) {
    const d = el("details", undefined, "fine");
    d.open = wasOpen;
    d.append(el("summary", `Rules not broken (${fine.length})`), ...fine);
    $("evidence").append(d);
  }
  $("precedents").replaceChildren(...r.precedents.map(decisionItem));
}

function drawActivity() {
  $("activity-card").hidden = !record.events.length;
  fitColumns();
  const open = new Set([...$("activity").querySelectorAll("details[open]")].map(d => d.dataset.n));
  $("activity").replaceChildren(...record.events.map((e, n) => {
    const last = n === record.events.length - 1 && record.status === "running";
    const li = el("li", undefined, [e.kind === "tool" ? "tool" : e.kind === "finding" ? "finding-line" : "", last ? "working" : ""].join(" ").trim());
    li.append(el("strong", e.agent), " ", e.kind === "tool" ? el("code", e.text) : el("span", e.text));
    if (e.detail) {
      const d = el("details");
      d.dataset.n = n;
      d.open = open.has(String(n));
      d.append(el("summary", "Show details"), el("pre", e.detail));
      li.append(d);
    }
    return li;
  }));
}

// ---- the agents' progress ----
// engine.py can list its agents in CONFIG["agents"], in the order they usually work. Agents that aren't listed are
// added as they appear in the activity. An agent is done once it has spoken and someone else has spoken after it,
// and "not called" if a later agent has spoken and it never did.

let arriving = false;      // true while this case's progress gives way to the agents' result

function agentStates() {
  const declared = config.agents || [], running = record.status === "running";
  const seen = [...new Set(record.events.map(e => e.agent))];
  const names = [...declared, ...seen.filter(a => !declared.includes(a))];
  const last = record.events.length ? record.events[record.events.length - 1].agent : null;
  const furthest = Math.max(-1, ...seen.map(a => names.indexOf(a)));
  return names.map((name, n) => ({
    name,
    state: seen.includes(name) ? (name === last && running ? "active" : "done") : n < furthest || !running ? "skipped" : "waiting",
  }));
}

function progressValue(states) {
  if (record.status !== "running") return 1;
  if (!(config.agents || []).length) return Math.min(0.9, 1 - Math.exp(-record.events.length / 8));
  const furthest = states.reduce((m, s, n) => s.state === "done" || s.state === "active" ? n : m, -1);
  return Math.min(0.9, Math.max(0.03, (furthest + 0.5) / states.length));
}

function drawProgress() {
  const card = $("progress-card"), running = record.status === "running";
  arriving = !card.hidden && !running && record.status !== "failed" && card.dataset.case === current;
  if (!running && !arriving) { card.hidden = true; field.stop(); return; }
  card.hidden = false;
  card.dataset.case = current;
  const states = agentStates();
  const label = { done: "done", active: "working", waiting: "waiting", skipped: "not called" };
  $("agents").replaceChildren(...states.map(({ name, state }) => {
    const chip = el("span", undefined, `agent ${state}`);
    chip.setAttribute("role", "listitem");
    chip.title = label[state];
    chip.append(el("i"), name, el("span", `, ${label[state]}`, "sr"));
    return chip;
  }));
  const value = progressValue(states);
  $("progress-bar").style.width = `${Math.round(value * 100)}%`;
  const active = states.find(s => s.state === "active"), next = states.find(s => s.state === "waiting");
  $("field-caption").textContent = !running ? "Done" : active ? `${active.name} is working` : next ? `Waiting for ${next.name}` : "Working";
  field.start();
  field.set(value);
  if (arriving) {
    setTimeout(() => {
      if (record && record.status !== "running" && card.dataset.case === current) { card.hidden = true; field.stop(); fitColumns(); }
    }, 900);
  }
}

// A field of dots in the accent color. While the agents work it is noise, and each agent that finishes clears more of
// it, until it shows the outline of the card that comes next. With reduced motion, it changes only when they finish.
const field = (() => {
  const canvas = $("field"), ctx = canvas.getContext("2d"), still = matchMedia("(prefers-reduced-motion: reduce)");
  let cells = [], w = 0, h = 0, target = 0, shown = 0, frame = 0, color = "#1e5b57";

  function shape(x, y) {     // a card: an edge, a heading, a tag, lines of text, and a button
    const L = 30, T = 26, R = w - 30, B = h - 44;
    if (x < L || x > R || y < T || y > B) return 0;
    const edge = Math.min(x - L, R - x, y - T, B - y) < 8 ? 0.7 : 0;
    const top = y > T + 16 && y < T + 31;
    const head = top && x > L + 16 && x < L + 0.42 * (R - L) ? 1 : 0;
    const tag = top && x > R - 110 && x < R - 16 ? 0.8 : 0;
    const line = n => y > T + 50 + n * 24 && y < T + 59 + n * 24 && x > L + 16 && x < R - 16 - (n * 53 % 140);
    const text = [0, 1, 2, 3].some(line) && y < B - 46 ? 0.55 : 0;
    const button = y > B - 38 && y < B - 14 && x > L + 16 && x < L + 120 ? 0.9 : 0;
    return Math.max(edge, head, tag, text, button, 0.05);
  }
  function layout() {
    const box = canvas.getBoundingClientRect(), ratio = devicePixelRatio || 1;
    if (!box.width) return;
    w = box.width; h = box.height;
    canvas.width = w * ratio; canvas.height = h * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    cells = [];
    for (let y = 4.5; y < h; y += 9) for (let x = 4.5; x < w; x += 9) cells.push({ x, y, s: shape(x, y), n: Math.random() });
  }
  function draw(time) {
    shown += still.matches ? target - shown : (target - shown) * 0.04;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = color;
    for (const c of cells) {
      if (!still.matches && Math.random() < 0.08 * (1 - shown) + 0.005) c.n = Math.random();
      const drift = 0.5 + 0.5 * Math.sin(time / 700 + c.x / 60 + c.y / 90);
      const v = shown * c.s + (1 - shown) * c.n * (0.35 + 0.4 * drift);
      if (v < 0.08) continue;
      const r = 0.6 + v * 2.6;
      ctx.globalAlpha = Math.min(1, 0.25 + v);
      ctx.fillRect(c.x - r, c.y - r, r * 2, r * 2);
    }
    ctx.globalAlpha = 1;
    if (!still.matches) frame = requestAnimationFrame(draw);
  }
  new ResizeObserver(() => { if (frame || still.matches) layout(); }).observe(canvas);
  return {
    start() {
      if (frame) return;
      color = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || color;
      layout();
      if (!still.matches) frame = requestAnimationFrame(draw);
    },
    set(value) { target = value; if (still.matches) draw(0); },
    stop() { cancelAnimationFrame(frame); frame = 0; shown = target = 0; },
  };
})();

// ---- past decisions ----

function decisionItem(d) {
  const li = el("li", undefined, ""), head = el("div", undefined, "row");
  head.append(el("strong", d.title), d.changed ? el("span", "Changed by a reviewer", "tag ask") : el("span", d.decided_by, "tag"));
  const p = el("p");
  if (d.rule === "none") p.append("No violation");      // a case with no broken or unclear rules
  else p.append(ruleButton(d.rule), `: ${d.outcome === d.rule ? "broken" : d.outcome === "none" ? "no violation" : outcomeLabel(d.outcome)}`);
  li.append(head, p, el("p", d.reason, "muted"));
  return li;
}

async function showPast() {
  const list = await api("/api/past-decisions");
  $("past").replaceChildren(...(list.length ? list.map(d => {
    const card = el("div", undefined, "card"), ul = el("ul", undefined, "plain");
    ul.append(decisionItem(d));
    card.append(ul);
    return card;
  }) : [el("p", "There are no past decisions yet. They will appear here as cases are decided.")]));
}

// ---- pages ----

function page(name) {
  for (const n of ["queue", "case", "past"]) $(`${n}-page`).hidden = n !== name;
  const nav = name === "past" ? "past" : "queue";
  for (const n of ["queue", "past"]) {
    if (n === nav) $(`nav-${n}`).setAttribute("aria-current", "page"); else $(`nav-${n}`).removeAttribute("aria-current");
  }
  if (name !== "case") { stopListening(); field.stop(); $("progress-card").hidden = true; loading++; current = record = null; }
  if (name === "past") showPast().catch(e => { $("past").replaceChildren(el("p", e.message, "error")); });
}

// The address says what to show: #case=<id> for one case, and nothing for the queue.
function route() {
  const hash = location.hash.slice(1);
  if (hash.startsWith("case=")) {
    page("case");
    open(decodeURIComponent(hash.slice(5))).catch(e => { $("status").textContent = e.message; });
  } else if (hash !== "content") {
    page("queue");
    drawQueue();
  }
}

// Previous and next follow the queue as it was filtered and sorted.
function drawCaseNav() {
  const ids = visible().map(c => c.id), at = ids.indexOf(current);
  for (const [button, step] of [["prev-case", -1], ["next-case", 1]]) {
    const id = at >= 0 ? ids[at + step] : undefined;
    $(button).disabled = !id;
    $(button).onclick = () => { if (id) location.hash = `case=${encodeURIComponent(id)}`; };
  }
}

// ---- start ----

$("search").addEventListener("input", () => { pageNumber = 1; drawQueue(); });
$("sort").addEventListener("change", () => { pageNumber = 1; drawQueue(); });
$("prev-page").addEventListener("click", () => { pageNumber--; drawQueue(); window.scrollTo(0, 0); });
$("next-page").addEventListener("click", () => { pageNumber++; drawQueue(); window.scrollTo(0, 0); });
$("select-page").addEventListener("change", event => {
  const want = event.target.checked;      // read it first: each row's change redraws this checkbox
  for (const box of $("rows").querySelectorAll("input[type=checkbox]")) {
    if (box.checked !== want) { box.checked = want; box.dispatchEvent(new Event("change")); }
  }
});
$("start-selected").addEventListener("click", () => startSelected().catch(e => { $("bulk-note").textContent = e.message; }));
$("nav-queue").addEventListener("click", () => { if (location.hash) location.hash = ""; else route(); });
$("nav-past").addEventListener("click", () => { history.pushState(null, "", location.pathname); page("past"); });
$("back").addEventListener("click", event => { event.preventDefault(); location.hash = ""; });
$("rule-close").addEventListener("click", () => $("rule").close());
window.addEventListener("hashchange", route);
$("reset").addEventListener("click", () => {
  if (!confirm("Start over with a new queue and no changes to past decisions?")) return;
  loadWorkspace(true);
  selected.clear();
  location.hash = "";
  loadQueue().then(route);
});
$("start").addEventListener("click", async () => {
  const id = current;
  $("start").disabled = true;
  try {
    await api(`/api/cases/${encodeURIComponent(id)}/run`, {});
    if (current === id) await open(id, false);
    loadQueue();
  } catch (e) { $("status").textContent = e.message; }
  $("start").disabled = false;
});

(async () => {
  try {
    config = await api("/api/config");
    if (config.workspaces) loadWorkspace(false);
    $("reset").hidden = !config.workspaces;
    document.title = $("title").textContent = config.title;
    $("intro").textContent = config.intro;
    $("subtitle-head").textContent = config.subtitle_label || "Category";
    $("how").replaceChildren(...[`Choose a ${config.item} from the queue, and start the review. You can also select several and start them together.`,
      "Watch the agents gather evidence. Some cases close without you.",
      "When the agents need you, check the evidence. Approve their action, or choose a different outcome and say why.",
      "Your decision is saved, and the agents can use it in later cases."].map(text => el("li", text)));
    await loadQueue();
    route();
  } catch (e) { $("intro").textContent = e.message; }
})();

// other reviewers may be working on the same queue
setInterval(() => {
  if (document.hidden || !config) return;
  if (!$("queue-page").hidden) loadQueue().catch(() => {});
  if (current && record && record.status !== "running") open(current, false).catch(() => {});
}, 5000);
