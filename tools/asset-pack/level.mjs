import { Euler, Matrix4, Quaternion, Vector3 } from "three";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { createProject, saveProject, sceneFingerprint, writeAssetPack } from "@superspec/studio/project";
import { entityDelivery } from "../../compiler/tools/delivery/entity-delivery.mjs";
import { bindGameplay } from "./gameplay.mjs";
import { materialAssets } from "./materials.mjs";
import { equivalentDraws, openGlb, selectGlb } from "./glb.mjs";
import { parseCameraSequence, sequenceCompanions } from "../../compiler/browser/model/camera-sequence.ts";
import { restorePrefabLods } from "./editable-assemblies.mjs";

const utf8 = new TextEncoder();
const jsonBytes = data => utf8.encode(JSON.stringify(data));
const degrees = 180 / Math.PI;
const identity = new Matrix4();
export const settingsFiles = [".superspec-graphics-delivery.json",".superspec-post-processing.json",".superspec-project-settings.json"];

/** Encode each arbitrary UTF-8 source ID as a stable portable filename segment. */
function segment(id) {
  const encoded = Array.from(utf8.encode(id), b => /[a-zA-Z0-9-]/.test(String.fromCharCode(b))
    ? String.fromCharCode(b) : "_" + b.toString(16).padStart(2, "0")).join("");
  if(encoded.length>180) return encoded.slice(0,100)+"_hash_"+bytesToHex(sha256(utf8.encode(id)));
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(encoded) ? "_id_" + encoded : encoded;
}

/** Resolve a compiler object ID against a map of its authored or generated ancestors. */
function ancestor(id, map) {
  while (id) {
    if (map.has(id)) return map.get(id);
    const slash = id.lastIndexOf("/");
    if (slash < 0) return;
    id = id.slice(0, slash);
  }
}

/** Recover extrinsic Z-up angles for ordinary editable placements, preserving shear exactly. */
function place(id, slot, matrix) {
  const node = {id, components:[{id:"instance",type:"studio.prefab",config:{asset:slot}}]};
  if (matrix.equals(identity)) return node;
  const position = new Vector3(), rotation = new Quaternion(), scale = new Vector3();
  matrix.decompose(position, rotation, scale);
  const trs = new Matrix4().compose(position, rotation, scale);
  if (trs.elements.some((n,i) => Math.abs(n - matrix.elements[i]) > 1e-10 * Math.max(1,Math.abs(n)))) {
    node.components[0].config.frame = matrix.toArray();
  } else {
    const euler = new Euler().setFromQuaternion(rotation, "ZYX");
    node.transform = {position:position.toArray(), rotation:[euler.x*degrees,euler.y*degrees,euler.z*degrees],scale:scale.toArray()};
  }
  return node;
}

/** Compiler architecture records carry three basis columns and a translation in metres. */
function objectMatrix(object) {
  const columns = object?.matrix;
  return columns ? new Matrix4().fromArray(columns.flatMap((c,i) => [...c,Number(i===3)])) : identity.clone();
}

