"use strict";

const MOD_ICON = { text: "Aa", image: "◧", audio: "♪", video: "▶", pdf: "⎘" };

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Only a finite, non-negative number is formatted; provider strings or markup give null.
function fmtCtx(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
  if (n >= 1e6) return (Math.round((n / 1e6) * 10) / 10).toString().replace(/\.0$/, "") + "M";
  if (n >= 1000) return Math.round(n / 1000) + "K";
  return String(n);
}

// A numeric tag such as "Context 131K": skipped unless the value is a real number,
// and the formatted text is still escaped before it reaches innerHTML.
function numTag(label, n) {
  const v = n ? fmtCtx(n) : null;
  return v ? `<span class="tag">${esc(label)} <b>${esc(v)}</b></span>` : "";
}

function fmtDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);  // an invalid date does not throw, it formats as "Invalid Date"
  return isNaN(d) ? "—" : d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

const CATS = [
  { key: "all", label: "All", test: () => true },
  { key: "text", label: "Text", test: (m) => m.input_modalities.includes("text") },
  { key: "image", label: "Vision", test: (m) => m.input_modalities.includes("image") },
  { key: "audio", label: "Audio", test: (m) => m.input_modalities.includes("audio") || m.output_modalities.includes("audio") },
  { key: "video", label: "Video", test: (m) => m.input_modalities.includes("video") },
  { key: "reasoning", label: "Reasoning", test: (m) => m.reasoning },
  { key: "tools", label: "Tools", test: (m) => m.tool_call },
];

const SORTS = {
  name: (a, b) => a.name.localeCompare(b.name),
  context: (a, b) => (b.context_length || 0) - (a.context_length || 0),
  newest: (a, b) => (b.created || 0) - (a.created || 0),
};

const state = { models: [], filter: "all", q: "", sort: "name", portal: "https://portal.nousresearch.com" };

// Older snapshots may contain malformed lists. Use the same values for chips and cards.
function normalizeModalities(m) {
  for (const key of ["input_modalities", "output_modalities"]) {
    const list = m[key];
    if (!Array.isArray(list) || !list.every((x) => typeof x === "string" && x.trim())) m[key] = [];
  }
}

function modalityText(m) {
  const io = [...m.input_modalities, ...m.output_modalities.filter((o) => !m.input_modalities.includes(o))];
  if (io.length === 0) return m.modality || "—";
  return io.map((x) => (MOD_ICON[x] ? MOD_ICON[x] + " " + x : x)).join("  ·  ");
}

function cardHTML(m, i) {
  const tags = [];
  tags.push(numTag("Context", m.context_length));
  tags.push(numTag("Max out", m.max_completion_tokens));
  tags.push(`<span class="tag">${esc(modalityText(m))}</span>`);
  if (m.reasoning) tags.push(`<span class="tag">Reasoning</span>`);
  if (m.tool_call) tags.push(`<span class="tag">Tools</span>`);
  if (m.knowledge_cutoff) tags.push(`<span class="tag">Cutoff <b>${esc(m.knowledge_cutoff)}</b></span>`);
  if (m.supported_parameters) tags.push(`<span class="tag"><b>${esc(m.supported_parameters)}</b> params</span>`);
  if (m.expiration_date) tags.push(`<span class="tag warn">Expires ${esc(fmtDate(m.expiration_date))}</span>`);

  return `
<article class="card" style="animation-delay:${Math.min(i * 45, 500)}ms">
  <div class="card__top">
    <span class="provider">${esc(m.provider)}</span>
    <span class="free">free</span>
  </div>
  <h2>${esc(m.model || m.name)}</h2>
  <div class="id">${esc(m.id)}</div>
  <p class="desc">${esc(m.description)}</p>
  <div class="meta">${tags.join("")}</div>
  <div class="card__actions">
    <button type="button" data-copy="${esc(m.id)}" aria-label="Copy model id ${esc(m.id)}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>
      Copy id
    </button>
    <a href="${esc(m.url || state.portal)}" target="_blank" rel="noopener">
      Portal
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg>
    </a>
  </div>
</article>`;
}

function apply() {
  const cat = CATS.find((c) => c.key === state.filter) || CATS[0];
  const q = state.q.trim().toLowerCase();
  const by = SORTS[state.sort] || SORTS.name;

  let list = state.models.filter(cat.test);
  if (q) list = list.filter((m) => (m.name + " " + m.id + " " + m.provider + " " + m.description).toLowerCase().includes(q));
  list = [...list].sort(by);

  const total = state.models.length;
  document.getElementById("count").textContent =
    list.length === total && state.filter === "all" && !q
      ? `${total} models available free`
      : `${list.length} of ${total} models matched`;

  // All interpolated values pass through esc(); only our own literal markup is raw.
  document.getElementById("grid").innerHTML = list.map(cardHTML).join("");
  document.getElementById("empty").hidden = list.length > 0;
  wireCopy();
}

async function copyId(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    try {
      ta.select();
      return document.execCommand("copy") === true;
    } catch {
      return false;
    } finally {
      ta.remove();
    }
  }
}

function wireCopy() {
  document.querySelectorAll("[data-copy]").forEach((btn) => {
    const node = btn.lastChild;
    const original = node.textContent;
    let timer;
    btn.addEventListener("click", async () => {
      const copied = await copyId(btn.dataset.copy);
      clearTimeout(timer);
      if (copied) btn.classList.add("copied");
      else btn.classList.remove("copied");
      node.textContent = copied ? " Copied" : " Copy failed";
      timer = setTimeout(() => {
        btn.classList.remove("copied");
        node.textContent = original;
      }, 1200);
    });
  });
}

function renderStats(data) {
  const biggest = data.models.reduce((a, m) => Math.max(a, m.context_length || 0), 0);
  const items = [
    { v: data.count, ember: true, l: "free models" },
    { v: data.total_models, l: "on the portal" },
    { v: fmtCtx(biggest), l: "largest context" },
    { v: fmtDate(data.generated_at), l: "data updated" },
  ];
  document.getElementById("stats").innerHTML = items
    .map((s) => `<div class="stat"><b class="${s.ember ? "ember" : ""}">${esc(s.v)}</b><span>${esc(s.l)}</span></div>`)
    .join("");
}

function renderChips() {
  const present = CATS.filter((c) => c.key === "all" || state.models.some(c.test));
  document.getElementById("chips").innerHTML = present
    .map((c) => `<button class="chip" data-cat="${c.key}" aria-pressed="${c.key === state.filter}">${c.label}</button>`)
    .join("");
  document.querySelectorAll(".chip").forEach((btn) =>
    btn.addEventListener("click", () => {
      state.filter = btn.dataset.cat;
      document.querySelectorAll(".chip").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.cat === state.filter)));
      apply();
    })
  );
}

async function init() {
  try {
    const res = await fetch("data/models.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    state.models = data.models || [];
    state.models.forEach(normalizeModalities);
    state.portal = data.portal || state.portal;
    renderStats(data);
    renderChips();
    document.getElementById("q").addEventListener("input", (e) => {
      state.q = e.target.value;
      apply();
    });
    document.getElementById("sort").addEventListener("change", (e) => {
      state.sort = e.target.value;
      apply();
    });
    apply();
  } catch (err) {
    document.getElementById("count").textContent = "";
    document.getElementById("grid").innerHTML =
      `<p class="empty">Could not load the model data (<code>data/models.json</code>). ` +
      `If you opened this file directly, serve it over HTTP instead.</p>`;
  }
}

init();
