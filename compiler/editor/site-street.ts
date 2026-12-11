import { editBuildingAttributes, readBuildingSource, type AmlElement } from "./level-building-source.ts";
import { fittedParcels, fittedMarkup, sitePoints, type SitePoint } from "./site-plaza-source.ts";
import type { StreetChange } from "./site-street-worker.ts";
import type { SurveyParcel } from "../tools/plaza-generator/parcel-input.ts";

const coordinates = (points: SitePoint[]) => points.map(p => p.map(n => Number(n.toFixed(6))).join(" ")).join("; ");

/** Author a single continuous road across existing floor parcels and retain each floor's source, transform and finish. */
export function streetControls(source: HTMLTextAreaElement, commit: (text: string) => boolean) {
  const details = document.createElement("details");
  details.className = "site-street";
  details.innerHTML = `<summary>Shared street</summary><form>
    <label>World centerline (XY metres)<textarea name="centerline" rows="2" required placeholder="0 8; 20 8; 42 12"></textarea></label>
    <label>Elevation (m)<input name="elevation" type="number" step="any" value="0" required></label>
    <label>Street width (m)<input name="width" type="number" step="any" min="2" max="12" value="6" required></label>
    <button type="button" aria-pressed="false">Draw centerline</button>
    <button type="submit">Apply street</button><output aria-live="polite"></output></form>`;
  const form = details.querySelector("form")!;
  const draw = form.querySelector<HTMLButtonElement>('[type="button"]')!;
  const output = form.querySelector("output")!;
  const line = form.querySelector("textarea")!;
  let drawing = false;
  let worker: Worker | undefined;
  function drawMode(active: boolean) {
    drawing = active;
    draw.setAttribute("aria-pressed", String(active));
  }
  function cancel() {
    worker?.terminate();
    worker = undefined;
    drawMode(false);
  }
  draw.onclick = () => { drawMode(!drawing); if (drawing) output.value = "Pick the street stations on the site plan."; };
  details.ontoggle = () => { if (!details.open) cancel(); };
  form.oninput = cancel;
  form.onsubmit = event => {
    event.preventDefault();
    cancel();
    const original = source.value;
    const document = readBuildingSource(original);
    if (!document) { output.value = "Correct the AML syntax before drawing a street."; return; }
    const nodes = new Map<string, AmlElement>();
    const parcels: SurveyParcel[] = [];
    const fits = new Map(fittedParcels(original).map(parcel => [parcel.request.id, parcel]));
    for (const [id,{request}] of fits) parcels.push({id, boundary:request.boundary, placement:[0,0,request.elevation ?? 0],
      program:request.program, keepClear:request.keepClear?.flat()});
    const profiles = new Map(document.nodes.filter(n => n.element.tagName === "profile").map(n => [n.element.id, n.element]));
    let sidewalkReach = 0;
    for (const node of document.nodes) {
      const floor = node.element;
      if (floor.tagName !== "floor" || floor.parentElement !== document.root.element || !floor.id ||
          floor.hasAttribute("frame") || floor.hasAttribute("scale") || floor.hasAttribute("rotation") ||
          ![null, "road", "plaza"].includes(floor.getAttribute("use"))) continue;
      const profile = profiles.get(floor.getAttribute("profile") ?? "");
      if (profile?.children.length) continue;
      const boundary = sitePoints(floor.getAttribute("points") ?? profile?.getAttribute("points") ?? null);
      const position = (floor.getAttribute("position") ?? "0 0 0").trim().split(/\s+/).map(Number);
      if (boundary.length < 3 || position.length !== 3 || !position.every(Number.isFinite)) continue;
      const program = floor.getAttribute("program") === "garden" ? "garden" : "industrial";
      const z = position[2] + Number(floor.getAttribute("elevation"));
      const keepClear = sitePoints(floor.getAttribute("keep-clear"));
      parcels.push({id: floor.id, boundary, placement:[position[0], position[1], z], program, keepClear});
      nodes.set(floor.id, node);
      sidewalkReach = Math.max(sidewalkReach, Number(floor.getAttribute("sidewalk-left")), Number(floor.getAttribute("sidewalk-right")));
    }
    const width = Number(new FormData(form).get("width"));
    const elevation = Number(new FormData(form).get("elevation"));
    const road = { centerline: sitePoints(line.value), width, elevation, sidewalkReach };
    try {
      const pending = new Worker(new URL("./site-street-worker.ts", import.meta.url), {type:"module"});
      worker = pending;
      output.value = "Fitting street and pedestrian crossings…";
      pending.onmessage = ({data}: MessageEvent<{changes?:StreetChange[]; progress?:string; error?:string}>) => {
        if (worker !== pending) return;
        if (original !== source.value) { cancel(); return; }
        if (data.progress) { output.value = data.progress; return; }
        cancel();
        if (!data.changes?.length) { output.value = data.error ?? "The road needs a floor crossing."; return; }
        try {
          const changes = data.changes.map(route => {
            const record = fits.get(route.id);
            if (record && route.fit) return { start:record.start, end:record.end,
              markup:fittedMarkup(route.fit.request, record.floor, route.fit.geometry, record) };
            const node = nodes.get(route.id)!;
            if (node.element.getAttribute("density") === "none") throw Error("Choose furnishings for the crossing in " + route.id + ".");
            const attributes = { circulation:"crossing", gates:coordinates(route.gates),
              centerline:coordinates(route.centerline), "path-width":String(width), "walk-gates":coordinates(route.walkGates) };
            const edited = editBuildingAttributes(original, node, attributes);
            return { start:node.start, end:node.end, markup:edited.slice(node.start, node.end + edited.length - original.length) };
          }).sort((a,b) => b.start-a.start);
          let next = original;
          for (const {start,end,markup} of changes) next = next.slice(0,start) + markup + next.slice(end);
          if (commit(next)) output.value = "Connected " + changes.length + " floor parcels.";
        } catch (error) { output.value = error instanceof Error ? error.message : String(error); }
      };
      pending.onerror = event => { if (worker === pending) { cancel(); output.value = event.message || "Road fitting failed."; } };
      const fitted = new Map([...fits].map(([id,{request,aml,hash}]) => [id,{request,aml,hash}]));
      pending.postMessage({parcels, road, fitted});
    } catch (error) { cancel(); output.value = String(error); }
  };
  return {
    details, cancel,
    point(p: SitePoint) {
      if (!drawing || !details.open) return false;
      line.value = [line.value.trim(), coordinates([p])].filter(Boolean).join("; ");
      return true;
    },
  };
}
