import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const fixture = new URL("../generated/verification/material-bake-parity.json", import.meta.url);
const { initSync, Authoring } = await import("../generated/wasm/superspec_wasm.js");
initSync({ module: await readFile(new URL("../generated/wasm/superspec_wasm_bg.wasm", import.meta.url)) });

const { sequences, assets, inlineAssets } = JSON.parse(await readFile(fixture, "utf8"));
const companions = await Promise.all(Object.entries(assets).map(async ([name, path]) =>
  [name, await readFile(new URL("../" + path, import.meta.url))]));
const planes = Object.entries(inlineAssets).map(([name, hex]) => [name, Buffer.from(hex, "hex")]);
let compared = 0;
for (const { name, requests, labels, packetSha256 } of sequences) {
  const session = new Authoring();
  try {
    for (const [asset, bytes] of [...companions, ...planes]) session.set_asset(asset, bytes);
    for (const [index, request] of requests.entries()) {
      const step = `${name}, ${labels[index]}`;
      const reply = JSON.parse(session.build(request, index + 1));
      assert.equal(reply.success, true, `${step} ${JSON.stringify(reply.diagnostics)}`);
      assert.equal(createHash("sha256").update(session.packet()).digest("hex"), packetSha256[index], step);
      compared++;
    }
  } finally {
    session.free();
  }
}
assert.ok(compared > 0);
console.log(`${compared} native and Wasm MaterialSpec packets matched across ${sequences.length} edit sequences.`);
