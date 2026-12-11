import "./graphics-controls.css";
import { DEFAULT_BOUNCE_FILTER, GRAPHICS_PRESETS, GRAPHICS_RENDER_SCALE, graphicsParameterOverrides, isGraphicsPreset, resolveRenderProfile,
  writeLookOverrides, writeRenderProfile, type RenderProfile, type GraphicsOverrides, type IndirectStyle, type GraphicsPreset,
  type LookOverrides, type LookSlot, type ResolvedRenderProfile } from "#render-engine";
import type { RustScene } from "../browser/renderer/scene.ts";
import { loadRenderProfileFile } from "#render-engine/profiles";
import { selectStudioProfile, studioCaptureContext, studioNamedRenderProfile, studioProfileOption, studioRenderProfiles } from "./studio-render-profiles.ts";

export async function loadRenderProfile(query: URLSearchParams): Promise<ResolvedRenderProfile> {
  const source = query.get("profile");
  if (source === null) return resolveRenderProfile(undefined, query);
  const named = studioNamedRenderProfile(source);
  if (named) return resolveRenderProfile(named, query);
  if (source.trimStart().startsWith("{")) return resolveRenderProfile(JSON.parse(source), query) as ResolvedRenderProfile;
  return loadRenderProfileFile(new URL(source, location.href), query);
}

