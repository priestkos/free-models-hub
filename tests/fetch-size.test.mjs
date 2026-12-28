import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const fixtures = {
  "https://openrouter.ai/api/v1/models": "openrouter",
  "https://opencode.ai/zen/v1/models": "opencode-zen",
  "https://opencode.ai/zen/go/v1/models": "opencode-go",
  "https://inference-api.nousresearch.com/v1/models": "nous",
  "https://api.commandcode.ai/provider/v1/models": "commandcode",
  "https://models.dev/api.json": "modelsdev",
};
const limit = 16 * 1024 * 1024;
const last = '{"last":"good"}\n';

for (const site of ["commandcode", "nous-portal", "opencode", "openrouter", "stealth"]) {
  const { main } = await import(`../${site}/scripts/fetch-models.mjs`);
  for (const mode of ["valid", "missing length", "false length", "HTTP error", "timeout"]) {
    test(`${site}: ${mode}`, async (t) => {
      const dir = mkdtempSync(join(tmpdir(), "fetch-size-"));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const catalog = join(dir, "models.json");
      writeFileSync(catalog, last);
      let calls = 0, cancelled = false;
      t.mock.method(globalThis, "fetch", async (url, { signal }) => {
        assert.ok(signal instanceof AbortSignal);
        const body = readFileSync(new URL(`fixtures/${fixtures[url]}.json`, import.meta.url));
        if (++calls > 1) return new Response(body);
        if (mode === "HTTP error") return new Response(null, { status: 503 });
        if (mode === "timeout") return new Response(new ReadableStream({
          start(c) { c.error(new DOMException("expired", "TimeoutError")); },
        }));
        // Valid JSON even beyond the boundary. A byte counter must reject before EOF.
        const chunks = [body, Buffer.alloc(limit - body.length, 32)];
        if (mode !== "valid") chunks.push(Buffer.from(" "));
        const stream = new ReadableStream({
          pull(c) { if (chunks.length) c.enqueue(chunks.shift()); else c.close(); },
          cancel() { cancelled = true; },
        }, { highWaterMark: 0 });
        return new Response(stream, { headers: mode === "false length" ? { "Content-Length": "1" } : {} });
      });
      if (mode === "valid") {
        await main(catalog);
        assert.ok(JSON.parse(readFileSync(catalog, "utf8")).generated_at);
      } else {
        const error = mode === "HTTP error" ? /503/ : mode === "timeout" ? /TimeoutError/ : /exceeds 16777216 bytes/;
        await assert.rejects(main(catalog), error);
        assert.equal(readFileSync(catalog, "utf8"), last);
        if (mode.endsWith("length")) assert.ok(cancelled, "body was not cancelled");
      }
      assert.equal(calls, site === "stealth" ? 5 : site === "opencode" ? 3 : 1);
    });
  }
}
