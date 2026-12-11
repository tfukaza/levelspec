import { bounds, distance, epsilon, simpleRing, simplify } from "./geometry.mjs";

const svgNamespace = "http://www.w3.org/2000/svg";
const number = "[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?";
const numberOnly = new RegExp(`^${number}$`);
const pointList = new RegExp(`^\\s*${number}(?:(?:\\s*,\\s*|\\s+)${number})*\\s*$`);

function rectanglePoints(shape) {
  const value = (name, fallback) => {
    const raw = shape.getAttribute(name)?.trim() ?? fallback;
    if (!numberOnly.test(raw)) throw new Error("Give the rectangle numeric x, y, width and height values.");
    return Number(raw);
  };
  if (shape.hasAttribute("rx") || shape.hasAttribute("ry")) {
    throw new Error("Convert the rounded rectangle to a closed path before importing.");
  }
  const [x, y, width, height] = [value("x", "0"), value("y", "0"), value("width", ""), value("height", "")];
  if (width <= 0 || height <= 0) throw new Error("The rectangle needs positive width and height.");
  return [[x, y], [x + width, y], [x + width, y + height], [x, y + height]];
}

function polygonPoints(shape) {
  const raw = shape.getAttribute("points") ?? "";
  if (!pointList.test(raw)) throw new Error("The polygon needs a list of numeric x,y pairs.");
  const coordinates = raw.match(new RegExp(number, "g")).map(Number);
  if (coordinates.length % 2 || coordinates.length > 2048) {
    throw new Error("Use paired x,y values and at most 1,024 polygon vertices.");
  }
  return Array.from({ length: coordinates.length / 2 }, (_, i) => coordinates.slice(i * 2, i * 2 + 2));
}

function pathPoints(shape) {
  const d = shape.getAttribute("d")?.trim() ?? "";
  if (!/^[Mm][^MmZz]*[Zz]$/.test(d) || !/^[a-zA-Z0-9.,+\-\s]+$/.test(d) || d.length > 32768 ||
      !CSS.supports("d", `path("${d.replace(/\s/g, " ")}")`)) {
    throw new Error("Use one valid closed SVG path with a single move command and a closing Z.");
  }
  const outline = document.createElementNS(svgNamespace, "path");
  outline.setAttribute("d", d);
  const length = outline.getTotalLength();
  if (!Number.isFinite(length) || length <= 0) throw new Error("The SVG path has no usable length.");
  const parts = 1024;
  return Array.from({ length: parts + 1 }, (_, i) => {
    const point = outline.getPointAtLength(length * i / parts);
    return [point.x, point.y];
  });
}

export function parseOutline(source) {
  if (source.length > 256 * 1024) throw new Error("The SVG is too large. Export just the site outline.");
  if (/<!DOCTYPE/i.test(source)) throw new Error("Export the SVG without a document type declaration.");
  const svg = new DOMParser().parseFromString(source, "image/svg+xml");
  const root = svg.documentElement;
  if (root.localName !== "svg" || (root.namespaceURI && root.namespaceURI !== svgNamespace)) {
    throw new Error("Open a valid SVG document containing one site outline.");
  }
  const metadata = new Set(["title", "desc", "metadata"]);
  const shapes = [...root.children].filter((child) => !metadata.has(child.localName));
  const [shape] = shapes;
  const readers = new Map([["rect", rectanglePoints], ["polygon", polygonPoints], ["path", pathPoints]]);
  const read = shape && readers.get(shape.localName);
  if (shapes.length !== 1 || !read || shape.children.length || shape.namespaceURI !== root.namespaceURI) {
    throw new Error("Export one rectangle, polygon or closed path directly inside the SVG.");
  }
  if ([root, shape].some((element) => element.hasAttribute("transform") || element.hasAttribute("style"))) {
    throw new Error("Apply transforms to the outline coordinates and remove inline styles before exporting.");
  }

  const raw = read(shape);
  if (raw.some((point) => point.some((value) => !Number.isFinite(value) || Math.abs(value) > 1e12))) {
    throw new Error("The outline coordinates are out of range.");
  }
  const { min: [minX], max: [, maxY], width, height } = bounds(raw);
  const span = Math.max(width, height);
  if (!(Math.min(width, height) > 0) || !Number.isFinite(span)) throw new Error("The outline needs a usable area.");
  const toLocal = ([x, y]) => [(x - minX) / span, (maxY - y) / span];
  let boundary = raw.map(toLocal);
  if (shape.localName === "path") {
    if (distance(boundary[0], boundary.at(-1)) > epsilon) boundary.push(boundary[0]);
    // Check the sampled outline before simplification can hide a small loop.
    const samples = boundary.filter((point, i) => !i || distance(point, boundary[i - 1]) > epsilon);
    if (distance(samples[0], samples.at(-1)) <= epsilon) samples.pop();
    if (!simpleRing(samples)) throw new Error("The outline crosses itself or has no usable area.");
    boundary = simplify([...samples, samples[0]], 0.00035);
  }
  if (distance(boundary[0], boundary.at(-1)) <= epsilon) boundary.pop();
  if (!simpleRing(boundary)) throw new Error("The outline crosses itself or has no usable area.");
  return { boundary, toLocal };
}
