import test from "node:test";
import assert from "node:assert/strict";
import { bollard, buildSidewalk, cover, tactile } from "./sidewalk.ts";

const approaches = ["north", "south"].map(side => `  <profile id="${side}-approach-1-plan" points="-3 6; 18 6; 18 10; -3 10">
  </profile>
  <slab id="${side}-approach-1" profile="${side}-approach-1-plan"/>
  <box id="${side}-curb" width="250"/>`).join("\n");
const source = `<architecture version="1" id="tokyo-crossing">
  <material id="street-paint" color="#ffffff"/>
  <profile id="street-surface-plan" points="-26 -6; 224 -6; 224 6; -26 6">
    <hole points="0 0; 1 0; 1 1"/>
  </profile>
  <profile id="crosswalk-stripe-1-plan" points="3.500 1.000; 6.800 1.000; 6.800 1.300; 3.500 1.300"/>
  <slab id="crosswalk-stripe-1" profile="crosswalk-stripe-1-plan" elevation="-0.12" thickness="0.001"/>
  <profile id="old-cover" points="0 6; 3 6; 3 8; 0 8">
    <hole points="1.150 7.170; 1.870 7.170; 1.870 6.580; 1.150 6.580"/>
  </profile>
  <profile id="screened-corner-utilities-rim-plan" points="0 0; 1 0; 0 1"/>
  <slab id="screened-corner-utilities-seated-cover" elevation="0"/>
${approaches}
</architecture>`;

test("Tokyo sidewalk fits both crossing approaches and keeps furnished apertures clear", () => {
  const {aml, items} = buildSidewalk(source);
  assert.deepEqual(buildSidewalk(source.replaceAll("\n", "\r\n")), {aml, items});
  assert.equal(items.length, 32);
  for (const [side, sign] of [["north", 1], ["south", -1]] as const) {
    const placed = items.filter(item => item.id.startsWith(side + "-"));
    assert.equal(placed.filter(item => item.entry === tactile && item.parameters?.pattern === "warning").length, 10);
    assert.equal(placed.filter(item => item.entry === tactile && item.parameters?.pattern === "directional").length, 3);
    assert.equal(placed.filter(item => item.entry === cover).length, 1);
    assert.equal(placed.filter(item => item.entry === bollard).length, 2);
    assert(placed.every(item => Math.sign(item.transform[3][1]) === sign));
    assert(aml.includes(`<ramp id="${side}-curb-ramp" path="${side}-curb-ramp-axis" width="2.6"`));
    assert(aml.includes(`<slab id="${side}-approach-1" profile="${side}-approach-1-plan" elevation="0" thickness="0.22" visible="false"/>`));
    const paving = aml.split(`id="${side}-approach-1-paving-plan"`)[1].split("</profile>")[0];
    assert.equal(paving.match(/<hole /g)?.length, 2);
  }
  assert.throws(() => buildSidewalk(source.replace('id="north-curb"', 'id="missing-curb"')), /Expected the Tokyo street AML/);
});
