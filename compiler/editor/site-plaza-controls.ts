import type { PlazaParcelRequest } from "../tools/plaza-generator/fitted-plaza.ts";
import { gardenStyles } from "../tools/plaza-generator/plan-types.ts";
import { fittedMarkup, sitePoints, type SitePoint } from "./site-plaza-source.ts";
import type { SiteFeature } from "./site-plan-model.ts";
import type { FittedGeometry } from "./site-plaza-build.ts";

const formMarkup = `
<label>Boundary (XY metres)<textarea name="boundary" required rows="2"></textarea></label>
<label>Program <select name="program"><option value="industrial">Industrial yard</option><option value="garden">Garden plaza</option></select></label>
<label data-garden>Garden layout <select name="gardenStyle">${Object.entries(gardenStyles).map(([key, name]) =>
  `<option value="${key}">${name}</option>`).join("")}</select></label>
<label>Seed <input name="seed" type="number" min="0" max="4294967295" step="1" required></label>
<label>Furnishings <select name="density"><option value="none">Clear</option><option value="sparse">Sparse</option><option value="standard">Standard</option><option value="dense">Dense</option></select></label>
<label>Circulation <select name="circulation"><option value="open">No fixed entrances</option><option value="crossing">Connect entrances</option></select></label>
<label data-crossing>Entrances (XY metres)<input name="gates" placeholder="0 8; 40 8"></label>
<label data-crossing>Path width (m)<input name="width" type="number" step="any" min="2" max="12" value="6"></label>
<label data-crossing>Route <select name="shape"><option value="direct">Direct</option><option value="sweep">Sweep</option><option value="offset">Offset</option></select></label>
<label data-industrial>Yard use <select name="yard"><option value="logistics">Freight handling</option><option value="port">Port cargo</option><option value="utilities">Utility plant</option><option value="workshop">Workshop</option></select></label>
<label data-industrial>Truck court <select name="court"><option value="none">Through lane</option><option value="parking">Parking turnout</option><option value="offloading">Unloading apron</option></select></label>
<label>Paving <select name="paving"><option value="site">Site default</option><option value="quay-stripe">Striped quay</option><option value="asphalt">Asphalt</option><option value="granite">Granite</option><option value="clay">Clay</option></select></label>
<label>Pattern <select name="pattern"><option value="auto">Automatic</option><option value="staggered">Staggered</option><option value="bands">Bands</option><option value="concrete">Concrete grid</option></select></label>
<button type="submit">Fit plaza</button><output aria-live="polite"></output>`;
const textPoints = (points: readonly SitePoint[]) => points.map(point => point.join(" ")).join("; ");

