// Regression tests for provider-controlled metadata: numeric fields, prices and the
// OpenCode docs link must be validated at ingestion (generators) AND at render (pages).
// Run: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

import { build as openrouter } from "../openrouter/scripts/fetch-models.mjs";
import { build as nous } from "../nous-portal/scripts/fetch-models.mjs";
import { build as commandcode } from "../commandcode/scripts/fetch-models.mjs";
import { build as opencode } from "../opencode/scripts/fetch-models.mjs";
import { build as stealth } from "../stealth/scripts/fetch-models.mjs";

const XSS = '<img src=x onerror=alert(1)>';
const ZERO = { prompt: "0", completion: "0" };

// ---------- ingestion: numeric context / max-output fields ----------

test("generators drop non-numeric context and max-output metadata", () => {
  const hostile = { context_length: XSS, top_provider: { max_completion_tokens: XSS } };

  const or = openrouter({ data: [{ id: "a/x", name: "A: X", pricing: ZERO, ...hostile }] }).models[0];
  assert.equal(or.context_length, null, "openrouter context_length");
  assert.equal(or.max_completion_tokens, null, "openrouter max_completion_tokens");

  const ns = nous({ data: [{ id: "n/x", name: "N: X", pricing: ZERO, ...hostile }] }).models[0];
  assert.equal(ns.context_length, null, "nous context_length");
  assert.equal(ns.max_completion_tokens, null, "nous max_completion_tokens");

  const cc = commandcode({ data: [{ id: "x/a:free", context_length: XSS }] }).models[0];
  assert.equal(cc.context_length, null, "commandcode context_length");

  const dev = { opencode: { doc: "https://opencode.ai/docs/zen", models: {
    z: { id: "z", name: "Z", cost: { input: 0, output: 0 }, limit: { context: XSS, output: XSS } } } } };
  const oc = opencode(dev, [{ data: [{ id: "z" }] }, { data: [{ id: "q" }] }]).providers[0].models[0];
  assert.equal(oc.context, null, "opencode context");
  assert.equal(oc.max_output, null, "opencode max_output");

  const bodies = [{ data: [{ id: "stealth/a", context_length: XSS }] }, { data: [{ id: "stealth/b", context: XSS }] },
    { data: [{ id: "x" }] }, { data: [{ id: "x" }] }, { data: [{ id: "x" }] }];
  for (const m of stealth(bodies).models) assert.equal(m.context_length, null, `stealth ${m.id}`);
});

test("generators keep real numeric context and max-output metadata", () => {
  const or = openrouter({ data: [{ id: "a/x", pricing: ZERO, context_length: 131072, top_provider: { max_completion_tokens: 8192 } }] }).models[0];
  assert.equal(or.context_length, 131072);
  assert.equal(or.max_completion_tokens, 8192);
  const st = stealth([{ data: [{ id: "stealth/a", context: 4096 }] }, { data: [{ id: "x" }] }, { data: [{ id: "x" }] },
    { data: [{ id: "x" }] }, { data: [{ id: "x" }] }]).models[0];
  assert.equal(st.context_length, 4096);
});

// ---------- ingestion: prices ----------

// Values that Number() turns into 0 (or a non-finite / negative number) but are not a real $0 price.
const NOT_A_PRICE = { null: null, undefined: undefined, empty: "", blank: "  ", false: false, true: true,
  array: [], "zero array": [0], object: {}, NaN: NaN, Infinity: Infinity, "Infinity string": "Infinity",
  negative: -1, "negative string": "-0.5", "hex string": "0x0" };

test("openrouter/nous/opencode do not treat unknown prices as free", () => {
  for (const [why, v] of Object.entries(NOT_A_PRICE)) {
    const body = { data: [{ id: "u/unknown", pricing: { prompt: v, completion: v } }, { id: "f/free", pricing: ZERO }] };
    assert.deepEqual(openrouter(body).models.map((m) => m.id), ["f/free"], `openrouter: ${why}`);
    assert.deepEqual(nous(body).models.map((m) => m.id), ["f/free"], `nous: ${why}`);

    const dev = { opencode: { models: { u: { id: "u", cost: { input: v, output: v } }, f: { id: "f", cost: { input: 0, output: 0 } } } } };
    const zen = opencode(dev, [{ data: [{ id: "u" }, { id: "f" }] }, { data: [{ id: "q" }] }]).providers[0];
    assert.deepEqual(zen.models.map((m) => m.id), ["f"], `opencode: ${why}`);
  }
});

