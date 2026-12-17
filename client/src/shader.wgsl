// APEX Native wgpu Cook-Torrance PBR + Clearcoat Automotive Paint + 2x2 Twill Carbon
// + 2048x2048 5-Tap PCF Shadows + Wet Puddles + Night Headlights & Stars + Physical Sky + AgX Shader.

struct Globals {
    view_proj: mat4x4<f32>,
    inv_view_proj: mat4x4<f32>,
    light_view_proj: mat4x4<f32>,
    cam_pos: vec4<f32>,      // xyz = camera world pos, w = elapsed time (s)
    light_dir: vec4<f32>,    // xyz = direction light travels (normalized), w = sun intensity
    light_color: vec4<f32>,  // rgb = sun/moon color (linear), w = star visibility (0..1)
    sky_top: vec4<f32>,      // rgb = zenith color (linear), w = fog near
    sky_horizon: vec4<f32>,  // rgb = horizon / fog color (linear), w = fog far
    car_pos_wet: vec4<f32>,  // xyz = car world pos, w = wetness (0..1)
    car_fwd_head: vec4<f32>, // xyz = car forward dir (normalized), w = headlight intensity (0..1)
    env_params: vec4<f32>,   // x = cloud cover, y = sun disc vis, z = hemi intensity, w = shadow strength
};

struct ObjectU {
    model: mat4x4<f32>,
    color: vec4<f32>,
    // x = roughness, y = metalness, z = surface kind:
    //   0 = standard PBR, 1 = asphalt, 2 = alpine turf, 3 = unlit,
    //   4 = clearcoat metallic paint, 5 = 2x2 twill carbon weave
    // w = emissive
    material: vec4<f32>,
};

@group(0) @binding(0) var<uniform> globals: Globals;
@group(0) @binding(1) var shadow_map: texture_depth_2d;
@group(0) @binding(2) var shadow_sampler: sampler_comparison;
@group(1) @binding(0) var<uniform> obj: ObjectU;

const PI: f32 = 3.14159265;

fn agx_default_contrast(x: vec3<f32>) -> vec3<f32> {
    let x2 = x * x;
    let x4 = x2 * x2;
    return 15.5 * x4 * x2
        - 40.14 * x4 * x
        + 31.96 * x4
        - 6.868 * x2 * x
        + 0.4298 * x2
        + 0.1191 * x
        - vec3<f32>(0.00232);
}

fn agx_filmic_punchy(hdr: vec3<f32>) -> vec3<f32> {
    let inset = mat3x3<f32>(
        vec3<f32>(0.842479062253094, 0.0423282422610123, 0.0423756549057051),
        vec3<f32>(0.0784335999999992, 0.878468636469772, 0.0784336),
        vec3<f32>(0.0792237451477643, 0.0791661274605434, 0.879142973793104),
    );
    let outset = mat3x3<f32>(
        vec3<f32>(1.19687900512017, -0.0528968517574562, -0.0529716355144438),
        vec3<f32>(-0.0980208811401368, 1.15190312990417, -0.0980434501171241),
        vec3<f32>(-0.0990297440797205, -0.0989611768448433, 1.15107367264116),
    );
    let min_ev = -12.47393;
    let max_ev = 4.026069;
    let lw = vec3<f32>(0.2126, 0.7152, 0.0722);

    var val = inset * max(hdr, vec3<f32>(0.0));
    val = clamp(log2(max(val, vec3<f32>(1e-10))), vec3<f32>(min_ev), vec3<f32>(max_ev));
    val = (val - vec3<f32>(min_ev)) / (max_ev - min_ev);
    val = clamp(agx_default_contrast(val), vec3<f32>(0.0), vec3<f32>(1.0));
    val = pow(max(val * 1.05, vec3<f32>(1e-6)), vec3<f32>(1.17));
    let luma = dot(val, lw);
    val = mix(vec3<f32>(luma), val, 1.14);
    val = clamp(outset * val, vec3<f32>(0.0), vec3<f32>(1.0));
    return pow(max(val, vec3<f32>(1e-6)), vec3<f32>(2.2));
}

