import frame from "../../crates/engine/src/studiospec/assets/window/frame.geometry.json?raw";
import panel from "../../crates/engine/src/studiospec/assets/window/panel.geometry.json?raw";
import infill from "../../crates/engine/src/studiospec/assets/window/infill.geometry.json?raw";
import hardware from "../../crates/engine/src/materialspec/assets/window/frame.material.ts?raw";
import glass from "../../crates/engine/src/materialspec/assets/window/glass.material.ts?raw";
import seal from "../../crates/engine/src/materialspec/assets/window/seal.material.ts?raw";
import { libraryAsset } from "../../browser/runtime/library.ts";
import { materialModules } from "../../browser/runtime/material-library.ts";
import { windowProject } from "../../crates/engine/src/studiospec/authoring/window-project.ts";

const modules = {
  "@standard/window/frame.geometry.json": frame,
  "@standard/window/panel.geometry.json": panel,
  "@standard/window/infill.geometry.json": infill,
  "@standard/window/frame.material.ts": hardware,
  "@standard/window/glass.material.ts": glass,
  "@standard/window/seal.material.ts": seal,
  "@standard/metal/brushed.material.ts": materialModules["@standard/metal/brushed.material.ts"],
};

export async function loadIndustrialWindow(glazed: boolean, dimensions: Parameters<typeof windowProject>[3]) {
  const fields = await libraryAsset("@standard/textures/industrial-brushed-metal-fields.png");
  return windowProject(modules, fields, glazed, dimensions);
}
