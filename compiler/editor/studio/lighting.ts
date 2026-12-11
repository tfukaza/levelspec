import { DEFAULT_INDIRECT_LIGHTING, DEFAULT_LIGHTING, DEFAULT_OCCLUSION, STYLE_GRASS_BLUR_LIMITS, LightingError, StyleError, defaultLighting,
  defaultStyle, hexFromLinear, linearFromHex, parseLighting, parseStyle, sunAngles, sunDirection, sunOf,
  type Light, type Lighting, type Style } from "#render-engine";

/** What the panel edits: the scene's physical light and the style it is drawn in. */
export interface Scene { lighting: Lighting; style: Style }

/** One control of the panel: where it sits, what it shows of a record and how its value changes one. */
interface Control {
  id: string;
  label: string;
  /** Said on hover, where the label alone does not say what the value means. */
  hint?: string;
  group: "Sun" | "Sun shadow" | "Ambient and environment" | "Indirect light bake" | "Look" | "Occlusion" | "Image" | "Camera";
  kind: "number" | "range" | "color" | "check" | "choice";
  /** Hints for the input; the record's own validation decides what is admitted. */
  min?: number; max?: number; step?: number;
  choices?: string[];
  /** Needs the sun: disabled while the record has no light. */
  sun?: boolean;
  read(scene: Scene): number | string | boolean;
  /** Writes the control's value into a draft of the scene. `panel` reads sibling controls (the two sun angles). */
  write(scene: Scene, value: number | string | boolean, panel: LightingPanel): void;
}

const degrees = (radians: number): number => radians * 180 / Math.PI;
const rounded = (value: number, digits = 4): number => Number(value.toFixed(digits));
/** The draft's sun; controls that use it are disabled without one. */
const sun = (lighting: Lighting): Light => sunOf(lighting)!;

