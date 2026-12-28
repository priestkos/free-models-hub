// Builds data/models.json for the Nous Portal: every model priced $0 in / $0 out.
//
// Source: the Nous inference API (the model list the Portal serves).
// No dependencies — Node 18+ global fetch.
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readCatalog } from "../../scripts/read-catalog.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DEFAULT_OUT = resolve(ROOT, "data/models.json");
const API = "https://inference-api.nousresearch.com/v1/models";
// Covers the whole request, body included: a provider that stalls or drips fails the script,
// which then writes nothing and keeps the last good catalog.
const FETCH_DEADLINE_MS = 30_000;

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

function modalities(list, id) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || !list.every((x) => typeof x === "string" && x.trim())) {
    throw new Error(`${id}: expected modalities to be an array of nonblank strings`);
  }
  return list;
}

// Refuse an empty or reshaped response, so a bad 200 never replaces the last good catalog.
function dataOf(body, what) {
  const list = body && body.data;
  if (!Array.isArray(list) || !list.length || !list.every((m) => m && typeof m.id === "string")) {
    throw new Error(`${what}: expected a non-empty data[] of models with string ids`);
  }
  return list;
}

export function build(body) {
  const all = dataOf(body, "Nous");

  const models = all
    .filter((m) => {
      const p = m.pricing || {};
      return num(p.prompt) === 0 && num(p.completion) === 0;
    })
    .map((m) => {
      const arch = m.architecture || {};
      const tp = m.top_provider || {};
      const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
      const parts = String(m.name || m.id).split(": ");
      return {
        id: m.id,
        name: m.name || m.id,
        provider: parts.length > 1 ? parts[0].trim() : (m.id.includes("/") ? m.id.split("/")[0] : "Nous"),
        model: parts.length > 1 ? parts.slice(1).join(": ") : m.name || m.id,
        description: (m.description || "").trim(),
        context_length: count(m.context_length),
        max_completion_tokens: count(tp.max_completion_tokens),
        modality: arch.modality || null,
        input_modalities: modalities(arch.input_modalities, m.id),
        output_modalities: modalities(arch.output_modalities, m.id),
        knowledge_cutoff: m.knowledge_cutoff ?? null,
        created: m.created ?? null,
        expiration_date: m.expiration_date ?? null,
        hugging_face_id: m.hugging_face_id || null,
        canonical_slug: m.canonical_slug || null,
        reasoning: !!((m.reasoning || {}).default_enabled || (m.reasoning || {}).mandatory),
        tool_call: params.includes("tools"),
        supported_parameters: params.length,
        url: "https://portal.nousresearch.com",
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!models.length) throw new Error("Nous: no free models found, refusing to publish an empty catalog");

  const out = {
    generated_at: new Date().toISOString(),
    source: API,
    portal: "https://portal.nousresearch.com",
    total_models: all.length,
    count: models.length,
    models,
  };
  return out;
}

export async function main(OUT = DEFAULT_OUT) {
  const res = await fetch(API, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(FETCH_DEADLINE_MS) });
  if (!res.ok) throw new Error(`Nous API responded ${res.status} ${res.statusText}`);
  const out = build(await readCatalog(res));

  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
  console.log(`Wrote ${out.count} free models (of ${out.total_models}) -> ${OUT}`);
}

// Run only as a script, so the tests can import build() without fetching.
if (resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
