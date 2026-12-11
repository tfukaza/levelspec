import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { inspectWebGpuShadowCopies } from '../../tools/perf/webgpu-shadow-copy-evidence.mjs';

function fixture() {
  class Encoder {
    copyTextureToTexture(src, dst, extent) { this.last = [src,dst,extent]; }
  }
  const flags = {COPY_SRC:1,COPY_DST:2};
  let clock = 0;
  const inspect = runInNewContext('(' + inspectWebGpuShadowCopies.toString() + ')', {
    GPUCommandEncoder:Encoder, GPUTextureUsage:flags, performance:{now:()=>clock},
  });
  const lightCamera = {};
  const light = {id:40,isLight:true,name:'Fixture',type:'SpotLight',shadow:{camera:lightCamera}};
  const device = {
    scopes:0, validation:null, pushErrorScope(kind) { assert.equal(kind,'validation'); this.scopes++; },
    async popErrorScope() { this.scopes--; return this.validation; },
  };
  const source = {label:'static', width:32, height:16, sampleCount:1, depthOrArrayLayers:1, format:'depth24plus', usage:flags.COPY_SRC};
  const target = {width:32,height:16,samples:0,stencilBuffer:false,depth:1};
  target.depthTexture = {format:1026,renderTarget:target};
  const dest = {...source,label:'live',usage:flags.COPY_DST};
  const encoder = new Encoder();
  const renderer = {backend:{device},shadowMap:{type:1,transmitted:false},autoClearDepth:true,
    getActiveCubeFace:()=>0,getActiveMipmapLevel:()=>0,
    render() { clock += 4; },
    copyTextureToTexture() {
      clock += 2;
      encoder.copyTextureToTexture({texture:source},{texture:dest},[32,16,1]);
    },
  };
  const stats = {depthReuses:0};
  const scene = {
    traverse(visit) { visit(light); },
    overrideMaterial:{isShadowPassMaterial:true},
    onBeforeRender() {
      renderer.autoClearDepth = false;
      model.visible = false;
      stats.depthReuses++;
      clock += 3;
      renderer.render({}, lightCamera);
      renderer.copyTextureToTexture();
    },
    onAfterRender() { clock += 1; },
  };
  const model = {parent:scene,visible:true};
  const view = {renderer,scene,model,shadowCacheStats:()=>({...stats})};
  const drawFrame = () => {
    scene.onBeforeRender(renderer,scene,lightCamera,target);
    clock += 10;
    scene.onAfterRender(renderer,scene,lightCamera,target);
  };
  return { inspect, view, device, lightCamera, target, dest, encoder, Encoder, drawFrame };
}

test('attributes a full native depth copy and cache reuse to the active fixture', async () => {
  const {inspect, view, device, encoder, Encoder, drawFrame} = fixture();
  const {scene,renderer} = view;
  const before = scene.onBeforeRender, after = scene.onAfterRender, render = renderer.render;
  const copy = renderer.copyTextureToTexture, originalCopy = Encoder.prototype.copyTextureToTexture;
  const report = await inspect(view, drawFrame);
  assert.deepEqual({...report.lightPasses[0].cpu}, {
    beforeMs:9, captureMs:4, copyMs:2, setupOtherMs:3, renderMs:10, afterMs:1,
  });
  assert.equal(renderer.render,render);
  assert.equal(renderer.copyTextureToTexture,copy);
  assert.equal(scene.onAfterRender,after);
  assert.equal(report.validationError,null);
  assert.equal(report.copyHooked,true);
  assert.equal(report.copies.length,1);
  assert.equal(report.copies[0].mismatches.length,0);
  assert.equal(report.copies[0].light,'Fixture');
  assert.deepEqual(encoder.last[2],[32,16,1]);
  assert.equal(report.lightPasses[0].shadowMaterial,true);
  assert.equal(report.lightPasses[0].stockPcf,true);
  assert.equal(report.lightPasses[0].before.depthReuses,0);
  assert.equal(report.lightPasses[0].after.depthReuses,1);
  assert.equal(report.lightPasses[0].compositesCachedDepth,true);
  assert.equal(scene.onBeforeRender,before);
  assert.equal(Encoder.prototype.copyTextureToTexture,originalCopy);
  assert.equal(device.scopes,0);
});

test('reports asynchronous WebGPU validation and the incompatible native depth map', async () => {
  const {inspect, view, device, lightCamera, target, dest} = fixture();
  const {scene,renderer} = view;
  dest.height = 8;
  dest.usage = 1;
  device.validation = {message:'Invalid depth copy'};
  const report = await inspect(view, () => scene.onBeforeRender(renderer,scene,lightCamera,target));
  assert.equal(report.validationError,'Invalid depth copy');
  assert.deepEqual(Array.from(report.copies[0].mismatches),['destination-copy-usage','destination-whole-depth-map']);
  assert.equal(device.scopes,0);
});

test('balances the GPU error scope and restores hooks even when rendering throws', async () => {
  const {inspect, view, device, Encoder} = fixture();
  const before = view.scene.onBeforeRender, originalCopy = Encoder.prototype.copyTextureToTexture;
  await assert.rejects(() => inspect(view, () => {throw Error('Frame failed');}), /Frame failed/);
  assert.equal(view.scene.onBeforeRender,before);
  assert.equal(Encoder.prototype.copyTextureToTexture,originalCopy);
  assert.equal(device.scopes,0);
});
