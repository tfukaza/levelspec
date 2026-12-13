import assert from "node:assert/strict";
import test from "node:test";
import type { ScenePacket } from "../../browser/model/packet.ts";
import { BrowserCompiler, type Compilation } from "../../browser/runtime/compiler.ts";
import { SettlingFindings } from "../../browser/runtime/settling-findings.ts";

class WorkerBoundary {
  static workers: WorkerBoundary[] = [];
  messages: { revision: number; cancelToken?: string }[] = [];
  onmessage?: (event: { data: Compilation }) => void;
  onerror?: (event: { message: string }) => void;
  terminated = false;
  constructor() { WorkerBoundary.workers.push(this); }
  postMessage(message: { revision: number }) { this.messages.push(message); }
  terminate() { this.terminated = true; }
}

function withWorkers(run: () => void): void {
  const saved = globalThis.Worker;
  WorkerBoundary.workers = [];
  globalThis.Worker = WorkerBoundary as unknown as typeof Worker;
  try { run(); } finally { globalThis.Worker = saved; }
}

const bytes = () => new ArrayBuffer(8);

test("a settling preview's job lasts until its settle result, and a newer edit cancels the settle", () => withWorkers(() => {
  const results: Compilation[] = [];
  const compiler = new BrowserCompiler(result => results.push(result));
  try {
    compiler.compile("first", 2, {}, "scene", 1, true);
    const worker = WorkerBoundary.workers[0];
    worker.onmessage!({ data: { revision: 2, buffer: bytes(), settling: true } });
    assert.deepEqual(results.map(result => [result.revision, !!result.settling]), [[2, true]], "the preview is shown at once");
    // An edit while the settle runs waits for it and stops it.
    compiler.compile("second", 3, {}, "scene", 2, true);
    assert.deepEqual(worker.messages.map(message => message.revision), [2]);
    worker.onmessage!({ data: { revision: 2, settle: true } });
    assert.deepEqual(worker.messages.map(message => message.revision), [2, 3], "the queued edit starts when the settle ends");
    assert.equal(results.length, 1, "a settle that ended without an update delivers nothing");

    worker.onmessage!({ data: { revision: 3, buffer: bytes(), settling: true } });
    worker.onmessage!({ data: { revision: 3, settle: true, buffer: bytes() } });
    assert.deepEqual(results.map(result => [result.revision, !!result.settle]), [[2, false], [3, false], [3, true]]);
    // A late settle result of a finished job, and one for a preview that did not settle, are ignored.
    worker.onmessage!({ data: { revision: 3, settle: true, buffer: bytes() } });
    compiler.compile("third", 4, {}, "scene", 3, true);
    worker.onmessage!({ data: { revision: 4, settle: true, buffer: bytes() } });
    worker.onmessage!({ data: { revision: 4, buffer: bytes() } });
    assert.deepEqual(results.map(result => [result.revision, !!result.settle]), [[2, false], [3, false], [3, true], [4, false]]);
    // A failed settle keeps the worker and the preview in place.
    compiler.compile("fourth", 5, {}, "scene", 4, true);
    worker.onmessage!({ data: { revision: 5, buffer: bytes(), settling: true } });
    worker.onmessage!({ data: { revision: 5, settle: true, error: "AML_INTERNAL: review" } });
    assert.equal(results.at(-1)?.error, "AML_INTERNAL: review", "a failed settle is reported");
    assert.equal(worker.terminated, false);
    // A settle cancelled by a newer edit reports nothing.
    compiler.compile("fifth", 6, {}, "scene", 5, true);
    worker.onmessage!({ data: { revision: 6, buffer: bytes(), settling: true } });
    compiler.compile("sixth", 7, {}, "scene", 6, true);
    worker.onmessage!({ data: { revision: 6, settle: true, error: "CANCELLED: Compilation cancelled." } });
    assert.equal(results.at(-1)?.revision, 6);
    assert.equal(results.at(-1)?.settle, undefined);
    assert.equal(WorkerBoundary.workers.length, 1);
  } finally {
    compiler.dispose();
  }
}));

test("a settle update made before a newer edit still reaches the base it settles", () => withWorkers(() => {
  const results: Compilation[] = [];
  const compiler = new BrowserCompiler(result => results.push(result));
  try {
    compiler.compile("first", 2, {}, "scene", 1, true);
    const worker = WorkerBoundary.workers[0];
    worker.onmessage!({ data: { revision: 2, buffer: bytes(), settling: true } });
    compiler.compile("second", 3, {}, "scene", 2, true);
    // The engine finished the settle before it saw the cancel: it holds the settled base now.
    worker.onmessage!({ data: { revision: 2, settle: true, buffer: bytes() } });
    assert.deepEqual(results.map(result => [result.revision, !!result.settle]), [[2, false], [2, true]]);
  } finally {
    compiler.dispose();
  }
}));

