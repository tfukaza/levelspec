import type { Parameter, ParameterValue } from "../browser/runtime/authoring.ts";
import { isItemProfile, type Point, type Prop, type propAssets } from "./level-plan-source.ts";
import { ParameterControls } from "./studio/parameters.ts";
import { isItemRoute } from "./studio/route-parameter.ts";
import column from "../crates/engine/src/studiospec/assets/industrial/factory-column.geometry.json";
import wall from "../crates/engine/src/studiospec/assets/industrial/factory-wall.geometry.json";
import wallRun from "../crates/engine/src/studiospec/assets/industrial/factory-wall-run.geometry.json";
import pipeFence from "../crates/engine/src/studiospec/assets/industrial/pipe-fence.geometry.json";
import cladding from "../crates/engine/src/studiospec/assets/industrial/ribbed-profile.geometry.json";
import member from "../crates/engine/src/studiospec/assets/industrial/steel-member.geometry.json";
import desk from "../crates/engine/src/studiospec/assets/industrial/workstation.geometry.json";
import pallets from "../crates/engine/src/studiospec/assets/plaza/pallets.geometry.json";
import bollard from "../crates/engine/src/studiospec/assets/plaza/bollard.geometry.json";
import bench from "../crates/engine/src/studiospec/assets/wood/bench.geometry.json";
import gallery from "../crates/engine/src/studiospec/assets/window/courtyard-window.geometry.json";

const declarations: Record<keyof typeof propAssets, Record<string, { type: string }>> = {
  "@standard/industrial/factory-column.prefab.json": column.parameters,
  "@standard/industrial/factory-wall.prefab.json": wall.parameters,
  "@standard/industrial/factory-wall-run.prefab.json": wallRun.parameters,
  "@standard/industrial/pipe-fence.prefab.json": pipeFence.parameters,
  "@standard/industrial/ribbed-profile.prefab.json": cladding.parameters,
  "@standard/industrial/steel-member.prefab.json": member.parameters,
  "@standard/industrial/workstation.prefab.json": desk.parameters,
  "@standard/plaza/pallets.prefab.json": pallets.parameters,
  "@standard/plaza/bollard.prefab.json": bollard.parameters,
  "@standard/wood/bench.prefab.json": bench.parameters,
  "@standard/window/courtyard-window.prefab.json": gallery.parameters,
};

type ProfileParameter = { name: string; label: string; default: Point[] };
type PropParameters = { scalars: Parameter[]; profiles: ProfileParameter[] };
type PropValues = NonNullable<Prop["parameters"]>;

function controls(declared: unknown): PropParameters {
  const scalars: Parameter[] = [];
  const profiles: ProfileParameter[] = [];
  if (!declared || typeof declared !== "object" || Array.isArray(declared)) return { scalars, profiles };
  for (const [name, field] of Object.entries(declared)) {
    if (!field || typeof field !== "object") continue;
    const label = name.replace(/([a-z])([A-Z])/g, "$1 $2");
    const value = field.default;
    if (field.type === "points" && isItemProfile(value)) profiles.push({ name, label, default: value });
    else if (field.type === "route" && isItemRoute(value)) scalars.push({ ...field, name, label });
    else if (["number", "integer", "boolean", "choice", "color"].includes(field.type)) {
      if (field.type === "choice" && (!Array.isArray(field.choices) || !field.choices.every((option: unknown) => typeof option === "string"))) continue;
      if (typeof value !== "boolean" && typeof value !== "string" && !Number.isFinite(value) &&
        !(Array.isArray(value) && value.length === 3 && value.every(Number.isFinite))) continue;
      scalars.push({ ...field, name, label });
    }
  }
  return { scalars, profiles };
}

export function assetParameters(asset: string): PropParameters {
  return controls(Object.hasOwn(declarations, asset) ? declarations[asset as keyof typeof declarations] : undefined);
}

export function companionParameters(bytes: Uint8Array): PropParameters | undefined {
  let source: { format?: string; version?: number; parameters?: unknown };
  try {
    source = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch { return; }
  if (source?.format !== "studiospec-geometry" || source.version !== 1) return;
  return controls(source.parameters);
}

export class PropParameterControls {
  private readonly scalarControls: ParameterControls;
  private readonly scalars = document.createElement("div");
  private readonly profiles = document.createElement("div");

  constructor(host: HTMLElement, private readonly change: (name: string, value: PropValues[string]) => void) {
    this.scalarControls = new ParameterControls(this.scalars, change);
    host.append(this.scalars, this.profiles);
  }

  get valid(): boolean { return this.profiles.querySelector("textarea:invalid") === null && this.scalars.querySelector("textarea:invalid") === null; }

  show({ scalars, profiles }: PropParameters, values: PropValues): void {
    const scalarValues: Record<string, ParameterValue> = {};
    for (const { name } of scalars) {
      const value = values[name];
      if (value !== undefined && !isItemProfile(value)) scalarValues[name] = value;
    }
    this.scalarControls.show(scalars, scalarValues);
    this.scalars.hidden = !scalars.length && profiles.length > 0;
    this.profiles.replaceChildren(...profiles.map(profile => this.profileControl(profile, values[profile.name])));
  }

  private profileControl(profile: ProfileParameter, value: PropValues[string] | undefined): HTMLElement {
    const label = document.createElement("label");
    label.className = "level-plan-prop-profile";
    label.textContent = `${profile.label} · XY pairs in metres`;
    const input = document.createElement("textarea");
    input.rows = 4;
    input.dataset.parameter = profile.name;
    const points = isItemProfile(value) ? value : profile.default;
    input.value = `[
${points.map(pair => `  ${JSON.stringify(pair)}`).join(",\n")}
]`;
    const validate = () => {
      let points: unknown;
      try { points = JSON.parse(input.value); } catch { /* Report malformed point lists below. */ }
      if (isItemProfile(points)) {
        input.setCustomValidity("");
        this.change(profile.name, points);
      } else input.setCustomValidity("Enter 3 to 64 pairs of XY coordinates in JSON.");
    };
    input.addEventListener("input", validate);
    label.append(input);
    return label;
  }
}
