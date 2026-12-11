import assert from "node:assert/strict";
import test from "node:test";
import { BrowserCompiler, type Compilation } from "../../browser/runtime/compiler.ts";

test("preview supersession preserves the worker, publishes the newest job, and restarts after a crash", () => {
  class WorkerBoundary {
    static workers: WorkerBoundary[] = [];
    messages: { revision: number; baseRevision?: number }[] = [];
    onmessage?: (event: { data: Compilation }) => void;
    onerror?: (event: { message: string }) => void;
    terminated = false;
    constructor() { WorkerBoundary.workers.push(this); }
    postMessage(message: { revision: number }) { this.messages.push(message); }
    terminate() { this.terminated = true; }
  }
  const saved = globalThis.Worker;
  globalThis.Worker = WorkerBoundary as unknown as typeof Worker;
  const results: Compilation[] = [];
  const compiler = new BrowserCompiler(result => results.push(result));
  try {
    compiler.compile("old", 2, {}, "scene", 1, true);
    compiler.compile("middle", 3, {}, "scene", 1, true);
    compiler.compile("current", 4, {}, "scene", 1, true);
    const first = WorkerBoundary.workers[0];
    assert.equal(WorkerBoundary.workers.length, 1);
    assert.deepEqual(first.messages.map(request => request.revision), [2]);
    first.onmessage!({ data: { revision: 2 } });
    assert.deepEqual(first.messages.map(request => request.revision), [2, 4]);
    assert.deepEqual(results, []);
    assert.equal(first.terminated, false);
    first.onmessage!({ data: { revision: 4 } });
    assert.deepEqual(results.map(result => result.revision), [4]);

    compiler.compile("after crash", 5, {}, "scene", 4, true);
    first.onerror!({ message: "worker crashed" });
    const next = WorkerBoundary.workers[1];
    assert.equal(first.terminated, true);
    assert.deepEqual(next.messages.map(({ revision, baseRevision }) => [revision, baseRevision]), [[5, undefined]]);
    next.onmessage!({ data: { revision: 5 } });
    assert.deepEqual(results.map(result => result.revision), [4, 5]);
  } finally {
    compiler.dispose();
    globalThis.Worker = saved;
  }
});
