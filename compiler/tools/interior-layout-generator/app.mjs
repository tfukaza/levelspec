import { parseAml } from "./aml.mjs";
import { presets } from "./demos.mjs";
import { bounds, distance, snap } from "./geometry.mjs";
import { generateLayout } from "./layout.mjs";
import { planSvg } from "./plan-svg.mjs";
import { themes } from "./themes.mjs";
import { roomTopology, scaleSite } from "./topology.mjs";

const $ = id => document.getElementById(id);
const panel = $("drawing"), sourceEditor = $("source-dialog"), aml = $("aml"), sourceError = $("source-error");
const state = { source: presets[0].source, input: parseAml(presets[0].source), selected: null, view: "plan", ceilings: {}, elevation: 0 };
let plan, scheduled;
const m = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
const dimension = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const count = (value, unit) => `${value} ${unit}${value === 1 ? "" : "s"}`;
const siteScale = () => Number($("scale").value) / 100;

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function chooseOptions(select, options, value) {
  select.replaceChildren(...options.map(([id, label]) => new Option(label, id, false, String(id) === String(value))));
}

function syncLevels() {
  const levels = [...new Set(state.input.floors.map(floor => floor.elevation))].sort((a, b) => a - b);
  if (!levels.includes(state.elevation)) state.elevation = levels[0];
  chooseOptions($("level"), levels.map(level => [level, `${level === 0 ? "Ground level" : `${m.format(level)} m elevation`}`]), state.elevation);
  $("level-field").hidden = levels.length <= 1;
}

function changeSource(text, id, reset = false) {
  const input = parseAml(text);
  const levels = new Set(input.floors.map(floor => floor.elevation));
  const elevation = levels.has(state.elevation) ? state.elevation : Math.min(...levels);
  // Check topology before replacing the last good editable source.
  const study = scaleSite(input, reset ? 1 : siteScale());
  for (const level of levels) roomTopology(study, level);
  Object.assign(state, { source: text, input, elevation, ceilings: {} });
  if (reset) {
    $("scale").value = "100";
    state.selected = null;
  }
  if (id) $("preset").value = id;
  syncLevels();
  update();
}

function download(data, type, file) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const anchor = node("a");
  anchor.href = url;
  anchor.download = file;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function addStat(parent, value, label) {
  const item = node("div", undefined, "stat");
  item.append(node("b", value), node("small", label));
  parent.append(item);
}

function furnitureSummary(inspector, room) {
  const ofKind = kind => room.furniture.filter(item => item.kind === kind);
  const pathLength = object => object.path.slice(1).reduce((total, point, i) => total + distance(object.path[i], point), 0);
  const metres = value => `${m.format(value)} m`;
  switch (room.theme) {
    case "sculpted-white": {
      const tables = ofKind("reception-table"), couches = ofKind("couch");
      addStat(inspector, count(tables.length, "table"), tables.length > 1 ? "Circular group" : "Reception seating");
      addStat(inspector, metres(couches.reduce((total, couch) => total + pathLength(couch), 0)), "Wall couches");
      break;
    }
    case "graphic-pop": {
      addStat(inspector, count(ofKind("chair").length, "chair"), "Lounge seating");
      const [display] = ofKind("display");
      if (display) addStat(inspector, metres(pathLength(display)), display.fullWall ? "Wall-to-wall shelf" : "Shelf in clear span");
      break;
    }
    case "blue-glass": {
      const [table] = ofKind("conference-table");
      const desk = ofKind("window-desk").length;
      if (desk) addStat(inspector, "1 seat", "Window desk");
      if (!table) return "This footprint cannot fit a conference table with a clear aisle.";
      const chairs = ofKind("chair").filter(chair => !chair.station);
      addStat(inspector, count(chairs.length, "seat"), "Conference table");
      addStat(inspector, `${dimension.format(table.length)} × ${dimension.format(table.width)} m`, "Table dimensions");
      break;
    }
    case "media-display-lounge": {
      const [console] = ofKind("media-console"), [bench] = ofKind("media-banquette"), [shelves] = ofKind("media-shelves");
      if (!console) return "This footprint leaves too little uninterrupted perimeter for a media run.";
      if (bench) addStat(inspector, count(bench.seats, "seat"), "Curved banquette");
      addStat(inspector, count(console.screens, "screen"), "Media console");
      if (shelves) addStat(inspector, metres(pathLength(shelves)), "Connected display");
      break;
    }
  }
}

