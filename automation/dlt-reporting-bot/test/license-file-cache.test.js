import test from "node:test";
import assert from "node:assert/strict";
import { createSharedLicenseFileFetch } from "../src/license-file-cache.js";

test("shared license file is downloaded once and preserves bytes", async () => {
  let calls = 0;
  const cached = createSharedLicenseFileFetch(async () => {
    calls += 1;
    if (calls === 1) throw new Error("offline");
    return new Response(new Uint8Array([65, 233, 10]));
  });
  await assert.rejects(cached("https://example.com"), /offline/);
  const first = new Uint8Array(await (await cached("https://example.com")).arrayBuffer());
  const second = new Uint8Array(await (await cached("https://example.com")).arrayBuffer());
  assert.deepEqual([...first], [65, 233, 10]);
  assert.deepEqual(second, first);
  assert.equal(calls, 2);
});
