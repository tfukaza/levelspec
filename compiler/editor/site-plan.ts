import type { RustScene } from "../browser/renderer/scene.ts";
import type { SceneBatch, SceneMesh, SourceLocation } from "../browser/model/packet.ts";
import type { FindingDiagnostic } from "../browser/model/validation.ts";
import { featureAt, readSite, snapSurveyPoint, type SiteFeature } from "./site-plan-model.ts";
import { plazaControls } from "./site-plaza-controls.ts";
import { streetControls } from "./site-street.ts";

const svgNS = "http://www.w3.org/2000/svg";

/** Keep one selection across the top-down plan, 3D viewport and AML inspector. */
export function mountSitePlan(source: HTMLTextAreaElement, scene: RustScene, commit: (next: string) => boolean,
  reveal: (location: SourceLocation) => void, editBuilding: (location: SourceLocation) => void) {
  const details = document.createElement("details");
  details.className = "site-plan";
  details.setAttribute("name", "level-builder-panels");
  details.innerHTML = `<summary>Site plan</summary><section class="site-plan-panel">
    <label>Feature <select aria-label="Site feature"></select></label>
    <svg role="img" aria-label="Site plan in metres" preserveAspectRatio="xMidYMid meet"></svg>
    <div class="site-plan-actions"><button type="button">Open feature source</button><button type="button" data-building hidden>Building settings</button></div></section>`;
  const select = details.querySelector("select")!;
  const svg = details.querySelector("svg")!;
  const edit = details.querySelector("button")!;
  const settings = details.querySelector<HTMLButtonElement>("[data-building]")!;
  const plaza = plazaControls(source, commit);
  const street = streetControls(source, commit);
  const panel = details.querySelector("section")!;
  panel.append(plaza.form, street.details);
  svg.addEventListener("click", event => {
    const transform = svg.getScreenCTM();
    if (!transform) return;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
    if (street.point(snapSurveyPoint([point.x, -point.y], site, 7 / Math.hypot(transform.a, transform.b)))) event.stopPropagation();
  }, true);
  const featureShapes = new Map<string, SVGElement>();
  let site: SiteFeature[] = [];
  let currentSource = "";
  let accepted: readonly (SceneMesh | SceneBatch)[] = [];
  let findings: FindingDiagnostic[] = [];
  let selected = "";
  let pickedOffset: number | undefined;

  function selectFeature(id: string, inspect: boolean) {
    const feature = site.find(entry => entry.id === id);
    featureShapes.get(selected)?.classList.remove("selected");
    selected = feature?.id ?? "";
    select.value = selected;
    featureShapes.get(selected)?.classList.add("selected");
    edit.disabled = !feature;
    settings.hidden = !feature?.building;
    plaza.select(feature);
    if (feature && inspect) {
      if (feature.mesh) scene.select(feature.mesh);
      if (feature.bounds) scene.focusBounds(feature.bounds);
    }
  }

  function draw() {
    svg.replaceChildren();
    featureShapes.clear();
    const coordinates = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
    function include(x: number, y: number) {
      coordinates.left = Math.min(coordinates.left, x);
      coordinates.right = Math.max(coordinates.right, x);
      coordinates.top = Math.min(coordinates.top, -y);
      coordinates.bottom = Math.max(coordinates.bottom, -y);
    }
    // The painter draws wide ground first; a small building stays selectable above its floor.
    const order = [...site].sort((a,b) => Number(ground(b)) - Number(ground(a)));
    for (const feature of order) {
      if (!feature.polygons.length) continue;
      const group = document.createElementNS(svgNS, "g");
      group.dataset.feature = feature.id;
      group.classList.add(ground(feature) ? "ground" : "structure");
      const title = document.createElementNS(svgNS, "title");
      title.textContent = feature.id;
      group.append(title);
      const path = document.createElementNS(svgNS, "path");
      let d = "";
      for (const [index, polygon] of feature.polygons.entries()) {
        if (!polygon.length) continue;
        const outline = polygon.map(([x, y]) => { include(x, y); return x + " " + -y; }).join(" L");
        if (index === 0) path.setAttribute("d", "M" + outline + "Z");
        else d += "M" + outline + "Z";
      }
      group.append(path);
      if (feature.road.length || feature.fit?.paint.length) {
        const clip = document.createElementNS(svgNS, "clipPath");
        clip.id = "site-clip-" + feature.start;
        clip.append(path.cloneNode());
        group.append(clip);
        const strokes = [...(feature.fit?.paint ?? [])];
        if (feature.road.length) strokes.unshift({points:feature.road, width:feature.roadWidth});
        for (const stroke of strokes) {
          const line = document.createElementNS(svgNS, "path");
          line.classList.add("street");
          line.setAttribute("clip-path", "url(#" + clip.id + ")");
          line.style.strokeWidth = String(stroke.width);
          line.setAttribute("d", "M" + stroke.points.map(([x,y]) => x + " " + -y).join(" L"));
          group.append(line);
        }
      }
      if (d) {
        const subdivisions = document.createElementNS(svgNS, "path");
        subdivisions.classList.add("details");
        subdivisions.setAttribute("d", d);
        group.append(subdivisions);
      }
      group.onclick = () => selectFeature(feature.id, true);
      svg.append(group);
      featureShapes.set(feature.id, group);
    }
    const markers = [];
    for (const finding of findings) {
      const feature = featureAt(site, finding.source.offset);
      const bounds = finding.spatial?.bounds ?? feature?.bounds;
      const first = feature?.polygons[0]?.[0];
      if (!bounds && !first) continue;
      const x = bounds ? (bounds[0][0] + bounds[1][0]) / 2 : first![0];
      const y = bounds ? (bounds[0][1] + bounds[1][1]) / 2 : first![1];
      include(x, y);
      const marker = document.createElementNS(svgNS, "circle");
      marker.setAttribute("cx", String(x));
      marker.setAttribute("cy", String(-y));
      marker.classList.add("finding");
      marker.setAttribute("role", "button");
      marker.setAttribute("tabindex", "0");
      marker.setAttribute("aria-label", finding.message);
      const inspect = () => {
        if (feature) selectFeature(feature.id, true);
        reveal(finding.source);
        if (finding.spatial) scene.focusBounds(finding.spatial.bounds);
        details.open = false;
      };
      marker.onclick = inspect;
      marker.onkeydown = event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); inspect(); }
      };
      markers.push(marker);
      svg.append(marker);
    }
    const {left, right, top, bottom} = coordinates;
    const extent = Number.isFinite(left) ? Math.max(1, right - left, bottom - top) : 1;
    const pad = extent * 0.06;
    svg.setAttribute("viewBox", Number.isFinite(left) ?
      [left-pad, top-pad, right-left+2*pad, bottom-top+2*pad].join(" ") : "0 0 1 1");
    for (const marker of markers) marker.setAttribute("r", String(extent / 90));
    selectFeature(selected, false);
  }

  /** Delay parsing large scenes until their plan is actually visible. */
  function render() {
    if (!details.open) return;
    site = readSite(currentSource, accepted);
    if (pickedOffset !== undefined) selected = featureAt(site, pickedOffset)?.id ?? "";
    pickedOffset = undefined;
    select.replaceChildren(new Option("Select a feature", ""), ...site.map(feature => new Option(feature.id + " · " + feature.kind, feature.id)));
    draw();
  }
  select.onchange = () => selectFeature(select.value, true);
  edit.onclick = () => {
    const feature = site.find(entry => entry.id === selected);
    if (feature) { details.open = false; reveal(feature.location); }
  };
  settings.onclick = () => {
    const feature = site.find(entry => entry.id === selected);
    if (feature?.building) { details.open = false; editBuilding(feature.location); }
  };
  details.ontoggle = () => { if (details.open) render(); };
  return {
    details,
    cancel() { plaza.cancel(); street.cancel(); },
    document(text: string, objects: readonly (SceneMesh | SceneBatch)[] = []) {
      if (text !== currentSource) { findings = []; pickedOffset = undefined; plaza.cancel(); street.cancel(); }
      currentSource = text; accepted = objects;
      render();
    },
    findings(next: FindingDiagnostic[]) { findings = next; if (details.open) draw(); },
    picked(location?: SourceLocation) {
      if (details.open) selectFeature(location ? featureAt(site, location.offset)?.id ?? "" : "", false);
      else pickedOffset = location?.offset;
    },
    dispose() { plaza.cancel(); street.cancel(); },
  };
}

/** Floors and plazas form the background of the top-down feature picker. */
function ground(feature: SiteFeature): boolean {
  return ["floor", "slab", "plaza", "water"].includes(feature.kind);
}
