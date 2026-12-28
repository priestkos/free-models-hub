// Builds data/models.json: the free models available through OpenCode.
//
// Each provider has its OWN live gateway — OpenCode Zen and OpenCode Go are
// different endpoints — so availability is read per provider. Metadata and $0
// pricing come from the models.dev catalog that OpenCode itself uses. A model
// counts as free when its input and output cost are both 0, or (for models the
// catalog has not caught up on) when its id carries the `-free` suffix.
//
// No dependencies — Node 18+ global fetch.
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readCatalog } from "../../scripts/read-catalog.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DEFAULT_OUT = resolve(ROOT, "data/models.json");

const DEV_URL = "https://models.dev/api.json";
// Covers the whole request, body included: a provider that stalls or drips fails the script,
// which then writes nothing and keeps the last good catalog.
const FETCH_DEADLINE_MS = 30_000;

const PROVIDERS = [
  { key: "opencode", label: "OpenCode Zen", gateway: "https://opencode.ai/zen/v1/models" },
  { key: "opencode-go", label: "OpenCode Go", gateway: "https://opencode.ai/zen/go/v1/models" },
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

const isZeroCost = (m) => {
  const c = m.cost || {};
  return num(c.input) === 0 && num(c.output) === 0;
};

// Free-by-name fallback for models not yet in the models.dev catalog. Safe to
// apply here because every gateway listed above is OpenCode's own, and a model
// the catalog has not caught up on is still genuinely served at $0 when it
// carries the `-free` suffix.
const looksFree = (id) => /-free$/.test(id) || id === "big-pickle";

// Hand-supplied metadata for free models the catalog has not caught up on yet
// (sourced from the OpenCode Zen docs).
const OVERRIDES = {
  "jev-1.13-free": {
    name: "Jev 1.13 Free",
    description:
      "Returns structured decisions rather than free-form text, so it is not a replacement for a text-generating coding model.",
  },
};

// The docs link is rendered as an href, so only an https URL on opencode.ai (no
// credentials, default port) is kept; anything else (javascript:, data:, http:,
// look-alike hosts, malformed) becomes the fixed Zen docs page.
const DOC_FALLBACK = "https://opencode.ai/docs/zen";
function safeDoc(doc) {
  if (typeof doc !== "string") return DOC_FALLBACK;
  try {
    const u = new URL(doc);
    if (u.protocol === "https:" && u.hostname === "opencode.ai" && !u.username && !u.password && !u.port) return u.href;
  } catch {}
  return DOC_FALLBACK;
}

const titleCase = (id) =>
  id
    .split("-")
    .map((w) => (/^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");

function shape(providerKey, m) {
  const limit = m.limit || {};
  const mod = m.modalities || {};
  return {
    id: m.id,
    config_id: `${providerKey}/${m.id}`,
    name: m.name || titleCase(m.id),
    description: (m.description || "").trim(),
    context: count(limit.context),
    max_output: count(limit.output),
    input_modalities: modalities(mod.input, m.id),
    output_modalities: modalities(mod.output, m.id),
    reasoning: !!m.reasoning,
    tool_call: !!m.tool_call,
    attachment: !!m.attachment,
    open_weights: !!m.open_weights,
    release_date: m.release_date || null,
    last_updated: m.last_updated || null,
    canonical_model_id: m.canonical_model_id || null,
  };
}

async function getJSON(url) {
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(FETCH_DEADLINE_MS) });
  if (!res.ok) throw new Error(`${url} -> ${res.status} ${res.statusText}`);
  return readCatalog(res);
}

// dev: the models.dev catalog; gateways: one /models body per PROVIDERS entry.
export function build(dev, gateways) {
  if (!PROVIDERS.some((p) => dev && dev[p.key] && dev[p.key].models)) {
    throw new Error("models.dev: no OpenCode provider catalogs found (shape changed?)");
  }
  const providers = PROVIDERS.map(({ key, label, gateway }, i) => {
    const liveIds = new Set(dataOf(gateways[i], label).map((m) => m.id));
    const meta = dev[key] || {};
    const catalog = meta.models || {};
    const models = [];

    for (const id of liveIds) {
      const m = catalog[id];
      if (Object.hasOwn(catalog, id)) {
        if (m?.id !== undefined && m.id !== id) {
          throw new Error(`models.dev: id mismatch for ${key}/${id}`);
        }
        if (!m || !isZeroCost(m)) continue;
      } else if (!looksFree(id)) {
        continue;
      }
      models.push(shape(key, { ...m, ...OVERRIDES[id], id }));
    }
    // Any catalog entry the gateway did not report is treated as retired.
    models.sort((a, b) => a.name.localeCompare(b.name));

    return {
      key,
      label,
      gateway,
      doc: safeDoc(meta.doc),
      catalog_size: Object.keys(catalog).length,
      live_count: liveIds.size,
      count: models.length,
      models,
    };
  });

  if (!providers.some((p) => p.count)) throw new Error("OpenCode: no free models found, refusing to publish an empty catalog");

  const out = {
    generated_at: new Date().toISOString(),
    sources: { availability: PROVIDERS.map((p) => p.gateway), metadata: DEV_URL },
    total_free: providers.reduce((n, p) => n + p.count, 0),
    providers,
  };
  return out;
}

export async function main(OUT = DEFAULT_OUT) {
  const [dev, ...gateways] = await Promise.all([
    getJSON(DEV_URL),
    ...PROVIDERS.map((p) => getJSON(p.gateway)),
  ]);
  const out = build(dev, gateways);
  const { providers } = out;

  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
  console.log(
    `Wrote ${out.total_free} free models across ${providers.length} providers ` +
      `(${providers.map((p) => `${p.label}=${p.count}/${p.live_count}`).join(", ")})`
  );
}

// Run only as a script, so the tests can import build() without fetching.
if (resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
