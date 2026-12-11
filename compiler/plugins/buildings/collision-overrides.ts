import type { ObjectDefinition, Vector3 } from "../../studiospec/src/prefab.ts";

const triple = (v: unknown): v is Vector3 =>
  Array.isArray(v) && v.length === 3 && v.every(n => typeof n === "number" && Number.isFinite(n));

/** Position is the min corner before applying the authored box's local rotation. */
export function collisionOverrides(context: Readonly<Record<string, unknown>>): ObjectDefinition[] | undefined {
  if (Object.keys(context).some(key => key !== "collisionBoxes")) throw Error("Unknown construction context.");
  const boxes = context.collisionBoxes;
  if (boxes === undefined) return;
  if (!Array.isArray(boxes) || boxes.length > 4096) throw Error("Expected at most 4096 collision boxes.");
  if (!boxes.length) return;
  const ids = new Set<string>();
  return boxes.map(box => {
    if (!box || typeof box !== "object" || typeof box.id !== "string" || !box.id || ids.has(box.id) ||
      !triple(box.position) || !triple(box.size) || !box.size.every((n: number) => n > 0) ||
      (box.rotation !== undefined && !triple(box.rotation))) throw Error("Invalid or duplicate construction collision box.");
    ids.add(box.id);
    return { id: box.id, transform: { position: box.position, ...(box.rotation ? {rotation: box.rotation} : {}) },
      components: [{ id: "solid", type: "collision.boxes", config: { boxes: [{ center: box.size.map((n: number) => n/2), size: box.size }] } }] };
  });
}
