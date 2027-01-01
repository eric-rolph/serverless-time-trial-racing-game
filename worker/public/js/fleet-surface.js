/**
 * fleet-surface.js: the one material of the service fleet. Vertex attributes carry paint, lamps and place in the atlas, three small
 * textures carry shut lines, lettering, lamp glass, tread, dirt and scratches. Without the textures the shapes keep their own colours.
 */
import * as THREE from "../vendor/three.module.js";
import { SHUTTER_TOP } from "./fleet-kit.js";

/** Lamp clock shared by every vehicle in the world. */
export const LAMP_TIME = { value: 0 };
/** One double flash every 1.4 s, left against right: 1.43 flashes a second per lamp and under 3 for a whole bar. */
export const BEACON_CYCLE = 1.4;

const ATMO = { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0 };

const blank = (r, g, b, a) => { const t = new THREE.DataTexture(new Uint8Array([r, g, b, a]), 1, 1); t.needsUpdate = true; return t; };
/** Shared by every vehicle; ready turns to 1 once all three pictures are there. */
const MAPS = { uFlAtlas: { value: blank(255, 255, 255, 255) }, uFlRelief: { value: blank(128, 128, 110, 255) }, uFlDirt: { value: blank(200, 128, 90, 255) }, uFlReady: { value: 0 }, uFlDust: { value: new THREE.Vector3(0.158, 0.121, 0.081) } };
/** Colour of the dust of the place, linear. */
export function setFleetDust(rgb) { MAPS.uFlDust.value.fromArray(rgb); }
/** Have the pictures arrived? */
export const fleetReady = () => MAPS.uFlReady.value > 0.5;
let asked = false;
function loadMaps() {
  if (asked || typeof window === "undefined" || typeof document === "undefined") return;
  asked = true; const loader = new THREE.TextureLoader();
  const get = (name, srgb) => loader.loadAsync("textures/" + name).then((t) => { t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 16; t.flipY = false; t.premultiplyAlpha = false; t.needsUpdate = true; return t; });
  const twice = (name, srgb) => get(name, srgb).catch(() => new Promise((go) => setTimeout(go, 4000)).then(() => get(name, srgb))); // a short gap in the line is common
  Promise.all([twice("fleet.webp", true), twice("fleet_n.webp", false), twice("fleet_d.webp", false)])
    .then(([a, n, d]) => { MAPS.uFlAtlas.value = a; MAPS.uFlRelief.value = n; MAPS.uFlDirt.value = d; MAPS.uFlReady.value = 1; }, () => { /* the shapes and their paint stay */ });
}

const VERT_HEAD = `#include <common>
attribute vec4 aSurf;
attribute vec4 aFleet;
uniform vec2 uPose;
uniform vec4 uDent[ 4 ];
centroid varying vec3 vFlCen; // uv inside the triangle even where only a corner of a pixel is covered, and the crumple
varying vec4 vSurf;
varying vec4 vFleet;
varying vec4 vFlP;
varying vec4 vFlN;
void flDent( inout vec3 p, in vec4 at, in vec4 push ) {
  if ( at.w < 0.01 ) return;
  float k = 1.0 - smoothstep( 0.0, at.w, length( ( p - at.xyz ) * vec3( 1.0, 0.8, 1.0 ) ) ), dep = length( push.xyz );
  float wr = sin( p.x * 13.0 + p.y * 7.0 ) * sin( p.y * 17.0 + p.z * 11.0 ) + 0.6 * sin( p.z * 23.0 - p.y * 5.0 );
  p += push.xyz * k * ( 0.86 + 0.20 * wr ) + vec3( wr, - abs( wr ) * 0.6, - wr ) * push.w * k * min( dep * 3.0, 1.0 );
  vFlCen.z = max( vFlCen.z, k * min( dep * 5.0, 1.0 ) );
}`;
// uPose.x 0: whoever rode along has got out. uPose.y: how far the roller shutters are up
const VERT_BEGIN = `#include <begin_vertex>
vSurf = aSurf; vFleet = aFleet;
vFlP = vec4( position, uv.x / 4096.0 ); vFlN = vec4( normal, uv.y / 4096.0 );
if ( aFleet.y > 1.5 && aFleet.y < 2.5 && uPose.x < 0.5 ) transformed = vec3( 0.0, 0.6, 0.0 );
if ( aFleet.y > 2.5 && aFleet.y < 3.5 ) transformed.y = min( ${SHUTTER_TOP.toFixed(2)}, transformed.y + uPose.y * 1.7 );
vFlCen = vec3( uv / 4096.0, 0.0 ); flDent( transformed, uDent[ 0 ], uDent[ 1 ] ); flDent( transformed, uDent[ 2 ], uDent[ 3 ] );`;
// what is laid on a panel wins over it at every distance
const VERT_PROJECT = `#include <project_vertex>
if ( aFleet.x > 0.5 ) { vec4 flC = projectionMatrix * vec4( mvPosition.xyz * ( 1.0 - 0.0006 * aFleet.x ), 1.0 ); gl_Position.z = flC.z / flC.w * gl_Position.w; }`;