/** Compile editable assets from one audited visual/collision/navigation snapshot. */
export function levelAssets(visualBytes, collisionBytes, navigation, companions = {}) {
  const visual = openGlb(visualBytes), collision = openGlb(collisionBytes);
  const meta = visual.doc.extras.superspec;
  const prefix = segment(meta.id), assets = [], root = {id:"level",children:[],components:[]};
  const rootBindings = Object.create(null), definitions = new Map();
  const architecture = new Map(meta.architecture?.objects.map(o => [o.id,o]) ?? []);
  const buildings = new Set([...architecture.values()].filter(o => o.attributes?.["building-role"] === "building").map(o => o.id));
  const placements = new Map(meta.gameObjects?.placements.map(p => [p.id,p]) ?? []);
  const groups = new Map(), instanceSlots = new Map();
  const authoredIds=new Set([...placements.keys(),...architecture.keys(),...(meta.architecture?.metadata??[]).map(m=>m.id)]);
  const localIds=new Set();
  function placementId(source) {
    const simple=!source.includes("/") && utf8.encode(source).length<=256;
    const base=simple?source:segment(source);
    let id=base,n=0;
    while(localIds.has(id) || !simple && authoredIds.has(id))
      id=base.slice(0,160)+"-"+ ++n;
    localIds.add(id);
    return id;
  }

  const materialId = materialAssets(visual,assets,prefix,segment);
  /** Return (and if needed create) the independent object's exported prefab and binding scope. */
  function group(key, source, frame) {
    let existing = groups.get(key);
    if (existing) return existing;
    const template = source ? structuredClone(source.root) : {id:"object"};
    const byPath = new Map();
    function visit(node,path) {
      byPath.set(path,{node,visual:[],collision:[],path});
      // Keep gameplay and dynamic collision data; replace generated visual resources with local meshes.
      node.components = (node.components ?? []).filter(c => ![
        "render.boxes","render.model","render.lod","treespec.plant","collision.geometry","construction.generate",
      ].includes(c.type));
      for (const child of node.children ?? []) visit(child,path + "/" + child.id);
    }
    visit(template,"__root");
    existing = {key,template,frame,byPath,bindings:Object.create(null)};
    groups.set(key,existing);
    return existing;
  }
  /** Attach a reusable prefab to the assembled level without copying its hierarchy. */
  function attach(id, key, frame) {
    const assetId = prefix + "/objects/" + segment(key);
    if (!instanceSlots.has(assetId)) {
      const slot = "part-" + instanceSlots.size;
      instanceSlots.set(assetId,slot);
      rootBindings[slot] = assetId;
    }
    root.children.push(place(placementId(id),instanceSlots.get(assetId),frame));
    return assetId;
  }
  const draws = new Map([...placements.keys()].map(id => [id,{visual:[],collision:[]}]));
  for (const [role,input] of [["visual",visual],["collision",collision]]) {
    input.doc.nodes.forEach((node,index) => {
      if (node.mesh === undefined) return;
      const p = ancestor(node.extras?.objectId ?? node.name,placements);
      if (p) draws.get(p.id)[role].push(index);
    });
  }
  const variants = new Map(), placementKeys = new Map();
  for (const p of placements.values()) {
    const matrix = new Matrix4().fromArray(p.frame);
    const choices = variants.get(p.prefab) ?? [];
    let chosen = choices.find(candidate => equivalentDraws(visual,draws.get(candidate.id).visual,draws.get(p.id).visual,candidate,p)
      && equivalentDraws(collision,draws.get(candidate.id).collision,draws.get(p.id).collision,candidate,p));
    if (!chosen) {
      chosen = p;
      placementKeys.set(p.id,"prefab-" + p.prefab + (choices.length ? "-at-" + p.id : ""));
      choices.push(p);
      variants.set(p.prefab,choices);
    }
    const key = placementKeys.get(chosen.id);
    placementKeys.set(p.id,key);
    attach(p.id,key,matrix);
    if (!definitions.has(key)) {
      definitions.set(key,p.id);
      group(key,meta.gameObjects.prefabs[p.prefab],matrix);
    }
  }
  /** Assign each visible draw or collider to the deepest authored game object owning it. */
  function collect(input, role) {
    input.doc.nodes.forEach((n,index) => {
      if (n.mesh === undefined) return;
      const owner = n.extras?.objectId ?? n.name;
      const p = ancestor(owner,placements);
      let target;
      if (p) {
        const key = placementKeys.get(p.id);
        if (definitions.get(key) !== p.id) return;
        const g = groups.get(key);
        const path = owner.slice(p.id.length + 1);
        target = ancestor(path,g.byPath) ?? g.byPath.get("__root");
        // Dynamic and static authored box/prism colliders are already editable on the object.
        if (role === "collision" && target.node.components.some(c =>
          ["collision.prism","collision.boxes"].includes(c.type) &&
          (path === target.path + "/" + c.id || path.startsWith(target.path + "/" + c.id + "/")))) return;
      } else {
        const resolved = architecture.get(owner);
        const feature = resolved?.assemblies?.find(id => buildings.has(id)) ??
          resolved?.instances?.[0] ?? resolved?.assemblies?.[0] ?? owner.split("/")[0];
        const key = "feature-" + feature;
        if (!groups.has(key)) {
          const frame = objectMatrix(architecture.get(feature));
          attach(feature,key,frame);
          group(key,null,frame);
        }
        target = groups.get(key).byPath.get("__root");
      }
      target[role].push(index);
    });
  }
  collect(visual,"visual");
  collect(collision,"collision");
  const declaredAssemblies = visual.doc.extras?.worldSpecAssemblyLods?.groups ?? [];
  restorePrefabLods(visual, groups, definitions);
  for (const g of groups.values()) {
    const id = prefix + "/objects/" + segment(g.key);
    const placement = definitions.get(g.key);
    const building = g.key.startsWith("feature-") && buildings.has(g.key.slice("feature-".length));
    const parts = [...g.byPath.values()];
    const fixedPrefab = placement && parts.filter(part => part.visual.length > 0).length > 1 && parts.every(part =>
      part.node.components.every(c => !c.writes?.length && ["collision.boxes","collision.prism","render.lod","game.marker"].includes(c.type)));
    const assembly = placement && declaredAssemblies.some(group =>
      group.cameraOnly && group.coveredSourceIds.every(source => source.startsWith(placement + "/")));
    if (building || assembly || fixedPrefab) {
      let marker = "visual-group";
      const occupied = new Set([...g.template.children ?? [], ...g.template.components ?? []].map(node => node.id));
      while (occupied.has(marker)) marker += "-group";
      g.template.components.push({id:marker,type:"render.group"});
    }
    for (const [path,data] of g.byPath) {
      const placementId = definitions.get(g.key);
      const matrix = placementId ? objectMatrix(architecture.get(placementId + "/" + path)) : g.frame;
      const inverse = matrix.equals(identity) ? null : matrix.clone().invert().toArray();
      for (const [role,input] of [["visual",visual],["collision",collision]]) {
        if (!data[role].length) continue;
        const part = selectGlb(input,data[role],inverse,undefined,role === "visual");
        const meshId = id + "/" + segment(path) + "/" + role;
        const slot = "mesh-" + Object.keys(g.bindings).length;
        g.bindings[slot] = meshId;
        const bindings = Object.create(null);
        if (role === "visual") for (const [original,local] of part.materialIndices) bindings["material:"+local] = materialId(original);
        assets.push({id:meshId,kind:"mesh",entry:"model.glb",files:{"model.glb":part.bytes},bindings});
        let componentId = role;
        while (data.node.components.some(c => c.id === componentId) || data.node.children?.some(c => c.id === componentId)) componentId += "-mesh";
        data.node.components.push({id:componentId,type:role === "visual" ? "render.model" : "collision.model",config:{asset:slot}});
      }
    }
    assets.push(prefabAsset(id,g.template,g.bindings));
  }
  const setting = name => companions[name] ? JSON.parse(new TextDecoder().decode(companions[name])) : undefined;
  // Resolve application-specific membership once. The engine receives ordinary object policies.
  const delivery = setting(settingsFiles[0]);
  if (delivery) {
    delivery.objects = {};
    const owners = new Set(visual.doc.nodes.map(n => n.extras?.objectId).filter(Boolean));
    for (const tier of ["very-low","low","medium","high"]) {
      const policy = entityDelivery(delivery,tier,meta.architecture);
      const encode = value => JSON.stringify(value, (_key,v) => v instanceof RegExp ? {pattern:v.source} : v);
      const fallback = encode(policy(undefined));
      const groups = new Map();
      for (const id of owners) {
        const record = encode(policy(id));
        if (record === fallback) continue;
        if (!groups.has(record)) groups.set(record, []);
        groups.get(record).push(id);
      }
      delivery.objects[tier] = [...groups].map(([record,ids]) => ({ids,policy:JSON.parse(record)}));
    }
  }
  const views = setting(settingsFiles[2]);
  const sequence = views?.cameraSequence && parseCameraSequence(views.cameraSequence);
  for (const [key,type,value] of [["navigation","navigation.mesh",navigation],["lighting","lighting.profile",meta.lighting],
    ["style","scene.style",meta.style],["graphics","graphics.delivery",delivery],
    ["postprocessing","graphics.postprocessing",setting(settingsFiles[1])],["views","scene.views",views?.views],
    ["sequence","scene.sequence",sequence]]) {
    if (!value) continue;
    const id = prefix + "/settings/" + key, entry = key + ".json";
    const files = {[entry]:jsonBytes(value)};
    if (type === "scene.sequence") for (const name of sequenceCompanions(sequence)) {
      if (!(companions[name] instanceof Uint8Array)) throw Error("Missing camera sequence companion " + name);
      files[name] = companions[name];
    }
    assets.push({id,kind:"resource",entry,files,bindings:{}});
    rootBindings[key] = id;
    let componentId = key;
    while (root.children.some(c => c.id === componentId)) componentId += "-settings";
    localIds.add(componentId);
    root.components.push({id:componentId,type,config:{asset:key}});
  }
  for (const marker of meta.architecture?.metadata ?? []) {
    if (marker.kind !== "marker") continue;
    const {id:sourceId, position = [0,0,0], ...config} = marker.attributes;
    const id=placementId(marker.id);
    root.children.push({id,transform:{position},components:[{id:"marker",type:"game.marker",config}]});
  }
  const rootId = prefix + "/level";
  assets.push(prefabAsset(rootId,root,rootBindings));
  return {id:prefix,entries:[rootId],assets};
}

