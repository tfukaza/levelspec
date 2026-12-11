import type { AmlSelection } from "./open-aml.ts";
import { mountSourceAssetStudio, type OpenAssetScene } from "./source-asset-studio.ts";
import { FOLIAGE_STARTERS } from "../generated/contracts/index.ts";
import { plantPrefab } from "../plugins/treespec/build.ts";
import { growthControls } from "../plugins/treespec/controls.ts";
import { planTreeGrowth } from "../plugins/treespec/growth.ts";

function specimen(name: string, source: string, companions: Record<string, Uint8Array>): AmlSelection {
  const plant = plantPrefab(name.endsWith(".grass.json") ? { src: name, width: 2, depth: 1.5 } : { src: name });
  const encode = new TextEncoder();
  return {
    source: '<architecture version="1" id="tree-studio" validation="premap" theme="standard-painterly">\n'
      + '  <object id="specimen" src="specimen.prefab.json"/>\n</architecture>',
    assets: { ...companions, [name]: encode.encode(name.endsWith(".tree.json") ? planTreeGrowth(source) : source),
      "specimen.prefab.json": encode.encode(JSON.stringify(plant)) },
  };
}

function controls(editor: HTMLTextAreaElement) {
  const settings = document.createElement("details");
  const heading = document.createElement("summary");
  heading.textContent = "Growth controls";
  const fields = document.createElement("div");
  settings.append(heading, fields);
  function syncControls() {
    fields.replaceChildren();
    for (const field of growthControls(editor.value)) {
      const label = document.createElement("label");
      const value = document.createElement("input");
      value.type = "number";
      value.step = "any";
      value.value = field.value;
      label.append(field.label, value);
      fields.append(label);
      value.onchange = () => {
        if (!Number.isFinite(value.valueAsNumber)) return;
        const numeric = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value.value)
          ? value.value : String(value.valueAsNumber);
        editor.setRangeText(numeric, field.start, field.end, "preserve");
        editor.dispatchEvent(new Event("input"));
      };
    }
  }
  return { element: settings, sync: syncControls };
}

/** The specialist editor previews, validates and exports the ordinary placed prefab. */
export function mountTreeStudio(anchor: HTMLElement, open: OpenAssetScene) {
  mountSourceAssetStudio(anchor, open, {
    title: "TreeSpec · StudioSpec",
    studioClass: "tree-studio",
    starterLabel: "Foliage starter",
    starters: FOLIAGE_STARTERS,
    initialKey: "@standard/trees/painterly/boxwood-mound.tree.json",
    accepts: name => /\.(tree|grass)\.json$/.test(name),
    openLabel: "Open TreeSpec and companions",
    sourceLabel: "TreeSpec source",
    sourceId: "treespec-source",
    downloadLabel: "Download TreeSpec",
    missingEntry: "Select one .tree.json or .grass.json definition alongside its companions.",
    scene: specimen, controls,
  });
}
