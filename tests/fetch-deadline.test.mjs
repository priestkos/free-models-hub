// Deadline tests for the catalog generators. Run: node --test tests/
// Each real script runs as a child process from a temp copy, with its fetches sent to a loopback
// server. No provider is contacted and the committed catalogs are never written.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SITES = ["openrouter", "opencode", "nous-portal", "commandcode", "stealth"];
const LAST_GOOD = '{"last":"good"}\n';
const repo = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const fixture = (name) => readFileSync(repo(`tests/fixtures/${name}.json`), "utf8");

// Provider URL -> the fixture that stands in for it.
const BODIES = {
  "https://openrouter.ai/api/v1/models": fixture("openrouter"),
  "https://opencode.ai/zen/v1/models": fixture("opencode-zen"),
  "https://opencode.ai/zen/go/v1/models": fixture("opencode-go"),
  "https://inference-api.nousresearch.com/v1/models": fixture("nous"),
  "https://api.commandcode.ai/provider/v1/models": fixture("commandcode"),
  "https://models.dev/api.json": fixture("modelsdev"),
};

// Loaded before the script: sends every fetch to the loopback server, reports each deadline the
// script asks for and caps it at CAP_MS, so a stall takes 300 ms here instead of the real deadline.
const PRELOAD = `
const realFetch = globalThis.fetch, realTimeout = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = (ms) => { console.log("deadline=" + ms); return realTimeout(Math.min(ms, Number(process.env.CAP_MS))); };
globalThis.fetch = (url, opts) => {
  console.log("fetch=" + url);
  return realFetch(process.env.LOOPBACK + "/?url=" + encodeURIComponent(url), opts);
};
`;

const SERVERS = {
  answers: (res, body) => res.end(body),
  "stalls after the headers": (res) => res.flushHeaders(),
  "stalls halfway through the body": (res, body) => res.write(body.slice(0, body.length / 2)),
  "drips bytes for ever": (res) => {
    const drip = setInterval(() => res.write(" "), 50);
    res.on("close", () => clearInterval(drip));
  },
};

async function refresh(site, behaviour, bodies = BODIES) {
  const dir = mkdtempSync(join(tmpdir(), "fetch-deadline-"));
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://loopback").searchParams.get("url");
    res.writeHead(200, { "content-type": "application/json" });
    SERVERS[behaviour](res, bodies[url]);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try {
    const catalog = join(dir, site, "data/models.json");
    const script = join(dir, site, "scripts/fetch-models.mjs");
    mkdirSync(join(dir, site, "data"), { recursive: true });
    cpSync(repo(`${site}/scripts`), join(dir, site, "scripts"), { recursive: true });
    cpSync(repo("scripts/read-catalog.mjs"), join(dir, "scripts/read-catalog.mjs"));
    writeFileSync(catalog, LAST_GOOD);
    writeFileSync(join(dir, "preload.mjs"), PRELOAD);

    const child = spawn(process.execPath, ["--import", pathToFileURL(join(dir, "preload.mjs")).href, script], {
      windowsHide: true,
      env: { ...process.env, LOOPBACK: `http://127.0.0.1:${server.address().port}`, CAP_MS: behaviour === "answers" ? "60000" : "300" },
    });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    let hung = false;
    const guard = setTimeout(() => { hung = true; child.kill("SIGKILL"); }, 5000);
    const code = await new Promise((done) => child.on("close", done));
    clearTimeout(guard);
    return { code, hung, output, catalog: readFileSync(catalog, "utf8") };
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const lines = (output, key) => [...output.matchAll(new RegExp(`^${key}=(.*)$`, "gm"))].map((m) => m[1]);

test("opencode: a malformed output list leaves the previous snapshot intact", async () => {
  const dev = JSON.parse(fixture("modelsdev"));
  dev.opencode.models.zero.modalities = { output: "text" };
  const run = await refresh("opencode", "answers", { ...BODIES, "https://models.dev/api.json": JSON.stringify(dev) });
  assert.equal(run.code, 1, run.output);
  assert.match(run.output, /modalities/);
  assert.equal(run.catalog, LAST_GOOD);
});

for (const site of SITES) {
  test(`${site}: a provider that answers replaces the catalog, with a deadline on every fetch`, async () => {
    const run = await refresh(site, "answers");
    assert.equal(run.code, 0, run.output);
    assert.ok(JSON.parse(run.catalog).generated_at, "catalog was not rewritten");
    const deadlines = lines(run.output, "deadline").map(Number);
    assert.equal(deadlines.length, lines(run.output, "fetch").length, "a fetch has no deadline");
    for (const ms of deadlines) assert.ok(ms >= 5000 && ms <= 60000, `deadline ${ms} ms`);
  });

  for (const behaviour of Object.keys(SERVERS).slice(1)) {
    test(`${site}: a provider that ${behaviour} fails in time and keeps the last good catalog`, async () => {
      const run = await refresh(site, behaviour);
      assert.equal(run.hung, false, "still waiting on the provider after 5 s");
      assert.equal(run.code, 1, run.output);
      assert.match(run.output, /TimeoutError/);
      assert.equal(run.catalog, LAST_GOOD);
    });
  }
}
