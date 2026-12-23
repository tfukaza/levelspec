import * as THREE from "three";
import { hexFromLinear, linearFromHex } from "#render-engine";
import type { RustScene } from "../browser/renderer/scene.ts";
import { arcPoint, buildingDimensionFits, centeredDoorway, finishes, initialPlan, markerLabels, maxBuildingSeed,
  officeStyles, printLevelPlan, proceduralKit, proceduralKits, proceduralOutline, propAssets, rounded, runLength,
  readWaterOutline, shellLabels, waterScalars, waterColors, type Arc, type Finish, type LevelPlan, type Marker, type Pad, type Parcel, type PathSegment,
  type Platform, type Point, type Point3, type ProceduralPlacement, type Prop, type Run, type RunKind,
  type WallOpening, type WaterFinish, type WaterOutline } from "./level-plan-source.ts";
import { readBuilderDocument } from "./level-builder-document.ts";
import { levelInspector } from "./level-builder-inspector.ts";
import { levelBuildingEditor } from "./level-building-editor.ts";
import { connectWaypoints, planDistance, previewPath } from "./level-plan-path.ts";
import { RoadControls, roadControlsMarkup, type RoadFinish } from "./level-plan-road.ts";
import { lightControls, type CeilingLight } from "./level-plan-light.ts";
import { plantAssets, type Plant } from "./level-plan-plants.ts";
import { assetParameters, companionParameters, PropParameterControls } from "./level-plan-props.ts";
import { isItemRoute, maxRouteNodes } from "./studio/route-parameter.ts";
import { mobileReview } from "./mobile-review.ts";
import "./level-plan.css";

type Tool = "orbit" | "rectangle" | "circle" | "snip" | "platform" | "marker" | "prop" | "plant" | "light" | "spiral" | "cutout" | "opening" | "water" | RunKind | Parcel["kind"];
const finishOptions = Object.entries(finishes).map(([id, { label }]) => `<option value="${id}">${label}</option>`).join("");
const materialOptions = '<option value="">Concrete</option>' + finishOptions;
const waterColorNames = Object.keys(waterColors) as (keyof typeof waterColors)[];
const waterControls = (Object.keys(waterScalars) as (keyof typeof waterScalars)[]).map(name => [name, waterScalars[name]] as const);

function appendRuns(runs: readonly Run[], ...additions: Run[]): Run[] {
  const last = runs.at(-1)?.serial ?? runs.length;
  return [...runs, ...additions.map((run, index) => ({ ...run, serial: last + index + 1 }))];
}

function padFrom(tool: "rectangle" | "circle", start: Point, end: Point): Pad {
  const [dx, dy] = [end[0] - start[0], end[1] - start[1]];
  if (tool === "circle") return { kind: "circle", x: start[0], y: start[1], radius: rounded(Math.hypot(dx, dy)) };
  return { kind: "rectangle", x: Math.min(start[0], end[0]), y: Math.min(start[1], end[1]), width: rounded(Math.abs(dx)), depth: rounded(Math.abs(dy)) };
}

function outline(pad: Pad): Point[] {
  if (pad.kind === "circle") {
    return Array.from({ length: 49 }, (_, i) => {
      const angle = i * Math.PI / 24;
      return [pad.x + Math.cos(angle) * pad.radius, pad.y + Math.sin(angle) * pad.radius];
    });
  }
  const { x, y, width, depth } = pad;
  return [[x, y], [x + width, y], [x + width, y + depth], [x, y + depth], [x, y]];
}

function anchors(pad: Pad): Point[] {
  const { x, y } = pad;
  return pad.kind === "circle"
    ? [[x + pad.radius, y], [x - pad.radius, y], [x, y + pad.radius], [x, y - pad.radius]]
    : [[x, y], [x + pad.width, y], [x, y + pad.depth], [x + pad.width, y + pad.depth]];
}

function edgePoint(pad: Pad, [x, y]: Point): Point {
  if (pad.kind === "circle") {
    const angle = Math.atan2(y - pad.y, x - pad.x);
    return [pad.x + Math.cos(angle) * pad.radius, pad.y + Math.sin(angle) * pad.radius];
  }
  const points = outline(pad);
  return points.slice(1).map(([bx, by], i): Point => {
    const [ax, ay] = points[i];
    return ax === bx ? [ax, THREE.MathUtils.clamp(y, Math.min(ay, by), Math.max(ay, by))]
      : [THREE.MathUtils.clamp(x, Math.min(ax, bx), Math.max(ax, bx)), ay];
  }).reduce((a, b) => Math.hypot(a[0] - x, a[1] - y) <= Math.hypot(b[0] - x, b[1] - y) ? a : b);
}

function projectEdge([x, y]: Point, [ax, ay]: Point, [bx, by]: Point): Point {
  const dx = bx - ax, dy = by - ay;
  const station = THREE.MathUtils.clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return [ax + station * dx, ay + station * dy];
}

function isRun(tool: Tool): tool is RunKind {
  return tool === "wall" || tool === "ramp" || tool === "stairs" || tool === "bridge";
}

function isParcel(tool: Tool): tool is Parcel["kind"] {
  return isDeck(tool) || tool === "plaza" || tool === "building";
}

function isDeck(tool: Tool): tool is "slab" | "roof" {
  return tool === "slab" || tool === "roof";
}

function insideLoop([x, y]: Point, loop: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [ax, ay] = loop[i];
    const [bx, by] = loop[j];
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside;
  }
  return inside;
}

function loopsContact(first: readonly Point[], second: readonly Point[]): boolean {
  const side = ([ax, ay]: Point, [bx, by]: Point, [x, y]: Point) =>
    Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax));
  return first.some((a, i) => {
    const b = first[(i + 1) % first.length];
    return second.some((c, j) => {
      const d = second[(j + 1) % second.length];
      const separate = ([0, 1] as const).some(axis =>
        Math.max(a[axis], b[axis]) < Math.min(c[axis], d[axis]) ||
        Math.max(c[axis], d[axis]) < Math.min(a[axis], b[axis]));
      return !separate && side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0;
    });
  });
}

function runOutline(run: Run): Point3[] {
  const [ax, ay, az] = run.start;
  const [bx, by, bz] = run.end;
  const length = Math.hypot(bx - ax, by - ay);
  const arc = run.arc;
  if (arc) {
    const edge = (radius: number, reverse: boolean) => Array.from({ length: 24 }, (_, index): Point3 => {
      const station = reverse ? 1 - index / 23 : index / 23;
      return [...arcPoint({ ...arc, radius }, station), THREE.MathUtils.lerp(az, bz, station)];
    });
    const points = [...edge(arc.radius + run.width / 2, false), ...edge(arc.radius - run.width / 2, true)];
    points.push(points[0]);
    const height = run.height;
    return height === undefined ? points : [...points, ...points.map(([x, y, z]): Point3 => [x, y, z + height])];
  }
  if (!length) return [];
  if (run.kind === "wall") {
    const height = run.height ?? 0;
    return [run.start, [ax, ay, az + height], [bx, by, bz + height], run.end, run.start];
  }
  const ox = (ay - by) * run.width / (2 * length);
  const oy = (bx - ax) * run.width / (2 * length);
  return [[ax + ox, ay + oy, az], [bx + ox, by + oy, bz], [bx - ox, by - oy, bz], [ax - ox, ay - oy, az], [ax + ox, ay + oy, az]];
}

function placementOutline([x, y, z]: Point3, yaw: number, patch?: Point): Point3[] {
  const angle = THREE.MathUtils.degToRad(yaw);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  if (!patch) return [[x, y, z], [x + cos, y + sin, z]];
  const [width, depth] = patch;
  if (!(width > 0 && depth > 0)) return [];
  return outline({ kind: "rectangle", x: -width / 2, y: -depth / 2, width, depth })
    .map(([dx, dy]) => [x + dx * cos - dy * sin, y + dx * sin + dy * cos, z]);
}

function finishArea(a: Point, b: Point, pads: readonly Pad[]): Point[] {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const reach = Math.max(length, ...pads.flatMap(outline).map(([x, y]) => Math.hypot(x - a[0], y - a[1]))) + 1;
  const dx = (b[0] - a[0]) / length * reach;
  const dy = (b[1] - a[1]) / length * reach;
  const from: Point = [a[0] - dx, a[1] - dy];
  const to: Point = [b[0] + dx, b[1] + dy];
  return [from, to, [to[0] + dy, to[1] - dx], [from[0] + dy, from[1] - dx]]
    .map(([x, y]) => [rounded(x), rounded(y)]);
}

