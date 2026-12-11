import { openGateYard } from "../demos/gate-yard/yard.ts";

const host = document.querySelector<HTMLElement>("#viewport")!;
const status = document.querySelector<HTMLOutputElement>("#status")!;
const controls = document.querySelector<HTMLFieldSetElement>("#actions")!;

export async function mountGateYard(startPlaying: boolean) {
  const outputs = new Map<string, HTMLOutputElement>();
  for (const [id, name] of [["west", "West gate"], ["east", "East gate"]]) {
    const group = document.createElement("section");
    const label = document.createElement("h2");
    label.textContent = name;
    const output = document.createElement("output");
    output.dataset.gateState = id;
    outputs.set(id, output);
    group.append(label, output);
    for (const action of ["Open", "Close"]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = action;
      button.setAttribute("aria-label", action + " " + name.toLowerCase());
      button.dataset.placement = id;
      button.dataset.action = action.toLowerCase();
      group.append(button);
    }
    controls.append(group);
  }
  const params = new URLSearchParams(location.search);
  const input = (key: string) => params.has(key) ? new URL(params.get(key)!, document.baseURI) : undefined;
  const yard = await openGateYard(host, (id, state) => {
    const output = outputs.get(id)!;
    if (output.value !== state) output.value = state;
  }, startPlaying, startPlaying ? input("game") : undefined, input("tier"));
  if (yard.replacedDraws) host.dataset.replacedDraws = String(yard.replacedDraws);
  controls.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button[data-placement]");
    if (button) yard.setOpen(button.dataset.placement!, button.dataset.action === "open");
  });
  window.addEventListener("pagehide", event => { if (!event.persisted) yard.dispose(); });
  status.value = "";
  return yard;
}

export function reportFailure(error: unknown) {
  status.value = error instanceof Error ? error.message : String(error);
}