const FRAG_HEAD = `#include <common>
centroid varying vec3 vFlCen; // uv inside the triangle even where only a corner of a pixel is covered, and the crumple
varying vec4 vSurf;
varying vec4 vFleet;
varying vec4 vFlP;
varying vec4 vFlN;
uniform sampler2D uFlAtlas;
uniform sampler2D uFlRelief;
uniform sampler2D uFlDirt;
uniform float uFlReady;
uniform vec3 uFlDust;
uniform vec4 uAxle;
uniform vec4 uLamps;
uniform vec4 uBeacon;
uniform float uLampTime;
float beaconAt( float n ) {
  float right = mod( n, 3.0 );
  float ph = fract( uLampTime / ${BEACON_CYCLE.toFixed(2)} + uBeacon.z + ( right > 0.5 && right < 1.5 ? 0.5 : 0.0 ) );
  float dbl = step( ph, 0.055 ) + step( 0.115, ph ) * step( ph, 0.17 );
  float slow = smoothstep( 0.0, 0.12, ph ) * ( 1.0 - smoothstep( 0.30, 0.55, ph ) ) * 0.6;
  return uBeacon.x * mix( dbl, slow, uBeacon.y );
}`;
const fragColor = (wet) => `#include <color_fragment>
float flCode = floor( vFleet.y + 0.5 ), flLamp = floor( vSurf.z * 255.0 + 0.5 ), flRough = vSurf.x, flMetal = vSurf.y, flAlpha = 1.0, flFine = 0.0, flAo = vFleet.z / 255.0, flScr = 0.0, flPane = 1.0, flDust = 0.0, flCoat = step( 0.25, vSurf.w ) * step( vSurf.w, 0.75 );
if ( flCode == 1.0 ) { flPane = flAo; flAo = 1.0; } // a pane carries in this place how much it covers
vec2 flUv = vec2( vFlP.w, vFlN.w ), flDx = dFdx( flUv ), flDy = dFdy( flUv ), flBump = vec2( 0.0 ); float flLip = 0.0;
bool flTex = vFlCen.y > 0.0012;
if ( flTex ) {
  if ( uFlReady > 0.5 ) {
    vec4 m = textureGrad( uFlAtlas, vFlCen.xy, flDx, flDy );
    float tpp = sqrt( max( dot( flDx, flDx ), dot( flDy, flDy ) ) ) * 1024.0;
    if ( flCode > 3.5 ) { float e = clamp( tpp * 0.055 + 0.03, 0.05, 0.48 ); flAlpha = smoothstep( 0.5 - e, 0.5 + e, m.a ); }
    else {
      vec3 n = textureGrad( uFlRelief, vFlCen.xy, flDx, flDy ).xyz;
      diffuseColor.rgb *= m.rgb; if ( vFleet.x > 0.5 ) flAlpha = m.a;
      flRough = n.z; flFine = vFleet.x > 0.5 && flLamp < 0.5 ? 1.0 - smoothstep( 2.5, 7.0, tpp ) : 1.0 - smoothstep( 4.0, 13.0, tpp );
      if ( vFleet.x > 0.5 && flLamp < 0.5 ) flRough = max( flRough, 0.75 - 0.5 * flFine ); // from afar the lip of a shut line would glint in dots
      flBump = ( n.xy * 2.0 - 1.004 ) * flFine;
      if ( vFleet.x > 0.5 && vFlP.w > 0.0 && flUv.y > ${(2 / 1024).toFixed(6)} && flUv.y < ${(22 / 1024).toFixed(6)} ) { // a shut line: 4 mm of dark between two rolled edges that mirror the sky above and the ground below
        float q = ( flUv.y * 1024.0 - 12.0 ) * 1.25, a = abs( q ), px = max( 0.4, tpp * 1.25 ), near = 1.0 - smoothstep( 7.0, 14.0, tpp );
        float gap = clamp( ( 2.0 - a ) / px + 0.5, 0.0, 1.0 ), lip = clamp( ( 7.5 - a ) / px + 0.5, 0.0, 1.0 ) * ( 1.0 - gap );
        float bow = lip * ( 1.0 - clamp( ( a - 2.0 ) / 5.5, 0.0, 1.0 ) ); // how far the edge has turned in
        flAlpha = mix( flAlpha, max( gap, 0.34 * bow ), near ); diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.006 ), near ); flRough = mix( flRough, 0.5, near );
        flLip = lip * near; flBump = mix( flBump, vec2( 0.0, - sign( q ) * 0.80 * bow ), near ); flFine = max( flFine, near );
      }
    }
  } else if ( flLamp > 0.5 ) diffuseColor.rgb *= flLamp < 1.5 || flLamp > 3.5 ? vec3( 0.30, 0.31, 0.33 ) : flLamp < 2.5 ? vec3( 0.35, 0.012, 0.012 ) : vec3( 0.7, 0.25, 0.02 );
  else if ( vFleet.x > 0.5 ) flAlpha = 0.0;
  else diffuseColor.rgb *= 0.16;
}
if ( flAlpha < 0.004 ) discard;
vec3 flLens = diffuseColor.rgb;
if ( flLamp > 9.5 ) { // rows of diodes before a dark reflector: pale when they are off, whatever colour they shine in
  float led = flTex ? min( 1.0, dot( diffuseColor.rgb, vec3( 1.0 ) ) / max( 0.02, dot( vColor.rgb, vec3( 1.0 ) ) ) ) : 0.45; vec3 hue = vColor.rgb / max( 0.02, max( vColor.r, max( vColor.g, vColor.b ) ) );
  flLens = hue * ( 0.22 + 0.95 * led ) + vec3( 0.55 ) * smoothstep( 0.50, 0.95, led );
  if ( flTex ) { diffuseColor.rgb = mix( vec3( 0.012 ), mix( vec3( 0.42 ), vColor.rgb, 0.45 ), led * led * 0.75 ); flRough = 0.12; } else diffuseColor.rgb = vColor.rgb * 0.62;
}
vec3 flAn = abs( vFlN.xyz ), flPx = dFdx( vFlP.xyz ), flPy = dFdy( vFlP.xyz ); vec2 flQ, flQx, flQy;
{ // the plane this place lies in, along the axes of the vehicle
  if ( flAn.x > flAn.y && flAn.x > flAn.z ) { flQ = vFlP.zy; flQx = flPx.zy; flQy = flPy.zy; } else if ( flAn.y > flAn.z ) { flQ = vFlP.xz; flQx = flPx.xz; flQy = flPy.xz; } else { flQ = vFlP.xy; flQx = flPx.xy; flQy = flPy.xy; }
}
if ( flCode == 1.0 && flPane > 0.985 ) diffuseColor.rgb *= 0.30; // clear glass sends back no light of its own, only what it mirrors
if ( flTex && flLamp > 1.5 && flLamp < 2.5 && diffuseColor.r > 1.5 * diffuseColor.b ) diffuseColor.rgb *= vec3( 0.50, 0.05, 0.045 ); // the red of a tail lamp is deep, on or off
if ( flCode != 1.0 ) { // road dirt
  vec3 d = textureGrad( uFlDirt, flQ * 0.9, flQx * 0.9, flQy * 0.9 ).rgb; float a = vFleet.w / 255.0;
  float fan = 0.0, film = 0.0, tyre = uAxle.z > 0.0 && flAn.y < 0.95 && min( length( vFlP.zy - vec2( uAxle.x, uAxle.z ) ), length( vFlP.zy - vec2( uAxle.y, uAxle.z ) ) ) < uAxle.z * 1.03 ? 1.0 : 0.0;
  if ( uAxle.z > 0.0 && tyre < 0.5 && flAn.x > 0.45 && vFleet.w > 0.5 ) { // each wheel throws its own fan along the side: dense behind the tyre, rising and thinning out toward the tail
    for ( float s = 0.0; s < 1.5; s += 1.0 ) { float back = ( s < 0.5 ? uAxle.x : uAxle.y ) - vFlP.z - uAxle.z * 0.86, top = 0.72 + 0.24 * smoothstep( 0.0, 1.0, back ) + 0.34 * ( d.g - 0.5 );
      fan = max( fan, smoothstep( 0.0, 0.16, back ) * exp( - back * 1.35 ) * ( 1.0 - smoothstep( top - 0.34, top + 0.20, vFlP.y ) ) ); }
    a = max( a, uAxle.w * fan * ( 0.50 + 0.50 * d.r ) );
  }
${wet ? `  film = uWetness * ( 0.55 * smoothstep( -0.45, -0.85, vFlN.z ) * smoothstep( 1.9, 0.5, vFlP.y ) + 0.24 * smoothstep( 0.95, 0.35, vFlP.y ) * step( 0.5, flAn.x + flAn.z ) ) * ( 1.0 - tyre ); a *= 1.0 - 0.72 * uWetness * tyre; // the road washes the tyres; what the wheels throw up hangs on the tail as a grey skin
` : ""}  float dust = smoothstep( 1.0 - a * 0.95, 1.25 - a * 0.55, 1.0 - d.r + a * 0.25 + ( d.g - 0.5 ) * 0.5 * a ) * 0.85, k = max( min( 0.92, ( dust + a * ( 0.20 + 0.28 * d.g ) ) * step( 0.004, a ) ), min( 0.9, uAxle.w * 0.85 * smoothstep( 0.26, 0.82, fan * 1.1 + ( d.g - 0.5 ) * 0.9 ) ) * step( 0.02, fan ) ); // splashes, not a veil
  if ( flAn.y < 0.6 && flCoat > 0.5 ) { vec2 u = vec2( 2.3, 0.12 ); float run = textureGrad( uFlDirt, flQ * u + 0.37, flQx * u, flQy * u ).g; k = max( k, ( 0.07 + 0.55 * a ) * smoothstep( 0.50, 0.74, run ) ); } // what the last rain washed down
  float bend = length( dFdx( vNormal ) ) / max( 1e-4, length( flPx ) ), chip = flCoat * smoothstep( 12.0, 42.0, bend ) * smoothstep( 0.42, 0.66, d.b + 0.35 * ( d.g - 0.5 ) ) * ( 1.0 - smoothstep( 4.0, 11.0, length( vViewPosition ) ) ); // stones and boots find the edges first
  diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.23, 0.225, 0.215 ), chip * 0.8 ); flRough = mix( flRough, 0.6, chip ); flCoat *= 1.0 - chip;
  vec3 mudCol = uFlDust * ( 0.62 + 0.76 * d.g )${wet ? " * ( 1.0 - 0.55 * uWetness )" : ""};
${wet ? "  { float f = film * step( 0.004, vFleet.w / 255.0 ) * ( 0.55 + 0.55 * d.g ); diffuseColor.rgb = mix( diffuseColor.rgb, uFlDust * 0.9 + 0.045, f ); flDust = max( flDust, f * 0.55 ); }\n" : ""}  diffuseColor.rgb = mix( diffuseColor.rgb, mudCol, k ); flRough = mix( flRough, ${wet ? "mix( 0.92, 0.34, uWetness )" : "0.92"}, min( 1.0, k * 1.6 ) ); flMetal *= 1.0 - k; flDust = max( flDust, k );
  flScr = ( d.b - 0.35 ); flRough = clamp( flRough + flScr * ( 0.05 + 0.45 * flMetal ) + ( d.g - 0.5 ) * 0.05, 0.03, 1.0 );${wet ? `
  flRough = mix( flRough, min( flRough, 0.16 + 0.35 * flRough ), uWetness * 0.8 );` : ""}
}
vec3 flDrop = vec3( 0.0 ); // rain on the skin: which way it bends the light, how much of the place it covers
${wet ? `{ float mpp = max( length( flQx ), length( flQy ) ), f = smoothstep( 0.12, 0.5, uWetness ) * ( 1.0 - smoothstep( 0.0016, 0.0060, mpp ) );
  if ( f > 0.0 && flAo > 0.68 && vFlP.y > 0.45 ) {
    for ( float s = 0.0; s < 1.5; s += 1.0 ) { vec2 g = flQ * ( 62.0 + 74.0 * s ), c = floor( g ), h = fract( sin( vec2( dot( c, vec2( 127.1, 311.7 ) ), dot( c, vec2( 269.5, 183.3 ) ) ) ) * 43758.5453 ), r = fract( g ) - 0.5 - ( h - 0.5 ) * 0.46; float w = mix( 0.10, 0.27, h.x ), on = smoothstep( w, w * 0.62, length( r ) ) * step( h.y, 0.72 ); flDrop += vec3( r / w * 0.62, 1.0 ) * on * f; }
    if ( flAn.y < 0.6 ) { float u = flQ.x * 17.0 + 0.30 * sin( flQ.y * 8.0 + floor( flQ.x * 17.0 ) * 2.4 ), h = fract( sin( floor( u ) * 91.7 ) * 437.5 ), r = fract( u ) - 0.5, v = fract( flQ.y * 0.8 + uLampTime * ( 0.16 + 0.5 * h ) + h * 9.0 ), on = smoothstep( 0.16, 0.07, abs( r ) ) * step( h, 0.34 ) * f * ( 0.30 + 0.70 * smoothstep( 0.75, 0.05, v ) ); flDrop = mix( flDrop, vec3( r * 6.0, 0.0, 1.0 ), on * 0.8 ); }
    diffuseColor.rgb *= 1.0 - 0.30 * min( 1.0, flDrop.z ) * ( 0.45 + 0.55 * clamp( flDrop.y * 1.6, 0.0, 1.0 ) ); // a drop is dark at its upper edge and lets the light through below
  } }` : ""}`;
