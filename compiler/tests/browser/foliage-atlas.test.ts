import assert from "node:assert/strict";
import test from "node:test";
import { foliageAtlasLoader } from "../../browser/renderer/foliage-atlas.ts";

test("a pending atlas can outlive the scene that first requested it", async () => {
  const atlas = foliageAtlasLoader(() => undefined);
  const earlier = () => Promise.resolve(new ArrayBuffer(0));
  const current = () => Promise.resolve(new ArrayBuffer(0));
  const pending = Promise.withResolvers<void>();
  const cancelled = assert.rejects(atlas.ready(earlier, () => pending.promise), { name: "AbortError" });

  let uploads = 0;
  const upload = async () => { uploads++; };
  const firstWaiter = atlas.ready(current, upload);
  const secondWaiter = atlas.ready(current, upload);
  assert.equal(uploads, 0);
  pending.reject(new DOMException("The earlier scene was replaced.", "AbortError"));
  await Promise.all([cancelled, firstWaiter, secondWaiter]);
  await atlas.ready(undefined, upload);
  assert.equal(uploads, 1);
});