export function mountLevelPlan(source: HTMLTextAreaElement, viewport: HTMLElement, scene: RustScene) {
  document.body.classList.add("level-builder");
  const pane = document.createElement("section");
  pane.className = "level-plan";
  pane.innerHTML = `
    <div class="level-plan-tools" aria-label="Build tools">
      <button type="button" data-tool="orbit">Orbit</button>
      <button type="button" data-tool="rectangle">Rectangle</button>
      <button type="button" data-tool="circle">Circle</button>
      <button type="button" data-tool="platform">Platform</button>
      <button type="button" data-tool="slab">Floor</button>
      <button type="button" data-tool="roof">Roof</button>
      <button type="button" data-tool="water">Water</button>
      <button type="button" data-tool="cutout">Cutout</button>
      <button type="button" data-tool="plaza">Plaza</button>
      <button type="button" data-tool="building">Building</button>
      <button type="button" data-tool="wall">Wall</button>
      <button type="button" data-tool="opening">Opening</button>
      <button type="button" data-tool="ramp">Path / Ramp</button>
      <button type="button" data-tool="stairs">Stairs</button>
      <button type="button" data-tool="spiral">Spiral</button>
      <button type="button" data-tool="bridge">Bridge</button>
      <button type="button" data-tool="prop">Prop</button>
      <button type="button" data-tool="plant">Plant</button>
      <button type="button" data-tool="light">Light</button>
      <button type="button" data-tool="marker">Marker</button>
      <button type="button" data-tool="snip">Snip</button>
      <button type="button" data-action="undo">Undo</button>
      <button type="button" data-action="redo">Redo</button>
      <button type="button" data-action="blank">Clear sketch</button>
      <button type="button" data-action="aml" aria-controls="aml">Show AML</button>
    </div>
    <div class="level-plan-options">
      <label>Grid <select aria-label="Grid spacing"><option value="1">1 m</option><option value=".25">0.25 m</option><option value="0">Free</option></select></label>
      <label>Preview <select aria-label="Preview materials"><option value="draft">Draft</option><option value="automatic">Automatic</option><option value="finished">Finished</option></select></label>
      <span data-options="snip"><label>Finish <select aria-label="Snip finish">${finishOptions}</select></label>
      <button type="button" data-action="clear">Clear finish</button></span>
      <span data-options="platform"><label>Elevation <input data-value="platform-z" type="number" value="1" step=".25"> m</label></span>
      <span data-options="marker"><label>Elevation <input data-value="marker-z" type="number" value="0" step=".25"> m</label>
      <label>Kind <select data-value="marker-kind"></select></label>
      <label data-saved-marker>Marker <select aria-label="Saved marker"></select></label>
      <label data-route-option>From <select aria-label="Route start"></select></label>
      <label data-route-option>To <select aria-label="Route end"></select></label>
      <button type="button" data-action="add-route" data-route-option>Add route</button></span>
      <span data-options="prop"><label data-saved-prop>Prop <select aria-label="Saved prop"></select></label>
      <button type="button" data-action="remove-prop" hidden>Remove prop</button>
      <label>Asset <select aria-label="Prop asset"></select></label>
      <label data-prop-route-mode hidden>Placement <select aria-label="Prop placement"><option value="route">Draw route</option><option value="item">Place item</option></select></label>
      <button type="button" data-action="remove-prop-node" hidden>Remove last node</button>
      <button type="button" data-action="finish-prop-route" hidden>Finish route</button>
      <label>Elevation <input data-value="prop-z" type="number" value="0" step=".25"> m</label>
      <label>Yaw <input data-value="prop-yaw" type="number" value="0" step="15"> °</label>
      <label>Pitch <input data-value="prop-pitch" type="number" value="0" step="15"> °</label>
      <label>Scale <input data-value="prop-scale" type="number" value="1" min=".01" step=".05"></label>
      <label>Light receiver <select aria-label="Prop light receiver">
        <option value="">Asset default</option><option value="surface">Surface lightmap</option><option value="probes">Probes</option>
      </select></label>
      <label><input type="checkbox" data-value="prop-dedicated-lightmap">Dedicated lightmap</label>
      <label>Lightmap texels per meter <input data-value="prop-lightmap-density" type="number" min="1" max="1024" step="any" placeholder="Scene density" disabled></label>
      <details class="level-plan-prop-controls"><summary>Asset settings</summary><div></div></details></span>
      <span data-options="plant"><label data-saved-plant>Plant <select aria-label="Saved plant"></select></label>
      <label>Species <select aria-label="Plant asset"></select></label>
      <label>Elevation <input data-value="plant-z" type="number" value="0" step=".25"> m</label>
      <label>Yaw <input data-value="plant-yaw" type="number" value="0" step="15"> °</label>
      <label data-plant-patch>Width <input data-value="plant-width" type="number" value="2" min=".001" step=".25"> m</label>
      <label data-plant-patch>Depth <input data-value="plant-depth" type="number" value="2" min=".001" step=".25"> m</label>
      <label data-plant-axis>Scale X <input data-value="plant-scale-x" type="number" value="1" min=".001" step=".05"></label>
      <label data-plant-axis>Scale Y <input data-value="plant-scale-y" type="number" value="1" min=".001" step=".05"></label>
      <label data-plant-axis>Scale Z <input data-value="plant-scale-z" type="number" value="1" min=".001" step=".05"></label></span>
      ${lightControls}
      <span data-options="parcel"><label>Elevation <input data-value="parcel-z" type="number" value="0" step=".25"> m</label>
      <label data-deck-option>Thickness <input data-value="deck-thickness" type="number" value=".25" min=".01" step=".01"> m</label>
      <label data-deck-option>Finish <select aria-label="Deck finish">${materialOptions}</select></label>
      <label data-deck-option><input data-value="deck-visual" type="checkbox"> Visual only</label>
      <span data-saved-decks><label>Surface <select aria-label="Saved deck"></select></label>
      <button type="button" data-action="apply-deck-finish" hidden>Apply deck finish</button>
      <button type="button" data-action="toggle-deck-surface" hidden>Hide deck surface</button></span>
      <label data-parcel="plaza">Program <select data-value="program"><option value="industrial">Industrial</option><option value="garden">Garden</option></select></label>
      <label data-parcel="plaza">Furnishings <select data-value="density"><option value="none">Clear</option><option value="sparse">Sparse</option><option value="standard">Standard</option><option value="dense">Dense</option></select></label>
      <button type="button" data-action="apply-plaza-furnishings" hidden>Apply furnishings</button>
      <button type="button" data-action="plaza-lab" hidden>Study outline in Plaza Lab ↗</button>
      <label data-parcel="plaza">Use <select data-value="plaza-use"><option value="">Auto</option><option value="plaza">Plaza</option><option value="pedestrian">Pedestrian</option><option value="road">Road</option><option value="indoor">Indoor</option></select></label>
      <label data-parcel="plaza" data-exterior-paving>Paving <select data-value="plaza-paving"><option value="">Default</option><option value="quay-stripe">Quay stripe</option></select></label>
      <label data-indoor-finish>Finish <select aria-label="Indoor finish">${materialOptions}</select></label>
      <button type="button" data-action="apply-indoor" hidden>Apply indoor finish</button>
      <label data-parcel="plaza">Thickness <input data-value="plaza-thickness" type="number" value=".2" min=".001" step=".01"> m</label>
      <label data-parcel="plaza"><input data-value="plaza-visual" type="checkbox"> Visual only</label>
      ${roadControlsMarkup}
      <details data-parcel="plaza" data-paving-datum><summary>Paving alignment</summary>
        <label>Origin X <input data-value="paving-x" type="number" step=".001" value="0"> m</label>
        <label>Origin Y <input data-value="paving-y" type="number" step=".001" value="0"> m</label>
        <label>Angle <input data-value="paving-angle" type="number" step=".1" placeholder="Auto"> °</label>
      </details>
      <label data-parcel="building">Kit <select data-value="building-kit"><option value="default">Scene default</option><option value="industrial">Industrial office</option>
        ${Object.entries(proceduralKits).map(([id, kit]) => `<option value="${id}">${kit.label}</option>`).join("")}</select></label>
      <label data-parcel="building" data-polygon-building>Storeys <input data-value="floors" type="number" value="2" min="1" step="1"></label>
      <label data-parcel="building" data-polygon-building>Height <input data-value="building-height" type="number" min=".1" step=".1" placeholder="Auto"> m</label>
      <label data-parcel="building" data-polygon-building>Facade <select aria-label="Office facade"><option value="">Default</option></select></label>
      <label data-parcel="building" data-polygon-building>Front edge <select aria-label="Building front edge"><option value="">Auto</option></select></label>
      <label data-parcel="building" data-polygon-building>Entrance <select aria-label="Building entrance"><option value="">Auto</option><option value="closed">Closed</option></select></label>
      <label data-parcel="building" data-polygon-building>Seed <input data-value="building-seed" type="number" min="0" max="${maxBuildingSeed}" step="1" placeholder="Auto"></label>
      <label data-parcel="building" data-procedural>Width <input data-value="kit-width" type="number"> m</label>
      <label data-parcel="building" data-procedural>Depth <input data-value="kit-depth" type="number"> m</label>
      <label data-parcel="building" data-procedural>Floors <input data-value="kit-floors" type="number" placeholder="Auto"></label>
      <label data-parcel="building" data-procedural>Yaw <input data-value="kit-yaw" type="number" value="0" step="15"> °</label>
      <label data-parcel="building" data-kit-seed>Seed <input data-value="kit-seed" type="number" min="0" max="${maxBuildingSeed}" step="1" placeholder="Auto"></label>
      <label data-parcel="building" data-framed-drain>Entry drain <select data-value="framed-drain"><option value="0">Slot drain</option><option value="1">Recessed grate</option></select></label>
      <label data-parcel="building" data-shell>Shell <select data-value="kit-shell"></select></label>
      <label data-parcel="building"><input data-value="building-visual" type="checkbox"> Visual only</label>
      <label data-saved-building hidden>Building <select aria-label="Saved building"></select></label>
      <button type="button" data-action="toggle-building-collision" hidden>Disable building collision</button>
      <button type="button" data-action="toggle-building-entrance" hidden>Close entrance</button></span>
      <span data-options="water">
        <label>Water elevation (m) <input data-value="water-z" type="number" value="0" step="0.05"></label>
        <label>Saved water <select aria-label="Saved water"></select></label>
        <label>Saved outline <select aria-label="Saved water outline"></select></label>
        <button type="button" data-action="reuse-water-outline">Use saved outline</button>
        ${waterColorNames.map(name => `<label>${waterColors[name].label} <input data-value="water-${name}" type="color" value="#${waterColors[name].initial}"></label>`).join("")}
        ${waterControls.map(([name, { label, initial, min, max, step }]) =>
          `<label>${label} <input data-value="water-${name}" type="number" value="${initial}" min="${min}" max="${max}" step="${step}"></label>`).join("")}
        <button type="button" data-action="apply-water">Apply water settings</button>
        <button type="button" data-action="remove-water">Remove water</button>
      </span>
      <span data-options="cutout"><label>Surface <select aria-label="Cutout surface"></select></label>
      <label>Shape <select aria-label="Cutout shape"><option value="polygon">Polygon</option><option value="circle">Circle</option></select></label>
      <label data-saved-cutout hidden>Cutout <select aria-label="Saved cutout"></select></label>
      <button type="button" data-action="remove-cutout" hidden>Remove cutout</button></span>
      <details class="level-plan-coordinates" hidden><summary>Coordinates</summary>
        <div><label>X <input data-value="vertex-x" type="number" step=".001" value="0"> m</label>
        <label>Y <input data-value="vertex-y" type="number" step=".001" value="0"> m</label>
        <button type="button" data-action="add-vertex">Add vertex</button></div>
      </details>
      <button type="button" data-action="finish-outline" disabled>Close outline</button>
      <span data-options="wall"><label>Base <input data-value="wall-z" type="number" value="0" step=".25"> m</label>
      <label>Height <input data-value="height" type="number" value="2.8" min=".1" step=".1"> m</label>
      <label>Thickness <input data-value="thickness" type="number" value=".25" min=".05" step=".05"> m</label>
      <label>Turn <input data-value="wall-turn" type="number" value="0" min="-330" max="330" step="1"> °</label>
      <label>Finish <select aria-label="Wall finish">${materialOptions}</select></label>
      <label><input data-value="wall-visual" type="checkbox"> Visual only</label>
      <label><input data-value="wall-collision" type="checkbox"> Collision only</label>
      <label data-straight-wall><input data-value="doorway" type="checkbox"> Doorway</label>
      <label data-doorway-option>Opening width <input data-value="doorway-width" type="number" value="1.2" min=".1" step=".1"> m</label>
      <label data-doorway-option>Opening height <input data-value="doorway-height" type="number" value="2.1" min=".1" step=".1"> m</label>
      <label data-saved-walls>Saved wall <select aria-label="Saved wall"></select></label>
      <button type="button" data-action="apply-wall-finish" hidden>Apply wall finish</button>
      <button type="button" data-action="toggle-wall-surface" title="Only changes whether the wall is drawn">Hide wall surface</button>
      <button type="button" data-action="toggle-wall-windows" title="Only changes whether the glass and frames are drawn" hidden>Hide wall windows</button>
      <button type="button" data-action="remove-wall" hidden>Remove wall</button></span>
      <span data-options="opening"><label>Wall <select aria-label="Opening wall"></select></label>
      <label>Type <select aria-label="Opening type"><option value="passage">Passage</option><option value="window">Fixed glazing</option></select></label>
      <label data-glazing-option>Bays <input data-value="opening-bays" type="number" value="1" min="1" max="32" step="1"></label>
      <label data-glazing-option>Gap <input data-value="opening-gap" type="number" value=".055" min=".005" step=".005"> m</label>
      <label>Station <input data-value="opening-station" type="number" value="1" step=".25"> m</label>
      <label>Sill <input data-value="opening-sill" type="number" value="0" min="0" step=".05"> m</label>
      <label>Width <input data-value="opening-width" type="number" value="1.2" min=".1" step=".1"> m</label>
      <label>Height <input data-value="opening-height" type="number" value="2.1" min=".1" step=".1"> m</label>
      <button type="button" data-action="add-opening">Add opening</button></span>
      <span data-options="flight">
      <label data-path-tool>Draw <select aria-label="Path mode"><option value="span">Span</option><option value="waypoints">Waypoints</option><option value="guide">Approach guide</option></select></label>
      <label data-saved-span>Span <select aria-label="Saved span"></select></label>
      <button type="button" data-action="apply-span">Apply span</button>
      <button type="button" data-action="remove-span" hidden>Remove span</button>
      <label data-flight-start>Start <input data-value="start" type="number" value="0" step=".25"> m</label>
      <label data-flight-corridor>End <input data-value="end" type="number" value="1" step=".25"> m</label>
      <label data-flight-width>Width <input data-value="width" type="number" value="2" min=".25" step=".25"> m</label>
      <label data-flight-turn>Turn <select data-value="turn"><option value="0">Straight</option><option value="90">Left 90°</option><option value="-90">Right 90°</option><option value="180">Left 180°</option><option value="-180">Right 180°</option></select></label>
      <label data-flight-direction>Direction <select data-value="spiral-direction"><option value="1">Counterclockwise</option><option value="-1">Clockwise</option></select></label>
      <label data-flight-surface>Thickness <input data-value="path-thickness" type="number" min=".001" value=".25" step=".01"> m</label>
      <label data-flight-surface>Finish <select aria-label="Path finish">${materialOptions}</select></label>
      <label data-bridge-option>Deck <select aria-label="Bridge deck finish"><option value="">Steel</option>${finishOptions}</select></label>
      <label data-bridge-option>Edges <select aria-label="Bridge edges"><option value="railing">Steel railings</option><option value="parapet">Solid parapets</option></select></label>
      <label data-stair-option>Steps <input aria-label="Stair count" data-value="stair-count" type="number" min="1" max="10000" step="1" placeholder="Auto"></label>
      <label data-stair-option><input data-value="stair-filled" type="checkbox"> Filled base</label>
      <label data-stair-option><input data-value="stair-visual" type="checkbox"> Visual only</label>
      <label data-stair-option><input data-value="stair-hidden" type="checkbox"> Hide surface</label>
      <label data-path-surface><input data-value="path-marking" type="checkbox"> Surface marking</label>
      <label data-path-surface><input data-value="path-hidden" type="checkbox"> Hide path surface</label>
      <label data-path-waypoints>Elevation <input data-value="path-z" type="number" value="0" step=".25"> m</label>
      <label data-path-existing>Path <select aria-label="Saved path"></select></label>
      <label data-path-point>Point <select aria-label="Path point"></select></label>
      <label data-path-add>Corner setback <input data-value="path-rounding" type="number" value="1" min="0" step=".25"> m</label>
      <button type="button" data-action="remove-waypoint" data-path-add>Remove last point</button>
      <button type="button" data-action="finish-path" data-path-waypoints>Finish path</button></span>
    </div>
    <output aria-live="polite"></output>`;
  const sourcePanel = source.parentElement!;
  const files = sourcePanel.querySelector<HTMLDetailsElement>(".world-files")!;
  files.className = "level-plan-files";
  files.setAttribute("name", "level-builder-panels");
  files.open = false;
  const filePanel = document.createElement("div");
  filePanel.className = "level-plan-file-panel";
  filePanel.append(...sourcePanel.querySelectorAll(
    ".open-controls, label[for=assets], #assets, label[for=asset-folder], #asset-folder, #clear-assets, .lighting-build-controls",
  ));
  const lighting = sourcePanel.querySelector("#project-lighting-profile")?.closest("div");
  if (lighting) filePanel.append(lighting);
  files.append(filePanel);
  const navigation = sourcePanel.querySelector(".editor-links")!;
  navigation.querySelector("[aria-current]")?.removeAttribute("aria-current");
  navigation.querySelector('[href="?builder=1"]')?.setAttribute("aria-current", "page");
  navigation.after(pane, sourcePanel.querySelector("#status")!, files);
  const overlay = new THREE.Group();
  const ground = new THREE.GridHelper(80, 80, 0x969696, 0xbdbdbd);
  ground.rotation.x = Math.PI / 2;
  ground.position.z = -0.26;
  ground.material.transparent = true;
  ground.material.opacity = 0.55;
  overlay.add(ground);
  const lineMaterial = new THREE.LineBasicMaterial({ color: 0x242424, depthTest: false });
  function overlayLine(order: number): THREE.Line {
    const line = new THREE.Line(new THREE.BufferGeometry(), lineMaterial);
    line.frustumCulled = false;
    line.visible = false;
    line.renderOrder = order;
    overlay.add(line);
    return line;
  }
  const draft = overlayLine(100);
  const pending = overlayLine(99);
  const roadGuide = overlayLine(101);
  const markers = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({
    color: 0x202020, size: 8, sizeAttenuation: false, depthTest: false,
  }));
  markers.frustumCulled = false;
  markers.renderOrder = 100;
  overlay.add(markers);
  const redraw = scene.editorOverlay(overlay);
  scene.setBackdrop("#ededed");
  const message = pane.querySelector("output")!;
  const grid = pane.querySelector<HTMLSelectElement>('[aria-label="Grid spacing"]')!;
  const appearance = pane.querySelector<HTMLSelectElement>('[aria-label="Preview materials"]')!;
  const material = pane.querySelector<HTMLSelectElement>('[aria-label="Snip finish"]')!;
  const undo = pane.querySelector<HTMLButtonElement>('[data-action="undo"]')!;
  const redo = pane.querySelector<HTMLButtonElement>('[data-action="redo"]')!;
  const clear = pane.querySelector<HTMLButtonElement>('[data-action="clear"]')!;
  const blank = pane.querySelector<HTMLButtonElement>('[data-action="blank"]')!;
  const aml = pane.querySelector<HTMLButtonElement>('[data-action="aml"]')!;
  const closeOutline = pane.querySelector<HTMLButtonElement>('[data-action="finish-outline"]')!;
  const savedWater = pane.querySelector<HTMLSelectElement>('[aria-label="Saved water"]')!;
  const waterOutline = pane.querySelector<HTMLSelectElement>('[aria-label="Saved water outline"]')!;
  const reuseWater = pane.querySelector<HTMLButtonElement>('[data-action="reuse-water-outline"]')!;
  const applyWater = pane.querySelector<HTMLButtonElement>('[data-action="apply-water"]')!;
  const removeWater = pane.querySelector<HTMLButtonElement>('[data-action="remove-water"]')!;
  let availableWaterOutlines: (WaterOutline & { label: string })[] = [];
  const cutoutHost = pane.querySelector<HTMLSelectElement>('[aria-label="Cutout surface"]')!;
  const cutoutShape = pane.querySelector<HTMLSelectElement>('[aria-label="Cutout shape"]')!;
  const savedCutout = pane.querySelector<HTMLSelectElement>('[aria-label="Saved cutout"]')!;
  const savedCutoutGroup = pane.querySelector<HTMLElement>("[data-saved-cutout]")!;
  const removeCutout = pane.querySelector<HTMLButtonElement>('[data-action="remove-cutout"]')!;
  const openingWall = pane.querySelector<HTMLSelectElement>('[aria-label="Opening wall"]')!;
  const openingType = pane.querySelector<HTMLSelectElement>('[aria-label="Opening type"]')!;
  const savedWall = pane.querySelector<HTMLSelectElement>('[aria-label="Saved wall"]')!;
  const applyWallFinish = pane.querySelector<HTMLButtonElement>('[data-action="apply-wall-finish"]')!;
  const toggleWallSurface = pane.querySelector<HTMLButtonElement>('[data-action="toggle-wall-surface"]')!;
  const toggleWallWindows = pane.querySelector<HTMLButtonElement>('[data-action="toggle-wall-windows"]')!;
  const removeWall = pane.querySelector<HTMLButtonElement>('[data-action="remove-wall"]')!;
  const savedDeckGroup = pane.querySelector<HTMLElement>("[data-saved-decks]")!;
  const savedDeck = pane.querySelector<HTMLSelectElement>('[aria-label="Saved deck"]')!;
  const applyDeckFinish = pane.querySelector<HTMLButtonElement>('[data-action="apply-deck-finish"]')!;
  const toggleDeckSurface = pane.querySelector<HTMLButtonElement>('[data-action="toggle-deck-surface"]')!;
  const deckFinish = pane.querySelector<HTMLSelectElement>('[aria-label="Deck finish"]')!;
  const wallFinish = pane.querySelector<HTMLSelectElement>('[aria-label="Wall finish"]')!;
  const officeFacade = pane.querySelector<HTMLSelectElement>('[aria-label="Office facade"]')!;
  const savedBuilding = pane.querySelector<HTMLSelectElement>('[aria-label="Saved building"]')!;
  const savedBuildingGroup = pane.querySelector<HTMLElement>("[data-saved-building]")!;
  const toggleBuildingCollision = pane.querySelector<HTMLButtonElement>('[data-action="toggle-building-collision"]')!;
  const toggleBuildingEntrance = pane.querySelector<HTMLButtonElement>('[data-action="toggle-building-entrance"]')!;
  for (const [style, label] of Object.entries(officeStyles)) officeFacade.add(new Option(label, style));
  const frontEdge = pane.querySelector<HTMLSelectElement>('[aria-label="Building front edge"]')!;
  const buildingKit = pane.querySelector<HTMLSelectElement>('[data-value="building-kit"]')!;
  const kitShell = pane.querySelector<HTMLSelectElement>('[data-value="kit-shell"]')!;
  const framedDrain = pane.querySelector<HTMLSelectElement>('[data-value="framed-drain"]')!;
  const plazaUse = pane.querySelector<HTMLSelectElement>('[data-value="plaza-use"]')!;
  const plazaPaving = pane.querySelector<HTMLSelectElement>('[data-value="plaza-paving"]')!;
  const plazaDensity = pane.querySelector<HTMLSelectElement>('[data-value="density"]')!;
  const plazaProgram = pane.querySelector<HTMLSelectElement>('[data-value="program"]')!;
  const applyPlazaFurnishings = pane.querySelector<HTMLButtonElement>('[data-action="apply-plaza-furnishings"]')!;
  const plazaLab = pane.querySelector<HTMLButtonElement>('[data-action="plaza-lab"]')!;
  const indoorFinish = pane.querySelector<HTMLSelectElement>('[aria-label="Indoor finish"]')!;
  const applyIndoor = pane.querySelector<HTMLButtonElement>('[data-action="apply-indoor"]')!;
  const roadControls = new RoadControls(pane);
  const entrance = pane.querySelector<HTMLSelectElement>('[aria-label="Building entrance"]')!;
  const coordinates = pane.querySelector<HTMLDetailsElement>(".level-plan-coordinates")!;
  const coordinateAction = coordinates.querySelector<HTMLButtonElement>("button")!;
  const pathMode = pane.querySelector<HTMLSelectElement>('[aria-label="Path mode"]')!;
  const pathFinish = pane.querySelector<HTMLSelectElement>('[aria-label="Path finish"]')!;
  const pathChoice = pane.querySelector<HTMLSelectElement>('[aria-label="Saved path"]')!;
  const savedSpan = pane.querySelector<HTMLSelectElement>('[aria-label="Saved span"]')!;
  const applySpan = pane.querySelector<HTMLButtonElement>('[data-action="apply-span"]')!;
  const removeSpan = pane.querySelector<HTMLButtonElement>('[data-action="remove-span"]')!;
  const bridgeFinish = pane.querySelector<HTMLSelectElement>('[aria-label="Bridge deck finish"]')!;
  const bridgeEdges = pane.querySelector<HTMLSelectElement>('[aria-label="Bridge edges"]')!;
  const flightTurn = pane.querySelector<HTMLSelectElement>('[data-value="turn"]')!;
  const pathPoint = pane.querySelector<HTMLSelectElement>('[aria-label="Path point"]')!;
  const finishPath = pane.querySelector<HTMLButtonElement>('[data-action="finish-path"]')!;
  const removeWaypoint = pane.querySelector<HTMLButtonElement>('[data-action="remove-waypoint"]')!;
  const propAsset = pane.querySelector<HTMLSelectElement>('[aria-label="Prop asset"]')!;
  const propRouteMode = pane.querySelector<HTMLElement>("[data-prop-route-mode]")!;
  const propPlacement = propRouteMode.querySelector("select")!;
  const finishPropRoute = pane.querySelector<HTMLButtonElement>('[data-action="finish-prop-route"]')!;
  const removePropNode = pane.querySelector<HTMLButtonElement>('[data-action="remove-prop-node"]')!;
  const savedProp = pane.querySelector<HTMLSelectElement>('[aria-label="Saved prop"]')!;
  const propLightReceiver = pane.querySelector<HTMLSelectElement>('[aria-label="Prop light receiver"]')!;
  const propDedicated = pane.querySelector<HTMLInputElement>('[data-value="prop-dedicated-lightmap"]')!;
  const propLightmapDensity = pane.querySelector<HTMLInputElement>('[data-value="prop-lightmap-density"]')!;
  const removeProp = pane.querySelector<HTMLButtonElement>('[data-action="remove-prop"]')!;
  const plantAsset = pane.querySelector<HTMLSelectElement>('[aria-label="Plant asset"]')!;
  const savedPlant = pane.querySelector<HTMLSelectElement>('[aria-label="Saved plant"]')!;
  for (const [asset, label] of Object.entries(plantAssets)) plantAsset.add(new Option(label, asset));
  const companionProps = new Map<string, NonNullable<ReturnType<typeof companionParameters>>>();
  const projectOptions = document.createElement("optgroup");
  projectOptions.label = "Project items";
  for (const [asset, label] of Object.entries(propAssets)) propAsset.add(new Option(label, asset));
  let propParameters: NonNullable<Prop["parameters"]> = {};
  const propControls = new PropParameterControls(pane.querySelector(".level-plan-prop-controls > div")!, (key, value) => {
    propParameters = { ...propParameters, [key]: value };
  });
  const propDeclaration = () => companionProps.get(propAsset.value) ?? assetParameters(propAsset.value);
  const setPropParameters = (parameters: NonNullable<Prop["parameters"]> = {}) => {
    propParameters = parameters;
    propControls.show(propDeclaration(), propParameters);
  };
  propAsset.addEventListener("change", () => { propRoutePoints = []; setPropParameters(); render(); });
  propPlacement.addEventListener("change", () => { propRoutePoints = []; render(); });
  setPropParameters();

  function setCompanionProps(assets: Readonly<Record<string, Uint8Array>>): void {
    const selected = propAsset.value;
    companionProps.clear();
    projectOptions.replaceChildren();
    for (const [entry, bytes] of Object.entries(assets)) {
      if (entry.startsWith("@") || !entry.endsWith(".geometry.json")) continue;
      const parameters = companionParameters(bytes);
      if (!parameters) continue;
      companionProps.set(entry, parameters);
      projectOptions.append(new Option(entry, entry));
    }
    if (projectOptions.children.length) propAsset.append(projectOptions);
    else projectOptions.remove();
    if ([...propAsset.options].some(option => option.value === selected)) propAsset.value = selected;
    setPropParameters(propAsset.value === selected ? propParameters : undefined);
  }
  const markerKind = pane.querySelector<HTMLSelectElement>('[data-value="marker-kind"]')!;
  const savedMarker = pane.querySelector<HTMLSelectElement>('[aria-label="Saved marker"]')!;
  const savedLight = pane.querySelector<HTMLSelectElement>('[aria-label="Saved light"]')!;
  const lightMode = pane.querySelector<HTMLSelectElement>('[aria-label="Light mode"]')!;
  for (const [kind, label] of Object.entries(markerLabels)) markerKind.add(new Option(label, kind));
  const routeStart = pane.querySelector<HTMLSelectElement>('[aria-label="Route start"]')!;
  const routeEnd = pane.querySelector<HTMLSelectElement>('[aria-label="Route end"]')!;
  const addRoute = pane.querySelector<HTMLButtonElement>('[data-action="add-route"]')!;
  const measure = (name: string) => pane.querySelector<HTMLInputElement>(`[data-value="${name}"]`)!;
  type Revision = { plan: LevelPlan; source: string; write: typeof printLevelPlan };
  let history: Revision[] = [{ plan: initialPlan, source: printLevelPlan(initialPlan), write: printLevelPlan }];
  let index = 0;
  let currentSource = printLevelPlan(initialPlan);
  let editable = true;
  let tool: Tool = mobileReview.matches ? "orbit" : "rectangle";
  let start: Point | undefined;
  let pointer: number | undefined;
  let parcelPoints: Point[] = [];
  let pathPoints: Point3[] = [];
  let propRoutePoints: Point3[] = [];
  let editingPath: { index: number; start: Point3; segments: PathSegment[] } | undefined;
  let editingSpan: number | undefined;
  let editingMarker: number | undefined;
  let editingProp: number | undefined;
  let editingPlant: number | undefined;
  let editingLight: number | undefined;
  source.value = currentSource;
  source.hidden = true;

  function plan(): LevelPlan { return history[index].plan; }
  function selectedDeck(): Parcel | undefined { return plan().parcels?.[Number(cutoutHost.value)]; }
  function selectedWall(): Run | undefined {
    return openingWall.value ? plan().runs?.[Number(openingWall.value)] : undefined;
  }
  function selectedKit() { return tool === "building" ? proceduralKit(buildingKit.value) : undefined; }
  function outlines(): boolean { return tool === "water" || (isParcel(tool) && !selectedKit()) || (tool === "cutout" && cutoutShape.value === "polygon"); }

  const selectedWater = () => plan().waters?.find(water => String(water.serial) === savedWater.value);

  function loadWaterSettings(): void {
    const water = selectedWater();
    measure("water-z").value = String(water?.elevation ?? 0);
    for (const name of waterColorNames) {
      const color = water?.finish[name];
      measure(`water-${name}`).value = "#" + (color ? hexFromLinear(color) : waterColors[name].initial);
    }
    for (const [name, { initial }] of waterControls) measure(`water-${name}`).value = String(water?.finish[name] ?? initial);
  }

  function refreshWaterOptions(): void {
    const previous = savedWater.value, outlineSelection = waterOutline.value;
    const waters = plan().waters ?? [];
    savedWater.replaceChildren(new Option("New water", ""), ...waters.map(({ serial, elevation }) =>
      new Option(`Water ${serial} · ${elevation} m`, String(serial))));
    if ([...savedWater.options].some(option => option.value === previous)) savedWater.value = previous;
    availableWaterOutlines = [
      ...(plan().parcels ?? []).flatMap((parcel, index) => {
        const label = `${parcel.kind === "slab" ? "Floor" : parcel.kind} ${index + 1}`;
        return [{ outline: parcel.outline, holes: parcel.holes, label },
          ...(parcel.holes ?? []).map((outline, i) => ({ outline, label: `${label} · Cutout ${i + 1}` }))];
      }),
      ...plan().pads.map((pad, index) => ({ outline: outline(pad).slice(0, -1), label: `${pad.kind} ${index + 1}` })),
      ...(plan().platforms ?? []).map((pad, index) => ({ outline: outline(pad).slice(0, -1), label: `Platform ${index + 1}` })),
      ...waters.map(water => ({ outline: water.outline, holes: water.holes, label: `Water ${water.serial}` })),
    ];
    const known = new Set(availableWaterOutlines.map(({ outline, holes }) => JSON.stringify([outline, holes])));
    const root = new DOMParser().parseFromString(currentSource, "application/xml").documentElement;
    for (const profile of root.children) {
      if (!profile.id) continue;
      const parsed = readWaterOutline(profile);
      if (parsed && !known.has(JSON.stringify([parsed.outline, parsed.holes]))) availableWaterOutlines.push({ ...parsed, label: profile.id });
    }
    waterOutline.replaceChildren(new Option("Choose an outline", ""), ...availableWaterOutlines.map(({ label }, index) =>
      new Option(label, String(index))));
    if ([...waterOutline.options].some(option => option.value === outlineSelection)) waterOutline.value = outlineSelection;
    reuseWater.disabled = !waterOutline.value;
    applyWater.hidden = removeWater.hidden = !selectedWater();
  }

  function placeWater(shape: WaterOutline): void {
    const height = elevation(false);
    const finish: WaterFinish = {};
    if (!Number.isFinite(height)) { message.textContent = "Enter a valid water elevation."; return; }
    for (const name of waterColorNames) {
      const color = measure(`water-${name}`).value.slice(1);
      if (color !== waterColors[name].initial) finish[name] = linearFromHex(color);
    }
    for (const [name, { initial, min, max }] of waterControls) {
      const value = measure(`water-${name}`).valueAsNumber;
      if (!(value >= min && value <= max)) { message.textContent = "Enter water settings within their ranges."; return; }
      if (value !== initial) finish[name] = value;
    }
    const previous = selectedWater();
    const waters = plan().waters ?? [];
    const serial = previous?.serial ?? Math.max(0, ...waters.map(water => water.serial)) + 1;
    const water = { outline: shape.outline.slice(), holes: shape.holes?.map(hole => hole.slice()), serial, elevation: height, finish };
    parcelPoints = [];
    coordinates.open = false;
    commit({ ...plan(), waters: previous ? waters.map(entry => entry === previous ? water : entry) : [...waters, water] },
      [...water.outline, water.outline[0]].map(([x, y]) => [x, y, height]));
  }
  function usesWaypoints(): boolean { return tool === "ramp" && pathMode.value !== "span"; }
  function propRouteField(): string | undefined {
    if (tool !== "prop" || editingProp !== undefined) return;
    const fields = propDeclaration().scalars.filter(parameter => parameter.type === "route");
    if (fields.length === 1) return fields[0].name;
  }
  function drawsPropRoute(): boolean { return propPlacement.value === "route" && propRouteField() !== undefined; }
  function usesApproachGuide(): boolean { return tool === "ramp" && pathMode.value === "guide"; }
  function usesSpan(kind: Tool): kind is Exclude<RunKind, "wall"> {
    return kind === "stairs" || kind === "bridge" || (kind === "ramp" && !usesWaypoints());
  }
  function replaceSource(next: string): boolean {
    const edited = readBuilderDocument(next);
    if (!edited) return false;
    start = undefined;
    parcelPoints = [];
    pathPoints = [];
    propRoutePoints = [];
    editingPath = undefined;
    editingSpan = undefined;
    editingMarker = undefined;
    editingProp = undefined;
    editingPlant = undefined;
    editingLight = undefined;
    savedCutout.value = "";
    savedBuilding.value = "";
    savedDeck.value = "";
    roadControls.load();
    clearPendingGuide();
    record({ ...edited, source: next });
    return true;
  }
  const inspectProperties = levelInspector(pane, source, replaceSource,
    offset => readBuilderDocument(source.value)?.owns(offset) ?? false);
  const inspectBuilding = levelBuildingEditor(pane, source, replaceSource);
  const selectProperties = (location: Parameters<typeof inspectProperties>[0]) => {
    inspectProperties(location);
    inspectBuilding(location);
  };

  function sourceVisible(show: boolean): void {
    source.hidden = !show;
    aml.textContent = show ? "Hide AML" : "Show AML";
  }

  function drawGuide(line: THREE.Line, points: readonly Point3[]): void {
    const geometry = line.geometry;
    let vertices = geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
    if (points.length > (vertices?.count ?? 0)) {
      geometry.dispose();
      vertices = new THREE.BufferAttribute(new Float32Array(points.length * 6), 3);
      geometry.setAttribute("position", vertices);
    }
    if (vertices) {
      points.forEach(([x, y, z], i) => vertices.setXYZ(i, x, y, z + 0.012));
      vertices.needsUpdate = true;
    }
    geometry.setDrawRange(0, points.length);
    line.visible = points.length > 0;
    redraw();
  }

  function preview(points: readonly Point3[] = []): void {
    drawGuide(draft, points);
  }

  function savedWallRun(): Run | undefined {
    const wall = savedWall.value ? plan().runs?.[Number(savedWall.value)] : undefined;
    return wall?.kind === "wall" ? wall : undefined;
  }

  function loadSelectedWallFinish(): void {
    const wall = savedWallRun();
    if (wall) wallFinish.value = wall.finish ?? "";
  }

  function selectedPlaza(): Parcel | undefined {
    const parcel = savedDeck.value ? plan().parcels?.[Number(savedDeck.value)] : undefined;
    return tool === "plaza" && parcel?.kind === "plaza" ? parcel : undefined;
  }

  function loadSelectedPlaza(): void {
    if (tool !== "plaza") return;
    const plaza = selectedPlaza();
    roadControls.load(plaza?.road);
    if (!plaza) return;
    plazaUse.value = plaza.use ?? "";
    measure("parcel-z").value = String(plaza.elevation);
    measure("plaza-thickness").value = String(plaza.thickness ?? 0.2);
    measure("plaza-visual").checked = !!plaza.visualOnly;
    plazaProgram.value = plaza.program ?? "industrial";
    plazaDensity.value = plaza.density ?? "none";
    indoorFinish.value = plaza.finish ?? "";
  }

  function roadMode() {
    return tool === "plaza" && plazaUse.value === "road" && roadControls.element.open ? roadControls.mode : "outline";
  }

  function roadBoundary(): readonly Point[] {
    return parcelPoints.length ? parcelPoints : selectedPlaza()?.outline ?? [];
  }

  function nearestBoundary(point: Point, boundary: readonly Point[]): Point | undefined {
    if (boundary.length < 3) return;
    return boundary.map((start, i) => projectEdge(point, start, boundary[(i + 1) % boundary.length]))
      .reduce((nearest, edge) => Math.hypot(edge[0] - point[0], edge[1] - point[1]) <
        Math.hypot(nearest[0] - point[0], nearest[1] - point[1]) ? edge : nearest);
  }

  function showRoadGuide(cursor?: Point): void {
    const active = tool === "plaza" && plazaUse.value === "road" && roadControls.element.open;
    if (!active && !roadGuide.visible) return;
    const z = parcelPoints.length ? elevation(false) : selectedPlaza()?.elevation ?? elevation(false);
    const points = active && Number.isFinite(z) ? roadControls.guide() : [];
    drawGuide(roadGuide, (cursor && points.length ? [...points, cursor] : points).map(([x, y]) => [x, y, z + 0.025]));
  }

  function addRoadPoint(point: Point): void {
    const mode = roadMode();
    if (mode === "outline" || !point.every(Number.isFinite)) return;
    const placed = mode === "gates" ? nearestBoundary(point, roadBoundary()) : point;
    if (!placed) { message.textContent = "Draw the road footprint before placing gates."; return; }
    roadControls.add(mode, [rounded(placed[0]), rounded(placed[1])]);
    showRoadGuide();
  }

  function roadSettings(boundary: readonly Point[]): RoadFinish | undefined {
    const result = roadControls.value();
    if (typeof result === "string") { message.textContent = result; return; }
    if (result.gates.some(point => {
      const nearest = nearestBoundary(point, boundary);
      return !nearest || Math.hypot(nearest[0] - point[0], nearest[1] - point[1]) >= 0.002;
    })) {
      message.textContent = "Place both gates on edges of the road footprint.";
      return;
    }
    return result;
  }

  function clearPendingGuide(): void {
    if (!pending.visible) return;
    drawGuide(pending, []);
    delete viewport.dataset.editGuide;
  }

  function routeSelection() {
    const from = routeStart.selectedIndex;
    const to = routeEnd.selectedIndex;
    if (from < 0 || to < 0 || from === to || plan().routes?.some(route => route.from === from && route.to === to)) return;
    return { from, to };
  }

  function renderRouteOptions(locations: Marker[]): void {
    const label = ({ kind, position }: Marker, i: number) => `${i + 1} · ${markerLabels[kind]} (${position.join(", ")})`;
    for (const [control, fallback] of [[routeStart, 0], [routeEnd, 1]] as const) {
      const selected = control.selectedIndex;
      control.replaceChildren(...locations.map((marker, i) => new Option(label(marker, i))));
      control.selectedIndex = selected >= 0 && selected < locations.length ? selected : fallback;
    }
    for (const control of pane.querySelectorAll<HTMLElement>("[data-route-option]")) control.hidden = locations.length < 2;
    savedMarker.replaceChildren(new Option("New marker", ""), ...locations.map((marker, i) => new Option(label(marker, i), String(i))));
    if (editingMarker !== undefined && editingMarker < locations.length) savedMarker.value = String(editingMarker);
    pane.querySelector<HTMLElement>("[data-saved-marker]")!.hidden = !locations.length;
    addRoute.disabled = !routeSelection();
  }

  function renderFrontEdges(): void {
    const selected = frontEdge.value;
    frontEdge.replaceChildren(new Option("Auto", ""));
    if (tool === "building" && parcelPoints.length >= 3) {
      parcelPoints.forEach((point, i) => {
        const next = parcelPoints[(i + 1) % parcelPoints.length];
        frontEdge.add(new Option(`${i + 1} · ${point.join(", ")} to ${next.join(", ")}`, String(i)));
      });
      if ([...frontEdge.options].some(option => option.value === selected)) frontEdge.value = selected;
    }
    officeFacade.disabled = buildingKit.value !== "industrial";
  }

  function render(): void {
    const count = editable ? plan().pads.length : 0;
    const finish = editable ? plan().finish : undefined;
    viewport.dataset.buildTool = editable ? tool : "orbit";
    const locations = editable ? plan().markers ?? [] : [];
    renderRouteOptions(locations);
    renderFrontEdges();
    markers.visible = editable && tool !== "orbit";
    markers.geometry.dispose();
    markers.geometry.setAttribute("position", new THREE.Float32BufferAttribute(
      locations.flatMap(({ position: [x, y, z] }) => [x, y, z + 0.05]), 3,
    ));
    if (drawsPropRoute()) preview(propRoutePoints);
    else if (usesWaypoints()) showWaypointPath();
    else if (roadMode() !== "outline") preview(roadBoundary().map(([x, y]) => [x, y, elevation(false)]));
    else preview();
    showRoadGuide();
    undo.disabled = !editable || index === 0;
    redo.disabled = !editable || index === history.length - 1;
    clear.disabled = !finish;
    blank.disabled = !editable || !(count || plan().runs?.length || plan().platforms?.length || plan().parcels?.length
      || locations.length || plan().props?.length || plan().plants?.length || plan().lights?.length || plan().waters?.length);
    updateOutlineActions();
    closeOutline.hidden = !outlines();
    coordinates.hidden = !editable || (!outlines() && !selectedKit() && !isRun(tool) && !["marker", "prop", "plant", "light"].includes(tool));
    coordinateAction.textContent = tool === "marker" ? editingMarker === undefined ? "Place marker" : "Move marker"
      : tool === "prop" ? drawsPropRoute() ? "Add node" : editingProp === undefined ? "Place prop" : "Apply prop"
      : tool === "plant" ? editingPlant === undefined ? "Place plant" : "Apply plant"
      : tool === "light" ? editingLight === undefined ? "Place light" : "Apply light"
      : selectedKit() ? "Place building"
      : usesWaypoints() ? editingPath ? "Set point" : "Add waypoint"
      : isRun(tool) ? start ? "Set end" : "Set start"
      : roadMode() === "gates" ? "Add gate" : roadMode() === "centerline" ? "Add centerline point" : "Add vertex";
    const deckSelection = cutoutHost.value;
    const selectedSavedDeck = savedDeck.value;
    const selectedSavedBuilding = savedBuilding.value;
    cutoutHost.replaceChildren();
    savedDeck.replaceChildren(new Option("Select surface", ""));
    savedBuilding.replaceChildren(new Option("Select building", ""));
    plan().parcels?.forEach((parcel, i) => {
      if (isDeck(parcel.kind)) {
        const label = `${parcel.kind === "roof" ? "Roof" : "Floor"} ${i + 1} · ${parcel.elevation} m`;
        cutoutHost.add(new Option(label, String(i)));
        if (parcel.kind === tool) savedDeck.add(new Option(label, String(i)));
      } else if (parcel.kind === "plaza" && tool === "plaza" && !parcel.fitted) {
        const label = parcel.road ? "Road" : parcel.use === "indoor" ? "Indoor" : "Plaza";
        savedDeck.add(new Option(`${label} ${i + 1} · ${parcel.elevation} m`, String(i)));
      } else if (parcel.kind === "building" && tool === "building") {
        const label = parcel.procedural ? proceduralKits[parcel.procedural.kit].label : "Building";
        savedBuilding.add(new Option(`${label} ${i + 1} · ${parcel.elevation} m`, String(i)));
      }
    });
    if ([...cutoutHost.options].some(option => option.value === deckSelection)) cutoutHost.value = deckSelection;
    const cutoutDeck = tool === "cutout" && editable ? selectedDeck() : undefined;
    const holes = cutoutDeck?.holes ?? [];
    const selectedCutout = cutoutHost.value === deckSelection ? savedCutout.value : "";
    savedCutout.replaceChildren(new Option("Select cutout", ""), ...holes.map((_, index) =>
      new Option(`Cutout ${index + 1}`, String(index))));
    if (selectedCutout && holes[Number(selectedCutout)]) savedCutout.value = selectedCutout;
    savedCutoutGroup.hidden = !holes.length;
    removeCutout.hidden = !savedCutout.value;
    const hole = savedCutout.value ? holes[Number(savedCutout.value)] : undefined;
    if (cutoutDeck && hole) preview([...hole, hole[0]].map(([x, y]) => [x, y, cutoutDeck.elevation]));
    if ([...savedDeck.options].some(option => option.value === selectedSavedDeck)) savedDeck.value = selectedSavedDeck;
    const deck = savedDeck.value ? plan().parcels?.[Number(savedDeck.value)] : undefined;
    savedDeckGroup.hidden = savedDeck.length < 2;
    applyDeckFinish.hidden = !deck || !isDeck(deck.kind) || Boolean(parcelPoints.length);
    toggleDeckSurface.hidden = !deck;
    toggleDeckSurface.textContent = deck?.hidden ? "Show deck surface" : "Hide deck surface";
    if ([...savedBuilding.options].some(option => option.value === selectedSavedBuilding)) savedBuilding.value = selectedSavedBuilding;
    const building = savedBuilding.value ? plan().parcels?.[Number(savedBuilding.value)] : undefined;
    savedBuildingGroup.hidden = savedBuilding.length < 2;
    toggleBuildingCollision.hidden = !building;
    toggleBuildingCollision.textContent = building?.visualOnly ? "Enable building collision" : "Disable building collision";
    toggleBuildingEntrance.hidden = !building || !!building.procedural;
    toggleBuildingEntrance.textContent = building?.closed ? "Use automatic entrance" : "Close entrance";
    roadControls.element.hidden = tool !== "plaza" || plazaUse.value !== "road";
    const selectedFloor = selectedPlaza();
    roadControls.apply.hidden = !selectedFloor?.road || Boolean(parcelPoints.length);
    applyPlazaFurnishings.hidden = !selectedFloor || selectedFloor.use === "indoor" || Boolean(parcelPoints.length);
    plazaDensity.options[0].disabled = plazaUse.value === "road";
    if (plazaDensity.options[0].disabled && plazaDensity.value === "none") plazaDensity.value = "sparse";
    const wallSelection = openingWall.value;
    const selectedSavedWall = savedWall.value;
    openingWall.replaceChildren();
    savedWall.replaceChildren(new Option("Select wall", ""));
    plan().runs?.forEach((run, i) => {
      if (run.kind !== "wall") return;
      const label = `Wall ${run.serial ?? i + 1} · ${run.start[2]} m · ${rounded(runLength(run))} m long`;
      savedWall.add(new Option(label, String(i)));
      if (!run.arc) openingWall.add(new Option(label, String(i)));
    });
    if ([...openingWall.options].some(option => option.value === wallSelection)) openingWall.value = wallSelection;
    if ([...savedWall.options].some(option => option.value === selectedSavedWall)) savedWall.value = selectedSavedWall;
    const wall = savedWallRun();
    pane.querySelector<HTMLElement>("[data-saved-walls]")!.hidden = savedWall.length < 2;
    applyWallFinish.hidden = !wall || Boolean(start);
    toggleWallSurface.hidden = !wall;
    removeWall.hidden = !wall;
    toggleWallSurface.textContent = wall?.hidden ? "Show wall surface" : "Hide wall surface";
    const windows = wall?.openings?.filter(opening => opening.kind === "window") ?? [];
    toggleWallWindows.hidden = !windows.length;
    toggleWallWindows.textContent = windows.some(opening => !opening.hidden) ? "Hide wall windows" : "Show wall windows";
    if (finish) material.value = finish.material;
    message.textContent = !editable ? "Resolve the AML source error to resume drawing."
      : tool === "orbit" ? "Drag to orbit · Right-drag to pan · Scroll to zoom"
      : tool === "snip" ? "Click two points. The finish goes on the right side of the cut."
      : usesWaypoints() ? editingPath ? "Select a point and click its new position or enter coordinates"
        : "Click waypoints at their elevations · Finish path or press Enter"
      : usesSpan(tool) && editingSpan !== undefined ? "Apply settings or draw replacement endpoints"
      : roadMode() === "gates" ? "Click two gates on the road footprint"
      : roadMode() === "centerline" ? "Click points in travel order"
      : isRun(tool) ? "Drag from start to end · Snap to edges at the entered elevations"
      : tool === "spiral" ? "Drag from the center to the first tread · One full turn"
      : tool === "platform" ? "Drag at the selected elevation · Hold Alt to bypass snap"
      : tool === "marker" ? "Click at the marker position and selected elevation"
      : drawsPropRoute() ? "Click route nodes at their elevations, then choose Finish route or press Enter"
      : tool === "prop" ? editingProp === undefined ? "Click to place the selected object at the entered elevation"
        : "Click to move the prop or use Coordinates to apply its settings"
      : tool === "plant" ? "Click at the plant position and selected elevation"
      : tool === "light" ? "Click the center of the ceiling panel at the entered height"
      : tool === "opening" ? "Click the selected wall or enter a station measured from the start"
      : tool === "cutout" ? cutoutShape.value === "circle" ? "Drag from the center to the edge of the opening"
        : "Click the opening’s corners on the selected surface · Close outline or press Enter"
      : selectedKit() ? "Click to place the building or enter its coordinates"
      : tool === "water" || isParcel(tool) ? "Click corners · Close outline or press Enter"
      : "Drag on the ground to draw · Hold Alt to bypass snap";
    const options = (isRun(tool) && tool !== "wall") || tool === "spiral" ? "flight" : isParcel(tool) ? "parcel" : tool;
    for (const group of pane.querySelectorAll<HTMLElement>("[data-options]")) group.hidden = !editable || group.dataset.options !== options;
    if (tool === "water" && editable) refreshWaterOptions();
    if (tool === "prop") {
      const props = plan().props ?? [];
      savedProp.replaceChildren(new Option("New prop", ""), ...props.map(({ asset, position, serial }, i) =>
        new Option(`${serial ?? i + 1} · ${propLabel(asset)} (${position.join(", ")})`, String(i))));
      savedProp.value = editingProp === undefined ? "" : String(editingProp);
      pane.querySelector<HTMLElement>("[data-saved-prop]")!.hidden = !props.length;
      removeProp.hidden = editingProp === undefined;
    }
    if (tool === "plant") {
      const plants = plan().plants ?? [];
      savedPlant.replaceChildren(new Option("New plant", ""), ...plants.map(({ asset, position }, i) =>
        new Option(`${i + 1} · ${plantAssets[asset]} (${position.join(", ")})`, String(i))));
      savedPlant.value = editingPlant === undefined ? "" : String(editingPlant);
      pane.querySelector<HTMLElement>("[data-saved-plant]")!.hidden = !plants.length;
      const grass = plantAsset.value.endsWith(".grass.json");
      for (const field of pane.querySelectorAll<HTMLElement>("[data-plant-patch]")) field.hidden = !grass;
      for (const field of pane.querySelectorAll<HTMLElement>("[data-plant-axis]")) field.hidden = grass;
    }
    if (tool === "light") {
      const lights = plan().lights ?? [];
      savedLight.replaceChildren(new Option("New light", ""), ...lights.map(({ mode, position }, i) =>
        new Option(`${i + 1} · ${mode === "baked" ? "Baked" : "Runtime"} (${position.join(", ")})`, String(i))));
      savedLight.value = editingLight === undefined ? "" : String(editingLight);
      pane.querySelector<HTMLElement>("[data-saved-light]")!.hidden = !lights.length;
    }
    for (const field of pane.querySelectorAll<HTMLElement>("[data-parcel]")) field.hidden = field.dataset.parcel !== tool;
    const kit = selectedKit();
    for (const field of pane.querySelectorAll<HTMLElement>("[data-procedural]")) field.hidden = !kit;
    pane.querySelector<HTMLElement>("[data-shell]")!.hidden = !kit?.shells;
    const framedWindow = !!kit && buildingKit.value === "framed-window-office";
    pane.querySelector<HTMLElement>("[data-framed-drain]")!.hidden = !framedWindow;
    pane.querySelector<HTMLElement>("[data-kit-seed]")!.hidden = !kit || framedWindow;
    if (kit) for (const field of pane.querySelectorAll<HTMLElement>("[data-polygon-building]")) field.hidden = true;
    const indoor = tool === "plaza" && plazaUse.value === "indoor";
    if (indoor) pane.querySelector<HTMLElement>("[data-exterior-paving]")!.hidden = true;
    pane.querySelector<HTMLElement>("[data-indoor-finish]")!.hidden = !indoor;
    applyIndoor.hidden = !indoor || selectedPlaza()?.use !== "indoor" || Boolean(parcelPoints.length);
    pane.querySelector<HTMLElement>("[data-paving-datum]")!.hidden = tool !== "plaza" || !plazaPaving.value || indoor;
    for (const field of pane.querySelectorAll<HTMLElement>("[data-deck-option]")) field.hidden = !isDeck(tool);
    const curvedWall = !!measure("wall-turn").valueAsNumber;
    pane.querySelector<HTMLElement>("[data-straight-wall]")!.hidden = curvedWall;
    for (const field of pane.querySelectorAll<HTMLElement>("[data-doorway-option]")) field.hidden = curvedWall || !measure("doorway").checked;
    for (const field of pane.querySelectorAll<HTMLElement>("[data-glazing-option]")) field.hidden = openingType.value !== "window";
    for (const field of pane.querySelectorAll<HTMLElement>("[data-flight-start]")) field.hidden = usesWaypoints();
    for (const field of pane.querySelectorAll<HTMLElement>("[data-flight-corridor]")) field.hidden = tool === "bridge" || usesWaypoints();
    for (const field of pane.querySelectorAll<HTMLElement>("[data-flight-turn]")) field.hidden = tool === "bridge" || tool === "spiral" || usesWaypoints();
    for (const field of pane.querySelectorAll<HTMLElement>("[data-flight-direction]")) field.hidden = tool !== "spiral";
    for (const field of pane.querySelectorAll<HTMLElement>("[data-path-tool]")) field.hidden = tool !== "ramp";
    for (const field of pane.querySelectorAll<HTMLElement>("[data-path-surface]")) field.hidden = tool !== "ramp" || usesApproachGuide();
    for (const field of pane.querySelectorAll<HTMLElement>("[data-flight-width]")) field.hidden = usesApproachGuide();
    for (const field of pane.querySelectorAll<HTMLElement>("[data-flight-surface]")) field.hidden =
      usesApproachGuide() || (tool !== "ramp" && tool !== "stairs");
    for (const field of pane.querySelectorAll<HTMLElement>("[data-bridge-option]")) field.hidden = tool !== "bridge";
    for (const field of pane.querySelectorAll<HTMLElement>("[data-stair-option]")) field.hidden = tool !== "stairs";
    if (usesSpan(tool)) {
      savedSpan.replaceChildren(new Option("New span", ""));
      plan().runs?.forEach((run, i) => {
        if (run.kind !== "wall" && !run.segments && (run.kind === "bridge") === (tool === "bridge")) {
          const label = { ramp: "Ramp", stairs: "Stairs", bridge: "Bridge" }[run.kind];
          savedSpan.add(new Option(`${run.serial ?? i + 1} · ${label} · ${run.start[2]} to ${run.end[2]} m`, String(i)));
        }
      });
      savedSpan.value = editingSpan === undefined ? "" : String(editingSpan);
    }
    pane.querySelector<HTMLElement>("[data-saved-span]")!.hidden = !usesSpan(tool) || savedSpan.length < 2;
    applySpan.hidden = !usesSpan(tool) || editingSpan === undefined;
    removeSpan.hidden = applySpan.hidden;
    for (const field of pane.querySelectorAll<HTMLElement>("[data-path-waypoints]")) field.hidden = !usesWaypoints();
    pathChoice.replaceChildren(new Option("New path", ""));
    plan().runs?.forEach((run, i) => {
      if (!run.segments || Boolean(run.guide) !== usesApproachGuide()) return;
      const number = run.serial ?? i + 1;
      const label = run.guide ? `Guide ${number}` : `Path ${number} · ${run.finish ? finishes[run.finish].label : "Concrete"}`;
      pathChoice.add(new Option(label, String(i)));
    });
    pathChoice.value = editingPath ? String(editingPath.index) : "";
    pane.querySelector<HTMLElement>("[data-path-existing]")!.hidden = !usesWaypoints() || pathChoice.length < 2;
    pane.querySelector<HTMLElement>("[data-path-point]")!.hidden = !usesWaypoints() || !editingPath;
    for (const field of pane.querySelectorAll<HTMLElement>("[data-path-add]")) field.hidden = !usesWaypoints() || !!editingPath;
    finishPath.textContent = editingPath ? "Apply path" : "Finish path";
    finishPath.disabled = !editable || (!editingPath && pathPoints.length < 2);
    removeWaypoint.disabled = !editable || pathPoints.length === 0;
    propRouteMode.hidden = propRouteField() === undefined;
    finishPropRoute.hidden = removePropNode.hidden = !drawsPropRoute();
    finishPropRoute.disabled = !editable || propRoutePoints.length < 2;
    removePropNode.disabled = !editable || propRoutePoints.length === 0;
    for (const button of pane.querySelectorAll<HTMLButtonElement>("[data-tool]")) {
      button.disabled = button.dataset.tool !== "orbit" && (!editable ||
        (button.dataset.tool === "snip" && count === 0) || (button.dataset.tool === "cutout" && !cutoutHost.length)
        || (button.dataset.tool === "opening" && !openingWall.length));
      button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
    }
  }

  function sync(): void {
    if (source.value === currentSource) return;
    currentSource = source.value;
    const loaded = readBuilderDocument(currentSource);
    editable = loaded !== undefined;
    if (loaded) { history = [{ ...loaded, source: currentSource }]; index = 0; }
    start = undefined;
    pointer = undefined;
    parcelPoints = [];
    pathPoints = [];
    propRoutePoints = [];
    editingPath = undefined;
    editingSpan = undefined;
    editingMarker = undefined;
    editingProp = undefined;
    editingPlant = undefined;
    editingLight = undefined;
    savedWall.value = "";
    savedCutout.value = "";
    savedBuilding.value = "";
    savedDeck.value = "";
    savedWater.value = "";
    waterOutline.value = "";
    loadWaterSettings();
    roadControls.load();
    clearPendingGuide();
    render();
  }

  function publish(): void {
    currentSource = history[index].source;
    source.value = currentSource;
    source.dispatchEvent(new Event("input", { bubbles: true }));
    render();
  }

  function commit(next: LevelPlan, guide?: readonly Point3[]): void {
    const { write } = history[index];
    if (guide?.length) {
      drawGuide(pending, guide);
      viewport.dataset.editGuide = "pending";
    } else clearPendingGuide();
    record({ plan: next, source: write(next), write });
  }

  function removeRun(removed: number): void {
    const runs = plan().runs!.flatMap((run, index) => index === removed ? [] : [{ ...run, serial: run.serial ?? index + 1 }]);
    start = undefined;
    commit({ ...plan(), runs });
  }

  function record(revision: Revision): void {
    history.splice(++index, history.length, revision);
    publish();
  }

  function elevation(end: boolean): number {
    if (tool === "water") return rounded(measure("water-z").valueAsNumber);
    if (isParcel(tool)) return rounded(measure("parcel-z").valueAsNumber);
    if (tool === "cutout") return selectedDeck()?.elevation ?? NaN;
    if (tool === "platform") return rounded(measure("platform-z").valueAsNumber);
    if (tool === "marker") return rounded(measure("marker-z").valueAsNumber);
    if (tool === "prop") return rounded(measure("prop-z").valueAsNumber);
    if (tool === "plant") return rounded(measure("plant-z").valueAsNumber);
    if (tool === "light") return rounded(measure("light-z").valueAsNumber);
    if (usesWaypoints()) return rounded(measure("path-z").valueAsNumber);
    if (tool === "wall") return rounded(measure("wall-z").valueAsNumber);
    if (tool === "bridge") return rounded(measure("start").valueAsNumber);
    if (tool === "spiral") return rounded(measure("start").valueAsNumber);
    if (tool === "ramp" || tool === "stairs") return rounded(measure(end ? "end" : "start").valueAsNumber);
    return 0;
  }

  function placeMarker(point: Point): void {
    const z = elevation(false);
    if (!point.every(Number.isFinite) || !Number.isFinite(z)) return;
    const kind = markerKind.value as Marker["kind"];
    const marker: Marker = { kind, position: [...point, z] };
    const index = editingMarker;
    editingMarker = undefined;
    const markers = plan().markers ?? [];
    commit({ ...plan(), markers: index === undefined ? [...markers, marker] : markers.map((old, i) => i === index ? marker : old) });
  }

  function selectSavedMarker(): void {
    editingMarker = savedMarker.value === "" ? undefined : Number(savedMarker.value);
    const marker = editingMarker === undefined ? undefined : plan().markers?.[editingMarker];
    if (marker) {
      markerKind.value = marker.kind;
      measure("vertex-x").value = String(marker.position[0]);
      measure("vertex-y").value = String(marker.position[1]);
      measure("marker-z").value = String(marker.position[2]);
      coordinates.open = true;
    }
    render();
  }

  function propLabel(asset: string): string {
    if (Object.hasOwn(propAssets, asset)) return propAssets[asset as keyof typeof propAssets];
    return asset.split("/").at(-1)!.replace(/\.geometry\.json$/, "");
  }

  function selectSavedProp(): void {
    propRoutePoints = [];
    editingProp = savedProp.value === "" ? undefined : Number(savedProp.value);
    const prop = editingProp === undefined ? undefined : plan().props?.[editingProp];
    propLightReceiver.value = prop?.bakedLighting ?? "";
    propDedicated.checked = prop?.dedicatedLightmap !== undefined;
    propLightmapDensity.value = prop?.dedicatedLightmap?.texelsPerMeter?.toString() ?? "";
    refreshPropLighting();
    if (prop) {
      if (![...propAsset.options].some(option => option.value === prop.asset)) {
        propAsset.add(new Option(propLabel(prop.asset), prop.asset));
      }
      propAsset.value = prop.asset;
      const [x, y, z] = prop.position;
      measure("vertex-x").value = String(x);
      measure("vertex-y").value = String(y);
      measure("prop-z").value = String(z);
      measure("prop-yaw").value = String(prop.yaw);
      measure("prop-pitch").value = String(prop.pitch ?? 0);
      measure("prop-scale").value = String(prop.scale);
      setPropParameters(prop.parameters);
      coordinates.open = true;
    }
    render();
  }

  function refreshPropLighting(): void {
    propDedicated.disabled = propLightReceiver.value === "probes";
    if (propDedicated.disabled) propDedicated.checked = false;
    propLightmapDensity.disabled = !propDedicated.checked;
  }

  function propLighting(): Pick<Prop, "bakedLighting" | "dedicatedLightmap"> | undefined {
    const bakedLighting = propLightReceiver.value as Prop["bakedLighting"] | "";
    const texelsPerMeter = propLightmapDensity.value === "" ? undefined : propLightmapDensity.valueAsNumber;
    if (propDedicated.checked && texelsPerMeter !== undefined && !(texelsPerMeter >= 1 && texelsPerMeter <= 1024)) {
      message.textContent = "Enter a lightmap density from 1 to 1024 texels per meter.";
      return;
    }
    return { bakedLighting: bakedLighting || undefined, dedicatedLightmap: propDedicated.checked ? { texelsPerMeter } : undefined };
  }

  function updateSavedPropLighting(): void {
    refreshPropLighting();
    if (editingProp === undefined) return;
    const lighting = propLighting();
    if (!lighting) return;
    const current = plan();
    const props = current.props ?? [];
    commit({ ...current, props: props.map((prop, index) => index === editingProp ? { ...prop, ...lighting } : prop) });
  }

  function placeProp(point: Point, route?: { name: string; points: Point3[] }): void {
    if (!propControls.valid) { message.textContent = "Enter valid prop coordinates before placing it."; return; }
    const lighting = propLighting();
    if (!lighting) return;
    const z = route?.points[0][2] ?? elevation(false);
    const yaw = rounded(measure("prop-yaw").valueAsNumber);
    const pitch = rounded(measure("prop-pitch").valueAsNumber);
    const scale = rounded(measure("prop-scale").valueAsNumber);
    if (![...point, z, yaw, pitch, scale].every(Number.isFinite) || scale <= 0) {
      message.textContent = "Enter a valid position and rotation and a positive scale.";
      return;
    }
    const props = plan().props ?? [];
    const serial = editingProp === undefined ? (props.at(-1)?.serial ?? props.length) + 1
      : props[editingProp].serial ?? editingProp + 1;
    const position: Point3 = [...point, z];
    let parameters = propParameters;
    if (route) {
      const origin = new THREE.Vector3(...position);
      const rotation = new THREE.Euler(0, pitch * Math.PI / 180, yaw * Math.PI / 180, "ZYX");
      const inverse = new THREE.Quaternion().setFromEuler(rotation).invert();
      // Draw in world metres and save in the prop's local frame.
      const nodes = route.points.map(node => {
        const local = new THREE.Vector3(...node).sub(origin).applyQuaternion(inverse).divideScalar(scale);
        return local.toArray().map(rounded);
      });
      if (!isItemRoute(nodes)) { message.textContent = "The route exceeds the item’s coordinate bounds."; return; }
      parameters = { ...parameters, [route.name]: nodes };
      propRoutePoints = [];
    }
    const prop: Prop = { serial, asset: propAsset.value, position, yaw, pitch, scale, parameters, ...lighting };
    commit({ ...plan(), props: editingProp === undefined ? [...props, prop] : props.map((old, i) => i === editingProp ? prop : old) },
      route?.points ?? placementOutline(prop.position, yaw));
  }

  function addPropNode(point: Point): void {
    const next: Point3 = [...point, elevation(false)];
    if (!next.every(Number.isFinite)) return;
    if (propRoutePoints.length >= maxRouteNodes) { message.textContent = `A route accepts up to ${maxRouteNodes} nodes.`; return; }
    const last = propRoutePoints.at(-1);
    if (last?.every((value, axis) => value === next[axis])) { message.textContent = "Choose a different position for the next node."; return; }
    propRoutePoints.push(next);
    render();
  }

  function closePropRoute(): void {
    const name = propRouteField();
    if (!editable || !name || !drawsPropRoute() || propRoutePoints.length < 2) return;
    const [x, y] = propRoutePoints[0];
    placeProp([x, y], { name, points: propRoutePoints });
  }

  const plantScaleFields = ["plant-scale-x", "plant-scale-y", "plant-scale-z"] as const;

  function selectSavedPlant(): void {
    editingPlant = savedPlant.value === "" ? undefined : Number(savedPlant.value);
    const plant = editingPlant === undefined ? undefined : plan().plants?.[editingPlant];
    if (plant) {
      plantAsset.value = plant.asset;
      measure("vertex-x").value = String(plant.position[0]);
      measure("vertex-y").value = String(plant.position[1]);
      measure("plant-z").value = String(plant.position[2]);
      measure("plant-yaw").value = String(plant.yaw);
      plantScaleFields.forEach((field, axis) => { measure(field).value = String(plant.scale[axis]); });
      if (plant.patch) {
        measure("plant-width").value = String(plant.patch[0]);
        measure("plant-depth").value = String(plant.patch[1]);
      }
      coordinates.open = true;
    }
    render();
  }

  function placePlant(point: Point): void {
    const asset = plantAsset.value as Plant["asset"];
    const z = elevation(false);
    const yaw = rounded(measure("plant-yaw").valueAsNumber);
    const patch: Point | undefined = asset.endsWith(".grass.json")
      ? [rounded(measure("plant-width").valueAsNumber), rounded(measure("plant-depth").valueAsNumber)] : undefined;
    const scale: Point3 = patch ? [1, 1, 1] : plantScaleFields.map(field => rounded(measure(field).valueAsNumber)) as Point3;
    if (![...point, z, yaw].every(Number.isFinite) ||
        [...scale, ...(patch ?? [])].some(size => !Number.isFinite(size) || size <= 0)) {
      message.textContent = "Enter a valid plant position, rotation and positive dimensions.";
      return;
    }
    const plant: Plant = { asset, position: [...point, z], yaw, scale, patch };
    const plants = plan().plants ?? [];
    commit({ ...plan(), plants: editingPlant === undefined ? [...plants, plant]
      : plants.map((old, i) => i === editingPlant ? plant : old) }, placementOutline(plant.position, yaw, patch));
  }

  function selectSavedLight(): void {
    editingLight = savedLight.value ? Number(savedLight.value) : undefined;
    const light = editingLight === undefined ? undefined : plan().lights?.[editingLight];
    if (light) {
      const [x, y, z] = light.position;
      measure("vertex-x").value = String(x);
      measure("vertex-y").value = String(y);
      measure("light-z").value = String(z);
      for (const field of ["width", "depth", "thickness", "yaw"] as const) {
        measure(`light-${field}`).value = String(light[field]);
      }
      lightMode.value = light.mode;
      coordinates.open = true;
    }
    render();
  }

  function placeLight(point: Point): void {
    const position: Point3 = [...point, elevation(false)];
    const width = rounded(measure("light-width").valueAsNumber);
    const depth = rounded(measure("light-depth").valueAsNumber);
    const thickness = rounded(measure("light-thickness").valueAsNumber);
    const yaw = rounded(measure("light-yaw").valueAsNumber);
    if (![...position, width, depth, thickness, yaw].every(Number.isFinite) || !(width > 0 && depth > 0 && thickness > 0)) {
      message.textContent = "Use a valid light position and positive panel dimensions.";
      return;
    }
    const light: CeilingLight = { position, width, depth, thickness, yaw, mode: lightMode.value as CeilingLight["mode"] };
    const lights = plan().lights ?? [];
    commit({ ...plan(), lights: editingLight === undefined ? [...lights, light]
      : lights.map((old, i) => i === editingLight ? light : old) }, placementOutline(position, yaw, [width, depth]));
  }

  function spiralFrom(center: Point, first: Point): Run {
    const direction = Number(pane.querySelector<HTMLSelectElement>('[data-value="spiral-direction"]')!.value);
    const dx = first[0] - center[0];
    const dy = first[1] - center[1];
    return {
      kind: "stairs",
      start: [...first, elevation(false)],
      end: [...first, rounded(measure("end").valueAsNumber)],
      width: rounded(measure("width").valueAsNumber),
      arc: { center, radius: Math.hypot(dx, dy), angle: Math.atan2(dy, dx) * 180 / Math.PI, sweep: 360 * direction },
    };
  }

  function placeSpiral(spiral: Run): void {
    const arc = spiral.arc!;
    const [low, high] = [spiral.start[2], spiral.end[2]];
    if (!Number.isFinite(spiral.width) || !(spiral.width > 0) || arc.radius <= spiral.width / 2 ||
        !Number.isFinite(high) || Math.abs(high - low) < 0.002) {
      render();
      message.textContent = "Enter different elevations and a radius greater than half the stair width.";
      return;
    }
    const half = { ...arc, sweep: arc.sweep / 2 };
    const midpoint: Point3 = [...arcPoint(arc, 0.5), rounded((low + high) / 2)];
    commit({ ...plan(), runs: appendRuns(plan().runs ?? [],
      { ...spiral, end: midpoint, arc: half },
      { ...spiral, start: midpoint, arc: { ...half, angle: arc.angle + half.sweep } },
    ) }, runOutline(spiral));
  }

  function addCutout(hole: Point[]): boolean {
    const target = selectedDeck();
    if (!target || !isDeck(target.kind) || hole.some(point => !insideLoop(point, target.outline))
      || loopsContact(hole, target.outline)) {
      message.textContent = "Keep the opening inside the selected surface.";
      return false;
    }
    if (target.holes?.some(existing =>
      loopsContact(hole, existing) || insideLoop(hole[0], existing) || insideLoop(existing[0], hole))) {
      message.textContent = "Keep the opening clear of existing cutouts.";
      return false;
    }
    const updated = { ...target, holes: [...(target.holes ?? []), hole] };
    coordinates.open = false;
    savedCutout.value = "";
    commit({ ...plan(), parcels: plan().parcels!.map(parcel => parcel === target ? updated : parcel) },
      [...hole, hole[0]].map(([x, y]) => [x, y, target.elevation]));
    return true;
  }

  function updateOutlineActions(): void {
    closeOutline.disabled = parcelPoints.length < 3;
    plazaLab.hidden = tool !== "plaza" || roadBoundary().length < 3;
  }

  function addOutlinePoint(point: Point): void {
    if (!point.every(Number.isFinite) || parcelPoints.length >= (tool === "water" ? 4096 : 48) ||
        parcelPoints.some(([x, y]) => x === point[0] && y === point[1])) return;
    parcelPoints.push(point);
    if (tool === "building") renderFrontEdges();
    updateOutlineActions();
    preview(parcelPoints.map(([x, y]) => [x, y, elevation(false)]));
  }

  function proceduralPlacement(origin: Point): ProceduralPlacement | undefined {
    const kit = selectedKit();
    if (!kit) return;
    const width = measure("kit-width").valueAsNumber;
    const depth = measure("kit-depth").valueAsNumber;
    const yaw = rounded(measure("kit-yaw").valueAsNumber);
    if (!buildingDimensionFits(width, kit.width) || !buildingDimensionFits(depth, kit.depth) || !Number.isFinite(yaw)) return;
    const shell = (kitShell.value || undefined) as ProceduralPlacement["shell"];
    return { kit: buildingKit.value as ProceduralPlacement["kit"], origin, width, depth, yaw, shell };
  }

  function placeProceduralBuilding(point: Point): void {
    const kit = selectedKit();
    if (!kit) return;
    const elevationMetres = elevation(false);
    const floorInput = measure("kit-floors");
    const seedInput = measure("kit-seed");
    const floors = floorInput.value ? floorInput.valueAsNumber : undefined;
    const seed = buildingKit.value === "framed-window-office" ? Number(framedDrain.value)
      : seedInput.value ? seedInput.valueAsNumber : undefined;
    const procedural = proceduralPlacement(point);
    if (!point.every(Number.isFinite) || !Number.isFinite(elevationMetres) || !procedural ||
        floorInput.validity.badInput || seedInput.validity.badInput ||
        (floors !== undefined && !buildingDimensionFits(floors, kit.floors)) ||
        (seed !== undefined && (!Number.isInteger(seed) || seed < 0 || seed > maxBuildingSeed))) {
      message.textContent = "Use dimensions on the kit’s increments and a valid floor count, seed, and placement.";
      return;
    }
    const footprint = proceduralOutline(procedural);
    const parcel: Parcel = { kind: "building", outline: footprint, elevation: elevationMetres, floors,
      procedural, seed, visualOnly: measure("building-visual").checked || undefined };
    commit({ ...plan(), parcels: [...(plan().parcels ?? []), parcel] },
      [...footprint, footprint[0]].map(([x, y]) => [x, y, elevationMetres]));
  }

  function closeParcel(): void {
    if (!outlines() || parcelPoints.length < 3) return;
    const area = parcelPoints.reduce((sum, [x, y], i) => {
      const [nx, ny] = parcelPoints[(i + 1) % parcelPoints.length];
      return sum + x * ny - y * nx;
    }, 0);
    const z = elevation(false);
    const floors = measure("floors").valueAsNumber;
    const height = rounded(measure("building-height").valueAsNumber);
    const seed = measure("building-seed").valueAsNumber;
    const thickness = rounded(measure("deck-thickness").valueAsNumber);
    if (Math.abs(area) < 1e-6 || !Number.isFinite(z) ||
        (isDeck(tool) && !(thickness > 0)) ||
        (tool === "building" && (!Number.isInteger(floors) || floors < 1
          || (measure("building-height").value !== "" && !(height > 0))
          || (measure("building-seed").value !== "" && (!Number.isInteger(seed) || seed < 0 || seed > maxBuildingSeed))))) {
      message.textContent = "Use a closed footprint with area and valid dimensions.";
      return;
    }
    if (tool === "cutout") {
      const hole = area < 0 ? parcelPoints : [...parcelPoints].reverse();
      const draft = parcelPoints;
      parcelPoints = [];
      if (!addCutout(hole)) parcelPoints = draft;
      return;
    }
    if (tool === "water") {
      placeWater({ outline: area > 0 ? parcelPoints : [...parcelPoints].reverse() });
      return;
    }
    if (!isParcel(tool)) return;
    const parcel: Parcel = { kind: tool, outline: area > 0 ? parcelPoints : [...parcelPoints].reverse(), elevation: z };
    if (isDeck(tool)) {
      parcel.finish = (deckFinish.value || undefined) as Parcel["finish"];
      if (thickness !== 0.25) parcel.thickness = thickness;
      if (measure("deck-visual").checked) parcel.visualOnly = true;
    }
    if (tool === "building") {
      parcel.floors = floors;
      parcel.visualOnly = measure("building-visual").checked || undefined;
      if (buildingKit.value === "industrial") {
        parcel.kit = "industrial";
        if (officeFacade.value) parcel.officeStyle = officeFacade.value as Parcel["officeStyle"];
      }
      if (height > 0) parcel.height = height;
      if (!Number.isNaN(seed)) parcel.seed = seed;
      if (entrance.value === "closed") parcel.closed = true;
      if (frontEdge.value !== "") {
        const edge = Number(frontEdge.value);
        parcel.frontEdge = area > 0 ? edge : (2 * parcelPoints.length - 2 - edge) % parcelPoints.length;
      }
    }
    if (tool === "plaza") {
      const depth = rounded(measure("plaza-thickness").valueAsNumber);
      const datum: Point = [rounded(measure("paving-x").valueAsNumber), rounded(measure("paving-y").valueAsNumber)];
      const angleField = measure("paving-angle");
      const angle = angleField.value === "" ? undefined : rounded(angleField.valueAsNumber);
      const indoor = plazaUse.value === "indoor";
      if (!(depth > 0) || (!indoor && plazaPaving.value && ![...datum, angle ?? 0].every(Number.isFinite))) {
        message.textContent = "Use a positive thickness and valid paving coordinates.";
        return;
      }
      parcel.program = plazaProgram.value as Parcel["program"];
      parcel.density = plazaDensity.value as Parcel["density"];
      parcel.use = (plazaUse.value || undefined) as Parcel["use"];
      if (parcel.use === "road") {
        const road = roadSettings(parcel.outline);
        if (!road) return;
        parcel.road = road;
        roadControls.load();
      }
      parcel.visualOnly = measure("plaza-visual").checked || undefined;
      if (depth !== 0.2) parcel.thickness = depth;
      if (indoor) parcel.finish = (indoorFinish.value || undefined) as Parcel["finish"];
      else if (plazaPaving.value) {
        parcel.paving = "quay-stripe";
        if (datum.some(axis => axis !== 0)) parcel.pavingOrigin = datum;
        parcel.pavingAngle = angle;
      }
    }
    parcelPoints = [];
    coordinates.open = false;
    commit({ ...plan(), parcels: [...(plan().parcels ?? []), parcel] },
      [...parcel.outline, parcel.outline[0]].map(([x, y]) => [x, y, z]));
  }

  function runFrom(kind: RunKind, a: Point, b: Point, retainedArc?: Arc): Run {
    const run: Run = { kind, start: [...a, elevation(false)], end: [...b, elevation(true)],
      width: rounded(measure(kind === "wall" ? "thickness" : "width").valueAsNumber) };
    const sweep = kind === "wall" ? measure("wall-turn").valueAsNumber : kind === "bridge" ? 0 : Number(flightTurn.value);
    if (retainedArc && retainedArc.sweep === sweep) run.arc = retainedArc;
    else if (Math.abs(sweep) >= 1 && Math.abs(sweep) <= 330) {
      const offset = Math.abs(sweep) === 90 ? Math.sign(sweep) / 2 : Math.abs(sweep) === 180 ? 0
        : 0.5 / Math.tan(THREE.MathUtils.degToRad(sweep / 2));
      const center: Point = [(a[0] + b[0]) / 2 - offset * (b[1] - a[1]),
        (a[1] + b[1]) / 2 + offset * (b[0] - a[0])];
      run.arc = { center, radius: Math.hypot(a[0] - center[0], a[1] - center[1]),
        angle: Math.atan2(a[1] - center[1], a[0] - center[0]) * 180 / Math.PI, sweep };
    }
    if (kind === "wall") {
      run.finish = (wallFinish.value || undefined) as Run["finish"];
      run.visualOnly = measure("wall-visual").checked || undefined;
      run.hidden = measure("wall-collision").checked || undefined;
      run.height = rounded(measure("height").valueAsNumber);
      run.doorway = !sweep && measure("doorway").checked;
      if (run.doorway) {
        run.doorwayWidth = rounded(measure("doorway-width").valueAsNumber);
        run.doorwayHeight = rounded(measure("doorway-height").valueAsNumber);
      }
    }
    if (kind === "ramp") Object.assign(run, pathSurface());
    if (kind === "bridge") {
      run.finish = (bridgeFinish.value || undefined) as Run["finish"];
      run.parapets = bridgeEdges.value === "parapet" || undefined;
    }
    if (kind === "stairs") {
      run.thickness = rounded(measure("path-thickness").valueAsNumber);
      const count = measure("stair-count");
      run.stairCount = count.value ? count.valueAsNumber : undefined;
      run.filled = measure("stair-filled").checked || undefined;
      run.finish = (pathFinish.value || undefined) as Run["finish"];
      run.visualOnly = measure("stair-visual").checked || undefined;
      run.hidden = measure("stair-hidden").checked || undefined;
    }
    return run;
  }

  function editSavedSpan(): void {
    start = undefined;
    editingSpan = savedSpan.value ? Number(savedSpan.value) : undefined;
    const run = editingSpan === undefined ? undefined : plan().runs?.[editingSpan];
    if (run) {
      measure("start").value = String(run.start[2]);
      measure("end").value = String(run.end[2]);
      measure("width").value = String(run.width);
      const turn = String(run.arc?.sweep ?? 0);
      flightTurn.querySelector("[data-saved-turn]")?.remove();
      if (![...flightTurn.options].some(option => option.value === turn)) {
        const option = new Option(`${turn}°`, turn);
        option.dataset.savedTurn = "";
        flightTurn.add(option);
      }
      flightTurn.value = turn;
      pathFinish.value = run.finish ?? "";
      if (run.kind === "bridge") {
        bridgeFinish.value = run.finish ?? "";
        bridgeEdges.value = run.parapets ? "parapet" : "railing";
      }
      measure("path-thickness").value = String(run.thickness ?? 0.25);
      measure("path-marking").checked = !!run.visualOnly;
      measure("path-hidden").checked = run.kind === "ramp" && !!run.hidden;
      measure("stair-count").value = run.stairCount === undefined ? "" : String(run.stairCount);
      measure("stair-filled").checked = !!run.filled;
      measure("stair-visual").checked = run.kind === "stairs" && !!run.visualOnly;
      measure("stair-hidden").checked = !!run.hidden;
    }
    render();
  }

  function pathSurface(): Pick<Run, "finish" | "thickness" | "visualOnly" | "hidden"> {
    return {
      finish: (pathFinish.value || undefined) as Run["finish"],
      thickness: rounded(measure("path-thickness").valueAsNumber),
      visualOnly: measure("path-marking").checked || undefined,
      hidden: measure("path-hidden").checked || undefined,
    };
  }

  function showWaypointPath(next?: Point3): void {
    if (editingPath) {
      preview(previewPath(editingPath.start, editingPath.segments));
      return;
    }
    if (!pathPoints.length) { preview(); return; }
    const points = next && planDistance(pathPoints.at(-1)!, next) >= 0.02 ? [...pathPoints, next] : pathPoints;
    preview(previewPath(points[0], connectWaypoints(points, measure("path-rounding").valueAsNumber)));
  }

  function addWaypoint(point: Point): void {
    const next: Point3 = [...point, elevation(false)];
    if (!next.every(Number.isFinite)) return;
    if (editingPath) {
      editablePoints()[pathPoint.selectedIndex]?.replace(next);
      loadPointCoordinates();
      showWaypointPath();
      return;
    }
    const last = pathPoints.at(-1);
    if (last && planDistance(last, next) < 0.02) {
      message.textContent = "Give each waypoint a distinct horizontal position.";
      return;
    }
    pathPoints.push(next);
    finishPath.disabled = pathPoints.length < 2;
    removeWaypoint.disabled = false;
    showWaypointPath();
    message.textContent = `${pathPoints.length} waypoints · Click to extend or finish the path`;
  }

  function dropWaypoint(): void {
    pathPoints.pop();
    finishPath.disabled = pathPoints.length < 2;
    removeWaypoint.disabled = !pathPoints.length;
    showWaypointPath();
  }

  function closeWaypointPath(): void {
    if (!editable || !usesWaypoints() || (!editingPath && pathPoints.length < 2)) return;
    const guide = usesApproachGuide();
    const surface = guide ? {} : pathSurface();
    const width = guide ? 0 : rounded(measure("width").valueAsNumber);
    const setback = rounded(measure("path-rounding").valueAsNumber);
    if ((!guide && (!(width > 0) || !(surface.thickness! > 0))) || (!editingPath && !(setback >= 0))) {
      message.textContent = guide ? "Enter a nonnegative corner setback."
        : "Enter a positive width and thickness and a nonnegative corner setback.";
      return;
    }
    const start = editingPath?.start ?? pathPoints[0];
    const segments = editingPath?.segments ?? connectWaypoints(pathPoints, setback);
    const ends = [start, ...segments.map(segment => segment.to)];
    if (segments.some(({ to }, i) => planDistance(ends[i], to) < 0.002)) {
      message.textContent = "Keep consecutive path points apart.";
      return;
    }
    const run: Run = { kind: "ramp", start, end: ends.at(-1)!, width, ...surface, segments, guide: guide || undefined };
    const runs = editingPath ? plan().runs!.map((other, i) => i === editingPath!.index ? { ...run, serial: other.serial } : other)
      : appendRuns(plan().runs ?? [], run);
    pathPoints = [];
    editingPath = undefined;
    coordinates.open = false;
    commit({ ...plan(), runs }, previewPath(start, segments));
  }

  function editablePoints(): { label: string; value: Point3; replace(value: Point3): void }[] {
    const path = editingPath;
    if (!path) return [];
    return [
      { label: "Start", value: path.start, replace: value => { path.start = value; } },
      ...path.segments.flatMap((segment, i) => {
        const end = { label: `${i + 1} · End`, value: segment.to, replace: (value: Point3) => { segment.to = value; } };
        return segment.control ? [
          { label: `${i + 1} · Curve control`, value: segment.control, replace: (value: Point3) => { segment.control = value; } },
          end,
        ] : [end];
      }),
    ];
  }

  function loadPointCoordinates(): void {
    const point = editablePoints()[pathPoint.selectedIndex];
    if (!point) return;
    for (const [key, value] of (["vertex-x", "vertex-y", "path-z"] as const).map((key, axis) => [key, point.value[axis]] as const)) {
      measure(key).value = String(value);
    }
  }

  function editSavedPath(): void {
    const index = Number(pathChoice.value);
    const run = pathChoice.value && plan().runs?.[index];
    pathPoints = [];
    editingPath = undefined;
    if (run && run.segments) {
      editingPath = { index, start: [...run.start], segments: structuredClone(run.segments) };
      if (!run.guide) {
        measure("width").value = String(run.width);
        measure("path-thickness").value = String(run.thickness ?? 0.25);
        pathFinish.value = run.finish ?? "";
        measure("path-marking").checked = !!run.visualOnly;
        measure("path-hidden").checked = !!run.hidden;
      }
      pathPoint.replaceChildren(...editablePoints().map(point => new Option(point.label)));
      coordinates.open = true;
      loadPointCoordinates();
    }
    render();
  }

  function position(event: PointerEvent, end = false): Point | undefined {
    const z = elevation(end);
    if (!Number.isFinite(z)) return;
    const point = scene.editorPlanePoint(event.clientX, event.clientY, z);
    if (!point || Math.max(Math.abs(point.x), Math.abs(point.y)) > 200) return;
    const { x, y } = point;
    const spacing = event.altKey ? 0 : Number(grid.value);
    if (spacing) {
      const snapped: Point = [Math.round(x / spacing) * spacing, Math.round(y / spacing) * spacing];
      const nearby = scene.editorPlanePoint(event.clientX + 9, event.clientY, z);
      const snapRadius = Math.min(0.7, nearby?.distanceTo(point) ?? spacing);
      let best: Point | undefined;
      let distance = snapRadius;
      const surfaces: Pad[] = [
        ...(z === 0 ? plan().pads : []),
        ...(plan().platforms ?? []).filter(platform => platform.elevation === z),
      ];
      const rings = (plan().parcels ?? []).filter(parcel => parcel.elevation === z)
        .flatMap(parcel => [parcel.outline, ...(parcel.holes ?? [])]);
      for (const anchor of [...surfaces.flatMap(anchors), ...rings.flat()]) {
        const candidate = Math.hypot(anchor[0] - x, anchor[1] - y);
        if (candidate < distance) { best = anchor; distance = candidate; }
      }
      if (!best && (isRun(tool) || isParcel(tool))) {
        for (const pad of surfaces) {
          const edge = edgePoint(pad, [x, y]);
          const candidate = Math.hypot(edge[0] - x, edge[1] - y);
          if (candidate < distance) {
            best = pad.kind === "rectangle" ? edgePoint(pad, snapped) : edge;
            distance = candidate;
          }
        }
        for (const ring of rings) {
          for (const [i, a] of ring.entries()) {
            const b = ring[(i + 1) % ring.length];
            const [px, py] = projectEdge([x, y], a, b);
            const candidate = Math.hypot(px - x, py - y);
            if (candidate < distance) {
              best = projectEdge(snapped, a, b);
              distance = candidate;
            }
          }
        }
      }
      if (best) return [rounded(best[0]), rounded(best[1])];
      return snapped;
    }
    return [rounded(x), rounded(y)];
  }

  function wallOpening(station = measure("opening-station").valueAsNumber): WallOpening {
    return {
      kind: openingType.value === "window" ? "window" : "passage", station: rounded(station),
      sill: rounded(measure("opening-sill").valueAsNumber),
      width: rounded(measure("opening-width").valueAsNumber), height: rounded(measure("opening-height").valueAsNumber),
    };
  }

  function openingAtPointer(wall: Run, event: PointerEvent): WallOpening | undefined {
    const opening = wallOpening();
    const point = scene.editorPlanePoint(event.clientX, event.clientY, wall.start[2] + opening.sill + opening.height / 2);
    if (!point) return;
    const length = runLength(wall);
    const dx = (wall.end[0] - wall.start[0]) / length, dy = (wall.end[1] - wall.start[1]) / length;
    const x = point.x - wall.start[0], y = point.y - wall.start[1];
    const station = x * dx + y * dy;
    if (station < 0 || station > length || Math.abs(x * dy - y * dx) > wall.width / 2 + 0.35) return;
    const spacing = event.altKey ? 0 : Number(grid.value);
    return { ...opening, station: rounded(spacing ? Math.round(station / spacing) * spacing : station) };
  }

  function openingProblem(wall: Run, opening: WallOpening): string | undefined {
    const { station, sill, width, height } = opening;
    const left = station - width / 2, right = station + width / 2, head = sill + height;
    if (![station, sill, width, height].every(Number.isFinite) || width < 0.1 || height < 0.1
      || sill < 0 || left <= 0 || right >= runLength(wall) || head >= wall.height!) {
      return "Keep the opening between the wall ends and below the top.";
    }
    const doorway = centeredDoorway(wall);
    const existing = [...(wall.openings ?? []), ...(doorway ? [doorway] : [])];
    if (existing.some(other => left <= other.station + other.width / 2 && right >= other.station - other.width / 2
      && sill <= other.sill + other.height && head >= other.sill)) {
      return "Keep openings clear of each other.";
    }
  }

  function showOpening(wall: Run, opening: WallOpening): void {
    if (openingProblem(wall, opening)) { preview(); return; }
    const length = runLength(wall);
    const bottom = wall.start[2] + opening.sill;
    const point = (station: number, height: number): Point3 => [
      THREE.MathUtils.lerp(wall.start[0], wall.end[0], station / length),
      THREE.MathUtils.lerp(wall.start[1], wall.end[1], station / length), height,
    ];
    const left = opening.station - opening.width / 2, right = opening.station + opening.width / 2;
    preview([point(left, bottom), point(right, bottom), point(right, bottom + opening.height),
      point(left, bottom + opening.height), point(left, bottom)]);
  }

  function placeOpening(wall: Run, opening: WallOpening): void {
    const problem = openingProblem(wall, opening);
    if (problem) { message.textContent = problem; return; }
    let openings = [opening];
    if (opening.kind === "window") {
      const count = measure("opening-bays").valueAsNumber;
      const gap = rounded(measure("opening-gap").valueAsNumber);
      const width = rounded((opening.width - gap * (count - 1)) / count);
      if (!Number.isInteger(count) || count < 1 || count > 32 || !(gap > 0) || !(width >= 0.1)) {
        message.textContent = "Bay widths must be at least 0.1 m after allowing for the gaps.";
        return;
      }
      openings = Array.from({ length: count }, (_, i) => ({
        ...opening, width, station: rounded(opening.station + (i - (count - 1) / 2) * (width + gap)),
      }));
    }
    const updated = { ...wall, openings: [...(wall.openings ?? []), ...openings] };
    commit({ ...plan(), runs: plan().runs!.map(run => run === wall ? updated : run) });
  }

  function placeSpan(kind: RunKind, from: Point, end: Point, retainedArc?: Arc): void {
    const run = runFrom(kind, from, end, retainedArc);
    const length = Math.hypot(end[0] - from[0], end[1] - from[1]);
    const openingFits = !run.doorway || (run.doorwayWidth! > 0 && run.doorwayHeight! > 0 &&
      run.doorwayWidth! < length && run.doorwayHeight! < run.height!);
    render();
    const wallTurn = Math.abs(measure("wall-turn").valueAsNumber);
    if (kind === "wall" && !(wallTurn === 0 || (wallTurn >= 1 && wallTurn <= 330))) {
      message.textContent = "Set 0° for a straight wall or a turn of 1° to 330° in either direction.";
      return;
    }
    if (run.arc && run.arc.radius <= run.width / 2) {
      message.textContent = "The curve needs room for the full corridor width.";
      return;
    }
    if (run.stairCount !== undefined && (!Number.isInteger(run.stairCount) || run.stairCount < 1 || run.stairCount > 10000)) {
      message.textContent = "Enter a whole step count from 1 to 10,000, or leave it blank for automatic spacing.";
      return;
    }
    if (!Number.isFinite(run.width) || run.width <= 0 || length < 0.25 || ![run.start[2], run.end[2]].every(Number.isFinite) ||
        ((kind === "ramp" || kind === "stairs") && !(run.thickness! > 0)) || (kind === "stairs" && run.start[2] === run.end[2]) ||
        (kind === "wall" && (!(run.height! > 0) || !openingFits))) {
      message.textContent = kind === "stairs" ? "Use positive width and thickness, a nonzero rise, and a run of at least 0.25 m."
        : kind === "wall" ? "Check the wall dimensions. The opening must fit between both ends and below the top."
        : "Use positive dimensions and a run of at least 0.25 m.";
      return;
    }
    const runs = plan().runs ?? [];
    const replacement = usesSpan(kind) ? editingSpan : undefined;
    editingSpan = undefined;
    commit({ ...plan(), runs: replacement === undefined ? appendRuns(runs, run)
      : runs.map((existing, i) => i === replacement ? { ...run, serial: existing.serial } : existing) },
      runOutline(run));
  }

  function setSpanPoint(kind: RunKind, point: Point): void {
    if (!point.every(Number.isFinite) || !Number.isFinite(elevation(!!start))) return;
    if (start) {
      const from = start;
      start = undefined;
      placeSpan(kind, from, point);
    } else {
      start = point;
      coordinateAction.textContent = "Set end";
      message.textContent = "Click the end or enter its coordinates.";
    }
  }

  viewport.addEventListener("pointerdown", event => {
    sync();
    if (!editable || tool === "orbit" || event.button !== 0 || pointer !== undefined) return;
    event.stopPropagation();
    if (tool === "opening") {
      const wall = selectedWall();
      const opening = wall && openingAtPointer(wall, event);
      if (wall && opening) {
        measure("opening-station").value = String(opening.station);
        placeOpening(wall, opening);
      }
      return;
    }
    const end = position(event, isRun(tool) && !!start);
    if (!end) return;
    if (usesWaypoints()) {
      addWaypoint(end);
      return;
    }
    if (isRun(tool) && start) {
      setSpanPoint(tool, end);
      return;
    }
    if (tool === "marker") {
      placeMarker(end);
      return;
    }
    if (tool === "prop") {
      if (drawsPropRoute()) addPropNode(end);
      else placeProp(end);
      return;
    }
    if (tool === "plant") {
      placePlant(end);
      return;
    }
    if (tool === "light") {
      placeLight(end);
      return;
    }
    if (selectedKit()) {
      placeProceduralBuilding(end);
      return;
    }
    if (roadMode() !== "outline") {
      addRoadPoint(end);
      return;
    }
    if (outlines()) {
      const first = parcelPoints[0];
      if (first && parcelPoints.length >= 3 && Math.hypot(first[0] - end[0], first[1] - end[1]) < 0.25) { closeParcel(); return; }
      addOutlinePoint(end);
      return;
    }
    if (tool === "snip" && start) {
      const from = start;
      start = undefined;
      if (Math.hypot(end[0] - from[0], end[1] - from[1]) >= 0.25) {
        commit({ ...plan(), finish: { area: finishArea(from, end, plan().pads), material: material.value as Finish } });
      } else render();
      return;
    }
    start = end;
    if (tool === "snip") {
      message.textContent = "Click the end of the seam.";
      return;
    }
    pointer = event.pointerId;
    viewport.setPointerCapture(pointer);
  }, true);
  viewport.addEventListener("pointermove", event => {
    const mode = roadMode();
    if (mode !== "outline") {
      const point = position(event);
      showRoadGuide(mode === "gates" && point ? nearestBoundary(point, roadBoundary()) : point);
      return;
    }
    if (usesWaypoints()) {
      const point = position(event);
      showWaypointPath(point && [...point, elevation(false)]);
      return;
    }
    if (selectedKit()) {
      const origin = position(event);
      const z = elevation(false);
      const placement = origin && proceduralPlacement(origin);
      const ring = placement && proceduralOutline(placement);
      preview(ring && Number.isFinite(z) ? [...ring, ring[0]].map(([x, y]) => [x, y, z]) : []);
      return;
    }
    if (drawsPropRoute()) {
      const point = position(event);
      const z = elevation(false);
      preview(point && Number.isFinite(z) ? [...propRoutePoints, [...point, z]] : propRoutePoints);
      return;
    }
    if (tool === "prop" || tool === "plant" || tool === "light") {
      const point = position(event);
      const yaw = measure(`${tool}-yaw`).valueAsNumber;
      const z = elevation(false);
      const patch: Point | undefined = tool === "light" || (tool === "plant" && plantAsset.value.endsWith(".grass.json"))
        ? [measure(`${tool}-width`).valueAsNumber, measure(`${tool}-depth`).valueAsNumber]
        : undefined;
      preview(point && Number.isFinite(yaw) && Number.isFinite(z) ? placementOutline([...point, z], yaw, patch) : []);
      return;
    }
    if (tool === "opening") {
      const wall = selectedWall();
      const opening = wall && openingAtPointer(wall, event);
      if (wall && opening) showOpening(wall, opening);
      else preview();
      return;
    }
    if (outlines() && parcelPoints.length) {
      const point = position(event);
      preview((point ? [...parcelPoints, point] : parcelPoints).map(([x, y]) => [x, y, elevation(false)]));
      return;
    }
    if (!start) return;
    const end = position(event, true);
    if (!end) { preview(); return; }
    if (tool === "snip") preview([[...start, 0], [...end, 0]]);
    else if (pointer === event.pointerId || isRun(tool)) {
      if (isRun(tool)) {
        const run = runFrom(tool, start, end);
        if (Number.isFinite(run.width) && Number.isFinite(run.height ?? 0)) preview(runOutline(run));
        if (tool === "ramp") {
          const length = run.arc ? run.arc.radius * Math.abs(run.arc.sweep) * Math.PI / 180
            : Math.hypot(end[0] - start[0], end[1] - start[1]);
          if (length) message.textContent = `${rounded(length)} m run · ${rounded(100 * (run.end[2] - run.start[2]) / length)}% grade`;
        }
      } else if (tool === "spiral") {
        const spiral = spiralFrom(start, end);
        if (Number.isFinite(spiral.end[2]) && Number.isFinite(spiral.width) && spiral.arc!.radius > spiral.width / 2) {
          preview(Array.from({ length: 49 }, (_, i) => {
            const station = i / 48;
            return [...arcPoint(spiral.arc!, station), THREE.MathUtils.lerp(spiral.start[2], spiral.end[2], station)];
          }));
        } else preview();
      } else if (tool !== "orbit" && tool !== "marker" && tool !== "water" && !isParcel(tool)) {
        const pad = padFrom(tool === "platform" ? "rectangle" : tool === "cutout" ? "circle" : tool, start, end);
        preview(outline(pad).map(([x, y]) => [x, y, elevation(true)]));
      }
    }
  });
  viewport.addEventListener("pointerup", event => {
    if (pointer !== event.pointerId) return;
    pointer = undefined;
    if (!start || tool === "snip" || tool === "orbit" || tool === "marker" || tool === "opening" ||
        tool === "prop" || tool === "plant" || tool === "light" || tool === "water" || outlines() || isParcel(tool)) return;
    const end = position(event, true);
    const from = start;
    start = undefined;
    if (!end) { render(); return; }
    if (tool === "spiral") {
      placeSpiral(spiralFrom(from, end));
    } else if (isRun(tool)) {
      placeSpan(tool, from, end);
    } else {
      const pad = padFrom(tool === "platform" ? "rectangle" : tool === "cutout" ? "circle" : tool, from, end);
      if (!(pad.kind === "rectangle" ? Math.min(pad.width, pad.depth) >= 0.25 : pad.radius >= 0.25)) { render(); return; }
      if (tool === "cutout") {
        addCutout(outline(pad).slice(0, -1).reverse().map(([x, y]) => [rounded(x), rounded(y)]));
      } else if (tool === "platform" && pad.kind === "rectangle") {
        const platform: Platform = { ...pad, elevation: elevation(true) };
        commit({ ...plan(), platforms: [...(plan().platforms ?? []), platform] },
          outline(pad).map(([x, y]) => [x, y, platform.elevation]));
      } else commit({ ...plan(), pads: [...plan().pads, pad] }, outline(pad).map(([x, y]) => [x, y, 0]));
    }
  });
  viewport.addEventListener("pointercancel", () => { start = undefined; pointer = undefined; render(); });
  viewport.addEventListener("click", event => {
    if (editable && tool !== "orbit") event.stopPropagation();
  }, true);
  pane.addEventListener("click", event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!button) return;
    if (button === reuseWater || button === applyWater || button === removeWater) {
      const water = selectedWater();
      if (button === removeWater && water) {
        savedWater.value = "";
        loadWaterSettings();
        commit({ ...plan(), waters: plan().waters?.filter(entry => entry !== water) });
      } else {
        const shape = button === reuseWater && waterOutline.value ? availableWaterOutlines[Number(waterOutline.value)] : water;
        if (shape) placeWater(shape);
      }
      return;
    }
    if (button.dataset.action === "add-opening") {
      const wall = selectedWall();
      if (editable && wall) placeOpening(wall, wallOpening());
      return;
    }
    if (button === addRoute) {
      const route = routeSelection();
      if (route) commit({ ...plan(), routes: [...(plan().routes ?? []), route] });
      return;
    }
    if (button === removeProp) {
      if (editable && tool === "prop" && editingProp !== undefined && plan().props?.[editingProp]) {
        const removed = editingProp;
        const props = plan().props!.flatMap((prop, i) => i === removed ? [] : [{ ...prop, serial: prop.serial ?? i + 1 }]);
        editingProp = undefined;
        commit({ ...plan(), props });
      }
      return;
    }
    if (button === closeOutline) { closeParcel(); return; }
    if (button === removeCutout) {
      const deck = selectedDeck();
      const index = savedCutout.value ? Number(savedCutout.value) : -1;
      if (editable && tool === "cutout" && deck?.holes?.[index]) {
        const holes = deck.holes.filter((_, i) => i !== index);
        savedCutout.value = "";
        start = undefined;
        parcelPoints = [];
        commit({ ...plan(), parcels: plan().parcels!.map(parcel => parcel === deck ? { ...deck, holes } : parcel) });
      }
      return;
    }
    if (button === finishPath) { closeWaypointPath(); return; }
    if (button === removeWaypoint) { dropWaypoint(); return; }
    if (button === finishPropRoute) { closePropRoute(); return; }
    if (button === removePropNode) { propRoutePoints.pop(); render(); return; }
    if (button === applySpan) {
      const span = editingSpan === undefined ? undefined : plan().runs?.[editingSpan];
      if (editable && span && usesSpan(tool)) {
        start = undefined;
        placeSpan(tool, [span.start[0], span.start[1]], [span.end[0], span.end[1]], span.arc);
      }
      return;
    }
    if (button === removeSpan) {
      if (editable && usesSpan(tool) && editingSpan !== undefined && plan().runs?.[editingSpan]) {
        const removed = editingSpan;
        editingSpan = undefined;
        removeRun(removed);
      }
      return;
    }
    if (button === aml) { sourceVisible(Boolean(source.hidden)); return; }
    if (button === roadControls.apply) {
      const plaza = selectedPlaza();
      if (editable && plaza?.road && !parcelPoints.length) {
        const road = roadSettings(plaza.outline);
        if (road) {
          roadControls.load(road);
          commit({ ...plan(), parcels: plan().parcels!.map(parcel => parcel === plaza ? { ...plaza, road } : parcel) },
            (road.centerline.length ? road.centerline : road.gates).map(([x, y]) => [x, y, plaza.elevation]));
        }
      }
      return;
    }
    if (button === plazaLab) {
      const parcel = selectedPlaza();
      const url = new URL("./plaza.html", location.href);
      url.hash = encodeURIComponent(JSON.stringify({
        version: 1, frame: { unit: "meter", up: "Z", boundary: "parcel-local" },
        pavingDatum: { worldOrigin: [0, 0], rotationRadians: 0 },
        parcels: [{ id: "study", boundary: roadBoundary(), placement: [0, 0, parcelPoints.length ? elevation(false) : parcel?.elevation],
          program: plazaProgram.value, density: plazaDensity.value }],
      }));
      window.open(url, "_blank", "noopener");
      return;
    }
    if (button === applyPlazaFurnishings) {
      const plaza = selectedPlaza();
      const program = plazaProgram.value as Parcel["program"];
      const density = plazaDensity.value as Parcel["density"];
      if (editable && plaza && plaza.use !== "indoor" && !parcelPoints.length
          && (plaza.use !== "road" || density !== "none") && (plaza.program !== program || plaza.density !== density)) {
        commit({ ...plan(), parcels: plan().parcels!.map(parcel => parcel === plaza ? { ...plaza, program, density } : parcel) });
      }
      return;
    }
    if (button === applyIndoor) {
      const plaza = selectedPlaza();
      const finish = (indoorFinish.value || undefined) as Parcel["finish"];
      if (editable && plaza?.use === "indoor" && !parcelPoints.length && plaza.finish !== finish) {
        commit({ ...plan(), parcels: plan().parcels!.map(parcel => parcel === plaza ? { ...plaza, finish } : parcel) });
      }
      return;
    }
    if (button === applyDeckFinish || button === toggleDeckSurface) {
      const deck = savedDeck.value ? plan().parcels?.[Number(savedDeck.value)] : undefined;
      if (editable && deck && deck.kind === tool) {
        const finish = (deckFinish.value || undefined) as Parcel["finish"];
        if (button === applyDeckFinish && (!isDeck(deck.kind) || parcelPoints.length || deck.finish === finish)) return;
        const updated = button === applyDeckFinish ? { ...deck, finish } : { ...deck, hidden: !deck.hidden };
        commit({ ...plan(), parcels: plan().parcels!.map(parcel => parcel === deck ? updated : parcel) });
      }
      return;
    }
    if (button === toggleBuildingCollision || button === toggleBuildingEntrance) {
      const building = savedBuilding.value ? plan().parcels?.[Number(savedBuilding.value)] : undefined;
      if (editable && tool === "building" && building?.kind === "building" &&
          (button === toggleBuildingCollision || !building.procedural)) {
        const updated = button === toggleBuildingCollision ? { ...building, visualOnly: !building.visualOnly }
          : { ...building, closed: !building.closed };
        commit({ ...plan(), parcels: plan().parcels!.map(parcel => parcel === building ? updated : parcel) });
      }
      return;
    }
    if (button === removeWall) {
      const removed = savedWall.value ? Number(savedWall.value) : -1;
      if (editable && plan().runs?.[removed]?.kind === "wall") {
        savedWall.value = "";
        openingWall.value = "";
        removeRun(removed);
      }
      return;
    }
    if (button === applyWallFinish || button === toggleWallSurface || button === toggleWallWindows) {
      const wall = savedWallRun();
      if (editable && tool === "wall" && wall) {
        const updated = { ...wall };
        if (button === applyWallFinish) {
          const finish = (wallFinish.value || undefined) as Run["finish"];
          if (start || wall.finish === finish) return;
          updated.finish = finish;
        } else if (button === toggleWallSurface) updated.hidden = !wall.hidden;
        else if (wall.openings) {
          const hidden = wall.openings.some(opening => opening.kind === "window" && !opening.hidden);
          updated.openings = wall.openings.map(opening => opening.kind === "window" ? { ...opening, hidden } : opening);
        }
        commit({ ...plan(), runs: plan().runs!.map(run => run === wall ? updated : run) });
      }
      return;
    }
    if (button.dataset.action === "add-vertex") {
      const point: Point = [rounded(measure("vertex-x").valueAsNumber), rounded(measure("vertex-y").valueAsNumber)];
      if (tool === "marker") placeMarker(point);
      else if (tool === "prop") {
        if (drawsPropRoute()) addPropNode(point);
        else placeProp(point);
      }
      else if (tool === "plant") placePlant(point);
      else if (tool === "light") placeLight(point);
      else if (selectedKit()) placeProceduralBuilding(point);
      else if (usesWaypoints()) addWaypoint(point);
      else if (isRun(tool)) setSpanPoint(tool, point);
      else if (roadMode() !== "outline") addRoadPoint(point);
      else if (outlines() && Number.isFinite(elevation(false))) addOutlinePoint(point);
      return;
    }
    start = undefined;
    parcelPoints = [];
    pathPoints = [];
    propRoutePoints = [];
    editingPath = undefined;
    editingSpan = undefined;
    editingMarker = undefined;
    editingProp = undefined;
    editingPlant = undefined;
    editingLight = undefined;
    if (button.dataset.tool) tool = button.dataset.tool as Tool;
    if (button === clear) commit({ ...plan(), finish: undefined });
    if (button === blank) {
      tool = "rectangle";
      commit({ pads: [] });
    }
    if (button === undo || button === redo) {
      clearPendingGuide();
      index += button === undo ? -1 : 1;
      loadSelectedWallFinish();
      loadSelectedPlaza();
      publish();
      if (tool === "water") loadWaterSettings();
    }
    render();
  });
  window.addEventListener("keydown", event => {
    if (mobileReview.matches) return;
    if ((event.target as HTMLElement | null)?.closest("input, textarea, select, button")) return;
    const mode = roadMode();
    if (mode !== "outline" && event.key === "Escape") {
      roadControls.drawing.value = "outline";
      render();
      return;
    }
    if (mode !== "outline" && event.key === "Backspace") {
      event.preventDefault();
      roadControls.removeLast(mode);
      showRoadGuide();
      return;
    }
    if (drawsPropRoute() && propRoutePoints.length) {
      if (event.key === "Enter") { event.preventDefault(); closePropRoute(); }
      if (event.key === "Escape") { propRoutePoints = []; render(); }
      if (event.key === "Backspace") { event.preventDefault(); propRoutePoints.pop(); render(); }
      return;
    }
    if (!parcelPoints.length && !pathPoints.length && !editingPath) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (usesWaypoints()) closeWaypointPath();
      else closeParcel();
    }
    if (event.key === "Escape") { parcelPoints = []; pathPoints = []; editingPath = undefined; render(); }
    if (event.key === "Backspace" && !editingPath) {
      event.preventDefault();
      if (usesWaypoints()) { dropWaypoint(); return; }
      parcelPoints.pop();
      if (tool === "building") renderFrontEdges();
      updateOutlineActions();
      preview(parcelPoints.map(([x, y]) => [x, y, elevation(false)]));
    }
  });
  material.addEventListener("change", () => {
    const finish = plan().finish;
    if (editable && finish) commit({ ...plan(), finish: { ...finish, material: material.value as Finish } });
  });
  measure("doorway").addEventListener("change", render);
  for (const [option, other] of [["wall-visual", "wall-collision"], ["wall-collision", "wall-visual"],
    ["stair-visual", "stair-hidden"], ["stair-hidden", "stair-visual"]]) {
    measure(option).addEventListener("change", () => { if (measure(option).checked) measure(other).checked = false; });
  }
  measure("wall-turn").addEventListener("change", render);
  buildingKit.addEventListener("change", () => {
    parcelPoints = [];
    const kit = selectedKit();
    if (kit) {
      for (const name of ["width", "depth", "floors"] as const) {
        const input = measure(`kit-${name}`);
        const { min, step, max } = kit[name];
        input.min = String(min);
        input.max = String(max ?? (step === undefined ? min : 1e7));
        input.step = String(step ?? "any");
        input.readOnly = step === undefined;
        input.value = name === "floors" ? (buildingKit.value === "framed-window-office" ? "4" : "") : String(min);
      }
      measure("kit-seed").value = "";
      kitShell.replaceChildren(new Option("Solid", ""), ...(kit.shells ?? []).map(shell => new Option(shellLabels[shell], shell)));
    }
    preview();
    render();
  });
  plazaPaving.addEventListener("change", render);
  plazaUse.addEventListener("change", render);
  roadControls.drawing.addEventListener("change", render);
  roadControls.element.addEventListener("toggle", render);
  roadControls.element.addEventListener("input", () => showRoadGuide());
  openingType.addEventListener("change", render);
  savedWall.addEventListener("change", () => {
    if (savedWallRun()) coordinates.open = false;
    loadSelectedWallFinish();
    render();
  });
  savedBuilding.addEventListener("change", render);
  waterOutline.addEventListener("change", () => { reuseWater.disabled = !waterOutline.value; });
  savedWater.addEventListener("change", () => {
    parcelPoints = [];
    loadWaterSettings();
    render();
    const water = selectedWater();
    if (water) preview([...water.outline, water.outline[0]].map(([x, y]) => [x, y, water.elevation]));
  });
  savedDeck.addEventListener("change", () => {
    loadSelectedPlaza();
    const deck = savedDeck.value ? plan().parcels?.[Number(savedDeck.value)] : undefined;
    if (deck && isDeck(deck.kind)) deckFinish.value = deck.finish ?? "";
    render();
  });
  pathMode.addEventListener("change", () => { start = undefined; pathPoints = []; editingPath = undefined; editingSpan = undefined; render(); });
  pathChoice.addEventListener("change", editSavedPath);
  savedSpan.addEventListener("change", editSavedSpan);
  savedMarker.addEventListener("change", selectSavedMarker);
  savedProp.addEventListener("change", selectSavedProp);
  for (const control of [propLightReceiver, propDedicated, propLightmapDensity]) {
    control.addEventListener("change", updateSavedPropLighting);
  }
  plantAsset.addEventListener("change", render);
  savedPlant.addEventListener("change", selectSavedPlant);
  savedLight.addEventListener("change", selectSavedLight);
  pathPoint.addEventListener("change", loadPointCoordinates);
  measure("path-rounding").addEventListener("input", () => showWaypointPath());
  for (const control of [routeStart, routeEnd]) control.addEventListener("change", () => { addRoute.disabled = !routeSelection(); });
  for (const control of [cutoutHost, cutoutShape]) control.addEventListener("change", () => {
    start = undefined;
    parcelPoints = [];
    pathPoints = [];
    editingPath = undefined;
    editingMarker = undefined;
    savedCutout.value = "";
    render();
  });
  savedCutout.addEventListener("change", () => {
    start = undefined;
    parcelPoints = [];
    render();
  });
  source.addEventListener("input", sync);
  function orbit(): void {
    tool = "orbit";
    if (pointer !== undefined && viewport.hasPointerCapture(pointer)) viewport.releasePointerCapture(pointer);
    pointer = undefined;
    start = undefined;
    parcelPoints = [];
    render();
  }
  function updateReviewMode(): void {
    if (mobileReview.matches) orbit();
  }
  mobileReview.addEventListener("change", updateReviewMode);
  render();
  return { sync, selectProperties, editBuilding: (location: Parameters<typeof inspectBuilding>[0]) => inspectBuilding(location, true),
    replaceSource, setCompanionProps, clearPendingGuide, appearance, showSource: () => sourceVisible(true), orbit, dispose: () => {
    mobileReview.removeEventListener("change", updateReviewMode);
    overlay.removeFromParent();
    ground.dispose();
    draft.geometry.dispose();
    pending.geometry.dispose();
    roadGuide.geometry.dispose();
    lineMaterial.dispose();
    markers.geometry.dispose();
    markers.material.dispose();
  } };
}
