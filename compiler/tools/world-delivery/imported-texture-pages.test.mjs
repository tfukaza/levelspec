import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import sharp from "sharp";
import { publishImportedTexturePages } from "./imported-texture-pages.mjs";
import { publishMaterialPages } from "./material-pages.mjs";
import { entryBytes, readCityEntry } from "./city-data-textures.mjs";

async function fixture(dir, transform = { scale: [0.5, 1], offset: [0.125, 0] }) {
  const width = 8192, height = 16;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = 3 * (y * width + x);
    raw[i] = x % 251; raw[i + 1] = y; raw[i + 2] = 203;
  }
  await sharp(raw, {raw:{width,height,channels:3}}).png().toFile(join(dir, "atlas.png"));
  const floats = new Float32Array([
    0,0,0, 1,0,0, 0,1,0,
    0,0, 1,0, 0,1,
    .2,.3, .7,.3, .2,.6,
  ]);
  await writeFile(join(dir,"geometry.bin"), Buffer.from(floats.buffer));
  const json = { buffers:[{uri:"geometry.bin",byteLength:floats.byteLength}],
    bufferViews:[{buffer:0,byteLength:floats.byteLength}],
    accessors:["VEC3","VEC2","VEC2"].map((type,i) => ({ type,componentType:5126,count:3,bufferView:0,byteOffset:[0,36,60][i]})),
    meshes:[{primitives:[{material:0,attributes:{POSITION:0,TEXCOORD_0:1,TEXCOORD_1:2}}]}],
    nodes:[{mesh:0},{mesh:0,rotation:[0,0,1,0]}], images:[{uri:"atlas.png"}], textures:[{source:0}],
    materials:[{pbrMetallicRoughness:{baseColorTexture:{index:0,extensions:{KHR_texture_transform:transform}}}}] };
  const store = async(bytes, ext) => {
    const uri = createHash("sha256").update(bytes).digest("hex")+"."+ext;
    await writeFile(join(dir,uri),bytes); return uri;
  };
  return {json,store};
}