const CONTROLS: Control[] = [
  { id: "lighting-sun", label: "Sun", group: "Sun", kind: "check",
    read: ({ lighting }) => sunOf(lighting) !== undefined,
    write: ({ lighting }, value, panel) => { lighting.lights = value ? [panel.lastSun()] : []; } },
  { id: "lighting-azimuth", label: "Azimuth (°)", hint: "Where the sun stands, turning from +X toward +Y about +Z.", group: "Sun", kind: "number", min: 0, max: 360, step: 1, sun: true,
    read: ({ lighting }) => rounded(sunAngles(sun(lighting).direction).azimuth, 2),
    write: ({ lighting }, value, panel) => { sun(lighting).direction = sunDirection(Number(value), panel.number("lighting-elevation")); } },
  { id: "lighting-elevation", label: "Elevation (°)", hint: "The sun's height above the ground plane; 90 is overhead.", group: "Sun", kind: "number", min: -90, max: 90, step: 1, sun: true,
    read: ({ lighting }) => rounded(sunAngles(sun(lighting).direction).elevation, 2),
    write: ({ lighting }, value, panel) => { sun(lighting).direction = sunDirection(panel.number("lighting-azimuth"), Number(value)); } },
  { id: "lighting-sun-color", label: "Colour", group: "Sun", kind: "color", sun: true,
    read: ({ lighting }) => `#${hexFromLinear(sun(lighting).color)}`,
    write: ({ lighting }, value) => { sun(lighting).color = linearFromHex(String(value).slice(1)); } },
  { id: "lighting-sun-intensity", label: "Intensity", group: "Sun", kind: "number", min: 0, max: 100, step: 0.1, sun: true,
    read: ({ lighting }) => sun(lighting).intensity,
    write: ({ lighting }, value) => { sun(lighting).intensity = Number(value); } },

  { id: "lighting-shadows", label: "Casts shadows", group: "Sun shadow", kind: "check", sun: true,
    read: ({ lighting }) => sun(lighting).castsShadow,
    write: ({ lighting }, value) => { sun(lighting).castsShadow = Boolean(value); } },
  { id: "lighting-ambient-intensity", label: "Ambient intensity", group: "Ambient and environment", kind: "number", min: 0, max: 100, step: 0.05,
    read: ({ lighting }) => lighting.ambient.intensity,
    write: ({ lighting }, value) => { lighting.ambient.intensity = Number(value); } },
  { id: "lighting-ambient-sky", label: "Sky colour", group: "Ambient and environment", kind: "color",
    read: ({ lighting }) => `#${hexFromLinear(lighting.ambient.sky)}`,
    write: ({ lighting }, value) => { lighting.ambient.sky = linearFromHex(String(value).slice(1)); } },
  { id: "lighting-ambient-ground", label: "Ground colour", group: "Ambient and environment", kind: "color",
    read: ({ lighting }) => `#${hexFromLinear(lighting.ambient.ground)}`,
    write: ({ lighting }, value) => { lighting.ambient.ground = linearFromHex(String(value).slice(1)); } },
  { id: "lighting-environment", label: "Environment", group: "Ambient and environment", kind: "choice", choices: ["studio", "none"],
    read: ({ lighting }) => lighting.environment.source,
    write: ({ lighting }, value) => { lighting.environment.source = String(value); } },
  { id: "lighting-environment-intensity", label: "Environment intensity", group: "Ambient and environment", kind: "number", min: 0, max: 100, step: 0.05,
    read: ({ lighting }) => lighting.environment.intensity,
    write: ({ lighting }, value) => { lighting.environment.intensity = Number(value); } },
  { id: "lighting-environment-rotation", label: "Environment turn (°)", group: "Ambient and environment", kind: "number", min: -360, max: 360, step: 5,
    read: ({ lighting }) => rounded(degrees(lighting.environment.rotation), 2),
    write: ({ lighting }, value) => { lighting.environment.rotation = Number(value) * Math.PI / 180; } },

  { id: "lighting-probe-samples", label: "Probe samples", group: "Indirect light bake", kind: "number", min: 16, max: 512, step: 1,
    hint: "Directional rays per probe per bake pass. Takes effect on the next probe bake.",
    read: ({ lighting }) => (lighting.indirectLighting ?? DEFAULT_INDIRECT_LIGHTING).probeSamples,
    write: ({ lighting }, value) => { (lighting.indirectLighting ??= { ...DEFAULT_INDIRECT_LIGHTING }).probeSamples = Number(value); } },
  { id: "lighting-probe-smoothing", label: "Probe smoothing", group: "Indirect light bake", kind: "number", min: 0, max: 1, step: 0.05,
    hint: "Blend between neighboring visible probes before the painterly filter. Takes effect on the next probe bake.",
    read: ({ lighting }) => (lighting.indirectLighting ?? DEFAULT_INDIRECT_LIGHTING).probeSmoothing,
    write: ({ lighting }, value) => { (lighting.indirectLighting ??= { ...DEFAULT_INDIRECT_LIGHTING }).probeSmoothing = Number(value); } },

  { id: "lighting-shadow-style", label: "Shadow", group: "Look", kind: "choice", choices: ["illustration", "physical"],
    read: ({ style }) => style.shadow.look,
    write: ({ style }, value) => { style.shadow.look = value as Style["shadow"]["look"]; } },
  { id: "lighting-shadow-softness", label: "Softness (m)", group: "Look", kind: "number", min: 0, max: 2, step: 0.002,
    read: ({ style }) => style.shadow.softness,
    write: ({ style }, value) => { style.shadow.softness = Number(value); } },
  { id: "lighting-shadow-darkness", label: "Darkness", group: "Look", kind: "number", min: 0, max: 1, step: 0.05,
    read: ({ style }) => style.shadow.darkness,
    write: ({ style }, value) => { style.shadow.darkness = Number(value); } },
  { id: "lighting-shadow-tint", label: "Tint", group: "Look", kind: "color",
    read: ({ style }) => `#${hexFromLinear(style.shadow.tint)}`,
    write: ({ style }, value) => { style.shadow.tint = linearFromHex(String(value).slice(1)); } },
  { id: "lighting-shadow-tint-strength", label: "Tint strength", group: "Look", kind: "number", min: 0, max: 1, step: 0.02,
    read: ({ style }) => style.shadow.tintStrength,
    write: ({ style }, value) => { style.shadow.tintStrength = Number(value); } },
  { id: "lighting-noise-amount", label: "Noise amount", group: "Look", kind: "number", min: 0, max: 1, step: 0.005,
    read: ({ style }) => style.shadow.noise.amount,
    write: ({ style }, value) => { style.shadow.noise.amount = Number(value); } },
  { id: "lighting-noise-scale", label: "Noise scale (m)", group: "Look", kind: "number", min: 0.01, max: 100, step: 0.1,
    read: ({ style }) => style.shadow.noise.scale,
    write: ({ style }, value) => { style.shadow.noise.scale = Number(value); } },
  { id: "lighting-cast-shadow-filter", label: "Cast shadow filter", group: "Look", kind: "choice", choices: ["standard", "painted"],
    read: ({ style }) => style.shadow.cast,
    write: ({ style }, value) => { style.shadow.cast = value as Style["shadow"]["cast"]; } },

  { id: "lighting-ao", label: "Ambient occlusion", group: "Occlusion", kind: "check",
    read: ({ style }) => style.occlusion !== undefined,
    write: ({ style }, value) => { if (value) style.occlusion ??= { ...DEFAULT_OCCLUSION }; else delete style.occlusion; } },
  { id: "lighting-ao-radius", label: "Radius (m)", group: "Occlusion", kind: "number", min: 0.01, max: 10, step: 0.05,
    read: ({ style }) => (style.occlusion ?? DEFAULT_OCCLUSION).radius,
    write: ({ style }, value) => { (style.occlusion ??= { ...DEFAULT_OCCLUSION }).radius = Number(value); } },
  { id: "lighting-ao-intensity", label: "Intensity", group: "Occlusion", kind: "number", min: 0, max: 4, step: 0.1,
    read: ({ style }) => (style.occlusion ?? DEFAULT_OCCLUSION).intensity,
    write: ({ style }, value) => { (style.occlusion ??= { ...DEFAULT_OCCLUSION }).intensity = Number(value); } },

  { id: "exposure", label: "Exposure", group: "Image", kind: "range", min: 0.25, max: 3, step: 0.05,
    read: ({ lighting }) => lighting.exposure,
    write: ({ lighting }, value) => { lighting.exposure = Number(value); } },
  { id: "lighting-tone-mapping", label: "Tone mapping", group: "Image", kind: "choice", choices: ["aces", "neutral", "none"],
    read: ({ lighting }) => lighting.toneMapping,
    write: ({ lighting }, value) => { lighting.toneMapping = value as Lighting["toneMapping"]; } },
  { id: "camera-grass-blur", label: "Grass blur (px)", group: "Camera", kind: "number", min: 0, max: STYLE_GRASS_BLUR_LIMITS.maxRadiusPixels, step: 0.1,
    hint: "Drawing-buffer pixels. Zero disables the camera filter.",
    read: ({ style }) => style.camera?.grassBlur?.radiusPixels ?? 0,
    write: ({ style }, value) => {
      const camera = style.camera ??= {};
      camera.grassBlur = { ...camera.grassBlur, radiusPixels: Number(value) };
    } },
];

