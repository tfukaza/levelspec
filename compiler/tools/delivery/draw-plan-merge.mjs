import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { mergeDrawGroupsInGlb } from "superspec/tools/publication/draw-plan-merge.mjs";
export * from "superspec/tools/publication/draw-plan-merge.mjs";

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) throw new Error("Usage: node tools/delivery/draw-plan-merge.mjs in.glb out.glb");
  const source = readFileSync(input);
  const { bytes, report } = await mergeDrawGroupsInGlb(source);
  writeFileSync(output, bytes);
  console.log(JSON.stringify({ groups: report.groups, sourceDraws: report.sourceDraws, mergedNodes: report.mergedNodes,
    kept: report.kept, releasedViews: report.releasedViews.length, bytesBefore: source.length, bytesAfter: bytes.length }));
}
