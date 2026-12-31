// road.c — analytic C1 road surface (docs/ROAD-SURFACE.md §1).
//
// Longitudinal: uniform Catmull-Rom through the centerline pos[i] (closed
// loop), parameter found by projecting onto the polyline near the last-known
// index (±6 window) and refining with 2 fixed Newton steps on the CR curve.
// Frames: up/tangent interpolated with the same CR weights, re-orthonormalized.
// Lateral profile: parabolic crown on the road proper, sinusoidal kerb band
// where the smoothed |κ| exceeds the trackgen gate, linear shoulder ramp
// matching the mesh outside. Normal = normalize(up − (∂h/∂l)·side) —
// continuous camber through banking transitions, which is the point.
// Off-corridor (|lateral| > width/2 + shoulder) the query returns the flat
// grass plane at ground_y when grass_fallback is enabled (TRK1 v2 tracks,
// docs/ROAD-SURFACE.md §6) — the query is then total. v1 tracks keep the
// legacy off-corridor behavior bit-exactly (archived replays).
//
// Determinism: fixed iteration counts, mul/add/div + sqrtf + b3ComputeCosSin
// only (the kerb sinusoid reduces to sin(4πu) because the 2.5 m sample
// spacing is exactly two 1.25 m rumble periods, so the integer sample index
// contributes whole periods — no floor/fmod needed).

#include "road.h"
#include "gen3.h"

#include <stdlib.h>

// ---------------------------------------------------------------------------
// Load / free — precompute the smoothed curvature array (spec §1: "kappa from
// tangents, window 15 — mirror trackgen").
// ---------------------------------------------------------------------------

static int sBend( float kappa )
{
	return kappa >= 0.006f ? 1 : kappa <= -0.006f ? -1 : 0;
}

// Geometry-derived polished groove. Mirror circuitGuide in track.js so
// native replay does not need a host-provided map. Road curvature uses
// measured spacing, including on the native tests' nonstandard circuits.
static void sBuildLine( Road* r, float* side )
{
	uint32_t n = r->count;
	const RoadSample* s = r->samples;
	for ( uint32_t i = 0; i < n; ++i )
	{
		side[i] = -b3ClampFloat( r->kappa[i] / 0.02f, -1.0f, 1.0f );
	}
	for ( uint32_t start = 0; start < n; ++start )
	{
		int dir = sBend( r->kappa[start] );
		if ( !dir || sBend( r->kappa[( start + n - 1 ) % n] ) == dir )
		{
			continue;
		}
		float peak = 0.0f, angle = 0.0f;
		uint32_t end = start;
		for ( uint32_t j = 0; j < n && sBend( r->kappa[end] ) == dir; ++j )
		{
			float k = b3AbsFloat( r->kappa[end] );
			uint32_t next = ( end + 1 ) % n;
			angle += k * b3Distance( s[end].pos, s[next].pos );
			peak = b3MaxFloat( peak, k );
			end = next;
		}
		if ( peak < 0.01f || angle < 0.30f )
		{
			continue;
		}
		float severity = b3MinFloat( 1.0f, peak / 0.026f );
		float approach = 45.0f + 78.0f * severity;
		float back = 0.0f;
		for ( uint32_t step = 1; step < n; ++step )
		{
			uint32_t i = ( start + n - step ) % n;
			back += b3Distance( s[i].pos, s[( i + 1 ) % n].pos );
			if ( sBend( r->kappa[i] ) || back >= approach )
			{
				break;
			}
			side[i] += dir * severity * 0.82f * b3ComputeCosSin( B3_PI * back / approach ).sine;
		}
		for ( uint32_t j = 0; j < 24; ++j )
		{
			uint32_t i = ( end + j ) % n;
			if ( sBend( r->kappa[i] ) )
			{
				break;
			}
			side[i] += dir * severity * 0.45f * b3ComputeCosSin( B3_PI * (float)j / 24.0f ).sine;
		}
	}
	for ( uint32_t i = 0; i < n; ++i )
	{
		float sum = 0.0f;
		for ( int j = -8; j <= 8; ++j )
		{
			int idx = ( (int)i + j + (int)n ) % (int)n;
			sum += ( 9 - abs( j ) ) * side[idx];
		}
		float room = b3MaxFloat( 0.0f, s[i].width * 0.5f - 1.55f );
		r->line[i] = b3ClampFloat( sum / 81.0f, -1.0f, 1.0f ) * room;
	}
}

static float sRamp( float lo, float hi, float x )
{
	float a = b3ClampFloat( ( x - lo ) / ( hi - lo ), 0.0f, 1.0f );
	return a * a * ( 3.0f - 2.0f * a );
}

static float sRampDeriv( float lo, float hi, float x )
{
	if ( x <= lo || x >= hi )
	{
		return 0.0f;
	}
	float inv = 1.0f / ( hi - lo );
	float a = ( x - lo ) * inv;
	return 6.0f * a * ( 1.0f - a ) * inv;
}

// Pure integer-bit deterministic hash in [0, 1) for organic expansion-joint jitter.
static float sHashCell( uint32_t c )
{
	uint32_t h = ( c + 1u ) * 747796405u + 2891336453u;
	h = ( ( h >> ( ( h >> 28u ) + 4u ) ) ^ h ) * 277803737u;
	h = ( h >> 22u ) ^ h;
	return (float)( h & 0x00FFFFFFu ) * ( 1.0f / 16777216.0f );
}

// Wrap integer cycles before Bhaskara trig so large track lengths keep full
// float precision and wrap seamlessly across s = L -> 0.
static b3CosSin sWrapCosSin( float cycles, float phase_rad )
{
	int ic = (int)cycles;
	float frac = cycles - (float)ic;
	return b3ComputeCosSin( 2.0f * B3_PI * frac + phase_rad );
}