/**
 * The Studio's controls for a project's light and look: the sun, ambient and environment light, exposure and tone
 * mapping (its lighting record, `lighting/record.ts`), and its shadow's look and occlusion (its style).
 * Global and per-light rendering settings of the scene, never part of a material.
 *
 * Every edit makes a draft and admits it with the records' own validation (`parseLighting`, `parseStyle`); an admitted
 * draft goes to `changed`, a refused one is said under the controls and changes nothing. The panel never touches the
 * viewport or the project itself.
 */
export class LightingPanel {
  private scene: Scene = { lighting: defaultLighting(), style: defaultStyle() };
  /** The sun as it last was, so turning it off and on again loses nothing. */
  private sunKept: Light = structuredClone(DEFAULT_LIGHTING.lights[0]);
  private readonly inputs = new Map<string, HTMLInputElement | HTMLSelectElement>();
  private readonly status: HTMLOutputElement;
  private readonly note: HTMLParagraphElement;

  constructor(host: HTMLElement, private readonly changed: (scene: Scene) => void) {
    host.replaceChildren();
    let fields: HTMLElement | undefined, group = "";
    for (const control of CONTROLS) {
      if (control.group !== group) {
        group = control.group;
        const set = document.createElement("fieldset");
        set.className = "lighting-group";
        const legend = document.createElement("legend");
        legend.textContent = group;
        fields = document.createElement("div");
        fields.className = "lighting-fields";
        set.append(legend, fields);
        host.append(set);
      }
      const label = document.createElement("label");
      let input: HTMLInputElement | HTMLSelectElement;
      if (control.kind === "choice") {
        input = document.createElement("select");
        for (const choice of control.choices ?? []) input.add(new Option(choice, choice));
      } else {
        input = document.createElement("input");
        input.type = control.kind === "check" ? "checkbox" : control.kind;
        for (const hint of ["min", "max", "step"] as const) if (control[hint] !== undefined) input.setAttribute(hint, String(control[hint]));
      }
      input.id = control.id;
      if (control.hint) label.title = control.hint;
      if (control.kind === "check") { label.className = "lighting-check"; label.append(input, control.label); }
      else { if (control.kind === "range") label.className = "lighting-wide"; label.append(control.label, input); }
      // A number field reports each keystroke; a refused value is said and the record keeps its last admitted state.
      input.addEventListener(control.kind === "choice" || control.kind === "check" ? "change" : "input", () => this.edit(control));
      this.inputs.set(control.id, input);
      fields!.append(label);
    }
    this.note = document.createElement("p");
    this.note.className = "studio-note";
    this.note.id = "lighting-note";
    this.status = document.createElement("output");
    this.status.id = "lighting-status";
    this.status.setAttribute("role", "status");
    const reset = document.createElement("button");
    reset.id = "lighting-reset";
    reset.className = "quiet compact";
    reset.textContent = "Reset to defaults";
    reset.addEventListener("click", () => { this.sunKept = structuredClone(DEFAULT_LIGHTING.lights[0]); this.accept({ lighting: defaultLighting(), style: defaultStyle() }); });
    host.append(this.note, this.status, reset);
    this.reflect();
  }

