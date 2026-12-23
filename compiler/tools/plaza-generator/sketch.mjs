import { area, bounds, simpleRing } from "./geometry.ts";

/** Edit a draft in metric XY. Only an accepted, simple outline replaces the current study. */
export function setupSketch(dialog, accept) {
  const svg = dialog.querySelector("svg");
  const lines = dialog.querySelector("#sketch-lines");
  const status = dialog.querySelector("output");
  const finish = dialog.querySelector("#finish-site");
  const undo = dialog.querySelector("#undo-point");
  let corners = [];
  let dragging;

  function render() {
    const points = corners.map(([x, y]) => [x, -y].join(",")).join(" ");
    const markers = corners.map(([x, y], i) =>
      `<circle data-point="${i}" cx="${x}" cy="${-y}" r=".68" fill="#205849" stroke="white" stroke-width=".16"/>`);
    lines.innerHTML = `<polygon points="${points}" stroke="#205849" stroke-width=".23" fill="#579c6f" fill-opacity=".3"/>${markers.join("")}`;
    let error = "";
    if (corners.length < 3) error = "Place at least three corners.";
    else if (!simpleRing(corners)) error = "Edges cross or overlap. Move a corner or undo a point.";
    else {
      const { width, height } = bounds(corners);
      if (Math.max(width, height) < 10) error = "Make the longest side at least 10 m.";
      else status.textContent = `${width} × ${height} m · ${area(corners)} m² · ${corners.length} corners`;
    }
    if (error) status.textContent = error;
    finish.disabled = Boolean(error);
    undo.disabled = !corners.length;
  }

  function position(event) {
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse());
    return [Math.max(0, Math.min(80, Math.round(point.x))), Math.max(0, Math.min(56, Math.round(-point.y)))];
  }

  svg.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    const point = event.target.dataset.point;
    if (point === undefined) corners.push(position(event));
    dragging = point === undefined ? corners.length - 1 : Number(point);
    svg.setPointerCapture(event.pointerId);
    render();
  };
  svg.onpointermove = event => {
    if (dragging === undefined || !svg.hasPointerCapture(event.pointerId)) return;
    corners[dragging] = position(event);
    render();
  };
  svg.onlostpointercapture = () => { dragging = undefined; };
  undo.onclick = () => { corners.pop(); render(); };
  dialog.querySelector("#cancel-site").onclick = () => dialog.close();
  finish.onclick = () => {
    const { min, width, height } = bounds(corners);
    const longestSide = Math.max(width, height);
    const outline = corners.map(([x, y]) => [(x - min[0]) / longestSide, (y - min[1]) / longestSide]);
    accept({ name: "Custom site", note: "Drawn on the 1 m grid", outline, longestSide });
    dialog.close();
  };
  return () => {
    corners = [];
    render();
    dialog.showModal();
  };
}