function renderRoomControls() {
  const active = plan.rooms.find(r => r.id === state.selected);
  $("rooms").replaceChildren(...plan.rooms.map((room, i) => {
    const button = node("button", undefined, "room-button");
    button.type = "button";
    button.dataset.pickRoom = room.id;
    button.setAttribute("aria-pressed", String(room.id === state.selected));
    const label = node("span"), dot = node("span", undefined, "theme-dot");
    dot.style.setProperty("--room-color", themes[room.theme].color);
    label.append(node("strong", `R${String(i + 1).padStart(2, "0")} · ${themes[room.theme].name}`),
      node("small", `${m.format(room.area)} m² · ${count(room.floors.length, "floor area")}`));
    button.append(dot, label);
    return button;
  }));
  $("ceiling").disabled = !active;
  $("ceiling").value = active?.ceiling.choice ?? "auto";
  const inspector = $("inspector");
  inspector.replaceChildren();
  if (!active) {
    inspector.append(node("p", "The selected level has outdoor floors only.", "note"));
    return;
  }
  inspector.append(node("strong", `${themes[active.theme].name} · ${m.format(active.area)} m²`));
  addStat(inspector, active.floors.join(" + "), "Joined floor areas");
  const furnitureNote = furnitureSummary(inspector, active);
  addStat(inspector, active.ceiling.mode === "cove" ? "Continuous cove" : "LED bars", "Ceiling");
  const warnings = [];
  if (furnitureNote) warnings.push(furnitureNote);
  if (active.ceiling.fallback) warnings.push("The cove could not follow the entire perimeter at this size. LED bars were fitted.");
  if (active.ceilingConflict) warnings.push("Joined floors specify different ceilings. The first floor by ID supplies the default.");
  if (active.theme === "sculpted-white" && !active.lining) warnings.push("This footprint is too tight for the rounded reception lining.");
  if (active.approaches.some(approach => !approach.clear)) warnings.push("One or more openings lack a 1.10 m clear approach.");
  if (active.routes.some(route => !route.clear)) warnings.push("A 1.10 m sampled route could not connect every opening.");
  if (warnings.length) inspector.append(node("p", warnings.join(" "), "note"));
}

function unscale(p) {
  const floorPoints = state.input.floors.flatMap(floor => floor.points);
  const origin = bounds(floorPoints).min;
  const levelPoints = [...state.input.floors, ...state.input.walls]
    .filter(area => area.elevation === state.elevation).flatMap(area => area.points);
  return p.map((coordinate, axis) => {
    const value = origin[axis] + (coordinate - origin[axis]) / siteScale();
    const source = levelPoints.map(point => point[axis]).reduce((nearest, candidate) =>
      Math.abs(candidate - value) < Math.abs(nearest - value) ? candidate : nearest, Infinity);
    return Math.abs(source - value) <= .001 ? source : snap(value);
  });
}

function editableSeam(seam) {
  if (!seam.wall) return true;
  const wall = state.input.walls.find(wall => wall.id === seam.wall);
  if (wall?.points.length !== 2 || !wall.editable) return false;
  const [a, b] = [unscale(seam.a), unscale(seam.b)];
  return wall.points.some(p => distance(p, a) < .004) && wall.points.some(p => distance(p, b) < .004);
}

function toggleSeam(id) {
  const seam = plan?.seams.find(candidate => candidate.id === id);
  if (!seam?.mergeable || !editableSeam(seam)) return;
  const source = new DOMParser().parseFromString(state.source, "application/xml");
  if (seam.wall) {
    [...source.querySelectorAll("wall")].find(wall => wall.getAttribute("id") === seam.wall)?.remove();
  } else {
    const wall = source.createElement("wall");
    const known = new Set([...source.querySelectorAll("[id]")].map(el => el.getAttribute("id")));
    let index = 1;
    while (known.has(`study-partition-${index}`)) index++;
    wall.setAttribute("id", `study-partition-${index}`);
    wall.setAttribute("points", [unscale(seam.a), unscale(seam.b)].map(p => p.join(" ")).join("; "));
    if (state.elevation) wall.setAttribute("elevation", state.elevation);
    source.documentElement.append(source.createTextNode("  "), wall, source.createTextNode("\n"));
  }
  changeSource(new XMLSerializer().serializeToString(source), $("preset").value);
}

function renderSeams() {
  const visible = $("source-seams").checked;
  $("seam-section").hidden = !visible;
  if (!visible) return;
  const editable = plan.seams.filter(seam => seam.mergeable && editableSeam(seam));
  $("seam-controls").replaceChildren(...editable.map(seam => {
    const row = node("div", undefined, "seam-row");
    const button = node("button", seam.wall ? "Remove wall" : "Add wall");
    button.type = "button";
    button.dataset.editSeam = seam.id;
    button.setAttribute("aria-label", `${button.textContent} between ${seam.floors.join(" and ")}`);
    row.append(node("span", seam.floors.join(" / ")), button);
    return row;
  }));
  if (!editable.length) $("seam-controls").append(node("p", "There are no editable shared edges at this level.", "note"));
}

