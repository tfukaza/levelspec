import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { build } from "vite";
import { launchBrowser } from "../../tools/browser.mjs";

async function browserModule(path, imports = {}) {
  let source = await readFile(new URL(path, import.meta.url), "utf8");
  for (const [specifier, url] of Object.entries(imports)) source = source.replaceAll(specifier, url);
  const javascript = stripTypeScriptTypes(source);
  return `data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`;
}

const rootUrl = await browserModule("../../browser/model/aml-root.ts");
const planBuild = await build({ configFile: false, resolve: { dedupe: ["three"] }, logLevel: "error", build: {
  write: false, lib: { entry: "editor/level-plan-source.ts", formats: ["es"] },
} });
const planCode = planBuild[0].output.find(chunk => chunk.type === "chunk" && chunk.isEntry).code;
const planUrl = `data:text/javascript;base64,${Buffer.from(planCode).toString("base64")}`;
const documentUrl = await browserModule("../../editor/level-builder-document.ts", {
  "../browser/model/aml-root.ts": rootUrl, "./level-plan-source.ts": planUrl,
});
const inspectorUrl = await browserModule("../../editor/level-builder-inspector.ts", {
  "../browser/model/aml-root.ts": rootUrl, "./level-plan-source.ts": planUrl,
});
const source = `<?xml version="1.0"?>
<architecture id="surveyed-court" version="1">
  <!-- Keep the original bowing-paving note. -->
  <floor id='lb-parcel-1' density='standard' points="0 0; 5 0; 5 5; 0 5"/>
</architecture>
<!-- A trailing comment can quote </architecture>. -->
`;
const browser = await launchBrowser();
try {
  const page = await browser.newPage();
  const inspected = await page.evaluate(async ({planUrl,inspectorUrl,documentUrl})=>{
    const {printLevelPlan,readLevelPlan} = await import(planUrl);
    const {levelInspector} = await import(inspectorUrl);
    const {readBuilderDocument} = await import(documentUrl);
    const procedural={kit:"screened-service-midrise",origin:[0,0],width:9.9,depth:10.7,yaw:90,
      parameters:{roofUnit:"paired-vents"}, context:{collisionBoxes:[{id:"shell-proxy",position:[0,0,1],size:[1,2,3]}]}};
    const source=printLevelPlan({pads:[],parcels:[{kind:"building",outline:[],elevation:0,floors:6,procedural}]});
    const opened=readBuilderDocument(source);
    const field=document.createElement("textarea"), panel=document.createElement("div");
    document.body.append(panel);
    field.value=source;
    let updated;
    levelInspector(panel,field,text=>{ updated=text; },opened.owns)({offset:source.indexOf("<object")});
    panel.querySelector('[name="floors"]').value="9";
    panel.querySelector("form").requestSubmit();
    if (!updated) throw Error("Inspector did not rebuild the prefab. "+panel.querySelector("output")?.textContent);
    panel.remove();
    const plan=readLevelPlan(updated);
    const baked=new DOMParser().parseFromString(updated,"application/xml").querySelector("object");
    const west=JSON.parse(baked.getAttribute("prefab")).root.children.find(x=>x.id==="roof-main-unit");
    const manual=updated.replace("roof-hardware.geometry.json","custom-hardware.geometry.json");
    const imported=readBuilderDocument(manual);
    const extra=document.createElement("div");
    const inspect=levelInspector(extra,field,()=>{});
    field.value=manual;
    inspect({offset:manual.indexOf("<object")});
    const customProtected=!extra.querySelector('[name="floors"]');
    field.value=updated;
    inspect({offset:updated.indexOf("<object")});
    const fittedValue=extra.querySelector('[name="floors"]')?.value;
    return [plan.parcels[0].floors,plan.parcels[0].procedural.parameters,plan.parcels[0].procedural.context,west.transform.position,
      printLevelPlan(plan)===updated,imported.write(imported.plan)===manual,customProtected,fittedValue];
  },{planUrl,inspectorUrl,documentUrl});
  assert.deepEqual(inspected,[9,{roofUnit:"paired-vents"},{collisionBoxes:[{id:"shell-proxy",position:[0,0,1],size:[1,2,3]}]},[-4.18,-0.17,37.53],true,true,true,"9"]);
  const generated = await page.evaluate(async url => {
    const { printLevelPlan, readLevelPlan } = await import(url);
    return [["narrow-stepped-midrise",13.4,10.6,11,"upper-storeys"],["banded-corner",36.08,28.08,11,"upper-storeys"],
      ["screened-service-midrise",9.9,10.7,9,"upper-storeys"],["external-stair-block",15.7,12.67,6,"upper-storeys"],
      ["teal-tower",65.06,43.03,5,undefined],
      ["dark-ribbon-office",15.37,18.18,6,undefined]].map(([kit,width,depth,floors,shell]) => {
      const parcel = {kind:"building",outline:[],elevation:0.5,floors,seed:4,procedural:{
        kit,origin:[20,2],width,depth,yaw:90,...(shell && {shell})}};
      const source = printLevelPlan({pads:[],parcels:[parcel]});
      const object = new DOMParser().parseFromString(source,"application/xml").querySelector("object");
      const plan = readLevelPlan(source), baked = JSON.parse(object.getAttribute("prefab"));
      return [object.hasAttribute("src"),baked.format,JSON.parse(object.getAttribute("build")).generator,
        plan?.parcels?.[0].floors,!!plan && printLevelPlan(plan) === source];
    });
  }, planUrl);
  assert.deepEqual(generated,[[false,"studiospec-prefab","construction.narrow-stepped",11,true],
    [false,"studiospec-prefab","construction.banded-corner",11,true],
    [false,"studiospec-prefab","construction.screened-service",9,true],[false,"studiospec-prefab","construction.external-stair",6,true],
    [false,"studiospec-prefab","construction.teal-tower",5,true],[false,"studiospec-prefab","construction.dark-ribbon",6,true]]);
  const actual = await page.evaluate(async ({ documentUrl, inspectorUrl, source }) => {
    const { readBuilderDocument } = await import(documentUrl);
    const { levelInspector } = await import(inspectorUrl);
    const addition = {
      pads: [],
      waters: [{
        serial: 7, outline: [[0, 0], [5, 0], [5, 4], [0, 4]], holes: [[[1, 1], [1, 3], [4, 3], [4, 1]]],
        elevation: 1.85, finish: { rippleSpeed: 0, flowSpeed: 0.16, flowDirection: 90 },
      }],
      parcels: [
        { kind: "slab", outline: [[0, 0], [5, 0], [0, 4]], elevation: 2, finish: "pale-concrete" },
        {
          kind: "roof", outline: [[0, 0], [5, 0], [5, 4], [0, 4]], elevation: 6, thickness: 0.5,
          holes: [[[1, 1], [1, 3], [4, 3], [4, 1]]],
        },
        {
          kind: "plaza", outline: [[5, 0], [10, 0], [10, 4], [5, 4]], elevation: 0,
          program: "garden", density: "none", use: "pedestrian", paving: "quay-stripe",
        },
        {
          kind: "building", outline: [[0, 4], [5, 4], [5, 8], [0, 8]], elevation: 0,
          kit: "industrial", floors: 2, height: 7.5, frontEdge: 0, seed: 763, officeStyle: "office-glass", closed: true,
        },
        {
          kind: "plaza", outline: [[5, 4], [10, 4], [10, 8], [5, 8]], elevation: 0,
          program: "industrial", density: "none", use: "indoor", finish: "hall-concrete", thickness: 0.05, visualOnly: true,
        },
        {
          kind: "building", outline: [[35.2, 12.8], [35.2, 28.59], [23.5, 28.59], [23.5, 12.8]],
          elevation: 0.25, floors: 5, seed: 1, visualOnly: true,
          procedural: { kit: "framed-window-office", origin: [30, 20], width: 15.79, depth: 11.7, yaw: 90 },
        },
      ],
      runs: [{
        kind: "wall", start: [0, 0, 2], end: [5, 0, 2], width: 0.5, height: 3.5,
        doorway: true, doorwayWidth: 2, doorwayHeight: 2.5,
        openings: [{ kind: "window", station: 0.75, sill: 1.035, width: 0.8, height: 1.33, collidable: false }],
      }, {
        kind: "ramp", start: [0, 0, 0], end: [8, 4, 1.5], width: 2, thickness: 0.18, finish: "graphite",
        segments: [{ to: [3, 0, 0.75] }, { control: [4, 0, 1], to: [5, 1, 1.125] }, { to: [8, 4, 1.5] }],
      }, {
        kind: "wall", start: [10, 8, 0], end: [8, 10, 0], width: 0.25, height: 2.8, hidden: true,
        arc: { center: [8, 8], radius: 2, angle: 0, sweep: 90 }, finish: "asphalt",
      }],
      markers: [
        { kind: "attacker_spawn", position: [2, 1, 0] },
        { kind: "defender_spawn", position: [1, 3, 2] },
      ],
      routes: [{ from: 0, to: 1 }],
      props: [{
        asset: "@standard/wood/bench.prefab.json", position: [10, 3, 2], yaw: 90, scale: 1.15,
        parameters: { length: 2.4, finish: "Painterly" },
        dedicatedLightmap: { texelsPerMeter: 88 },
      }, {
        asset: "@standard/industrial/pipe-fence.prefab.json", position: [2, 5, 2], yaw: 0, scale: 1,
        parameters: { nodes: [[0, 0, 0], [2, 0, 0], [2, 1, 0.25]], tint: "#b8794c" },
      }],
      lights: [{ position: [3, 2, 3.19], width: 1.2, depth: 4, thickness: 0.06, yaw: 45, mode: "runtime" }],
    };
    const draft = readBuilderDocument(source);
    const edited = draft.write(addition);
    const loaded = readBuilderDocument(edited);
    const legacyWaterSource = edited.replace('opacity="0.4816"', 'opacity="0.28"');
    const legacyWater = readBuilderDocument(legacyWaterSource);
    const paintedWater = structuredClone(addition);
    Object.assign(paintedWater.waters[0].finish, { tint: [0, 0.25, 1], clarity: 0.5, roughness: 0.2 });
    const savedDiffuserSource = edited.replace('emissive-strength="0.35"', 'emissive-strength="0.28"');
    const savedDiffuser = readBuilderDocument(savedDiffuserSource);
    const windowEdit = structuredClone(loaded.plan);
    windowEdit.runs[0].openings[0].hidden = true;
    const hiddenWindowSource = loaded.write(windowEdit);
    const reopenedWindow = readBuilderDocument(hiddenWindowSource);
    const plainBuilder = readBuilderDocument('<architecture version="1" id="level-builder-yard" name="Loading Yard" validation="premap">\n'
      + '  <material id="concrete" color="#899d96"/>\n</architecture>\n');
    const withProfile = plainBuilder.write(addition).replace('validation="premap"', 'validation="premap" lighting-profile="stoa.lighting.ts"');
    const profiled = readBuilderDocument(withProfile);
    const sourceInput = document.createElement("textarea");
    sourceInput.value = source;
    let revisedSource;
    const select = levelInspector(document.body, sourceInput, value => { revisedSource = value; });
    select({ offset: source.indexOf("<floor") });
    document.querySelector('select[name="density"]').value = "dense";
    document.querySelector("form").requestSubmit();
    const managedInput = document.createElement("textarea");
    managedInput.value = edited;
    const managedPanel = document.createElement("div");
    document.body.append(managedPanel);
    let resizedOpening;
    const selectManaged = levelInspector(managedPanel, managedInput, next => {
      resizedOpening = readBuilderDocument(next);
    }, loaded.owns);
    selectManaged({ offset: edited.indexOf("<opening") });
    managedPanel.querySelector('input[name="height"]').value = "2.4";
    managedPanel.querySelector("form").requestSubmit();
    const resizedDoor = resizedOpening?.plan.runs[0].doorwayHeight;
    selectManaged({ offset: edited.indexOf('<opening id="lb2-run-1-opening-1"') });
    managedPanel.querySelector('input[name="height"]').value = "1.5";
    managedPanel.querySelector("form").requestSubmit();
    const resizedWindow = resizedOpening?.plan.runs[0].openings?.[0];
    selectManaged({ offset: edited.indexOf('<object id="lb2-parcel-6"') });
    managedPanel.querySelector('input[name="width"]').value = "17.18";
    managedPanel.querySelector('input[name="floors"]').value = "";
    managedPanel.querySelector('select[name="shell"]').value = "ground-access";
    managedPanel.querySelector("form").requestSubmit();
    const revisedBuilding = resizedOpening?.plan.parcels?.[5];
    const advanced = edited
      .replace('id="lb2-parcel-6"', 'id="lb2-parcel-6" overrides=\'{"roof-main-unit/visual":{"src":"@standard/tokyo-office/dark-ribbon-kit/paired-roof-vents.geometry.json"}}\'')
      .replace('</architecture>', '  <building-membership id="complex" members="lb2-parcel-6"/>\n</architecture>');
    const advancedPlan = readBuilderDocument(advanced);
    const nextPlan = { pads: [], parcels: [{ kind: "building", outline: [], elevation: 0, floors: 6,
      procedural: { kit: "screened-service-midrise", origin: [40, 0], width: 9.9, depth: 10.7, yaw: 180, shell: "upper-storeys" } }] };
    const advancedEdited = advancedPlan.write(nextPlan);
    const advancedReopened = readBuilderDocument(advancedEdited);
    const imported = '<architecture version="1" id="test"><visual-item id="cabinet" src="cabinet.geometry.json"/></architecture>';
    const importedInput = document.createElement("textarea");
    importedInput.value = imported;
    const importedPanel = document.createElement("div");
    document.body.append(importedPanel);
    let updatedProp;
    const selectImported = levelInspector(importedPanel, importedInput, next => { updatedProp = next; });
    selectImported({ offset: imported.indexOf("<visual-item") });
    const checkbox = importedPanel.querySelector('input[name="dedicated-lightmap"]');
    checkbox.click();
    importedPanel.querySelector('input[name="lightmap-texels-per-meter"]').value = "88";
    importedPanel.querySelector("form").requestSubmit();
    const detailedProp = updatedProp;
    importedInput.value = detailedProp;
    selectImported({ offset: detailedProp.indexOf("<visual-item") });
    const receiver = importedPanel.querySelector('select[name="baked-lighting"]');
    receiver.value = "probes";
    receiver.dispatchEvent(new Event("change"));
    importedPanel.querySelector("form").requestSubmit();
    const empty = '<architecture id="empty" version="1"/>';
    const emptyDraft = readBuilderDocument(empty);
    return {
      edited, revisedSource, loadedPlan: loaded.plan,
      legacyWaterSource, reopenedWater: legacyWater.write(legacyWater.plan), paintedWater: draft.write(paintedWater),
      hiddenWindowSource, reopenedWindow: reopenedWindow.write(reopenedWindow.plan),
      savedDiffuserSource, preservedDiffuser: savedDiffuser.write(savedDiffuser.plan),
      roundtrip: loaded.write(loaded.plan),
      cleared: loaded.write({ pads: [] }),
      revertedEmpty: emptyDraft.write(emptyDraft.plan),
      canAddToEmpty: !!readBuilderDocument(emptyDraft.write(addition)),
      profiledSource: profiled.write(profiled.plan),
      profiledRuns: profiled.plan.runs.length,
      resizedDoor, resizedWindow, revisedBuilding,
      advanced, advancedEdited, advancedRoundtrip: advancedReopened.write(advancedReopened.plan),
      advancedCleared: advancedReopened.write({ pads: [] }),
      detailedProp, probeProp: updatedProp,
    };
  }, { documentUrl, inspectorUrl, source });
  assert.match(actual.edited, /<slab id="lb2-parcel-1" profile="lb2-parcel-1-outline"[^\n]*material="lb2-pale-concrete"/);
  assert.match(actual.edited, /<hole points="1 1; 1 3; 4 3; 4 1"\/>/);
  assert.match(actual.edited, /<roof id="lb2-parcel-2" profile="lb2-parcel-2-outline" elevation="6" thickness="0.5"/);
  assert.match(actual.edited, /<opening id="lb2-run-1-doorway" host="lb2-run-1" shape="rectangle" center="2.5 1.25" width="2" height="2.5"/);
  assert.match(actual.edited, /<glazing id="lb2-run-1-opening-1-glass" opening="lb2-run-1-opening-1" depth="0.012" material="lb2-glass" collidable="false"/);
  assert.equal(actual.hiddenWindowSource, actual.edited.replace(/(<(?:frame|glazing) id="lb2-run-1-opening-1-(?:frame|glass)"[^\n]*)(\/>)/g,
    '$1 visible="false"$2'));
  assert.equal(actual.reopenedWindow, actual.hiddenWindowSource);
  assert.match(actual.edited, /density="none" use="pedestrian" paving="quay-stripe"/);
  assert.match(actual.edited, /<material id="lb2-hall-concrete"[^\n]+recipe="@standard\/concrete\/painterly\.material\.ts"[^\n]+recipe-preview-resolution="512"/);
  assert.match(actual.edited, /use="indoor" thickness="0.05" collidable="false" material="lb2-hall-concrete"/);
  assert.match(actual.edited, /floors="2" height="7.5" front-edge="0" seed="763" subtheme="office-glass" entrance="false"/);
  assert.match(actual.edited, /<object id="lb2-parcel-6"[^>]*construction\.framed-window[^>]*\/\>/);
  assert.match(actual.edited, /<marker id="lb2-marker-1"/);
  assert.match(actual.edited, /<route id="lb2-route-1" from="lb2-marker-1" to="lb2-marker-2" min-routes="1"/);
  assert.match(actual.edited, /<path id="lb2-run-2-axis" points="0 0 0">/);
  assert.match(actual.edited, /<quadratic controls="4 0 1" to="5 1 1.125"\/>/);
  assert.match(actual.edited, /<ramp id="lb2-run-2" path="lb2-run-2-axis" material="lb2-graphite" width="2" thickness="0.18"/);
  assert.match(actual.edited, /<wall id="lb2-run-3" path="lb2-run-3-axis" material="lb2-asphalt" thickness="0.25" height="2.8" visible="false"\/>/);
  assert.match(actual.edited, /<object id="lb2-prop-1" src="@standard\/wood\/bench\.prefab\.json" position="10 3 2" rotation="0 0 90" scale="1.15 1.15 1.15"/);
  assert.match(actual.edited, /<box id="lb2-light-1" position="3 2 3.19" anchor="bottom-center" rotation="0 0 45" width="1.2" depth="4" height="0.06" material="lb2-builder-light-panel" collidable="false" lighting-fixture="runtime"/);
  const bench = actual.edited.match(/<object id="lb2-prop-1"[^>]* overrides="([^"]+)"/);
  assert.ok(bench, "placed bench declares its component overrides");
  const parameters = { length: 2.4, finish: "Painterly" };
  assert.deepEqual(JSON.parse(bench[1].replaceAll("&quot;", '"')), { model: { parameters }, collision: { parameters } });
  assert.equal(actual.roundtrip, actual.edited);
  assert.match(actual.edited, /id="lb2-water-7-finish" color="#45828c" roughness="0.11" opacity="0.4816"/);
  assert.equal(actual.reopenedWater, actual.legacyWaterSource);
  assert.match(actual.paintedWater, /id="lb2-water-7-finish" color="#0089ff" roughness="0.2" opacity="0.75"/);
  assert.equal(actual.preservedDiffuser, actual.savedDiffuserSource);
  assert.equal(actual.cleared, source);
  assert.equal(actual.revisedSource, source.replace("density='standard'", 'density="dense"'));
  assert.deepEqual(actual.loadedPlan.parcels[0].outline, [[0, 0], [5, 0], [0, 4]]);
  assert.deepEqual(actual.loadedPlan.parcels[1].holes, [[[1, 1], [1, 3], [4, 3], [4, 1]]]);
  assert.match(actual.edited, /<water id="lb2-water-7" profile="lb2-water-7-outline" elevation="1.85" material="lb2-water-7-finish"\/>/);
  assert.deepEqual(actual.loadedPlan.waters, [{
    serial: 7, outline: [[0, 0], [5, 0], [5, 4], [0, 4]], holes: [[[1, 1], [1, 3], [4, 3], [4, 1]]],
    elevation: 1.85, finish: { rippleSpeed: 0, flowSpeed: 0.16, flowDirection: 90 },
  }]);
  assert.equal(actual.loadedPlan.parcels[4].finish, "hall-concrete");
  assert.deepEqual(actual.loadedPlan.parcels[5], {
    kind: "building", outline: [[35.2, 12.8], [35.2, 28.59], [23.5, 28.59], [23.5, 12.8]],
    elevation: 0.25, floors: 5, seed: 1, visualOnly: true,
    procedural: { kit: "framed-window-office", origin: [30, 20], width: 15.79, depth: 11.7, yaw: 90 },
  });
  assert.equal(actual.revisedBuilding.procedural.width, 17.18);
  assert.equal(actual.revisedBuilding.procedural.shell, "ground-access");
  assert.equal(actual.revisedBuilding.floors, undefined);
  assert.match(actual.advancedEdited, /<object id="lb3-parcel-1"[^>]*construction\.screened-service/);
  assert.equal(actual.advancedRoundtrip, actual.advancedEdited);
  assert.equal(actual.advancedCleared, actual.advanced);
  assert.deepEqual(actual.loadedPlan.lights, [{ position: [3, 2, 3.19], width: 1.2, depth: 4, thickness: 0.06, yaw: 45, mode: "runtime" }]);
  assert.equal(actual.loadedPlan.runs[0].doorwayWidth, 2);
  assert.deepEqual(actual.loadedPlan.runs[1].segments[1], { control: [4, 0, 1], to: [5, 1, 1.125] });
  assert.deepEqual(actual.loadedPlan.runs[2].arc, { center: [8, 8], radius: 2, angle: 0, sweep: 90 });
  assert.equal(actual.loadedPlan.runs[2].hidden, true);
  assert.equal(actual.loadedPlan.runs[2].visualOnly, undefined);
  assert.equal(actual.resizedDoor, 2.4);
  assert.deepEqual(actual.resizedWindow, { kind: "window", station: 0.75, sill: 1.035, width: 0.8, height: 1.5, collidable: false });
  assert.deepEqual(actual.loadedPlan.routes, [{ from: 0, to: 1 }]);
  assert.deepEqual(actual.loadedPlan.props, [{
    asset: "@standard/wood/bench.prefab.json", position: [10, 3, 2], yaw: 90, scale: 1.15,
    parameters: { length: 2.4, finish: "Painterly" },
    dedicatedLightmap: { texelsPerMeter: 88 },
  }, {
    asset: "@standard/industrial/pipe-fence.prefab.json", position: [2, 5, 2], yaw: 0, scale: 1,
    parameters: { nodes: [[0, 0, 0], [2, 0, 0], [2, 1, 0.25]], tint: "#b8794c" },
  }]);
  assert.match(actual.detailedProp, /dedicated-lightmap="true" lightmap-texels-per-meter="88"/);
  assert.match(actual.probeProp, /baked-lighting="probes"/);
  assert.doesNotMatch(actual.probeProp, /dedicated-lightmap|lightmap-texels-per-meter/);
  assert.equal(actual.revertedEmpty, '<architecture id="empty" version="1"/>');
  assert.equal(actual.canAddToEmpty, true);
  assert.match(actual.profiledSource, /lighting-profile="stoa.lighting.ts"/);
  assert.equal(actual.profiledRuns, 3);
} finally {
  await browser.close();
}
