export const meta = {"label":"Klali K57 display optic glass","version":1,"tags":["klali","showroom"]};

import { defineMaterial, param, vec3 } from "@superspec/material/v1";

// Reflex-sight glass: a faint cool tint the shooter looks through. The panes face the eye,
// and an opacity below 1 makes the slot draw blended.
const tint = param.vec3({ default: vec3(0.05, 0.09, 0.11), range: [0, 1], label: "Glass tint" });
const opacity = param.scalar({ default: 0.18, range: [0, 1], label: "Glass opacity" });

export default defineMaterial({
  name: "K-57 sight glass",
  base: {
    baseColor: tint,
    roughness: 0.05,
    metalness: 0,
    opacity,
  },
});