// Deterministic C1 world-space off-track turf/gravel undulations (~2.4 m &
// ~6.8 m spatial wavelengths, peak ±21.5 mm) with exact analytical world
// gradients (dh/dx, dh/dz). Used on TRK1 v2 circuits only (grass_fallback != 0).
static void sTurfUndulation( float x, float z, float* out_h, float* out_dx, float* out_dz )
{
	// 4 rotated non-aligned spatial waves (~21.5 mm peak, inside ±16-32 mm):
	//   w0: lambda = 2.40 m (k = 2.617994), dir = ( 0.866025,  0.500000), A = 5.5 mm
	//   w1: lambda = 2.63 m (k = 2.389044), dir = (-0.422618,  0.906308), A = 4.5 mm
	//   w2: lambda = 6.80 m (k = 0.923998), dir = ( 0.587785, -0.809017), A = 6.5 mm
	//   w3: lambda = 7.30 m (k = 0.860710), dir = (-0.939693, -0.342020), A = 5.0 mm
	static const float kx[4] = { 2.267249f, -1.009653f, 0.543112f, -0.808803f };
	static const float kz[4] = { 1.308997f, 2.165209f, -0.747530f, -0.294380f };
	static const float amp[4] = { 0.0055f, 0.0045f, 0.0065f, 0.0050f };
	static const float ph[4] = { 0.37f, 1.91f, 4.13f, 2.67f };

	float h = 0.0f;
	float dx = 0.0f;
	float dz = 0.0f;
	for ( int m = 0; m < 4; ++m )
	{
		b3CosSin cs = b3ComputeCosSin( kx[m] * x + kz[m] * z + ph[m] );
		h += amp[m] * cs.sine;
		float d = amp[m] * cs.cosine;
		dx += d * kx[m];
		dz += d * kz[m];
	}
	*out_h = h;
	*out_dx = dx;
	*out_dz = dz;
}

// Deterministic C1 laser-scanned asphalt micro-topography for TRK1 v2 circuits:
//   1. Multi-harmonic tarmac undulations (3.7 m, 8.3 m, 19.1 m; peak ±5.8 mm)
//   2. Braking-zone washboard corrugations (~1.35 m; peak ±5.4 mm)
//   3. Structural asphalt expansion-joint micro-seams (~42 m spacing; -4.5 mm C2 dip)
// All longitudinal wavelengths snap to integer loop cycles for exact C1 wrap
// continuity across the start/finish line; exact analytical dh/ds and dh/dl
// feed directly into the surface contact normal.
static void sAsphaltMicro( float s, float total_len, float l, float half, float bz, float dbz_ds, float* out_h,
						   float* out_dh_ds, float* out_dh_dl )
{
	// Long wavelengths avoid pinning the 15.17 Hz unsprung wheel-hop resonance
	// at 200 km/h while retaining FIA Grade 1 laser-scanned surface feel.
	static const float lambdas[3] = { 5.9f, 12.3f, 23.7f };
	static const float klats[3] = { 0.72f, 0.43f, 0.21f };
	static const float amps[3] = { 0.0009f, 0.0013f, 0.0018f };
	static const float phases[3] = { 0.51f, 2.17f, 4.03f };

	float h = 0.0f;
	float dh_ds = 0.0f;
	float dh_dl = 0.0f;
	float inv_len = 1.0f / total_len;
	float s_norm = s * inv_len;

	// --- 1. Multi-harmonic asphalt undulations (±5.8 mm max) ---
	// Even-symmetric lateral paving envelope (0.72 + 0.28*cos(k_lat*l)) keeps the
	// starting grid (l = 0) camber-neutral while giving genuine independent L/R
	// tire heights & micro-camber everywhere off centerline on the racing line.
	for ( int m = 0; m < 3; ++m )
	{
		int k = (int)( total_len / lambdas[m] + 0.5f );
		if ( k < 1 )
		{
			k = 1;
		}
		float ks = ( 2.0f * B3_PI * (float)k ) * inv_len;
		b3CosSin cs_s = sWrapCosSin( (float)k * s_norm, phases[m] );
		b3CosSin cs_l = b3ComputeCosSin( klats[m] * l );
		float lat_env = 0.72f + 0.28f * cs_l.cosine;
		float dlat_env = -0.28f * klats[m] * cs_l.sine;
		h += amps[m] * cs_s.sine * lat_env;
		dh_ds += amps[m] * cs_s.cosine * ks * lat_env;
		dh_dl += amps[m] * cs_s.sine * dlat_env;
	}

	// --- 2. Braking-zone washboard corrugations (~1.35 m, ±5.4 mm max) ---
	if ( bz > 1.0e-5f || b3AbsFloat( dbz_ds ) > 1.0e-6f )
	{
		float al = b3AbsFloat( l );
		float sign_l = l >= 0.0f ? 1.0f : -1.0f;
		float lat_lo = 0.65f * half;
		float lat_hi = 0.98f * half;
		float lat_mask = 1.0f - sRamp( lat_lo, lat_hi, al );
		float dlat_mask_dl = -sRampDeriv( lat_lo, lat_hi, al ) * sign_l;
		if ( lat_mask > 0.0f )
		{
			int k_wb = (int)( total_len / 1.35f + 0.5f );
			if ( k_wb < 1 )
			{
				k_wb = 1;
			}
			float ks_wb = ( 2.0f * B3_PI * (float)k_wb ) * inv_len;
			b3CosSin cs1 = sWrapCosSin( (float)k_wb * s_norm, 0.31f );
			float s2 = 2.0f * cs1.sine * cs1.cosine;
			float c2 = cs1.cosine * cs1.cosine - cs1.sine * cs1.sine;
			// Phase shift +0.5 rad on 2nd harmonic: cos(0.5)=0.877583, sin(0.5)=0.479426
			float s2p = s2 * 0.877583f + c2 * 0.479426f;
			float c2p = c2 * 0.877583f - s2 * 0.479426f;

			const float a1 = 0.0038f;
			const float a2 = 0.0006f;
			float wave = a1 * cs1.sine + a2 * s2p;
			float dwave_dphi = a1 * cs1.cosine + 2.0f * a2 * c2p;

			h += bz * lat_mask * wave;
			dh_ds += dbz_ds * lat_mask * wave + bz * lat_mask * dwave_dphi * ks_wb;
			dh_dl += bz * ( dlat_mask_dl * wave );
		}
	}

	// --- 3. Asphalt expansion-joint micro-seams (~42 m spacing, -4.5 mm C2 dip) ---
	{
		int nj = (int)( total_len / 42.0f + 0.5f );
		if ( nj < 1 )
		{
			nj = 1;
		}
		float dj = total_len / (float)nj;
		int cell = (int)( s / dj );
		if ( cell < 0 )
		{
			cell = 0;
		}
		if ( cell >= nj )
		{
			cell = nj - 1;
		}
		float max_jit = b3MinFloat( 4.5f, 0.12f * dj );
		float jit = ( sHashCell( (uint32_t)cell ) - 0.5f ) * 2.0f * max_jit;
		float s_center = ( (float)cell + 0.5f ) * dj + jit;
		float ds = s - s_center;
		const float rj = 0.30f; // compact C2 half-width (FWHM ~0.32 m)
		if ( b3AbsFloat( ds ) < rj )
		{
			float q = ds / rj;
			float t = 1.0f - q * q;
			float bell = t * t * t;
			float dbell_dds = ( -6.0f * q * t * t ) / rj;
			const float depth = -0.0038f;
			h += depth * bell;
			dh_ds += depth * dbell_dds;
		}
	}

	*out_h = h;
	*out_dh_ds = dh_ds;
	*out_dh_dl = dh_dl;
}

