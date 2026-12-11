// Reads the compiler's draw plan (`extras.superspecDrawPlan`, see docs/plans/draw-plan.md)
// from a delivered scene and measures it against a project's submission budget.
//
//   node tools/delivery/draw-plan.mjs scene.glb [--max-planned-draws N]
//     [--min-triangles-per-draw N] [--max-owner-draws N] [--json]
//
// Exits 1 when the scene exceeds the budget, 2 when it carries no plan.
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { drawPlanOf } from "superspec/tools/publication/draw-plan.mjs";
export { drawPlanOf, DRAW_PLAN_VERSION } from "superspec/tools/publication/draw-plan.mjs";

/** The glTF JSON of a `.glb` or `.gltf` file, without reading a GLB's binary chunk. */
export function readSceneDocument(path) {
  if (!path.toLowerCase().endsWith(".glb")) return JSON.parse(readFileSync(path, "utf8"));
  const file = openSync(path, "r");
  try {
    const header = Buffer.alloc(20);
    if (readSync(file, header, 0, 20, 0) !== 20 || header.toString("latin1", 0, 4) !== "glTF"
      || header.toString("latin1", 16, 20) !== "JSON") throw new Error(`${path} is not a binary glTF scene.`);
    const json = Buffer.alloc(header.readUInt32LE(12));
    if (readSync(file, json, 0, json.length, 20) !== json.length) throw new Error(`${path} is truncated.`);
    return JSON.parse(json.toString("utf8"));
  } finally {
    closeSync(file);
  }
}

/** Mirrors `superspec_model::draw_plan::check_budget`; budget fields match `DrawBudget`. */
export function checkDrawBudget(plan, budget = {}) {
  const { summary } = plan;
  const lost = name => summary.blockers?.[name] ?? 0;
  const advice = `${lost("unique-material")} draws stand alone only because of their material and ${lost("alone")} have no compatible neighbour; sharing texture arrays within a material class would reach ${summary.materialClassDraws} submissions.`;
  const worst = summary.owners.slice(0, 3).map(owner => owner.owner);
  const findings = [];
  const add = (message, objects) => findings.push({ code: "DRAW_BUDGET", message: `${message} ${advice}`, objects });
  if (budget.maxPlannedDraws !== undefined && summary.plannedDraws > budget.maxPlannedDraws)
    add(`The scene plans ${summary.plannedDraws} submissions from ${summary.sourceDraws} source draws; the budget is ${budget.maxPlannedDraws}.`, worst);
  if (budget.minTrianglesPerDraw !== undefined && summary.plannedDraws > 0) {
    const average = summary.triangles / summary.plannedDraws;
    if (average < budget.minTrianglesPerDraw)
      add(`Planned submissions average ${average.toFixed(1)} triangles; the budget asks for at least ${budget.minTrianglesPerDraw}.`, worst);
  }
  if (budget.maxOwnerDraws !== undefined) {
    const over = summary.owners.filter(owner => owner.plannedDraws > budget.maxOwnerDraws);
    if (over.length)
      add(`${over[0].owner} needs ${over[0].plannedDraws} submissions across ${over[0].materials} materials; the budget is ${budget.maxOwnerDraws} per owner.`,
        over.map(owner => owner.owner));
  }
  return findings;
}

/** Placement identity to planned group, for tools and renderers that execute the plan. */
export function groupsByMember(plan) {
  const owners = new Map();
  for (const group of plan.groups) for (const member of group.members) {
    if (owners.has(member)) throw new Error(`${member} is planned twice.`);
    owners.set(member, group);
  }
  return owners;
}

export function describeDrawPlan(plan) {
  const { summary } = plan;
  const lines = [
    `source draws        ${summary.sourceDraws}`,
    `planned draws       ${summary.plannedDraws}`,
    `with shared arrays  ${summary.materialClassDraws}`,
    `triangles           ${summary.triangles}`,
    `materials           ${summary.materials} in ${summary.materialClasses} classes`,
    `cell                ${plan.cellMeters} m`,
  ];
  for (const [blocker, count] of Object.entries(summary.blockers ?? {})) lines.push(`single: ${blocker.padEnd(16)} ${count}`);
  for (const owner of summary.owners)
    lines.push(`${owner.owner}: ${owner.sourceDraws} draws -> ${owner.plannedDraws}, ${owner.materials} materials, ${owner.triangles} triangles`);
  return lines.join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [path, ...rest] = process.argv.slice(2);
  const number = name => {
    const at = rest.indexOf(`--${name}`);
    if (at < 0) return;
    const value = Number(rest[at + 1]);
    if (!Number.isFinite(value) || value < 0) throw new Error(`--${name} needs a non-negative number.`);
    return value;
  };
  if (!path) throw new Error("Usage: node tools/delivery/draw-plan.mjs scene.glb [budget options]");
  const plan = drawPlanOf(readSceneDocument(path));
  if (!plan) {
    console.error(`${path} carries no draw plan; export it again with the current compiler.`);
    process.exit(2);
  }
  const findings = checkDrawBudget(plan, {
    maxPlannedDraws: number("max-planned-draws"),
    minTrianglesPerDraw: number("min-triangles-per-draw"),
    maxOwnerDraws: number("max-owner-draws"),
  });
  if (rest.includes("--json")) console.log(JSON.stringify({ summary: plan.summary, findings }));
  else {
    console.log(describeDrawPlan(plan));
    for (const finding of findings) console.error(`${finding.code}: ${finding.message}`);
  }
  if (findings.length) process.exit(1);
}
