// Galvanised steel beside the road: guard rails, posts, fence wire and everything welded from the same stock.
import * as THREE from "../vendor/three.module.js";
import { applyWorldAtmosphere } from "./lighting.js";
import { tracksideTexture } from "./trackside-tex.js";

const HASH = /* glsl */`
  vec2 tsHash( vec2 p ) { return fract( sin( vec2( dot( p, vec2( 127.1, 311.7 ) ), dot( p, vec2( 269.5, 183.3 ) ) ) ) * 43758.5453 ); }
`;
/** Zinc that has stood outside for years is a dull light grey: it takes the light of the ground before it like a wall and mirrors next to nothing. */
const SHEEN = /* glsl */`
  float tsLum = smoothstep( 0.10, 0.46, dot( diffuseColor.rgb, vec3( 0.333 ) ) );
  roughnessFactor = mix( 0.78, 0.52, tsLum );
`;
const SHEEN_METAL = "metalnessFactor = mix( 0.05, 0.24, tsLum );";
/** Light that comes back from the sunlit ground beside the road; set once per circuit by groundTone(). */
const GROUND = { value: new THREE.Color(0.05, 0.047, 0.036) };
const GROUND_TONES = { moab: [0.27, 0.195, 0.12], street: [0.12, 0.115, 0.105] };
export function groundTone(kind) { GROUND.value.setRGB(...(GROUND_TONES[kind] ?? [0.05, 0.047, 0.036])); }
/** Added to a lit material: upright steel sees as much ground as sky, and a blue sky is no paint. */
function groundLight(shader) {
  shader.uniforms.uGroundTone = GROUND;
  shader.fragmentShader = shader.fragmentShader
    .replace("#include <common>", "#include <common>\nuniform vec3 uGroundTone;")
    .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
      #if NUM_DIR_LIGHTS > 0
      {
        vec3 tsUp = ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz;
        float tsBelow = 0.5 - 0.5 * dot( normal, tsUp );
        reflectedLight.indirectDiffuse += directionalLights[ 0 ].color * uGroundTone * ( max( dot( directionalLights[ 0 ].direction, tsUp ), 0.0 ) * tsBelow ) * BRDF_Lambert( material.diffuseColor );
        reflectedLight.indirectSpecular = mix( vec3( dot( reflectedLight.indirectSpecular, vec3( 0.2126, 0.7152, 0.0722 ) ) ), reflectedLight.indirectSpecular, 0.45 ) * ( 1.0 - 0.45 * tsBelow );
      }
      #endif`);
}

/**
 * One pressed sheet of a W rail from its lower to its upper edge: [height -1..1, depth 0..1 towards the road]. Twelve corners.
 * The outermost two turn back to the posts: seen from above or behind the rail has a folded edge and is no ribbon.
 */
export const RAIL_SHEET = [
  [-0.95, 0.02], [-1, 0.24], [-0.72, 0.86], [-0.53, 1], [-0.36, 0.88], [-0.13, 0.25],
  [0.13, 0.25], [0.36, 0.88], [0.53, 1], [0.72, 0.86], [1, 0.24], [0.95, 0.02],
];

/** Rolled H post seen as what it is: two flanges and a web, thin enough to be drawn without thickness. 1 m tall, the flange at z = front towards the road. */
export function postGeometry(width = 0.1, depth = 0.1, front = 0.02) {
  const w = width / 2, b = front - depth, pos = [], nor = [], idx = [];
  const plate = (x0, z0, x1, z1, nx, nz) => {
    const o = pos.length / 3;
    pos.push(x0, -0.5, z0, x1, -0.5, z1, x1, 0.5, z1, x0, 0.5, z0);
    for (let k = 0; k < 4; k++) nor.push(nx, 0, nz);
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  };
  plate(-w, front, w, front, 0, 1);
  plate(0, front, 0, b, 1, 0);
  plate(-w, b, w, b, 0, 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  return g;
}

const ATMO = { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0 };

/**
 * Rails: the texture holds two 4 m plates in three courses, u = 1 per 8 m, v = 0..1 from the lowest to the highest course.
 * Every plate gets its own age. `bend` adds what shakes the rail after a hit.
 */
export function railMaterial(bend) {
  const mat = new THREE.MeshStandardMaterial({
    map: tracksideTexture("rail"), normalMap: tracksideTexture("rail_n"), normalScale: new THREE.Vector2(0.9, 0.9),
    metalness: 1, roughness: 1, envMapIntensity: 0.7, side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => (bend ? "TracksideRail_2b" : "TracksideRail_2");
  mat.onBeforeCompile = (shader) => {
    bend?.(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${HASH}`)
      .replace("#include <map_fragment>", `#include <map_fragment>
        {
          vec2 plate = vec2( floor( vMapUv.x * 2.0 + 0.001 ), floor( vMapUv.y * 3.0 ) );
          vec2 h = tsHash( plate );
          diffuseColor.rgb *= 0.88 + 0.24 * h.x;
          float old = smoothstep( 0.74, 0.96, h.y ), fresh = smoothstep( 0.93, 0.97, h.x );
          diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.80, 0.755, 0.68 ), old );
          diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.47, 0.49, 0.50 ), fresh * 0.6 );
        }`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\n${SHEEN}`)
      .replace("#include <metalnessmap_fragment>", `#include <metalnessmap_fragment>\n${SHEEN_METAL}`);
    groundLight(shader);
    applyWorldAtmosphere?.(shader, { ...ATMO, wetSurface: true });
  };
  return mat;
}

