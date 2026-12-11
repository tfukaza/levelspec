import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { inspectWebGpuFrameWork } from '../../tools/perf/webgpu-submission-work.mjs';

function fixture() {
  const inspector = { beginRender() {}, finishRender() {} };
  const scene = {}, camera = {}, otherCamera = {};
  const device = { queue: { writeBuffer() {} }, createBindGroup() {} };
  const renderer = { backend: { isWebGPUBackend:true, device, draw() {} }, inspector,
    _nodes:{ needsRefresh(object) { return object.refresh; }, updateForRender() {} },
    _bindings:{ updateForRender() {}, updateSharedForRender() {} }, _geometries:{ updateForRender() {} } };
  return { renderer, scene, camera, otherCamera };
}

test('reports color and nested shadow work with different refresh reasons and actual byte units', () => {
  const view = fixture(), { renderer, scene, camera, otherCamera } = view;
  const { inspector, backend, _bindings: bindings, _nodes: nodes } = renderer;
  const { device } = backend, { queue } = device;
  const refresh = nodes.needsRefresh;
  const shadow = { name:'Shadow Map [ key ]' };
  const counts = inspectWebGpuFrameWork(view, () => {
    queue.writeBuffer({}, 0, new ArrayBuffer(64), 8, 16);
    inspector.beginRender('world', scene, camera, null);
    assert.equal(nodes.needsRefresh({refresh:2, _monitor:{hasNode:true}}), 2);
    nodes.updateForRender();
    renderer._geometries.updateForRender();
    bindings.updateForRender();
    device.createBindGroup();
    queue.writeBuffer({}, 0, new Uint16Array(32), 2, 5);
    inspector.beginRender('key', shadow, otherCamera, {});
    nodes.needsRefresh({refresh:2, object:{isInstancedMesh:true, instanceMatrix:{usage:35048}}});
    nodes.needsRefresh({refresh:2, _monitor:{hasAnimation:true}});
    nodes.needsRefresh({refresh:2});
    bindings.updateForRender();
    queue.writeBuffer({}, 0, new DataView(new ArrayBuffer(64)), 4);
    backend.draw();
    inspector.finishRender('key');
    nodes.needsRefresh({refresh:1});
    bindings.updateSharedForRender();
    nodes.needsRefresh({refresh:0});
    backend.draw();
    inspector.finishRender('world');
  });
  assert.equal(counts.phases.setup.bufferBytes, 16);
  const color = counts.phases.color;
  assert.deepEqual(color.refresh, {none:1, shared:1, full:1, unrecognized:0});
  assert.equal(color.fullReason.nodeGraph, 1);
  assert.equal(color.fullBindingVisits, 1);
  assert.equal(color.sharedBindingVisits, 1);
  assert.equal(color.bindGroupsCreated, 1);
  assert.equal(color.geometryUpdates, 1);
  assert.equal(color.nodeUpdates, 1);
  assert.equal(color.backendDraws, 1);
  assert.equal(color.bufferBytes, 10);
  assert.equal(counts.phases.shadows.bufferBytes, 60);
  assert.equal(counts.phases.shadows.backendDraws, 1);
  assert.deepEqual(counts.phases.shadows.fullReason, {nodeGraph:0, animation:1, dynamicInstances:1, other:1});
  assert.deepEqual(counts.unavailable.sort(), ['bindGroupSets', 'bundleBindGroupSets']);
  assert.equal(nodes.needsRefresh, refresh);
});

test('cleans every installed hook after a failed or unbalanced render', () => {
  const view = fixture(), { scene, camera, renderer } = view;
  const { inspector, backend } = renderer;
  const begin = inspector.beginRender, finish = inspector.finishRender, draw = backend.draw;
  assert.throws(() => inspectWebGpuFrameWork(view, () => {
    inspector.beginRender('camera', scene, camera, null);
    throw Error('render failed');
  }), /render failed/);
  assert.throws(() => inspectWebGpuFrameWork(view, () => inspector.beginRender('camera', scene, camera, null)), /Unclosed/);
  assert.equal(inspector.beginRender, begin);
  assert.equal(inspector.finishRender, finish);
  assert.equal(backend.draw, draw);
});

test('counts native pass and bundle bind calls separately and forwards without wrapping returned work', () => {
  class Pass {
    setBindGroup(slot, group) { this.calls = (this.calls ?? 0) + 1; return [slot, group]; }
  }
  class Bundle {
    setBindGroup(slot, group) { this.calls = (this.calls ?? 0) + 1; return [slot, group]; }
  }
  const probe = runInNewContext('(' + inspectWebGpuFrameWork.toString() + ')', {
    GPURenderPassEncoder: Pass, GPURenderBundleEncoder: Bundle,
  });
  const view = fixture(), { renderer, scene, camera } = view;
  const pass = new Pass(), bundle = new Bundle(), group = {};
  const passBinding = Pass.prototype.setBindGroup, bundleBinding = Bundle.prototype.setBindGroup;
  const sample = probe(view, () => {
    renderer.inspector.beginRender('camera', scene, camera);
    assert.deepEqual(pass.setBindGroup(1, group), [1, group]);
    pass.setBindGroup(2, group);
    assert.deepEqual(bundle.setBindGroup(1, group), [1, group]);
    renderer.inspector.finishRender('camera');
  });
  assert.equal(sample.phases.color.bindGroupSets, 2);
  assert.equal(sample.phases.color.bundleBindGroupSets, 1);
  assert.equal(pass.calls, 2);
  assert.equal(bundle.calls, 1);
  assert.equal(Pass.prototype.setBindGroup, passBinding);
  assert.equal(Bundle.prototype.setBindGroup, bundleBinding);
});
