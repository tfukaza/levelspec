/** Portable texture sampler enums from glTF 2.0. */
export const GLTF_FILTER = {
  nearest: 9728, linear: 9729,
  nearestMipmapNearest: 9984, linearMipmapNearest: 9985,
  nearestMipmapLinear: 9986, linearMipmapLinear: 9987,
} as const;

export const GLTF_WRAP = { clampToEdge: 33071, repeat: 10497, mirroredRepeat: 33648 } as const;

export type TextureMinFilter = (typeof GLTF_FILTER)[keyof typeof GLTF_FILTER];
export type TextureMagFilter = typeof GLTF_FILTER.nearest | typeof GLTF_FILTER.linear;
export type TextureWrap = (typeof GLTF_WRAP)[keyof typeof GLTF_WRAP];
export interface TextureSampler {
  magFilter?: TextureMagFilter;
  minFilter?: TextureMinFilter;
  wrapS?: TextureWrap;
  wrapT?: TextureWrap;
}

export const TEXTURE_SAMPLER_CHANNELS = {
  baseColor: "texture", normal: "normalTexture", metallicRoughness: "metallicRoughnessTexture",
  emissive: "emissiveTexture", occlusion: "occlusionTexture",
} as const;
export type TextureSamplerRole = keyof typeof TEXTURE_SAMPLER_CHANNELS;
export type TextureSamplers = Partial<Record<TextureSamplerRole, TextureSampler>>;
type Channels = Partial<Record<(typeof TEXTURE_SAMPLER_CHANNELS)[TextureSamplerRole], string | null>>;

const admitted: Record<keyof TextureSampler, readonly number[]> = {
  magFilter: [GLTF_FILTER.nearest, GLTF_FILTER.linear],
  minFilter: Object.values(GLTF_FILTER),
  wrapS: Object.values(GLTF_WRAP),
  wrapT: Object.values(GLTF_WRAP),
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function validTextureSamplers(value: unknown, channels: Channels): boolean {
  return value === undefined || record(value) && Object.entries(value).every(([role, sampler]) =>
    Object.hasOwn(TEXTURE_SAMPLER_CHANNELS, role) && typeof channels[TEXTURE_SAMPLER_CHANNELS[role as TextureSamplerRole]] === "string"
    && record(sampler) && Object.entries(sampler).every(([field, value]) =>
      Object.hasOwn(admitted, field) && typeof value === "number" && admitted[field as keyof TextureSampler].includes(value)));
}