const FRAG_NORMAL = `#include <normal_fragment_maps>
vec3 flSkin = normal;
if ( vFlCen.z > 0.02 ) flSkin = normal = normalize( mix( normal, normalize( cross( dFdx( - vViewPosition ), dFdy( - vViewPosition ) ) ), min( 1.0, vFlCen.z * 2.0 ) ) ); // bent sheet metal lies in facets
if ( flFine > 0.0 && dot( flBump, flBump ) > 1e-5 ) {
  vec3 e0 = dFdx( - vViewPosition ), e1 = dFdy( - vViewPosition ), q1 = cross( e1, normal ), q0 = cross( normal, e0 );
  vec3 T = q1 * flDx.x + q0 * flDy.x, B = q1 * flDx.y + q0 * flDy.y; float det = max( dot( T, T ), dot( B, B ) );
  if ( det > 0.0 ) { float s = inversesqrt( det ); normal = normalize( normal * sqrt( max( 0.05, 1.0 - dot( flBump, flBump ) ) ) + ( T * flBump.x + B * flBump.y ) * s ); }
}
if ( flLip > 0.0 ) { flSkin = normal; flCoat = 1.0; }
vec3 flWet = vec3( 0.0 );
if ( flDrop.z > 0.0 ) { vec3 up = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ); if ( abs( dot( up, flSkin ) ) > 0.95 ) up = vec3( 1.0, 0.0, 0.0 ); vec3 T = normalize( cross( up, flSkin ) ), B = cross( flSkin, T ); flWet = T * flDrop.x + B * flDrop.y; normal = normalize( normal + flWet * ( flCode == 1.0 ? 1.0 : 0.5 ) ); }`;
// the lacquer lies smooth over the paint; big panels are never quite flat, and dust dulls them
const FRAG_COAT_N = `#include <clearcoat_normal_fragment_begin>
{
  vec3 p = vFlP.xyz; vec3 w = vec3( sin( p.z * 5.1 + p.y * 7.3 ) + 0.5 * sin( p.z * 11.7 - p.x * 6.1 ), sin( p.z * 6.7 - p.x * 5.3 + 1.7 ) + 0.5 * sin( p.y * 13.1 + p.z * 4.3 ), sin( p.x * 6.1 + p.y * 9.1 + 0.6 ) );
  float near = 1.0 - smoothstep( 2.0, 9.0, length( vViewPosition ) ); vec3 o = vec3( sin( p.z * 610.0 + sin( p.y * 170.0 ) * 1.9 ), sin( p.y * 570.0 + sin( p.z * 190.0 ) * 1.7 ), sin( p.x * 590.0 + sin( p.y * 230.0 ) * 1.8 ) );
  clearcoatNormal = normalize( flSkin + flWet + ( viewMatrix * vec4( w * 0.0075 + o * ( 0.0026 * near ), 0.0 ) ).xyz );
}`;
const FRAG_COAT = `#include <lights_physical_fragment>
{ float aa = clamp( length( fwidth( flSkin ) ) * 0.38, 0.0, 0.18 );
  material.clearcoat = flCoat * ( 1.0 - 0.92 * smoothstep( 0.05, 0.60, flDust ) ); material.clearcoatRoughness = min( 1.0, sqrt( pow( mix( 0.045, 0.34, min( 1.0, flDust * 1.7 + max( 0.0, flScr ) * 0.10 ) ), 2.0 ) + aa * aa ) ); }`;