// The road's own unevenness: the table of a version 3 track with relief, else the waves above.
static void sMicro( const Road* r, float s, float total_len, float l, float half, float bz, float dbz_ds, float* out_h,
					float* out_dh_ds, float* out_dh_dl )
{
	if ( r->relief != NULL )
	{
		relief_at( r->relief, s, l, out_h, out_dh_ds, out_dh_dl );
		return;
	}
	sAsphaltMicro( s, total_len, l, half, bz, dbz_ds, out_h, out_dh_ds, out_dh_dl );
}

static float sRoadPoolBasin( const RoadQuery* q )
{
	if ( q->kind == ROAD_KIND_GRASS || q->half_width <= 0.0f )
	{
		return 0.0f;
	}
	float pool = sRamp( 0.52f, 0.88f, b3AbsFloat( q->lateral ) / q->half_width );
	if ( pool > 0.0f )
	{
		float x = q->point.x, z = q->point.z;
		float basin = 0.55f * b3ComputeCosSin( x * 0.31f + z * 0.24f ).sine +
					  0.45f * b3ComputeCosSin( z * 0.63f - x * 0.27f ).sine;
		pool *= sRamp( 0.55f, 0.92f, basin );
	}
	return pool;
}

float road_water_depth( const RoadQuery* q, float wetness )
{
	if ( wetness <= 0.0f )
	{
		return 0.0f;
	}
	float w = b3MinFloat( 1.0f, wetness );
	return w * sRoadPoolBasin( q );
}

float road_dry_grip( const RoadQuery* q )
{
	if ( q->kind == ROAD_KIND_GRASS || q->half_width <= 0.0f )
	{
		return 1.0f;
	}
	float edge = b3AbsFloat( q->lateral ) - q->half_width;
	// Smooth 5 cm blends for dry painted white edge and kerb bands.
	float paint = sRamp( -0.28f, -0.18f, edge ) * ( 1.0f - sRamp( -0.07f, 0.03f, edge ) );
	float curb = q->kerb ? sRamp( -0.05f, 0.05f, edge ) * ( 1.0f - sRamp( 1.05f, 1.15f, edge ) ) : 0.0f;
	float paint_curb = b3MinFloat( 1.0f, paint + curb );

	float off_line = b3AbsFloat( q->lateral - q->line );
	// Rubbered-in groove (|lateral - line| < 1.6 m): 1.015f
	float groove = 1.0f - sRamp( 1.1f, 2.0f, off_line );
	// Dirty outer marbles (|lateral - line| > 2.8 m inside track edge): 0.965f
	float inside_edge = 1.0f - sRamp( -0.15f, 0.05f, edge );
	float marbles = sRamp( 2.4f, 3.4f, off_line ) * inside_edge;

	float mu_tarmac = 1.000f + 0.015f * groove - 0.035f * marbles;
	return mu_tarmac + paint_curb * ( 0.935f - mu_tarmac );
}

// Track version 3 with a surface map (surface.c): the driven line alone, as
// two shares 0..1. The paint and the kerb of road_dry_grip are materials of
// the map there and must not be counted a second time.
void road_line_terms( const RoadQuery* q, float* groove, float* marbles )
{
	float edge = b3AbsFloat( q->lateral ) - q->half_width;
	float off_line = b3AbsFloat( q->lateral - q->line );
	*groove = 1.0f - sRamp( 1.1f, 2.0f, off_line );
	*marbles = sRamp( 2.4f, 3.4f, off_line ) * ( 1.0f - sRamp( -0.15f, 0.05f, edge ) );
}

// The same: the share of grip a water film takes on hard ground, which is
// road_wet_grip without its paint and kerb term (the material's wet factor
// carries those).
float road_wet_film( const RoadQuery* q, float speed, float wetness )
{
	if ( wetness <= 0.0f )
	{
		return 0.0f;
	}
	float groove = 1.0f - sRamp( 0.9f, 2.2f, b3AbsFloat( q->lateral - q->line ) );
	float pool = sRoadPoolBasin( q );
	float u = b3ClampFloat( speed / 55.0f, 0.0f, 1.0f );
	float loss = 0.15f + 0.12f * u * u + 0.10f * groove + 0.22f * pool * u * u;
	return b3MinFloat( 0.65f, wetness * loss );
}

// The same on asphalt without a driven line and without pools: the pit lane.
float road_wet_film_open( float speed, float wetness )
{
	if ( wetness <= 0.0f )
	{
		return 0.0f;
	}
	float u = b3ClampFloat( speed / 55.0f, 0.0f, 1.0f );
	return b3MinFloat( 0.65f, wetness * ( 0.15f + 0.12f * u * u ) );
}

float road_wet_grip( const RoadQuery* q, float speed, float wetness )
{
	if ( wetness <= 0.0f )
	{
		return 1.0f;
	}
	if ( q->kind == ROAD_KIND_GRASS || q->half_width <= 0.0f )
	{
		return 1.0f - 0.38f * wetness;
	}
	float edge = b3AbsFloat( q->lateral ) - q->half_width;
	// The 21 cm painted edge and raised kerb have a 5 cm blend to avoid
	// an impulse when only part of a tread crosses the boundary.
	float paint = sRamp( -0.28f, -0.18f, edge ) * ( 1.0f - sRamp( -0.07f, 0.03f, edge ) );
	float curb = q->kerb ? sRamp( -0.05f, 0.05f, edge ) * ( 1.0f - sRamp( 1.05f, 1.15f, edge ) ) : 0.0f;
	float groove = 1.0f - sRamp( 0.9f, 2.2f, b3AbsFloat( q->lateral - q->line ) );
	float pool = sRoadPoolBasin( q );
	float u = b3ClampFloat( speed / 55.0f, 0.0f, 1.0f );
	float loss = 0.15f + 0.12f * u * u + 0.10f * groove +
				 0.21f * b3MinFloat( 1.0f, paint + curb ) + 0.22f * pool * u * u;
	return b3MaxFloat( 0.35f, 1.0f - wetness * loss );
}

