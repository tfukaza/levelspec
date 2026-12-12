import * as THREE from "three";
import type { LiveOperation, LiveScalarArgument } from "../model/packet.ts";
import { applyWaterOptics, waterOpticsNames, type WaterOpticsValues, applyWaterRipples, waterRippleNames, type WaterRippleValues } from "#render-engine/webgl";
import { applyEnvironmentLook, applySatinRoughness, bindMaterialArgumentUv0, editableTransmission, edgeGlintDefaults, edgeGlintScreenNames,
  applySurfaceDetail, bindPigmentLodGlsl, materialArgumentUv0, pigmentLodGlslCall, satinDefaultAmount, shadowStyleKey, specularBandDefaultAmount, surfaceDetailArguments,
  withDiffuseTransmission, withSpecularBands, type SurfaceDetailInputs, type SurfaceDetailQuality, type TransmissionArguments } from "#render-engine/webgl";
import { applyLocalReflectionProbe, diffuseGainGlsl, edgeFacingGlsl, edgeGlintHook, grazingF90Glsl, lightFloorGlsl,
  paintedGlassSky, paintedMetalSky, radialSkyShader, radialSkyVertex, scaledSpecularGlsl, sunEdgeWeightGlsl,
  virtualSkyPanoramaGlsl, virtualStudioSkyShader, type ReflectionField } from "#render-engine";

/** Operations this renderer executes; others are ignored, like any renderer without support. */
export const SUPPORTED_LIVE_OPERATIONS = ["modulateDiffuse", "diffuseTransmission", "grazingFalloff", "edgeGlint", "filterEnvironment", "virtualSky", "kuwahara", "bandLuminance", "scaleSpecular", "lightFloor", "satin", "specularBands", "pigmentLod"] as const;

const virtualSkyShader = virtualStudioSkyShader("z");

type LaneArgument = LiveScalarArgument | { glsl: string };

/** Each argument as scalar lanes: a vector's components become `name.x`, `name.y` and `name.z`, as linked shaders name them. */
function argumentsForWebGl(operation: LiveOperation): Record<string, LaneArgument> {
  const lanes: Record<string, LaneArgument> = {};
  for (const [name, argument] of Object.entries(operation.arguments)) {
    if ("components" in argument) argument.components.forEach((component, index) => { lanes[`${name}.${"xyz"[index]}`] = component; });
    else lanes[name] = argument;
  }
  return lanes;
}

/** Texture identities a material's live operations sample. */
export function liveTextures(operations: LiveOperation[] | undefined): string[] {
  return (operations ?? []).flatMap(operation => Object.values(argumentsForWebGl(operation)))
    .flatMap(argument => "texture" in argument ? [argument.texture] : []);
}

/**
 * Executes live operations in a standard material's shader:
 * - modulateDiffuse scales direct and indirect diffuse light by mix(1, factor, mask);
 * - grazingFalloff raises specular F90 toward 1.08 on sunlit surfaces by a mask from facing `from` (0) to `to` (1), times `mask`;
 * - filterEnvironment reflects nine environment taps spread `spread` around the reflection at `roughness`,
 *   keeping the lowest-variance quadrant's mean;
 * - virtualSky adds a procedural environment to indirect specular radiance;
 * - kuwahara opts the material into the shaded-color compositor pass;
 * - bandLuminance steps reflected luminance into bands `spacing` apart in square-root luminance, by `mask`,
 *   softening bright bands toward `brightSoftness` and lifting dark ones by `lift*`;
 * - scaleSpecular keeps authored reductions and gives increases a restrained, direct-sun response;
 * - specularBands steps the accumulated direct and indirect specular light by the authored amount;
 * - lightFloor adds color * mask, ramped by view facing from `from` to `to` when they differ.
 * Texture arguments are sampled on the material's base color UVs. Returns the executed operation identities.
 */
