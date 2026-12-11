import { architectureAttribute } from "../browser/model/aml-root.ts";
import type { SourceLocation } from "../browser/model/packet.ts";

const fields = [
  ["strength", "Response multiplier", 0, 4],
  ["angle", "Sway (degrees)", 0, 60],
  ["azimuth", "Direction (degrees)", -360, 360],
  ["speed", "Gust speed (m/s)", 0, 100],
  ["scale", "Gust size (m)", 0.001, 10000],
  ["bias", "Direction influence", 0, 1],
  ["flutter", "Flutter (degrees)", 0, 20],
] as const;
const openingTag = /^<foliage(?=\s|\/?>)(?:[^"'<>]|"[^"]*"|'[^']*')*>/;

export function foliageWindControls(anchor: HTMLElement, source: HTMLTextAreaElement, selected: () => SourceLocation | undefined) {
  const details = document.createElement("details");
  details.className = "foliage-wind-controls";
  details.hidden = true;
  const summary = document.createElement("summary");
  summary.textContent = "Foliage wind";
  const form = document.createElement("form");
  const inputs = fields.map(([name, label, min, max]) => {
    const row = document.createElement("label");
    row.textContent = label;
    const input = document.createElement("input");
    Object.assign(input, { type: "number", name: `wind-${name}`, min, max, step: "any", inputMode: "decimal", placeholder: name === "strength" ? "1" : "Asset default" });
    row.append(input);
    form.append(row);
    return input;
  });
  const apply = document.createElement("button");
  apply.type = "submit";
  apply.textContent = "Apply wind";
  form.append(apply);
  details.append(summary, form);
  anchor.after(details);

  function read() {
    const location = selected();
    if (!location) return;
    const tag = openingTag.exec(source.value.slice(location.offset, location.end))?.[0];
    if (tag) return { start: location.offset, tag };
  }
  form.addEventListener("submit", event => {
    event.preventDefault();
    const current = read();
    if (!current) return;
    let tag = current.tag;
    for (const input of inputs) {
      const field = architectureAttribute(tag, input.name);
      const value = input.value.trim();
      if (value === (field?.[2] ?? field?.[3] ?? "")) continue;
      if (field?.index !== undefined) {
        tag = tag.slice(0, field.index) + (value ? ` ${input.name}="${value}"` : "") + tag.slice(field.index + field[0].length);
      } else if (value) {
        tag = tag.replace(/\s*(\/?>)$/, ` ${input.name}="${value}"$1`);
      }
    }
    if (tag === current.tag) return;
    source.setRangeText(tag, current.start, current.start + current.tag.length, "preserve");
    source.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return () => {
    const current = read();
    details.hidden = !current;
    if (current) for (const input of inputs) {
      const field = architectureAttribute(current.tag, input.name);
      input.value = field?.[2] ?? field?.[3] ?? "";
    }
  };
}
