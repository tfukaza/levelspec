/** Runs the built Level Builder on a file host with no native CLI or API. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';
import gltfValidator from 'gltf-validator';
import { launchBrowser } from '../../tools/browser.mjs';

const root = resolve(process.env.STUDIO_UI_ROOT ?? 'generated/rust-editor');
const builderMount = '/tools/superspec/';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
const compilerAsset = /(?:^|\/)superspec_wasm_bg-[^/]+\.wasm$/;
const compress = promisify(brotliCompress);
const encodings = new Map();
const compilerTransfers = [];
let unavailablePigment = 0;
const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (!pathname.startsWith(builderMount)) { response.writeHead(404).end(); return; }
    const name = pathname.slice(builderMount.length);
    if (/^assets\/concrete-painterly-pigment-[\w-]+\.png$/.test(name)) {
      unavailablePigment++;
      response.writeHead(404).end();
      return;
    }
    const path = resolve(root, name || 'index.html');
    if (!path.startsWith(root + sep)) { response.writeHead(403).end(); return; }
    const bytes = await readFile(path);
    response.setHeader('Content-Type', types[extname(path)] ?? 'application/octet-stream');
    if (compilerAsset.test(name)) {
      response.setHeader('Vary', 'Accept-Encoding');
      if (request.headers['accept-encoding']?.split(/[,\s]+/).includes('br')) {
        if (!encodings.has(path)) encodings.set(path, compress(bytes, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 6 },
        }));
        const encoded = await encodings.get(path);
        response.setHeader('Content-Encoding', 'br');
        compilerTransfers.push({ transfer: encoded.length, decoded: bytes.length });
        response.end(encoded);
        return;
      }
    }
    response.end(bytes);
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await launchBrowser();
  const kitPage = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await kitPage.goto(`${origin}${builderMount}?builder=1`);
    await kitPage.locator('#status[data-state="ready"]').waitFor();
    const builderButton = name => kitPage.getByRole('button', { name, exact: true });
    const builderField = name => kitPage.locator(`[data-value="${name}"]`);
    const builderSource = () => kitPage.locator('#aml').inputValue();
    const coordinates = kitPage.locator('.level-plan-coordinates');
    const drawAt = async ([x, y], action) => {
      await builderField('vertex-x').fill(String(x));
      await builderField('vertex-y').fill(String(y));
      await builderButton(action).click();
    };
    assert.equal(await kitPage.getByRole('combobox', { name: 'Preview materials' }).inputValue(), 'draft');
    const openBuildingScene = contents => kitPage.locator('#open-aml').setInputFiles({
      name: 'buildings.aml', mimeType: 'application/xml', buffer: Buffer.from(contents),
    });
    const draftBuilder = kitPage.locator('#status[data-state="ready"][data-preview-stage="draft"]');
    await openBuildingScene('<architecture version="1" id="kit-placement"><box id="base" width="3" depth="3" height="0.25"/></architecture>');
    await draftBuilder.waitFor();
    await builderButton('Building').click();
    const kitPicker = builderField('building-kit');
    for (const label of ['Framed Window office', 'Dark Ribbon office', 'Banded Corner', 'Screened Service Midrise',
      'Narrow Stepped Midrise', 'External Stair Block', 'Teal Tower']) {
      assert.ok(await kitPicker.locator('option').filter({ hasText: label }).count(), `${label} is available`);
    }
    await kitPicker.selectOption('banded-corner');
    if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
    const sourceBeforeKit = await builderSource();
    await builderField('kit-width').fill('33');
    await drawAt([24, 32], 'Place building');
    assert.equal(await builderSource(), sourceBeforeKit, 'off-module dimensions leave the source untouched');
    await builderField('kit-width').fill('36.08');
    await builderField('kit-depth').fill('28.08');
    await builderField('kit-floors').fill('3');
    await builderField('kit-yaw').fill('90');
    await builderField('parcel-z').fill('0');
    await builderField('kit-shell').selectOption('upper-storeys');
    await drawAt([24, 32], 'Place building');
    const withKit = await builderSource();
    const baked = await kitPage.evaluate(source=>{
      const object = new DOMParser().parseFromString(source,'application/xml').querySelector('object[id="lb-parcel-1"]');
      return [object.getAttribute("position"),object.getAttribute("rotation"),JSON.parse(object.getAttribute("build")),
        JSON.parse(object.getAttribute("prefab")).root.id];
    },withKit);
    assert.deepEqual(baked,["24 32 0","0 0 90",{generator:"construction.banded-corner",parameters:{
      width:36.08,depth:28.08,floors:3,shell:"upper-storeys"}}, "banded-corner"]);
    await kitPage.waitForFunction(() => {
      const status = document.querySelector('#status');
      const view = document.querySelector('#viewport');
      return status.dataset.state === 'error' || `${view.dataset.meshes} ${view.dataset.batches}`.includes('lb-parcel-1');
    }, null, { timeout: 60_000 });
    assert.equal(await draftBuilder.count(), 1, await kitPage.locator('#diagnostics').textContent());
    await openBuildingScene(withKit);
    await draftBuilder.waitFor();
    await kitPage.getByRole('combobox', { name: 'Saved building' }).selectOption({ index: 1 });
    assert.equal(await builderSource(), withKit);
    const hybrid = withKit.replace("banded-kit/roof-fan.geometry.json","dark-ribbon-kit/paired-roof-vents.geometry.json").replace('</architecture>',
      '  <building-membership id="office" members="base lb-parcel-1"/>\n</architecture>');
    await openBuildingScene(hybrid);
    await draftBuilder.waitFor();
    await builderButton('Marker').click();
    if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
    await drawAt([0, 0], 'Place marker');
    const withMarker = await builderSource();
    assert.match(withMarker, /<marker id="lb2-marker-1"/);
    assert.equal(withMarker.replace(/^  <!-- Level Builder additions lb2- -->\n[\s\S]*?^  <!-- End Level Builder additions -->\n/m, ''), hybrid);
    await draftBuilder.waitFor();
  } finally {
    await kitPage.close();
  }
  const levelBuilder = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await levelBuilder.addInitScript(() => {
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => frame(time => callback(time - (window.walkFrameOffset ?? 0)));
    const request = HTMLCanvasElement.prototype.requestPointerLock;
    window.captureAttempts = [];
    HTMLCanvasElement.prototype.requestPointerLock = function (...options) {
      const attempt = window.captureAttempts.length;
      window.captureAttempts.push(attempt === 0 ? 'denied by test' : 'requested');
      if (attempt === 0) return Promise.reject(new DOMException('Initial capture was denied', 'NotAllowedError'));
      return request.apply(this, options).then(() => { window.captureAttempts[attempt] = 'acquired'; }, error => {
        window.captureAttempts[attempt] = error.message;
        throw error;
      });
    };
  });
  const builderRequests = [];
  levelBuilder.on("request", request => {
    const url = new URL(request.url());
    if (url.protocol === 'http:' || url.protocol === 'https:') builderRequests.push(url);
  });
  const unexpectedRequests = () => builderRequests.filter(url =>
    url.origin !== origin || !url.pathname.startsWith(builderMount) || url.pathname.includes('/api/')).map(url => url.href);
  await levelBuilder.goto(`${origin}${builderMount}?builder=1`);
  await levelBuilder.getByLabel('Preview materials').selectOption('automatic');
  assert.equal(await levelBuilder.evaluate(() => crossOriginIsolated), false,
    'the static host does not require shared-memory Wasm headers');
  const finishedBuilder = levelBuilder.locator('#status[data-state="ready"][data-preview-stage="finished"]');
  const waitForFinishedScene = async () => {
    await levelBuilder.waitForFunction(() => {
      const status = document.querySelector('#status');
      return status.dataset.state === 'error' || status.textContent.startsWith('Finished preview failed') ||
        (status.dataset.state === 'ready' && status.dataset.previewStage === 'finished');
    }, null, { timeout: 60_000 });
    assert.equal(await finishedBuilder.count(), 1, await levelBuilder.locator('#diagnostics').textContent());
  };
  await finishedBuilder.waitFor();
  await levelBuilder.evaluate(() => {
    const status = document.querySelector("#status");
    const view = document.querySelector("#viewport");
    window.previewStages = [];
    new MutationObserver(() => {
      if (status.dataset.state === "ready") {
        window.previewStages.push([status.dataset.previewStage, view.dataset.textureKinds, JSON.parse(view.dataset.lighting)]);
      }
    }).observe(status, { attributes: true, attributeFilter: ["data-preview-stage"] });
  });
  const builderAml = '<architecture version="1" id="static-preview" theme="standard-painterly" lighting-profile="@standard/painterly-day.lighting.ts">\n'
    + '  <material id="deck" role="wall-concrete" color="#b4b4b4" recipe-preview-resolution="16"/>\n'
    + '  <box id="pad" width="4" depth="4" height="0.25" material="deck"/>\n'
    + '  <marker id="center-spawn" kind="spawn" position="2 2 0.25"/>\n</architecture>';
  await levelBuilder.locator("#open-aml").setInputFiles({ name: "scene.aml", mimeType: "application/xml", buffer: Buffer.from(builderAml) });
  await finishedBuilder.waitFor();
  const stages = await levelBuilder.evaluate(() => window.previewStages);
  assert.deepEqual(stages.map(([stage]) => stage), ["draft", "finished"]);
  assert.notEqual(stages[0][1], stages[1][1], "background refinement replaces base fills with procedural textures");
  assert.ok(stages[0][2].lights.length === 1 && !stages[0][2].lights[0].castsShadow, "Draft uses a single shadowless sun");
  assert.ok(stages[1][2].lights.some(light => light.castsShadow), "Finished restores the scene lighting");
  const dayRig = JSON.parse(await readFile('crates/engine/src/lighting/assets/rigs/day.lighting.json', 'utf8'));
  assert.equal(stages[1][2].exposure, dayRig.exposure, "Finished uses the authored day rig");
  const materialsChoice = levelBuilder.getByLabel('Preview materials');
  await materialsChoice.selectOption('draft');
  await levelBuilder.locator('#status[data-state="ready"][data-preview-stage="draft"]').waitFor();
  assert.deepEqual(JSON.parse(await levelBuilder.locator('#viewport').getAttribute('data-lighting')), stages[0][2]);
  await materialsChoice.selectOption('automatic');
  await waitForFinishedScene();
  assert.ok(unavailablePigment > 0, 'the hosted editor finishes material refinement when the optional pigment page is absent');
  assert.equal(await levelBuilder.locator("#aml").inputValue(), builderAml);
  assert.ok(builderRequests.some(url => compilerAsset.test(url.pathname)), 'Level Builder downloads the Rust compiler');
  assert.ok(compilerTransfers.some(({ transfer, decoded }) => transfer < decoded),
    'the static host served the working compiler with Brotli compression');
  assert.deepEqual(unexpectedRequests(), [],
    'Level Builder resolves static assets beneath its mount and uses no native API');
  await levelBuilder.getByRole('combobox', { name: 'Walk start' }).selectOption('center-spawn');
  await levelBuilder.evaluate(() => { window.walkFrameOffset = 250; });
  await levelBuilder.getByRole('button', { name: 'Walk', exact: true }).click();
  const feet = await levelBuilder.waitForFunction(() => document.querySelector('#viewport canvas')?.dataset.walkFeet);
  const [x, y, z] = JSON.parse(await feet.jsonValue());
  assert.ok(Math.abs(x - 2) < 0.02 && Math.abs(y - 2) < 0.02 && Math.abs(z - 0.25) < 0.03);
  await levelBuilder.waitForFunction(() => document.querySelector('#selection').textContent.includes('Click the scene for mouse capture'));
  await levelBuilder.keyboard.down('KeyW');
  try {
    await levelBuilder.waitForFunction(([x, y]) => {
      const feet = JSON.parse(document.querySelector('#viewport canvas')?.dataset.walkFeet ?? 'null');
      return feet && Math.hypot(feet[0] - x, feet[1] - y) > 0.12;
    }, [x, y], { timeout: 8000 });
  } finally {
    await levelBuilder.keyboard.up('KeyW');
    await levelBuilder.evaluate(() => { delete window.walkFrameOffset; });
  }
  const canvas = levelBuilder.locator('#viewport canvas');
  await canvas.click({ position: { x: 500, y: 40 } });
  try {
    await levelBuilder.waitForFunction(() => document.pointerLockElement === document.querySelector('#viewport canvas'), null, { timeout: 8000 });
  } catch (error) {
    const attempts = await levelBuilder.evaluate(() => window.captureAttempts);
    throw new Error(`Could not recapture after the viewport click: ${attempts.join(', ')}`, { cause: error });
  }
  await levelBuilder.keyboard.press('Escape');
  const walkStopped = () => levelBuilder.waitForFunction(() =>
    !document.pointerLockElement && !document.querySelector('#viewport canvas')?.dataset.walkFeet);
  await walkStopped();
  await levelBuilder.getByRole('button', { name: 'Walk', exact: true }).click();
  await levelBuilder.waitForFunction(() => document.querySelector('#viewport canvas')?.dataset.walkFeet);
  await levelBuilder.keyboard.press('Escape');
  await walkStopped();
  assert.deepEqual(unexpectedRequests(), [],
    'first-person input runs in its own same-origin browser worker');

  const builderButton = name => levelBuilder.getByRole('button', { name, exact: true });
  const builderField = name => levelBuilder.locator(`[data-value="${name}"]`);
  const builderSource = () => levelBuilder.locator('#aml').inputValue();
  await builderButton('Path / Ramp').click();
  await levelBuilder.getByRole('combobox', { name: 'Path mode' }).selectOption('waypoints');
  await levelBuilder.locator('.level-plan-coordinates summary').click();
  for (const [px, py, pz] of [[4, 2, 0.25], [6, 2, 0.5], [7, 3, 0.8]]) {
    await builderField('vertex-x').fill(String(px));
    await builderField('vertex-y').fill(String(py));
    await builderField('path-z').fill(String(pz));
    await builderButton('Add waypoint').click();
  }
  const editGuide = await builderButton('Finish path').evaluate(button => {
    button.click();
    return document.querySelector('#viewport').dataset.editGuide;
  });
  assert.equal(editGuide, 'pending', 'a committed path has an immediate viewport outline while Wasm compiles');
  await finishedBuilder.waitFor();
  assert.equal(await levelBuilder.locator('#viewport').getAttribute('data-edit-guide'), null,
    'the compiled mesh replaces the temporary outline');
  const pathAml = await builderSource();
  assert.match(pathAml, /<quadratic controls="6 2 0.5"/);
  await levelBuilder.locator('#open-aml').setInputFiles({ name: 'path.aml', mimeType: 'application/xml', buffer: Buffer.from(pathAml) });
  await finishedBuilder.waitFor();
  await levelBuilder.getByRole('combobox', { name: 'Saved path' }).selectOption({ index: 1 });
  await levelBuilder.getByRole('combobox', { name: 'Path point' }).selectOption({ label: '2 · Curve control' });
  await builderField('vertex-x').fill('6.1');
  await builderButton('Set point').click();
  await levelBuilder.locator('body').press('Backspace');
  assert.ok(await builderButton('Apply path').isEnabled(), 'Backspace during a saved path edit does not cancel Apply');
  await builderButton('Apply path').click();
  await finishedBuilder.waitFor();
  assert.equal(await builderSource(), pathAml.replace('controls="6 2 0.5"', 'controls="6.1 2 0.5"'));

  await levelBuilder.getByRole('combobox', { name: 'Path mode' }).selectOption('span');
  const spanCoordinates = levelBuilder.locator('.level-plan-coordinates');
  if (await spanCoordinates.getAttribute('open') === null) await spanCoordinates.locator('summary').click();
  await builderField('start').fill('0');
  await builderField('end').fill('2');
  for (const [button, x] of [['Set start', '1'], ['Set end', '5']]) {
    await builderField('vertex-x').fill(x);
    await builderField('vertex-y').fill('-3');
    await builderButton(button).click();
  }
  const withRamp = await builderSource();
  const ramp = await levelBuilder.evaluate(aml => {
    const source = new DOMParser().parseFromString(aml, 'application/xml');
    const axis = source.querySelector('path[points="1 -3 0; 5 -3 2"]');
    const ramp = axis && source.querySelector(`ramp[path="${axis.id}"]`);
    return ramp && { id: ramp.id, path: axis.id, material: ramp.getAttribute('material') };
  }, withRamp);
  assert.ok(ramp, 'a straight ramp was added alongside the curved path');
  await builderButton('Stairs').click();
  const savedSpan = levelBuilder.getByRole('combobox', { name: 'Saved span' });
  await savedSpan.selectOption({ index: 1 });
  await builderField('width').fill('4');
  await builderField('path-thickness').fill('2');
  await builderField('stair-count').fill('32');
  await builderField('stair-filled').check();
  await builderField('stair-hidden').check();
  await builderButton('Apply span').click();
  await finishedBuilder.waitFor();
  const withStairs = await builderSource();
  const attributes = await levelBuilder.evaluate(({ aml, id }) => {
    const stairs = new DOMParser().parseFromString(aml, 'application/xml').getElementById(id);
    return { tag: stairs.tagName, ...Object.fromEntries([...stairs.attributes].map(({ name, value }) => [name, value])) };
  }, { aml: withStairs, id: ramp.id });
  assert.deepEqual(attributes, { tag: 'stairs', ...ramp,
    width: '4', thickness: '2', underside: 'filled', count: '32', visible: 'false' });
  await builderButton('Undo').click();
  assert.equal(await builderSource(), withRamp, 'replacing a span takes one undo step');
  await levelBuilder.locator('#open-aml').setInputFiles({ name: 'stairs.aml', mimeType: 'application/xml', buffer: Buffer.from(withStairs) });
  await finishedBuilder.waitFor();
  await savedSpan.selectOption({ index: 1 });
  assert.equal(await builderField('stair-count').inputValue(), '32');
  assert.ok(await builderField('stair-hidden').isChecked());
  await builderButton('Apply span').click();
  assert.equal(await builderSource(), withStairs, 'reopening a stair preserves its saved settings and ID');
  const curvedStairs = withStairs.replace(
    `<path id="${ramp.path}" points="1 -3 0; 5 -3 2"/>`,
    `<path id="${ramp.path}" elevation="0 2"><arc center="1 -10 0" radii="4 4" start="0" sweep="45"/></path>`,
  );
  assert.notEqual(curvedStairs, withStairs);
  await levelBuilder.locator('#open-aml').setInputFiles({ name: 'curved-stairs.aml', mimeType: 'application/xml', buffer: Buffer.from(curvedStairs) });
  await finishedBuilder.waitFor();
  await savedSpan.selectOption({ index: 1 });
  await builderButton('Apply span').click();
  assert.equal(await builderSource(), curvedStairs, 'applying span settings preserves its stored 45-degree arc');

  await levelBuilder.locator('#open-aml').setInputFiles({ name: 'stairs.aml', mimeType: 'application/xml', buffer: Buffer.from(withStairs) });
  await finishedBuilder.waitFor();
  await builderButton('Plaza').click();
  await builderField('plaza-use').selectOption('pedestrian');
  await builderField('plaza-paving').selectOption('quay-stripe');
  await builderField('plaza-thickness').fill('0.05');
  await builderField('plaza-visual').check();
  await levelBuilder.getByText('Paving alignment', { exact: true }).click();
  await builderField('paving-x').fill('1.5');
  await builderField('paving-y').fill('2.25');
  await builderField('paving-angle').fill('0');
  await builderField('parcel-z').fill('0.25');
  if (await spanCoordinates.getAttribute('open') === null) await spanCoordinates.locator('summary').click();
  for (const [x, y] of [[-6, 1], [-2, 1], [-2, 5], [-6, 5]]) {
    await builderField('vertex-x').fill(String(x));
    await builderField('vertex-y').fill(String(y));
    await builderButton('Add vertex').click();
  }
  await builderButton('Close outline').click();
  await finishedBuilder.waitFor();
  const stripes = await builderSource();
  assert.match(stripes, /use="pedestrian" paving="quay-stripe" paving-origin="1.5 2.25" paving-angle="0" thickness="0.05" collidable="false"/);
  await builderField('plaza-use').selectOption('road');
  await builderField('plaza-paving').selectOption('');
  await builderField('plaza-visual').uncheck();
  await builderField('parcel-z').fill('0');
  await levelBuilder.getByText('Road layout', { exact: true }).click();
  const drawing = levelBuilder.getByRole('combobox', { name: 'Road drawing' });
  const roadField = name => levelBuilder.locator(`[data-road-points="${name}"]`);
  const roadWidth = name => levelBuilder.locator(`[data-road-width="${name}"]`);
  if (await spanCoordinates.getAttribute('open') === null) await spanCoordinates.locator('summary').click();
  const drawAt = async ([x, y], action) => {
    await builderField('vertex-x').fill(String(x));
    await builderField('vertex-y').fill(String(y));
    await builderButton(action).evaluate(button => button.click());
  };
  for (const point of [[10, 10], [22, 10], [22, 22], [10, 22]]) await drawAt(point, 'Add vertex');
  await drawing.selectOption('gates');
  await drawAt([9.5, 16], 'Add gate');
  await drawAt([22.5, 16], 'Add gate');
  assert.equal(await roadField('gates').inputValue(), '10 16; 22 16');
  await drawing.selectOption('centerline');
  await drawAt([15, 16.5], 'Add centerline point');
  await roadWidth('width').fill('2');
  await roadWidth('left').fill('1.25');
  await roadWidth('right').fill('1.25');
  await roadWidth('curb').fill('0');
  await roadField('keep-clear').fill('10 10\n22 22');
  await builderButton('Close outline').click();
  await finishedBuilder.waitFor();
  const roadSource = await builderSource();
  const roadId = /<floor id="([^"]+)"[^\n]+use="road"/.exec(roadSource)?.[1];
  assert.ok(roadId, 'the road uses the shared plaza floor');
  assert.match(roadSource, /circulation="crossing" path-width="2" sidewalk-left="1.25" sidewalk-right="1.25" curb-height="0" gates="10 16; 22 16" centerline="10 16; 15 16.5; 22 16" keep-clear="10 10; 22 22"/);
  await levelBuilder.waitForFunction(id => document.querySelector('#viewport').dataset.meshes.includes(`${id}/route`), roadId);
  await levelBuilder.locator('#open-aml').setInputFiles({ name: 'road.aml', mimeType: 'application/xml', buffer: Buffer.from(roadSource) });
  await finishedBuilder.waitFor();
  await levelBuilder.getByRole('combobox', { name: 'Saved deck' }).selectOption({ label: 'Road 2 · 0 m' });
  assert.equal(await roadField('centerline').inputValue(), '10 16; 15 16.5; 22 16');
  await roadWidth('left').fill('0.5');
  await builderButton('Apply road').click();
  assert.equal(await builderSource(), roadSource, 'the editor keeps a road unchanged when its sidewalk width is invalid');
  assert.match(await levelBuilder.locator('.level-plan output').textContent(), /0.9–8 m/);
  await roadWidth('left').fill('1.5');
  await builderButton('Apply road').click();
  await finishedBuilder.waitFor();
  const widenedRoad = roadSource.replace('sidewalk-left="1.25"', 'sidewalk-left="1.5"');
  assert.equal(await builderSource(), widenedRoad);
  await builderButton('Undo').click();
  assert.equal(await roadWidth('left').inputValue(), '1.25');
  assert.equal(await builderSource(), roadSource);
  await builderButton('Redo').click();
  assert.equal(await roadWidth('left').inputValue(), '1.5');
  assert.equal(await builderSource(), widenedRoad);

  await drawing.selectOption('centerline');
  if (await spanCoordinates.getAttribute('open') === null) await spanCoordinates.locator('summary').click();
  await drawAt([18, 16.2], 'Add centerline point');
  await drawAt([19, 16.4], 'Add centerline point');
  await levelBuilder.evaluate(() => document.activeElement.blur());
  await levelBuilder.keyboard.press('Backspace');
  assert.equal(await roadField('centerline').inputValue(), '10 16; 15 16.5; 18 16.2; 22 16');
  await drawing.selectOption('gates');
  await drawAt([9.5, 16], 'Add gate');
  await drawAt([22.5, 17], 'Add gate');
  assert.equal(await roadField('centerline').inputValue(), '10 16; 15 16.5; 18 16.2; 22 17');
  await builderButton('Apply road').click();
  await finishedBuilder.waitFor();
  const editedRoadSource = await builderSource();
  assert.match(editedRoadSource, /gates="10 16; 22 17" centerline="10 16; 15 16.5; 18 16.2; 22 17"/);
  await builderButton('Marker').click();
  if (await spanCoordinates.getAttribute('open') === null) await spanCoordinates.locator('summary').click();
  await builderField('marker-z').fill('0');
  await drawAt([16, 16.5], 'Place marker');
  await finishedBuilder.waitFor();
  const roadStart = /<marker id="(lb-marker-\d+)"/.exec(await builderSource())?.[1];
  assert.ok(roadStart);
  await levelBuilder.getByRole('combobox', { name: 'Walk start' }).selectOption(roadStart);
  await builderButton('Walk').click();
  await levelBuilder.waitForFunction(() => {
    const feet = JSON.parse(document.querySelector('#viewport canvas')?.dataset.walkFeet ?? 'null');
    return feet && Math.abs(feet[0] - 16) < 0.03 && Math.abs(feet[1] - 16.5) < 0.03 && Math.abs(feet[2]) < 0.1;
  });
  await levelBuilder.keyboard.press('Escape');
  await walkStopped();
  await builderButton('Undo').click();
  assert.equal(await builderSource(), editedRoadSource);
  await levelBuilder.locator('#open-aml').setInputFiles({ name: 'stripes.aml', mimeType: 'application/xml', buffer: Buffer.from(stripes) });
  await finishedBuilder.waitFor();
  await builderButton('Plaza').click();
  await builderField('plaza-use').selectOption('indoor');
  await builderField('plaza-visual').check();
  await builderField('plaza-thickness').fill('0.05');
  await builderField('parcel-z').fill('0.25');
  const indoorFinish = levelBuilder.getByRole('combobox', { name: 'Indoor finish' });
  await indoorFinish.selectOption('hall-concrete');
  if (await spanCoordinates.getAttribute('open') === null) await spanCoordinates.locator('summary').click();
  for (const point of [[-1, 1], [0.5, 1], [0.5, 3], [-1, 3]]) await drawAt(point, 'Add vertex');
  await builderButton('Close outline').click();
  await finishedBuilder.waitFor();
  const interior = await builderSource();
  assert.match(interior, /use="indoor" thickness="0.05" collidable="false" material="lb-hall-concrete"/);
  await levelBuilder.locator('#open-aml').setInputFiles({ name: 'interior.aml', mimeType: 'application/xml', buffer: Buffer.from(interior) });
  await finishedBuilder.waitFor();
  await levelBuilder.getByRole('combobox', { name: 'Saved deck' }).selectOption({ label: 'Indoor 2 · 0.25 m' });
  assert.equal(await indoorFinish.inputValue(), 'hall-concrete');
  await indoorFinish.selectOption('graphite');
  await builderButton('Apply indoor finish').click();
  await finishedBuilder.waitFor();
  assert.match(await builderSource(), /use="indoor" thickness="0.05" collidable="false" material="lb-graphite"/);
  const propSource = stripes;
  const rail = { name: 'local-rail.geometry.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    format: 'studiospec-geometry', version: 1, id: 'local-rail', collision: 'none',
    parameters: { length: { type: 'number', default: 1.5, min: 1, max: 3 } },
    parts: [{ id: 'rail', generator: { kind: 'box', size: ['length', 0.2, 0.1] } }],
  })) };
  const openWithRail = contents => levelBuilder.locator('#open-aml').setInputFiles([
    { name: 'scene.aml', mimeType: 'application/xml', buffer: Buffer.from(contents) }, rail,
  ]);
  await openWithRail(propSource);
  await finishedBuilder.waitFor();
  await builderButton('Prop').click();
  await levelBuilder.getByRole('combobox', { name: 'Prop asset' }).selectOption(rail.name);
  const settings = levelBuilder.locator('.level-plan-prop-controls');
  await settings.locator('summary').click();
  const railLength = settings.locator('[data-parameter="length"]');
  await railLength.fill('2.5');
  await railLength.press('Tab');
  await settings.locator('summary').click();
  const coordinates = levelBuilder.locator('.level-plan-coordinates');
  if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
  await builderField('vertex-x').fill('1');
  await builderField('vertex-y').fill('2');
  await builderField('prop-z').fill('1');
  await builderButton('Place prop').click();
  await finishedBuilder.waitFor();
  const withRail = await builderSource();
  const placement = await levelBuilder.evaluate(({ source, asset }) => {
    const document = new DOMParser().parseFromString(source, 'text/xml');
    const prop = document.querySelector(`visual-item[src="${asset}"]`);
    return prop && { id: prop.getAttribute('id'), parameters: JSON.parse(prop.getAttribute('parameters')) };
  }, { source: withRail, asset: rail.name });
  assert.deepEqual(placement?.parameters, { length: 2.5 }, 'the companion parameter is saved in AML');
  const checkRail = (length = 2.5) => levelBuilder.locator('#viewport').evaluate((element, { id, length }) =>
    JSON.parse(element.dataset.meshes).filter(mesh => mesh.id === id || mesh.id.startsWith(`${id}/`))
      .some(mesh => Math.abs(mesh.bounds[1][0] - mesh.bounds[0][0] - length) < 0.01), { id: placement.id, length });
  assert.ok(await checkRail(), 'the compiled companion uses its authored dimension');
  await openWithRail(withRail);
  await finishedBuilder.waitFor();
  assert.equal(await builderSource(), withRail);
  assert.ok(await checkRail(), 'Wasm resolves the companion again after reopening');

  await levelBuilder.getByRole('combobox', { name: 'Saved prop' }).selectOption({ label: '1 · local-rail (1, 2, 1)' });
  if (await settings.getAttribute('open') === null) await settings.locator('summary').click();
  assert.equal(await railLength.inputValue(), '2.5');
  await railLength.fill('2.8');
  await railLength.press('Tab');
  await settings.locator('summary').click();
  await builderButton('Apply prop').click();
  await finishedBuilder.waitFor();
  assert.equal(await builderSource(), withRail.replace('&quot;length&quot;:2.5', '&quot;length&quot;:2.8'));
  assert.ok(await checkRail(2.8), 'updating the saved prop keeps the original placement identity');

  await levelBuilder.getByRole('combobox', { name: 'Saved prop' }).selectOption('');
  await levelBuilder.getByRole('combobox', { name: 'Prop asset' }).selectOption('@standard/industrial/steel-member.prefab.json');
  await settings.locator('summary').click();
  const section = settings.locator('[data-parameter="section"]');
  const withEditedRail = await builderSource();
  await section.fill('[[1, 2]]');
  await builderButton('Place prop').click();
  assert.equal(await builderSource(), withEditedRail, 'invalid sections do not publish a placement');
  const outline = [[-.11, -.04], [.11, -.04], [.11, .04], [-.11, .04]];
  await section.fill(JSON.stringify(outline));
  await settings.locator('summary').click();
  await builderField('vertex-x').fill('8');
  await builderButton('Place prop').click();
  await finishedBuilder.waitFor();
  const withSection = await builderSource();
  assert.ok(withSection.includes(JSON.stringify({ section: outline }).replaceAll('"', '&quot;')));
  await openWithRail(withSection);
  await finishedBuilder.waitFor();
  assert.equal(await builderSource(), withSection);

  const savedProps = levelBuilder.getByRole('combobox', { name: 'Saved prop' });
  await savedProps.selectOption({ index: 1 });
  await builderButton('Remove prop').click();
  const withoutFirstProp = withSection.replace(/^  <visual-item id="lb-prop-1"[^\n]*\n/m, '');
  assert.notEqual(withoutFirstProp, withSection);
  assert.equal(await builderSource(), withoutFirstProp);
  await openWithRail(withoutFirstProp);
  await finishedBuilder.waitFor();
  assert.match(await savedProps.locator('option').last().textContent(), /^2 · /);
  await openWithRail(withSection);
  await finishedBuilder.waitFor();

  const fenceAsset = '@standard/industrial/pipe-fence.prefab.json';
  await builderButton('Prop').click();
  await levelBuilder.getByRole('combobox', { name: 'Prop asset' }).selectOption(fenceAsset);
  if (await settings.getAttribute('open') === null) await settings.locator('summary').click();
  await settings.locator('[data-parameter="tint"]').fill('#4d6680');
  await settings.locator('[data-parameter="tint"]').press('Tab');
  if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
  await builderField('prop-yaw').fill('90');
  await builderField('prop-scale').fill('2');
  for (const [x, y, z] of [[0, -1, 1], [4, -1, 1], [4, 1, 1.5]]) {
    await builderField('vertex-x').fill(String(x));
    await builderField('vertex-y').fill(String(y));
    await builderField('prop-z').fill(String(z));
    await builderButton('Add node').click();
  }
  await builderButton('Finish route').click();
  await finishedBuilder.waitFor();
  const withFence = await builderSource();
  const fence = await levelBuilder.evaluate(({ source, asset }) => {
    const doc = new DOMParser().parseFromString(source, 'text/xml');
    const prop = doc.querySelector(`object[src="${asset}"]`);
    return prop && { id: prop.getAttribute('id'), position: prop.getAttribute('position'),
      parameters: JSON.parse(prop.getAttribute('overrides')).model.parameters };
  }, { source: withFence, asset: fenceAsset });
  assert.equal(fence?.position, '0 -1 1');
  assert.deepEqual(fence.parameters, { tint: '#4d6680', nodes: [[0, 0, 0], [0, -2, 0], [1, -2, 0.25]] });
  assert.ok(await levelBuilder.locator('#viewport').evaluate((element, id) =>
    JSON.parse(element.dataset.meshes).some(mesh => mesh.id.startsWith(`${id}/`)), fence.id));
  await openWithRail(withFence);
  await finishedBuilder.waitFor();
  await savedProps.selectOption({ index: 3 });
  if (await settings.getAttribute('open') === null) await settings.locator('summary').click();
  assert.equal(await settings.locator('textarea[data-parameter="nodes"]').inputValue(), '0 0 0\n0 -2 0\n1 -2 0.25');
  await openWithRail(withSection);
  await finishedBuilder.waitFor();

  await builderButton('Wall').click();
  await builderField('wall-turn').fill('-115');
  await levelBuilder.getByRole('combobox', { name: 'Wall finish' }).selectOption('graphite');
  if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
  for (const [x, y, action] of [[0, 6, 'Set start'], [4, 6, 'Set end']]) {
    await builderField('vertex-x').fill(String(x));
    await builderField('vertex-y').fill(String(y));
    await builderButton(action).click();
    if (action === 'Set start') {
      await builderButton('Show AML').click();
      await builderButton('Hide AML').click();
    }
  }
  await finishedBuilder.waitFor();
  const withWall = await builderSource();
  assert.match(withWall, /<arc center="[^"]+" radii="[^"]+" start="[^"]+" sweep="-115"\/>/);
  assert.match(withWall, /<wall [^\n]*material="lb-graphite"/);

  await builderButton('Floor').click();
  await levelBuilder.getByRole('combobox', { name: 'Deck finish' }).selectOption('pale-concrete');
  await builderField('parcel-z').fill('1');
  if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
  for (const [x, y] of [[0, 8], [1.5, 8], [1.5, 8.038], [0, 8.038]]) {
    await builderField('vertex-x').fill(String(x));
    await builderField('vertex-y').fill(String(y));
    await builderButton('Add vertex').click();
  }
  await builderButton('Close outline').click();
  await finishedBuilder.waitFor();
  await builderButton('Marker').click();
  await builderField('marker-kind').selectOption('waypoint');
  if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
  await builderField('vertex-x').fill('0.75');
  await builderField('vertex-y').fill('8.019');
  await builderField('marker-z').fill('1');
  await builderButton('Place marker').click();
  await finishedBuilder.waitFor();
  const withFinishes = await builderSource();
  assert.match(withFinishes, /<slab [^\n]*material="lb-pale-concrete"/);
  const { deckId, deckSpawn } = await levelBuilder.evaluate(source => {
    const document = new DOMParser().parseFromString(source, 'text/xml');
    return { deckId: document.querySelector('slab').id, deckSpawn: [...document.querySelectorAll('marker')].at(-1).id };
  }, withFinishes);
  const deckInPreview = () => levelBuilder.locator('#viewport').evaluate((element, id) =>
    JSON.parse(element.dataset.meshes).some(mesh => mesh.id === id || mesh.id.startsWith(`${id}/`)), deckId);
  assert.equal(await deckInPreview(), true);
  await openWithRail(withFinishes);
  await finishedBuilder.waitFor();
  assert.equal(await builderSource(), withFinishes);

  await builderButton('Wall').click();
  const savedWall = levelBuilder.getByRole('combobox', { name: 'Saved wall' });
  await savedWall.selectOption({ index: 1 });
  await builderButton('Hide wall surface').click();
  await finishedBuilder.waitFor();
  const hiddenWall = await builderSource();
  assert.match(hiddenWall, /<wall [^\n]*material="lb-graphite"[^\n]*visible="false"/);
  await openWithRail(hiddenWall);
  await finishedBuilder.waitFor();
  await savedWall.selectOption({ index: 1 });
  await builderButton('Show wall surface').click();
  await finishedBuilder.waitFor();
  assert.equal(await builderSource(), withFinishes);

  await builderField('wall-turn').fill('0');
  await builderField('wall-turn').dispatchEvent('change');
  await builderField('doorway').check();
  if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
  await drawAt([0, 10], 'Set start');
  await drawAt([4, 10], 'Set end');
  const walls = aml => levelBuilder.evaluate(source => {
    const xml = new DOMParser().parseFromString(source, 'text/xml');
    return [...xml.querySelectorAll('wall')].map(wall => ({
      id: wall.id,
      owned: [xml.getElementById(wall.getAttribute('path'))?.outerHTML,
        ...[...xml.querySelectorAll(`opening[host="${wall.id}"]`)].map(opening => opening.outerHTML)],
    }));
  }, aml);
  const withDoorway = await builderSource();
  const [removedWall, remainingWall] = await walls(withDoorway);
  assert.equal(remainingWall.owned.length, 2);
  const finishOnWall = levelBuilder.getByRole('combobox', { name: 'Wall finish' });
  await savedWall.selectOption({ index: 2 });
  assert.equal(await finishOnWall.inputValue(), 'graphite');
  await finishOnWall.selectOption('pale-concrete');
  await builderButton('Apply wall finish').click();
  await finishedBuilder.waitFor();
  const wallRefinished = await builderSource();
  assert.match(wallRefinished, new RegExp(`<wall id="${remainingWall.id}"[^\\n]+material="lb-pale-concrete"`));
  assert.deepEqual(await walls(wallRefinished), [removedWall, remainingWall], 'changing finish retains axes and openings');
  await builderButton('Undo').click();
  assert.equal(await builderSource(), withDoorway);
  assert.equal(await finishOnWall.inputValue(), 'graphite');
  await openWithRail(wallRefinished);
  await finishedBuilder.waitFor();
  await savedWall.selectOption({ index: 2 });
  assert.equal(await finishOnWall.inputValue(), 'pale-concrete');
  await openWithRail(withDoorway);
  await finishedBuilder.waitFor();
  await savedWall.selectOption({ index: 1 });
  await builderButton('Remove wall').click();
  const afterRemoval = await builderSource();
  assert.ok(!afterRemoval.includes(`id="${removedWall.id}-axis"`));
  assert.deepEqual(await walls(afterRemoval), [remainingWall]);
  await builderButton('Undo').click();
  assert.equal(await builderSource(), withDoorway);
  await builderButton('Redo').click();
  assert.equal(await builderSource(), afterRemoval);
  await openWithRail(afterRemoval);
  await finishedBuilder.waitFor();
  if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
  await drawAt([0, 12], 'Set start');
  await drawAt([4, 12], 'Set end');
  const [retainedWall, replacementWall] = await walls(await builderSource());
  assert.deepEqual(retainedWall, remainingWall);
  assert.notEqual(replacementWall.id, remainingWall.id);
  await openWithRail(withFinishes);
  await finishedBuilder.waitFor();

  await builderButton('Bridge').click();
  await builderField('start').fill('2');
  await builderField('width').fill('3');
  await levelBuilder.getByRole('combobox', { name: 'Bridge deck finish' }).selectOption('pale-concrete');
  await levelBuilder.getByRole('combobox', { name: 'Bridge edges' }).selectOption('parapet');
  if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
  await drawAt([10, 9], 'Set start');
  await drawAt([14, 9], 'Set end');
  const withBridge = await builderSource();
  const parapets = [...withBridge.matchAll(/<enclosure id="([^"]+)" host="([^"]+)" side="(left|right)" construction="parapet" height="1" thickness="0.15" offset="-0.075" material="lb-pale-concrete"\/>/g)];
  assert.equal(parapets.length, 2);
  const bridgeId = parapets[0][2];
  assert.deepEqual(parapets.map(([, id, host]) => [id, host]), [
    [`${bridgeId}-left`, bridgeId], [`${bridgeId}-right`, bridgeId],
  ]);
  assert.ok(withBridge.includes(`<ramp id="${bridgeId}" path="${bridgeId}-axis" material="lb-pale-concrete"`));
  await openWithRail(withBridge);
  await waitForFinishedScene();
  await levelBuilder.getByRole('combobox', { name: 'Saved span' }).selectOption({ index: 1 });
  assert.equal(await levelBuilder.getByRole('combobox', { name: 'Bridge deck finish' }).inputValue(), 'pale-concrete');
  assert.equal(await levelBuilder.getByRole('combobox', { name: 'Bridge edges' }).inputValue(), 'parapet');
  await builderButton('Remove span').click();
  assert.equal(await builderSource(), withFinishes);
  await finishedBuilder.waitFor();

  await builderButton('Floor').click();
  const savedDeck = levelBuilder.getByRole('combobox', { name: 'Saved deck' });
  await savedDeck.selectOption({ index: 1 });
  await builderButton('Hide deck surface').click();
  await finishedBuilder.waitFor();
  const hiddenDeck = await builderSource();
  assert.equal(hiddenDeck, withFinishes.replace('material="lb-pale-concrete"/>',
    'material="lb-pale-concrete" visible="false"/>'), 'only the deck visibility changes');

  const savedAml = levelBuilder.waitForEvent('download');
  await builderButton('Download AML').click();
  const reopenedAml = await readFile(await (await savedAml).path(), 'utf8');
  assert.equal(reopenedAml, hiddenDeck);
  await openWithRail(reopenedAml);
  await finishedBuilder.waitFor();
  assert.ok(await checkRail(2.8), 'the downloaded AML reopens with its companion geometry');
  assert.equal(await deckInPreview(), false);
  await levelBuilder.getByRole('combobox', { name: 'Walk start' }).selectOption(deckSpawn);
  await builderButton('Walk').click();
  await levelBuilder.waitForFunction(() => {
    const state = JSON.parse(document.querySelector('#viewport canvas')?.dataset.walk ?? 'null');
    return state?.grounded && Math.abs(state.feet[2] - 1) < 0.03;
  });
  await levelBuilder.keyboard.press('Escape');
  await walkStopped();

  await builderButton('Validate').click();
  await levelBuilder.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Validation completed'));
  const savedGlb = levelBuilder.waitForEvent('download');
  await builderButton('Download GLB').click();
  const glb = await readFile(await (await savedGlb).path());
  const report = await gltfValidator.validateBytes(glb);
  assert.equal(report.issues.numErrors, 0, JSON.stringify(report.issues));
  assert.ok(report.info.extensionsUsed.includes('KHR_texture_basisu'), 'the browser produces the default compressed GLB');
  const manifest = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)));
  assert.ok(manifest.nodes.some(node => node.extras?.objectId === placement.id || node.name === placement.id),
    'the downloaded GLB contains the edited companion placement');
  assert.ok(!manifest.nodes.some(node => node.extras?.objectId === deckId || node.name === deckId || node.name?.startsWith(`${deckId}/`)),
    'the hidden deck is absent from the visual GLB');
  await builderButton('Floor').click();
  await savedDeck.selectOption({ index: 1 });
  await builderButton('Show deck surface').click();
  await finishedBuilder.waitFor();
  assert.equal(await builderSource(), withFinishes);
  assert.equal(await deckInPreview(), true);

  const savedDeckFinish = levelBuilder.getByRole('combobox', { name: 'Deck finish' });
  await savedDeck.selectOption({ index: 1 });
  assert.equal(await savedDeckFinish.inputValue(), 'pale-concrete');
  await savedDeckFinish.selectOption('team-teal');
  await builderButton('Apply deck finish').click();
  const refinishedDeck = await builderSource();
  assert.equal(refinishedDeck.replace('color="#5c8380" roughness="0.71"', 'color="#a5a7a5"')
    .replaceAll('lb-team-teal', 'lb-pale-concrete'), withFinishes);
  await openWithRail(refinishedDeck);
  await finishedBuilder.waitFor();
  await savedDeck.selectOption({ index: 1 });
  assert.equal(await savedDeckFinish.inputValue(), 'team-teal');
  await openWithRail(withFinishes);
  await finishedBuilder.waitFor();

  await builderButton('Floor').click();
  await builderField('parcel-z').fill('1.5');
  if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
  for (const point of [[18, 18], [24, 18], [24, 24], [18, 24]]) await drawAt(point, 'Add vertex');
  await builderButton('Close outline').click();
  const solidDeck = await builderSource();
  await builderButton('Cutout').click();
  await levelBuilder.getByRole('combobox', { name: 'Cutout surface' }).selectOption({ index: 1 });
  for (const base of [19, 22]) {
    if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
    for (const point of [[base, base], [base, base + 1], [base + 1, base + 1], [base + 1, base]]) {
      await drawAt(point, 'Add vertex');
    }
    await builderButton('Close outline').click();
  }
  const twoCutouts = await builderSource();
  const firstCutout = '    <hole points="19 19; 19 20; 20 20; 20 19"/>\n';
  const secondCutout = '    <hole points="22 22; 22 23; 23 23; 23 22"/>\n';
  assert.ok(twoCutouts.includes(firstCutout + secondCutout));
  const savedCutout = levelBuilder.getByRole('combobox', { name: 'Saved cutout' });
  await savedCutout.selectOption('0');
  await builderButton('Remove cutout').click();
  const oneCutout = await builderSource();
  assert.equal(oneCutout, twoCutouts.replace(firstCutout, ''));
  await builderButton('Undo').click();
  assert.equal(await builderSource(), twoCutouts);
  await builderButton('Redo').click();
  assert.equal(await builderSource(), oneCutout);
  await openWithRail(oneCutout);
  await waitForFinishedScene();
  await levelBuilder.getByRole('combobox', { name: 'Cutout surface' }).selectOption({ index: 1 });
  await savedCutout.selectOption('0');
  await builderButton('Remove cutout').click();
  assert.equal(await builderSource(), solidDeck);
  await openWithRail(withFinishes);
  await finishedBuilder.waitFor();

  await builderButton('Building').click();
  await builderField('parcel-z').fill('0');
  await builderField('floors').fill('1');
  await builderField('building-height').fill('2.5');
  await levelBuilder.getByRole('combobox', { name: 'Building entrance' }).selectOption('closed');
  if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
  for (const point of [[18, 18], [24, 18], [24, 24], [18, 24]]) await drawAt(point, 'Add vertex');
  await builderButton('Close outline').click();
  const physicalBuilding = await builderSource();
  await levelBuilder.getByRole('combobox', { name: 'Saved building' }).selectOption({ index: 1 });
  await builderButton('Disable building collision').click();
  const visualBuilding = await builderSource();
  assert.match(visualBuilding, /<building [^\n]+ collidable="false"\/>/);
  assert.equal(visualBuilding.replace(/(<building [^\n]+) collidable="false"\/>/, '$1/>'), physicalBuilding);
  await openWithRail(visualBuilding);
  await finishedBuilder.waitFor();
  await levelBuilder.getByRole('combobox', { name: 'Saved building' }).selectOption({ index: 1 });
  await builderButton('Enable building collision').click();
  assert.equal(await builderSource(), physicalBuilding);
  await builderButton('Use automatic entrance').click();
  const openBuilding = await builderSource();
  assert.equal(openBuilding, physicalBuilding.replace(' entrance="false"', ''));

  await builderButton('Path / Ramp').click();
  const guideMode = levelBuilder.getByRole('combobox', { name: 'Path mode' });
  await guideMode.selectOption('guide');
  await builderField('path-z').fill('0');
  if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
  await drawAt([16, 20], 'Add waypoint');
  await drawAt([18, 20], 'Add waypoint');
  await builderButton('Finish path').click();
  const guidedBuilding = await builderSource();
  const guide = guidedBuilding.match(/  <path id="(lb-run-\d+-guide)" points="16 20 0">\n    <line to="18 20 0"\/>\n  <\/path>\n/);
  assert.ok(guide);
  assert.equal(guidedBuilding.replace(guide[0], ''), openBuilding);
  await openWithRail(guidedBuilding);
  await finishedBuilder.waitFor();
  await guideMode.selectOption('guide');
  await levelBuilder.getByRole('combobox', { name: 'Saved path' }).selectOption({ index: 1 });
  await levelBuilder.getByRole('combobox', { name: 'Path point' }).selectOption({ index: 1 });
  await drawAt([17.5, 20], 'Set point');
  await builderButton('Apply path').click();
  assert.equal(await builderSource(), guidedBuilding.replace('<line to="18 20 0"/>', '<line to="17.5 20 0"/>'));
  await openWithRail(withFinishes);
  await finishedBuilder.waitFor();

  await builderButton('Plaza').click();
  await builderField('parcel-z').fill('0.05');
  await builderField('plaza-use').selectOption('plaza');
  await builderField('program').selectOption('industrial');
  await builderField('density').selectOption('sparse');
  if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
  for (const point of [[18, 18], [24, 18], [24, 24], [18, 24]]) await drawAt(point, 'Add vertex');
  await builderButton('Close outline').click();
  const furnishedPlaza = await builderSource();
  const plazaIndex = await savedDeck.locator('option').last().getAttribute('value');
  assert.match(await savedDeck.locator('option').last().textContent(), /Plaza \d+ · 0\.05 m/);
  await savedDeck.selectOption(plazaIndex);
  assert.equal(await builderField('program').inputValue(), 'industrial');
  assert.equal(await builderField('density').inputValue(), 'sparse');
  await builderField('program').selectOption('garden');
  await builderField('density').selectOption('none');
  await builderButton('Apply furnishings').click();
  const clearPlaza = await builderSource();
  assert.equal(clearPlaza, furnishedPlaza.replace('program="industrial" density="sparse" use="plaza"',
    'program="garden" density="none" use="plaza"'));
  await openWithRail(clearPlaza);
  await finishedBuilder.waitFor();
  await savedDeck.selectOption(plazaIndex);
  assert.equal(await builderField('program').inputValue(), 'garden');
  assert.equal(await builderField('density').inputValue(), 'none');
  await openWithRail(withFinishes);
  await finishedBuilder.waitFor();

  await builderButton('Plant').click();
  const plantAsset = levelBuilder.getByRole('combobox', { name: 'Plant asset' });
  await plantAsset.selectOption('@standard/trees/painterly/boxwood-mound.tree.json');
  await builderField('plant-z').fill('0.25');
  await builderField('plant-yaw').fill('90');
  await builderField('plant-scale-x').fill('0.68');
  await builderField('plant-scale-y').fill('0.5');
  await builderField('plant-scale-z').fill('0.4');
  if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
  await builderField('vertex-x').fill('3');
  await builderField('vertex-y').fill('3');
  await builderButton('Place plant').click();
  const withBoxwood = await builderSource();
  assert.match(withBoxwood, /<foliage id="lb-plant-1" [^\n]*position="3 3 0.25" rotation="0 0 90" scale="0.68 0.5 0.4"\/>/);
  await finishedBuilder.waitFor();
  await plantAsset.selectOption('@standard/grass/painted.grass.json');
  await builderField('plant-width').fill('0.8');
  await builderField('plant-depth').fill('0.7');
  await builderField('vertex-y').fill('2.5');
  await builderButton('Place plant').click();
  await finishedBuilder.waitFor();
  const planted = await builderSource();
  assert.match(planted, /<foliage id="lb-plant-2" [^\n]*scale="1 1 1" width="0.8" depth="0.7"\/>/);
  await openWithRail(planted);
  await finishedBuilder.waitFor();
  const viewportRecords = await levelBuilder.locator('#viewport').evaluate(viewport =>
    `${viewport.dataset.meshes} ${viewport.dataset.batches}`);
  for (const id of ['lb-plant-1', 'lb-plant-2']) assert.ok(viewportRecords.includes(id), `${id} compiled into the viewport`);
  await levelBuilder.getByRole('combobox', { name: 'Saved plant' }).selectOption({ index: 1 });
  assert.equal(await builderField('plant-scale-y').inputValue(), '0.5');
  await builderField('vertex-x').fill('3.25');
  await builderButton('Apply plant').click();
  await finishedBuilder.waitFor();
  assert.equal(await builderSource(), planted.replace('position="3 3 0.25" rotation="0 0 90"', 'position="3.25 3 0.25" rotation="0 0 90"'));
  await builderButton('Light').click();
  const lightMode = levelBuilder.getByRole('combobox', { name: 'Light mode' });
  if (await coordinates.getAttribute('open') === null) await coordinates.locator('summary').click();
  await lightMode.selectOption('runtime');
  await drawAt([2, 2], 'Place light');
  await lightMode.selectOption('baked');
  await drawAt([2, 3], 'Place light');
  await finishedBuilder.waitFor();
  const lit = await builderSource();
  assert.match(lit, /<box id="lb-light-1" position="2 2 3.19"[^\n]+collidable="false" lighting-fixture="runtime"/);
  assert.match(lit, /<box id="lb-light-2" position="2 3 3.19"[^\n]+collidable="false" lighting-fixture="baked"/);
  const lights = await levelBuilder.locator('#viewport').evaluate(viewport =>
    JSON.parse(viewport.dataset.lighting).lights.filter(light => light.id.startsWith('fixture-lb-light-')));
  assert.deepEqual(lights.map(light => [light.id, light.kind, light.runtime ?? false]),
    [['fixture-lb-light-1', 'spot', true], ['fixture-lb-light-2', 'spot', false]]);
  await openWithRail(lit);
  await finishedBuilder.waitFor();
  await levelBuilder.getByRole('combobox', { name: 'Saved light' }).selectOption('0');
  assert.equal(await lightMode.inputValue(), 'runtime');
  await builderField('light-z').fill('3.25');
  await builderButton('Apply light').click();
  await finishedBuilder.waitFor();
  assert.equal(await builderSource(), lit.replace('position="2 2 3.19"', 'position="2 2 3.25"'));
  const movedLights = await levelBuilder.locator('#viewport').evaluate(viewport =>
    JSON.parse(viewport.dataset.lighting).lights.filter(light => light.id.startsWith('fixture-lb-light-')));
  assert.ok(Math.abs(movedLights[0].position[2] - lights[0].position[2] - 0.06) < 1e-6);
  assert.deepEqual(movedLights[1], lights[1]);

  if (process.env.STUDIO_EXPECT_STANDARD === '1') {
    await levelBuilder.getByRole('combobox', { name: 'Preview materials' }).selectOption('draft');
    const archiveScene = builderAml.replace('theme="standard-painterly"', 'theme="kowloon"');
    await levelBuilder.locator('#open-aml').setInputFiles({ name: 'archive.aml', mimeType: 'application/xml', buffer: Buffer.from(archiveScene) });
    await levelBuilder.waitForFunction(() => {
      const status = document.querySelector('#status');
      return status.dataset.state === 'error' &&
        `${status.textContent} ${document.querySelector('#diagnostics').textContent}`.includes('Unknown scene theme kowloon');
    });

    const projectFiles = levelBuilder.locator('.level-plan-files');
    if (await projectFiles.getAttribute('open') === null) await projectFiles.locator(':scope > summary').click();
    await levelBuilder.getByLabel('Industrial Courtyard project').selectOption('painterly');
    await projectFiles.getByRole('button', { name: 'Open project', exact: true }).click();
    await levelBuilder.waitForFunction(() => document.querySelector('#status').dataset.state === 'ready' &&
      document.querySelector('#aml').value.includes('name="Industrial Courtyard · Painterly"'));
    assert.ok(builderRequests.some(url => url.pathname.endsWith('/painterly/sources/authored/.superspec-project-settings.json')),
      'the published project opens with its settings companion under the subdirectory');
  }
  assert.deepEqual(unexpectedRequests(), [],
    'editing, reopen, validation and export use only static files beneath the mount');
  await levelBuilder.close();

  const requiredImage = await browser.newPage();
  await requiredImage.goto(`${origin}${builderMount}?builder=1`);
  await requiredImage.getByLabel('Preview materials').selectOption('finished');
  await requiredImage.locator('#status[data-state="ready"][data-preview-stage="finished"]').waitFor();
  const explicitPigment = builderAml.replace('</architecture>',
    `  <material id="gallery" recipe="@standard/concrete/gallery-painterly.material.ts" recipe-parameters='{"sharedPigment":true}' recipe-preview-resolution="16"/>
  <box id="gallery-pad" position="5 0 0" width="2" depth="2" height="0.25" material="gallery"/>
</architecture>`);
  await requiredImage.locator('#open-aml').setInputFiles({
    name: 'required-pigment.aml', mimeType: 'application/xml', buffer: Buffer.from(explicitPigment),
  });
  await requiredImage.waitForFunction(() => {
    const status = document.querySelector('#status');
    return status.dataset.state === 'error' &&
      `${status.textContent} ${document.querySelector('#diagnostics').textContent}`.includes('Cannot load @standard/textures/concrete-painterly-pigment.png');
  });
  await requiredImage.close();

} finally {
  await browser?.close();
  server.close();
}
