import { parsePostProcessingProfile } from "#render-engine/profiles";
import industrialProfile from "../../crates/engine/src/construction/standard/industrial.post-processing.json" with { type: "json" };
import standardThemes from "../../crates/profiles/src/standard_themes.json" with { type: "json" };
import { architectureAttribute, architectureTag } from "./aml-root.ts";

export const studioPostProcessingAsset = ".superspec-post-processing.json";
const industrialDefault = parsePostProcessingProfile(industrialProfile);

export function readStudioPostProcessing(bytes?: Uint8Array) {
  if (!bytes) return;
  try {
    return parsePostProcessingProfile(JSON.parse(new TextDecoder().decode(bytes)));
  } catch (error) {
    throw Error(`${studioPostProcessingAsset}: ${(error as Error).message}`, { cause: error });
  }
}

export function resolveStudioPostProcessing(source: string, bytes?: Uint8Array) {
  if (bytes) return readStudioPostProcessing(bytes);
  const tag = source.match(architectureTag)?.[2];
  const attribute = tag && architectureAttribute(tag, "theme");
  if (!attribute) return;
  // Theme identifiers are ASCII. Match the XML reader's numeric character decoding.
  const theme = (attribute[2] ?? attribute[3]).replace(/&#(x[\da-fA-F]+|\d+);/g, (reference: string, digits: string) => {
    const value = digits.startsWith("x") ? Number.parseInt(digits.slice(1), 16) : Number(digits);
    return value < 128 ? String.fromCharCode(value) : reference;
  });
  if (Object.hasOwn(standardThemes, theme)) return industrialDefault;
}