function render() {
  if (!plan) return;
  const showSeams = $("source-seams").checked, clearances = $("clearances").checked;
  const editable = showSeams ? new Set(plan.seams.filter(seam => seam.mergeable && editableSeam(seam)).map(seam => seam.id)) : new Set();
  panel.innerHTML = planSvg(plan, { view: state.view, showSeams, clearances, selected: state.selected, editable });
  $("plan-view").setAttribute("aria-pressed", String(state.view === "plan"));
  $("ceiling-view").setAttribute("aria-pressed", String(state.view === "ceiling"));
  const activeThemes = new Set(plan.rooms.map(room => room.theme));
  $("tables-field").hidden = !activeThemes.has("sculpted-white");
  $("chairs-field").hidden = !activeThemes.has("graphic-pop");
  $("furniture-controls").hidden = $("tables-field").hidden && $("chairs-field").hidden;
  const entries = state.view === "plan"
    ? [...activeThemes].map(id => [themes[id].floor, themes[id].name])
    : [["#dfac57", "Continuous cove"], ["#7a9f91", "LED bars"]];
  if (state.view === "plan" && plan.floors.some(floor => !floor.indoors)) entries.push(["#deded0", "Exterior floor"]);
  if (plan.rooms.some(room => room.gates.some(gate => gate.kind === "window"))) entries.push(["#9cc7d0", "Window"]);
  if (showSeams) entries.push(["#a7bfca", "Source seam"]);
  if (clearances && state.view === "plan") entries.push(["#a9c6af", "Reserved aisle"]);
  $("legend").replaceChildren(...entries.map(([color, name]) => {
    const item = node("span"), swatch = node("i");
    swatch.style.setProperty("--sample", color);
    swatch.setAttribute("aria-hidden", "true");
    item.append(swatch, name);
    return item;
  }));
  const status = [count(plan.rooms.length, "room"), count(plan.floors.filter(floor => floor.indoors).length, "indoor floor area")];
  $("status").textContent = status.join(" · ");
  $("source-warnings").textContent = plan.warnings.join(" ");
  $("source-warnings").hidden = !plan.warnings.length;
  renderRoomControls();
  renderSeams();
}

function update() {
  $("scale-value").value = `${$("scale").value}%`;
  $("table-value").value = $("tables").value;
  $("chair-value").value = $("chairs").value;
  try {
    plan = generateLayout(state.input, {
      scale: siteScale(), elevation: state.elevation, tableLimit: Number($("tables").value),
      loungeSeats: Number($("chairs").value), ceilings: state.ceilings[state.elevation],
    });
    if (!plan.rooms.some(room => room.id === state.selected)) state.selected = plan.rooms[0]?.id;
    $("download-svg").disabled = $("download-json").disabled = false;
    render();
  } catch (error) {
    plan = null;
    panel.replaceChildren(node("p", error.message, "empty"));
    $("download-svg").disabled = $("download-json").disabled = true;
    $("status").textContent = "Adjust the footprint or AML to resume.";
  }
}

function selectRoom(id) {
  if (!plan) return;
  state.selected = id;
  render();
}
function pick(event) {
  const seam = event.target.closest("[data-seam],[data-edit-seam]");
  if (seam) return toggleSeam(seam.dataset.seam ?? seam.dataset.editSeam);
  const room = event.target.closest("[data-room],[data-pick-room]");
  if (room) selectRoom(room.dataset.room ?? room.dataset.pickRoom);
}
function applySource() {
  try {
    changeSource(aml.value, "custom", true);
    sourceError.hidden = true;
    sourceEditor.close();
  } catch (error) {
    sourceError.textContent = error.message;
    sourceError.hidden = false;
  }
}

chooseOptions($("preset"), [...presets.map(preset => [preset.id, preset.name]), ["custom", "Imported AML"]], presets[0].id);
$("preset").addEventListener("change", event => {
  const preset = presets.find(p => p.id === event.target.value);
  if (preset) changeSource(preset.source, preset.id, true);
  else { aml.value = state.source; sourceError.hidden = true; sourceEditor.showModal(); }
});
$("level").addEventListener("change", event => { state.elevation = Number(event.target.value); state.selected = null; update(); });
for (const id of ["scale", "tables", "chairs"]) $(id).addEventListener("input", () => {
  cancelAnimationFrame(scheduled);
  scheduled = requestAnimationFrame(update);
});
for (const id of ["source-seams", "clearances"]) $(id).addEventListener("change", render);
for (const view of ["plan", "ceiling"]) $(`${view}-view`).addEventListener("click", () => { state.view = view; render(); });
for (const id of ["rooms", "seam-controls", "drawing"]) $(id).addEventListener("click", pick);
panel.addEventListener("keydown", event => {
  if (["Enter", " "].includes(event.key) && event.target.closest("[data-seam],[data-room]")) {
    event.preventDefault();
    pick(event);
  }
});
$("ceiling").addEventListener("change", event => {
  const room = plan?.rooms.find(r => r.id === state.selected);
  if (!room) return;
  state.ceilings[state.elevation] ??= {};
  state.ceilings[state.elevation][room.id] = event.target.value;
  state.view = "ceiling";
  update();
});
$("edit-source").addEventListener("click", () => { aml.value = state.source; sourceError.hidden = true; sourceEditor.showModal(); });
$("apply-source").addEventListener("click", applySource);
$("import-file").addEventListener("change", async event => {
  const file = event.target.files[0];
  if (file) { aml.value = await file.text(); applySource(); }
  event.target.value = "";
});
$("download-svg").addEventListener("click", () => download(panel.querySelector("svg").outerHTML, "image/svg+xml", `interior-${state.view}.svg`));
$("download-json").addEventListener("click", () => download(JSON.stringify(plan, null, 2) + "\n", "application/json", "interior-layout.json"));
syncLevels();
update();
