const chunks = import.meta.glob<string>("./*.glsl", { eager:true, query:"?raw", import:"default" });

function replace(source: string, marker: string, content: string) {
  if (!source.includes(marker)) throw Error("Missing Three.js shader marker " + marker);
  return source.replace(marker, () => content);
}
function apply(source: string, names: Record<string,string>) {
  for (const [marker,name] of Object.entries(names)) {
    source = replace(source, "#include <" + marker + ">", chunks["./" + name + ".glsl"]);
  }
  return source;
}

export function concreteStudyShader(vertex: boolean, source: string) {
  if (!vertex) {
    source = replace(source,"#include <map_pars_fragment>", "#include <map_pars_fragment>\nuniform float concreteChipFinishEnabled;\n" + chunks["./concrete_sampling.glsl"]);
    return apply(source,{map_fragment:"concrete_map",roughnessmap_fragment:"concrete_roughness",normal_fragment_maps:"concrete_normal"});
  }
  let declarations = "#include <common>\nattribute vec2 concreteFaceHalfSize;\nattribute float concreteTopDistance;\nattribute vec2 concreteGroundContact;\nvarying float vConcreteTopDistance;\nvarying vec2 vConcreteFaceHalfSize;\nvarying vec2 vConcreteGroundContact;\nvarying vec3 vConcreteLocalPosition;\nvarying vec4 vConcreteEdges[4];\n";
  let attributes = "#include <begin_vertex>\nvConcreteFaceHalfSize = concreteFaceHalfSize;\nvConcreteTopDistance = concreteTopDistance;\nvConcreteGroundContact = concreteGroundContact;\nvConcreteLocalPosition = position;\n";
  for (let i = 0; i < 4; i++) {
    declarations += "attribute vec4 concreteEdge" + i + ";\n";
    attributes += "vConcreteEdges[" + i + "] = vec4(normalMatrix * concreteEdge" + i + ".xyz, dot(concreteEdge" + i + ".xyz, position) + concreteEdge" + i + ".w);\n";
  }
  return replace(replace(source,"#include <common>",declarations),"#include <begin_vertex>",attributes);
}

export function metalStudyShader(vertex: boolean, source: string, environment: string) {
  if (vertex) return apply(source,{common:"metal_vertex",project_vertex:"metal_projection"});
  const reflection = replace(environment,"vec4 envMapColor = textureCubeUV( envMap, envMapRotation * reflectVec, roughness );",chunks["./metal_reflection.glsl"]);
  return apply(replace(source,"#include <envmap_physical_pars_fragment>",reflection),{
    common:"metal_fragment",metalnessmap_fragment:"metal_oxide",normal_fragment_maps:"metal_normal",
    lights_physical_fragment:"metal_lighting",opaque_fragment:"metal_output",
  });
}