/** Build a normal StudioSpec prefab asset using stable local component and child IDs. */
function prefabAsset(id, root, bindings) {
  const entry = "object.prefab.json";
  return {id,kind:"prefab",entry,files:{[entry]:jsonBytes({format:"studiospec-prefab",version:1,root})},bindings};
}

/** Decode the shared native/Wasm interchange and emit the same archive as direct SuperSpec authoring. */
export async function packCompiledLevel(input, companions, format = "sspack") {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if (bytes.length < 16 || view.getUint32(0) !== 0x4c534131) throw Error("Invalid LevelSpec asset export.");
  const a = 16 + view.getUint32(4,true), b = a + view.getUint32(8,true), end = b + view.getUint32(12,true);
  if (end !== bytes.length) throw Error("Incomplete LevelSpec asset export.");
  return writeLevel(bytes.subarray(16,a),bytes.subarray(a,b),bytes.subarray(b),companions,format);
}

/** Native hosts may read the independently sized sections directly from disk. */
export async function writeLevel(visual,collision,navigation,companions,format,renderTiers) {
  const pack = await bindGameplay(levelAssets(visual,collision,JSON.parse(new TextDecoder().decode(navigation)),companions));
  let blob;
  if (format === "ssproject") {
    const project = createProject(pack.id);
    project.assets = pack.assets;
    project.modules = pack.modules;
    project.scenes[project.startupScene].objects.push({id:"level",prefab:pack.entries[0]});
    if (renderTiers && !Object.keys(project.modules).length) {
      const tiers = {};
      for (const [tier, files] of Object.entries(renderTiers)) {
        const id = pack.id + "/builds/" + tier;
        project.assets.push({id, kind:"mesh", entry:"scene.glb", files, bindings:{}});
        tiers[tier] = id;
      }
      const fingerprint = await sceneFingerprint(project, project.startupScene);
      project.scenes[project.startupScene].renderBuild = {fingerprint, tiers};
    }
    blob = await saveProject(project);
  } else if (format === "sspack") {
    blob = await writeAssetPack(pack);
  } else throw Error("Unknown SuperSpec export format " + format);
  return {id:pack.id, assetCount:pack.assets.length, blob};
}