test("positive prices that underflow float must not be classified as free", () => {
  const body = { data: [
    { id: "u/unknown", pricing: { prompt: "1e-9999", completion: "1e-9999" } },
    { id: "f/free", pricing: ZERO },
  ] };
  assert.deepEqual(openrouter(body).models.map(m => m.id), ["f/free"]);
  assert.deepEqual(nous(body).models.map(m => m.id), ["f/free"]);
  const dev = { opencode: { models: { u: { id: "u", cost: { input: "1e-9999", output: "1e-9999" } }, f: { id: "f", cost: { input: 0, output: 0 } } } } };
  assert.deepEqual(opencode(dev, [{data:[{id:"u"},{id:"f"}]},{data:[{id:"q"}]}]).providers[0].models.map(m => m.id), ["f"]);
});

test("price generators still accept real zero prices: 0, '0', '0.0'", () => {
  for (const z of [0, "0", "0.0", " 0 "]) {
    const body = { data: [{ id: "f/free", pricing: { prompt: z, completion: z } }] };
    assert.equal(openrouter(body).count, 1, `openrouter ${JSON.stringify(z)}`);
    assert.equal(nous(body).count, 1, `nous ${JSON.stringify(z)}`);
  }
});

test("stealth reports unknown prices as unknown, never as $0", () => {
  const rest = [{ data: [{ id: "x" }] }, { data: [{ id: "x" }] }, { data: [{ id: "x" }] }, { data: [{ id: "x" }] }];
  for (const [why, v] of Object.entries(NOT_A_PRICE)) {
    const [m] = stealth([{ data: [{ id: "stealth/a", pricing: { prompt: v, completion: v } }] }, ...rest]).models;
    assert.equal(m.price, null, `stealth both ${why}`);
    const [half] = stealth([{ data: [{ id: "stealth/a", pricing: { prompt: "0", completion: v } }] }, ...rest]).models;
    assert.deepEqual(half.price, { prompt: 0, completion: null }, `stealth half ${why}`);
  }
  const [real] = stealth([{ data: [{ id: "stealth/a", pricing: { prompt: "0.000001", completion: 0 } }] }, ...rest]).models;
  assert.deepEqual(real.price, { prompt: 0.000001, completion: 0 });
});

// ---------- ingestion: OpenCode docs URL ----------

const DOC_FALLBACK = "https://opencode.ai/docs/zen";
const BAD_DOCS = ["javascript:alert(document.domain)", "JaVaScRiPt:alert(1)", " javascript:alert(1)",
  "data:text/html,<script>alert(1)</script>", "http://opencode.ai/docs/zen", "https://evil.example/docs",
  "https://opencode.ai.evil.example/docs", "https://user:pw@opencode.ai/docs", "https://opencode.ai:8443/docs",
  "//evil.example/docs", "/docs/zen", "not a url", "", 42, null, { href: "javascript:alert(1)" }];

test("opencode only keeps https://opencode.ai docs links, else the fixed fallback", () => {
  for (const doc of BAD_DOCS) {
    const dev = { opencode: { doc, models: { f: { id: "f", cost: { input: 0, output: 0 } } } } };
    const zen = opencode(dev, [{ data: [{ id: "f" }] }, { data: [{ id: "q" }] }]).providers[0];
    assert.equal(zen.doc, DOC_FALLBACK, `doc ${JSON.stringify(doc)}`);
  }
  const dev = { opencode: { doc: "https://opencode.ai/docs/go/", models: { f: { id: "f", cost: { input: 0, output: 0 } } } } };
  assert.equal(opencode(dev, [{ data: [{ id: "f" }] }, { data: [{ id: "q" }] }]).providers[0].doc, "https://opencode.ai/docs/go/");
});

// ---------- render: all five catalog pages ----------

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const el = () => ({ textContent: "", innerHTML: "", hidden: false, setAttribute() {}, querySelector: () => el(), addEventListener() {} });
const flush = () => new Promise((r) => setImmediate(r));

async function render(site, data) {
  const els = {};
  const ctx = {
    console, URL,  // URL is a browser global; a bare vm context lacks it
    fetch: async () => ({ ok: true, json: async () => data }),
    document: {
      querySelector: (s) => (els[s] ??= el()), querySelectorAll: () => [],
      getElementById: (id) => (els[`#${id}`] ??= el()), createElement: () => el(), addEventListener() {},
    },
  };
  ctx.window = ctx;
  vm.runInNewContext(read(`${site}/assets/app.js`), ctx);
  await flush();
  return { ctx, html: Object.values(els).map((e) => e.innerHTML).join("\n") };
}

const fixture = (name) => JSON.parse(read(`tests/fixtures/${name}.json`));
function buildOpenCode(modalities) {
  const dev = fixture("modelsdev");
  dev.opencode.models.zero.modalities = modalities;
  return opencode(dev, [fixture("opencode-zen"), fixture("opencode-go")]);
}

