import type { SourceLocation } from "../browser/model/packet.ts";
import {
  appendBuildingElement, buildingTag, editBuildingAttributes, readBuildingSource, removeBuildingElement,
  type AmlBuildingSource, type AmlElement,
} from "./level-building-source.ts";
import { maxBuildingSeed, proceduralBuildData, proceduralKit, proceduralKitId, shellLabels } from "./level-plan-source.ts";
import { record } from "../studiospec/src/prefab.ts";

const placement = "position rotation scale frame";
const surfaces = `material ${placement} visible collidable`;
const fields: Record<string, string> = {
  building: `src width depth floors height shell seed footprint front-edge subtheme entrance ${placement} collidable`,
  "building-membership": "label members",
  interior: "theme casework-display",
  "interior-room": "role footprint ceiling-height",
  "interior-join": "from to",
  "interior-door": "from to slot at width height open",
  "interior-window": "from to slot at width height sill",
  "collision-box": "width depth height position rotation",
  group: `${placement} visible collidable`,
  assembly: `${placement} visible collidable`,
  instance: `ref ${placement} visible collidable`,
  definition: "",
  wall: `path height thickness alignment ${surfaces}`,
  slab: `profile elevation datum thickness ${surfaces}`,
  roof: `profile elevation datum thickness ${surfaces}`,
  extrusion: `profile distance ${surfaces}`,
  box: `width depth height anchor ${surfaces}`,
  cylinder: `radius height anchor ${surfaces}`,
  stairs: `path width count thickness ${surfaces}`,
  ramp: `path width thickness ${surfaces}`,
  opening: "host shape profile center width height radius mode depth offset",
  frame: "opening depth border offset material visible collidable",
  glazing: "opening depth offset material visible collidable",
  window: "opening open visible collidable",
  "face-material": "host face material profile projection",
  "visual-item": `src ${placement} host face facade-path path offset parameters visible`,
  "visual-mesh": `src ${placement} visible collidable`,
  path: `points paths elevation closed ${placement}`,
  line: "to",
  quadratic: "controls to",
  cubic: "controls to",
  bezier: "controls to",
  arc: "center radii start sweep rotation",
  profile: `points paths ${placement}`,
  hole: "points paths",
  datum: "elevation datum",
  "coordinate-frame": placement,
  material: "color roughness metalness opacity",
};
const captions: Record<string, string> = {
  "building-membership": "Building membership", interior: "Fitted ground floor",
  "interior-room": "Room", "interior-join": "Open-plan join", "interior-door": "Door", "interior-window": "Window",
  "collision-box": "Collision box", "face-material": "Face finish",
};
const word = (name: string) => name.replaceAll("-", " ");
const title = (kind: string) => captions[kind] ?? kind[0].toUpperCase() + word(kind.slice(1));
const kind = (element: Element) => element.parentElement?.tagName === "interior" ? `interior-${element.tagName}` : element.tagName;
const containingDefinition = (element: Element) => element.parentElement?.closest("definition") ?? null;
const choices: Record<string, string[]> = {
  theme: ["graphic-pop", "sculpted-white", "blue-glass"],
  "casework-display": ["klali"],
  visible: ["true", "false"], collidable: ["true", "false"], entrance: ["true", "false"],
  open: ["true", "false"], closed: ["true", "false"], role: ["lobby", "commons"],
  alignment: ["center", "left", "right"], projection: ["xy", "xz", "yz"],
};
const curtainWall = "@standard/tokyo-office/teal-kit/curtain-wall.geometry.json";
const numbers = new Set("width depth height floors front-edge seed ceiling-height elevation thickness distance radius count offset sill border roughness metalness opacity".split(" "));
const geometryRefs = ["ref", "path", "profile", "paths", "host", "opening", "facade-path", "material", "datum", "frame"];
const positionInPlan = new Set(["footprint", "points", "parameters", "members"]);
const authoredContainers = ["group", "assembly"];
const newNative = ["wall", "slab", "roof", "box", "opening", "glazing", "visual-item"];
function objectRequest(element: Element | undefined) {
  if (element?.tagName !== "object") return;
  try {
    const request = JSON.parse(element.getAttribute("build") ?? "");
    if (!record(request) || !record(request.parameters) || typeof request.generator !== "string" ||
        (request.seed !== undefined && typeof request.seed !== "number") ||
        (request.context !== undefined && !record(request.context))) return;
    const kit = proceduralKitId(request.generator);
    if (kit) return {kit, parameters:request.parameters, context:request.context, seed:request.seed};
  } catch { return; }
}
const required: Record<string, string[]> = {
  "building-membership": ["members"], interior: ["theme"], "interior-room": ["role", "footprint"],
  "interior-join": ["from", "to"],
  wall: ["path", "height", "thickness"], slab: ["profile", "thickness"], roof: ["profile", "thickness"],
  box: ["width", "depth", "height"], opening: ["host"], glazing: ["opening", "depth"], "visual-item": ["src"],
  "face-material": ["host", "face", "material"],
};

