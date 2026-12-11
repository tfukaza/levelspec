import { add, crossSection, distance, edges, polygonCorners, project, sectionPoint, simpleRing, snap, straightSection } from "./geometry.mjs";

import { resolveTheme } from "./themes.mjs";
const allowedCeilings = new Set(["auto", "cove", "bars"]);

function coordinates(value, label) {
  const result = (value ?? "").trim().split(/[\s,]+/).filter(Boolean).map(Number);
  if (result.length < 2 || result.length > 3 || result.some(n => !Number.isFinite(n) || Math.abs(n) > 10000)) {
    throw new Error(`${label} needs two or three finite metre coordinates.`);
  }
  return result.map(snap);
}
const readPoints = (value, label) => (value ?? "").split(";").filter(p => p.trim()).map(p => coordinates(p, label).slice(0, 2));
const name = (node, fallback) => node.getAttribute("id") || fallback;
const attr = (node, key) => node?.getAttribute(key);
function finite(value, label, fallback) {
  if (value === null || value === undefined) return fallback;
  if (!value.trim() || !Number.isFinite(Number(value))) throw new Error(`${label} needs a finite number.`);
  return Number(value);
}

function translation(node) {
  const result = [0, 0, 0];
  for (let current = node; current?.nodeType === 1; current = current.parentElement) {
    // Topology relies on world-space orthogonal coordinates. Accept translations,
    // and flag transforms whose meaning this study does not implement.
    if (attr(current, "rotation")?.trim().split(/[\s,]+/).map(Number).some(n => n !== 0) || attr(current, "scale")) {
      throw new Error(`Flatten rotation and scale on ${name(current, current.tagName)} before importing it.`);
    }
    const at = attr(current, "position") && coordinates(attr(current, "position"), name(current, current.tagName));
    if (at) for (let i = 0; i < at.length; i++) result[i] = snap(result[i] + at[i]);
  }
  return result;
}

function ring(value, id, shift) {
  const points = readPoints(value, id).map(p => add(p, shift).map(snap));
  if (points.length > 1 && distance(points[0], points.at(-1)) === 0) points.pop();
  if (points.length < 4 || points.length > 64 || !simpleRing(points) ||
      edges(points).some(edge => !straightSection(...edge))) {
    throw new Error(`${id} needs a simple orthogonal outline with 4–64 vertices.`);
  }
  return polygonCorners(points);
}

function sharedSections(a, b) {
  const right = edges(b.points).map(edge => straightSection(...edge));
  return edges(a.points).flatMap(edge => {
    const left = straightSection(...edge);
    return right.map(side => crossSection(left, side)).filter(Boolean);
  });
}

