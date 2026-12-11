import "./style.css";
import { nativeLoading as loading } from "./published-loading.ts";
import { initialLightingEntry, isLightingSlot, latestLighting } from "./project-lighting.ts";
import { postProcessingQueryKey, type PostProcessingProfile } from "#render-engine/profiles";
import { readWorldProjectSettings, worldProjectSettingsAsset } from "../browser/model/world-project-settings.ts";
import { sequenceCompanions, type CameraSequence } from "../browser/model/camera-sequence.ts";

const query = new URLSearchParams(location.search);
const gltf = query.get("gltf");
const slot = gltf ? null : query.get("bakedProject");
if (gltf || slot) {
  if (slot) window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
  const status = document.querySelector<HTMLOutputElement>("#status")!;
  const host = document.querySelector<HTMLElement>("#viewport")!;
  loading.start("scene", "Opening the published scene…");
  document.querySelector("header label")?.remove();
  document.querySelector("#export")?.remove();
  document.querySelector("#walk")?.remove();
  document.querySelector(".caption")?.remove();
  void Promise.all([import("./native-published.ts"), slot ? latestLighting(slot) : undefined])
    .then(async ([{ showPublishedGltf }, build]) => {
      if (gltf) return showPublishedGltf(new URL(gltf, location.href), host, status, query, loading);
      if (!slot || !build) throw Error("Studio has yet to build lighting for this project.");
      const [{ readWorldProject }, { resolveStudioPostProcessing, studioPostProcessingAsset }] = await Promise.all([
        import("./lighting-builds.ts"), import("../browser/model/studio-post-processing.ts"),
      ]);
      const base = new URL(`/lighting-builds/${slot}/`, location.href);
      // A link that states its post-processing needs neither the scene text nor the project's profile.
      const stated = query.has(postProcessingQueryKey);
      const { source, assets } = await readWorldProject(base, () => true, undefined,
        stated ? [worldProjectSettingsAsset] : [studioPostProcessingAsset, worldProjectSettingsAsset], !stated);
      const postProcessing: PostProcessingProfile | undefined = stated ? undefined
        : resolveStudioPostProcessing(source, assets[studioPostProcessingAsset]);
      const sequence = readWorldProjectSettings(assets[worldProjectSettingsAsset]).cameraSequence;
      const sequenceAssets = async (plan: CameraSequence) => {
        const keys = sequenceCompanions(plan);
        return keys.length ? (await readWorldProject(base, () => true, undefined, keys, false)).assets : {};
      };
      const entry = initialLightingEntry(build.tiers).split("/").map(encodeURIComponent).join("/");
      const url = new URL(`/lighting-builds/${slot}/${build.generation}/${entry}`, location.href);
      return showPublishedGltf(url, host, status, query, loading, { slot, generation: build.generation, tiers: build.tiers, postProcessing, sequence, sequenceAssets });
    })
    .catch(loading.fail);
} else {
  const project = query.get("studioProject");
  if (query.get("scene") || (project && isLightingSlot(project))) loading.start("scene", "Opening the scene viewer…");
  void import("./native.ts").catch(loading.fail);
}