/**
 * Posts, masts, frames, stairs. The zinc comes from where a face is in the world, so nothing needs texture coordinates;
 * `color` and vertex colours tint it. Painted parts: a vertex alpha of 0 leaves the zinc out.
 */
export function steelMaterial({ color = 0xffffff, vertexColors = false, side = THREE.DoubleSide, bend = null } = {}) {
  const mat = new THREE.MeshStandardMaterial({ color, vertexColors, metalness: 1, roughness: 1, envMapIntensity: 0.7, side });
  mat.customProgramCacheKey = () => `TracksideSteel_3${bend ? "b" : ""}`;
  mat.onBeforeCompile = (shader) => {
    bend?.(shader);
    shader.uniforms.uZinc = { value: tracksideTexture("zinc") };
    groundLight(shader);
    applyWorldAtmosphere?.(shader, { ...ATMO, wetSurface: true });
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uZinc;")
      .replace("#include <color_fragment>", `#include <color_fragment>
        {
          vec3 zp = vAtmoWorldPos, zn = abs( normalize( vAtmoWorldNormal ) );
          vec2 zuv = zn.y > 0.7 ? zp.xz : vec2( zn.x > zn.z ? zp.z : zp.x, zp.y );
          vec3 zinc = texture2D( uZinc, zuv * 0.667 ).rgb;
          // Hot-dip zinc is fine crystals, a thumb across, over broad clouds: seen close the crystals lead, and from afar neither
          zinc = mix( vec3( 0.39, 0.41, 0.42 ), zinc, 0.6 ) * ( 1.0 + 1.1 * ( texture2D( uZinc, zuv * 5.9 + 0.37 ).g - 0.41 ) );
          float zMix = 1.0;
          #ifdef USE_COLOR_ALPHA
            zMix = step( 0.5, vColor.a ); diffuseColor.a = opacity;
          #endif
          diffuseColor.rgb *= mix( vec3( 0.80 + 0.5 * ( zinc.g - 0.36 ) ), zinc, zMix );
        }`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\n${SHEEN}`)
      .replace("#include <metalnessmap_fragment>", `#include <metalnessmap_fragment>\n${SHEEN_METAL}
        #ifdef USE_COLOR_ALPHA
          metalnessFactor *= step( 0.5, vColor.a );
        #endif`);
  };
  return mat;
}

/**
 * Wire of the debris fence: 3 mm wire, 50 mm squares standing on their corners, a tension cable every half metre.
 * How much of a pixel the wire covers is worked out from the size of that pixel on the fence, so near wires are sharp
 * and far ones become an even veil: nothing to crawl. Seen along the fence the squares close up, a tenth of the picture becomes a quarter.
 * bars [metres apart, metres wide]: upright bars instead of wire, for crowd barriers.
 */
export function fenceMaterial(panelHeight, { bend = null, tear = null, bars = null } = {}) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0x6b6d6d, metalness: 0.08, roughness: 0.66, envMapIntensity: 0.6,
    alphaTest: 0.004, transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
  mat.userData.allowTransparentAtmo = true;
  mat.customProgramCacheKey = () => (bend ? "TracksideFence_6b" : "TracksideFence_6");
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uFenceHeight = { value: panelHeight };
    shader.uniforms.uFenceBars = { value: new THREE.Vector2(bars?.[0] ?? 0, bars?.[1] ?? 0) };
    shader.uniforms.uFenceTearAt = tear?.at ?? { value: [0, 1, 2].map(() => new THREE.Vector4(0, -9999, 0, 0)) };
    shader.uniforms.uFenceTearDir = tear?.dir ?? { value: [0, 1, 2].map(() => new THREE.Vector4(1, 0, 0, 0)) };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uFenceHeight;\nvarying vec2 vWire;\nvarying vec3 vFenceAt;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vWire = vec2( uv.x * length( instanceMatrix[ 0 ].xyz ), uv.y * uFenceHeight ); // metres along and up
        #else
          vWire = uv * vec2( 3.75, uFenceHeight );
        #endif
        vec4 cfAt = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          cfAt = instanceMatrix * cfAt;
        #endif
        vFenceAt = ( modelMatrix * cfAt ).xyz;`);
    bend?.(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        varying vec2 vWire;
        varying vec3 vFenceAt;
        uniform vec2 uFenceBars;
        uniform vec4 uFenceTearAt[ 3 ];
        uniform vec4 uFenceTearDir[ 3 ];
        // Share of the stretch x - f/2 .. x + f/2 that lines of width w cover, one line per unit
        float wireShare( float x, float f, float w ) {
          vec2 e = vec2( x - f * 0.5, x + f * 0.5 );
          vec2 s = floor( e ) * w + min( fract( e ), vec2( w ) );
          return clamp( ( s.y - s.x ) / f, 0.0, 1.0 );
        }`)
      .replace("#include <map_fragment>", `
        // The fabric can tear away. The steel strands stay linked, stretching
        // through the impact and bunching toward the edge of the dent.
        vec2 mesh = vWire;
        for ( int i = 0; i < 3; i ++ ) {
          vec4 hit = uFenceTearAt[ i ];
          if ( hit.w < 0.03 ) continue;
          vec3 delta = vFenceAt - hit.xyz;
          float radius = 1.4 * hit.w;
          if ( dot( delta, delta ) >= radius * radius ) continue;
          float along = dot( delta.xz, uFenceTearDir[ i ].xy );
          vec2 offset = vec2( along, delta.y );
          float load = 1.0 - smoothstep( 0.0, radius, length( delta ) );
          mesh -= offset * ( 0.21 * load );
          mesh.y += hit.w * load * ( 0.095 + 0.013 * sin( along * 17.0 + uFenceTearDir[ i ].z ) );
        }
        vec2 wp = vec2( mesh.x + mesh.y, mesh.x - mesh.y ) * 14.142; // squares of 50 mm on their corners
        vec2 wf = max( abs( dFdx( wp ) ) + abs( dFdy( wp ) ), vec2( 1e-4 ) );
        vec3 wn = normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) );
        float wc = max( abs( dot( wn, normalize( vViewPosition ) ) ), 0.09 );
        float ww = min( 0.060 * sqrt( 0.5 + 0.5 / ( wc * wc ) ), 0.14 ); // a round wire keeps its width while the gaps close; far less than all of it reads as a veil
        float wa = wireShare( wp.x, wf.x, ww ), wb = wireShare( wp.y, wf.y, ww );
        float wire = 1.0 - ( 1.0 - wa ) * ( 1.0 - wb );
        float cf = max( fwidth( mesh.y ) * 2.0, 1e-4 );
        float cable = wireShare( mesh.y * 2.0 + 0.4, cf, 0.022 ) * step( 0.03, mesh.y );
        if ( uFenceBars.x > 0.0 ) {
          wire = wireShare( mesh.x / uFenceBars.x + 0.5, max( fwidth( mesh.x ) / uFenceBars.x, 1e-4 ), min( uFenceBars.y * sqrt( 0.5 + 0.5 / ( wc * wc ) ) / uFenceBars.x, 0.7 ) );
          cable = 0.0;
        }
        diffuseColor.a = max( wire, cable );
        diffuseColor.rgb *= mix( 1.0, 0.42, cable / max( wire + cable, 0.01 ) );
        // Close by a wire is round, bright along its middle, and at every other crossing the other one lies on top
        float wNear = ( 1.0 - smoothstep( 0.10, 0.35, max( wf.x, wf.y ) ) ) * step( uFenceBars.x, 0.0 );
        if ( wNear > 0.0 ) {
          vec2 wo = clamp( abs( fract( wp ) / ww * 2.0 - 1.0 ), 0.0, 1.0 );
          float pick = wa >= 0.5 && wb >= 0.5 ? mod( floor( wp.x ) + floor( wp.y ), 2.0 ) : step( wa, wb );
          float rim = 1.0 - mix( wo.x * wo.x, wo.y * wo.y, pick );
          diffuseColor.rgb *= mix( 1.0, 0.60 + 0.58 * rim, wNear );
        }`)
      // Wire is round: it is lit from above and from the viewer's side wherever the fence faces
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
        normal = normalize( normalize( vViewPosition ) * 0.6 + ( viewMatrix * vec4( 0.0, 0.62, 0.0, 0.0 ) ).xyz );`);
    applyWorldAtmosphere?.(shader, { ...ATMO, cloudStrength: 0.55, farFadeStart: 155.0, farFadeEnd: 225.0 });
  };
  return mat;
}