export function installGraphicsControls(anchor: HTMLElement, initial: ResolvedRenderProfile,
  apply: (profile: RenderProfile) => ResolvedRenderProfile | void): void {
  let active = initial;
  const stated = (): RenderProfile => active.profile;
  const row = document.createElement("div");
  row.className = "graphics-control-row";
  const label = document.createElement("label");
  const preset = document.createElement("select");
  for (const p of studioRenderProfiles) preset.add(new Option(p.label, p.option));
  preset.value = studioProfileOption(active.profile) ?? active.preset;
  preset.setAttribute("aria-label", "Graphics");
  preset.addEventListener("change", () => {
    commit(selectStudioProfile(stated(), preset.value));
  });
  label.append("Graphics ", preset);

  const details = document.createElement("details");
  details.className = "graphics-controls";
  const summary = document.createElement("summary");
  summary.textContent = "Graphics options";
  const form = document.createElement("form");
  const scale = document.createElement("input");
  scale.type = "number";
  scale.min = String(GRAPHICS_RENDER_SCALE.min * 100);
  scale.max = String(GRAPHICS_RENDER_SCALE.max * 100);
  scale.step = "any";
  scale.value = String(Number((active.settings.renderScale * 100).toFixed(6)));
  form.append(labeled("Render scale (%)", scale));

  const density = document.createElement("input");
  density.type = "number";
  density.min = "12.5"; density.max = "100"; density.step = "any";
  form.append(labeled("Maximum texture density (%)", density));
  const mesh = document.createElement("select");
  for (const [value, label] of [["", "Use preset"], ["0", "Authored"], ["1", "Skip finest level"], ["2", "Skip two finest levels"], ["3", "Ultra (when supplied)"]])
    mesh.add(new Option(label, value));
  for (let level = 3; level <= 8; level++) mesh.add(new Option(`LOD${level}`, "lod:" + level));
  form.append(labeled("Maximum mesh detail", mesh));
  const material = document.createElement("select");
  material.add(new Option("Use preset", ""));
  for (let level = 0; level <= 8; level++) material.add(new Option(`LOD${level}`, String(level)));
  form.append(labeled("Maximum material detail", material));
  function displayCeilings() {
    const assets = stated().overrides?.assets;
    density.placeholder = String((active.settings.maxTextureDensity ?? 1) * 100);
    density.value = assets?.texelDensity === undefined ? "" : String(assets.texelDensity * 100);
    const explicit = stated().meshLevelOffset;
    mesh.value = explicit === undefined ? assets?.geometryDetail === undefined ? "" : String(assets.geometryDetail)
      : explicit <= 2 ? String(explicit) : "lod:" + explicit;
    material.value = stated().materialLevelOffset === undefined ? "" : String(stated().materialLevelOffset);
  }
  displayCeilings();

  const groups = { geometry: "Geometry LOD", materials: "Material detail", shadows: "Shadows" } as const;
  const fields = Object.entries(groups).map(([name, text]) => {
    const group = name as keyof typeof groups;
    const select = presetSelect();
    form.append(labeled(text, select));
    return [group, select] as const;
  });
  const button = document.createElement("button");
  button.textContent = "Apply";
  form.append(button);
  form.addEventListener("submit", event => {
    event.preventDefault();
    const renderScale = scale.valueAsNumber / 100;
    const overrides: GraphicsOverrides = {
      ...(Number.isFinite(renderScale) ? { renderScale } : {}),
      ...Object.fromEntries(fields.flatMap(([group, select]) => isGraphicsPreset(select.value) ? [[group, select.value]] : [])),
    };
    const profile = stated();
    const merged = layered(profile.overrides ?? {}, graphicsParameterOverrides(overrides));
    const { texelDensity, geometryDetail, ...rest } = merged.assets ?? {};
    const { meshLevelOffset, materialLevelOffset, ...base } = profile;
    const selectedLevel = mesh.value.startsWith("lod:") ? Number(mesh.value.slice(4)) : undefined;
    commit({ ...base,
      ...(selectedLevel !== undefined && { meshLevelOffset: selectedLevel }),
      ...(material.value !== "" && { materialLevelOffset: Number(material.value) }),
      overrides: { ...merged, assets: { ...rest,
      ...(density.value !== "" && { texelDensity: density.valueAsNumber / 100 }),
      ...(mesh.value !== "" && selectedLevel === undefined && { geometryDetail: Number(mesh.value) as 0 | 1 | 2 | 3 }) } } });
  });
  const file = document.createElement("input");
  file.type = "file";
  file.accept = ".json,application/json";
  const problem = document.createElement("output");
  problem.className = "graphics-profile-error";
  problem.setAttribute("role", "status");
  problem.hidden = true;
  file.onchange = async () => {
    const selected = file.files?.[0];
    if (!selected) return;
    try {
      const loaded = resolveRenderProfile(JSON.parse(await selected.text()));
      problem.hidden = true;
      commit(loaded.profile);
    } catch (cause) {
      problem.textContent = cause instanceof Error ? cause.message : String(cause);
      problem.hidden = false;
    } finally {
      file.value = "";
    }
  };
  const save = document.createElement("button");
  save.type = "button";
  save.textContent = "Save profile";
  save.onclick = () => {
    const profile = { ...stated(), platform: active.platform };
    const href = URL.createObjectURL(new Blob([JSON.stringify(profile, null, 2) + "\n"], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = href;
    link.download = "render-profile.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  };
  form.append(labeled("Load profile", file), save, problem);
  details.append(summary, form);
  row.append(label, details);
  anchor.before(row);

  function commit(profile: RenderProfile) {
    const next = apply(profile);
    if (!next) return;
    active = next;
    preset.value = studioProfileOption(next.profile) ?? next.preset;
    scale.value = String(Number((next.settings.renderScale * 100).toFixed(6)));
    displayCeilings();
    details.open = false;
  }
}

/** Authoring uses the same profile without restarting the editor, compiler, or camera. */
export function connectAuthoringGraphics(anchor: HTMLElement, scene: Pick<RustScene, "setGraphicsProfile">,
  onProfile?: (profile: ResolvedRenderProfile) => void): void {
  const error = document.createElement("output");
  error.className = "graphics-profile-error";
  error.hidden = true;
  anchor.before(error);
  const apply = (profile: ResolvedRenderProfile) => {
    scene.setGraphicsProfile(profile, settings => studioCaptureContext(profile, settings));
    if (profile.diagnostics.instrumentation.gpuProbe) Object.assign(window, { __scene: scene });
    onProfile?.(profile);
  };
  const install = (profile: ResolvedRenderProfile) => {
    apply(profile);
    installGraphicsControls(error, profile, draft => {
      try {
        const next = resolveRenderProfile(draft) as ResolvedRenderProfile;
        apply(next);
        const url = new URL(location.href);
        writeRenderProfile(url.searchParams, next.profile);
        history.replaceState(history.state, "", url);
        error.hidden = true;
        return next;
      } catch (cause) {
        showError(cause);
      }
    });
  };
  const showError = (cause: unknown) => {
    error.textContent = cause instanceof Error ? cause.message : String(cause);
    error.hidden = false;
  };
  const query = new URLSearchParams(location.search);
  void loadRenderProfile(query).catch(cause => {
    query.delete("graphics");
    showError(cause);
    return resolveRenderProfile(undefined, query);
  }).then(install).catch(showError);
}

export function navigateGraphicsProfile(query: URLSearchParams, profile: RenderProfile): void {
  writeRenderProfile(query, profile);
  location.search = query.toString();
}

export function installBounceFilterControls(anchor: HTMLElement, graphics: ResolvedRenderProfile,
  authored: IndirectStyle["filter"], share: () => URLSearchParams): void {
  const row = document.createElement("div");
  row.className = "graphics-control-row";
  const details = document.createElement("details");
  details.className = "graphics-controls";
  const summary = document.createElement("summary");
  summary.textContent = "GI filter";
  const form = document.createElement("form");
  const settings = [
    // Placeholders: the scene style's filter (`indirect.filter`), else the filter's defaults.
    ["bounceFilterStrength", "Strength (0 = off)", 0, 1, authored?.strength ?? DEFAULT_BOUNCE_FILTER.strength],
    ["bounceFilterWidth", "Width (m)", .05, 2, authored?.width ?? DEFAULT_BOUNCE_FILTER.width],
    ["bounceFilterStroke", "Stroke length (m)", .1, 4, authored?.stroke ?? DEFAULT_BOUNCE_FILTER.stroke],
  ] as const;
  const fields = settings.map(([key, label, min, max, authored]) => {
    const input = document.createElement("input");
    input.type = "number";
    input.min = String(min);
    input.max = String(max);
    input.step = "any";
    input.placeholder = String(authored);
    const value = graphics.diagnostics.materials[key];
    if (value !== undefined) input.value = String(value);
    form.append(labeled(label, input));
    return [key, input] as const;
  });
  const button = document.createElement("button");
  button.textContent = "Apply";
  form.append(button);
  form.addEventListener("submit", event => {
    event.preventDefault();
    const profile = graphics.profile;
    const diagnostics = profile.diagnostics;
    const materials = { ...diagnostics?.materials };
    for (const [key, input] of fields) {
      if (input.value === "") delete materials[key];
      else materials[key] = input.valueAsNumber;
    }
    navigateGraphicsProfile(share(), { ...profile, diagnostics: { ...diagnostics, materials } });
  });
  details.append(summary, form);
  row.append(details);
  anchor.before(row);
}

/** The WebGPU viewer's per-slot style choices and existing link overrides. */
export type PaintControls = {
  readonly overrides: Readonly<LookOverrides>;
  readonly slots: readonly { slot: LookSlot; look: string; ids: readonly string[] }[];
};

export function installPaintControls(anchor: HTMLElement, graphics: ResolvedRenderProfile, paint: PaintControls,
  share: () => URLSearchParams): void {
  const row = document.createElement("div");
  row.className = "graphics-control-row";
  const details = document.createElement("details");
  details.className = "graphics-controls";
  const summary = document.createElement("summary");
  summary.textContent = "Style diagnostics";
  const form = document.createElement("form");
  const selects = paint.slots.filter(slot => slot.ids.length > 1).map(({ slot, look, ids }) => {
    const select = document.createElement("select");
    for (const id of new Set([look, ...ids])) select.add(new Option(id, id));
    select.value = look;
    form.append(labeled(slot, select));
    return [slot, look, select] as const;
  });
  const apply = document.createElement("button");
  apply.textContent = "Apply";
  const reset = document.createElement("button");
  reset.type = "button";
  reset.textContent = "Reset to scene";
  form.append(apply, reset);
  const navigate = (value: string | undefined) => {
    const profile = graphics.profile, diagnostics = profile.diagnostics;
    const effects: Record<string, unknown> = { ...diagnostics?.effects, paint: value };
    if (value === undefined) delete effects.paint;
    navigateGraphicsProfile(share(), { ...profile, diagnostics: { ...diagnostics, effects } });
  };
  form.addEventListener("submit", event => {
    event.preventDefault();
    const overrides = { ...paint.overrides };
    // Preserve existing link overrides while applying changes to the selected slots.
    for (const [slot, look, select] of selects) if (select.value !== look) overrides[slot] = select.value;
    navigate(writeLookOverrides(overrides));
  });
  reset.addEventListener("click", () => navigate(undefined));
  details.append(summary, form);
  row.append(details);
  anchor.before(row);
}

function layered<T>(base: T, added: T): T {
  const plain = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object";
  if (!plain(base) || !plain(added)) return added;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(added)) out[key] = key in base ? layered(base[key], value) : value;
  return out as T;
}

function presetSelect(selected?: GraphicsPreset, required = false) {
  const select = document.createElement("select");
  if (!required) select.add(new Option("Use preset", ""));
  for (const preset of GRAPHICS_PRESETS) select.add(new Option(preset.label, preset.id));
  if (selected) select.value = selected;
  return select;
}

function labeled(text: string, input: HTMLElement) {
  const label = document.createElement("label");
  input.setAttribute("aria-label", text);
  label.append(text, input);
  return label;
}