for (const [site, build] of [["openrouter", openrouter], ["nous-portal", nous], ["opencode", buildOpenCode]]) {
  const generate = (input, output) => site === "opencode"
    ? build({ input, output })
    : build({ data: [{ id: "zero", pricing: ZERO, architecture: { input_modalities: input, output_modalities: output } }] });

  test(`${site}: reject malformed input and output lists`, () => {
    for (const bad of ["text", false, {}, [null], ["text", 1], ["  "]]) {
      assert.throws(() => generate([], bad), /modalities/);
      assert.throws(() => generate(bad, []), /modalities/);
    }
  });

  test(`${site}: stale malformed lists cannot break the page or enable Text`, async () => {
    const data = generate([], []);
    const model = (data.models ?? data.providers[0].models).find((m) => m.id === "zero");
    model.input_modalities = "text";
    model.output_modalities = {};
    const { html } = await render(site, data);
    assert.match(html, /<article class="card/);
    assert.doesNotMatch(html, /data-cat="text"/);
  });
}

test("OpenCode renders generated IDs and only counts explicit text inputs", async () => {
  const data = buildOpenCode({ input: ["text"], output: ["audio"] });
  const { html, ctx } = await render("opencode", JSON.parse(JSON.stringify(data)));
  assert.equal(html.match(/data-copy=/g)?.length, 4);
  assert.match(html, /data-copy="opencode\/zero"/);
  assert.match(html, /Aa text.*audio/);
  const jev = html.split("<article").find((card) => card.includes("opencode/jev-1.13-free"));
  assert.match(jev, />unknown<\/span>/);
  const text = vm.runInContext('CATS.find(c => c.key === "text")', ctx);
  assert.deepEqual(data.providers.flatMap((p) => p.models.filter(text.test).map((m) => m.id)), ["zero"]);
});

const hostileModel = { id: "a/x", name: "A: X", provider: "A", model: "X", description: "d", url: "https://example.com",
  config_id: "opencode/x", note: "n", deal_url: "https://commandcode.ai/models", provider_key: "openrouter",
  context_length: XSS, max_completion_tokens: XSS, context: XSS, max_output: XSS, supported_parameters: XSS,
  input_modalities: [], output_modalities: [], endpoint_labels: [], endpoints: [], price: { prompt: XSS, completion: XSS } };

const PAGES = {
  openrouter: { generated_at: "2026-12-01T00:00:00Z", count: 1, total_models: 1, models: [hostileModel] },
  "nous-portal": { generated_at: "2026-12-01T00:00:00Z", count: 1, total_models: 1, portal: "https://portal.nousresearch.com", models: [hostileModel] },
  commandcode: { generated_at: "2026-12-01T00:00:00Z", count: 1, total_models: 1, models: [hostileModel] },
  stealth: { generated_at: "2026-12-01T00:00:00Z", count: 1, providers: [{ key: "openrouter", label: "OpenRouter", count: 1 }], models: [hostileModel] },
  opencode: { generated_at: "2026-12-01T00:00:00Z", total_free: 1, providers: [
    { key: "opencode", label: "OpenCode Zen", doc: "javascript:alert(document.domain)", live_count: XSS, count: 1, models: [hostileModel] }] },
};

for (const [site, data] of Object.entries(PAGES)) {
  test(`${site} page escapes hostile context / max-output / price metadata`, async () => {
    const { html } = await render(site, data);
    assert.ok(html.includes("A") || html.includes("X"), `${site}: card rendered`);
    assert.ok(!html.includes("<img"), `${site}: raw markup reached innerHTML:\n${html}`);
    assert.ok(!/onerror=/i.test(html.replace(/&lt;img src=x onerror=alert\(1\)&gt;/g, "")), `${site}: handler outside escaped text`);
  });

  test(`${site} fmtCtx returns null for non-numeric input`, async () => {
    const { ctx } = await render(site, data);
    assert.equal(ctx.fmtCtx(XSS), null);
    assert.equal(ctx.fmtCtx("131072"), null);
    assert.equal(ctx.fmtCtx(131072), "131K");
  });
}

test("opencode page renders only an https://opencode.ai docs href", async () => {
  for (const doc of BAD_DOCS) {
    const data = structuredClone(PAGES.opencode);
    data.providers[0].doc = doc;
    const { html } = await render("opencode", data);
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    assert.deepEqual(hrefs, [DOC_FALLBACK], `doc ${JSON.stringify(doc)}`);
  }
  const data = structuredClone(PAGES.opencode);
  data.providers[0].doc = "https://opencode.ai/docs/go/";
  const { html } = await render("opencode", data);
  assert.ok(html.includes('href="https://opencode.ai/docs/go/"'));
});
