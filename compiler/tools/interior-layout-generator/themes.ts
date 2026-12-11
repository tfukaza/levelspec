import type { Theme } from "./interior-types.ts";

export const themes = {
  "sculpted-white": { name: "Sculpted White", floor: "#edf3f3", color: "#478d99", ceiling: "cove" },
  "graphic-pop": { name: "Graphic Pop", floor: "#eededa", color: "#a76854", ceiling: "bars" },
  "blue-glass": { name: "Blue Glass", floor: "#dde8f4", color: "#476da5", ceiling: "cove" },
  "media-display-lounge": { name: "Media Display Lounge", floor: "#e5eeed", color: "#527d86", ceiling: "cove" },
};

const aliases = new Map(Object.entries({
  reception: "sculpted-white", lounge: "graphic-pop", meeting: "blue-glass",
  "display-lounge": "media-display-lounge", "media-lounge": "media-display-lounge",
}));

export function resolveTheme(value: string): Theme | undefined {
  return Object.hasOwn(themes, value) ? value as Theme : aliases.get(value) as Theme | undefined;
}