function references(element: Element, names: readonly string[]): string[] {
  return names.flatMap(name => (element.getAttribute(name) ?? "").trim().split(/\s+/)
    .filter(Boolean).map(value => name === "paths" ? value.replace(/^-/, "") : value));
}

function assemblyElements(model: AmlBuildingSource, context: Element): AmlElement[] {
  const direct = new Set<Element>();
  const byId = new Map<string, Element[]>();
  const attachments = new Map<string, Element[]>();
  for (const { element } of model.nodes) {
    if (!element.closest("definition")) {
      for (const ref of references(element, ["host", "opening"])) {
        const host = ref.split("/")[0];
        const members = attachments.get(host) ?? [];
        members.push(element);
        attachments.set(host, members);
      }
    }
    if (!element.id || element.closest("interior")) continue;
    const matches = byId.get(element.id) ?? [];
    matches.push(element);
    byId.set(element.id, matches);
  }
  function addTree(element: Element) {
    if (direct.has(element)) return;
    direct.add(element);
    for (const child of element.children) addTree(child);
  }
  function resolve(id: string, local: Element | null = null) {
    const matches = byId.get(id) ?? [];
    const scoped = local && matches.find(element => containingDefinition(element) === local);
    return scoped || matches.find(element => !containingDefinition(element));
  }
  if (context.tagName === "building-membership") {
    direct.add(context);
    for (const id of references(context, ["members"])) {
      const member = resolve(id) ?? resolve(id.split("/")[0]);
      if (member) addTree(member);
    }
  } else addTree(context);
  for (const element of direct) {
    if (!element.closest("definition")) {
      for (const attachment of attachments.get(element.id) ?? []) addTree(attachment);
    }
    for (const id of references(element, geometryRefs)) {
      const target = resolve(id, containingDefinition(element));
      if (target) addTree(target);
    }
  }
  return [...direct].filter(element => Object.hasOwn(fields, kind(element)) || objectRequest(element))
    .map(element => model.byElement.get(element)!);
}

function selectField(label: string) {
  const wrapper = document.createElement("label");
  wrapper.textContent = label;
  const select = document.createElement("select");
  wrapper.append(select);
  return { wrapper, select };
}