static float sSurfaceGripV2( const RoadQuery* q, float speed, float wetness )
{
	float w = b3ClampFloat( wetness, 0.0f, 1.0f );
	float dry_mod = 1.0f + ( 1.0f - w ) * ( road_dry_grip( q ) - 1.0f );
	float wet_mod = ( w > 0.0f ) ? road_wet_grip( q, speed, w ) : 1.0f;
	return dry_mod * wet_mod;
}

void road_envelop_5pt( const Road* r, b3Vec3 origin, b3Vec3 up, b3Vec3 wheel_fwd, b3Vec3 wheel_side,
					   const RoadQuery* center, float speed, float wetness, b3Vec3* out_point, b3Vec3* out_normal,
					   float* out_mu_scale, float* out_water_depth )
{
	(void)origin;
	RoadQuery rq_f, rq_r, rq_l, rq_rr;
	road_query( r, b3MulAdd( center->point, +0.095f, wheel_fwd ), center->seg, &rq_f );
	road_query( r, b3MulAdd( center->point, -0.095f, wheel_fwd ), center->seg, &rq_r );
	road_query( r, b3MulAdd( center->point, +0.115f, wheel_side ), center->seg, &rq_l );
	road_query( r, b3MulAdd( center->point, -0.115f, wheel_side ), center->seg, &rq_rr );

	float dh_f = rq_f.on_road ? b3Dot( b3Sub( rq_f.point, center->point ), up ) : 0.0f;
	float dh_r = rq_r.on_road ? b3Dot( b3Sub( rq_r.point, center->point ), up ) : 0.0f;
	float dh_l = rq_l.on_road ? b3Dot( b3Sub( rq_l.point, center->point ), up ) : 0.0f;
	float dh_rr = rq_rr.on_road ? b3Dot( b3Sub( rq_rr.point, center->point ), up ) : 0.0f;

	// Weighted height relative to center (0.44*0 + 0.16*(f+r) + 0.12*(l+rr))
	// bridged over narrow concave troughs by 0.5*(dh_f + dh_r) - 2.5 mm.
	float dh_env = 0.16f * ( dh_f + dh_r ) + 0.12f * ( dh_l + dh_rr );
	float dh_bridge = 0.5f * ( dh_f + dh_r ) - 0.0025f;
	dh_env = b3MaxFloat( dh_env, dh_bridge );
	*out_point = b3MulAdd( center->point, dh_env, up );

	b3Vec3 nf = rq_f.on_road ? rq_f.normal : center->normal;
	b3Vec3 nr = rq_r.on_road ? rq_r.normal : center->normal;
	b3Vec3 nl = rq_l.on_road ? rq_l.normal : center->normal;
	b3Vec3 nrr = rq_rr.on_road ? rq_rr.normal : center->normal;
	b3Vec3 n_sum = b3MulSV( 0.40f, center->normal );
	n_sum = b3MulAdd( n_sum, 0.15f, nf );
	n_sum = b3MulAdd( n_sum, 0.15f, nr );
	n_sum = b3MulAdd( n_sum, 0.15f, nl );
	n_sum = b3MulAdd( n_sum, 0.15f, nrr );
	*out_normal = b3Normalize( n_sum );

	float mu_c = sSurfaceGripV2( center, speed, wetness );
	float mu_l = rq_l.on_road ? sSurfaceGripV2( &rq_l, speed, wetness ) : mu_c;
	float mu_rr = rq_rr.on_road ? sSurfaceGripV2( &rq_rr, speed, wetness ) : mu_c;
	*out_mu_scale = 0.50f * mu_c + 0.25f * mu_l + 0.25f * mu_rr;

	if ( wetness > 0.0f )
	{
		float wd_c = road_water_depth( center, wetness );
		float wd_l = rq_l.on_road ? road_water_depth( &rq_l, wetness ) : wd_c;
		float wd_rr = rq_rr.on_road ? road_water_depth( &rq_rr, wetness ) : wd_c;
		*out_water_depth = 0.50f * wd_c + 0.25f * wd_l + 0.25f * wd_rr;
	}
	else
	{
		*out_water_depth = 0.0f;
	}
}

