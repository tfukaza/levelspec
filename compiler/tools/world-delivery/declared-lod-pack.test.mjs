import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { MeshoptEncoder } from "meshoptimizer";
import { appendDeclaredLod, declaredLodBytes, readDeclaredLod } from "./declared-lod-pack.mjs";
import { readPrototypeJson } from "./prototype-json.mjs";
import { stageMobileCity } from "./city-mobile-delivery.mjs";
import { publishGeometryPages } from "./geometry-pages.mjs";
import { entryBytes, readCityEntry } from "./city-data-textures.mjs";
import { reflectors } from "./bounced-light.mjs";
import { requireGpuMaterialsCli } from "../delivery/materials-cli.mjs";
import { nativeTextureCodec } from "./native-texture-codec.mjs";

test("assembly-only prototypes place detached replacements at each instance transform", async t => {
  const { json, tail } = readCityEntry((await fixture()).bytes);
  for (const node of json.nodes) delete node.extensions?.MSFT_lod;
  for (const material of json.materials) delete material.extensions?.MSFT_lod;
  const root = json.scenes[0].nodes[0];
  const alternate = json.nodes.push({ name: "facade", mesh: 0 }) - 1;
  json.extras = { worldSpecAssemblyLods: { version: 1, groups: [{ id: "lobby", coveredSourceIds: ["front"], coveredNodes: [root],
    levels: [{ distance: 18, nodes: [alternate] }] }] } };
  const source = declaredLodBytes(entryBytes(json, tail)), result = target();
  const dir = await mkdtemp(join(tmpdir(), "assembly-prototypes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await appendDeclaredLod(result, source, { positions: [{ position: [2, 3, 4], heading: 90 }, { position: [12, 6, 4], heading: 0 }],
    name: "front", resourceDir: dir, folder: "parts" });
  const groups = result.extras.worldSpecAssemblyLods.groups;
  assert.equal(groups.length, 2);
  assert.notDeepEqual(groups[0].coveredSourceIds, groups[1].coveredSourceIds);
  for (const [index, group] of groups.entries()) {
    const [replacement] = group.levels[0].nodes;
    const owner = result.nodes.find(node => node.children?.includes(group.coveredNodes[0]));
    assert.deepEqual(owner.translation, index ? [12, 4, -6] : [2, 4, -3]);
    assert.equal(result.nodes[replacement].translation, undefined);
    assert.ok(!result.scenes[0].nodes.includes(replacement));
    assert.equal(result.nodes[replacement].name, "facade");
  }
});

async function fixture() {
  const pixels = await sharp({create:{width:1,height:1,channels:4,background:{r:160,g:180,b:200,alpha:1}}}).png().toBuffer();
  const positions = Buffer.from(Float32Array.from([0,0,0,1,0,0,0,1,0]).buffer), indices = Buffer.from(Uint32Array.from([0,1,2]).buffer);
  const binary=Buffer.concat([positions,indices,pixels]), tail=Buffer.alloc(8+Math.ceil(binary.length/4)*4);
  tail.writeUInt32LE(tail.length-8,0);tail.writeUInt32LE(0x004e4942,4);binary.copy(tail,8);
  const json={asset:{version:"2.0"},scene:0,scenes:[{nodes:[0]}],
    extensionsUsed:["MSFT_lod","KHR_lights_punctual"],extensions:{KHR_lights_punctual:{lights:[{type:"directional"}]}},
    nodes:[{rotation:[-Math.SQRT1_2,0,0,Math.SQRT1_2],children:[1,2]},
      {name:"near",children:[4],extensions:{MSFT_lod:{ids:[3]}},extras:{worldSpecLod:{version:1,distances:[0,30]}}},
      {extensions:{KHR_lights_punctual:{light:0}}},{name:"far",children:[5]},
      {mesh:0,extras:{objectId:"item",collidable:true}},{mesh:1,extras:{objectId:"item",collidable:false}}],
    meshes:[0,1].map(material=>({name:"building-12",primitives:[{attributes:{POSITION:0},indices:1,material}]})),
    materials:[{name:"near-paint",pbrMetallicRoughness:{baseColorTexture:{index:0}},extensions:{MSFT_lod:{ids:[1]}},extras:{MSFT_screencoverage:[0.1,0]}},
      {name:"far-paint",pbrMetallicRoughness:{baseColorTexture:{index:0}},extras:{materialSpec:{version:2,
        live:[{id:"test",arguments:{mask:{texture:0,channel:0}}}],wgslImageViews:{"linked.png":2}}}}],
    textures:[{source:0,sampler:0}],samplers:[{}],images:[{mimeType:"image/png",bufferView:2}],
    accessors:[{bufferView:0,componentType:5126,type:"VEC3",count:3,min:[0,0,0],max:[1,1,0]}, {bufferView:1,componentType:5125,type:"SCALAR",count:3}],
    bufferViews:[{buffer:0,byteOffset:0,byteLength:positions.length},{buffer:0,byteOffset:positions.length,byteLength:indices.length},
      {buffer:0,byteOffset:positions.length+indices.length,byteLength:pixels.length}],buffers:[{byteLength:binary.length}]};
  return {json,binary,bytes:entryBytes(json,tail)};
}
const target = () => ({asset:{version:"2.0"},scene:0,scenes:[{nodes:[],extras:{}}],nodes:[],meshes:[],materials:[],textures:[],samplers:[],images:[],accessors:[],bufferViews:[],buffers:[]});
function reachable(json) {
  const nodes=[];function visit(id){assert.ok(!nodes.includes(id));nodes.push(id);for(const child of json.nodes[id].children??[])visit(child)}
  for(const root of json.scenes[0].nodes)visit(root);return nodes;
}

