import test from "node:test";
import assert from "node:assert/strict";
import { DETAIL_BATCH_CELLS, FIDELITY_LADDER, FIDELITY_RUNGS, LOSSY_CHOICES, tierFidelity } from "./fidelity-ladder.mjs";
import { legacyDeliveryWarnings, readGraphicsDelivery, resolveStudioDeliveryTiers, sharedMaterialTileMeters } from "./graphics-delivery.mjs";
import { readFile } from "node:fs/promises";

const file = record => new TextEncoder().encode(JSON.stringify({ profiles: { default: {} }, entities: {}, ...record }));
const delivered = record => Object.fromEntries(resolveStudioDeliveryTiers(record).map(tier => [tier.id, tier]));

test("the Stoa bake uses its saved 4 m material period and permits an explicit build override", async () => {
  const stoa = new URL("../../../projects/klali-stoa-modern-industrial/.superspec-graphics-delivery.json", import.meta.url);
  const delivery = readGraphicsDelivery(await readFile(stoa));
  assert.equal(sharedMaterialTileMeters(delivery), 4);
  assert.equal(sharedMaterialTileMeters(delivery, "1.5"), 1.5);
  assert.equal(sharedMaterialTileMeters({}), undefined);
  assert.throws(() => sharedMaterialTileMeters(delivery, "0"), /tile period/i);
  assert.throws(() => readGraphicsDelivery(file({ version: 2, tiers: {}, sharedMaterialTileMeters: 10001 })), /sharedMaterialTileMeters/);
});

test("every rung names every lossy choice, from most to least faithful", () => {
  assert.deepEqual(Object.keys(FIDELITY_LADDER).sort(), [...FIDELITY_RUNGS].sort());
  const rank = (choice, value) => LOSSY_CHOICES[choice].indexOf(value);
  for (const rung of FIDELITY_RUNGS) for (const choice of Object.keys(LOSSY_CHOICES))
    assert.ok(rank(choice, FIDELITY_LADDER[rung][choice]) >= 0, `${rung} names its ${choice}`);
  // Climbing the ladder never loses fidelity in any choice.
  for (let i = 1; i < FIDELITY_RUNGS.length; i++) for (const choice of Object.keys(LOSSY_CHOICES))
    assert.ok(rank(choice, FIDELITY_LADDER[FIDELITY_RUNGS[i]][choice]) <= rank(choice, FIDELITY_LADDER[FIDELITY_RUNGS[i - 1]][choice]),
      `${FIDELITY_RUNGS[i]} ${choice} is at least as faithful as ${FIDELITY_RUNGS[i - 1]}`);
  assert.deepEqual(Object.values(FIDELITY_LADDER.ultra).filter(value => typeof value === "string"), ["authored", "none", "full", "close"]);
});

test("a tier starts on its own rung, and moving it changes lossy choices but not budgets", () => {
  const plain = delivered({ version: 2, tiers: {} });
  for (const [id, tier] of Object.entries(plain)) {
    assert.equal(tier.fidelity.level, id);
    assert.deepEqual(tier.fidelity.overrides, []);
  }
  assert.equal(plain["very-high"], undefined, "very-high shares high's delivery");
  const moved = delivered({ version: 2, tiers: { high: { fidelity: "low" } } }).high;
  assert.equal(moved.fidelity.textures, "low");
  assert.equal(moved.mobile, true, "a reduced rung gives unprofiled entities the reduced defaults");
  assert.deepEqual([moved.meshLevelOffset, moved.texture.sourceDensityFraction], [plain.high.meshLevelOffset, plain.high.texture.sourceDensityFraction]);
  // A tier may name one choice; the report lists it as an override of its rung.
  const named = tierFidelity({ tiers: { medium: { fidelity: { textures: "authored" } } } }, "medium");
  assert.deepEqual([named.level, named.textures, named.overrides], ["medium", "authored", ["textures"]]);
  assert.throws(() => tierFidelity({ tiers: { high: { fidelity: { atlas: "shared" } } } }, "high"), /needs reduced textures/);
  // Detail batches: close tiers split joined detail levels by a finer cell than the plan's; wide tiers keep the plan's.
  for (const id of Object.keys(DETAIL_BATCH_CELLS)) assert.ok(LOSSY_CHOICES.detailBatches.includes(id));
  assert.ok(DETAIL_BATCH_CELLS.close > 0);
  assert.equal(DETAIL_BATCH_CELLS.wide, undefined, "a wide tier uses the plan's own cell");
  const closer = tierFidelity({ tiers: { medium: { fidelity: { detailBatches: "close" } } } }, "medium");
  assert.deepEqual([closer.detailBatches, closer.overrides], ["close", ["detailBatches"]]);
});

test("version 2 takes fidelity and budgets and refuses the version 1 switches", () => {
  const record = readGraphicsDelivery(file({ version: 2, tiers: { low: { fidelity: { level: "very-low", geometry: "attributes" }, textureMaxEdge: 64 },
    ultra: { fidelity: "ultra", lightmapPageSize: 1024 } } }));
  assert.equal(tierFidelity(record, "low").textures, "very-low");
  for (const [field, value] of [["packing", "minimal"], ["atlas", true], ["gpuTextures", true], ["compactGeometry", true], ["materialTables", true], ["compressLightmaps", true]])
    assert.throws(() => readGraphicsDelivery(file({ version: 2, tiers: { low: { [field]: value } } })), new RegExp(`tiers\\.low\\.${field} is a version 1 switch`));
  assert.throws(() => readGraphicsDelivery(file({ version: 2, tiers: { low: { fidelity: "lowest" } } })), /Invalid tiers\.low\.fidelity/);
  assert.throws(() => readGraphicsDelivery(file({ version: 2, tiers: { low: { fidelity: { atlas: "everything" } } } })), /Invalid tiers\.low\.fidelity/);
  assert.deepEqual(legacyDeliveryWarnings(record), []);
});

test("a version 1 file publishes as before, with a warning for each switch", () => {
  const record = readGraphicsDelivery(file({ version: 1, tiers: { medium: { packing: "reduced", materialTables: true },
    "very-low": { packing: "minimal", atlas: true, compactGeometry: true, gpuTextures: true }, high: { gpuTextures: false } } }));
  const tiers = delivered(record);
  assert.deepEqual([tiers.medium.fidelity.textures, tiers.medium.fidelity.atlas, tiers.medium.mobile], ["low", "none", false]);
  assert.equal(tiers.medium.texture.sourceDensityFraction, delivered({ version: 2, tiers: {} }).low.texture.sourceDensityFraction,
    "reduced packing still lowers the texel density");
  assert.deepEqual([tiers["very-low"].fidelity.textures, tiers["very-low"].fidelity.atlas, tiers["very-low"].fidelity.geometry], ["very-low", "shared", "positions"]);
  assert.equal(tiers.high.fidelity.textures, "authored");
  assert.throws(() => readGraphicsDelivery(file({ version: 1, tiers: { low: { packing: "minimal", gpuTextures: false } } })), /has no fidelity rung/);
  const warnings = legacyDeliveryWarnings(record);
  assert.equal(warnings.length, 7);
  assert.ok(warnings.some(warning => /tiers\.medium\.materialTables is ignored/.test(warning)));
});