int road_load( Road* r, const RoadSample* samples, uint32_t count, int grass_fallback )
{
	r->samples = samples;
	r->count = count;
	r->grass_fallback = grass_fallback;
	r->features = 0u; // sim.c sets these three for a version 3 track
	r->surface = NULL;
	r->state = NULL;
	r->relief = NULL;

	// Off-corridor grass height (docs/ROAD-SURFACE.md §6, shared formula):
	// min over centerline samples of pos.y, minus ROAD_GROUND_DROP. Computed
	// once here; fixed iteration order, plain float compare — deterministic.
	{
		float min_y = samples[0].pos.y;
		for ( uint32_t i = 1; i < count; ++i )
		{
			if ( samples[i].pos.y < min_y )
			{
				min_y = samples[i].pos.y;
			}
		}
		r->ground_y = min_y - ROAD_GROUND_DROP;
	}

	// For v2 circuits (grass_fallback != 0), pack two extra precomputed arrays
	// right behind kappa/line in the same allocation (zero road.h ABI change):
	//   s_cum      = kappa + 2 * count       (count + 1 floats: cumulative arc m, [count] = total L)
	//   brake_zone = kappa + 3 * count + 1   (count floats: smooth braking-zone intensity [0..1])
	size_t alloc_floats = grass_fallback ? ( 4 * (size_t)count + 1 ) : ( 2 * (size_t)count );
	r->kappa = (float*)malloc( sizeof( float ) * alloc_floats );
	float* raw = (float*)malloc( sizeof( float ) * count );
	if ( r->kappa == NULL || raw == NULL )
	{
		free( raw );
		free( r->kappa );
		r->kappa = NULL;
		return -1;
	}

	// Signed horizontal curvature between consecutive tangents — the trackgen
	// formula (t.x * t_next.z − t.z * t_next.x) / spacing, using the ACTUAL
	// per-segment distance instead of the nominal 2.5 m: identical on real
	// arc-length-resampled TRK1 tracks, and correct on test tracks whose
	// samples are not exactly 2.5 m apart (e.g. the uniform-angle flat oval).
	for ( uint32_t i = 0; i < count; ++i )
	{
		uint32_t j = ( i + 1 == count ) ? 0 : i + 1;
		const b3Vec3 t0 = samples[i].tangent;
		const b3Vec3 t1 = samples[j].tangent;
		float dist = b3Distance( samples[i].pos, samples[j].pos );
		if ( dist < 0.001f )
		{
			dist = 0.001f;
		}
		raw[i] = ( t0.x * t1.z - t0.z * t1.x ) / dist;
	}

	// Circular box smoothing, window 15 (±7), mirroring trackgen's convolve.
	const int hw = ROAD_KAPPA_WINDOW / 2;
	const float inv_w = 1.0f / (float)ROAD_KAPPA_WINDOW;
	for ( uint32_t i = 0; i < count; ++i )
	{
		float sum = 0.0f;
		for ( int k = -hw; k <= hw; ++k )
		{
			uint32_t idx = (uint32_t)( ( (int)i + k + (int)count ) % (int)count );
			sum += raw[idx];
		}
		r->kappa[i] = sum * inv_w;
	}

	r->line = r->kappa + count;
	sBuildLine( r, raw );

	if ( grass_fallback )
	{
		float* s_cum = r->kappa + 2 * (size_t)count;
		float* brake_zone = r->kappa + 3 * (size_t)count + 1;

		// Cumulative centerline arc-length (exact loop closure at s_cum[count]).
		s_cum[0] = 0.0f;
		for ( uint32_t i = 0; i < count; ++i )
		{
			uint32_t j = ( i + 1 == count ) ? 0 : i + 1;
			float dist = b3Distance( samples[i].pos, samples[j].pos );
			if ( dist < 0.001f )
			{
				dist = 0.001f;
			}
			s_cum[i + 1] = s_cum[i] + dist;
		}

		// Precompute smooth corner-entry braking-zone intensity [0..1] by
		// looking ahead along station arc-length for rising curvature peaks.
		const uint32_t max_look = count < 40u ? count : 40u;
		for ( uint32_t i = 0; i < count; ++i )
		{
			float k_now = b3AbsFloat( r->kappa[i] );
			float ahead_m = 0.0f;
			float peak_bz = 0.0f;
			uint32_t idx = i;
			for ( uint32_t step = 1; step < max_look && ahead_m < 60.0f; ++step )
			{
				uint32_t next = ( idx + 1 == count ) ? 0 : idx + 1;
				ahead_m += s_cum[idx + 1] - s_cum[idx];
				idx = next;
				float ka = b3AbsFloat( r->kappa[idx] );
				float sev = sRamp( 0.013f, 0.032f, ka );
				if ( sev > 0.0f )
				{
					float w_dist = sRamp( 4.0f, 14.0f, ahead_m ) * ( 1.0f - sRamp( 34.0f, 58.0f, ahead_m ) );
					float rise_gate = sRamp( -0.002f, 0.008f, ka - k_now );
					float bz_cand = sev * w_dist * rise_gate;
					if ( bz_cand > peak_bz )
					{
						peak_bz = bz_cand;
					}
				}
			}
			raw[i] = peak_bz;
		}

		// Circular triangular smoothing (±5 samples) so braking washboard
		// ramps in and out smoothly (C1 envelope).
		for ( uint32_t i = 0; i < count; ++i )
		{
			float sum = 0.0f;
			for ( int k = -5; k <= 5; ++k )
			{
				uint32_t idx = (uint32_t)( ( (int)i + k + (int)count ) % (int)count );
				sum += (float)( 6 - abs( k ) ) * raw[idx];
			}
			brake_zone[i] = b3ClampFloat( sum / 36.0f, 0.0f, 1.0f );
		}
	}

	free( raw );
	return 0;
}

void road_free( Road* r )
{
	free( r->kappa );
	r->kappa = NULL;
	r->line = NULL;
	r->samples = NULL;
	r->count = 0;
}

// ---------------------------------------------------------------------------
// Catmull-Rom evaluation on a closed sample loop
// ---------------------------------------------------------------------------

static float sDistSq( b3Vec3 a, b3Vec3 b )
{
	b3Vec3 d = b3Sub( a, b );
	return b3Dot( d, d );
}

typedef struct CrWeights
{
	float w0, w1, w2, w3;	 // position weights
	float d0, d1, d2, d3;	 // first-derivative weights (d/du)
	float dd0, dd1, dd2, dd3; // second-derivative weights
} CrWeights;

static CrWeights sCrWeights( float u )
{
	float u2 = u * u;
	float u3 = u2 * u;
	CrWeights w;
	w.w0 = 0.5f * ( -u + 2.0f * u2 - u3 );
	w.w1 = 0.5f * ( 2.0f - 5.0f * u2 + 3.0f * u3 );
	w.w2 = 0.5f * ( u + 4.0f * u2 - 3.0f * u3 );
	w.w3 = 0.5f * ( -u2 + u3 );
	w.d0 = 0.5f * ( -1.0f + 4.0f * u - 3.0f * u2 );
	w.d1 = 0.5f * ( -10.0f * u + 9.0f * u2 );
	w.d2 = 0.5f * ( 1.0f + 8.0f * u - 9.0f * u2 );
	w.d3 = 0.5f * ( -2.0f * u + 3.0f * u2 );
	w.dd0 = 0.5f * ( 4.0f - 6.0f * u );
	w.dd1 = 0.5f * ( -10.0f + 18.0f * u );
	w.dd2 = 0.5f * ( 8.0f - 18.0f * u );
	w.dd3 = 0.5f * ( -2.0f + 6.0f * u );
	return w;
}

