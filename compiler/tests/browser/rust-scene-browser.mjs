/** Real Three.js material realization and asynchronous image ownership. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve, extname, sep } from 'node:path';
import { build } from 'vite';
import { PNG } from 'pngjs';
import { launchBrowser, waitForFrames } from '../../tools/browser.mjs';

const root = resolve('generated/rust-scene-browser');
await build({ configFile: false, resolve: { dedupe: ["three"] }, root: 'tests/browser', publicDir: false,
  build: { outDir: root, emptyOutDir: true, rollupOptions: { input: resolve('tests/browser/rust-scene.html') } } });
await mkdir(`${root}/inputs`, { recursive: true });
for (const file of ['superspec_kernel_acceptance.js', 'superspec_kernel_acceptance_bg.wasm']) {
  await copyFile(resolve('generated/wasm-tests', file), resolve(root, file));
}
const executable = resolve(process.env.RUST_CLI ?? `target/release/levelspec-compiler${process.platform === 'win32' ? '.exe' : ''}`);
const pixels = { color: [231, 48, 72, 255], normal: [112, 145, 242, 255], data: [0, 73, 198, 255], height: [92, 92, 92, 255] };
for (const [name, pixel] of Object.entries(pixels)) {
  const png = new PNG({ width: 2, height: 2 });
  for (let i = 0; i < 4; i++) png.data.set(pixel.map((v, channel) => channel < 3 ? Math.max(0, v - i * 8) : v), i * 4);
  await writeFile(`${root}/inputs/${name}.png`, PNG.sync.write(png));
}
const source = `<architecture version="1" id="channels">
<material id="glass" texture="color.png" normal-texture="normal.png" normal-scale="0.35" metallic-roughness-texture="data.png" height-texture="height.png" height-scale="0.05" opacity="0.6"/>
<material id="cutout-paint" texture="color.png" alpha-cutoff="0.4"/>
<box id="front" width="2" depth="1" height="2" material="glass"/>
<box id="back" width="2" depth="1" height="2" position="0 1.2 0" material="glass"/>
<box id="cutout" width="1" depth="1" height="2" position="2.5 0 0" material="cutout-paint"/>
</architecture>`;
await writeFile(`${root}/inputs/scene.aml`, source);
const textured = [...execFileSync(executable, ['scene', `${root}/inputs/scene.aml`], { env: { ...process.env, PATH: '' } })];
const plain = [...execFileSync(executable, ['scene', 'tests/fixtures/aml/rust-stage1.aml'], { env: { ...process.env, PATH: '' } })];
const server = createServer(async (request, response) => {
  try {
    const name = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const path = resolve(root, name === '/' ? 'rust-scene.html' : `.${name}`);
    if (!path.startsWith(root + sep)) { response.writeHead(403).end(); return; }
    response.setHeader('Content-Type', { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' }[extname(path)] ?? 'application/octet-stream');
    response.end(await readFile(path));
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.driver);
  const apply = bytes => page.evaluate(bytes => window.driver.apply(bytes), bytes);
  const snapshot = () => page.evaluate(() => window.driver.snapshot());
  // Keep packed Wasm scenes in the browser; JSON numeric arrays multiply test-runner memory.
  const applyFixture = (name, ...args) => page.evaluate(async ({name,args}) => {
    const kernel = await import('/superspec_kernel_acceptance.js');
    return window.driver.apply(kernel[name](...args));
  }, {name,args});
  assert.equal(await apply(textured), true);
  await waitForFrames(page);
  const baseline = await snapshot();
  const glass = baseline.materials.front;
  assert.equal(glass.colorSpace, 'srgb');
  assert.equal(glass.vertexColors, true);
  assert.equal(glass.vertexColorSize, 3);
  assert.ok(glass.positionCount > 0);
  assert.equal(glass.vertexColorCount, glass.positionCount);
  assert.equal(glass.vertexColorsData.length, glass.vertexColorCount * 3);
  assert.ok(glass.vertexColorsData.every(value => value === 1));
  assert.equal(glass.normalColorSpace, '');
  assert.equal(glass.dataColorSpace, '');
  assert.equal(glass.sharedDataMap, true);
  assert.equal(glass.distinctMaps, true);
  assert.deepEqual(glass.colorPixel, pixels.color);
  assert.deepEqual(glass.normalPixel, pixels.normal);
  assert.deepEqual(glass.dataPixel, pixels.data);
  assert.deepEqual(glass.normalScale, [0.35, 0.35]);
  assert.equal(glass.bump, false);
  assert.equal(glass.opacity, 0.6);
  assert.equal(glass.transparent, true);
  assert.equal(glass.depthWrite, false);
  assert.equal(glass.side, 0);
  assert.equal(baseline.materials.cutout.alphaTest, 0.4);
  assert.equal(baseline.materials.cutout.alphaToCoverage, true);
  assert.equal(baseline.materials.cutout.depthWrite, true);
  assert.equal(baseline.materials.cutout.side, 2);
  assert.equal(baseline.materials.cutout.polygonOffset, true);
  assert.equal(baseline.materials.cutout.polygonOffsetFactor, -1);
  assert.equal(baseline.materials.cutout.polygonOffsetUnits, -2);
  await page.screenshot({ path: `${root}/materials.png` });
  await page.evaluate(async()=>{
    const kernel=await import('/superspec_kernel_acceptance.js');
    await kernel.default({module_or_path:'/superspec_kernel_acceptance_bg.wasm'});
  });
  assert.equal(await page.evaluate(async () => {
    const kernel = await import('/superspec_kernel_acceptance.js');
    return window.driver.apply(Array.from(kernel.procedural_scene_packet()));
  }), true);
  await waitForFrames(page);
  const procedural = await snapshot();
  for (const [id, tint] of [['assembly:paint', [.25, .5, 1.5]], ['rail:metal', [.75, 0, .25]]]) {
    const material = procedural.materials[`placement/host/$dressing/${id}`];
    assert.equal(material.vertexColors, true);
    assert.equal(material.vertexColorSize, 3);
    assert.ok(material.positionCount > 0);
    assert.equal(material.vertexColorCount, material.positionCount);
    assert.equal(material.vertexColorsData.length, material.vertexColorCount * 3);
    assert.ok(material.vertexColorsData.every((value, index) => value === tint[index % 3]));
    assert.deepEqual(material.materialColor, [1, 1, 1], 'vertex tint must not be folded into the material factor a second time');
    assert.deepEqual(material.colorPixel, pixels.color, 'color payload offsets preserve the actual source image');
  }
  await page.screenshot({ path: `${root}/procedural.png` });
  // Displaying the untextured scene releases the cached images before the next decode.
  for (const fail of [false, true]) {
    // Superseded while its image decodes: the obsolete scene is dropped whether the decode then succeeds or fails. A
    // failure of a scene nobody waits for any more is not an error of the viewer (`RustScene.apply` answers false).
    assert.equal(await apply(plain), true);
    await page.evaluate(bytes => window.driver.start(bytes), textured);
    await page.waitForFunction(() => window.driver.gated());
    assert.equal(await apply(plain), true);
    const latest = await snapshot();
    const result = await page.evaluate(fail => window.driver.release(fail), fail);
    assert.deepEqual(result, { applied: false, error: false });
    assert.deepEqual(await snapshot(), latest, 'obsolete decode must not replace the latest rendered scene');
    assert.equal(await apply(textured), true, 'textured edits recover after cancelled or failed decoding');
  }
  {
    // A late failure of the scene that is still wanted: the apply rejects, the scene on screen stays, and the image is
    // decoded again (not answered from the failed attempt) the next time it is asked for.
    assert.equal(await apply(plain), true);
    const latest = await snapshot();
    await page.evaluate(bytes => window.driver.start(bytes), textured);
    await page.waitForFunction(() => window.driver.gated());
    assert.deepEqual(await page.evaluate(() => window.driver.release(true)), { applied: false, error: true });
    assert.deepEqual(await snapshot(), latest, 'a scene whose image fails to decode must not replace the rendered scene');
    assert.equal(await apply(textured), true, 'the same scene applies once its image decodes');
    assert.deepEqual((await snapshot()).materials.front.colorPixel, pixels.color);
  }
  for (let i = 0; i < 12; i++) { await apply(i % 2 ? textured : plain); await waitForFrames(page); }
  assert.deepEqual((await snapshot()).memory, baseline.memory, 'repeated textured edits release replaced GPU resources');
  assert.equal(await apply(plain), true);
  await page.evaluate(bytes => window.driver.start(bytes), textured);
  await page.waitForFunction(() => window.driver.gated());
  await page.evaluate(() => window.driver.close());
  const closed = await snapshot();
  assert.equal(closed.reflectionLighting,false);
  assert.deepEqual(await page.evaluate(() => window.driver.release()), { applied: false, error: false });
  assert.equal((await snapshot()).canvases, 0);
  assert.equal((await snapshot()).revision, closed.revision);
  assert.deepEqual(errors, []);
  await writeFile(`${root}/result.json`, JSON.stringify({ materialChannels: true, supersession: true, lateFailure: true, closeDuringDecode: true, repeatedTexturedEdits: 12, baseline }, null, 2));
  console.log('Rust scene material/lifecycle acceptance passed.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
