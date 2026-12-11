import assert from "node:assert/strict";
import test from "node:test";
import { describeNativeDraw, retiredColorDraws, summarizeColorOwners } from "../../tools/perf/native-draw-owners.mjs";
import { runInNewContext } from "node:vm";
import { installNativeWebGpuDrawAudit } from "../../tools/perf/native-webgpu-draws.mjs";

function fixture(describe) {
  class RenderPass {
    setPipeline() {} draw() {} drawIndexed() {} drawIndirect() {} drawIndexedIndirect() {} multiDrawIndexedIndirect() {}
    executeBundles(iterable) { this.played = Array.from(iterable); }
  }
  class BundleEncoder { draw() {} drawIndexed() {} drawIndexedIndirect() {} finish() { return {}; } }
  class CommandEncoder { copyTextureToTexture() {} beginRenderPass() { return new RenderPass(); } finish() { return {}; } }
  class Queue { submit(iterable) { this.last = Array.from(iterable); } }
  const window = {};
  const original = Queue.prototype.submit;
  runInNewContext("(" + installNativeWebGpuDrawAudit.toString() + ")()", {
    window, GPURenderPassEncoder: RenderPass, GPURenderBundleEncoder: BundleEncoder, GPUCommandEncoder: CommandEncoder, GPUQueue: Queue,
  });
  const audit = window.__superspecDrawAudit, scene = {}, camera = {}, queue = new Queue();
  const info = { autoReset: true, render: { drawCalls: 0 } }, inspector = { beginRender() {}, finishRender() {} };
  const backend = { device: { queue }, draw(_object, encode) { encode(); } };
  audit.attach({ scene, camera, renderer: { backend, info, inspector } }, describe);
  function record(label, root, passCamera, draw) {
    inspector.beginRender(label, root, passCamera, {});
    const encoder = new CommandEncoder();
    draw(encoder.beginRenderPass({ label }));
    inspector.finishRender(label);
    return encoder.finish();
  }
  return { audit, queue, record, scene, camera, info, BundleEncoder, CommandEncoder, Queue, original, backend };
}

test("native submission audit counts full passes, indirect offsets and every playback of a cached bundle", () => {
  const { audit, queue, record, scene, camera, info, BundleEncoder, CommandEncoder, Queue, original } = fixture();
  const recorder = new BundleEncoder();
  recorder.draw(3, 200);
  recorder.drawIndexedIndirect({}, 0);
  const cached = recorder.finish();
  audit.start();
  const color = record("main", scene, camera, pass => {
    pass.drawIndexed(3, 100);
    pass.drawIndirect({}, 0);
    pass.drawIndirect({}, 32);
    pass.executeBundles((function* () { yield cached; yield cached; })());
    assert.deepEqual(pass.played, [cached, cached]);
  });
  record("discarded", scene, camera, pass => pass.draw(3));
  const shadow = record("key", { name: "Shadow Map [ key ]" }, {}, pass => pass.drawIndexed(12));
  const post = record("post", { isMesh: true }, {}, pass => pass.draw(3));
  const mirror = record("mirror", scene, { name: "reflection camera" }, pass => pass.draw(3));
  new Queue().submit([color]); // A different device's submissions belong to its renderer.
  queue.submit((function* () { yield color; yield shadow; yield post; yield mirror; })());
  assert.deepEqual(queue.last, [color, shadow, post, mirror]);
  const copies = new CommandEncoder(), depth = { texture: { format: "depth32float" } };
  copies.copyTextureToTexture(depth, depth, [4, 8, 1]);
  queue.submit([copies.finish()]);
  info.render.drawCalls = 6;
  const frame = structuredClone(audit.frame());
  assert.equal(frame.total, 10);
  assert.deepEqual(frame.passCountsByPhase, { main: 1, shadows: 1, post: 1, reflections: 1 });
  assert.equal(frame.depthCopies, 1);
  assert.equal(frame.depthCopyTexels, 32);
  assert.deepEqual(frame.byPhase, { main: 7, shadows: 1, post: 1, reflections: 1 });
  assert.equal(frame.bundleExecutions, 2);
  assert.equal(frame.bundleDraws, 4);
  assert.equal(frame.three, 6);
  const fixed = record("other", {}, {}, pass => pass.multiDrawIndexedIndirect({}, 0, 3));
  queue.submit([fixed]);
  assert.equal(audit.frame().total, 3);
  assert.equal(audit.frame().total, 0);
  assert.deepEqual(Array.from(audit.stop().faults), []);
  assert.equal(info.autoReset, true);
  assert.equal(Queue.prototype.submit, original);
});