const fragLamps = (night) => `#include <emissivemap_fragment>
if ( flLamp > 0.5 ) {
  float on = flLamp < 1.5 ? uLamps.x * 5.5 : flLamp < 2.5 ? uLamps.y * 1.7 : flLamp < 3.5 ? uLamps.z * 4.5 : flLamp < 4.5 ? uLamps.w * 6.0 : beaconAt( flLamp - 10.0 ) * 9.0;
  float lum = dot( flLens, vec3( 0.3, 0.5, 0.2 ) ), red = flLens.r > 1.8 * max( flLens.g, flLens.b ) ? 1.0 : 0.0;
  vec3 lit = flLamp > 9.5 ? flLens : flLamp > 1.5 && flLamp < 2.5 ? flLens * vec3( 1.25, 0.30, 0.22 ) + vec3( 0.02, 0.0, 0.0 ) : flLens * 1.15 + 0.03;
  if ( flTex && ( flLamp < 1.5 || flLamp > 3.5 && flLamp < 4.5 ) ) lit = flLens.r > 1.6 * flLens.b ? flLens * 0.25 : mix( flLens, vec3( 1.0, 0.95, 0.86 ), 0.6 ) * smoothstep( 0.02, 0.55, lum ) * 1.25;
  else if ( flTex && flCode < 3.5 && flLamp < 2.5 ) lit = red * ( vec3( 1.15, 0.020, 0.012 ) * ( 0.10 + 0.85 * smoothstep( 0.05, 0.40, lum ) ) + vec3( 1.0, 0.16, 0.08 ) * smoothstep( 0.50, 0.85, lum ) * 0.45 ); // deep red, only the diodes themselves are hot
  totalEmissiveRadiance += lit * on;
}${night ? `
// glass beads throw the light back to where it comes from
if ( vSurf.w > 0.75 ) { float f = max( 0.0, dot( normal, normalize( vViewPosition ) ) ); totalEmissiveRadiance += diffuseColor.rgb * uNightLampStrength * ( 0.16 + 1.75 * f * f / ( 1.0 + length( vViewPosition ) * 0.022 ) ); }` : ""}`;
// as on the race car: what the lacquer mirrors keeps only part of the sky's colour
// The light of the surroundings comes from a soft picture without a horizon. Lacquer and glass are sharp enough to show one: dark ground, hills with a ragged top,
// a pale strip of haze over them, the sky, and clouds in it. It only gives more or less of the light that is there, so it is right by day and by night.
const fragAo = (night) => `float flSky = dot( clearcoatSpecularIndirect, vec3( 0.2126, 0.7152, 0.0722 ) ); clearcoatSpecularIndirect = mix( vec3( flSky ), clearcoatSpecularIndirect, 0.45 );
if ( flCoat > 0.01 || flCode == 1.0 ) {
  vec3 r = inverseTransformDirection( reflect( - normalize( vViewPosition ), flCode == 1.0 ? normal : clearcoatNormal ), viewMatrix ); float az = atan( r.x, r.z ), soft = 0.012 + 0.5 * min( 0.3, flDust ) + min( 0.06, fwidth( r.y ) );
  float hill = 0.035 + 0.030 * sin( az * 3.0 + 1.3 ) + 0.018 * sin( az * 7.0 ) + 0.008 * sin( az * 17.0 + 0.7 ), up = max( 0.0, r.y );
  vec2 c = r.xz / ( up + 0.28 ) * 1.7; float cl = sin( c.x * 1.3 + 1.7 * sin( c.y * 0.9 ) ) * sin( c.y * 1.7 + 1.1 * sin( c.x * 1.1 ) ) + 0.45 * sin( c.x * 3.7 + c.y * 2.1 + sin( c.y * 4.3 ) );
  float sky = mix( 1.75, 0.80, smoothstep( 0.0, 0.55, up ) ) + 0.55 * smoothstep( 0.05, 0.85, cl ) * smoothstep( 0.06, 0.30, up );
${night ? "  float nt = min( 1.0, uNightLampStrength * 2.5 ); sky *= mix( 1.0, 0.20, nt ); // over the floodlights the sky is black\n" : ""}  float k = mix( ${night ? "mix( 0.30, 0.85, nt )" : "0.30"}, mix( ${night ? "mix( 0.62, 0.22, nt )" : "0.62"}, sky, smoothstep( hill - soft, hill + soft, r.y ) ), smoothstep( - soft, soft, r.y + 0.004 ) );
  clearcoatSpecularIndirect *= 1.35 * k; if ( flCode == 1.0 ) reflectedLight.indirectSpecular *= 1.5 * k;
${night ? "  if ( flCode == 1.0 ) { float dark = 1.0 - 0.88 * nt; reflectedLight.indirectDiffuse *= dark; reflectedLight.directDiffuse *= dark; reflectedLight.indirectSpecular *= mix( 1.0, 0.45, nt ); }\n" : ""}}
#include <aomap_fragment>
{ float low = 0.5 + 0.5 * smoothstep( -0.2, 0.9, vFlP.y ), o = flAo * ( vFlN.y < 0.0 ? low : 1.0 ); reflectedLight.indirectDiffuse *= o; reflectedLight.indirectSpecular *= min( 1.0, o * 1.1 + 0.04 ); clearcoatSpecularIndirect *= min( 1.0, o * 1.1 + 0.04 ); if ( flAo < 0.7 ) { reflectedLight.directSpecular *= flAo; } }`;
// one blend for everything: solid 1, lettering its own cover, glass the reflection over what lies behind it
const fragEnd = (night) => `
{
  if ( flCode == 1.0 ) {
    float f = 1.0 - max( 0.0, dot( normalize( vNormal ), normalize( vViewPosition ) ) ), dist = length( vViewPosition );
    float base = flPane > 0.985 ? ${night ? "mix( 0.30, 0.08, min( 1.0, uNightLampStrength * 2.5 ) )" : "0.30"} : flPane;
    flAlpha = min( 0.96, base + ( 0.92 - min( base, 0.92 ) ) * f * f * f * f * f ); flAlpha = mix( flAlpha, 0.94, smoothstep( 35.0, 120.0, dist ) * step( 0.985, flPane ) ); flAlpha = min( 0.97, flAlpha + 0.10 * min( 1.0, flDrop.z ) );
  } else gl_FragColor.rgb *= flAlpha;
  gl_FragColor.a = flAlpha;
}`;

