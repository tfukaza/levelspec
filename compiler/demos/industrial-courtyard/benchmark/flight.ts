import { CatmullRomCurve3, Vector3, type PerspectiveCamera } from "three";

export const flights = { loop: "courtyard-loop-v1", overhead: "courtyard-overhead-v1" } as const;
export type Flight = keyof typeof flights;
export const flightFov = 64;
export const capturePoses = [0, .2, .55, .86] as const;

// X, Y, Z in authored metres. Start at the overview, pass the west gallery and
// plug wall at eye level, then climb on the open side of the east gallery.
const poses = [
  { eye: [0, -9.1, 5.1], target: [0, 2, 6.6] },
  { eye: [-4.7, -6.2, 5.1], target: [-1, 0.3, 6.4] },
  { eye: [-5.1, -0.7, 5.1], target: [0.4, 2.2, 6.3] },
  { eye: [-4.1, 4.5, 5.1], target: [2, 3.8, 6.9] },
  { eye: [0, 5.2, 5.25], target: [0.3, 0, 6.0] },
  { eye: [4.8, 2.9, 6.0], target: [0, -0.9, 6.3] },
  { eye: [5.2, -1.9, 8.2], target: [-0.6, -0.2, 6.4] },
  { eye: [4.3, -5.7, 7.1], target: [0, 1.0, 6.2] },
  { eye: [2.3, -8.5, 5.5], target: [-0.3, 1.2, 6.5] },
];
// One slow orbit far above the site, looking down at its centre: every object is in view at
// its farthest level, which is what a map or spectator camera asks of the renderer.
const overhead = Array.from({ length: 12 }, (_, step) => {
  const angle = step / 12 * Math.PI * 2;
  return { eye: [Math.sin(angle) * 45, -Math.cos(angle) * 45, 70], target: [0, 0, 6] };
});
const gltf = ([x, y, z]: number[]) => new Vector3(x, z, -y);
function curves(route: typeof poses) {
  const eyes = new CatmullRomCurve3(route.map(pose => gltf(pose.eye)), true);
  eyes.arcLengthDivisions = 1024;
  return { eyes, targets: new CatmullRomCurve3(route.map(pose => gltf(pose.target)), true), length: eyes.getLength() };
}
const routes = { loop: curves(poses), overhead: curves(overhead) };
let flight: Flight = "loop";
const target = new Vector3();

export function chooseFlight(next: Flight) {
  if (!(next in routes)) throw Error("Choose the loop or overhead route.");
  flight = next;
}
export const flightId = () => flights[flight];

export function fly(camera: PerspectiveCamera, progress: number) {
  flightPose(progress, camera.position, target);
  camera.lookAt(target);
}

export function flightPose(progress: number, eye: Vector3, lookAt: Vector3) {
  const { eyes, targets, length } = routes[flight];
  const t = eyes.getUtoTmapping(progress, progress * length);
  eyes.getPoint(t, eye);
  targets.getPoint(t, lookAt);
}
