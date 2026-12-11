import { defaultMaterialStarter, standardStarters, studyStarters } from "./starters.ts";
import { itemSamples } from "./item-samples.ts";
import { previewMeshes } from "./preview-mesh.ts";

const optionText = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const options = (entries: [string, string][], selected?: string) =>
  entries.map(([id, label]) => `<option value="${optionText(id)}"${id === selected ? " selected" : ""}>${optionText(label)}</option>`).join("");

const itemOptions = ["Standard", "Industrial", "Standard asset library"].map(group => {
  const samples = Object.entries(itemSamples).filter(([, sample]) => (sample.group ?? "Standard") === group);
  return samples.length ? `<optgroup label="${group}">${options(samples.map(([id, sample]) => [id, sample.label]))}</optgroup>` : "";
}).join("");

/** Mounts the studio's static controls; authored names and diagnostics are inserted separately as text. */
export function mount(kind: "material" | "geometry", sceneWorkspace = false): void {
  const material = kind === "material";
  const native = new URLSearchParams(location.search).get("backend") === "native";
  const backend = native ? "?backend=native" : "";
  const workspace = `./geometry.html?workspace=scene${native ? "&amp;backend=native" : ""}`;
  const builder = `./?builder=1${native ? "&amp;backend=native" : ""}`;
  document.querySelector("#studio")!.innerHTML = `
  <header class="studio-header ui-toolbar"><a class="brand" href="${sceneWorkspace ? workspace : `./${material ? "material" : "geometry"}.html${backend}`}">${sceneWorkspace ? "StudioSpec" : material ? "MaterialSpec" : "Mesh geometry"}</a>
    <nav class="ui-nav" aria-label="Editors"><a href="./${backend}">Studio</a><a href="${workspace}" ${sceneWorkspace ? 'aria-current="page"' : ""}>Scene projects</a><a href="${builder}">Level Builder</a><a href="./material.html${backend}" ${material ? 'aria-current="page"' : ""}>Material</a><a href="./geometry.html${backend}" ${!material && !sceneWorkspace ? 'aria-current="page"' : ""}>Geometry</a></nav>
    <div class="project-actions"><label class="button">Open project<input id="open-project" type="file" accept=".json,.zip"></label><button id="save-project" class="primary desktop-tools">Save project</button><button id="export-glb" class="desktop-tools" disabled>Download GLB</button><label class="check desktop-tools" title="KTX2 (KHR_texture_basisu) is several times smaller on disk and in GPU memory. Turn off for PNG, e.g. for Blender."><input id="export-ktx2" type="checkbox" checked> KTX2 textures</label></div>
  </header>
  <main class="studio-grid">
    <section class="source-panel" aria-label="Source editor">
      <div class="panel-title"><div><h1>${sceneWorkspace ? "Scene source" : material ? "Material source" : "Geometry definition"}</h1></div><button id="save-source" class="quiet">Save source</button></div>
      <div class="source-toolbar"><label>${material ? "Starter" : "Geometry source"}<select id="starter">${material ? `
        <optgroup label="Standard">${options(standardStarters.map(({ id, label }) => [id, label]), defaultMaterialStarter)}</optgroup>
        <optgroup label="Material studies"><option value="@standard/concrete/chipped.material.ts">Chipped concrete</option><option value="@standard/metal/painted.material.ts">Painted metal</option>
        <option value="@standard/tile/courtyard.material.ts">Tiled courtyard</option><option value="@standard/concrete/weathered.material.ts">Weathered concrete</option>${options(studyStarters.map(({ id, label }) => [id, label]))}</optgroup>` : `<option value="pipe">Pipe</option><option value="duct">Duct</option>${itemOptions}`}</select></label><label class="button compact">Add files<input id="open-modules" type="file" multiple></label><label class="button compact">Add folder<input id="open-modules-folder" type="file" webkitdirectory multiple></label></div>
      <label class="module-label" for="module">Source module</label><div class="module-toolbar"><select id="module"></select><button id="set-entry" class="quiet compact">Use as entry</button>${material ? "" : '<button id="place-source-item" class="quiet compact" hidden>Place item</button>'}</div>
      <textarea id="code" spellcheck="false" aria-label="${material ? "Material source code" : "Item source code"}" aria-describedby="status"></textarea>
      <div class="editor-footer"><span id="source-location">Changes compile automatically</span><button id="check-types" class="quiet" title="Strict TypeScript against the MaterialSpec SDK">Check types</button><button id="compile">Compile</button></div>
      <output id="status" role="status" data-state="loading">Loading Rust authoring…</output><div id="diagnostics" aria-live="polite"></div><output id="type-status" class="type-status"></output><div id="type-diagnostics" class="type-diagnostics" aria-live="polite"></div>
      ${material ? '<section id="recipe" class="recipe-panel" aria-label="Recipe tools"><h2>Recipe</h2><div id="recipe-body"></div></section>' : ""}
    </section>
    <section class="preview-panel" aria-label="Live preview">
      <div class="preview-toolbar">
        ${material ? `<label class="preview-mesh">Preview mesh<select id="preview-mesh">${options(Object.entries(previewMeshes))}</select></label>` : `<label class="button compact">Open GLB<input id="open-glb" type="file" accept=".glb"></label><label class="button compact">Open AML and companions<input id="open-aml" type="file" multiple></label><label class="button compact">Open AML folder<input id="open-aml-folder" type="file" multiple webkitdirectory></label><label class="button desktop-tools">Add models<input id="add-models" type="file" multiple accept=".glb,.aml,.png,.jpg,.jpeg"></label><label class="check desktop-tools" title="Drag handles on item dimensions"><input id="item-handles" type="checkbox" checked>Handles</label><label class="check desktop-tools" title="Named features, pattern anchors and decal outlines"><input id="item-overlays" type="checkbox">Features</label><label class="check"><input id="collision" type="checkbox">Collision</label><label class="check desktop-tools"><input id="attachments" type="checkbox" checked>Attachments</label><label class="check desktop-tools" title="See distance-based geometry and material changes in the preview"><input id="preview-lods" type="checkbox">Preview LODs</label>`}
        <div class="preview-graphics"><span id="preview-graphics" hidden></span></div>
      </div>
      <div id="viewport" aria-label="Three-dimensional live preview"></div>
      <div class="preview-caption"><strong id="scene-title">${material ? "Material swatch" : "Item preview"}</strong><span id="selection">Select a surface to inspect its binding.</span>${material ? "" : '<button id="edit-picked-source" class="quiet compact" hidden>Edit selected source</button><button id="edit-picked-material" class="quiet compact" hidden>Edit selected material</button>'}<span id="model-details"></span><span id="preview-label" class="preview-label" role="status" hidden></span></div>
    </section>
    <aside class="inspector" aria-label="Parameters and inspection">
      <section><h2>Parameters</h2><div id="parameters"></div><div class="control-pair"><label>Seed<input id="seed" type="number" min="0" step="1" value="7"></label><label>Texture size<select id="resolution"><option>32</option><option>64</option><option selected>96</option><option>128</option><option>256</option><option>512</option></select></label></div></section>
      <section id="lighting" aria-label="Lighting"><h2>Lighting</h2><div id="lighting-controls"></div><div class="control-pair"><label class="check"><input id="preview-skybox" type="checkbox">Sample skybox</label><label class="check"><input id="preview-reflection-probe" type="checkbox">Sample reflection probe</label></div></section>
      <section><h2>Runoff sources</h2><label for="environment">Finite edges in world meters · gravity direction</label><textarea id="environment" spellcheck="false" aria-label="Runoff edges and gravity"></textarea>${material ? '<button id="swatch-edge" class="quiet compact">Use preview top edge</button>' : ''}</section>
      ${!material ? '<section id="scene-section"><h2>Scene</h2><h3>Models</h3><ul id="model-list" class="scene-list"></ul><label id="foliage-sources" hidden>Foliage source<select id="foliage-source"></select></label><div id="item-list" class="item-list"></div><h3>Materials</h3><ul id="material-list" class="scene-list"></ul><div class="button-pair"><button id="new-material" class="compact">New material</button><button id="assign-mesh" class="compact">Assign to selected mesh</button></div><button id="unassign-mesh" class="quiet compact">Unassign selected mesh</button></section>' : ""}
      ${material ? '<section><h2>Mapping</h2><label>Coordinates<select id="mapping"><option value="metric" selected>Physical meters</option><option value="uv">Authored UVs</option><option value="object">Object space</option><option value="world">World space</option></select></label><div class="control-pair"><label>Width (m)<input id="domain-u" type="number" min="0.001" step="0.1" value="1"></label><label>Height (m)<input id="domain-v" type="number" min="0.001" step="0.1" value="1"></label></div></section>' : '<section id="item-assignment"><h2>Material assignment</h2><label>Mesh<select id="mesh"><option value="">Choose a surface</option></select></label><div id="slot-assignment"><label>Material slot<select id="material-slot"><option>surface</option></select></label><label>Material source<select id="material-source"></select></label><button id="assign-material">Assign material</button></div><label class="button compact">Import material project<input id="open-material" type="file" accept=".json,.zip"></label></section>'}
      <section><h2>Inspect</h2><label>Channel or field<select id="inspection"><option value="final">Lit material</option><option value="base_color">Base color</option><option value="normal">Normal</option><option value="roughness">Roughness</option><option value="metalness">Metalness</option><option value="height">Height</option><option value="emissive">Emissive</option></select></label><div id="channels" class="channels"></div><pre id="metadata"></pre></section>
      <p class="studio-note">Project saves include source modules, presets and companions. Original scene files stay intact.</p>
    </aside>
  </main>`;
}