/**
 * Paint, glass, rubber and lamps in one material. Each vehicle owns one (so its lamps are its own) but all of them compile to a single
 * program. uLamps: x headlamps, y tail lamps, z indicators, w work lights. uBeacon: x brightness, y 0 double flash .. 1 slow pulse,
 * z phase offset, w thins the vehicle out in a dot pattern. uPose: x 1 while the crew sits inside, y 0..1 roller shutters up.
 * axles: vehicleSpec of the vehicle, for the dirt behind its wheels; fan: how much of it.
 * uDent: two dents, each a place with its radius and a push with its crumple.
 */
export function createVehicleMaterial(applyWorldAtmosphere = null, { lights = 0, axles = null, key = "ApexRescueFleet2026_v8" } = {}) {
  loadMaps();
  const mat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, vertexColors: true, roughness: 1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.045, transparent: true, depthWrite: true });
  mat.blending = THREE.CustomBlending; mat.blendSrc = THREE.OneFactor; mat.blendDst = THREE.OneMinusSrcAlphaFactor; mat.blendSrcAlpha = THREE.OneFactor; mat.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  const uLamps = { value: new THREE.Vector4(0, 0, 0, 0) }, uBeacon = { value: new THREE.Vector4(lights, 0, 0, 0) }, uPose = { value: new THREE.Vector2(0, 0) }, uAxle = { value: new THREE.Vector4(axles?.axF ?? 0, axles?.axR ?? 0, axles?.wheelR ?? 0, axles?.fan ?? 0.8) }, uDent = { value: [0, 1, 2, 3].map(() => new THREE.Vector4()) };
  mat.name = "Rescue fleet";
  mat.userData.hasAtmo = true; // already wired: scene-wide atmosphere passes must leave it alone
  mat.userData.uLamps = uLamps; mat.userData.uBeacon = uBeacon; mat.userData.uPose = uPose; mat.userData.uDent = uDent;
  mat.customProgramCacheKey = () => key;
  mat.onBeforeCompile = (shader) => {
    if (typeof applyWorldAtmosphere === "function") applyWorldAtmosphere(shader, ATMO);
    Object.assign(shader.uniforms, MAPS, { uAxle, uLamps, uBeacon, uPose, uDent, uLampTime: LAMP_TIME });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", VERT_HEAD).replace("#include <begin_vertex>", VERT_BEGIN)
      // the atmosphere reads the world position before skinning; give it the real one
      .replace("#include <skinning_vertex>", `#include <skinning_vertex>${shader.vertexShader.includes("vAtmoWorldPos") ? "\nvAtmoWorldPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;" : ""}`)
      .replace("#include <project_vertex>", VERT_PROJECT);
    const night = shader.fragmentShader.includes("uniform float uNightLampStrength;"), wet = !!shader.uniforms.uWetness, declared = shader.fragmentShader.includes("uniform float uWetness;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", FRAG_HEAD + (wet && !declared ? "\nuniform float uWetness;" : ""))
      .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
if ( uBeacon.w > 0.001 && fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) < uBeacon.w * 1.02 ) discard;`)
      .replace("#include <color_fragment>", fragColor(wet))
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = roughness * flRough;").replace("#include <metalnessmap_fragment>", "float metalnessFactor = metalness * flMetal;")
      .replace("#include <normal_fragment_maps>", FRAG_NORMAL).replace("#include <clearcoat_normal_fragment_begin>", FRAG_COAT_N).replace("#include <lights_physical_fragment>", FRAG_COAT).replace("#include <emissivemap_fragment>", fragLamps(night)).replace("#include <aomap_fragment>", fragAo(night))
      .replace(/\}\s*$/, fragEnd(night) + "\n}\n");
  };
  return mat;
}
