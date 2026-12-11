import { blueprintMetrics, pixelsPerMeter, renderBlueprint } from "./blueprint.mjs";
import { demos } from "./demos.mjs";
import { polyline } from "./geometry.mjs";
import { generateLayout, themes } from "./layout.mjs";
import { parseOutline } from "./svg-input.mjs";
import { readParcelSites } from "./parcel-input.mjs";
import { plazaAml } from "./aml-output.mjs";

const get = (id) => document.getElementById(id);
const canvas = get("canvas");
const sizeInput = get("size");
const widthInput = get("path-width");
const seedInput = get("seed");
const demoSelect = get("demo");
const themeSelect = get("theme");
const circulationSelect = get("circulation");
const roadShape = get("road-shape");
const roadLayout = get("road-layout");
const surfaceMaterial = get("surface-material");
const plotShape = get("plot-shape");
const scaleSelect = get("drawing-scale");
scaleSelect.querySelector('[value="metric"]').textContent = `Fixed · ${pixelsPerMeter} px/m`;
let preferredScale;
scaleSelect.addEventListener("change", () => {
  preferredScale = scaleSelect.value;
  canvas.dataset.scale = preferredScale;
});
const downloadButtons = [get("download-json"), get("download-svg"), get("download-aml")];
const gateControls = [...document.querySelectorAll("[data-gate]")];
const format = (number) => number.toLocaleString(undefined, { maximumFractionDigits: 1 });
let site;
let entranceFractions;
let movingEntrance;
let viewScale = 60;
let layout;
let svgMarkup;
let importRevision = 0;
let followsThemeWidth;
let parcelSites = new Map();

function notice(message = "", error = false) {
  const status = get("notice");
  status.hidden = !message;
  status.textContent = message;
  status.dataset.error = String(error);
}

function redraw() {
  const longestSide = sizeInput.valueAsNumber;
  const pathWidth = widthInput.valueAsNumber;
  const validSize = longestSide >= 10 && longestSide <= 200;
  if (validSize) viewScale = longestSide;
  const scale = ([x, y]) => [x * viewScale, y * viewScale];
  const boundary = site.boundary.map(scale);
  const open = circulationSelect.value === "open";
  get("yard-program-field").hidden = open || themeSelect.value !== "industrial-yard";
  get("road-layout-field").hidden = open || themeSelect.value !== "industrial-yard";
  get("road-shape-field").hidden = open;
  const density = get("density");
  const bareFloor = density.querySelector('[value="none"]');
  bareFloor.disabled = bareFloor.hidden = !open;
  if (!open && density.value === "none") density.value = "standard";
  get("entrance-settings").parentElement.hidden = open;
  get("path-width-field").hidden = open;
  const entrances = open ? [] : entranceFractions.map((fraction) => fraction === null ? null
    : scale(site.perimeter.at(fraction * site.perimeter.length).point));
  const missing = entrances.findIndex((gate) => gate === null);
  layout = null;
  let message = "";
  let error = false;
  if (!validSize) {
    message = "Set the longest side to 10–200 m.";
    error = true;
  } else if (missing >= 0) {
    message = `Choose entrance ${"AB"[missing]} on the site outline.`;
  } else {
    try {
      layout = generateLayout({
        boundary, entrances, theme: themeSelect.value, seed: seedInput.valueAsNumber,
        longestSide, pathWidth, density: density.value, metricKit: site.metricKit,
        circulation: circulationSelect.value, yardProgram: get("yard-program").value, floorPattern: get("floor-pattern").value,
        roadShape: roadShape.value, courtMode: roadLayout.value, surfaceMaterial: surfaceMaterial.value, plotShape: plotShape.value,
        pavingFrame: site.pavingFrame,
      });
      if (site.parcel) layout.parcel = site.parcel;
      const notes = [];
      if (layout.parameters.courtMode && layout.parameters.courtMode !== "none" && !layout.route.court)
        notes.push("The through lane fits. The selected truck court needs more straight frontage or vehicle clearance.");
      if (layout.regions.some(r => r.serviceClass === "forklift-transfer"))
        notes.push("This parcel fits a compact forklift transfer apron.");
      if (layout.route && roadShape.value !== layout.route.fittedStyle)
        notes.push("This entrance pair fits the direct connection at the selected width.");
      if (plotShape.value !== "site" && !layout.regions.some(region => region.plotShape))
        notes.push("There is no clearance for an additional plot at this size.");
      message = notes.join(" ");
    } catch (reason) {
      message = reason.message;
      error = true;
    }
  }
  notice(message, error);
  svgMarkup = renderBlueprint({ name: site.name, boundary, entrances, layout });
  canvas.innerHTML = svgMarkup;
  get("site-name").textContent = site.name;
  get("site-note").textContent = site.note ?? "";
  const metrics = blueprintMetrics({ boundary, layout });
  get("dimensions").textContent = `${format(metrics.width)} × ${format(metrics.height)} m`;
  get("site-area").textContent = `${format(metrics.area)} m²`;
  get("route-length").textContent = open ? "Open floor" : metrics.route === null ? "—" : `${format(metrics.route)} m`;
  get("prop-count").textContent = metrics.props === null ? "—" : format(metrics.props);
  downloadButtons.forEach((button) => { button.disabled = !layout; });
  updateGates();
}