function formFields(form: HTMLFormElement, tag: string, node: Element | undefined, parent: Element, defaultMembers: string) {
  const isConnection = ["interior-join", "interior-door", "interior-window"].includes(tag);
  const interior = node?.closest("interior") ?? parent.closest("interior");
  const rooms = [...interior?.children ?? []].filter(child => child.tagName === "room").map(room => room.id);
  const request = objectRequest(node);
  const kitId = tag === "building" ? request?.kit ?? proceduralKitId(node?.getAttribute("src") ?? "") : undefined;
  const kit = kitId && proceduralKit(kitId);
  const names = fields[tag]?.split(" ").filter(name => name &&
    (!kit || !["footprint", "front-edge", "subtheme", "entrance", "scale"].includes(name)) && (!request || name !== "src")) ?? [];
  const hasFittedLayout = tag === "building" && !!node?.querySelector(":scope > interior");
  const addingId = node === undefined && tag !== "interior";
  const attachment = tag === "visual-item" ? selectField("Placement") : undefined;
  if (attachment) {
    attachment.select.replaceChildren(new Option("Independent", ""), new Option("Along a path", "path"),
      new Option("On a wall face", "host"), new Option("Separate façade guide", "guide"));
    attachment.select.value = node?.hasAttribute("facade-path") ? "guide"
      : node?.hasAttribute("host") ? "host" : node?.hasAttribute("path") ? "path" : "";
  }
  const inputs = new Map<string, HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>();
  for (const name of addingId ? ["id", ...names] : names) {
    if (name === "shell" && !kit?.shells && !node?.hasAttribute("shell")) continue;
    const value = String(node?.getAttribute(name) ?? (request && (name === "seed" ? request.seed : request.parameters[name])) ?? (name === "members" ? defaultMembers : ""));
    const label = document.createElement("label");
    label.textContent = name === "footprint" && tag === "interior-room" ? "Local XY footprint" : word(name);
    let options = choices[name];
    if (isConnection && ["from", "to"].includes(name)) options = tag === "interior-join" ? rooms : [...rooms, "exterior"];
    if (name === "shell") options = hasFittedLayout ? ["ground-access"] : [...kit?.shells ?? ["ground-access", "upper-storeys"]];
    if (name === "face") options = tag === "visual-item" ? ["front", "back"] : ["all", "top", "bottom", "front", "back", "left", "right", "side", "reveal"];
    let input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    if (options) {
      const list = document.createElement("select");
      if (name !== "shell" || !hasFittedLayout) list.add(new Option(name === "shell" ? "Solid (default)" : "Default", ""));
      for (const option of options) list.add(new Option(option in shellLabels ? shellLabels[option as keyof typeof shellLabels] : word(option), option));
      if (value && !options.includes(value)) list.add(new Option(value, value));
      input = list;
    } else if (positionInPlan.has(name)) {
      const multiline = document.createElement("textarea");
      multiline.rows = 2;
      multiline.spellcheck = false;
      if (name === "footprint") multiline.placeholder = "x y; x y; x y";
      input = multiline;
    } else {
      const field = document.createElement("input");
      field.type = numbers.has(name) && (!value || Number.isFinite(Number(value))) ? "number" : "text";
      if (field.type === "number") field.step = ["floors", "seed", "count", "front-edge"].includes(name) ? "1" : "any";
      if (kit && (name === "width" || name === "depth" || name === "floors")) {
        const { min, max, step } = kit[name];
        field.min = String(min);
        field.max = max === undefined ? "" : String(max);
        field.step = String(step ?? "any");
        field.placeholder = String(min);
        field.readOnly = step === undefined;
      }
      if (tag === "building" && name === "seed") {
        field.min = "0";
        field.max = String(maxBuildingSeed);
      }
      if (name === "id") field.pattern = "[A-Za-z_][A-Za-z0-9_.:\\/\\-]*";
      if (name === "ceiling-height") { field.min = "2.52"; field.max = "3.60"; }
      input = field;
    }
    input.name = name;
    input.value = value;
    if (input instanceof HTMLInputElement && input.type === "number" && value && !input.value) {
      input.type = "text";
      input.value = value;
    }
    input.required = name === "id" || ((!node || tag.startsWith("interior") || tag === "building-membership")
      && Boolean(required[tag]?.includes(name)));
    if (name === "slot") {
      const list = document.createElement("datalist");
      list.id = "level-building-slots";
      const slots = tag === "interior-door"
        ? ["storefront-entry"] : ["storefront-west-sidelight", "storefront-east-sidelight"];
      for (const slot of slots) list.append(new Option(slot));
      input.setAttribute("list", list.id);
      label.append(list);
    }
    label.append(input);
    inputs.set(name, input);
    form.append(label);
    if (name === "src" && attachment) form.append(attachment.wrapper);
  }
  const updateControl = (name: string, active: boolean, needed = false) => {
    const input = inputs.get(name);
    if (!input) return;
    input.disabled = !active;
    input.required = needed && active;
    input.parentElement!.hidden = !active;
  };
  function update() {
    if (tag === "interior") updateControl("casework-display", inputs.get("theme")?.value === "graphic-pop");
    if (isConnection && tag !== "interior-join") {
      const exterior = ["from", "to"].some(name => inputs.get(name)?.value === "exterior");
      updateControl("slot", exterior, true);
      for (const name of ["at", "width", "height", "sill"]) updateControl(name, !exterior, true);
    }
    if (attachment) {
      const available = inputs.get("src")?.value.trim() === curtainWall || !!attachment.select.value;
      const attached = attachment.select.value;
      const hosted = attached === "host" || attached === "guide";
      attachment.wrapper.hidden = !available;
      updateControl("path", attached === "path", true);
      updateControl("host", hosted, true);
      updateControl("face", hosted);
      updateControl("facade-path", attached === "guide", true);
      updateControl("offset", attached === "host");
      for (const name of placement.split(" ")) updateControl(name, !hosted);
    }
  }
  if (isConnection) for (const name of ["from", "to"]) inputs.get(name)!.required = true;
  for (const name of ["theme", "from", "to"]) inputs.get(name)?.addEventListener("change", update);
  attachment?.select.addEventListener("change", update);
  if (attachment) inputs.get("src")?.addEventListener("input", update);
  update();
  return inputs;
}

