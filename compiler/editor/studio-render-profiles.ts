import { GRAPHICS_PRESETS, type RenderProfile, type ResolvedRenderProfile } from "#render-engine/profiles";

// Public Studio names follow the menu. Older quality IDs also select historical asset packs.
const lowest: RenderProfile = { version: 1, quality: "very-low", meshLevelOffset: 3, materialLevelOffset: 3 };
export const studioRenderProfiles = [
  { name: "lowest", label: "Lowest", option: "studio:lowest", profile: lowest },
  ...GRAPHICS_PRESETS.map(({ id, label }) => ({
    name: label.toLowerCase().replaceAll(" ", "-"), label, option: id, profile: { version: 1, quality: id } as RenderProfile,
  })),
];

export function studioProfileOption(profile: RenderProfile) {
  return profile.quality === lowest.quality && profile.meshLevelOffset === lowest.meshLevelOffset
    && profile.materialLevelOffset === lowest.materialLevelOffset ? "studio:lowest" : profile.quality;
}

/** Record the Studio menu selection and the resolved inputs the viewport is using. */
export function studioCaptureContext(graphics: ResolvedRenderProfile, settings = graphics.settings) {
  const option = studioProfileOption(graphics.profile) ?? graphics.preset;
  const label = studioRenderProfiles.find(item => item.option === option)!.label;
  return { studioGraphics: { label, option, preset: graphics.preset, platform: graphics.platform,
    profile: graphics.profile, variant: graphics.variant, settings, parameters: graphics.parameters,
    diagnostics: graphics.diagnostics, changed: graphics.changed } };
}

export function studioNamedRenderProfile(source: string): RenderProfile | undefined {
  if (!source.startsWith("studio:")) return;
  const match = studioRenderProfiles.find(p => p.name === source.slice(7));
  if (!match) throw Error("Unknown Studio render profile: " + source);
  return match.profile;
}

export function selectStudioProfile(current: RenderProfile, option: string): RenderProfile {
  const target = studioRenderProfiles.find(p => p.option === option);
  if (!target) throw Error("Unknown Studio graphics selection.");
  if (studioProfileOption(current) === "studio:lowest" && option !== "studio:lowest") {
    const { meshLevelOffset, materialLevelOffset, ...context } = current;
    return { ...context, ...target.profile };
  }
  return { ...current, ...target.profile };
}