test("declared native graphs survive placement with exact shared payloads and optional material chains", async()=>{
  const directory=await mkdtemp(join(tmpdir(),"superspec-authored-lod-"));
  try {
    const input=await fixture(), sourceFile=join(directory,"input.glb");await writeFile(sourceFile,input.bytes);
    const source=await readDeclaredLod(sourceFile),json=target();
    // Nonzero table offsets expose incorrect index copying rather than merely comparing zero-based sources.
    for(const key of ["materials","textures","images","samplers","accessors","bufferViews","buffers","meshes"])json[key].push({});
    await appendDeclaredLod(json,source,{positions:[{position:[4,5,6],heading:90},{position:[8,9,10],heading:0,scale:2}],name:"item",resourceDir:join(directory,"data"),folder:"data"});
    const active=reachable(json),near=active.filter(i=>json.nodes[i].extensions?.MSFT_lod);
    assert.equal(near.length,2);assert.equal(active.filter(i=>json.nodes[i].mesh!==undefined).length,2);
    assert.notEqual(json.nodes[near[0]].extensions.MSFT_lod.ids[0],json.nodes[near[1]].extensions.MSFT_lod.ids[0]);
    assert.ok(near.every(i=>!active.includes(json.nodes[i].extensions.MSFT_lod.ids[0])));
    assert.equal(json.meshes.length,3);assert.equal(json.materials.length,3);
    assert.equal(json.materials[1].extensions.MSFT_lod.ids[0],2);
    assert.equal(json.materials[1].pbrMetallicRoughness.baseColorTexture.index,1);
    assert.equal(json.materials[2].extras.materialSpec.live[0].arguments.mask.texture,1);
    assert.equal(json.materials[2].extras.materialSpec.wgslImageViews["linked.png"],3);
    assert.deepEqual(json.nodes[json.scenes[0].nodes[0]].translation,[4,6,-5]);
    assert.ok(json.nodes.every(n=>!n.extensions?.KHR_lights_punctual));
    assert.ok(!json.extensionsRequired?.includes("MSFT_lod"));
    assert.deepEqual(await readFile(join(directory,json.buffers[1].uri)),input.binary);
    assert.deepEqual(await readFile(sourceFile),input.bytes);
    const again=target();await appendDeclaredLod(again,source,{positions:[{position:[0,0,0],heading:0}],name:"again",resourceDir:join(directory,"data"),folder:"data"});
    assert.equal((await readdir(join(directory,"data"))).length,1);
  } finally {await rm(directory,{recursive:true,force:true})}
});

