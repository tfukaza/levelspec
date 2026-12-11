import type { ComponentProvider } from "../../studiospec/src/index.ts";

/** A gate leaf keeps its authored hinge origin and rotates about local up. */
export const hinge: ComponentProvider = (object, config) => {
  const { travelDegrees, travelSeconds } = config;
  if (typeof travelDegrees !== "number" || !Number.isFinite(travelDegrees) || Math.abs(travelDegrees) > 180 ||
      typeof travelSeconds !== "number" || !Number.isFinite(travelSeconds) || travelSeconds <= 0) {
    throw Error("Invalid hinge travel or duration.");
  }
  const rest = object.transform.rotation[2];
  let open = false;
  let fraction = 0;
  return {
    fixedUpdate(seconds) {
      fraction = Math.max(0, Math.min(1, fraction + (open ? 1 : -1) * seconds / travelSeconds));
      object.transform.rotation[2] = rest + fraction * travelDegrees;
    },
    command(name, value) {
      switch (name) {
        case "setOpen":
          if (typeof value !== "boolean") throw Error("setOpen requires a boolean.");
          open = value;
          return;
        case "state":
          return fraction === 0 ? "closed" : fraction === 1 ? "open" : open ? "opening" : "closing";
        default: throw Error(`Unknown hinge command ${name}.`);
      }
    },
  };
};

export default hinge;
