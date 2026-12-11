import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkDrawBudget, drawPlanOf, groupsByMember, readSceneDocument } from "./draw-plan.mjs";

const group = (id, members, extra = {}) => ({ id, strategy: members.length > 1 ? "merged" : "single", pass: "opaque",
  materialClass: "c", bounds: [[0, 0, 0], [1, 1, 1]], triangles: members.length * 2, members, ...extra });
const plan = () => ({
  version: 1, cellMeters: 16,
  summary: { sourceDraws: 5, plannedDraws: 3, materialClassDraws: 2, triangles: 10, materials: 3, materialClasses: 1,
    blockers: { "unique-material": 2 },
    owners: [{ owner: "shed", sourceDraws: 4, plannedDraws: 3, materials: 3, triangles: 8 },
      { owner: "lamp", sourceDraws: 1, plannedDraws: 1, materials: 1, triangles: 2 }] },
  groups: [group("draw-0", ["shed/a", "shed/b", "lamp"]), group("draw-1", ["shed/c"], { blocker: "unique-material" }),
    group("draw-2", ["shed/d"], { blocker: "unique-material" })],
});

function glb(document) {
  let json = Buffer.from(JSON.stringify(document));
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const header = Buffer.alloc(20);
  header.write("glTF", 0, "latin1");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + json.length, 8);
  header.writeUInt32LE(json.length, 12);
  header.write("JSON", 16, "latin1");
  return Buffer.concat([header, json]);
}

test("a scene within its budget has no findings and one over it names the owners", () => {
  assert.deepEqual(checkDrawBudget(plan()), []);
  assert.deepEqual(checkDrawBudget(plan(), { maxPlannedDraws: 3, maxOwnerDraws: 3, minTrianglesPerDraw: 3 }), []);
  const findings = checkDrawBudget(plan(), { maxPlannedDraws: 2, maxOwnerDraws: 2, minTrianglesPerDraw: 4 });
  assert.equal(findings.length, 3);
  assert.deepEqual(findings.at(-1).objects, ["shed"]);
  for (const finding of findings) assert.match(finding.message, /texture arrays .* reach 2 submissions/);
});

test("every member resolves to one group and a repeated member is refused", () => {
  const owners = groupsByMember(plan());
  assert.equal(owners.get("lamp").id, "draw-0");
  assert.equal(owners.size, 5);
  const twice = plan();
  twice.groups[1].members.push("lamp");
  assert.throws(() => groupsByMember(twice), /lamp is planned twice/);
});

test("the plan is read from a binary scene and gates the command line", async () => {
  const directory = await mkdtemp(join(tmpdir(), "draw-plan-"));
  try {
    const planned = join(directory, "planned.glb"), plain = join(directory, "plain.glb");
    await writeFile(planned, glb({ asset: { version: "2.0" }, extras: { superspecDrawPlan: plan() } }));
    await writeFile(plain, glb({ asset: { version: "2.0" } }));
    assert.equal(drawPlanOf(readSceneDocument(planned)).summary.plannedDraws, 3);
    assert.equal(drawPlanOf(readSceneDocument(plain)), undefined);
    assert.throws(() => drawPlanOf({ extras: { superspecDrawPlan: { version: 9 } } }), /Unsupported draw plan/);
    const tool = fileURLToPath(new URL("./draw-plan.mjs", import.meta.url));
    const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });
    assert.equal(run(planned, "--max-planned-draws", "3").status, 0);
    const over = run(planned, "--max-planned-draws", "1");
    assert.equal(over.status, 1);
    assert.match(over.stderr, /DRAW_BUDGET/);
    assert.equal(run(plain).status, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