test("mobile publication retains the declared LODs a tier delivers and rejects retired index sidecars", async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-declared-mobile-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = await fixture();
  input.json.scenes[0].extras = { worldSpec: true };
  const source = join(directory, "source.glb");
  const output = join(directory, "packed", "scene.glb");
  const { tail } = readCityEntry(input.bytes);
  await writeFile(source, entryBytes(input.json, tail));
  await stageMobileCity(source, output, "low", { meshLevelOffset: 0 });
  const { json } = readCityEntry(await readFile(output));
  const chain = json.nodes.find(node => node.extensions?.MSFT_lod);
  assert.equal(chain.extras.worldSpecLod.version, 1);
  assert.deepEqual(chain.extras.worldSpecLod.distances, [0, 30]);
  const [far] = chain.extensions.MSFT_lod.ids;
  const [farMesh] = json.nodes[far].children;
  assert.equal(json.meshes[json.nodes[farMesh].mesh].primitives.length, 1);
  assert.ok(!reachable(json).includes(far));

  // Low's own level offset drops the near level while packing, so nothing of it is written.
  // A coarse mesh can intentionally keep the full material chain, including a fine finish.
  input.json.meshes[1].primitives[0].material = 0;
  await writeFile(source, entryBytes(input.json, tail));
  await stageMobileCity(source, output, "low");
  const trimmed = readCityEntry(await readFile(output)).json;
  assert.equal((await publishGeometryPages(output, { meshLevelOffset: 1 })).prunedAuthoredLevels ?? 0, 0);
  const retained = reachable(trimmed).map(id => trimmed.nodes[id]);
  assert.ok(retained.some(node => node.name === "far"));
  assert.ok(retained.every(node => node.name !== "near"));
  const draw = retained.find(node => node.mesh !== undefined);
  const finish = trimmed.materials[trimmed.meshes[draw.mesh].primitives[0].material];
  assert.equal(finish.name, "near-paint");
  assert.deepEqual(finish.extensions.MSFT_lod.ids.map(id => trimmed.materials[id].name), ["far-paint"]);

  input.json.scenes[0].extras.cityLod = "source-data/lod-cafe.bin";
  await writeFile(source, entryBytes(input.json, tail));
  await assert.rejects(stageMobileCity(source, output, "low"), /current WorldSpec GLB/);
});

test("GI sees only the default tier of each authored LOD graph",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"superspec-authored-gi-"));
  try {
    const source=declaredLodBytes((await fixture()).bytes), json=target();
    // These color-only materials exercise actual reflector traversal without an unused UV accessor.
    const parsed=readCityEntry(source.bytes);for(const material of parsed.json.materials)delete material.pbrMetallicRoughness.baseColorTexture;
    const colorSource=declaredLodBytes(entryBytes(parsed.json,parsed.tail));
    await appendDeclaredLod(json,colorSource,{positions:[{position:[0,0,0],heading:0},{position:[10,0,0],heading:0}],name:"item",resourceDir:join(directory,"city-data"),folder:"city-data"});
    const mesh=await reflectors(json,directory,0.01);assert.equal(mesh.albedo.length,2);assert.equal(mesh.positions.length,6);
  }finally{await rm(directory,{recursive:true,force:true})}
});

