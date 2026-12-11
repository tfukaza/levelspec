import { checkPrefab, type ObjectDefinition } from "../studiospec/src/prefab.ts";
import { libraryKey } from "../browser/runtime/library-key.ts";
import { mountSourceAssetStudio, type OpenAssetScene } from "./source-asset-studio.ts";
import { BuildRegistry, ObjectEdit } from "../studiospec/src/build.ts";
import { generators } from "../plugins/generators.ts";

const sources = import.meta.glob<string>("../crates/engine/src/studiospec/assets/**/*.prefab.json",
  {eager:true, query:"?raw", import:"default"});
const starters = Object.entries(sources).flatMap(([path, source]) => {
  const key = libraryKey(path);
  const prefab = JSON.parse(source);
  checkPrefab(prefab, key);
  // Site and floor profiles take their outline or section from an authored AML level.
  const needsSite = prefab.root.components?.some(c => c.type === "construction.generate" &&
    (c.config?.settings as {input?: string} | undefined)?.input !== "building");
  return needsSite ? [] : [{key, source, label: key.slice("@standard/".length, -".prefab.json".length)}];
});

function hierarchy(source: HTMLTextAreaElement, create: (name: string, text: string) => void) {
  const element = document.createElement("fieldset");
  const title = document.createElement("legend");
  title.textContent = "Prefab hierarchy";
  const object = document.createElement("select");
  object.setAttribute("aria-label", "Game object");
  const component = document.createElement("select");
  component.setAttribute("aria-label", "Component");
  const configuration = document.createElement("textarea");
  configuration.setAttribute("aria-label", "Component configuration");
  configuration.spellcheck = false;
  const apply = document.createElement("button");
  apply.type = "button";
  apply.textContent = "Apply to definition";
  const builder = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = "Generate prefab";
  const generator = document.createElement("select");
  generator.setAttribute("aria-label", "Build generator");
  for (const key of [...generators.keys()].sort()) generator.add(new Option(key, key));
  const parameters = document.createElement("textarea");
  parameters.setAttribute("aria-label", "Generator parameters");
  parameters.value = "{}";
  const generate = document.createElement("button");
  generate.type = "button";
  generate.textContent = "Build prefab";
  const status = document.createElement("output");
  status.setAttribute("role", "status");
  const edit = new ObjectEdit(new BuildRegistry(generators));
  generate.onclick = async () => {
    const key = generator.value;
    try {
      await edit.update({generator:key, parameters:JSON.parse(parameters.value)}, prefab => {
        create(prefab.root.id + ".prefab.json", JSON.stringify(prefab, null, 2) + "\n");
        status.value = "Built " + prefab.root.id;
      });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) status.value = String(error);
    }
  };
  builder.append(summary, generator, parameters, generate, status);
  element.append(title, object, component, configuration, apply, builder);
  const nodes = new Map<string, ObjectDefinition>();
  let draft: unknown;
  function showComponent() {
    const chosen = nodes.get(object.value)?.components?.find(entry => entry.id === component.value);
    apply.disabled = configuration.disabled = !chosen;
    configuration.value = chosen ? JSON.stringify(chosen.config ?? {}, null, 2) : "";
    configuration.setCustomValidity("");
  }
  function showObject() {
    const old = component.value;
    component.replaceChildren(...(nodes.get(object.value)?.components ?? []).map(c => new Option(c.id + " · " + c.type, c.id)));
    if ([...component.options].some(c => c.value === old)) component.value = old;
    component.disabled = !component.options.length;
    showComponent();
  }
  object.onchange = showObject;
  component.onchange = showComponent;
  apply.onclick = () => {
    const selected = nodes.get(object.value)?.components?.find(entry => entry.id === component.value);
    if (!selected) return;
    try {
      const config: unknown = JSON.parse(configuration.value);
      if (!config || Array.isArray(config) || typeof config !== "object") throw Error("Configuration must be a JSON object.");
      selected.config = config as Record<string, unknown>;
      source.value = JSON.stringify(draft, null, 2) + "\n";
      source.dispatchEvent(new Event("input"));
    } catch (error) {
      configuration.setCustomValidity(String(error));
      configuration.reportValidity();
    }
  };
  return {element, sync() {
    nodes.clear();
    const prior = object.value;
    object.replaceChildren();
    try {
      draft = JSON.parse(source.value);
      checkPrefab(draft);
      const visit = (node: ObjectDefinition, path: string) => {
        nodes.set(path, node);
        object.add(new Option(path, path));
        for (const child of node.children ?? []) visit(child, path + "/" + child.id);
      };
      visit(draft.root, draft.root.id);
      if (nodes.has(prior)) object.value = prior;
      element.disabled = false;
    } catch { element.disabled = true; }
    showObject();
  }};
}

export function mountPrefabStudio(anchor: HTMLElement, open: OpenAssetScene) {
  mountSourceAssetStudio(anchor, open, {
    title:"Prefabs · StudioSpec", studioClass:"prefab-studio", starterLabel:"Catalog prefab", starters,
    initialKey:"@standard/gates/garden.prefab.json", accepts:name => name.endsWith(".prefab.json"),
    openLabel:"Open prefab and companions", sourceLabel:"Prefab source", sourceId:"prefab-source",
    downloadLabel:"Download prefab", missingEntry:"Select one .prefab.json and its companions.",
    controls:hierarchy,
    scene(name, text, companions) {
      // The authored filename and companion namespace stay intact. XML serialization escapes it.
      const doc = new DOMParser().parseFromString('<architecture version="1" id="prefab-studio"><object id="preview"/></architecture>', "application/xml");
      doc.documentElement.firstElementChild!.setAttribute("src", name);
      return {source:new XMLSerializer().serializeToString(doc),
        assets:{...companions, [name]:new TextEncoder().encode(text)}};
    },
  });
}
