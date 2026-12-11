import { lodDebugColors, lodDebugOther, type LodDebugMode } from "#render-engine";
import "./lod-debug.css";

export function installLodDebug(anchor: HTMLElement, viewport: HTMLElement, setMode: (mode: LodDebugMode | undefined) => void) {
  const label = document.createElement("label"), select = document.createElement("select");
  label.className = "lod-debug-control desktop-tools";
  label.append("LOD view", select);
  for (const [value, name] of [["", "Off"], ["geometry", "Geometry"], ["material", "Material"]]) {
    select.add(new Option(name, value));
  }
  const legend = document.createElement("aside"), title = document.createElement("strong");
  legend.className = "lod-debug-legend desktop-tools";
  legend.setAttribute("aria-label", "LOD color legend");
  legend.append(title);
  for (const [name, color] of [...lodDebugColors.map((color, i) => [String(i), color]),
    ["9+", lodDebugOther.higher], ["Overview", lodDebugOther.overview], ["No record", lodDebugOther.unclassified]]) {
    const chip = document.createElement("span"), swatch = document.createElement("i");
    swatch.style.backgroundColor = color;
    chip.append(swatch, name);
    legend.append(chip);
  }
  viewport.classList.add("lod-debug-host");
  viewport.append(legend);
  anchor.before(label);
  const initial = new URLSearchParams(location.search).get("lod-view");
  select.value = initial === "geometry" || initial === "material" ? initial : "";
  function update() {
    const mode = select.value as LodDebugMode | "";
    legend.hidden = !mode;
    title.textContent = mode === "geometry" ? "Geometry LOD" : "Material LOD";
    setMode(mode || undefined);
  }
  select.onchange = () => {
    const url = new URL(location.href);
    if (select.value) url.searchParams.set("lod-view", select.value);
    else url.searchParams.delete("lod-view");
    history.replaceState(history.state, "", url);
    update();
  };
  if (select.value) update();
  else legend.hidden = true;
  return () => { label.remove(); legend.remove(); viewport.classList.remove("lod-debug-host"); };
}
