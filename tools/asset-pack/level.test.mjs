import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createProject, importAssetPack, openProject, saveProject, resolveProjectPrefab } from "@superspec/studio/project";
import { validateBytes } from "gltf-validator";
import { buildFramedOffice } from "../../compiler/plugins/buildings/framed-office.ts";

const cli = fileURLToPath(new URL("../levelspec.mjs",import.meta.url));
function run(args) {
  return spawnSync(process.execPath,[cli,...args],{encoding:"utf8",windowsHide:true});
}

test("agent export and World Studio conversion produce independent editable objects and shared material resources",async t => {
  const dir = await mkdtemp(join(tmpdir(),"levelspec-pack-test-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const source = join(dir,"yard.aml");
  const xml = '<architecture version="1" id="yard"><profile id="plan" points="0 0; 6 0; 6 4; 0 4"/><slab id="floor" profile="plan" thickness="0.2"/><object id="office" src="office.prefab.json" position="22 0 0"/><object id="west" src="@standard/gates/garden.prefab.json"/><object id="east" src="@standard/gates/garden.prefab.json" position="4 1 0" rotation="0 0 90"/></architecture>';
  const names=["a/b","a_2fb","branch/"+"t".repeat(280)];
  const extra=names.map((id,i)=>'<object id="'+id+'" src="@standard/gates/garden.prefab.json" position="'+(i*5+30)+' 0 0"/>').join("");
  await writeFile(source,xml.replace("</architecture>",extra+"</architecture>"));
  const office = buildFramedOffice({parameters:{floors:2},context:{},seed:1,signal:new AbortController().signal});
  await writeFile(join(dir,"office.prefab.json"),JSON.stringify(office));
  const viewsName = ".superspec-project-settings.json";
  const views = [{id:"entrance",eye:[4,0,2],target:[0,0,1]}];
  await writeFile(join(dir,viewsName),JSON.stringify({views}));
  const studio = join(dir,"project.studio.json");
  await writeFile(studio,JSON.stringify({schemaVersion:1,kind:"world",entry:"yard.aml",assets:{"office.prefab.json":"office.prefab.json",[viewsName]:viewsName},lighting:null}));
  const target = join(dir,"yard.sspack");
  const conversion = run(["export",studio,"--out",target,"--json"]);
  assert.equal(conversion.status,0,conversion.stderr);
  const packed = await readFile(target);
  const result = run(["export",source,"--out",target,"--json"]);
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(await readFile(target),packed,"both paths use the same editable level");
  const {project,entries} = await importAssetPack(createProject("game"),packed);
  const gameFile = join(dir,"yard.ssproject");
  const gameExport = run(["export",studio,"--out",gameFile,"--json"]);
  assert.equal(gameExport.status,0,gameExport.stderr);
  const game = await openProject(await readFile(gameFile));
  assert.equal(game.scenes.main.objects[0].prefab,entries[0]);
  assert.equal(game.modules["garden.hinge"],project.modules["garden.hinge"]);
  const implementation = game.assets.find(asset => asset.id === game.modules["garden.hinge"]);
  assert.ok(implementation,"the native project ships a runnable gate");
  const {default:hinge} = await import("data:text/javascript;base64," + Buffer.from(implementation.files[implementation.entry]).toString("base64"));
  const leaf = {transform:{rotation:[0,0,12]}};
  const behavior = hinge(leaf,{travelDegrees:80,travelSeconds:1});
  behavior.command("setOpen",true);
  behavior.fixedUpdate(0.5);
  assert.equal(leaf.transform.rotation[2],52);
  const getAsset = id => project.assets.find(asset => asset.id === id);
  const root = getAsset(entries[0]);
  const definition = JSON.parse(new TextDecoder().decode(root.files[root.entry]));
  const viewComponent = definition.root.components.find(c=>c.type==="scene.views");
  const cameras = getAsset(root.bindings[viewComponent.config.asset]);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(cameras.files[cameras.entry])),views);
  const child = id => definition.root.children.find(c => c.id === id);
  const labels=definition.root.children.map(n=>n.id);
  assert.equal(new Set(labels).size,labels.length);
  assert(labels.includes("a_2fb"));
  assert(labels.every(id=>Buffer.byteLength(id)<=256));
  assert.equal(definition.root.children.filter(n=>n.transform?.position[0]>=30).length,3);
  assert.deepEqual(child("east").transform.position,[4,1,0]);
  assert.equal(child("east").components[0].config.asset,child("west").components[0].config.asset);
  assert.equal(getAsset(root.bindings[child("office").components[0].config.asset]).kind,"prefab");
  const gate = getAsset(root.bindings[child("east").components[0].config.asset]);
  const expanded = resolveProjectPrefab(project,gate.id);
  assert.ok(expanded.root.children.find(c => c.id==="leaf").components.some(c => c.type === "garden.hinge"));
  const mesh = project.assets.find(asset => asset.kind === "mesh" && asset.bindings["material:0"]);
  const material = getAsset(mesh.bindings["material:0"]);
  const editable = JSON.parse(new TextDecoder().decode(material.files[material.entry]));
  editable.pbrMetallicRoughness.baseColorFactor = [1,0,0,1];
  material.files[material.entry] = new TextEncoder().encode(JSON.stringify(editable));
  for (const asset of project.assets) {
    if (!asset.entry.endsWith(".glb")) continue;
    const bytes = asset.files[asset.entry];
    if(asset.kind==="mesh" && Object.keys(asset.bindings).some(slot=>slot.startsWith("material:"))) {
      const length=new DataView(bytes.buffer,bytes.byteOffset).getUint32(12,true);
      const doc=JSON.parse(new TextDecoder().decode(bytes.subarray(20,20+length)));
      assert.equal(doc.images,undefined,"bound portable geometry carries no duplicate material images");
    }
    const findings = await validateBytes(bytes);
    assert.equal(findings.issues.numErrors,0,asset.id + ": " + JSON.stringify(findings.issues.messages));
  }
  project.scenes.main.objects.push({id:"city",prefab:root.id});
  project.scenes.other = {objects:[{id:"my-gate",prefab:gate.id,transform:{position:[12,0,0]}}]};
  const reopened = await openProject(new Uint8Array(await (await saveProject(project)).arrayBuffer()));
  assert.deepEqual(reopened.scenes.other.objects,project.scenes.other.objects);
  assert.deepEqual(reopened.assets.find(a => a.id === material.id).files[material.entry],material.files[material.entry]);
  await writeFile(source,'<architecture version="1" id="broken"><slab');
  const failed = run(["export",source,"--out",target]);
  assert.notEqual(failed.status,0);
  assert.deepEqual(await readFile(target),packed,"a failed edit preserves the last exported pack");
});
