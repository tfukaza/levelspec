import { neutralColorAdjustment, parsePostProcessingProfile, type PostProcessingProfile } from "#render-engine";

/** World Studio is the first authoring surface for the renderer's portable profile. */
export function postProcessingControls(anchor: Element, change: (profile: PostProcessingProfile) => void) {
  const panel = document.createElement("details");
  panel.className = "post-processing-controls";
  const title = document.createElement("summary");
  title.textContent = "Post-processing";
  panel.append(title);
  anchor.after(panel);

  const mode = document.createElement("select");
  for (const [value, label] of [
    ["graphics", "Graphics default"], ["none", "Off"], ["fxaa", "FXAA"],
    ["msaa", "MSAA"], ["smooth", "Smooth"],
  ]) mode.add(new Option(label, value));

  function field(name: string, input: HTMLInputElement | HTMLSelectElement) {
    const row = document.createElement("div");
    const label = document.createElement("label");
    input.id = "post-processing-" + name.toLowerCase().replaceAll(" ", "-");
    label.htmlFor = input.id;
    label.textContent = name;
    row.append(label, input);
    panel.append(row);
  }
  field("Anti-aliasing", mode);
  function strengthField(name: string) {
    const input = document.createElement("input");
    input.type = "range";
    input.min = "0";
    input.max = "1";
    input.step = "0.05";
    field(name, input);
    return input;
  }
  const strength = strengthField("Extra Smooth AA");
  const inputs = ([
    ["brightness", "Brightness", 2], ["contrast", "Contrast", 2], ["saturation", "Saturation", 2],
    ["shadowLift", "Shadow lift", 1],
  ] as const).map(([key, label, max]) => {
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.max = String(max);
    input.step = "any";
    input.required = true;
    field(label, input);
    return { key, input };
  });
  const crt = strengthField("CRT strength");

  function show(profile?: PostProcessingProfile) {
    mode.value = profile?.antialiasing ?? "graphics";
    strength.value = String(profile?.smoothStrength ?? 0);
    crt.value = String(profile?.crtStrength ?? 0);
    strength.disabled = mode.value !== "smooth" && mode.value !== "graphics";
    for (const { key, input } of inputs) input.value = String(profile?.colorAdjustment?.[key] ?? neutralColorAdjustment[key]);
  }
  panel.addEventListener("change", event => {
    strength.disabled = mode.value !== "smooth" && mode.value !== "graphics";
    if (event.target instanceof HTMLInputElement && !event.target.reportValidity()) return;
    if (inputs.some(({ input }) => !input.validity.valid)) return;
    const colorAdjustment = Object.fromEntries(inputs
      .filter(({ key, input }) => key !== "shadowLift" || input.valueAsNumber > 0)
      .map(({ key, input }) => [key, input.valueAsNumber]));
    change(parsePostProcessingProfile({ version: 1, antialiasing: mode.value,
      ...(strength.valueAsNumber > 0 ? { smoothStrength: strength.valueAsNumber } : {}),
      ...(crt.valueAsNumber > 0 ? { crtStrength: crt.valueAsNumber } : {}),
      colorAdjustment }));
  });
  show();
  return show;
}