fn hash21(p_in: vec2<f32>) -> f32 {
    var p = fract(p_in * vec2<f32>(234.34, 435.345));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
}

fn hash31(p_in: vec3<f32>) -> f32 {
    var p = fract(p_in * vec3<f32>(443.8975, 397.2973, 491.1871));
    p += dot(p, p.yxz + vec3<f32>(19.19));
    return fract((p.x + p.y) * p.z);
}

fn noise2(p: vec2<f32>) -> f32 {
    let i = floor(p);
    let f_raw = fract(p);
    let f = f_raw * f_raw * (3.0 - 2.0 * f_raw);
    let a = hash21(i);
    let b = hash21(i + vec2<f32>(1.0, 0.0));
    let c = hash21(i + vec2<f32>(0.0, 1.0));
    let d = hash21(i + vec2<f32>(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

fn fbm(p_in: vec2<f32>) -> f32 {
    var p = p_in;
    var v = 0.0;
    var a = 0.5;
    for (var i = 0; i < 4; i++) {
        v += a * noise2(p);
        p = vec2<f32>(p.x * 0.8 - p.y * 0.6, p.x * 0.6 + p.y * 0.8) * 2.03 + vec2<f32>(11.3, 5.7);
        a *= 0.5;
    }
    return v;
}

fn sample_sky_atmosphere(d: vec3<f32>) -> vec3<f32> {
    let sun_dir = normalize(-globals.light_dir.xyz);
    let elev = clamp(d.y, 0.0, 1.0);
    let cs = max(dot(d, sun_dir), 0.0);
    let star_vis = globals.light_color.w;
    let disc_vis = globals.env_params.y;
    let sun_tint = globals.light_color.rgb;
    let daylight = clamp(globals.light_dir.w / 3.2, 0.08, 1.2);

    let ground_col = mix(vec3<f32>(0.08, 0.10, 0.09), vec3<f32>(0.015, 0.022, 0.036), star_vis);
    let anti_solar = mix(
        globals.sky_horizon.rgb,
        mix(globals.sky_top.rgb * 1.4 + vec3<f32>(0.08, 0.10, 0.15), globals.sky_horizon.rgb, 0.55),
        (1.0 - cs) * 0.40,
    );
    var col = select(
        mix(globals.sky_horizon.rgb * 0.45, ground_col, pow(clamp(-d.y, 0.0, 1.0), 0.42)),
        mix(anti_solar, globals.sky_top.rgb, 1.0 - exp(-elev * 4.2)),
        d.y >= 0.0,
    );

    let scatter_scale = mix(0.28, 1.0, disc_vis) * daylight;
    col += sun_tint * (pow(cs, 5.0) * 0.36 + pow(cs, 24.0) * 0.62 + pow(cs, 120.0) * 1.05) * scatter_scale;
    return col;
}

fn sample_sky(dir: vec3<f32>, include_clouds: bool) -> vec3<f32> {
    let d = normalize(dir);
    let sun_dir = normalize(-globals.light_dir.xyz);
    let cs = max(dot(d, sun_dir), 0.0);
    let star_vis = globals.light_color.w;
    let cloud_cover = globals.env_params.x;
    let disc_vis = globals.env_params.y;
    let sun_tint = globals.light_color.rgb;
    let daylight = clamp(globals.light_dir.w / 3.2, 0.08, 1.2);

    var col = sample_sky_atmosphere(d);

    if (include_clouds) {
        // Crisp HDR solar disc & corona when sun is visible
        col += sun_tint * vec3<f32>(6.0, 5.6, 5.0) * smoothstep(0.9986, 0.9996, cs) * disc_vis;

        var cloud_mask = 0.0;
        if (d.y > 0.015) {
            let t = globals.cam_pos.w;
            // High-altitude sheared cirrus wisps
            let cuv = d.xz / (d.y + 0.18) * vec2<f32>(0.42, 0.24) + vec2<f32>(t * 0.004, t * 0.0015);
            let wisps = smoothstep(0.55, 0.78, fbm(cuv)) * smoothstep(0.02, 0.24, d.y);
            col += mix(globals.sky_horizon.rgb, sun_tint, 0.55) * wisps * 0.26 * daylight;

            // Silver-lined cumulus layer modulated by preset cloud cover
            let uv = d.xz / (d.y + 0.15) * 0.74 + vec2<f32>(t * 0.008, t * 0.003);
            let dens = fbm(uv);
            let thresh = mix(0.64, 0.32, cloud_cover);
            cloud_mask = smoothstep(thresh, thresh + 0.26, dens) * smoothstep(0.02, 0.22, d.y);
            let silver = pow(cs, 8.0) * (1.0 - smoothstep(thresh + 0.10, thresh + 0.32, dens)) * disc_vis;
            let cloud_dark = mix(globals.sky_top.rgb * 0.75 + vec3<f32>(0.08, 0.09, 0.12), vec3<f32>(0.015, 0.025, 0.05), star_vis);
            let cloud_bright = mix(globals.sky_horizon.rgb * 1.08, sun_tint * 1.12, 0.5 * disc_vis + 0.25);
            let cloud_lit = mix(cloud_dark, cloud_bright, 0.42 + 0.58 * pow(cs, 2.2) * daylight)
                + sun_tint * silver * 1.25;
            col = mix(col, cloud_lit, cloud_mask * mix(0.68, 0.90, cloud_cover));
        }

        // Pinpoint night stars occluded by clouds and fading near horizon
        if (star_vis > 0.01 && d.y > 0.02) {
            let sc = d * 240.0;
            let cell = floor(sc);
            let f = fract(sc) - 0.5;
            let h = hash31(cell);
            let jitter = vec3<f32>(
                hash31(cell + vec3<f32>(17.1, 3.7, 9.2)),
                hash31(cell + vec3<f32>(5.3, 29.4, 1.8)),
                hash31(cell + vec3<f32>(11.7, 7.9, 23.1)),
            ) - 0.5;
            let dist_s = length(f - jitter * 0.55);
            let pinpoint = smoothstep(0.18, 0.03, dist_s) * step(0.968, h);
            let twinkle = 0.72 + 0.28 * sin(globals.cam_pos.w * (1.8 + h * 4.0) + h * 62.0);
            let star_tint = mix(vec3<f32>(0.76, 0.86, 1.0), vec3<f32>(1.0, 0.90, 0.76), fract(h * 13.7));
            let horizon_fade = smoothstep(0.02, 0.24, d.y);
            col += star_tint * pinpoint * twinkle * star_vis * horizon_fade * (1.0 - cloud_mask * 0.85) * 2.2;
        }
    } else {
        // Specular reflection probe contrast: crisp treeline horizon break + bright solar specular lobe
        let ridge = 0.03 + 0.09 * fbm(d.xz * 2.8);
        let treeline = smoothstep(ridge - 0.015, ridge + 0.015, d.y);
        let tree_col = mix(vec3<f32>(0.055, 0.070, 0.060), vec3<f32>(0.008, 0.012, 0.020), star_vis);
        col = mix(tree_col, col, treeline);
        col += sun_tint * pow(cs, 380.0) * 18.0 * disc_vis * daylight;
    }
    return col;
}

// ---------------------------------------------------------------------------
// Depth-only directional shadow map pass (2048x2048)
// ---------------------------------------------------------------------------

@vertex
fn vs_shadow(@location(0) pos: vec3<f32>) -> @builtin(position) vec4<f32> {
    let world = obj.model * vec4<f32>(pos, 1.0);
    return globals.light_view_proj * world;
}

fn sample_shadow(world_pos: vec3<f32>, n: vec3<f32>, l: vec3<f32>) -> f32 {
    let ndotl = max(dot(n, l), 0.0);
    let normal_bias = n * (0.025 + 0.045 * (1.0 - ndotl));
    let lc = globals.light_view_proj * vec4<f32>(world_pos + normal_bias, 1.0);
    let p = lc.xyz / max(lc.w, 1e-5);
    let uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
    let z = p.z - 0.0005;
    let texel = 1.0 / 2048.0;
    let s0 = textureSampleCompareLevel(shadow_map, shadow_sampler, uv, z);
    let s1 = textureSampleCompareLevel(shadow_map, shadow_sampler, uv + vec2<f32>(texel, texel), z);
    let s2 = textureSampleCompareLevel(shadow_map, shadow_sampler, uv + vec2<f32>(-texel, texel), z);
    let s3 = textureSampleCompareLevel(shadow_map, shadow_sampler, uv + vec2<f32>(texel, -texel), z);
    let s4 = textureSampleCompareLevel(shadow_map, shadow_sampler, uv + vec2<f32>(-texel, -texel), z);
    let pcf = (s0 * 2.0 + s1 + s2 + s3 + s4) / 6.0;
    let edge = max(abs(p.x), abs(p.y));
    let fade = 1.0 - smoothstep(0.86, 0.99, edge);
    let valid = select(0.0, 1.0, p.z >= 0.0 && p.z <= 1.0);
    return mix(1.0, pcf, fade * valid);
}

// ---------------------------------------------------------------------------
// Full-screen atmospheric sky pass (3-vertex triangle, no vertex buffer)
// ---------------------------------------------------------------------------

struct SkyOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) ndc: vec2<f32>,
};

@vertex
fn vs_sky(@builtin(vertex_index) vid: u32) -> SkyOut {
    var pos = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -1.0),
        vec2<f32>(3.0, -1.0),
        vec2<f32>(-1.0, 3.0),
    );
    var out: SkyOut;
    let p = pos[vid];
    out.clip = vec4<f32>(p, 0.99999, 1.0);
    out.ndc = p;
    return out;
}

