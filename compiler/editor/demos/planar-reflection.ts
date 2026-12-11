import { Box3, PlaneGeometry, Vector3, type Object3D } from "three";
import { Reflector } from "three/addons/objects/Reflector.js";

const shader = {
  name: "StudioPlanarReflection",
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null } },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 reflectionUv;
    varying vec3 surfacePosition;
    void main() {
      reflectionUv = textureMatrix * vec4(position, 1.0);
      surfacePosition = (modelMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    varying vec4 reflectionUv;
    varying vec3 surfacePosition;
    void main() {
      vec2 uv = reflectionUv.xy / reflectionUv.w;
      vec2 warp = vec2(sin(surfacePosition.z * 3.4 + surfacePosition.x * 1.6),
                       cos(surfacePosition.x * 3.1 - surfacePosition.z * 2.1));
      uv += warp * vec2(0.00048, 0.00073);
      // Let the reflected geometry fade out at the edge of its capture.
      vec2 guard = smoothstep(vec2(0.0), vec2(0.025), min(uv, 1.0 - uv));
      float viewCos = abs(normalize(cameraPosition - surfacePosition).y);
      float amount = mix(0.145, 0.33, pow(1.0 - viewCos, 1.9));
      vec2 blur = vec2(0.00085, 0.00165);
      vec3 reflected = 0.40 * texture2D(tDiffuse, uv).rgb;
      reflected += 0.15 * texture2D(tDiffuse, uv + blur).rgb;
      reflected += 0.15 * texture2D(tDiffuse, uv - blur).rgb;
      reflected += 0.15 * texture2D(tDiffuse, uv + vec2(blur.x, -blur.y)).rgb;
      reflected += 0.15 * texture2D(tDiffuse, uv - vec2(blur.x, -blur.y)).rgb;
      gl_FragColor = vec4(reflected, amount * guard.x * guard.y);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `,
};

/** Adds a low-strength mirrored view above a rectangular floor in the review viewer. */
export function installPlanarReflection(root: Object3D, scene: Object3D, floorId: string) {
  const floor = root.getObjectByName(floorId);
  if (!floor) throw Error(`Cannot find floor "${floorId}" for the reflection preview.`);
  const bounds = new Box3().setFromObject(floor, true);
  const center = bounds.getCenter(new Vector3());
  const size = bounds.getSize(new Vector3());
  if (bounds.isEmpty() || size.x <= 0 || size.z <= 0 || size.y > Math.min(size.x, size.z) * 0.1) {
    throw Error(`Floor "${floorId}" is not a horizontal slab.`);
  }
  const geometry = new PlaneGeometry(size.x, size.z);
  const reflection = new Reflector(geometry, { textureWidth: 1024, textureHeight: 768, multisample: 0,
    clipBias: 0.0002, shader });
  reflection.name = "Studio floor reflection";
  reflection.rotation.x = -Math.PI / 2;
  reflection.position.set(center.x, bounds.max.y + 0.0004, center.z);
  const material = reflection.material;
  if (Array.isArray(material)) throw Error("The reflection preview requires one material.");
  material.transparent = true;
  material.depthWrite = false;
  const capture = reflection.onBeforeRender;
  reflection.onBeforeRender = function (renderer, view, camera, mesh, drawingMaterial, group) {
    if (view.overrideMaterial || drawingMaterial !== material) return;
    capture.call(this, renderer, view, camera, mesh, drawingMaterial, group);
  };
  scene.add(reflection);
  return () => {
    reflection.removeFromParent();
    reflection.dispose();
    geometry.dispose();
  };
}
