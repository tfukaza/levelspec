type Point = [number, number, number];

export type CameraPose = { position: Point; target: Point; fov: number };
export type CameraShot = {
  id: string;
  keyframes: (CameraPose & { time: number })[];
  title?: { text: string; font: string; tracking: number };
  actors?: { asset: string; space: "camera" | "world"; position: Point; rotation?: Point; scale?: number }[];
};
export type CameraSequence = { version: 1; id: string; shots: CameraShot[] };

const validId = (value: unknown) => typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
const point = (value: unknown): value is Point => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
const companion = (value: unknown, extension: RegExp) => typeof value === "string" && value.length <= 160
  && value.split("/").every(part => /^[a-z0-9_-][a-z0-9_.-]*$/i.test(part) && !part.endsWith("."))
  && extension.test(value);

/** Saved camera positions and world placements use Studio's Z-up metres. */
export function parseCameraSequence(input: unknown): CameraSequence {
  const sequence = input as CameraSequence;
  if (!sequence || sequence.version !== 1 || !validId(sequence.id)
      || !Array.isArray(sequence.shots) || !sequence.shots.length || sequence.shots.length > 64)
    throw Error("Invalid Studio camera sequence.");
  const ids = new Set<string>();
  let duration = 0;
  for (const shot of sequence.shots) {
    if (!shot || !validId(shot.id) || ids.has(shot.id)) throw Error("Camera shot IDs must be unique.");
    ids.add(shot.id);
    if (!Array.isArray(shot.keyframes) || shot.keyframes.length < 2 || shot.keyframes.length > 128)
      throw Error(`Shot ${shot.id} needs between 2 and 128 keyframes.`);
    let previous = -1;
    for (const key of shot.keyframes) {
      if (!key || !Number.isFinite(key.time) || key.time <= previous || (previous === -1 && key.time !== 0)
          || !point(key.position) || !point(key.target) || key.position.every((value, axis) => value === key.target[axis])
          || !Number.isFinite(key.fov) || key.fov < 5 || key.fov > 150)
        throw Error(`Invalid keyframe in shot ${shot.id}.`);
      previous = key.time;
    }
    duration += previous;
    const { title, actors } = shot;
    if (title !== undefined && (!title || typeof title.text !== "string" || !title.text.trim() || title.text.length > 80
        || !companion(title.font, /\.woff2$/i) || !Number.isFinite(title.tracking) || title.tracking < 0 || title.tracking > 200))
      throw Error(`Invalid title in shot ${shot.id}.`);
    if (actors !== undefined && (!Array.isArray(actors) || actors.length > 16
        || !actors.every(actor => actor && companion(actor.asset, /\.glb$/i)
          && (actor.space === "camera" || actor.space === "world") && point(actor.position)
          && (actor.rotation === undefined || point(actor.rotation))
          && (actor.scale === undefined || (Number.isFinite(actor.scale) && actor.scale > 0)))))
      throw Error(`Invalid actor in shot ${shot.id}.`);
  }
  if (duration > 300) throw Error("Studio camera sequences can run up to five minutes.");
  return sequence;
}

export const shotDuration = (shot: CameraShot) => shot.keyframes[shot.keyframes.length - 1].time;

export const sequenceCompanions = (sequence: CameraSequence) => [...new Set(sequence.shots.flatMap(shot =>
  [...(shot.title ? [shot.title.font] : []), ...(shot.actors ?? []).map(actor => actor.asset)]))];

export function sampleCamera(shot: CameraShot, seconds: number): CameraPose {
  const upper = shot.keyframes.findIndex(key => key.time > seconds);
  if (upper === 0) return shot.keyframes[0];
  if (upper === -1) return shot.keyframes[shot.keyframes.length - 1];
  const from = shot.keyframes[upper - 1], to = shot.keyframes[upper];
  const t = (seconds - from.time) / (to.time - from.time);
  // Ease the entrance and exit while letting internal waypoints maintain motion.
  const alpha = shot.keyframes.length === 2 ? t * t * (3 - 2 * t)
    : upper === 1 ? t * t * (2 - t) : upper === shot.keyframes.length - 1 ? t * (1 + t - t * t) : t;
  const mix = (a: number, b: number) => a + (b - a) * alpha;
  const mixPoint = (a: Point, b: Point): Point => [mix(a[0], b[0]), mix(a[1], b[1]), mix(a[2], b[2])];
  return { position: mixPoint(from.position, to.position), target: mixPoint(from.target, to.target), fov: mix(from.fov, to.fov) };
}
