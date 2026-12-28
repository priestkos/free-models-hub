// Builds data/models.json: every "Stealth" model the four providers are serving
// right now — OpenRouter, OpenCode (Zen + Go), Nous Portal and Command Code.
//
// A model counts as Stealth when its id starts with `stealth/` (or its display
// name starts with "Stealth"). Only live provider APIs are read, so a model that
// is listed on a docs page but not actually served is not included.
//
// Fail-fast on purpose: if any provider API errors, the script exits non-zero
// and the previous snapshot is kept, rather than publishing a partial list that
// silently drops a provider.
//
// No dependencies — Node 18+ global fetch.
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readCatalog } from "../../scripts/read-catalog.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DEFAULT_OUT = resolve(ROOT, "data/models.json");
// Covers the whole request, body included: a provider that stalls or drips fails the script,
// which then writes nothing and keeps the last good catalog.
const FETCH_DEADLINE_MS = 30_000;

const PROVIDERS = [
  {
    key: "openrouter",
    label: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1/models",
    url: (id) => `https://openrouter.ai/${id}`,
  },
  {
    key: "opencode",
    label: "OpenCode Zen",
    endpoint: "https://opencode.ai/zen/v1/models",
    url: () => "https://opencode.ai/docs/zen",
  },
  {
    key: "opencode-go",
    label: "OpenCode Go",
    endpoint: "https://opencode.ai/zen/go/v1/models",
    url: () => "https://opencode.ai/docs/zen",
  },
  {
    key: "nous-portal",
    label: "Nous Portal",
    endpoint: "https://inference-api.nousresearch.com/v1/models",
    url: () => "https://portal.nousresearch.com",
  },
  {
    key: "commandcode",
    label: "Command Code",
    endpoint: "https://api.commandcode.ai/provider/v1/models",
    url: () => "https://commandcode.ai/models",
  },
];

// A price is a finite, non-negative number or a plain decimal string. null, blanks,
// booleans, arrays, hex, negative or non-finite values are unknown (null), never $0 —
// Number(null), Number("") and Number(false) would all silently read as free.
const PRICE_RE = /^\s*(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?\s*$/i;
const num = (x) => {
  if (typeof x === "number") return Number.isFinite(x) && x >= 0 ? x : null;
  if (typeof x === "string" && PRICE_RE.test(x)) {
    const n = Number(x);
    // A nonzero decimal that underflows to zero is unknown, not free.
    return Number.isFinite(n) && !(n === 0 && /[1-9]/.test(x.split(/[eE]/)[0])) ? n : null;
  }
  return null;
};

// Token counts (context, max output) must be finite non-negative numbers; anything
// else from the provider (strings, markup, objects) is dropped as unknown.
const count = (x) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null);

// Refuse an empty or reshaped response, so a bad 200 never replaces the last good catalog.
function dataOf(body, what) {
  const list = body && body.data;
  if (!Array.isArray(list) || !list.length || !list.every((m) => m && typeof m.id === "string")) {
    throw new Error(`${what}: expected a non-empty data[] of models with string ids`);
  }
  return list;
}

const isStealth = (m) => /^stealth\//i.test(m.id || "") || /^stealth\b/i.test(m.name || "");

// Each API reports a different shape; normalise to one record.
function shape(p, m) {
  const pricing = m.pricing && typeof m.pricing === "object" ? m.pricing : null;
  const prompt = pricing ? num(pricing.prompt) : null;
  const completion = pricing ? num(pricing.completion) : null;
  const endpoints = Array.isArray(m.supported_endpoints) ? m.supported_endpoints : [];
  const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
  return {
    id: m.id,
    name: m.name || m.id,
    provider_key: p.key,
    provider: p.label,
    description: (m.description || "").trim(),
    context_length: count(m.context_length) ?? count(m.context),
    // Price per token in USD as reported by the provider; null = not reported.
    price: prompt === null && completion === null ? null : { prompt, completion },
    endpoints,
    reasoning: typeof m.reasoning === "boolean" ? m.reasoning : !!(m.reasoning && (m.reasoning.default_enabled || m.reasoning.mandatory)),
    tool_call: params.includes("tools") || !!m.tool_call,
    url: p.url(m.id),
  };
}

async function getJSON(url) {
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(FETCH_DEADLINE_MS) });
  if (!res.ok) throw new Error(`${url} -> ${res.status} ${res.statusText}`);
  return readCatalog(res);
}

// bodies: one /models response body per PROVIDERS entry, in order.
export function build(bodies) {
  const models = [];
  const providers = PROVIDERS.map((p, i) => {
    const all = dataOf(bodies[i], p.label);
    const found = all.filter(isStealth).map((m) => shape(p, m));
    models.push(...found);
    return {
      key: p.key,
      label: p.label,
      endpoint: p.endpoint,
      live_count: all.length,
      count: found.length,
    };
  });

  models.sort((a, b) => a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name));

  const out = {
    generated_at: new Date().toISOString(),
    sources: PROVIDERS.map((p) => p.endpoint),
    count: models.length,
    providers,
    models,
  };
  return out;
}

export async function main(OUT = DEFAULT_OUT) {
  const out = build(await Promise.all(PROVIDERS.map((p) => getJSON(p.endpoint))));
  const { models, providers } = out;

  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
  console.log(
    `Wrote ${models.length} Stealth models -> ${OUT}\n` +
      providers.map((p) => `  ${p.label}: ${p.count} (of ${p.live_count} live)`).join("\n")
  );
}

// Run only as a script, so the tests can import build() without fetching.
if (resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