  /** Shows a scene's light and look (a project's, on open). */
  show(scene: Scene): void {
    this.scene = structuredClone(scene);
    const kept = sunOf(scene.lighting);
    if (kept) this.sunKept = structuredClone(kept);
    this.refuse();
    this.reflect();
  }

  /** Says what stands between the scene and the picture, if anything. */
  viewer(note: string): void {
    this.note.textContent = note;
    this.note.hidden = !note;
  }

  /** The number a sibling control shows now. */
  number(id: string): number { return (this.inputs.get(id) as HTMLInputElement).valueAsNumber; }
  /** The sun to bring back when it is turned on again. */
  lastSun(): Light { return structuredClone(this.sunKept); }

  private edit(control: Control): void {
    const input = this.inputs.get(control.id)!;
    const value = control.kind === "check" ? (input as HTMLInputElement).checked
      : control.kind === "number" || control.kind === "range" ? (input as HTMLInputElement).valueAsNumber : input.value;
    if (typeof value === "number" && !Number.isFinite(value)) { this.refuse(input, `${control.label} needs a number.`); return; }
    const draft = structuredClone(this.scene);
    control.write(draft, value, this);
    let admitted: Scene;
    try { admitted = { lighting: parseLighting(draft.lighting), style: parseStyle(draft.style) }; }
    catch (error) {
      if (!(error instanceof LightingError || error instanceof StyleError)) throw error;
      this.refuse(input, error.findings.map(finding => `${finding.field} ${finding.message}`).join("; "));
      return;
    }
    this.accept(admitted, input);
  }

  private accept(scene: Scene, edited?: HTMLElement): void {
    this.scene = scene;
    const kept = sunOf(scene.lighting);
    if (kept) this.sunKept = structuredClone(kept);
    this.refuse();
    this.reflect(edited);
    this.changed(structuredClone(scene));
  }

  /** Says why a value was refused and marks its control, or clears both. */
  private refuse(input?: HTMLElement, message = ""): void {
    for (const other of this.inputs.values()) other.removeAttribute("aria-invalid");
    input?.setAttribute("aria-invalid", "true");
    this.status.textContent = message;
    this.status.dataset.state = message ? "error" : "ready";
  }

  /** Puts the record's values in the controls; the one being typed in keeps its text. */
  private reflect(edited?: HTMLElement): void {
    const lit = sunOf(this.scene.lighting) !== undefined;
    for (const control of CONTROLS) {
      const input = this.inputs.get(control.id)!;
      input.disabled = control.sun === true && !lit;
      if (input === edited || input.disabled) continue;
      const value = control.read(this.scene);
      if (control.kind === "check") (input as HTMLInputElement).checked = Boolean(value);
      else input.value = String(typeof value === "number" ? rounded(value, 6) : value);
    }
  }
}
