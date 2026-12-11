import * as THREE from "three";
import { rasterTuftAtlas } from "../../plugins/treespec/tuft-atlas.ts";

export interface GrassTuftOptions {
  /** Candidate tufts per square meter. */
  density?: number;
  /**
   * Every tuft kept (default), with no test of where the picture changes; false gathers them at edges, light borders and
   * colour changes over a thin base share. Both cost about the same: a tuft's cost is placing and painting it.
   */
  everywhere?: boolean;
  /** Share kept where nothing changes (0 to 1). */
  base?: number;
  /** Tuft heights (m), from the smallest to the largest (most are small: the size is drawn as a square of a random). */
  size?: [number, number];
  /** Tuft width over its height, a range (each tuft its own). */
  aspect?: [number, number];
  /** Close level: extra chubby tufts a square meter, drawn only near the camera (full to near[0] m, gone at near[1]). */
  closeDensity?: number;
  /** The least a tuft's painted normal faces the camera (its paint follows the slope it is seen against). */
  face?: number;
  /** Tall tips: the share only a little lighter than the ground, and the range (times the ground) of the rest. */
  tip?: [number, number, number];
  /** The tall blades' tip colour (linear RGB), a bright lime, brighter where lit. */
  lime?: [number, number, number];
  /** Tall blades: the ground lightness (luma) below which they thin to a tenth, and above which all are kept. */
  light?: [number, number];
  /** Chubby tufts' colour range: brightness (share either way) and warm/cool hue shift (0 to 1). */
  vary?: [number, number];
  near?: [number, number];
  /** Share of the scattered tufts that are tiny-stroke clusters (the rest are short chubby tufts). */
  clusterShare?: number;
  /** Tall thin blades: candidates a square meter (kept only in patches) and the patches' grid cell and radius range (m). */
  tallDensity?: number;
  tallPatch?: [number, [number, number]];
  /** Share of tall candidates kept between patches. */
  tallFloor?: number;
  /** The thin tufts' brightness over the ground's paint and their hue variation (0 none, 1 full). */
  brightness?: number;
  hue?: number;
  /** Colour factor of the clusters where lit (short grass in the sun). */
  sparkle?: [number, number, number];
  /** Tufts fade out from 60 % of this distance (m) and are gone at it. */
  far?: number;
  seed?: number;
}

export function tuftAtlas(seed = 11, blur = 9): THREE.DataTexture {
  const atlas = rasterTuftAtlas(seed, blur);
  return tuftTexture(atlas.rgba, atlas.width, atlas.height);
}

export function tuftTexture(data: Uint8Array<ArrayBuffer>, width: number, height: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.colorSpace = THREE.NoColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
