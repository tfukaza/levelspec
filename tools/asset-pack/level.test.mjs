import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { readRenderTiers } from "./render-build.mjs";
import { annotateBuildingGroups } from "./building-groups.mjs";
import { entryBytes } from "../../compiler/tools/delivery/visual-entry.mjs";
import { nativeExecutable, reviewBuild } from "../../compiler/tools/native-executable.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createProject, importAssetPack, openProject, saveProject, resolveProjectPrefab } from "@superspec/studio/project";
import { validateBytes } from "gltf-validator";
import { buildFramedOffice } from "../../compiler/plugins/buildings/framed-office.ts";

const cli = fileURLToPath(new URL("../levelspec.mjs",import.meta.url));

test("baked draws retain fixed multipart prefab placements while cross-placement instances remain shared", () => {
  const kit = {root:{id:"kit", children:[{id:"body"}, {id:"fixtures",children:[{id:"lamp"}]}]}};
  const moving = structuredClone(kit);
  moving.root.children[1].components = [{id:"motion",type:"game.hinge",writes:["transform"]}];
  const single = {root:{id:"single",components:[{id:"render-group",type:"render.group"}]}};
  const placements = ["one","two","one/actor","authored"].map((id,i) => ({id,prefab:["kit","kit","moving","single"][i]}));
  const model = objectId => ({mesh:0,extras:{objectId}});
  const batch = owners => ({mesh:0,extensions:{EXT_mesh_gpu_instancing:{attributes:{TRANSLATION:1}}},
    extras:{batchPlacementOwners:owners}});
  const meshes = [
    model("one/__root/body/visual"), model("two/__root/body/visual"),
    batch(["one/__root/fixtures/lamp/a","one/__root/fixtures/lamp/b"]),
    batch(["two/__root/fixtures/lamp/visual","one/__root/fixtures/lamp/visual"]),
    model("one/actor/__root/body/visual"), model("one/actor/__root/fixtures/lamp/visual"), model("authored/__root/visual")
  ];
  const doc = {extras:{superspec:{gameObjects:{prefabs:{kit,moving,single},placements}}},
    scene:0,scenes:[{nodes:meshes.map((_,i)=>i)}],nodes:meshes};
  const mixed = structuredClone(meshes[3]);
  assert.equal(annotateBuildingGroups(doc),4);
  assert.deepEqual(meshes.map(n=>n.extras.superspecLodGroup),["one","two","one",undefined,undefined,undefined,"authored"]);
  assert.deepEqual(meshes[3],mixed);
});

test("an editable export carries all current lighting tier pages and excludes a stale build", async t => {
  const directory = await mkdtemp(join(tmpdir(),"level-render-build-"));
  t.after(() => rm(directory,{recursive:true,force:true}));
  const generation = "builds/abcd";
  const folder = join(directory,generation,"tiers/high");
  await mkdir(join(folder,"pages"),{recursive:true});
  const source = '<architecture version="1" id="sample"></architecture>';
  await writeFile(join(directory,"scene.aml"),source);
  const entry = join(directory,"project.studio.json");
  await writeFile(entry,JSON.stringify({schemaVersion:1,kind:"world",entry:"scene.aml",assets:{},lighting:generation+"/lighting.json"}));
  const compilerBuild = await reviewBuild(nativeExecutable("levelspec-compiler", process.env.LEVELSPEC_CLI));
  const inputs = {source:createHash("sha256").update(source).digest("hex"),catalog:{},companions:{},compilerBuild};
  await writeFile(join(directory,generation,"lighting.json"),JSON.stringify({version:1,generation,inputs,tiers:{high:"tiers/high/scene.glb"}}));
  const glb = entryBytes({asset:{version:"2.0"},scene:0,scenes:[{nodes:[]}],nodes:[],
    extras:{superspecMaterialTables:{page:"pages/albedo.png"}}}, Buffer.alloc(0));
  await writeFile(join(folder,"scene.glb"),glb);
  await writeFile(join(folder,"pages/albedo.png"),new Uint8Array([8,9]));
  const tiers = await readRenderTiers(entry);
  assert.deepEqual(Object.keys(tiers.high).sort(),["pages/albedo.png","scene.glb"]);
  assert.deepEqual(tiers.high["scene.glb"],glb);
  const receipt = join(directory,generation,"lighting.json");
  const latest = JSON.parse(await readFile(receipt,"utf8"));
  delete latest.inputs.compilerBuild;
  await writeFile(receipt,JSON.stringify(latest));
  assert.equal(await readRenderTiers(entry),undefined);
  latest.inputs.compilerBuild = compilerBuild;
  await writeFile(receipt,JSON.stringify(latest));
  await writeFile(join(directory,"scene.aml"),source+"\n");
  assert.equal(await readRenderTiers(entry),undefined);
});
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
  for (const [i,id] of ["near-west","near-east","distant"].entries()) office.root.children.push({
    id,transform:{position:[i*2,0,0]},components:[{id:"visual",type:"render.model",
      config:{src:"@standard/power/courtyard-socket.geometry.json"}}]});
  office.root.components = [{id:"distance",type:"render.lod",config:{near:["near-west","near-east"],far:"distant",distance:100}}];
  await writeFile(join(dir,"office.prefab.json"),JSON.stringify(office));
  const viewsName = ".superspec-project-settings.json";
  const views = [{id:"entrance",eye:[4,0,2],target:[0,0,1]}];
  const cameraSequence = {version:1,id:"opening",shots:[{id:"gate",keyframes:[0,1].map(time => ({
    time,position:[4,time,2],target:[0,0,1],fov:50,
  })),title:{text:"Yard",font:"title.woff2",tracking:3}}]};
  const font = Uint8Array.of(2,3,5,7);
  await writeFile(join(dir,"title.woff2"),font);
  await writeFile(join(dir,viewsName),JSON.stringify({views,cameraSequence}));
  const studio = join(dir,"project.studio.json");
  await writeFile(studio,JSON.stringify({schemaVersion:1,kind:"world",entry:"yard.aml",assets:{"office.prefab.json":"office.prefab.json",[viewsName]:viewsName,"title.woff2":"title.woff2"},lighting:null}));
  const target = join(dir,"yard.sspack");
  const conversion = run(["export",studio,"--out",target,"--json"]);
  assert.equal(conversion.status,0,conversion.stderr || conversion.stdout);
  const packed = await readFile(target);
  const result = run(["export",source,"--out",target,"--json"]);
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(await readFile(target),packed,"both paths use the same editable level");
  const {project,entries} = await importAssetPack(createProject("game"),packed);
  const gameFile = join(dir,"yard.ssproject");
  const gameExport = run(["export",studio,"--out",gameFile,"--json"]);
  assert.equal(gameExport.status,0,gameExport.stderr);
  const game = await openProject(await readFile(gameFile));
  for (const current of [game,project]) {
    const root = resolveProjectPrefab(current, entries[0]).root;
    const id = root.components.find(c => c.type === "scene.sequence").config.asset;
    const resource = current.assets.find(a => a.id === id);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(resource.files[resource.entry])),cameraSequence);
    assert.deepEqual([...resource.files["title.woff2"]],[...font]);
  }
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
  const building = resolveProjectPrefab(project,root.bindings[child("office").components[0].config.asset]).root;
  assert.ok(building.components.some(c => c.type === "render.group"));
  const lod = building.components.find(c => c.type === "render.lod");
  assert.ok(lod?.config.near.length > 1 && building.children.some(c => c.id === lod.config.far),
    "the editable office switches its near children together at their native parent");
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
