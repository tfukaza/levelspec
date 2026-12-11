import { parseLodSelectionPolicy, type LodSelectionPolicy } from "../../adapters/three/src/lodPolicy.ts";
import { parseCameraSequence, type CameraSequence } from "./camera-sequence.ts";

export const worldProjectSettingsAsset = ".superspec-project-settings.json";
export const graphicsDeliveryAsset = ".superspec-graphics-delivery.json";

type SavedView = {
  id: string;
  position: number[];
  target: number[];
  fov?: number;
  projection?: "perspective" | "orthographic";
  appearance?: string;
  frameAspect?: number;
};

type ProjectSettings = {
  lodPolicy?: LodSelectionPolicy;
  lightingProfiles?: { label: string; entry: string }[];
  views?: SavedView[];
  planarReflectionFloor?: string;
  cameraSequence?: CameraSequence;
};

export function readWorldProjectSettings(bytes?: Uint8Array): ProjectSettings {
  if (!bytes) return {};
  const settings = JSON.parse(new TextDecoder().decode(bytes)) as ProjectSettings;
  if (!settings || typeof settings !== "object" || Array.isArray(settings))
    throw Error("Invalid World Studio project settings.");
  const { lightingProfiles, views, planarReflectionFloor } = settings;
  if (settings.cameraSequence !== undefined) parseCameraSequence(settings.cameraSequence);
  if (lightingProfiles !== undefined && (!Array.isArray(lightingProfiles)
      || !lightingProfiles.every(choice => !!choice && typeof choice.label === "string" && choice.label
        && typeof choice.entry === "string" && choice.entry)))
    throw Error("Invalid World Studio lighting choices.");
  const point = (value: unknown) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
  if (views !== undefined && (!Array.isArray(views)
      || !views.every(view => !!view && typeof view.id === "string" && view.id
        && point(view.position) && point(view.target))))
    throw Error("Invalid World Studio camera views.");
  if (planarReflectionFloor !== undefined && (typeof planarReflectionFloor !== "string"
      || !planarReflectionFloor.trim() || planarReflectionFloor.length > 128))
    throw Error("Invalid World Studio reflection floor.");
  return settings.lodPolicy === undefined ? settings : { ...settings, lodPolicy: parseLodSelectionPolicy(settings.lodPolicy) };
}