/** Edit and fit a selected parcel. Each result belongs to the exact source revision that launched it. */
export function plazaControls(source: HTMLTextAreaElement, commit: (next: string) => boolean) {
  const form = document.createElement("form");
  form.className = "site-plaza";
  form.innerHTML = formMarkup;
  const output = form.querySelector("output")!;
  const control = (name: string) => form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement;
  let feature: SiteFeature | undefined;
  let worker: Worker | undefined;
  let authoredSource = "";
  const submit = form.querySelector("button")!;

  function updateFields() {
    const crossing = control("circulation").value === "crossing";
    form.querySelector<HTMLElement>("[data-garden]")!.hidden = control("program").value !== "garden";
    for (const label of form.querySelectorAll<HTMLElement>("[data-crossing]")) label.hidden = !crossing;
    for (const label of form.querySelectorAll<HTMLElement>("[data-industrial]")) label.hidden = !crossing || control("program").value !== "industrial";
    control("gates").disabled = control("width").disabled = !crossing;
    form.querySelector<HTMLOptionElement>('[name="density"] [value="none"]')!.disabled = crossing;
    if (crossing && control("density").value === "none") control("density").value = "sparse";
    control("shape").disabled = !!feature?.request?.centerline?.length ||
      (control("program").value === "garden" && sitePoints(control("gates").value).length !== 2);
  }

  function cancel() {
    worker?.terminate();
    worker = undefined;
    submit.disabled = false;
  }

  function select(next: SiteFeature | undefined) {
    if (feature?.id === next?.id && authoredSource === source.value) return;
    cancel();
    authoredSource = source.value;
    feature = next;
    output.value = "";
    const request = next?.request;
    form.hidden = !request;
    if (!request) return;
    const values = { boundary: textPoints(request.boundary), program: request.program, density: request.density,
      gardenStyle: request.gardenStyle ?? "auto",
      seed: String(request.seed), circulation: request.entrances?.length ? "crossing" : "open",
      gates: textPoints(request.entrances ?? []), width: String(request.pathWidth ?? (request.program === "garden" ? 4.8 : 6)),
      yard: request.yardProgram ?? "logistics", court: request.courtMode ?? "none", shape: request.roadShape ?? "direct",
      paving: request.surfaceMaterial ?? "site", pattern: request.floorPattern ?? "auto" };
    for (const [name, value] of Object.entries(values)) control(name).value = value;
    updateFields();
  }

  form.oninput = () => { cancel(); output.value = ""; updateFields(); };
  form.onsubmit = event => {
    event.preventDefault();
    if (!feature?.request || authoredSource !== source.value) return;
    const selected = feature;
    const original = source.value;
    const inputs = new FormData(form);
    const field = (name: string) => String(inputs.get(name) ?? "");
    const boundary = sitePoints(field("boundary"));
    const crossing = field("circulation") === "crossing";
    const gates = sitePoints(field("gates"));
    if (boundary.length < 3 || (crossing && (field("program") === "garden" ? !gates.length : gates.length !== 2))) {
      output.value = "Enter three or more corners and at least one garden entrance or two yard gates.";
      return;
    }
    const request: PlazaParcelRequest = { ...feature.request, seed: Number(field("seed")), boundary,
      program: field("program") as PlazaParcelRequest["program"], density: field("density") as PlazaParcelRequest["density"],
      surfaceMaterial: field("paving"), floorPattern: field("pattern") as PlazaParcelRequest["floorPattern"] };
    if (request.program === "garden") request.gardenStyle = field("gardenStyle") as PlazaParcelRequest["gardenStyle"];
    else delete request.gardenStyle;
    if (crossing) {
      request.entrances = gates;
      request.pathWidth = Number(field("width"));
      if (gates.length !== 2) {
        delete request.centerline;
        delete request.roadShape;
      } else if (!request.centerline?.length) request.roadShape = field("shape") as PlazaParcelRequest["roadShape"];
      if (request.program === "industrial") {
        request.yardProgram = field("yard") as PlazaParcelRequest["yardProgram"];
        request.courtMode = field("court") as PlazaParcelRequest["courtMode"];
      } else { delete request.yardProgram; delete request.courtMode; }
    } else {
      delete request.entrances; delete request.centerline; delete request.walkGates; delete request.pathWidth; delete request.roadShape;
      delete request.yardProgram; delete request.courtMode;
    }
    cancel();
    try {
      const fitWorker = new Worker(new URL("./site-plaza-worker.ts", import.meta.url), { type: "module" });
      worker = fitWorker;
      submit.disabled = true;
      output.value = "Fitting parcel…";
      fitWorker.onmessage = ({ data }: MessageEvent<{ geometry?: FittedGeometry; error?: string }>) => {
        if (worker !== fitWorker) return;
        cancel();
        if (source.value !== original) return;
        if (!data.geometry) { output.value = data.error ?? "Parcel fit failed."; return; }
        const floor = selected.fit?.floor ?? original.slice(selected.start, selected.end);
        try {
          const markup = fittedMarkup(request, floor, data.geometry, selected.fit);
          if (!commit(original.slice(0, selected.start) + markup + original.slice(selected.end))) output.value = "Could not apply the fitted parcel.";
        } catch (error) { output.value = error instanceof Error ? error.message : String(error); }
      };
      fitWorker.onerror = event => { if (worker === fitWorker) { cancel(); output.value = event.message || "Parcel fit failed."; } };
      const prior = selected.fit;
      fitWorker.postMessage({ request, prior: prior && {request:prior.request, aml:prior.aml, hash:prior.hash} });
    } catch (error) { cancel(); output.value = String(error); }
  };
  form.hidden = true;
  return { form, select, cancel };
}
