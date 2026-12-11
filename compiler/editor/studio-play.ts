import type { RustScene } from "../browser/renderer/scene.ts";
import type { ComponentProvider, ObjectDefinition, WorldDelivery } from "../studiospec/src/index.ts";
import { bindEditableGameObjects } from "../studiospec/three/published-objects.ts";
import { hinge } from "../plugins/gates/runtime.ts";

type Behavior = { provider: ComponentProvider; commands?: Readonly<Record<string, unknown>> };
/** Project modules register trusted behavior and optional sample command arguments at startup. */
export const playBehaviors = new Map<string, Behavior>([
  ["garden.hinge", { provider: hinge, commands: { setOpen: true, state: undefined } }],
]);

/** Run the last accepted packet in place. Stopping releases only the Play world's bindings. */
export function mountStudioPlay(before: HTMLElement, viewport: RustScene) {
  const button = document.createElement("button");
  button.id = "studio-play";
  button.textContent = "Play";
  button.hidden = true;
  const message = document.createElement("output");
  message.setAttribute("role", "status");
  const panel = document.createElement("form");
  panel.className = "ui-toolbar";
  panel.setAttribute("aria-label", "Game object commands");
  panel.hidden = true;
  panel.innerHTML = `<label>Component <select name="component"></select></label>
    <label>Command <input name="command" list="studio-play-commands" required size="12"></label><datalist id="studio-play-commands"></datalist>
    <label>Argument (JSON) <input name="argument" size="12"></label>
    <button type="submit">Send</button><output role="status"></output>`;
  before.before(button, message);
  before.parentElement!.append(panel);
  const target = panel.elements.namedItem("component") as HTMLSelectElement;
  const command = panel.elements.namedItem("command") as HTMLInputElement;
  const argument = panel.elements.namedItem("argument") as HTMLInputElement;
  const choices = panel.querySelector("datalist")!;
  const result = panel.querySelector("output")!;
  const entries: { path: string; id: string; hint: Behavior }[] = [];
  let source: WorldDelivery | undefined, frame = 0;
  let live: ReturnType<typeof bindEditableGameObjects> | undefined;
  let surface: ReturnType<RustScene["openPlaySurface"]> | undefined;
  function stop() {
    cancelAnimationFrame(frame);
    try { live?.dispose(); }
    finally {
      surface?.release();
      live = surface = undefined;
      button.textContent = "Play";
      button.setAttribute("aria-pressed", "false");
      panel.hidden = true;
      result.value = "";
      message.value = "";
    }
  }
  function setArgument() {
    const defaults = entries[target.selectedIndex]?.hint.commands;
    const value = defaults && Object.hasOwn(defaults, command.value) ? defaults[command.value] : undefined;
    argument.value = value === undefined ? "" : JSON.stringify(value);
  }
  function setCommands() {
    const names = Object.keys(entries[target.selectedIndex]?.hint.commands ?? {});
    choices.replaceChildren(...names.map(name => new Option(name, name)));
    command.value = names[0] ?? "";
    setArgument();
  }
  function components(node: ObjectDefinition, path: string) {
    for (const component of node.components ?? []) {
      const hint = playBehaviors.get(component.type);
      if (!hint) continue;
      const address = path + "/" + component.id;
      entries.push({ path, id: component.id, hint });
      target.add(new Option(address, address));
    }
    for (const child of node.children ?? []) components(child, path + "/" + child.id);
  }
  function fail(error: unknown) {
    stop();
    message.value = error instanceof Error ? error.message : String(error);
  }
  button.onclick = () => {
    if (live) { stop(); return; }
    if (!source) return;
    try {
      surface = viewport.openPlaySurface();
      const providers = new Map([...playBehaviors].map(([type, behavior]) => [type, behavior.provider]));
      live = bindEditableGameObjects(surface.model, source, providers);
      entries.length = 0;
      target.replaceChildren();
      for (const placement of source.placements) components(source.prefabs[placement.prefab].root, placement.id);
      setCommands();
      panel.hidden = !entries.length;
      result.value = "";
      button.textContent = "Stop";
      button.setAttribute("aria-pressed", "true");
      let previous: number | undefined;
      const tick = (now: number) => {
        try {
          if (!live || !surface) return;
          if (previous !== undefined) live.world.advance((now - previous) / 1000);
          previous = now;
          live.geometry.sync();
          surface.redraw();
          if (live.world.hasFixedUpdates) frame = requestAnimationFrame(tick);
        } catch (error) { fail(error); }
      };
      frame = requestAnimationFrame(tick);
    } catch (error) { fail(error); }
  };
  target.onchange = setCommands;
  command.onchange = setArgument;
  panel.onsubmit = event => {
    event.preventDefault();
    if (!live || !surface) return;
    const entry = entries[target.selectedIndex];
    try {
      const response = live.world.command(entry.path, entry.id, command.value,
        argument.value.trim() ? JSON.parse(argument.value) : undefined);
      live.geometry.sync();
      surface.redraw();
      result.value = response === undefined ? "Sent " + command.value : JSON.stringify(response);
    } catch (error) { result.value = error instanceof Error ? error.message : String(error); }
  };
  return { stop, accept(next?: WorldDelivery) { stop(); source = next; button.hidden = !next?.placements.length; } };
}