static b3Vec3 sCrCombine( b3Vec3 p0, b3Vec3 p1, b3Vec3 p2, b3Vec3 p3, float c0, float c1, float c2, float c3 )
{
	b3Vec3 v;
	v.x = c0 * p0.x + c1 * p1.x + c2 * p2.x + c3 * p3.x;
	v.y = c0 * p0.y + c1 * p1.y + c2 * p2.y + c3 * p3.y;
	v.z = c0 * p0.z + c1 * p1.z + c2 * p2.z + c3 * p3.z;
	return v;
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

uint32_t road_nearest_global( const Road* r, b3Vec3 p )
{
	uint32_t best = 0;
	float best_d = sDistSq( p, r->samples[0].pos );
	for ( uint32_t i = 1; i < r->count; ++i )
	{
		float d = sDistSq( p, r->samples[i].pos );
		if ( d < best_d )
		{
			best_d = d;
			best = i;
		}
	}
	return best;
}

// Clamped projection of p onto polyline segment a→b; returns t in [0,1] and
// writes the squared distance to the projected point.
static float sSegProject( b3Vec3 p, b3Vec3 a, b3Vec3 b, float* out_dsq )
{
	b3Vec3 ab = b3Sub( b, a );
	float len2 = b3Dot( ab, ab );
	float t = len2 > 1.0e-8f ? b3Dot( b3Sub( p, a ), ab ) / len2 : 0.0f;
	t = b3ClampFloat( t, 0.0f, 1.0f );
	b3Vec3 q = b3MulAdd( a, t, ab );
	*out_dsq = sDistSq( p, q );
	return t;
}

void road_query( const Road* r, b3Vec3 p, uint32_t hint, RoadQuery* out )
{
	const RoadSample* s = r->samples;
	const uint32_t n = r->count;
	if ( hint >= n )
	{
		hint = 0;
	}

	// --- 1. Nearest sample in a fixed ±6 window around the hint (spec §1;
	// same incremental trick as the lap logic, strict '<' for determinism) ---
	uint32_t best = hint;
	float best_d = sDistSq( p, s[hint].pos );
	for ( int k = -ROAD_SEARCH_WINDOW; k <= ROAD_SEARCH_WINDOW; ++k )
	{
		if ( k == 0 )
		{
			continue;
		}
		uint32_t idx = (uint32_t)( ( (int)hint + k + (int)n ) % (int)n );
		float d = sDistSq( p, s[idx].pos );
		if ( d < best_d )
		{
			best_d = d;
			best = idx;
		}
	}

	// --- 2. Segment choice: project onto the two polyline segments adjacent
	// to the nearest sample, keep the closer one ---
	uint32_t prev = ( best + n - 1 ) % n;
	uint32_t next = ( best + 1 == n ) ? 0 : best + 1;
	float d_prev, d_next;
	float t_prev = sSegProject( p, s[prev].pos, s[best].pos, &d_prev );
	float t_next = sSegProject( p, s[best].pos, s[next].pos, &d_next );

	uint32_t i;   // segment index (between samples i and i+1)
	float u;	  // CR parameter in [0,1] within that segment
	if ( d_prev < d_next )
	{
		i = prev;
		u = t_prev;
	}
	else
	{
		i = best;
		u = t_next;
	}

	// Control points for segment i (closed loop).
	uint32_t i0 = ( i + n - 1 ) % n;
	uint32_t i1 = i;
	uint32_t i2 = ( i + 1 == n ) ? 0 : i + 1;
	uint32_t i3 = ( i2 + 1 == n ) ? 0 : i2 + 1;
	b3Vec3 p0 = s[i0].pos, p1 = s[i1].pos, p2 = s[i2].pos, p3 = s[i3].pos;

	// --- 3. Two fixed Newton steps on f(u) = (c(u)−p)·c'(u) = 0 ---
	for ( int step = 0; step < ROAD_NEWTON_STEPS; ++step )
	{
		CrWeights w = sCrWeights( u );
		b3Vec3 c = sCrCombine( p0, p1, p2, p3, w.w0, w.w1, w.w2, w.w3 );
		b3Vec3 dc = sCrCombine( p0, p1, p2, p3, w.d0, w.d1, w.d2, w.d3 );
		b3Vec3 ddc = sCrCombine( p0, p1, p2, p3, w.dd0, w.dd1, w.dd2, w.dd3 );
		b3Vec3 e = b3Sub( c, p );
		float f = b3Dot( e, dc );
		float fp = b3Dot( dc, dc ) + b3Dot( e, ddc );
		if ( fp > 1.0e-8f )
		{
			u -= f / fp;
		}
		u = b3ClampFloat( u, 0.0f, 1.0f );
	}

	// --- 4. Frames at u: same CR weights, re-orthonormalized (spec §1) ---
	CrWeights w = sCrWeights( u );
	b3Vec3 c = sCrCombine( p0, p1, p2, p3, w.w0, w.w1, w.w2, w.w3 );
	b3Vec3 tan_i = sCrCombine( s[i0].tangent, s[i1].tangent, s[i2].tangent, s[i3].tangent, w.w0, w.w1, w.w2, w.w3 );
	b3Vec3 up_i = sCrCombine( s[i0].up, s[i1].up, s[i2].up, s[i3].up, w.w0, w.w1, w.w2, w.w3 );

	b3Vec3 tangent = b3Normalize( tan_i );
	b3Vec3 up = b3Normalize( b3MulAdd( up_i, -b3Dot( up_i, tangent ), tangent ) );
	b3Vec3 side = b3Cross( up, tangent ); // unit: up ⟂ tangent by construction

	float width = ( 1.0f - u ) * s[i1].width + u * s[i2].width; // linear (spec)
	float half = 0.5f * width;
	float kappa = ( 1.0f - u ) * r->kappa[i1] + u * r->kappa[i2];

	// --- 5. Lateral profile: h(l) and ∂h/∂l (spec §1) ---
	b3Vec3 rel = b3Sub( p, c );
	float l = b3Dot( rel, side );
	float al = b3AbsFloat( l );
	float sign_l = l >= 0.0f ? 1.0f : -1.0f;

	if ( !r->grass_fallback )
	{
		// Legacy v1 path (grass_fallback == 0): bit-identical to pre-micro-topography
		// kernel — archived v1 replays and determinism hashes depend on exact bits.
		float h, dh;
		if ( al <= half )
		{
			// Crown: h = −crown_m · (2l/width)², 25 mm center-to-edge cross-fall.
			float ratio = l / half;
			h = -ROAD_CROWN_M * ratio * ratio;
			dh = -2.0f * ROAD_CROWN_M * l / ( half * half );
		}
		else
		{
			// Shoulder ramp: linear drop from the road edge to −1.2 m at
			// width/2 + 8 — matches the mesh ribbon (trackgen rows are a straight
			// line from edge height to edge − SHOULDER_DROP over SHOULDER_W).
			float over = al - half;
			h = -ROAD_SHOULDER_DROP * ( over / ROAD_SHOULDER_W );
			dh = -( ROAD_SHOULDER_DROP / ROAD_SHOULDER_W ) * sign_l;

			if ( over <= ROAD_KERB_WIDTH && b3AbsFloat( kappa ) > ROAD_KERB_KAPPA )
			{
				// Kerb band: smooth sinusoidal rumble replacing the mesh teeth
				// (tires only). h = 0.02·(0.5 + 0.5·sin(2π·s/1.25)) with
				// s = (i + u)·2.5 m; 2.5/1.25 = 2 exactly, so the phase reduces
				// to 4π·u (b3ComputeCosSin unwinds the angle internally).
				b3CosSin cs = b3ComputeCosSin( 2.0f * B3_PI * 2.0f * u );
				h = ROAD_KERB_HEIGHT * ( 0.5f + 0.5f * cs.sine );
				dh = 0.0f; // laterally flat band, like the mesh strip
			}
		}

		out->point = b3MulAdd( b3MulAdd( c, l, side ), h, up );
		out->normal = b3Normalize( b3MulAdd( up, -dh, side ) );
		out->on_road = al <= half + ROAD_SHOULDER_W;
		out->kind = ROAD_KIND_ASPHALT;
	}
	else if ( al <= half + ROAD_SHOULDER_W )
	{
		// TRK1 v2 corridor (grass_fallback != 0): C1 laser-scanned asphalt
		// micro-topography, braking-zone washboard, expansion-joint seams,
		// crisp 0.42 m asymmetric sawtooth kerbs, and bumpy grass shoulders.
		const float* s_cum = r->kappa + 2 * (size_t)n;
		const float* brake_zone = r->kappa + 3 * (size_t)n + 1;
		float total_len = s_cum[n];
		float s0 = s_cum[i1];
		float seg_len = s_cum[i1 + 1] - s0;
		float s_pos = s0 + u * seg_len;
		float bz = ( 1.0f - u ) * brake_zone[i1] + u * brake_zone[i2];
		float dbz_ds = ( brake_zone[i2] - brake_zone[i1] ) / seg_len;

		// Exact Implicit Function Theorem metric factor ds_pos / ds_world at lateral
		// offset l along the Catmull-Rom ribbon: accounts for both curve metric
		// 1/(1 + kappa*l) and spline-vs-chord speed so analytical normals match
		// finite-difference surface gradients on tight curved kerbs too.
		float ds_per_world = 1.0f;
		{
			b3Vec3 dc = sCrCombine( p0, p1, p2, p3, w.d0, w.d1, w.d2, w.d3 );
			b3Vec3 ddc = sCrCombine( p0, p1, p2, p3, w.dd0, w.dd1, w.dd2, w.dd3 );
			b3Vec3 c_minus_p = b3MulSV( -l, side );
			float fp = b3Dot( dc, dc ) + b3Dot( c_minus_p, ddc );
			float num = seg_len * b3Dot( dc, tangent );
			if ( fp > 1.0e-5f && num > 1.0e-5f )
			{
				ds_per_world = b3ClampFloat( num / fp, 0.25f, 4.0f );
			}
		}

		float h = 0.0f;
		float dh_dl = 0.0f;
		float dh_ds = 0.0f;

		if ( al <= half )
		{
			// Parabolic crown + laser-scanned micro-undulations + washboard + seams.
			float ratio = l / half;
			float h_micro, dm_ds, dm_dl;
			sMicro( r, s_pos, total_len, l, half, bz, dbz_ds, &h_micro, &dm_ds, &dm_dl );
			h = -ROAD_CROWN_M * ratio * ratio + h_micro;
			dh_dl = -2.0f * ROAD_CROWN_M * l / ( half * half ) + dm_dl;
			dh_ds = dm_ds * ds_per_world;
		}
		else
		{
			float over = al - half;
			float shoulder_slope = -( ROAD_SHOULDER_DROP - ROAD_CROWN_M ) / ROAD_SHOULDER_W;
			float h_sh = -ROAD_CROWN_M + shoulder_slope * over;
			float dh_sh_dl = shoulder_slope * sign_l;
			float dh_sh_ds = 0.0f;

			// Carry asphalt micro-relief smoothly across the white line (fades out over 1.2 m).
			if ( over < 1.2f )
			{
				float f_asp = 1.0f - sRamp( 0.0f, 1.2f, over );
				float df_asp_dl = -sRampDeriv( 0.0f, 1.2f, over ) * sign_l;
				float h_micro, dm_ds, dm_dl;
				sMicro( r, s_pos, total_len, l, half, bz, dbz_ds, &h_micro, &dm_ds, &dm_dl );
				h_sh += f_asp * h_micro;
				dh_sh_dl += df_asp_dl * h_micro + f_asp * dm_dl;
				dh_sh_ds += f_asp * dm_ds * ds_per_world;
			}

			// Bumpy off-asphalt grass/gravel verge undulations ramped in from over = 0.20..1.35 m.
			if ( over > 0.20f )
			{
				float f_turf = sRamp( 0.20f, 1.35f, over );
				float df_turf_dl = sRampDeriv( 0.20f, 1.35f, over ) * sign_l;
				b3Vec3 base_pt = b3MulAdd( c, l, side );
				float h_turf, dtx, dtz;
				sTurfUndulation( base_pt.x, base_pt.z, &h_turf, &dtx, &dtz );
				float dt_ds = dtx * tangent.x + dtz * tangent.z;
				float dt_dl = dtx * side.x + dtz * side.z;
				h_sh += f_turf * h_turf;
				dh_sh_dl += df_turf_dl * h_turf + f_turf * dt_dl;
				dh_sh_ds += f_turf * dt_ds;
			}

			h = h_sh;
			dh_dl = dh_sh_dl;
			dh_ds = dh_sh_ds;

			float ak = b3AbsFloat( kappa );
			if ( over <= ROAD_KERB_WIDTH && ak > ROAD_KERB_KAPPA )
			{
				// Crisp C1 asymmetric sawtooth kerb (~0.42 m tooth pitch,
				// 20 mm sawtooth + 8 mm raised outer shoulder lip -> ~24-28 mm peak)
				// with smooth entry/exit curvature taper and chamfered bevels.
				float k_blend = sRamp( ROAD_KERB_KAPPA, ROAD_KERB_KAPPA + 0.003f, ak );
				float dk_ds = ( r->kappa[i2] - r->kappa[i1] ) / seg_len;
				float dk_blend_ds =
					sRampDeriv( ROAD_KERB_KAPPA, ROAD_KERB_KAPPA + 0.003f, ak ) * ( kappa >= 0.0f ? dk_ds : -dk_ds );

				int k_kb = (int)( total_len / 0.42f + 0.5f );
				if ( k_kb < 1 )
				{
					k_kb = 1;
				}
				float ks_kb = ( 2.0f * B3_PI * (float)k_kb ) / total_len;
				b3CosSin cs1 = sWrapCosSin( (float)k_kb * ( s_pos / total_len ), 0.0f );
				float s2 = 2.0f * cs1.sine * cs1.cosine;
				float c2 = cs1.cosine * cs1.cosine - cs1.sine * cs1.sine;
				// Asymmetric sawtooth: gentle rise, 2.54x steeper drop-off, range [~0.01, ~0.99]
				float saw = 0.50f + 0.46f * cs1.sine - 0.10f * s2;
				float dsaw_dphi = 0.46f * cs1.cosine - 0.20f * c2;
				float dsaw_dl = 0.0f, dsaw_ds = dsaw_dphi * ks_kb * ds_per_world;
				if ( r->relief != NULL )
				{
					float dw_dl, dw_ds, smooth = relief_smooth( r->relief, i1, i2, u, l >= 0.0f, over, seg_len, ds_per_world, sign_l, &dw_dl, &dw_ds );
					dsaw_dl = dw_dl * ( 0.5f - saw );
					dsaw_ds = ( 1.0f - smooth ) * dsaw_ds + dw_ds * ( 0.5f - saw );
					saw += smooth * ( 0.5f - saw );
				}

				float f_in = sRamp( 0.0f, 0.16f, over );
				float df_in = sRampDeriv( 0.0f, 0.16f, over ) * sign_l;
				float f_out = 1.0f - sRamp( 0.86f, ROAD_KERB_WIDTH, over );
				float df_out = -sRampDeriv( 0.86f, ROAD_KERB_WIDTH, over ) * sign_l;
				float f_lip = sRamp( 0.12f, 0.78f, over );
				float df_lip = sRampDeriv( 0.12f, 0.78f, over ) * sign_l;

				float lift = ROAD_CROWN_M + 0.008f * f_lip + 0.020f * saw;
				float deck_h = -ROAD_CROWN_M + f_in * lift;
				float ddeck_dl = df_in * lift + f_in * ( 0.008f * df_lip );
				float ddeck_ds = f_in * 0.020f * dsaw_dphi * ks_kb * ds_per_world;
				if ( r->relief != NULL )
				{
					ddeck_dl += f_in * 0.020f * dsaw_dl;
					ddeck_ds = f_in * 0.020f * dsaw_ds;
				}

				float h_kb = h_sh + f_out * ( deck_h - h_sh );
				float dkb_dl = dh_sh_dl + df_out * ( deck_h - h_sh ) + f_out * ( ddeck_dl - dh_sh_dl );
				float dkb_ds = dh_sh_ds + f_out * ( ddeck_ds - dh_sh_ds );

				h = h_sh + k_blend * ( h_kb - h_sh );
				dh_dl = dh_sh_dl + k_blend * ( dkb_dl - dh_sh_dl );
				dh_ds = dh_sh_ds + k_blend * ( dkb_ds - dh_sh_ds ) + dk_blend_ds * ds_per_world * ( h_kb - h_sh );
			}
			if ( r->relief != NULL && over <= ROAD_KERB_WIDTH )
			{
				// A living road: what tells the kinds of kerb apart.
				relief_kerb( r->relief, i1, i2, u, l >= 0.0f, over, s_pos, seg_len, ds_per_world, sign_l, &h, &dh_dl, &dh_ds );
			}
		}

		out->point = b3MulAdd( b3MulAdd( c, l, side ), h, up );
		// Exact surface normal: dh_ds is already in world meters via ds_per_world.
		out->normal = b3Normalize( b3MulAdd( b3MulAdd( up, -dh_dl, side ), -dh_ds, tangent ) );
		out->on_road = 1;
		out->kind = ROAD_KIND_ASPHALT;
	}
	else
	{
		// Off-corridor fallback (TRK1 v2 tracks): bumpy C1 turf/gravel ground
		// undulations (±21.5 mm, ~2.4 m & ~6.8 m wavelengths) with exact normal
		// perturbation so all 4 corners jostle independently off-track.
		float h_turf, dtx, dtz;
		sTurfUndulation( p.x, p.z, &h_turf, &dtx, &dtz );
		out->point = ( b3Vec3 ){ p.x, r->ground_y + h_turf, p.z };
		out->normal = b3Normalize( ( b3Vec3 ){ -dtx, 1.0f, -dtz } );
		out->on_road = 0;
		out->kind = ROAD_KIND_GRASS;
	}
	out->half_width = half;
	out->kerb = b3AbsFloat( kappa ) > ROAD_KERB_KAPPA;
	out->line = ( 1.0f - u ) * r->line[i1] + u * r->line[i2];
	out->lateral = l;
	out->seg = i;
	if ( r->relief != NULL )
	{
		out->over = al - half;
		out->ground = ( b3Vec3 ){ 0.0f, 1.0f, 0.0f };
		if ( out->kind == ROAD_KIND_ASPHALT )
		{
			// Along the road the point beside the centreline moves with the
			// centreline and with the turn of the road's own cross-section: a
			// bank that grows lifts the outer lane while the centre stays level.
			b3Vec3 dc = sCrCombine( p0, p1, p2, p3, w.d0, w.d1, w.d2, w.d3 );
			b3Vec3 dt = sCrCombine( s[i0].tangent, s[i1].tangent, s[i2].tangent, s[i3].tangent, w.d0, w.d1, w.d2, w.d3 );
			b3Vec3 du = sCrCombine( s[i0].up, s[i1].up, s[i2].up, s[i3].up, w.d0, w.d1, w.d2, w.d3 );
			b3Vec3 turn = b3Add( b3Cross( du, tangent ), b3Cross( up, dt ) );
			float slope = al <= half ? -2.0f * ROAD_CROWN_M * l / ( half * half )
									 : -sign_l * ( ROAD_SHOULDER_DROP - ROAD_CROWN_M ) / ROAD_SHOULDER_W;
			out->ground = b3Normalize( b3Cross( b3MulAdd( dc, l, turn ), b3MulAdd( side, slope, up ) ) );
		}
	}
}