test("GI reads compressed geometry and the delivered Basis color source", async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-compressed-gi-"));
  try {
    await MeshoptEncoder.ready;
    const vertices = new Float32Array([0, 0, 0, .5, .5, 1, 0, 0, .5, .5, 0, 1, 0, .5, .5]);
    const compressed = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(vertices.buffer), 3, 20, "ATTRIBUTES");
    await writeFile(join(directory, "mesh.bin"), compressed);
    const pigment = [120, 170, 220];
    const pixels = Uint8Array.from({ length: 64 }, (_, index) => [...pigment, 255][index % 4]);
    const textureCli = await requireGpuMaterialsCli(process.env.SUPERSPEC_TEXTURE_TEST_CLI);
    const codec = await nativeTextureCodec(textureCli, 1);
    t.after(() => codec.close());
    const ktx2 = await codec.encode(pixels, 4, 4, "color");
    await writeFile(join(directory, "color.ktx2"), ktx2);
    const json = {
      asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
      buffers: [{ byteLength: vertices.byteLength }, { uri: "mesh.bin", byteLength: compressed.length }],
      bufferViews: [{ buffer: 0, byteLength: vertices.byteLength, byteStride: 20, extensions: {
        EXT_meshopt_compression: { buffer: 1, byteLength: compressed.length, byteStride: 20, count: 3, mode: "ATTRIBUTES" },
      } }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
        { bufferView: 0, byteOffset: 12, componentType: 5126, count: 3, type: "VEC2" },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
      materials: [{ pbrMetallicRoughness: { metallicFactor: .25, baseColorTexture: { index: 0 } } }],
      textures: [{ extensions: { KHR_texture_basisu: { source: 0 } } }],
      images: [{ uri: "color.ktx2", mimeType: "image/ktx2" }],
    };
    const staged = await reflectors(json, directory, .01, { textureCli });
    assert.deepEqual(staged.positions, [[0, -0, 0], [1, -0, 0], [0, -0, 1]]);
    assert.deepEqual(staged.indices, [0, 1, 2]);
    const expected = pigment.map(rgb => .75 * ((rgb / 255 + .055) / 1.055) ** 2.4);
    assert.equal(staged.albedo.length, 1);
    assert.ok(staged.albedo[0].every((value, channel) => Math.abs(value - expected[channel]) < .02), staged.albedo[0]);

    const packed = Uint8Array.from({ length: 64 }, (_, index) => [0, 255, 64, 255][index % 4]);
    await writeFile(join(directory, "properties.ktx2"), await codec.encode(packed, 4, 4, "data"));
    json.images.push({ uri: "properties.ktx2", mimeType: "image/ktx2" });
    json.textures.push({ extensions: { KHR_texture_basisu: { source: 1 } } });
    const pbr = json.materials[0].pbrMetallicRoughness;
    pbr.metallicFactor = 1;
    pbr.metallicRoughnessTexture = { index: 1 };
    const mapped = await reflectors(json, directory, .01, { textureCli });
    assert.ok(mapped.albedo[0].every((value, channel) => Math.abs(value - expected[channel]) < .02), mapped.albedo[0]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("unsupported inputs and changed source fail; immutable content corruption cannot be overwritten",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"superspec-authored-failure-"));
  try {
    const original=await fixture(),file=join(directory,"input.glb");await writeFile(file,original.bytes);
    for(const mutate of [json=>json.extensionsUsed.push("KHR_texture_basisu"),json=>json.nodes[1].extensions.MSFT_lod.ids=[1],
      json=>json.scenes[0].nodes.push(3),json=>json.nodes[3].children=[1],json=>json.accessors[0].bufferView=999,
      json=>json.buffers[0].uri="external.bin"]) {
      const json=structuredClone(original.json);mutate(json);assert.throws(()=>declaredLodBytes(entryBytes(json,readCityEntry(original.bytes).tail)),/Authored LOD publication/);
    }
    const source=await readDeclaredLod(file);await writeFile(file,Buffer.concat([original.bytes,Buffer.from([0])]));
    const options={positions:[{position:[0,0,0],heading:0}],name:"item",resourceDir:join(directory,"data"),folder:"data"};
    await assert.rejects(appendDeclaredLod(target(),source,options),/changed/);
    const memory=declaredLodBytes(original.bytes),json=target();await appendDeclaredLod(json,memory,options);
    await writeFile(join(directory,json.buffers[0].uri),Buffer.from("corrupt"));
    await assert.rejects(appendDeclaredLod(target(),memory,options),/different staged companion/);
    assert.deepEqual((await readdir(join(directory,"data"))).filter(name=>name.endsWith(".tmp")),[]);
  }finally{await rm(directory,{recursive:true,force:true})}
});

test("metadata-only prototype reads reject inconsistent file or chunk lengths", async t => {
  const root = await mkdtemp(join(tmpdir(), "prototype-header-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "prototype.glb");
  const header = Buffer.alloc(24);
  header.write("glTF"); header.writeUInt32LE(2, 4); header.writeUInt32LE(24, 8);
  header.writeUInt32LE(4, 12); header.write("JSON{}  ", 16);
  await writeFile(path, header);
  assert.deepEqual(await readPrototypeJson(path), {});
  await assert.rejects(readPrototypeJson(path, 3), /JSON size/);
  for (const [index, value, error] of [[8, 23, /Invalid prototype GLB/], [12, 8, /JSON size/], [12, 3, /JSON size/]]) {
    const bad = Buffer.from(header); bad.writeUInt32LE(value, index);
    await writeFile(path, bad);
    await assert.rejects(readPrototypeJson(path), error);
  }
  await writeFile(path, header.subarray(0, 16));
  await assert.rejects(readPrototypeJson(path), /Truncated/);
});
