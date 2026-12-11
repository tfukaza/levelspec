import { packMaterialEdges, readMaterialEdges } from "./material-edges.mjs";

function gltfNormal(data) {
  // Both bakers write tangent +Y toward atlas -V. The publisher flips V for glTF.
  for (let i = 1; i < data.length; i += 4) data[i] = 255 - data[i];
  return data;
}

function edges(item, pack) {
  const { mat, grazing, specular } = item;
  const { width, height } = mat.map.image;
  const { pixels, active } = pack({ grazing, specular, width, height });
  item.edge = active ? [grazing.from.value, grazing.to.value] : null;
  return { data: pixels, width, height };
}

/** Read an emitted map once, using the same strength as the exported material. */
export function buildingEmission(material, pixels, receiver = material.name) {
  if (!material.emissiveMap) return undefined;
  const emission = { mat: material, strength: 0 };
  const image = pixels(material.emissiveMap, emission);
  if (!Number.isFinite(emission.strength) || emission.strength < 0)
    throw Error(`Invalid emission strength on ${receiver}.`);
  return emission.strength > 0 ? { image, strength: emission.strength } : undefined;
}

export function webGlBuildingPixels({ renderer, gl }) {
  const fbo = gl.createFramebuffer();
  function bind(tex) {
    const { width, height } = tex.image;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D,
      renderer.properties.get(tex).__webglTexture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw Error("Unreadable texture " + tex.name);
    return [width, height];
  }
  function reset() {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    renderer.resetState();
  }
  return {
    pixels(tex, emission, normal) {
      if (normal && tex.isDataTexture) return nativeBuildingPixels.pixels(tex, emission, normal);
      const [width, height] = bind(tex);
      const data = new Uint8Array(width * height * 4);
      if (emission) {
        const hdr = new Float32Array(data.length);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, hdr);
        let peak = 0;
        for (let i = 0; i < hdr.length; i += 4) peak = Math.max(peak, hdr[i], hdr[i + 1], hdr[i + 2]);
        emission.strength = Math.ceil(peak);
        for (let i = 0; i < hdr.length; i += 4) {
          for (let channel = 0; channel < 3; channel++) {
            const value = Math.max(0, hdr[i + channel]) / (emission.strength || 1);
            data[i + channel] = Math.round(255 * (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055));
          }
          data[i + 3] = 255;
        }
      } else gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
      if (gl.getError() !== gl.NO_ERROR) throw Error("Texture readback failed: " + tex.name);
      return { data: normal ? gltfNormal(data) : data, width, height };
    },
    edges(item) {
      return edges(item, config => readMaterialEdges({ ...config, gl, bind, texture(name) {
        const slot = item.mat.userData.liveTextureSlots.get(name);
        return item.mat.userData.liveUniforms["msLiveTex" + slot + "Map"].value;
      } }));
    },
    reset,
    close() { reset(); gl.deleteFramebuffer(fbo); },
  };
}

export const nativeBuildingPixels = {
  pixels(texture, emission, normal) {
    if (emission) emission.strength = emission.mat.emissiveIntensity;
    const image = texture.image;
    return normal ? { ...image, data: gltfNormal(image.data.slice()) } : image;
  },
  edges(item) {
    return edges(item, config => packMaterialEdges({ ...config,
      texture: name => item.mat.userData.nativeLiveTextures.get(name),
      read: texture => Float32Array.from(texture.image.data, value => value / 255),
    }));
  },
  reset() {},
  close() {},
};
