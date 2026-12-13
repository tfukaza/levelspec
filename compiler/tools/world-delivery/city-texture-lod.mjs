import { writeImmutable } from "../delivery/immutable-file.mjs";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";

export const TEXTURE_LOD_RECIPE = `superspec-city-mip2-lanczos3-linear-colour-v1-sharp${sharp.versions.sharp}-vips${sharp.versions.vips}`;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
export const textureLodKey = (bytes, space, recipe = TEXTURE_LOD_RECIPE) =>
  createHash("sha256").update(recipe + "\0" + space + "\0").update(bytes).digest("hex");

const slotProfiles = { baseColorTexture: "color", normalTexture: "normal", metallicRoughnessTexture: "data" };
// Keep large normals on the faster libvips decode measured by the Stoa replay.
const encodedPngFilterTexels = 2 * 1024 * 1024;

/** A texture and its image must be exclusive to the material slots `allowedSlots` admits. Any
 * unknown index/extras alias, AO/edge/emission use or shared protected material
 * disqualifies it. Color and data uses cannot share one generated image. */
export function exclusiveTextureLods(json, allowedSlots) {
  const uses = new Map(), blocked = new Set(), opaque = new Set();
  const policies = (json.materials ?? []).map(allowedSlots);
  const walk = (value, path = [], unknown = false) => {
    if (unknown && Number.isInteger(value)) opaque.add(value);
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (key === "index" && Number.isInteger(child)) {
        const role = path.at(-1), material = Number(path[1]);
        const standard = path[0] === "materials" && (
          path.length === 4 && path[2] === "pbrMetallicRoughness" && ["baseColorTexture", "metallicRoughnessTexture"].includes(role)
          || path.length === 3 && role === "normalTexture");
        if (!standard || !policies[material]?.includes(role)) blocked.add(child);
        else {
          const roles = uses.get(child) ?? new Set(); roles.add(role); uses.set(child, roles);
        }
      }
      walk(child, [...path, key], unknown || key === "extras" || key === "extensions");
    }
  };
  walk(json);
  const images = new Map();
  for (const [index, texture] of (json.textures ?? []).entries()) {
    if (!Number.isInteger(texture.source)) continue;
    const group = images.get(texture.source) ?? { textures: [], spaces: new Set(), roles: new Set(), blocked: false };
    const roles = uses.get(index);
    group.textures.push(index);
    if (blocked.has(index) || opaque.has(index) || !roles || texture.extensions) group.blocked = true;
    else for (const role of roles) {
      group.spaces.add(role === "baseColorTexture" ? "srgb" : "linear");
      group.roles.add(role);
    }
    images.set(texture.source, group);
  }
  return new Map([...images].filter(([index, group]) => !group.blocked && group.spaces.size === 1
    && !opaque.has(index) && !json.images?.[index]?.extensions)
    .map(([index, group]) => [index, { textures: group.textures, space: [...group.spaces][0],
      profile: group.roles.size === 1 ? slotProfiles[[...group.roles][0]] : undefined }]));
}

export async function resizeTextureLod(bytes, { width, height, space }) {
  let image = sharp(bytes, { ignoreIcc: true });
  // glTF pigment is sRGB; filtering happens in linear light. Data channels are
  // already linear numbers. Alpha is retained and premultiplied by libvips while resizing.
  if (space === "srgb") image = image.pipelineColourspace("scrgb").toColourspace("srgb");
  return image.resize({ width, height, fit: "fill", kernel: "lanczos3", fastShrinkOnLoad: false })
    .png({ compressionLevel: 6, adaptiveFiltering: false }).toBuffer();
}

async function resizePreparedTextureLod(bytes, job, native, prepared) {
  const { profile, width, height, sourceWidth, sourceHeight, alpha, encodedPng } = job;
  let far = encodedPng && !prepared
    ? await native.filterOpaquePng(bytes, sourceWidth, sourceHeight, width, height, profile) : undefined;
  if (far === undefined) {
    const pixels = prepared ?? await sharp(bytes, { ignoreIcc: true }).toColourspace("srgb").ensureAlpha()
      .raw({ depth: "uchar" }).toBuffer();
    if (profile === "color" && alpha) {
      // Keep the existing coverage filter for translucent pigment.
      for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 255) return resizeTextureLod(bytes, job);
    }
    far = await native.filter(pixels, sourceWidth, sourceHeight, width, height, profile);
  }
  const output = sharp(far, { raw: { width, height, channels: 4 } });
  if (!alpha) output.removeAlpha();
  return output.png({ compressionLevel: 6, adaptiveFiltering: false }).toBuffer();
}

function profileRecipe(native) {
  return native && `superspec-native-city-png-v1\0${native.recipe}\0${TEXTURE_LOD_RECIPE}`;
}