/** Edit AML in its authored scope, including objects that have no selectable mesh. */
export function levelBuildingEditor(parent: HTMLElement, source: HTMLTextAreaElement, commit: (next: string) => boolean) {
  const details = document.createElement("details");
  details.className = "level-building-editor";
  details.setAttribute("name", "level-builder-panels");
  const summary = document.createElement("summary");
  summary.textContent = "Edit buildings";
  const panel = document.createElement("div");
  panel.className = "level-building-panel";
  const scope = selectField("Building");
  const object = selectField("Element");
  const add = selectField("Add element");
  const form = document.createElement("form");
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  panel.append(scope.wrapper, object.wrapper, add.wrapper, form, status);
  details.append(summary, panel);
  parent.append(details);

  let model: AmlBuildingSource | undefined;
  let selectedKey = "";
  let inputs: ReturnType<typeof formFields>;
  let draft: string | undefined;
  let picked: AmlElement | undefined;
  let destination: AmlElement | undefined;
  let nextScope: string | undefined;
  let visibleNodes: AmlElement[] = [];

  const currentContext = () => model?.nodes.find(node => node.key === scope.select.value);
  const selectionLabel = ({ element }: AmlElement) => {
    const kitId = objectRequest(element)?.kit ?? (element.tagName === "building" && proceduralKitId(element.getAttribute("src") ?? ""));
    const type = (kitId && proceduralKit(kitId)?.label) || title(kind(element));
    const id = element.getAttribute("label") || element.id || element.getAttribute("slot");
    if (id) return `${type} · ${id}`;
    const parent = element.parentElement;
    if (!parent?.id) return type;
    return `${type} · ${parent.id} · ${[...parent.children].indexOf(element) + 1}`;
  };

  function additions(context: AmlElement): Map<string, AmlElement> {
    const allowed = new Map<string, AmlElement>();
    const element = picked?.element ?? context.element;
    const interior = element.closest("interior");
    if (interior) for (const name of ["room", "join", "door", "window"]) {
      allowed.set(`interior-${name}`, model!.byElement.get(interior)!);
    }
    const building = element.closest("building,object");
    if (building) {
      const node = model!.byElement.get(building)!;
      if (objectRequest(building)?.kit === "framed-window-office"
          && !Array.from(building.children).some(child => child.tagName === "interior")) allowed.set("interior", node);
    }
    if (["architecture", "definition", ...authoredContainers].includes(element.tagName)) {
      for (const name of newNative) allowed.set(name, picked ?? context);
    }
    if (element.tagName === "wall" && element.id && element.parentElement) {
      allowed.set("face-material", model!.byElement.get(element.parentElement)!);
    }
    allowed.set("building-membership", model!.root);
    return allowed;
  }

  function renderForm() {
    const context = currentContext();
    form.replaceChildren();
    status.textContent = "";
    if (!context) return;
    picked = model!.nodes.find(node => node.key === object.select.value);
    const allowed = additions(context);
    destination = draft ? allowed.get(draft) : undefined;
    if (!destination) draft = undefined;
    add.select.replaceChildren(new Option("Choose element type", ""),
      ...[...allowed.keys()].map(name => new Option(title(name), name)));
    add.select.value = draft ?? "";
    const node = draft ? undefined : picked?.element;
    const tag = draft ?? (objectRequest(node) ? "building" : node && kind(node));
    if (!tag || !fields[tag]) return;
    const members = context.element.id;
    inputs = formFields(form, tag, node, destination?.element ?? context.element,
      context.element.tagName !== "architecture" && context.element.tagName !== "building-membership" ? members : "");
    if (draft === "face-material" && picked?.element.id) inputs.get("host")!.value = picked.element.id;
    const actions = document.createElement("div");
    actions.className = "level-building-actions";
    const apply = document.createElement("button");
    apply.textContent = draft ? `Add ${title(tag).toLowerCase()}` : "Apply changes";
    actions.append(apply);
    if (!draft && picked && /^(interior(?:-.*)?|building-membership)$/.test(tag)) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = `Remove ${title(tag).toLowerCase()}`;
      remove.addEventListener("click", removeSelected);
      actions.append(remove);
    }
    form.append(actions);
  }

  function renderObjects() {
    const context = currentContext();
    visibleNodes = context ? assemblyElements(model!, context.element) : [];
    object.select.replaceChildren(new Option("Select element", ""),
      ...visibleNodes.map(node => new Option(selectionLabel(node), node.key)));
    object.select.value = visibleNodes.some(node => node.key === selectedKey) ? selectedKey : visibleNodes[0]?.key ?? "";
    selectedKey = object.select.value;
    renderForm();
  }

  function refresh() {
    if (!details.open || model?.source === source.value) return;
    const oldContext = currentContext()?.element.id;
    const oldRoot = model?.root.element.id;
    const oldSelected = picked && selectedKey === picked.key ? picked.element.id : undefined;
    model = readBuildingSource(source.value);
    if (oldRoot !== model?.root.element.id) { selectedKey = ""; draft = undefined; }
    const contexts = model?.nodes.filter(({ element }) => objectRequest(element) || element.tagName === "building" || element.tagName === "building-membership"
      || (authoredContainers.includes(element.tagName) && element.id && !element.closest("definition"))) ?? [];
    if (model) contexts.unshift(model.root);
    scope.select.replaceChildren(...contexts.map(node =>
      new Option(node === model!.root ? "Scene architecture" : selectionLabel(node), node.key)));
    const context = oldRoot === model?.root.element.id && contexts.find(node => node.element.id === (nextScope ?? oldContext));
    nextScope = undefined;
    scope.select.value = context ? context.key : contexts.find(node => node.element.tagName === "building-membership")?.key
      ?? contexts.find(node => objectRequest(node.element) || node.element.tagName === "building")?.key ?? "";
    if (oldSelected && !model?.nodes.some(node => node.key === selectedKey && node.element.id === oldSelected)) selectedKey = "";
    renderObjects();
    if (!model) status.textContent = "Correct the AML syntax to edit the building.";
  }

  function removeSelected() {
    if (!picked || !model || model.source !== source.value) return;
    const element = picked.element;
    if (kind(element) === "interior-room") {
      const siblings = [...element.parentElement!.children].filter(child => child !== element);
      if (siblings.some(child => references(child, ["from", "to"]).includes(element.id))) {
        status.textContent = "Remove or redirect the connections to this room first.";
        return;
      }
      if (!siblings.some(child => child.tagName === "room")) {
        status.textContent = "The interior needs a room. Remove the fitted ground floor to clear its layout.";
        return;
      }
    }
    selectedKey = model.byElement.get(element.parentElement!)?.key ?? "";
    commit(removeBuildingElement(model.source, picked));
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!model || model.source !== source.value) return;
    const values = Object.fromEntries([...inputs].map(([name, input]) => {
      const value = input.disabled ? "" : input.value;
      return [name, value === picked?.element.getAttribute(name) ? value : value.trim()];
    }));
    if (values.from && values.from === values.to) {
      status.textContent = "Select two different sides for this connection.";
      return;
    }
    if (draft && destination) {
      const name = draft.replace(/^interior-/, "");
      const id = values.id;
      if (id && (id === "exterior" && draft.startsWith("interior-")
          || [...destination.element.children].some(child => child.id === id))) {
        status.textContent = "Choose an unused ID in this scope.";
        return;
      }
      let next = model.source;
      if (draft === "interior") {
        const lobby = buildingTag("room", { id: "lobby", role: "lobby", footprint: "-6.74 -4.16; 3.52 -4.16; 3.52 -0.22; -6.74 -0.22" });
        const entry = buildingTag("door", { id: "entry", from: "exterior", to: "lobby", slot: "storefront-entry", open: "true" });
        const layout = buildingTag("interior", { storey: "ground", ...values }, [lobby, entry]);
        const request = objectRequest(destination.element);
        if (!request) return;
        try {
          const data = proceduralBuildData(request.kit, {...request.parameters,shell:"ground-access"}, request.seed, {...request.context,amlInterior:true})!;
          next = editBuildingAttributes(next, destination, { ...data, src: "" });
        } catch (error) { status.textContent = String(error); return; }
        const building = readBuildingSource(next)!.nodes.find(node => node.key === destination!.key)!;
        next = appendBuildingElement(next, building, layout);
      } else next = appendBuildingElement(next, destination, buildingTag(name, values));
      selectedKey = `${destination.key}/${destination.element.children.length}`;
      if (draft === "building-membership") nextScope = id;
      draft = undefined;
      commit(next);
    } else if (picked) {
      const request = objectRequest(picked.element);
      if (request) {
        const parameters = {...request.parameters};
        for (const key of ["width","depth","height","floors","shell","collidable"]) {
          if (!(key in values)) continue;
          if (!values[key]) delete parameters[key];
          else parameters[key] = key === "shell" ? values[key] : key === "collidable" ? values[key] === "true" : Number(values[key]);
          delete values[key];
        }
        const seed = values.seed ? Number(values.seed) : undefined;
        delete values.seed;
        try {
          Object.assign(values, proceduralBuildData(request.kit, parameters, seed, request.context), { src: "" });
        } catch (error) { status.textContent = String(error); return; }
      }
      commit(editBuildingAttributes(model.source, picked, values));
    }
  });
  scope.select.addEventListener("change", () => { selectedKey = ""; draft = undefined; renderObjects(); });
  object.select.addEventListener("change", () => { selectedKey = object.select.value; draft = undefined; renderForm(); });
  add.select.addEventListener("change", () => { draft = add.select.value || undefined; renderForm(); });
  details.addEventListener("toggle", refresh);
  source.addEventListener("input", refresh);

  return (location: SourceLocation | undefined, open = false) => {
    if (open) details.open = true;
    refresh();
    if (open && model && location) {
      const target = model.nodes.find(node => node.start === location.offset);
      if (target && [...scope.select.options].some(option => option.value === target.key)) {
        draft = undefined;
        selectedKey = target.key;
        scope.select.value = target.key;
        renderObjects();
      }
    }
    if (!location || !details.open || model?.source !== source.value || draft) return;
    const selected = visibleNodes.find(node => node.start === location.offset);
    if (selected && selected !== picked) {
      selectedKey = selected.key;
      object.select.value = selectedKey;
      renderForm();
    }
  };
}
