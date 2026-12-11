import * as THREE from "three";
import { reflectionPanorama, reflectionProbeTexture, strongReflectionRadius, type ReflectionField } from "#render-engine";

/** A Z-up skybox and a local probe from the same directional image. Broad
 * warm and cool landmarks make parallax and roughness easy to compare. */
export class ReflectionPreview {
  readonly skybox: THREE.DataTexture;
  readonly probe: ReflectionField;
  readonly enabled = { value: false };

  constructor() {
    const width = 256, height = 128;
    const pixels = new Float32Array(width * height * 3);
    const landmarks = [
      { heading: -1.95, width: .16, height: .31, tint: [.16, .13, .10] },
      { heading: -.88, width: .34, height: .38, tint: [.58, .37, .21] },
      { heading: -.12, width: .23, height: .21, tint: [.26, .37, .43] },
      { heading: 1.1, width: .45, height: .22, tint: [.23, .30, .33] },
      { heading: 2.52, width: .33, height: .44, tint: [.36, .27, .20] },
    ];
    const { lerp, smoothstep } = THREE.MathUtils;
    for (let row = 0; row < height; row++) {
      const polar = Math.PI * ((row + .5) / height - .5);
      for (let column = 0; column < width; column++) {
        const azimuth = 2 * Math.PI * ((column + .5) / width - .5);
        const y = Math.sin(polar), x = Math.cos(polar) * Math.cos(azimuth), z = Math.cos(polar) * Math.sin(azimuth);
        const heading = Math.atan2(y, x);
        const sky = smoothstep(z, -.045, .045), altitude = smoothstep(z, 0, .85);
        const horizon = Math.exp(-5 * Math.abs(z));
        const cloud = smoothstep(Math.sin(5 * heading + z * 5) + .35 * Math.sin(11 * heading - 7 * z), .32, 1.2)
          * smoothstep(z, .06, .17) * (1 - smoothstep(z, .34, .74));
        let r = lerp(.10 + .04 * horizon, lerp(.82, .18, altitude), sky);
        let g = lerp(.12 + .04 * horizon, lerp(.77, .40, altitude), sky);
        let b = lerp(.14 + .04 * horizon, lerp(.71, .72, altitude), sky);
        r = lerp(r, .90, cloud * .28); g = lerp(g, .89, cloud * .28); b = lerp(b, .86, cloud * .28);
        for (const landmark of landmarks) {
          const offset = heading - landmark.heading;
          const separation = Math.abs(Math.atan2(Math.sin(offset), Math.cos(offset)));
          const side = 1 - smoothstep(separation, landmark.width - .016, landmark.width + .016);
          const silhouette = side * smoothstep(z, -.18, -.045) * (1 - smoothstep(z, landmark.height - .012, landmark.height + .012));
          const light = .77 + .23 * smoothstep(offset, -.04, .04);
          r = lerp(r, light * landmark.tint[0], silhouette);
          g = lerp(g, light * landmark.tint[1], silhouette);
          b = lerp(b, light * landmark.tint[2], silhouette);
        }
        pixels.set([r, g, b], (row * width + column) * 3);
      }
    }
    this.skybox = reflectionPanorama(pixels, width, height, "Sample reflection skybox", false);
    this.skybox.mapping = THREE.EquirectangularReflectionMapping;
    const filtered = reflectionPanorama(pixels, width, height, "Sample Kuwahara panorama", true, 3);
    const strong = reflectionPanorama(pixels, width, height, "Sample broad Kuwahara panorama", true, strongReflectionRadius(width));
    const stride = width * height * 4;
    const layers = new Uint8Array(stride * 3);
    layers.set(filtered.image.data as Uint8Array);
    layers.set(this.skybox.image.data as Uint8Array, stride);
    layers.set(strong.image.data as Uint8Array, stride * 2);
    this.probe = {
      texture: reflectionProbeTexture(layers, width, height, 3), hasBaseLayers: true, hasStrongLayers: true, upAxis: "z",
      centers: [new THREE.Vector3()], low: [new THREE.Vector4(-4, -4, -4, .25)], high: [new THREE.Vector3(4, 4, 4)],
      ids: ["studio-preview"], enabled: this.enabled,
    };
    filtered.dispose();
    strong.dispose();
  }

  fit(bounds: THREE.Box3): void {
    if (bounds.isEmpty()) return;
    const margin = Math.max(2, bounds.getSize(new THREE.Vector3()).length());
    bounds.getCenter(this.probe.centers[0]);
    this.probe.low[0].set(bounds.min.x - margin, bounds.min.y - margin, bounds.min.z - margin, margin * .25);
    this.probe.high[0].copy(bounds.max).addScalar(margin);
  }

  dispose(): void {
    this.skybox.dispose();
    this.probe.texture.dispose();
  }
}
