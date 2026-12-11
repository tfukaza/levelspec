import type { Parameter, ParameterGrid, ParameterValue } from "../../browser/runtime/authoring.ts";
import { formatItemRoute, routeInput } from "./route-parameter.ts";

export function itemGridInput(name: string, label: string, change: (value: ParameterGrid) => void): HTMLTextAreaElement {
  const input = document.createElement("textarea");
  input.dataset.parameter = name;
  input.setAttribute("aria-label", label);
  input.rows = 3;
  const grid = (value: unknown): value is ParameterGrid => Array.isArray(value)
    && value.every(item => typeof item === "string" || Number.isFinite(item) || grid(item));
  input.addEventListener("change", () => {
    try {
      const value: unknown = JSON.parse(input.value);
      if (!grid(value)) throw new Error("Expected an array");
      input.setCustomValidity("");
      change(value);
    } catch {
      input.setCustomValidity("Enter the values as a JSON array.");
      input.reportValidity();
    }
  });
  return input;
}

/** Creates controls from the compiler's public declarations, retaining focus while values are regenerated. */
export class ParameterControls {
  private signature = "";
  constructor(private readonly host: HTMLElement, private readonly change: (name: string, value: ParameterValue) => void,
    private readonly liveInput: () => boolean = () => false) {}

  /** A declaration change replaces controls; value-only changes update their existing inputs. */
  show(parameters: Parameter[], values: Record<string, ParameterValue>): void {
    const signature = JSON.stringify(parameters);
    if (signature !== this.signature) {
      this.signature = signature;
      this.host.replaceChildren();
      for (const parameter of parameters) this.host.append(this.control(parameter));
      if (!parameters.length) this.host.textContent = "Declare public parameters in the source to expose controls.";
    }
    for (const parameter of parameters) {
      const value = values[parameter.name] ?? parameter.default;
      const inputs = this.host.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[data-parameter="${CSS.escape(parameter.name)}"]`);
      inputs.forEach((input, index) => {
        if (input === document.activeElement) return;
        if (input instanceof HTMLTextAreaElement) {
          input.value = parameter.type === "route" ? formatItemRoute(value) : JSON.stringify(value);
          input.setCustomValidity("");
        } else if (input instanceof HTMLInputElement && input.type === "checkbox") input.checked = Boolean(value);
        else input.value = String(Array.isArray(value) ? value[index] : value);
      });
    }
  }

  /** Keep incomplete numeric edits in the control until every component is a valid typed value. */
  private control(parameter: Parameter): HTMLElement {
    const row = document.createElement("div"); row.className = "parameter";
    const displayName = parameter.label ?? parameter.name;
    const label = document.createElement("label"); label.textContent = displayName;
    if (parameter.type === "route") {
      row.classList.add("parameter-route");
      const input = routeInput(parameter.name, displayName, value => this.change(parameter.name, value));
      label.textContent = `${displayName} · XYZ nodes in metres`;
      label.append(input);
      row.append(label);
      return row;
    }
    if (parameter.type === "points" || parameter.type === "grid") {
      row.classList.add("parameter-route");
      label.append(itemGridInput(parameter.name, displayName, value => this.change(parameter.name, value)));
      row.append(label);
      return row;
    }
    const inputs = document.createElement("div"); inputs.className = "parameter-inputs";
    let count = 1;
    if (parameter.type === "vec2") count = 2;
    if (parameter.type === "vec3" || (parameter.type === "color" && Array.isArray(parameter.default))) count = 3;
    if (parameter.type === "choice") {
      const select = document.createElement("select"); select.id = `parameter-${parameter.name}-0`;
      select.dataset.parameter = parameter.name; label.htmlFor = select.id;
      for (const choice of parameter.choices ?? []) select.add(new Option(choice, choice));
      select.addEventListener("change", () => this.change(parameter.name, select.value));
      inputs.append(select);
    }
    for (let axis = 0; parameter.type !== "choice" && axis < count; axis++) {
      const input = document.createElement("input");
      input.id = `parameter-${parameter.name}-${axis}`;
      if (axis === 0) label.htmlFor = input.id;
      input.setAttribute("aria-label", `${displayName}${count > 1 ? ` ${["x", "y", "z"][axis]}` : ""}`);
      input.dataset.parameter = parameter.name;
      input.type = "number";
      if (["bool", "boolean"].includes(parameter.type)) input.type = "checkbox";
      if (parameter.type === "color" && count === 1) input.type = "color";
      if (parameter.min !== undefined) input.min = String(parameter.min);
      if (parameter.max !== undefined) input.max = String(parameter.max);
      input.step = String(parameter.step ?? (parameter.type === "integer" ? 1 : 0.01));
      const commit = () => {
        const siblings = [...inputs.querySelectorAll<HTMLInputElement>("input")];
        // The increment controls the arrow keys. MaterialSpec admits any finite scalar inside its range.
        if (siblings.some(item => item.type === "number" && (!Number.isFinite(item.valueAsNumber)
          || item.validity.rangeUnderflow || item.validity.rangeOverflow
          || (parameter.type === "integer" && !Number.isInteger(item.valueAsNumber))))) return;
        let value: ParameterValue = input.valueAsNumber;
        if (count > 1) value = siblings.map(item => item.valueAsNumber);
        if (input.type === "checkbox") value = input.checked;
        if (input.type === "color") value = input.value;
        this.change(parameter.name, value);
      };
      input.addEventListener("change", commit);
      input.addEventListener("input", () => {
        if (this.liveInput() && (input.type === "color" || input.type === "number")) commit();
      });
      inputs.append(input);
    }
    const detail = document.createElement("small"); detail.textContent = [parameter.unit, parameter.role].filter(Boolean).join(" · ");
    row.append(label, inputs, detail);
    return row;
  }
}