test("live count-buffer multi-draw and unobserved buffers cannot produce an acceptance receipt", () => {
  const { audit, queue, record, scene, camera } = fixture();
  audit.start();
  queue.submit([{}, record("future", scene, camera, pass => pass.multiDrawIndexedIndirect({}, 0, 5, {}))]);
  const { faults } = audit.stop();
  assert.ok(faults.some(message => message.includes("count-buffer")));
  assert.ok(faults.some(message => message.includes("Unobserved command buffer")));
});
test("a shared submitted draw retires only when every included source placement is covered", () => {
  const { audit, queue, record, scene, camera, backend, BundleEncoder } = fixture(describeNativeDraw);
  const glass = { material: { transparent: true }, object: { userData: { objectId: "pane" } } };
  const instances = { object: { count: 3, userData: { batchPlacementOwners: ["east", "west", "west"] } }, material: {} };
  const staticBatch = { object: { userData: { worldSpecStaticBatch: { version: 1,
    sources: [{ objectId: "east", endTriangle: 3 }, { objectId: "west", endTriangle: 5 }] } } }, material: { alphaTest: 0.5 } };
  const bundle = new BundleEncoder();
  backend.draw(instances, () => backend[Symbol.for("superspec.nativeDrawSource")](glass, () => bundle.drawIndexed(6)));
  const recorded = bundle.finish();
  audit.start();
  audit.collectOwners(true);
  const color = record("main", scene, camera, pass => {
    backend.draw(instances, () => pass.drawIndexed(6, 2, 0, 0, 0));
    backend.draw(instances, () => pass.drawIndexed(6, 1, 0, 0, 2));
    backend.draw(instances, () => pass.drawIndexedIndirect({}, 0));
    backend.draw(staticBatch, () => pass.drawIndexed(3, 1, 9));
    backend.draw(staticBatch, () => pass.drawIndexed(6, 1, 6));
    pass.executeBundles([recorded, recorded]);
    pass.setPipeline({ label: "mipmap-color" });
    pass.draw(3);
  });
  queue.submit([color]);
  const frame = structuredClone(audit.frame()), summary = summarizeColorOwners(frame.inventory);
  assert.equal(frame.total, 8);
  assert.equal(frame.byPhase.auxiliary, 1);
  assert.equal(summary.total, frame.byPhase.main);
  assert.deepEqual(summary.states, { opaque: 3, cutout: 2, blended: 2 });
  assert.equal(summary.unresolvedDraws, 1);
  assert.equal(summary.sharedDraws, 2);
  assert.deepEqual(retiredColorDraws(frame.inventory, ["west"]), { retired: 2, sharedSurvivors: 2 });
  assert.deepEqual(retiredColorDraws(frame.inventory, ["east", "west"]), { retired: 4, sharedSurvivors: 0 });
  assert.deepEqual(retiredColorDraws(frame.inventory, ["pane"], ["opaque"]), { retired: 0, sharedSurvivors: 0 });
  assert.deepEqual(retiredColorDraws(frame.inventory, ["pane"]), { retired: 2, sharedSurvivors: 0 });
  assert.deepEqual(Array.from(audit.stop().faults), []);
});