export function parseAml(source, parser = new DOMParser()) {
  const document = parser.parseFromString(source, "application/xml");
  if (document.querySelector("parsererror") || document.documentElement.localName !== "architecture") {
    throw new Error("Enter a well-formed AML architecture document.");
  }
  const all = [...document.querySelectorAll("[id]")];
  const reference = (kind, id) => all.find(node => node.localName === kind && attr(node, "id") === id);
  const eligible = [...document.querySelectorAll("floor[theme], floor[indoors], floor[indoor], slab[theme], slab[indoors], slab[indoor], interior > room")];
  if (!eligible.length || eligible.length > 40) throw new Error("Add between 1 and 40 themed floors, marked slabs, or interior room footprints.");
  const warnings = [];
  const floors = eligible.map((node, i) => {
    const id = name(node, `floor-${i + 1}`), scope = node.closest("interior"), shift = translation(node);
    const profile = reference("profile", attr(node, "profile"));
    const value = attr(node, "points") ?? attr(node, "footprint") ?? attr(profile, "points");
    const setting = attr(node, "indoors") ?? attr(node, "indoor") ?? "true";
    if (!["true", "false", "1", "0"].includes(setting)) throw new Error(`${id} needs indoors="true" or indoors="false".`);
    const indoors = setting === "true" || setting === "1";
    const requested = attr(node, "theme") ?? attr(scope, "theme");
    const theme = indoors ? resolveTheme(requested ?? "lounge") : "exterior";
    if (!theme) throw new Error(`${id} uses unsupported interior theme ${requested}.`);
    const ceiling = attr(node, "ceiling") ?? "auto";
    if (!allowedCeilings.has(ceiling)) throw new Error(`${id} needs ceiling="cove", "bars", or "auto".`);
    return { id, theme, indoors, ceiling, points: ring(value, id, shift),
      elevation: snap(shift[2] + finite(attr(node, "elevation"), id, 0)),
      defaultedTheme: indoors && !requested };
  });
  if (new Set(floors.map(f => f.id)).size !== floors.length) throw new Error("Give each floor a distinct ID in the study.");
  if (floors.some(f => f.defaultedTheme)) warnings.push("Untagged indoor floors use Graphic Pop.");
  const walls = [...document.querySelectorAll("wall")].map((node, i) => {
    const id = name(node, `wall-${i + 1}`), path = reference("path", attr(node, "path"));
    const shift = translation(node);
    const points = readPoints(attr(node, "points") ?? attr(path, "points"), id).map(p => add(p, shift).map(snap));
    if (points.length < 2 || points.slice(1).some((p, i) => !straightSection(points[i], p))) {
      throw new Error(`${id} needs a straight or orthogonal wall path.`);
    }
    return { id, points, elevation: snap(shift[2] + finite(attr(node, "elevation"), id, 0)), editable: Boolean(attr(node, "id")) };
  });
  for (const scope of document.querySelectorAll("interior")) {
    const members = eligible.flatMap((node, index) => node.localName === "room" && node.parentElement === scope ? [floors[index]] : []);
    const pair = (a, b) => JSON.stringify([a, b].sort());
    const joins = new Set([...scope.children].filter(node => node.localName === "join")
      .map(node => pair(attr(node, "from"), attr(node, "to"))));
    for (const [index, a] of members.entries()) for (const b of members.slice(index + 1)) {
      if (a.elevation !== b.elevation || joins.has(pair(a.id, b.id))) continue;
      for (const section of sharedSections(a, b)) {
        walls.push({ id: `interior-partition-${walls.length + 1}`, elevation: a.elevation,
          points: [sectionPoint(section, section.lo), sectionPoint(section, section.hi)] });
      }
    }
  }
  const openings = [];
  for (const [i, node] of [...document.querySelectorAll("door, window, opening")].entries()) {
    const id = name(node, `door-${i + 1}`);
    const width = finite(attr(node, "width"), id, 1.10);
    if (width <= 0 || width > 10) throw new Error(`${id} needs a positive width up to 10 m.`);
    const kind = node.localName === "window" || Number(attr(node, "sill")) > .16 ? "window" : "door";
    const placement = attr(node, "at");
    const from = floors.find(f => f.id === attr(node, "from")), to = floors.find(f => f.id === attr(node, "to"));
    const host = walls.find(wall => wall.id === attr(node, "host"));
    let at, elevation;
    if (placement) {
      const shift = translation(node), point = coordinates(placement, id);
      at = add(point.slice(0, 2), shift).map(snap);
      const commonLevel = from && to && from.elevation === to.elevation ? from.elevation : undefined;
      const localElevation = point[2] ?? finite(attr(node, "elevation"), id, undefined);
      elevation = snap(localElevation === undefined ? host?.elevation ?? commonLevel ?? shift[2] : shift[2] + localElevation);
    } else if (host && attr(node, "center") && host.points.length === 2) {
      const [a, b] = host.points;
      const [station, height] = coordinates(attr(node, "center"), id);
      const effectiveKind = node.localName === "opening" && height - Number(attr(node, "height") ?? 2.1) / 2 > .16 ? "window" : kind;
      at = a.map((value, axis) => snap(value + (b[axis] - value) * station / distance(a, b)));
      openings.push({ id, kind: effectiveKind, at, width, elevation: host.elevation });
      continue;
    } else {
      warnings.push(`${id} needs a plan position to appear in the study.`);
      continue;
    }
    if (!node.closest("interior") && from?.elevation === elevation && to?.elevation === elevation) {
      const seat = sharedSections(from, to).find(s => distance(at, project(at, sectionPoint(s, s.lo), sectionPoint(s, s.hi)).point) < .012);
      if (seat) walls.push({ id: `${id}-host`, points: [sectionPoint(seat, seat.lo), sectionPoint(seat, seat.hi)], elevation });
    }
    openings.push({ id, kind, at, width, elevation });
  }
  return { floors, walls, openings, warnings };
}