function updateGates() {
  canvas.dataset.picking = String(movingEntrance !== null);
  for (const [index, control] of gateControls.entries()) {
    control.querySelector("button").setAttribute("aria-pressed", String(index === movingEntrance));
    const slider = control.querySelector("input");
    const fraction = entranceFractions[index];
    slider.value = String(Math.floor((fraction ?? 0) * 1000) % 1000);
    slider.setAttribute("aria-valuetext", fraction === null ? "Unplaced" : `${Math.round(fraction * 100)}% around boundary`);
  }
  get("gate-hint").textContent = movingEntrance === null ? "Select an entrance to move it on the plan."
    : `Click near the site edge to set entrance ${"AB"[movingEntrance]}.`;
  const instruction = get("drawing-hint");
  instruction.hidden = movingEntrance === null || entranceFractions.includes(null);
  instruction.textContent = get("gate-hint").textContent;
}

function useSite({ name, note, source, gates, outline, parcel, pavingFrame, longestSide = 60, pathWidth, metricKit, circulation = "crossing", yardProgram = "logistics",
  roadShape: alignment = "direct", courtMode = "none", surfaceMaterial: material = "site", plotShape: plots = "site", floorPattern }) {
  const { boundary, toLocal } = outline ? {boundary: outline} : parseOutline(source);
  const perimeter = polyline([...boundary, boundary[0]]);
  const fractions = gates?.map((point) => perimeter.nearest(toLocal(point)).along / perimeter.length) ?? [null, null];
  site = { name, note, boundary, perimeter, metricKit, parcel, pavingFrame };
  sizeInput.readOnly = Boolean(parcel);
  scaleSelect.value = preferredScale ?? (metricKit ? "metric" : "fit");
  canvas.dataset.scale = scaleSelect.value;
  entranceFractions = fractions;
  circulationSelect.value = circulation;
  get("yard-program").value = yardProgram;
  roadShape.value = alignment;
  roadLayout.value = courtMode;
  surfaceMaterial.value = material;
  plotShape.value = plots;
  if (floorPattern) get("floor-pattern").value = floorPattern;
  movingEntrance = gates || circulation === "open" ? null : 0;
  sizeInput.value = longestSide;
  followsThemeWidth = pathWidth === undefined;
  widthInput.value = pathWidth ?? themes[themeSelect.value].pathWidth;
  redraw();
}

function changeEntrance(index, fraction) {
  entranceFractions[index] = fraction % 1;
  const remaining = entranceFractions.findIndex((value) => value === null);
  movingEntrance = remaining < 0 ? null : remaining;
  redraw();
}

for (const [id, theme] of Object.entries(themes)) themeSelect.add(new Option(theme.label, id));
const general = document.createElement("optgroup");
general.label = "Demo sites";
const stoa = document.createElement("optgroup");
stoa.label = "Stoa map studies";
for (const [id, demo] of Object.entries(demos)) {
  (demo.metricKit === "stoa" ? stoa : general).append(new Option(demo.name, id));
}
demoSelect.append(general, stoa);
demoSelect.value = "truck-terminal";
themeSelect.value = "industrial-yard";

