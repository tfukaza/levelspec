// Full-size construction modules shared by all Stoa map studies.
// Theme finish, phase, and item count can vary with available space.
import type { Point } from "./geometry.ts";

export const stoaMetricKit = {
  plazaSlabs: [2, 1] as Point,
  yardSlabs: [2, 2] as Point,
  staffWalkPavers: [1.4, 0.7] as Point,
  promenadePitch: 0.6,
  bridgePitch: 2,
  landingPitch: 0.6,
  bench: [2.4, 0.62] as Point,
  cafeTable: [1.95, 1.95] as Point,
  pallets: [2.05, 1.18] as Point,
};

// Counterclockwise around the box, starting at local −X, −Y.
export const storageCorner = { reach: .40, signs: [[-1,-1], [1,-1], [1,1], [-1,1]] };
