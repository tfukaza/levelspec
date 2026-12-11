import { generateStoaAml } from "../../../projects/klali-stoa-modern-industrial/generate-stoa.ts";
import { stoaViews } from "../../../projects/klali-stoa-modern-industrial/views.ts";
import delivery from "../../../projects/klali-stoa-modern-industrial/.superspec-graphics-delivery.json?raw";
import { graphicsDeliveryAsset, worldProjectSettingsAsset } from "../../browser/model/world-project-settings.ts";
import type { LevelSource } from "../level-source-project.ts";

const companions = import.meta.glob<string>("../../../projects/klali-stoa-modern-industrial/*.{prefab.json,geometry.json,lighting.ts}",
  { import: "default", query: "?raw", eager: true });

/** Build the editable project from its measured survey inside the authoring worker. */
self.onmessage = () => {
  try {
    const encoder = new TextEncoder();
    const assets: LevelSource["assets"] = Object.fromEntries(Object.entries(companions).map(([path, text]) =>
      [path.slice(path.lastIndexOf("/") + 1), encoder.encode(text)]));
    assets[worldProjectSettingsAsset] = encoder.encode(JSON.stringify({views: stoaViews}));
    assets[graphicsDeliveryAsset] = encoder.encode(delivery);
    self.postMessage({source: generateStoaAml(), assets} satisfies LevelSource,
      {transfer: Object.values(assets).map(bytes => bytes.buffer as ArrayBuffer)});
  } catch (error) {
    self.postMessage({error: error instanceof Error ? error.message : String(error)});
  }
};