/** A host that records what it showed; decoding fails for a buffer marked as another base's. */
function host(findings: SettlingFindings) {
  const shown: [number, number, boolean][] = [];
  const failures: [number, string][] = [];
  const accepted: number[] = [];
  let editing = 0;
  findings.connect({
    decode: result => {
      if ((result.buffer as ArrayBuffer & { foreign?: boolean }).foreign) throw new Error("Scene update base revision is unavailable.");
      return { manifest: { revision: result.revision } } as ScenePacket;
    },
    accept: transport => accepted.push(transport.manifest.revision),
    settle: (transport, source, current) => shown.push([transport.manifest.revision, source, current]),
    current: source => source === editing,
    failed: (source, message) => failures.push([source, message]),
  });
  return { shown, accepted, failures, edit: (source: number) => { editing = source; } };
}

const settleOf = (revision: number, foreign = false): Compilation =>
  ({ revision, settle: true, buffer: Object.assign(bytes(), { foreign }) });

test("findings stay pending until the settle update of the displayed preview", () => {
  const findings = new SettlingFindings();
  const { shown, accepted, edit } = host(findings);
  edit(1);
  findings.applying(2);
  findings.displayed(2, 1, true);
  findings.applied(2);
  assert.equal(findings.pending(1), true);
  findings.arrive(settleOf(2));
  assert.deepEqual(accepted, [2]);
  assert.deepEqual(shown, [[2, 1, true]]);
  assert.equal(findings.pending(1), false);
  // A second copy changes nothing.
  findings.arrive(settleOf(2));
  assert.deepEqual(shown, [[2, 1, true]]);
});

test("a settle that overtakes its preview waits for it, and stale or foreign settles are dropped", () => {
  const findings = new SettlingFindings();
  const { shown, accepted, edit } = host(findings);
  edit(1);
  findings.applying(2);
  findings.arrive(settleOf(2));
  assert.deepEqual(shown, [], "the preview is still being applied");
  findings.displayed(2, 1, true);
  findings.applied(2);
  assert.deepEqual(shown, [[2, 1, true]]);

  // A preview that was superseded while being applied drops its settle.
  edit(2);
  findings.applying(4);
  findings.arrive(settleOf(4));
  findings.applied(4);
  assert.deepEqual(shown, [[2, 1, true]]);
  assert.deepEqual(accepted, [2]);

  // A settle of an older preview, or one decoded against another base, is dropped.
  findings.applying(6);
  findings.displayed(6, 3, true);
  findings.applied(6);
  findings.arrive(settleOf(4));
  findings.arrive(settleOf(6, true));
  assert.deepEqual(accepted, [2]);
  assert.equal(findings.pending(3), true);

  // The displayed base takes its settle after a newer edit started, without showing it as current.
  edit(4);
  findings.arrive(settleOf(6));
  assert.deepEqual(accepted, [2, 6]);
  assert.deepEqual(shown.at(-1), [6, 3, false]);
  assert.equal(findings.pending(3), false);
});

test("a failed settle leaves the findings pending", () => {
  const findings = new SettlingFindings();
  const { shown, failures } = host(findings);
  findings.displayed(2, 1, true);
  findings.arrive({ revision: 1, settle: true, error: "AML_INTERNAL: older" });
  findings.arrive({ revision: 2, settle: true, error: "AML_INTERNAL: review" });
  assert.deepEqual(failures, [[1, "AML_INTERNAL: review"]]);
  assert.deepEqual(shown, []);
  assert.equal(findings.pending(1), true);
});

test("a settled preview has nothing pending", () => {
  const findings = new SettlingFindings();
  const { shown } = host(findings);
  findings.displayed(2, 1, false);
  assert.equal(findings.pending(1), false);
  findings.arrive(settleOf(2));
  assert.deepEqual(shown, []);
});

test("an empty settle for a settling preview is reported, and reaches the editor as a failure", () => withWorkers(() => {
  const results: Compilation[] = [];
  const compiler = new BrowserCompiler(result => results.push(result));
  const findings = new SettlingFindings();
  const { failures, shown } = host(findings);
  try {
    compiler.compile("first", 2, {}, "scene", 1, true);
    const worker = WorkerBoundary.workers[0];
    worker.onmessage!({ data: { revision: 2, buffer: bytes(), settling: true } });
    findings.displayed(2, 1, true);
    // The worker settled nothing though nothing stopped it.
    worker.onmessage!({ data: { revision: 2, settle: true } });
    const settle = results.at(-1)!;
    assert.equal(settle.settle, true, "the empty settle is delivered");
    findings.arrive(settle);
    assert.equal(failures.length, 1);
    assert.equal(failures[0][0], 1);
    assert.deepEqual(shown, []);
    assert.equal(findings.pending(1), true, "the findings shown are still the earlier revision's");
  } finally {
    compiler.dispose();
  }
}));