@fragment
fn fs_sky(in: SkyOut) -> @location(0) vec4<f32> {
    let p_far = globals.inv_view_proj * vec4<f32>(in.ndc, 1.0, 1.0);
    let world_dir = normalize(p_far.xyz / p_far.w - globals.cam_pos.xyz);
    let col = agx_filmic_punchy(sample_sky(world_dir, true));
    return vec4<f32>(col, 1.0);
}

// ---------------------------------------------------------------------------
// Cook-Torrance PBR + Clearcoat Automotive Paint + Carbon Weave world pass
// ---------------------------------------------------------------------------

struct VsOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) world_pos: vec3<f32>,
    @location(1) world_normal: vec3<f32>,
    @location(2) local_pos: vec3<f32>,
    @location(3) local_normal: vec3<f32>,
};

@vertex
fn vs_main(@location(0) pos: vec3<f32>, @location(1) normal: vec3<f32>) -> VsOut {
    var out: VsOut;
    let world = obj.model * vec4<f32>(pos, 1.0);
    out.clip = globals.view_proj * world;
    out.world_pos = world.xyz;
    out.world_normal = (obj.model * vec4<f32>(normal, 0.0)).xyz;
    out.local_pos = pos;
    out.local_normal = normal;
    return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
    let view_vec = globals.cam_pos.xyz - in.world_pos;
    let dist = length(view_vec);
    let v = view_vec / max(dist, 1e-4);

    // Ensure two-sided winding faces the camera so ribbon/terrain never render black
    var n = normalize(in.world_normal);
    if (dot(n, v) < 0.0) {
        n = -n;
    }

    var albedo = obj.color.rgb;
    var roughness = clamp(obj.material.x, 0.06, 1.0);
    let metalness = clamp(obj.material.y, 0.0, 1.0);
    let kind = obj.material.z;
    let emissive = obj.material.w;

    let l = normalize(-globals.light_dir.xyz);
    let h = normalize(v + l);
    let ndotl = max(dot(n, l), 0.0);
    let ndotv = max(dot(n, v), 0.001);
    let ndoth = max(dot(n, h), 0.0);
    let vdoth = max(dot(v, h), 0.0);

    var puddle = 0.0;
    var car_ao = 1.0;

    // Procedural world-space / local-space micro-detail (branch is uniform on `obj.material.z`)
    if (kind > 0.5 && kind < 1.5) {
        // Asphalt: basalt aggregate, sealed tar cracks, fwidth-AA mineral sparkle & wet puddles
        let macro_patch = fbm(in.world_pos.xz * 0.07) - 0.5;
        let g1 = noise2(in.world_pos.xz * 3.8) - 0.5;
        let g2 = noise2(in.world_pos.xz * 19.0) - 0.5;
        let grain = g1 * 0.55 + g2 * 0.45;
        let near_fade = 1.0 - smoothstep(18.0, 82.0, dist);
        let crack = (1.0 - smoothstep(0.01, 0.026, abs(fbm(in.world_pos.xz * 0.24) - 0.5))) * near_fade;

        let sp_coord = in.world_pos.xz * 72.0;
        let sp_fw = max(length(fwidth(sp_coord)), 1e-4);
        let sp_aa = 1.0 - smoothstep(0.35, 1.6, sp_fw);
        let sparkle = smoothstep(0.972, 0.998, hash21(floor(sp_coord))) * near_fade * sp_aa;

        albedo *= 1.0 + macro_patch * 0.26 + grain * 0.22 - crack * 0.28;
        roughness = clamp(roughness + grain * 0.14 - crack * 0.30 - sparkle * 0.28, 0.24, 0.98);

        let wet = globals.car_pos_wet.w;
        if (wet > 0.1) {
            let basin = fbm(in.world_pos.xz * 0.095 + vec2<f32>(3.1, 7.4));
            puddle = smoothstep(0.46, 0.68, basin) * wet;
            albedo *= mix(1.0, 0.44, wet * 0.78 + puddle * 0.22);
            roughness = mix(roughness, 0.24, wet * 0.65);
            roughness = mix(roughness, 0.06, puddle * 0.92);
        }

        // Subtle oval under-car contact shadow anchored to chassis pose
        let to_frag = in.world_pos - globals.car_pos_wet.xyz;
        let car_fwd = normalize(globals.car_fwd_head.xyz);
        let car_right = normalize(cross(vec3<f32>(0.0, 1.0, 0.0), car_fwd));
        let along = dot(to_frag, car_fwd);
        let across = dot(to_frag, car_right);
        let oval_r2 = (across / 1.15) * (across / 1.15) + (along / 2.55) * (along / 2.55);
        let contact_ao = mix(0.28, 1.0, smoothstep(0.30, 1.18, oval_r2));
        let height_mask = 1.0 - smoothstep(0.0, 1.2, abs(to_frag.y));
        car_ao = mix(1.0, contact_ao, height_mask);
    } else if (kind >= 1.5 && kind < 2.5) {
        // Multi-octave European alpine pasture/meadow turf
        let turf_macro = fbm(in.world_pos.xz * 0.065);
        let turf_mid = fbm(in.world_pos.xz * 0.24 + vec2<f32>(5.3, 1.9));
        let fine = noise2(in.world_pos.xz * 2.4) - 0.5;
        let dry = smoothstep(0.42, 0.78, turf_macro * 0.65 + turf_mid * 0.35);
        let lush = vec3<f32>(0.78, 0.90, 0.68);
        let straw = vec3<f32>(1.24, 0.96, 0.58);
        albedo *= mix(lush, straw, dry * 0.72) * (0.86 + fine * 0.24);
    } else if (kind >= 3.5 && kind < 4.5) {
        // Automotive Scuderia Crimson metallic micro-flake + fwidth AA + candy clearcoat shift
        let grazing = pow(1.0 - ndotv, 2.5);
        albedo *= mix(vec3<f32>(1.04, 0.98, 0.96), vec3<f32>(0.54, 0.40, 0.46), grazing * 0.60);
        let flk_coord = in.local_pos * 1350.0;
        let flk_fw = max(length(fwidth(flk_coord)), 1e-4);
        let flk_aa = 1.0 - smoothstep(0.4, 1.8, flk_fw);
        let flk = hash31(floor(flk_coord));
        let glint = smoothstep(0.88, 0.995, flk) * (1.0 - smoothstep(4.0, 15.0, dist)) * flk_aa;
        roughness = clamp(roughness - glint * 0.08, 0.06, 1.0);
    } else if (kind >= 4.5) {
        // Procedural 2x2 diagonal twill carbon-fiber weave with axis-aligned triplanar UV + fwidth AA
        let an = abs(normalize(in.local_normal));
        let cw_uv = select(
            select(in.local_pos.xy, in.local_pos.zy, an.x >= an.y && an.x >= an.z),
            in.local_pos.xz,
            an.y >= an.x && an.y >= an.z,
        ) * 58.0;
        let cw_fw = max(length(fwidth(cw_uv)), 1e-4);
        let cw_aa = 1.0 - smoothstep(0.35, 1.5, cw_fw);
        let cell = floor(cw_uv);
        let f = fract(cw_uv);
        let diag = i32(cell.x + cell.y) & 3;
        let warp = diag < 2;
        let across = select(f.x, f.y, warp);
        let along = select(f.y, f.x, warp);
        let arch = sin(across * PI) * (0.86 + 0.14 * sin(along * PI));
        let sheen = select(0.74, 1.28, warp) * (0.68 + 0.56 * arch);
        albedo *= mix(1.0, sheen, cw_aa * 0.85);
        roughness = clamp(
            mix(roughness, 0.48 - 0.26 * arch + select(0.04, -0.04, warp), cw_aa),
            0.14,
            0.72,
        );
    }

    // Cook-Torrance GGX direct sun term
    let a = roughness * roughness;
    let a2 = a * a;
    let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
    let d_ggx = a2 / max(PI * denom * denom, 1e-5);
    let k = (roughness + 1.0) * (roughness + 1.0) / 8.0;
    let g_v = ndotv / (ndotv * (1.0 - k) + k);
    let g_l = ndotl / (ndotl * (1.0 - k) + k);
    let g_smith = g_v * g_l;

    let f0 = mix(vec3<f32>(0.04), albedo, metalness);
    let fresnel = f0 + (1.0 - f0) * pow(1.0 - vdoth, 5.0);

    let spec = (d_ggx * g_smith * fresnel) / max(4.0 * ndotv * ndotl, 0.001);
    let kd = (1.0 - fresnel) * (1.0 - metalness);
    let sun_radiance = globals.light_color.rgb * globals.light_dir.w;

    // Sample sky environment reflection ONCE per fragment and reuse across clearcoat, base & puddles
    let refl_dir = reflect(-v, n);
    let env_sky = sample_sky(refl_dir, false);

    // Dedicated dielectric clearcoat lobe (IOR 1.5, cc_rough = 0.055) with its own cc_g_smith
    var cc_spec = vec3<f32>(0.0);
    var cc_env = vec3<f32>(0.0);
    if (kind >= 3.5 && kind < 4.5) {
        let cc_rough = 0.055;
        let cc_a = cc_rough * cc_rough;
        let cc_a2 = cc_a * cc_a;
        let cc_den = ndoth * ndoth * (cc_a2 - 1.0) + 1.0;
        let cc_d = cc_a2 / max(PI * cc_den * cc_den, 1e-5);
        let cc_k = (cc_rough + 1.0) * (cc_rough + 1.0) / 8.0;
        let cc_gv = ndotv / (ndotv * (1.0 - cc_k) + cc_k);
        let cc_gl = ndotl / (ndotl * (1.0 - cc_k) + cc_k);
        let cc_g_smith = cc_gv * cc_gl;
        let cc_f = 0.04 + 0.96 * pow(1.0 - vdoth, 5.0);
        cc_spec = vec3<f32>((cc_d * cc_g_smith * cc_f) / max(4.0 * ndotv * ndotl, 0.001)) * sun_radiance * ndotl;
        let cc_f_env = 0.04 + 0.96 * pow(1.0 - ndotv, 5.0);
        cc_env = env_sky * cc_f_env * 0.85;
    }

    // 5-tap PCF directional shadow map
    let raw_shadow = sample_shadow(in.world_pos, n, l);
    let shadow = mix(1.0, raw_shadow, globals.env_params.w);

    let direct = ((kd * albedo / PI + spec) * sun_radiance * ndotl + cc_spec) * shadow;

    // Hemisphere diffuse + analytic sky specular IBL reflection + wet puddle Fresnel mirror
    let hemi_ground = mix(vec3<f32>(0.14, 0.15, 0.14), vec3<f32>(0.02, 0.03, 0.05), globals.light_color.w);
    let hemi = mix(hemi_ground, globals.sky_horizon.rgb * 0.68, n.y * 0.5 + 0.5) * globals.env_params.z;
    let env_spec = env_sky * (1.0 - roughness * 0.78);
    let f_env = f0 + (max(vec3<f32>(1.0 - roughness), f0) - f0) * pow(1.0 - ndotv, 5.0);
    let base_ibl = env_spec * f_env * 0.76;
    let puddle_f = 0.025 + 0.975 * pow(1.0 - ndotv, 5.0);
    let puddle_ibl = env_sky * puddle_f * 0.94;
    let env_total = mix(base_ibl, max(base_ibl, puddle_ibl), puddle);
    let ambient = (kd * albedo * hemi * 0.94 + env_total + cc_env) * car_ao;

    // Forward car LED headlight cone at night / wet / overcast
    var headlight_lit = vec3<f32>(0.0);
    let head_str = globals.car_fwd_head.w;
    if (head_str > 0.01 && kind < 3.5) {
        let car_fwd = normalize(globals.car_fwd_head.xyz);
        let lamp_origin = globals.car_pos_wet.xyz + car_fwd * 1.85 + vec3<f32>(0.0, 0.42, 0.0);
        let to_p = in.world_pos - lamp_origin;
        let d_lamp = length(to_p);
        let dir_p = to_p / max(d_lamp, 1e-3);
        let beam_axis = normalize(car_fwd + vec3<f32>(0.0, -0.055, 0.0));
        let cone = dot(dir_p, beam_axis);
        let inner_beam = smoothstep(0.84, 0.975, cone);
        let wide_spill = smoothstep(0.62, 0.90, cone) * 0.35;
        let atten = 1.0 / (1.0 + 0.0045 * d_lamp * d_lamp + 0.025 * d_lamp);
        let fade_far = 1.0 - smoothstep(65.0, 125.0, d_lamp);
        let lamp_ndotl = max(dot(n, -dir_p), 0.12);
        let lamp_col = vec3<f32>(0.92, 0.96, 1.0) * 18.0 * head_str;
        headlight_lit = (kd * albedo / PI) * lamp_col * (inner_beam + wide_spill) * atten * fade_far * lamp_ndotl;
        let h_lamp = normalize(v - dir_p);
        let ndoth_l = max(dot(n, h_lamp), 0.0);
        let spec_l = pow(ndoth_l, mix(18.0, 120.0, 1.0 - roughness)) * (0.12 + 0.45 * globals.car_pos_wet.w);
        headlight_lit += lamp_col * spec_l * inner_beam * atten * fade_far * 0.18;
    }

    var lit = direct + ambient + headlight_lit + albedo * emissive;

    // Aerial distance fog blending smoothly into directional horizon sky
    let fog_near = globals.sky_top.w;
    let fog_far = globals.sky_horizon.w;
    let fog_t = clamp((dist - fog_near) / max(fog_far - fog_near, 1.0), 0.0, 1.0);
    let fog_col = mix(
        globals.sky_horizon.rgb,
        sample_sky_atmosphere(normalize(vec3<f32>(-v.x, 0.03, -v.z))),
        0.65,
    );
    lit = mix(lit, fog_col, fog_t * fog_t * 0.86);

    let mapped = agx_filmic_punchy(lit);
    return vec4<f32>(mapped, obj.color.a);
}