export function applyLiveOperations(material: THREE.MeshStandardMaterial, authored: LiveOperation[],
  texture: (id: string) => THREE.Texture | null | undefined, probe?: ReflectionField, detailQuality: SurfaceDetailQuality = { value: 1 }): string[] {
  const operations = authored.map(operation => ({ ...operation, arguments: argumentsForWebGl(operation) }));
  const args = operations.find(operation => operation.id === "surfaceDetail")?.arguments;
  const detail = surfaceDetailArguments(args) ?? editableSurfaceDetail(args);
  if (detail) applySurfaceDetail(material, detail, detailQuality);
  const water = operations.find(operation => operation.id === "waterRipples")?.arguments;
  const applied = [...(detail ? ["surfaceDetail"] : [])];
  if (water && waterRippleNames.every(name => {
    const arg = water[name];
    return arg && ("value" in arg && Number.isFinite(arg.value) || "glsl" in arg && typeof arg.glsl === "string");
  })) {
    applyWaterRipples(material, water as WaterRippleValues<{ value: number } | { glsl: string }>, "z");
    applied.push("waterRipples");
  }
  const optics = operations.find(operation => operation.id === "waterOptics")?.arguments;
  if (optics && waterOpticsNames.every(name => {
    const arg = optics[name];
    return arg && ("value" in arg && Number.isFinite(arg.value) || "glsl" in arg && typeof arg.glsl === "string");
  })) {
    applyWaterOptics(material, optics as WaterOpticsValues<{ value: number } | { glsl: string }>, "z", probe);
    applied.push("waterOptics");
  }
  const usable = operations.filter(operation => ((SUPPORTED_LIVE_OPERATIONS as readonly string[]).includes(operation.id)
    || (operation.id === "reflectionProbe" && probe))
    && Object.values(operation.arguments).every(argument => !("texture" in argument)
      || ((material.map || operation.id === "diffuseTransmission" || operation.id === "pigmentLod") && texture(argument.texture))));
  editableTransmission.delete(material);
  if (!usable.length) return applied;
  const uniforms: Record<string, THREE.IUniform> = {};
  const declarations: string[] = [];
  const reads: string[] = [];
  const fetches: string[] = [];
  const slots = new Map<string, number>();
  const uv = material.map ? "vMapUv" : materialArgumentUv0;
  /** A GLSL expression for an argument, or its default when the operation omits it. */
  const symbols = usable.map((operation, index) => {
    const named: Record<string, string> = {};
    for (const [name, argument] of Object.entries(operation.arguments)) {
      const symbol = `msLive${index}_${name.replace(".", "_")}`;
      named[name] = symbol;
      declarations.push(`float ${symbol};`);
      if ("glsl" in argument) {
        // A shaded material computes the argument itself (see shade.ts).
        reads.push(`${symbol} = ${(argument as { glsl: string }).glsl};`);
      } else if ("value" in argument) {
        uniforms[`${symbol}Value`] = { value: argument.value };
        declarations.push(`uniform float ${symbol}Value;`);
        reads.push(`${symbol} = ${symbol}Value;`);
      } else {
        // Arguments packed in one texture share its sampler and its one fetch: a program has a few dozen arguments, and
        // a fragment shader has a fixed number of texture units.
        let slot = slots.get(argument.texture);
        if (slot === undefined) {
          slot = slots.size;
          slots.set(argument.texture, slot);
          uniforms[`msLiveTex${slot}Map`] = { value: texture(argument.texture) };
          declarations.push(`uniform sampler2D msLiveTex${slot}Map;`, `vec4 msLiveTex${slot};`);
          fetches.push(`msLiveTex${slot} = texture2D(msLiveTex${slot}Map, ${uv});`);
        }
        uniforms[`${symbol}Range`] = { value: new THREE.Vector2(argument.scale, argument.offset) };
        declarations.push(`uniform vec2 ${symbol}Range;`);
        // A swizzle, not an index: indexing a vec4 with a literal misreads on some drivers (ANGLE on SwiftShader returned
        // values that left every live effect with no visible effect).
        // The argument is one channel of the packed texel. (It used to be a dot product with a THREE.Vector4 whose default
        // w of 1 also added the texture's alpha to every argument, which saturated masks packed in opaque textures.)
        reads.push(`${symbol} = msLiveTex${slot}.${"xyzw"[argument.channel]} * ${symbol}Range.x + ${symbol}Range.y;`);
      }
    }
    return (name: string, fallback: string) => named[name] ?? fallback;
  });
  const lighting: string[] = [], diffuse: string[] = [], virtualSky: string[] = [], paintedSky: string[] = [], spun: string[] = [], glints: string[] = [];
  let coatedSky = false;
  const satin: string[] = [];
  const specularBands: string[] = [];
  let transmission: Parameters<typeof withDiffuseTransmission>[1] | undefined;
  let pigment = "";
  if (usable.some(op => op.id === "modulateDiffuse")) declarations.push(diffuseGainGlsl);
  if (usable.some(op => op.id === "lightFloor")) declarations.push(lightFloorGlsl);
  const grazing = usable.some(op => op.id === "grazingFalloff");
  const scaleSpecular = usable.some(op => op.id === "scaleSpecular");
  if (grazing) declarations.push(edgeFacingGlsl, grazingF90Glsl);
  if (scaleSpecular) declarations.push(scaledSpecularGlsl);
  if (grazing || scaleSpecular) {
    declarations.push(sunEdgeWeightGlsl);
    lighting.push(`float msSunEdge = 0.0;
#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
  vec4 msCoord = vDirectionalShadowCoord[0];
  vec3 msProjected = msCoord.xyz / msCoord.w;
  float msFacing = dot(normal, directionalLights[0].direction);
  if (receiveShadow && msFacing > 0.0 && all(greaterThanEqual(msProjected, vec3(0.0))) &&
      all(lessThanEqual(msProjected, vec3(1.0))) && dot(directionalLights[0].color, vec3(1.0)) > 0.0) {
    DirectionalLightShadow msShadow = directionalLightShadows[0];
    float msVisible = getShadow(directionalShadowMap[0], msShadow.shadowMapSize, 1.0,
      msShadow.shadowBias, msShadow.shadowRadius, msCoord);
    msSunEdge = msSunEdgeWeight(msVisible, msFacing);
  }
#endif`);
  }
  let filter: { roughness: string; spread: string } | undefined,
    band: { spacing: string; softness: string; mask: string; bright: string; lift: string } | undefined;
  usable.forEach((operation, index) => {
    const arg = symbols[index];
    if (operation.id === "pigmentLod") {
      pigment = pigmentLodGlslCall((name, fallback) => arg(name, fallback.toFixed(6)));
    } else if (operation.id === "satin") {
      satin.push(arg("amount", satinDefaultAmount.toFixed(1)));
    } else if (operation.id === "specularBands") {
      specularBands.push(arg("amount", specularBandDefaultAmount.toFixed(1)));
    } else if (operation.id === "modulateDiffuse") {
      diffuse.push(`{ float k = msDiffuseGain(${arg("factor", "1.0")}, ${arg("mask", "1.0")});
        reflectedLight.directDiffuse *= k; reflectedLight.indirectDiffuse *= k; }`);
    } else if (operation.id === "diffuseTransmission") {
      transmission ??= { strength: arg("strength", "0.0"), mask: arg("mask", "1.0"),
        tint: `vec3(${arg("color.x", "1.0")}, ${arg("color.y", "1.0")}, ${arg("color.z", "1.0")})` };
    } else if (operation.id === "edgeGlint") {
      const glint = (name: keyof typeof edgeGlintDefaults) => {
        const value = edgeGlintDefaults[name];
        return arg(name, Number.isInteger(value) ? `${value}.0` : String(value));
      };
      const mask = `clamp(${glint("mask")},0.,1.)`;
      const brightness = `max(0.0, ${glint("brightness")})`;
      const specularMask = `msLiveEdgeSpecularMask${index}`;
      const screen = edgeGlintScreenNames.every(name => operation.arguments[name] !== undefined);
      declarations.push(`float ${specularMask};`);
      lighting.push(`${specularMask} = ${screen
        ? `msEdgeGlintScreenMask(${mask}, ${glint("distance")}, ${glint("coverage")}, ${glint("screenWidth")})`
        : mask};`);
      diffuse.push(`{
        float edgeDiffuse = msEdgeGlintDiffuse(${mask}, ${glint("diffuse")});
        float directEdgeDiffuse = edgeDiffuse * msEdgeGlintDiffuse(${specularMask}, ${glint("directDiffuse")});
        reflectedLight.directDiffuse *= 1.0 + ${brightness} * (directEdgeDiffuse - 1.0);
        reflectedLight.indirectDiffuse *= 1.0 + ${brightness} * (edgeDiffuse - 1.0)
          * msEdgeGlintIndirectResponse(4.0 * reflectedLight.indirectDiffuse);
      }`);
      glints.push(`reflectedLight.directSpecular += msEdgeGlintLight(light, normal, eye, material,
        ${specularMask}, ${glint("threshold")}, ${glint("feather")}, ${glint("pull")}, ${glint("specular")}) * ${brightness};`);
      lighting.push(`msProbeEdgeGain = max(msProbeEdgeGain, msEdgeGlintProbe(${specularMask}, ${glint("specular")}) * ${brightness});`);
      lighting.push(`msEdgeBounceMask = ${mask} * smoothstep(0.08, 0.22, ${mask});
        msEdgeBounceStops = ${glint("bounce")}; msEdgeBrightness = ${brightness};`);
    } else if (operation.id === "grazingFalloff") {
      lighting.push(`material.specularF90 = msGrazingF90(material.specularF90, abs(dot(normal, normalize(vViewPosition))),
        ${arg("from", "1.0")}, ${arg("to", "0.0")}, ${arg("mask", "1.0")}, msSunEdge);`);
    } else if (operation.id === "scaleSpecular") {
      lighting.push(`material.specularColorBlended = msScaledSpecular(material.specularColorBlended,
        ${arg("factor", "1.0")}, ${arg("mask", "1.0")}, msSunEdge);`);
    } else if (operation.id === "lightFloor") {
      lighting.push(`totalEmissiveRadiance += msLightFloor(abs(dot(normal, normalize(vViewPosition))),
        vec3(${arg("color.x", "0.0")}, ${arg("color.y", "0.0")}, ${arg("color.z", "0.0")}),
        ${arg("from", "0.0")}, ${arg("to", "0.0")}, ${arg("mask", "1.0")});`);
    } else if (operation.id === "filterEnvironment") {
      filter = { roughness: arg("roughness", "-1.0"), spread: arg("spread", "0.0") };
    } else if (operation.id === "virtualSky") {
      const tint = `vec3(${arg("tint.x","1.")},${arg("tint.y","1.")},${arg("tint.z","1.")})`;
      const painted = arg("painted", "0.0");
      const coating = arg("coating", "0.0");
      const strength = arg("intensity", "1.0");
      virtualSky.push(`radiance += ${tint} * max(0.0, ${strength}) * (1.0 - clamp(${painted}, 0.0, 1.0)) *
        msVirtualSky(geometryViewDir, geometryNormal, material.roughness, ${arg("verticals", "0.65")});`);
      if (operation.arguments.painted) {
        const coated = operation.arguments.coating !== undefined;
        coatedSky ||= coated;
        paintedSky.push(`{
          vec3 eye = isOrthographic ? vec3(0., 0., 1.) : normalize(vViewPosition);
          vec3 reflected = transformDirectionByInverseViewMatrix(reflect(-eye, normal), viewMatrix);
          vec2 chart = equirectUv(vec3(reflected.x, reflected.z, -reflected.y));
          float mip = material.roughness * material.roughness;
          float coat = clamp(${coating}, 0.0, 1.0);
          float dielectricCoat = coat * (1.0 - material.metalness);
          vec3 sky = textureLod(msIndustrialSky, chart, mip).rgb;
          ${coated ? "sky = mix(sky, textureLod(msGlazingSky, chart, mip).rgb, dielectricCoat);" : ""}
          float grazing = msVirtualSkyGrazing(abs(dot(normal, eye)));
          float shine = 1.0 - material.roughness;
          float weight = msVirtualSkyPanoramaWeight(grazing, shine, material.metalness, coat);
          vec3 specular = max(material.specularColorBlended, vec3(0.30 * dielectricCoat));
          reflectedLight.indirectSpecular += 1.55 * clamp(${painted}, 0.0, 1.0) * max(0.0, ${strength})
            * ${tint} * weight * sky * mix(specular, vec3(1.0), grazing * 0.55);
        }`);
      }
      if (operation.arguments.radial) {
        spun.push(`reflectedLight.indirectSpecular += ${tint} * max(0.0, ${arg("radial", "0.0")}) *
          max(0.0, ${arg("intensity", "1.0")}) * material.metalness *
          msRadialReflection(msSpunSky, -vViewPosition, geometryViewDir, geometryNormal, material.roughness, true);`);
      }
    } else if (operation.id === "bandLuminance") {
      band = { spacing: arg("spacing", "0.25"), softness: arg("softness", "0.05"), mask: arg("mask", "1.0"),
        bright: arg("brightSoftness", "-1.0"), lift: `vec3(${arg("lift.x", "0.0")}, ${arg("lift.y", "0.0")}, ${arg("lift.z", "0.0")})` };
    }
  });
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    if (slots.size && !material.map) bindMaterialArgumentUv0(shader);
    Object.assign(shader.uniforms, uniforms);
    if (pigment) bindPigmentLodGlsl(shader, detailQuality);
    let fragment = (transmission ? withDiffuseTransmission(shader.fragmentShader, transmission) : shader.fragmentShader)
      .replace("#include <common>", `#include <common>\n${declarations.join("\n")}`)
      .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>\n${fetches.concat(reads).join("\n")}`)
      .replace("#include <color_fragment>", `${pigment}\n#include <color_fragment>`)
      .replace("#include <lights_physical_fragment>", `#include <lights_physical_fragment>\n${lighting.join("\n")}`)
      .replace("#include <aomap_fragment>", `#include <aomap_fragment>\n${diffuse.join("\n")}`);
    if (glints.length) fragment = fragment.replace("#include <lights_physical_pars_fragment>", edgeGlintHook(glints.join("\n")));
    fragment = applyEnvironmentLook(fragment, filter, band);
    fragment = applySatinRoughness(fragment, satin);
    fragment = withSpecularBands(fragment, specularBands);
    if (virtualSky.length) {
      fragment = fragment
        .replace("#include <envmap_physical_pars_fragment>", `#include <envmap_physical_pars_fragment>\n${virtualSkyShader}`)
        .replace("#include <lights_fragment_end>", `#if defined(RE_IndirectSpecular)\n${virtualSky.join("\n")}\n#endif\n#include <lights_fragment_end>`);
    }
    if (paintedSky.length) {
      shader.uniforms.msIndustrialSky = { value: paintedMetalSky(false, true) };
      if (coatedSky) shader.uniforms.msGlazingSky = { value: paintedGlassSky() };
      fragment = "uniform sampler2D msIndustrialSky;\n"
        + (coatedSky ? "uniform sampler2D msGlazingSky;\n" : "") + virtualSkyPanoramaGlsl + fragment
        .replace("#include <aomap_fragment>", `${paintedSky.join("\n")}\n#include <aomap_fragment>`);
    }
    if (spun.length) {
      shader.uniforms.msSpunSky = { value: paintedMetalSky() };
      shader.vertexShader = radialSkyVertex(shader.vertexShader);
      fragment = "uniform sampler2D msSpunSky;\n" + fragment
        .replace("#include <normal_pars_fragment>", `#include <normal_pars_fragment>\n${radialSkyShader}`)
        .replace("#include <aomap_fragment>", `${spun.join("\n")}\n#include <aomap_fragment>`);
    }
    shader.fragmentShader = fragment;
  };
  const layout = usable.map(operation => [operation.id, Object.entries(operation.arguments)
    .map(([name, argument]) => [name, "value" in argument ? "c" : `t${slots.get((argument as { texture: string }).texture)}.${(argument as { channel: number }).channel}`])]);
  const portable = usable.find(operation => operation.id === "diffuseTransmission");
  if (portable) {
    const entries = Object.entries(portable.arguments);
    if (entries.every(([, argument]) => "value" in argument || "texture" in argument)) {
      const args: TransmissionArguments = Object.fromEntries(entries.map(([name, argument]) =>
        [name, "texture" in argument ? { ...argument, texture: slots.get(argument.texture)! } : argument]));
      const textures = new Map([...slots].map(([id, slot]) => [slot, texture(id)!]));
      editableTransmission.set(material, { args, textures });
    }
  }
  const earlierKey = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${earlierKey()}|materialSpec-live:${slots.size ? uv : ""}:${JSON.stringify(layout)}${shadowStyleKey(material)}`;
  // A viewer that swaps the textures behind an argument (a GPU preview) updates these in place, with no recompile.
  material.userData.liveUniforms = uniforms;
  material.userData.liveDescriptors = usable;
  material.userData.liveTextureSlots = slots;
  const probeIndex = usable.findIndex(operation => operation.id === "reflectionProbe");
  if (probe && probeIndex >= 0) {
    const arg = symbols[probeIndex];
    applyLocalReflectionProbe(material, probe, {
      brightness: arg("brightness", "1.0"), filterStrength: arg("filterStrength", "1.0"), verticalScale: arg("verticalScale", "1.0"),
    });
  }
  material.needsUpdate = true;
  return [...applied, ...usable.map(operation => operation.id)];
}

function editableSurfaceDetail(args: Record<string, LaneArgument> | undefined): SurfaceDetailInputs | undefined {
  if (!args) return;
  const { cellSize, relief, pigment } = args;
  const input = (arg: unknown): arg is { glsl: string } | { value: number } =>
    !!arg && typeof arg === "object" && ("glsl" in arg && typeof arg.glsl === "string" || "value" in arg && Number.isFinite(arg.value));
  if (input(cellSize) && input(relief) && input(pigment) && Object.values(args).some(arg => "glsl" in arg)) {
    return { cellSize, relief, pigment };
  }
}
