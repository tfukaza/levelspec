import { BackSide, BoxGeometry, CubeCamera, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Mesh, PMREMGenerator, Scene, ShaderMaterial, UnsignedByteType, Vector3, WebGLCubeRenderTarget } from "three";
import { applyWorldSpecMaterial } from "@superspec/three";

function coolShadows(material) {
  const compile = material.onBeforeCompile, key = material.customProgramCacheKey.bind(material);
  material.onBeforeCompile = function(shader, renderer) {
    compile.call(this, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", `
      float tramLuma = dot(outgoingLight, vec3(.2126,.7152,.0722));
      float tramShade = 1.0 - smoothstep(.018,.18,tramLuma);
      vec3 tramCool = mix(outgoingLight,vec3(tramLuma),.06) * vec3(.98,1.004,1.09) + vec3(0.,.0007,.0038);
      outgoingLight = mix(outgoingLight,tramCool,tramShade);
      #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => key() + "|tram-cool-shade-v1";
}

// Boost the reflected image independently of the probe's diffuse fill.
function strengthenProbeReflection(material, gain) {
  const compile = material.onBeforeCompile, key = material.customProgramCacheKey.bind(material);
  material.onBeforeCompile = function(shader, renderer) {
    compile.call(this, shader, renderer);
    shader.uniforms.tramReflectionGain = {value:gain};
    shader.fragmentShader = "uniform float tramReflectionGain;\n" + shader.fragmentShader.replace(
      "#include <lights_fragment_maps>", `#include <lights_fragment_maps>
      #if defined(USE_ENVMAP) && defined(RE_IndirectSpecular)
        radiance *= tramReflectionGain;
      #endif`);
  };
  material.customProgramCacheKey = () => key() + "|tram-probe-specular";
}

// One capture at window height feeds both decks and the rough painted body.
// Capture before the frame's main draw. PMREM reuses its destination between stops.
export function createTramReflections(tram, scene, renderer, size = 128) {
  const target = new WebGLCubeRenderTarget(size, {
    type: renderer.extensions.has("EXT_color_buffer_float") ? HalfFloatType : UnsignedByteType,
    minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter, generateMipmaps: true,
  });
  const cube = new CubeCamera(.18, 110, target);
  const softened = new WebGLCubeRenderTarget(size, {type:target.texture.type, depthBuffer:false});
  const filterCamera = new CubeCamera(.05, 4, softened);
  const filterScene = new Scene();
  const filter = new ShaderMaterial({
    side:BackSide, depthTest:false, depthWrite:false, toneMapped:false,
    uniforms:{sourceCube:{value:target.texture}, blurLod:{value:Math.log2(size/40)}},
    vertexShader:`varying vec3 ray;
      void main() { ray=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader:`uniform samplerCube sourceCube;
      uniform float blurLod;
      varying vec3 ray;
      void main() {
        vec3 n=normalize(ray);
        vec3 up=abs(n.y)<.98 ? vec3(0,1,0) : vec3(0,0,1);
        vec3 u=normalize(cross(up,n)), v=cross(n,u);
        vec3 sum[4];
        vec2 moments[4];
        for (int k=0;k<4;k++) { sum[k]=vec3(0); moments[k]=vec2(0); }
        // Sample a softened cubemap level. Sampling directions cross face
        // boundaries. The four overlapping 3x3 sectors share their 25 taps.
        for (int y=-2;y<=2;y++) for (int x=-2;x<=2;x++) {
          vec3 direction=n+.032*(float(x)*u+float(y)*v);
          vec3 color=textureLod(sourceCube,direction,blurLod).rgb;
          float luma=dot(color,vec3(.2126,.7152,.0722));
          for (int k=0;k<4;k++) {
            bool insideX=(k==0 || k==2) ? x<=0 : x>=0;
            if (insideX && (k<2 ? y<=0 : y>=0)) {
              sum[k]+=color; moments[k]+=vec2(luma,luma*luma);
            }
          }
        }
        float best=1e30; vec3 result=vec3(0);
        for (int k=0;k<4;k++) {
          vec2 mean=moments[k]/9.;
          float variance=max(0.,mean.y-mean.x*mean.x);
          if (variance<best) { best=variance; result=sum[k]/9.; }
        }
        gl_FragColor=vec4(result,1.);
      }`,
  });
  const shell = new BoxGeometry(2,2,2);
  filterScene.add(new Mesh(shell,filter));
  const pmrem = new PMREMGenerator(renderer);
  const materials = new Map(), receivers = new Map();
  tram.traverse(mesh => {
    if (!mesh.isMesh) return;
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (!material.isMeshStandardMaterial || materials.has(material)) continue;
      materials.set(material, [material.onBeforeCompile, material.customProgramCacheKey]);
      const glazed = material.transparent && material.opacity < 1;
      const painted = material.userData.worldSpecPaintedReflection === true;
      if (painted) {
        const finish = tram.userData.worldSpecFinishes?.finishes?.[material.userData.worldSpecSurface?.finish];
        applyWorldSpecMaterial(material, undefined, renderer.capabilities.getMaxAnisotropy(), finish);
      }
      if (!glazed && !material.emissive.getHex() && !material.emissiveMap) coolShadows(material);
      if (glazed || painted) {
        strengthenProbeReflection(material, glazed ? 2.7 : 2.0);
        receivers.set(material, {
          previous: material.envMap, intensity: material.envMapIntensity, local: glazed ? 2.0 : .34,
        });
      }
    }
  });
  const position = new Vector3(), last = new Vector3();
  let filtered, captured = -Infinity, disposed = false;
  function update(now = performance.now(), force = false) {
    if (disposed || !tram.parent || renderer.getContext().isContextLost()) return false;
    tram.localToWorld(position.set(0,3.7,0));
    const age = now - captured;
    if (!force && (age < 900 || (age < 7500 && position.distanceToSquared(last) < 4))) return false;
    cube.position.copy(position);
    const visible = tram.visible, shadows = renderer.shadowMap;
    const auto = shadows.autoUpdate, dirty = shadows.needsUpdate;
    try {
      tram.visible = false;
      shadows.autoUpdate = shadows.needsUpdate = false;
      cube.update(renderer,scene);
      filterCamera.update(renderer,filterScene);
      filtered = pmrem.fromCubemap(softened.texture, filtered);
      for (const [material, receiver] of receivers) {
        if (material.envMap !== filtered.texture) {
          material.envMap = filtered.texture;
          material.envMapIntensity = receiver.local;
          material.needsUpdate = true;
        }
      }
      last.copy(position);
      captured = now;
      return true;
    } finally {
      tram.visible = visible;
      shadows.autoUpdate = auto;
      shadows.needsUpdate = dirty;
    }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const [material, receiver] of receivers) {
      material.envMap = receiver.previous;
      material.envMapIntensity = receiver.intensity;
      material.needsUpdate = true;
    }
    for (const [material, [compile, key]] of materials) {
      material.onBeforeCompile = compile;
      material.customProgramCacheKey = key;
      material.needsUpdate = true;
    }
    filtered?.dispose();
    softened.dispose();
    filter.dispose();
    shell.dispose();
    target.dispose();
    pmrem.dispose();
  }
  return {update,dispose,capture:target,softened};
}