function imageJob(bytes, metadata, { space, profile, reduction = 4, normalizeNormals = false }, native, sourceSha256) {
  const nativeProfile = metadata.depth === "uchar" && native?.canFilter(metadata.width, metadata.height) ? profile : undefined;
  const encodedPng = !!nativeProfile && native.canFilterEncodedPng(bytes.byteLength) && metadata.format === "png"
    && metadata.space === "srgb" && metadata.channels === 3 && !metadata.hasAlpha && !metadata.isPalette
    && metadata.width * metadata.height <= encodedPngFilterTexels;
  const normalFallback = normalizeNormals && profile === "normal" && !nativeProfile;
  const filterRecipe = nativeProfile ? `${profileRecipe(native)}\0${nativeProfile}`
    : normalFallback ? TEXTURE_LOD_RECIPE + "\0rgb-unit-normal-v1" : TEXTURE_LOD_RECIPE;
  const recipe = reduction === 4 ? filterRecipe : `${filterRecipe}\0downsample-${reduction}`;
  const key = textureLodKey(bytes, space, recipe);
  return { key, sourceSha256, sourceWidth: metadata.width, sourceHeight: metadata.height,
    width: Math.max(1, Math.floor(metadata.width / reduction)), height: Math.max(1, Math.floor(metadata.height / reduction)), space,
    recipe, profile: nativeProfile, normalFallback, alpha: metadata.hasAlpha, encodedPng };
}

async function cachedImage(job, cache, resize, readSource) {
  const imagePath = resolve(cache, job.key + ".png"), receiptPath = imagePath + ".json";
  try {
    const receipt = JSON.parse(await readFile(receiptPath, "utf8")), bytes = await readFile(imagePath);
    const metadata = await sharp(bytes).metadata();
    if (receipt.key !== job.key || receipt.sourceSha256 !== job.sourceSha256 || receipt.recipe !== job.recipe
      || receipt.space !== job.space || receipt.width !== job.width || receipt.height !== job.height
      || receipt.sourceWidth !== job.sourceWidth || receipt.sourceHeight !== job.sourceHeight
      || receipt.artifactSha256 !== hash(bytes) || receipt.byteLength !== bytes.length
      || metadata.width !== job.width || metadata.height !== job.height) throw Error("Invalid texture LOD cache receipt: " + job.key);
    return { ...receipt, imagePath, reused: true };
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  const source = await readSource(job.image);
  if (hash(source) !== job.sourceSha256 || textureLodKey(source, job.space, job.recipe) !== job.key)
    throw Error("Source image changed during texture LOD publication: " + job.key);
  const bytes = await resize(source, job), metadata = await sharp(bytes).metadata();
  if (metadata.width !== job.width || metadata.height !== job.height || metadata.format !== "png")
    throw Error("Texture LOD encoder returned incompatible dimensions or format: " + job.key);
  const receipt = { key: job.key, recipe: job.recipe, sourceSha256: job.sourceSha256, space: job.space,
    sourceWidth: job.sourceWidth, sourceHeight: job.sourceHeight, width: job.width, height: job.height,
    artifactSha256: hash(bytes), byteLength: bytes.length };
  await writeImmutable(imagePath, bytes); await writeImmutable(receiptPath, Buffer.from(JSON.stringify(receipt)));
  return { ...receipt, imagePath, reused: false };
}

async function resizeNormalLod(bytes, { width, height, alpha }) {
  const pixels = await sharp(bytes, { ignoreIcc: true }).toColourspace("srgb").ensureAlpha()
    .resize({ width, height, fit: "fill", kernel: "lanczos3", fastShrinkOnLoad: false }).raw().toBuffer();
  for (let i = 0; i < pixels.length; i += 4) {
    const x = pixels[i] * 2 - 255, y = pixels[i + 1] * 2 - 255, z = pixels[i + 2] * 2 - 255;
    const length = Math.hypot(x, y, z);
    pixels[i] = length ? Math.round(127.5 + 127.5 * x / length) : 128;
    pixels[i + 1] = length ? Math.round(127.5 + 127.5 * y / length) : 128;
    pixels[i + 2] = length ? Math.round(127.5 + 127.5 * z / length) : 255;
  }
  const image = sharp(pixels, { raw: { width, height, channels: 4 } });
  if (!alpha) image.removeAlpha();
  return image.png({ compressionLevel: 6 }).toBuffer();
}

/** A retained core glTF image uses the same PNG companion and receipt as the ordinary publisher. */
export async function cachedCoreTextureLod(bytes, metadata, admission, cache, native, prepared) {
  const job = imageJob(bytes, metadata, admission, native, admission.sourceSha256);
  const filter = job.profile ? (input, settings) => resizePreparedTextureLod(input, settings, native, prepared)
    : job.normalFallback ? resizeNormalLod : resizeTextureLod;
  return cachedImage(job, cache, filter, () => bytes);
}

