import { architectureAttribute } from "../browser/model/aml-root.ts";
import type { SourceLocation } from "../browser/model/packet.ts";
import { maxBuildingSeed, proceduralBuildAttributes, proceduralBuildData, proceduralKit, proceduralKitId, shellLabels } from "./level-plan-source.ts";

const fields: Record<string, readonly string[]> = {
  building: ["floors", "height", "seed", "front-edge"],
  floor: ["elevation", "thickness", "seed", "density"],
  slab: ["elevation", "thickness"],
  roof: ["elevation", "thickness"],
  wall: ["height", "thickness"],
  box: ["width", "depth", "height"],
  opening: ["width", "height"],
  stairs: ["width", "thickness"],
  ramp: ["width", "thickness"],
};
const managedFields: Record<string, readonly string[]> = {
  floor: ["elevation", "density"], box: ["width", "depth"],
  opening: ["width", "height"], stairs: ["width"], ramp: ["width", "thickness"],
};
const openingTag = /^<([a-z-]+)(?=\s|\/?>)(?:[^"'<>]|"[^"]*"|'[^']*')*>/;

function setAttribute(tag: string, name: string, value: string, before: readonly string[] = []): string {
  const attribute = architectureAttribute(tag, name);
  if (attribute) {
    if (value === (attribute[2] ?? attribute[3])) return tag;
    return tag.slice(0, attribute.index) + (value ? ` ${name}="${value}"` : "")
      + tag.slice(attribute.index! + attribute[0].length);
  }
  if (!value) return tag;
  for (const next of before) {
    const attribute = architectureAttribute(tag, next);
    if (attribute) return tag.slice(0, attribute.index) + ` ${name}="${value}"` + tag.slice(attribute.index);
  }
  return tag.replace(/\s*\/?>$/, end => ` ${name}="${value}"${end}`);
}

const proceduralAttributeOrder = ["floors", "height", "seed", "shell", "collidable"];

function generatedPlacement(tag: string, managed: boolean) {
  const object = new DOMParser().parseFromString(tag.replace(/\/?\s*>$/, "/>"), "application/xml").documentElement;
  try {
    const request = JSON.parse(object.getAttribute("build") ?? "");
    const kit = proceduralKitId(request.generator);
    if (kit && request.parameters && typeof request.parameters === "object") {
      if (!managed) {
        const expected = proceduralBuildData(kit,request.parameters,request.seed,request.context);
        if (!expected || expected.prefab !== JSON.stringify(JSON.parse(object.getAttribute("prefab") ?? ""))) return;
      }
      return {kit, parameters:request.parameters as Record<string,unknown>, seed:request.seed as number | undefined,
        context:request.context as Record<string,unknown> | undefined};
    }
  } catch { return; }
}

export function levelInspector(parent: HTMLElement, source: HTMLTextAreaElement, commit: (next: string) => void,
  owns: (offset: number) => boolean = () => false) {
  const details = document.createElement("details");
  details.className = "level-inspector";
  details.hidden = true;
  const summary = document.createElement("summary");
  summary.textContent = "Properties";
  const form = document.createElement("form");
  details.append(summary, form);
  parent.append(details);

  let selected: { source: string; tag: string; offset: number; managed: boolean; lightmap: boolean; procedural: boolean;
    generated?: ReturnType<typeof generatedPlacement> } | undefined;
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!selected || source.value !== selected.source) return;
    const { tag, offset, managed, lightmap, procedural } = selected;
    let updated = tag;
    const values = new FormData(form);
    if (lightmap) {
      updated = setAttribute(updated, "baked-lighting", String(values.get("baked-lighting") ?? ""),
        ["dedicated-lightmap", "lightmap-texels-per-meter"]);
      updated = setAttribute(updated, "dedicated-lightmap", values.has("dedicated-lightmap") ? "true" : "",
        ["lightmap-texels-per-meter"]);
      updated = setAttribute(updated, "lightmap-texels-per-meter", String(values.get("lightmap-texels-per-meter") ?? ""));
      for (const name of ["baked-lighting", "dedicated-lightmap", "lightmap-texels-per-meter"]) values.delete(name);
    }
    if (selected.generated) {
      const {kit,parameters,seed,context} = selected.generated;
      const revised = {...parameters};
      for (const [name,input] of values) {
        if (name === "seed" || typeof input !== "string") continue;
        if (!input) delete revised[name];
        else revised[name] = name === "shell" ? input : Number(input);
      }
      const seedInput = values.get("seed");
      try {
        const baked = proceduralBuildAttributes(kit,revised,seedInput === null ? seed : seedInput ? Number(seedInput) : undefined,context);
        if (!baked) return;
        updated = setAttribute(setAttribute(updated,"build",baked.build),"prefab",baked.prefab);
      } catch (error) {
        const output = form.querySelector("output")!;
        output.textContent = error instanceof Error ? error.message : String(error);
        return;
      }
    } else for (const [name, input] of values) {
      if (typeof input !== "string" || (!input && !(procedural && ["shell", "floors", "seed"].includes(name)))) continue;
      const numeric = name !== "density" && name !== "shell";
      if (input && numeric && !Number.isFinite(Number(input))) return;
      const value = input && managed && numeric ? String(Number(input)) : input;
      const index = proceduralAttributeOrder.indexOf(name);
      updated = setAttribute(updated, name, value, managed && procedural && index >= 0 ? proceduralAttributeOrder.slice(index + 1) : []);
    }
    if (managed && tag.startsWith("<opening") && updated !== tag) {
      const center = architectureAttribute(updated, "center");
      const height = architectureAttribute(updated, "height");
      const prior = architectureAttribute(tag, "height");
      if (center && height && prior) {
        const [station, previousCenter] = (center[2] ?? center[3]).split(" ");
        const sill = Math.round((Number(previousCenter) - Number(prior[2] ?? prior[3]) / 2) * 1000) / 1000;
        updated = updated.slice(0, center.index) + ` center="${station} ${sill + Number(height[2] ?? height[3]) / 2}"`
          + updated.slice(center.index! + center[0].length);
      }
    }
    if (updated !== tag) commit(source.value.slice(0, offset) + updated + source.value.slice(offset + tag.length));
  });

  return (location: SourceLocation | undefined) => {
    const offset = location?.offset ?? 0;
    if (location && selected?.source === source.value && selected.offset === offset) return;
    const match = location && openingTag.exec(source.value.slice(offset));
    const managed = !!match && owns(offset);
    const lightmap = !!match && ["object", "visual-item", "visual-mesh"].includes(match[1]);
    const src = match && architectureAttribute(match[0], "src");
    const generated = match?.[1] === "object" && architectureAttribute(match[0],"build")
      ? generatedPlacement(match[0],managed) : undefined;
    const kitId = generated?.kit ?? (match?.[1] === "building" && src ? proceduralKitId(src[2] ?? src[3]) : undefined);
    const kit = kitId ? proceduralKit(kitId) : undefined;
    const names = match && (kit ? ["width", "depth", "floors", "seed",
      ...(generated?.parameters.height !== undefined || architectureAttribute(match[0], "height") ? ["height"] : []),
      ...(kit.shells ? ["shell"] : [])]
      : managed && match[1] === "building"
        ? ["floors", "height", "front-edge", "seed"].filter(name => name === "floors" || architectureAttribute(match[0], name))
        : managed && managedFields[match[1]] || fields[match[1]]);
    if ((!names && !lightmap) || !match) {
      selected = undefined;
      details.hidden = true;
      return;
    }
    const tag = match[0];
    selected = { source: source.value, tag, offset, managed, lightmap, procedural: !!kit, generated };
    details.hidden = false;
    const id = architectureAttribute(tag, "id");
    summary.textContent = `Properties · ${id?.[2] ?? id?.[3] ?? match[1]}`;
    form.replaceChildren();
    for (const name of names ?? []) {
      const attr = architectureAttribute(tag, name);
      const value = generated ? String((name === "seed" ? generated.seed : generated.parameters[name]) ?? "") : attr?.[2] ?? attr?.[3] ?? "";
      const label = document.createElement("label");
      label.textContent = name.replace(/-/g, " ");
      if (name === "density" || name === "shell") {
        const input = document.createElement("select");
        input.add(new Option(name === "shell" ? "Solid" : "Default", name === "shell" && value === "solid" ? "solid" : ""));
        if (name === "shell") {
          for (const shell of kit?.shells ?? []) input.add(new Option(shellLabels[shell], shell));
        } else {
          for (const option of ["none", "sparse", "standard", "dense"]) input.add(new Option(option, option));
        }
        input.name = name;
        input.value = value;
        label.append(input);
      } else {
        const input = document.createElement("input");
        input.name = name;
        input.type = "number";
        input.step = ["floors", "front-edge", "seed"].includes(name) ? "1" : "any";
        if (managed && name === "floors") input.min = "1";
        if (name === "seed" && (kit || match[1] === "building")) {
          input.min = "0";
          input.max = String(maxBuildingSeed);
        }
        if (kit && (name === "width" || name === "depth" || name === "floors")) {
          const { min, max, step } = kit[name];
          input.min = String(min);
          input.max = String(max ?? (step === undefined ? min : 1e7));
          input.step = String(step ?? "any");
          input.readOnly = step === undefined;
          input.required = managed && name !== "floors";
        }
        input.value = value;
        input.placeholder = "Default";
        label.append(input);
      }
      form.append(label);
    }
    if (lightmap) {
      const value = (name: string) => {
        const attribute = architectureAttribute(tag, name);
        return attribute?.[2] ?? attribute?.[3] ?? "";
      };
      const receiver = document.createElement("select");
      receiver.name = "baked-lighting";
      receiver.add(new Option("Asset default", ""));
      receiver.add(new Option("Surface lightmap", "surface"));
      receiver.add(new Option("Probes", "probes"));
      receiver.value = value(receiver.name);
      const dedicated = document.createElement("input");
      dedicated.type = "checkbox";
      dedicated.name = "dedicated-lightmap";
      dedicated.checked = value(dedicated.name) === "true";
      const density = document.createElement("input");
      density.type = "number";
      density.min = "1";
      density.max = "1024";
      density.step = "any";
      density.name = "lightmap-texels-per-meter";
      density.value = value(density.name);
      density.placeholder = "Scene density";
      const update = () => {
        dedicated.disabled = receiver.value === "probes" || value("dynamic") === "true";
        if (dedicated.disabled) dedicated.checked = false;
        density.disabled = !dedicated.checked;
      };
      receiver.addEventListener("change", update);
      dedicated.addEventListener("change", update);
      update();
      for (const [text, input] of [
        ["Light receiver", receiver],
        ["Dedicated lightmap", dedicated],
        ["Lightmap texels per meter", density],
      ] as const) {
        const label = document.createElement("label");
        label.textContent = text;
        label.append(input);
        form.append(label);
      }
    }
    const apply = document.createElement("button");
    apply.textContent = "Apply";
    form.append(apply);
    if (generated) form.append(document.createElement("output"));
  };
}
