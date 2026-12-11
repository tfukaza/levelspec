import { readSourceSelection, type AmlSelection } from "./open-aml.ts";

export type OpenAssetScene = (read: (current: () => boolean) => AmlSelection | Promise<AmlSelection>, delay?: number) => Promise<void>;
export interface SourceAssetStudioOptions {
  title: string;
  studioClass: string;
  starterLabel: string;
  starters: readonly { key: string; label: string; source: string }[];
  initialKey: string;
  accepts: (name: string) => boolean;
  openLabel: string;
  sourceLabel: string;
  sourceId: string;
  downloadLabel: string;
  missingEntry: string;
  scene: (name: string, source: string, companions: Record<string, Uint8Array>) => AmlSelection;
  controls?: (source: HTMLTextAreaElement, create: (name: string, text: string) => void) => { element: HTMLElement; sync: () => void };
}

/** Rebuild a source asset inside the standard Studio viewport, retaining draft text on a failed build. */
export function mountSourceAssetStudio(anchor: HTMLElement, open: OpenAssetScene, options: SourceAssetStudioOptions): void {
  document.body.classList.add("source-asset-studio", options.studioClass);
  document.title = options.title;
  const select = document.createElement("select");
  select.setAttribute("aria-label", options.starterLabel);
  const custom = new Option("Local definition", "");
  custom.disabled = true;
  select.add(custom);
  for (const starter of options.starters) select.add(new Option(starter.label, starter.key));
  const files = document.createElement("input");
  files.type = "file";
  files.multiple = true;
  const openLabel = document.createElement("label");
  openLabel.append(options.openLabel + " ", files);
  const folder = document.createElement("input");
  folder.type = "file";
  folder.multiple = true;
  folder.webkitdirectory = true;
  const folderLabel = document.createElement("label");
  folderLabel.append("Open source folder ", folder);
  const save = document.createElement("button");
  save.type = "button";
  save.textContent = options.downloadLabel;
  const label = document.createElement("label");
  label.htmlFor = options.sourceId;
  label.textContent = options.sourceLabel;
  const editor = document.createElement("textarea");
  editor.id = label.htmlFor;
  editor.spellcheck = false;
  editor.setAttribute("aria-describedby", "status");
  const settings = options.controls?.(editor, (filename, text) => {
    select.value = "";
    void open(() => replace(filename, text, companions));
  });
  for (const control of [select, openLabel, folderLabel, save, settings?.element, label, editor]) {
    if (!control) continue;
    control.classList.add("source-asset-control");
    anchor.before(control);
  }
  let name = "", companions: Record<string, Uint8Array> = {};
  function replace(next: string, text: string, assets: Record<string, Uint8Array>) {
    name = next;
    companions = assets;
    editor.value = text;
    settings?.sync();
    return options.scene(name, text, companions);
  }
  function selectStarter() {
    const starter = options.starters.find(entry => entry.key === select.value);
    if (starter) void open(() => replace(starter.key.split("/").at(-1)!, starter.source, {}));
  }
  select.onchange = selectStarter;
  function load(input: HTMLInputElement) {
    const inputs = Array.from(input.files ?? []);
    input.value = "";
    if (!inputs.length) return;
    void open(async current => {
      const entries = inputs.filter(file => options.accepts(file.name));
      if (entries.length !== 1) throw Error(options.missingEntry);
      const entry = entries[0];
      const { source, assets } = await readSourceSelection(inputs, entry.webkitRelativePath || entry.name, current);
      select.value = "";
      return replace(entry.name, source, assets);
    });
  }
  files.onchange = () => load(files);
  folder.onchange = () => load(folder);
  editor.oninput = () => {
    settings?.sync();
    if (name) void open(() => options.scene(name, editor.value, companions), 150);
  };
  save.onclick = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([editor.value], { type: "application/json" }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
  };
  select.value = options.initialKey;
  selectStarter();
}