test("full-density imported pages follow the transformed UV, preserve lighting UVs and sample original neighbor texels", async () => {
  const dir = await mkdtemp(join(tmpdir(), "import-page-test-"));
  try {
    const {json,store} = await fixture(dir);
    const report = await publishImportedTexturePages(json,Buffer.alloc(0),dir,store);
    assert.deepEqual(report,{pages:4,primitives:1,warnings:[]});
    assert.equal(json.nodes[0].mesh,json.nodes[1].mesh);
    let area = 0;
    for (const [i,p] of json.meshes[0].primitives.entries()) {
      const slot = json.materials[p.material].pbrMetallicRoughness.baseColorTexture;
      assert.equal(slot.texCoord,2);
      assert.equal(slot.extensions,undefined);
      const { data, info } = await sharp(join(dir,json.images[json.textures[slot.index].source].uri)).raw().toBuffer({resolveWithObject:true});
      assert.equal(info.width,1040); assert.equal(info.height,32);
      for (const xx of [0,7,8,511,1031,1039])
        assert.deepEqual([...data.subarray((8*info.width+xx)*3,(8*info.width+xx)*3+3)], [((i+1)*1024+xx-8)%251,0,203]);
      const values = async name => {
        const a=json.accessors[p.attributes[name]], v=json.bufferViews[a.bufferView];
        const b=await readFile(join(dir,json.buffers[v.buffer].uri));
        return Array.from({length:v.byteLength/4},(_,j)=>b.readFloatLE(v.byteOffset+4*j));
      };
      const pos=await values("POSITION"), lm=await values("TEXCOORD_1");
      for(let j=0;j<pos.length/3;j++){
        assert.ok(Math.abs(lm[j*2]-(.2+.5*pos[3*j]))<1e-6);
        assert.ok(Math.abs(lm[j*2+1]-(.3+.3*pos[3*j+1]))<1e-6);
      }
      for(let j=0;j<pos.length;j+=9) area+=((pos[j+3]-pos[j])*(pos[j+7]-pos[j+1])-(pos[j+6]-pos[j])*(pos[j+4]-pos[j+1]))/2;
    }
    assert.equal(area,.5);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test("ordinary published glTF binds the full cropped image while its streamed resolutions use the same local UV", async () => {
  const dir = await mkdtemp(join(tmpdir(), "publish-import-pages-"));
  try {
    const { json } = await fixture(dir);
    Object.assign(json, {asset:{version:"2.0"}, scene:0, scenes:[{nodes:[0,1]}], extensionsUsed:["KHR_texture_transform"]});
    const file = join(dir, "scene.glb");
    await writeFile(file, entryBytes(json, Buffer.alloc(0)));
    const report = await publishMaterialPages(file, join(dir, "cache"));
    assert.equal(report.pairs, 4);
    assert.deepEqual(report.imported, {pages:4,primitives:1,warnings:[]});
    const { json: output } = readCityEntry(await readFile(file));
    assert.deepEqual(output.nodes, json.nodes);
    const pairs = output.scenes[0].extras.worldSpecTextureLod.pairs;
    const expected = [1040,520,260];
    for (const primitive of output.meshes[0].primitives) {
      const material = output.materials[primitive.material];
      const near = material.pbrMetallicRoughness.baseColorTexture;
      const pair = pairs.find(p => p.near === near.index);
      assert.equal(near.texCoord, 2);
      assert.ok(primitive.attributes.TEXCOORD_2 >= 0);
      for (const [level, texture] of [pair.near,pair.middle,pair.far].entries()) {
        const uri = output.images[output.textures[texture].source].uri;
        const meta = await sharp(join(dir,uri)).metadata();
        assert.equal(meta.width,expected[level]);
        assert.equal(meta.height,32 / 2**level);
      }
    }
    assert.deepEqual(await publishMaterialPages(file,join(dir,"cache")), { existing:true, additionalBytes:0 });
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test("periodic imported coordinates reuse cropped pages on either side of the source boundary", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wrap-import-pages-"));
  try {
    const {json,store} = await fixture(dir, {scale:[1,1],offset:[-.125,0]});
    const report = await publishImportedTexturePages(json,Buffer.alloc(0),dir,store);
    assert.deepEqual(report,{primitives:1,pages:8,warnings:[]});
    const first = json.meshes[0].primitives[0];
    const slot = json.materials[first.material].pbrMetallicRoughness.baseColorTexture;
    const png = join(dir,json.images[json.textures[slot.index].source].uri);
    const {data,info}=await sharp(png).raw().toBuffer({resolveWithObject:true});
    const row=8*info.width;
    assert.deepEqual([...data.subarray((row+1031)*3,(row+1031)*3+3)],[8191%251,0,203]);
    assert.deepEqual([...data.subarray((row+1032)*3,(row+1032)*3+3)],[0,0,203]);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test("indexed placement metadata, material variants and layered textures preserve the complete original draw", async () => {
  const dir = await mkdtemp(join(tmpdir(), "protected-import-pages-"));
  try {
    const {json,store} = await fixture(dir);
    for (const modify of [
      scene => { scene.nodes[1].extras = { worldSpecStaticBatch:{sources:[{firstTriangle:0,triangles:1}]} }; },
      scene => { scene.meshes[0].primitives.push({attributes:{POSITION:0},extensions:{KHR_materials_variants:{mappings:[]}}}); },
      scene => { scene.materials[0].extensions = {KHR_materials_clearcoat:{clearcoatTexture:{index:0}}}; },
    ]) {
      const protectedScene = structuredClone(json);
      modify(protectedScene);
      const before = structuredClone(protectedScene);
      const result = await publishImportedTexturePages(protectedScene,Buffer.alloc(0),dir,store);
      assert.equal(result.primitives,0); assert.equal(result.warnings.length,1);
      assert.deepEqual(protectedScene,before);
    }
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test("PBR bindings with different pixel densities share a UV channel and retain their own sampling footprint", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pbr-import-pages-"));
  try {
    const {json,store} = await fixture(dir);
    await sharp({create:{width:4096,height:8,channels:3,background:{r:19,g:64,b:205}}})
      .png().toFile(join(dir,"data.png"));
    json.images.push({uri:"data.png"}); json.textures.push({source:1});
    const pbr=json.materials[0].pbrMetallicRoughness;
    pbr.metallicRoughnessTexture={...structuredClone(pbr.baseColorTexture),index:1};
    const result=await publishImportedTexturePages(json,Buffer.alloc(0),dir,store,{threshold:2048});
    assert.deepEqual(result,{pages:4,primitives:1,warnings:[]});
    for (const primitive of json.meshes[0].primitives) {
      const pbr=json.materials[primitive.material].pbrMetallicRoughness;
      assert.equal(pbr.metallicRoughnessTexture.texCoord,pbr.baseColorTexture.texCoord);
      const map=json.textures[pbr.metallicRoughnessTexture.index];
      const {data,info}=await sharp(join(dir,json.images[map.source].uri)).raw().toBuffer({resolveWithObject:true});
      assert.deepEqual([info.width,info.height],[520,16]);
      assert.deepEqual([...data.subarray(0,3)],[19,64,205]);
    }
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test("meshopt-compressed mobile geometry tiles a transformed imported map with its lighting UVs intact",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"import-meshopt-pages-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const {json,store}=await fixture(dir);
  const {MeshoptEncoder}=await import("meshoptimizer");
  await MeshoptEncoder.ready;
  const bytes=await readFile(join(dir,"geometry.bin"));
  const encoded=MeshoptEncoder.encodeGltfBuffer(bytes,bytes.length/4,4,"ATTRIBUTES");
  const buffer=json.buffers.push({uri:"encoded.bin",byteLength:encoded.byteLength})-1;
  await writeFile(join(dir,"encoded.bin"),encoded);
  json.bufferViews[0].extensions={EXT_meshopt_compression:{buffer,byteOffset:0,byteLength:encoded.length,
    count:bytes.length/4,byteStride:4,mode:"ATTRIBUTES"}};
  const report=await publishImportedTexturePages(json,Buffer.alloc(0),dir,store);
  assert.deepEqual(report,{pages:4,primitives:1,warnings:[]});
  for(const p of json.meshes[0].primitives) {
    const slot=json.materials[p.material].pbrMetallicRoughness.baseColorTexture;
    assert.equal(slot.texCoord,2);
    const a=json.accessors[p.attributes.TEXCOORD_1],v=json.bufferViews[a.bufferView];
    const data=await readFile(join(dir,json.buffers[v.buffer].uri));
    const pos=json.accessors[p.attributes.POSITION],pv=json.bufferViews[pos.bufferView];
    const positions=await readFile(join(dir,json.buffers[pv.buffer].uri));
    for(let i=0;i<a.count;i++){
      const x=positions.readFloatLE(pv.byteOffset+12*i);
      assert.ok(Math.abs(data.readFloatLE(v.byteOffset+8*i)-(.2+.5*x))<1e-6);
    }
  }
});
