export const maxRouteNodes = 128;

/** Checks the geometry recipe XYZ route shape and coordinate bounds. */
export function isItemRoute(value: unknown): value is [number, number, number][] {
  return Array.isArray(value) && value.length >= 2 && value.length <= maxRouteNodes && value.every(point =>
    Array.isArray(point) && point.length === 3 && point.every(axis =>
      typeof axis === "number" && Number.isFinite(axis) && Math.abs(axis) <= 1e5));
}

/** Formats the saved local coordinates for the inspector's one-node-per-line control. */
export function formatItemRoute(value: unknown): string {
  return isItemRoute(value) ? value.map(point => point.join(" ")).join("\n") : "";
}

/** Commits only a complete coordinate list when the editor loses focus. */
export function routeInput(name: string, label: string, change: (points: [number, number, number][]) => void): HTMLTextAreaElement {
  const input = document.createElement("textarea");
  input.rows = 4;
  input.dataset.parameter = name;
  input.setAttribute("aria-label", `${label} · XYZ nodes in metres, one per line`);
  const read = () => {
    const value = input.value.trim().split(/\r?\n/).filter(line => line.trim()).map(line => line.trim().split(/\s+/).map(Number));
    if (!isItemRoute(value)) {
      input.setCustomValidity(`Enter 2 to ${maxRouteNodes} nodes with three XYZ coordinates per line.`);
      return;
    }
    input.setCustomValidity("");
    return value;
  };
  input.addEventListener("input", read);
  input.addEventListener("change", () => {
    const value = read();
    if (value) change(value);
    else input.reportValidity();
  });
  return input;
}
