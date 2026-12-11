import views from "./views.json" with {type: "json"};
import perimeter from "./perimeter-route.json" with {type: "json"};
import lighting from "./lighting-views.json" with {type: "json"};

/** Convert the survey cameras from the connected game's Y-up axes to authored Z-up metres. */
function studioPoint([x, y, z]: number[]): number[] {
  return [x, -z, y];
}

export const stoaViews = [...views, ...perimeter, ...lighting].map(({name, eye, target}) => ({
  id: name, position: studioPoint(eye), target: studioPoint(target),
  projection: "perspective", fov: 60, frameAspect: 16 / 9,
}));