demoSelect.addEventListener("change", () => {
  if (demoSelect.selectedOptions[0]?.parentElement.id === "imported-parcels") {
    importRevision++;
    useSite(parcelSites.get(demoSelect.value.slice("parcel:".length)));
    return;
  }
  if (!Object.hasOwn(demos, demoSelect.value)) return;
  importRevision++;
  useSite(demos[demoSelect.value]);
});
get("outline-file").addEventListener("change", async (event) => {
  const entry = event.target;
  const [file] = entry.files;
  if (!file) return;
  entry.value = "";
  const revision = ++importRevision;
  try {
    if (file.size > 256 * 1024) throw new Error("The import must fit in 256 KiB.");
    const source = await file.text();
    if (revision !== importRevision) return;
    if (/\.json$/i.test(file.name)) {
      const sites = readParcelSites(source);
      const group = document.createElement("optgroup");
      group.id = "imported-parcels";
      group.label = file.name;
      for (const id of sites.keys()) group.append(new Option(id, "parcel:" + id));
      const first = sites.values().next().value;
      useSite(first);
      get("imported-parcels")?.remove();
      parcelSites = sites;
      demoSelect.append(group);
      demoSelect.value = group.firstElementChild.value;
      return;
    }
    useSite({ name: file.name, note: "Imported SVG outline", source, circulation: circulationSelect.value,
      roadShape: roadShape.value, courtMode: roadLayout.value, surfaceMaterial: surfaceMaterial.value, plotShape: plotShape.value,
      yardProgram: get("yard-program").value });
    let imported = demoSelect.querySelector('option[value="imported"]');
    if (!imported) {
      imported = new Option("Imported SVG", "imported");
      imported.disabled = true;
      demoSelect.add(imported);
    }
    demoSelect.value = "imported";
    get("site-name").scrollIntoView({ block: "nearest" });
  } catch (error) {
    if (revision === importRevision) notice(error.message, true);
  }
});

themeSelect.addEventListener("change", () => {
  if (followsThemeWidth) widthInput.value = themes[themeSelect.value].pathWidth;
  redraw();
});
circulationSelect.addEventListener("change", () => {
  const missing = entranceFractions.indexOf(null);
  movingEntrance = circulationSelect.value === "open" || missing < 0 ? null : missing;
  redraw();
});
for (const control of [sizeInput, seedInput, get("density"), get("yard-program"), get("floor-pattern"), roadShape, roadLayout, surfaceMaterial, plotShape])
  control.addEventListener("change", redraw);
widthInput.addEventListener("change", () => {
  followsThemeWidth = false;
  redraw();
});

get("shuffle").addEventListener("click", () => {
  seedInput.value = String(crypto.getRandomValues(new Uint32Array(1))[0]);
  redraw();
});
for (const [index, control] of gateControls.entries()) {
  control.querySelector("button").addEventListener("click", () => {
    movingEntrance = movingEntrance === index ? null : index;
    updateGates();
    if (movingEntrance !== null) get("site-name").scrollIntoView({ block: "nearest" });
  });
  control.querySelector("input").addEventListener("input", (event) => changeEntrance(index, Number(event.target.value) / 1000));
}
canvas.addEventListener("click", (event) => {
  if (movingEntrance === null) return;
  const svg = get("blueprint");
  const matrix = svg.getScreenCTM();
  if (!matrix) return;
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
  const hit = site.perimeter.nearest([point.x / viewScale, -point.y / viewScale]);
  if (hit.distance * viewScale * Math.hypot(matrix.a, matrix.b) > 24) return;
  changeEntrance(movingEntrance, hit.along / site.perimeter.length);
});

function download(extension, type, data) {
  if (!layout) return;
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement("a");
  link.href = url;
  const stem = site.name.toLowerCase().replace(/\.svg$/i, "").replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "").slice(0, 65);
  const mode = layout.parameters.circulation === "open" ? "-open" : "";
  const program = layout.parameters.yardProgram;
  const variant = program && program !== "logistics" ? `-${program}` : "";
  const court = layout.route?.court ? "-" + layout.parameters.courtMode : "";
  const finish = [layout.parameters.surfaceMaterial, layout.parameters.roadShape, layout.parameters.plotShape]
    .filter(key => key && !["site", "direct"].includes(key)).map(key => "-" + key).join("");
  link.download = `${stem || "site"}-${layout.theme}${mode}${variant}${court}${finish}-${layout.seed}.${extension}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
get("download-json").addEventListener("click", () => download("json", "application/json", JSON.stringify(layout, null, 2) + "\n"));
get("download-svg").addEventListener("click", () => download("svg", "image/svg+xml", svgMarkup + "\n"));
get("download-aml").addEventListener("click", () => download("aml", "application/xml", plazaAml(layout)));

const initial = new URLSearchParams(location.search);
const initialSite = initial.get("site");
const initialTheme = initial.get("theme");
if (Object.hasOwn(demos, initialSite)) demoSelect.value = initialSite;
if (Object.hasOwn(themes, initialTheme)) themeSelect.value = initialTheme;
const initialSettings = { ...demos[demoSelect.value] };
for (const [param, field, control] of [
  ["road", "roadShape", roadShape], ["material", "surfaceMaterial", surfaceMaterial], ["plots", "plotShape", plotShape],
  ["court", "courtMode", roadLayout],
  ["floor", "floorPattern", get("floor-pattern")], ["yard", "yardProgram", get("yard-program")], ["circulation", "circulation", circulationSelect],
]) {
  const value = initial.get(param);
  if ([...control.options].some(option => option.value === value)) initialSettings[field] = value;
}
useSite(initialSettings);
