/**
 * Writes open-park at other sizes for the Draft edit benchmarks: a square grid of 30 m plazas with
 * 4 m gaps on one ground slab, and the same plaza edits aimed at a plaza in the middle: density,
 * outline, seed and paving.
 *
 *   node tools/perf/plaza-scale.mjs 4 16 64
 *
 * Each count gets `generated/perf/plaza-scale/<count>/` holding `scene.aml`, the park prefab and
 * `draft-edits.json`, and the commands that time it with `draft_edit_bench` and `draft-edit.ts`.
 */
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const compilerRoot = fileURLToPath(new URL("../../", import.meta.url));
const park = fileURLToPath(new URL("../../../projects/open-park/", import.meta.url));
const densities = ["sparse", "standard", "dense"];
const size = 30, pitch = 34;

const counts = process.argv.slice(2).map(Number);
if (!counts.length || counts.some(count => !Number.isInteger(Math.sqrt(count)) || count < 4)) {
  console.error("Usage: node tools/perf/plaza-scale.mjs <square plaza count of 4 or more>...");
  process.exit(2);
}

const points = (x, y, width = size) => `${x} ${y}; ${x + width} ${y}; ${x + width} ${y + size}; ${x} ${y + size}`;

for (const count of counts) {
  const side = Math.sqrt(count), edge = side * pitch;
  const origin = index => [(index % side) * pitch, Math.floor(index / side) * pitch];
  const plazas = Array.from({ length: count }, (_, index) =>
    `  <floor id="lawn-${index}" src="park.prefab.json" points="${points(...origin(index))}" elevation="0.05" program="garden" density="${densities[index % 3]}" seed="${index}" use="plaza" thickness="0.05"/>`);
  const scene = [
    `<architecture version="1" id="open-park-${count}" name="Open Park ${count}" units="meters" validation="premap" theme="modern-industrial">`,
    `  <material id="park-ground" role="wall-concrete" color="#8e939a" roughness="0.82"/>`,
    `  <profile id="ground-outline" points="-4 -4; ${edge} -4; ${edge} ${edge}; -4 ${edge}"/>`,
    `  <slab id="ground" profile="ground-outline" elevation="0" thickness="0.25" material="park-ground"/>`,
    ...plazas,
    `  <marker id="spawn" kind="spawn" position="-2 -2 0"/>`,
    `</architecture>`,
    "",
  ].join("\n");
  // The edited plaza is the standard-density one nearest the middle of the grid.
  const offCentre = index => Math.hypot(...origin(index).map(at => at + size / 2 - (edge - 4) / 2));
  const target = plazas.map((_, index) => index).filter(index => index % 3 === 1).sort((a, b) => offCentre(a) - offCentre(b))[0];
  const edits = {
    $comment: `The open-park plaza edits on lawn-${target} of ${count} plazas, written by tools/perf/plaza-scale.mjs.`,
    edits: [
      { label: "change a plaza parameter", from: `density="standard" seed="${target}"`, to: `density="dense" seed="${target}"` },
      { label: "refit a plaza", from: `points="${points(...origin(target))}"`, to: `points="${points(...origin(target), size + 1)}"` },
      { label: "change a plaza seed", from: `density="standard" seed="${target}"`, to: `density="standard" seed="${target + 1000}"` },
      { label: "change a plaza's paving", from: `seed="${target}" use="plaza"`, to: `seed="${target}" use="plaza" paving="quay-stripe"` },
    ],
  };
  const folder = `${compilerRoot}generated/perf/plaza-scale/${count}`;
  mkdirSync(folder, { recursive: true });
  writeFileSync(`${folder}/scene.aml`, scene);
  writeFileSync(`${folder}/draft-edits.json`, `${JSON.stringify(edits, null, 2)}\n`);
  copyFileSync(`${park}park.prefab.json`, `${folder}/park.prefab.json`);
  const at = `generated/perf/plaza-scale/${count}`;
  console.log(`${count} plazas, edits on lawn-${target}:`);
  console.log(`  DRAFT_EDIT_SCENARIOS=${at}/draft-edits.json cargo run -q --release --example draft_edit_bench -p superspec-engine -- ${at}/scene.aml 1`);
  console.log(`  DRAFT_EDIT_VERIFY=1 DRAFT_EDIT_SCENARIOS=${at}/draft-edits.json node --experimental-transform-types tools/perf/draft-edit.ts ${at}/scene.aml 1`);
}
