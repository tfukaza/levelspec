import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nativeDeliveryLane } from "./native-delivery-lane.mjs";

test("native delivery reports a terminal diagnostic when the worker rejects a pending binary frame", { timeout: 10_000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), "superspec-native-lane-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const processFile = join(folder, "worker.cjs");
  await writeFile(processFile, `
    process.stdin.once("data", () => {
      process.stdin.destroy();
      process.stderr.write("Source atlas rejected chart 17.", () => process.exit(9));
    });
  `);
  const lane = nativeDeliveryLane(process.execPath, processFile, "test atlas");
  t.after(() => lane.close(true));
  await assert.rejects(lane.exchange({ size: [2048, 1024] }, [Buffer.alloc(8 * 1024 * 1024)], 0),
    error => error.message.includes(processFile) && /write request part [23]\/3/.test(error.message)
      && error.message.includes("exit code 9") && error.message.includes("Source atlas rejected chart 17."));
});

async function worker(t, source) {
  const folder = await mkdtemp(join(tmpdir(), "superspec-native-lane-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const processFile = join(folder, "worker.cjs");
  await writeFile(processFile, source);
  return processFile;
}

test("native delivery stops a worker that never replies and names the request", { timeout: 10_000 }, async t => {
  const processFile = await worker(t, `process.stdin.resume(); setInterval(() => {}, 1000);`);
  const lane = nativeDeliveryLane(process.execPath, processFile, "test atlas", { timeout: () => 300 });
  await assert.rejects(lane.exchange({ profile: "pigment" }, [Buffer.alloc(16)], 0),
    error => /stopped after 0\.3 s/.test(error.message) && error.message.includes('"profile":"pigment"'));
  await lane.close(true);
});

test("native delivery reports the exit status of a worker that died between requests", { timeout: 10_000 }, async t => {
  const processFile = await worker(t, `
    process.stdin.once("data", () => process.stdout.write(Buffer.from([11, 0, 0, 0, ...Buffer.from('{"bytes":0}')]), () => process.exit(7)));
  `);
  const lane = nativeDeliveryLane(process.execPath, processFile, "test atlas");
  t.after(() => lane.close(true));
  assert.deepEqual((await lane.exchange({}, [], 0)).response, { bytes: 0 });
  await assert.rejects(lane.exchange({}, [Buffer.alloc(1024 * 1024)], 0), /Native test atlas .*\(exit code 7\)/);
});

test("native delivery retires a lane whose reply is invalid while the worker still holds unread output", { timeout: 10_000 }, async t => {
  const processFile = await worker(t, `
    process.stdin.once("data", () => {
      process.stdout.write(Buffer.from([11, 0, 0, 0, ...Buffer.from('{"bytes":9}')]));
      process.stdout.write(Buffer.alloc(4 * 1024 * 1024));
    });
    setInterval(() => {}, 1000);
  `);
  const lane = nativeDeliveryLane(process.execPath, processFile, "test atlas");
  await assert.rejects(lane.exchange({}, [], 4), /Invalid native test atlas payload length\./);
  await assert.rejects(lane.close(), /Native test atlas/);
});

test("native delivery lets a worker that answered every request finish writing after its input closes", { timeout: 10_000 }, async t => {
  // The worker keeps writing results for longer than a failed process is allowed to settle.
  const processFile = await worker(t, `
    process.stdin.resume();
    process.stdin.once("end", () => setTimeout(() => process.exit(0), 600));
  `);
  const lane = nativeDeliveryLane(process.execPath, processFile, "test atlas", { settleLimit: 100 });
  await lane.close();
});

test("native delivery attributes EOF after a partial reply to the worker", { timeout: 10_000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), "superspec-native-lane-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const processFile = join(folder, "worker.cjs");
  await writeFile(processFile, `
    process.stdin.once("data", () => {
      process.stdout.write(Buffer.from([16, 0, 0, 0, 123]));
      process.stderr.write("Worker exhausted its build allowance.", () => process.exit(2));
    });
  `);
  const lane = nativeDeliveryLane(process.execPath, processFile, "test atlas");
  t.after(() => lane.close(true));
  await assert.rejects(lane.exchange({}, [], 0),
    /Native test atlas .* exited before completing the reply \(exit code 2\): Worker exhausted its build allowance\./);
});
