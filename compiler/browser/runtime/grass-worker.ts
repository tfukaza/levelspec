import { prepareGrass } from "../../plugins/treespec/grass.ts";
import type { GrassTuftInput } from "../../plugins/treespec/tufts.ts";

self.onmessage = ({ data }: MessageEvent<GrassTuftInput>) => {
  try {
    const bytes = prepareGrass(data);
    self.postMessage({ bytes }, { transfer: [bytes] });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
