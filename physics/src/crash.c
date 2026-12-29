// crash.c — crush contacts, breakable posts, foam boards and MOVABLE objects.
// See crash.h for the split between this file and Box3D, docs/SOFTBODY.md
// "Phase 3" for the numbers.
//
// Determinism: plain float math, sqrtf and Box3D's own trigonometry; fixed
// iteration order (props, then world colliders by registration index).

#include "crash.h"

#include <math.h> // sqrtf only
#include <stdlib.h>
#include <string.h>

// Car hull half extents: the collision box of vehicle.c.
static const float kCarHalf[3] = { 0.95f, 0.55f, 2.20f };
#define SIM_CAR_RADIUS 2.60f // reach of the hull in plan while it is upright
#define SIM_CAR_REACH_Y 2.45f // and vertically at any attitude
#define SIM_NEAR_MARGIN 10.0f

#define SIM_G 9.81f

// Emit a car impact from this closing speed on (sparks, sound, light dents).
#define SIM_EMIT_SPEED 2.2f
#define SIM_CLIMB_SPEED 1.5f // m/s, the most a thing under the floor lifts the car

// ---------------------------------------------------------------------------
// Colliders
// ---------------------------------------------------------------------------

static void sSetYawAxes( SimColliderRuntime* e )
{
	e->axis[0] = ( b3Vec3 ){ e->cos_yaw, 0.0f, -e->sin_yaw };
	e->axis[1] = ( b3Vec3 ){ 0.0f, 1.0f, 0.0f };
	e->axis[2] = ( b3Vec3 ){ e->sin_yaw, 0.0f, e->cos_yaw };
}

static b3Quat sYawQuat( float yaw )
{
	b3CosSin cs = b3ComputeCosSin( 0.5f * yaw );
	return ( b3Quat ){ { 0.0f, cs.sine, 0.0f }, cs.cosine };
}

void crash_init_collider( SimColliderRuntime* e )
{
	b3CosSin cs = b3ComputeCosSin( e->yaw );
	e->cos_yaw = cs.cosine;
	e->sin_yaw = cs.sine;
	sSetYawAxes( e );
	e->radius_xz = sqrtf( e->half.x * e->half.x + e->half.z * e->half.z );
	e->is_frangible = ( e->kind == SIM_COLLIDER_FOAM_BOARD || e->kind == SIM_COLLIDER_FLEX_BOLLARD ) ? 1u : 0u;
	e->is_breakable = ( e->kind == SIM_COLLIDER_BREAKABLE_POST || e->kind == SIM_COLLIDER_FLOODLIGHT_MAST ) ? 1u : 0u;
	if ( e->is_breakable )
	{
		int post = e->kind == SIM_COLLIDER_BREAKABLE_POST;
		e->break_speed = e->break_speed > 0.0f ? e->break_speed : ( post ? 9.0f : 26.0f );
		e->mass = e->mass > 0.0f ? e->mass : ( post ? 65.0f : 420.0f );
	}
	if ( e->kind == SIM_COLLIDER_MOVABLE )
	{
		e->mass = b3ClampFloat( e->mass > 0.0f ? e->mass : 200.0f, 2.0f, 60000.0f );
		e->break_speed = e->break_speed > 0.0f ? e->break_speed : 2.0f;
	}
}

static uint32_t sObjectCount( const CrashWorld* c )
{
	return c->prop_count + c->col_count;
}

static SimColliderRuntime* sObject( CrashWorld* c, uint32_t i )
{
	return i < c->prop_count ? &c->props[i] : &c->cols[i - c->prop_count];
}

static void sColliderSurface( uint16_t kind, uint16_t material, float* friction, float* restitution )
{
	switch ( kind )
	{
		case SIM_COLLIDER_TIRE_STACK:
			*friction = 0.95f, *restitution = 0.04f;
			return;
		case SIM_COLLIDER_ARMCO_RAIL:
			*friction = 0.42f, *restitution = 0.08f;
			return;
		case SIM_COLLIDER_CONCRETE_WALL:
			*friction = 0.78f, *restitution = 0.05f;
			return;
		case SIM_COLLIDER_TREE_TRUNK:
			*friction = 0.72f, *restitution = 0.06f;
			return;
		case SIM_COLLIDER_BOULDER:
			*friction = 0.80f, *restitution = 0.06f;
			return;
		case SIM_COLLIDER_BREAKABLE_POST:
			*friction = 0.55f, *restitution = 0.07f;
			return;
		case SIM_COLLIDER_FLOODLIGHT_MAST:
			*friction = 0.48f, *restitution = 0.08f;
			return;
		default:
			break;
	}
	switch ( material )
	{
		case SIM_MAT_STEEL:
			*friction = 0.42f, *restitution = 0.05f;
			return;
		case SIM_MAT_CONCRETE:
			*friction = 0.70f, *restitution = 0.02f;
			return;
		case SIM_MAT_RUBBER:
			*friction = 0.90f, *restitution = 0.08f;
			return;
		default:
			*friction = 0.55f, *restitution = 0.05f;
			return;
	}
}

// ---------------------------------------------------------------------------
// Box geometry
// ---------------------------------------------------------------------------

static float sBoxReach( const b3Vec3 u[3], const float e[3], b3Vec3 axis )
{
	return e[0] * b3AbsFloat( b3Dot( u[0], axis ) ) + e[1] * b3AbsFloat( b3Dot( u[1], axis ) ) +
		   e[2] * b3AbsFloat( b3Dot( u[2], axis ) );
}

// 15-axis separating axis test, boolean only.
static int sBoxOverlap( b3Vec3 cA, const b3Vec3 uA[3], const float eA[3], b3Vec3 cB, const b3Vec3 uB[3],
						const float eB[3] )
{
	b3Vec3 d = b3Sub( cB, cA );
	float t[3], R[3][3], Q[3][3];
	for ( int i = 0; i < 3; ++i )
	{
		t[i] = b3Dot( d, uA[i] );
		for ( int j = 0; j < 3; ++j )
		{
			R[i][j] = b3Dot( uA[i], uB[j] );
			Q[i][j] = b3AbsFloat( R[i][j] ) + 1.0e-5f;
		}
	}
	for ( int i = 0; i < 3; ++i )
	{
		if ( b3AbsFloat( t[i] ) > eA[i] + eB[0] * Q[i][0] + eB[1] * Q[i][1] + eB[2] * Q[i][2] )
		{
			return 0;
		}
	}
	for ( int j = 0; j < 3; ++j )
	{
		float s = t[0] * R[0][j] + t[1] * R[1][j] + t[2] * R[2][j];
		if ( b3AbsFloat( s ) > eB[j] + eA[0] * Q[0][j] + eA[1] * Q[1][j] + eA[2] * Q[2][j] )
		{
			return 0;
		}
	}
	for ( int i = 0; i < 3; ++i )
	{
		int i1 = ( i + 1 ) % 3, i2 = ( i + 2 ) % 3;
		for ( int j = 0; j < 3; ++j )
		{
			int j1 = ( j + 1 ) % 3, j2 = ( j + 2 ) % 3;
			float ra = eA[i1] * Q[i2][j] + eA[i2] * Q[i1][j];
			float rb = eB[j1] * Q[i][j2] + eB[j2] * Q[i][j1];
			if ( b3AbsFloat( t[i2] * R[i1][j] - t[i1] * R[i2][j] ) > ra + rb )
			{
				return 0;
			}
		}
	}
	return 1;
}

static int sClipPoly( const b3Vec3* in, int n, b3Vec3* out, b3Vec3 plane_pt, b3Vec3 plane_n )
{
	int m = 0;
	for ( int i = 0; i < n; ++i )
	{
		b3Vec3 a = in[i], b = in[( i + 1 ) % n];
		float da = b3Dot( b3Sub( a, plane_pt ), plane_n );
		float db = b3Dot( b3Sub( b, plane_pt ), plane_n );
		if ( da <= 0.0f && m < 16 )
		{
			out[m++] = a;
		}
		if ( ( da <= 0.0f ) != ( db <= 0.0f ) && m < 16 )
		{
			out[m++] = b3MulAdd( a, da / ( da - db ), b3Sub( b, a ) );
		}
	}
	return m;
}

// Centre of the overlap on a reference face: the incident face of the other box
// clipped to it. `n` points out of the reference box. `width` is how much of
// the face it covers sideways, for sharing the load between wall segments.
static b3Vec3 sFaceContactPoint( b3Vec3 cR, const b3Vec3 uR[3], const float eR[3], int axis, b3Vec3 n, b3Vec3 cI,
								 const b3Vec3 uI[3], const float eI[3], float* width )
{
	*width = 0.05f;
	int k = 0;
	float best = -1.0f, sign = 1.0f;
	for ( int i = 0; i < 3; ++i )
	{
		float d = b3Dot( uI[i], n );
		if ( b3AbsFloat( d ) > best )
		{
			best = b3AbsFloat( d );
			k = i;
			sign = d >= 0.0f ? -1.0f : 1.0f;
		}
	}
	int k1 = ( k + 1 ) % 3, k2 = ( k + 2 ) % 3;
	b3Vec3 f = b3MulAdd( cI, sign * eI[k], uI[k] );
	b3Vec3 s1 = b3MulSV( eI[k1], uI[k1] ), s2 = b3MulSV( eI[k2], uI[k2] );
	b3Vec3 p[16], q[16];
	p[0] = b3Sub( b3Sub( f, s1 ), s2 );
	p[1] = b3Sub( b3Add( f, s1 ), s2 );
	p[2] = b3Add( b3Add( f, s1 ), s2 );
	p[3] = b3Add( b3Sub( f, s1 ), s2 );
	int m = 4;
	for ( int i = 0; i < 3 && m > 0; ++i )
	{
		if ( i == axis )
		{
			continue;
		}
		m = sClipPoly( p, m, q, b3MulAdd( cR, eR[i], uR[i] ), uR[i] );
		if ( m > 0 )
		{
			m = sClipPoly( q, m, p, b3MulAdd( cR, -eR[i], uR[i] ), b3Neg( uR[i] ) );
		}
	}
	if ( m > 0 )
	{
		int below = sClipPoly( p, m, q, b3MulAdd( cR, eR[axis], n ), n );
		const b3Vec3* src = below > 0 ? q : p;
		int cnt = below > 0 ? below : m;
		b3Vec3 side = b3AbsFloat( n.y ) < 0.7f ? ( b3Vec3 ){ -n.z, 0.0f, n.x } : uR[( axis + 1 ) % 3];
		float lo = 1.0e30f, hi = -1.0e30f;
		b3Vec3 sum = b3Vec3_zero;
		for ( int i = 0; i < cnt; ++i )
		{
			sum = b3Add( sum, src[i] );
			float s = b3Dot( src[i], side );
			lo = b3MinFloat( lo, s );
			hi = b3MaxFloat( hi, s );
		}
		*width += hi - lo;
		return b3MulSV( 1.0f / (float)cnt, sum );
	}
	// The faces miss each other (an edge or corner leads): the incident corner
	// nearest the reference box, clamped into it.
	b3Vec3 r = b3Sub( f, cR );
	b3Vec3 o = cR;
	for ( int i = 0; i < 3; ++i )
	{
		o = b3MulAdd( o, b3ClampFloat( b3Dot( r, uR[i] ), -eR[i], eR[i] ), uR[i] );
	}
	return o;
}

// ---------------------------------------------------------------------------
// Box3D bodies for solid objects: only where a loose object can reach them
// ---------------------------------------------------------------------------

static Movable* sMovableOf( CrashWorld* c, const SimColliderRuntime* e )
{
	return e->movable != 0u ? &c->movables[e->movable - 1u] : NULL;
}

static void sDropBody( SimColliderRuntime* e )
{
	if ( e->has_body )
	{
		b3DestroyBody( e->body );
		e->body = b3_nullBodyId;
		e->has_body = 0u;
	}
}

static void sMakeBody( CrashWorld* c, SimColliderRuntime* e, int dynamic )
{
	sDropBody( e );
	c->dirty = 1u;

	const Movable* m = sMovableOf( c, e );
	b3BodyDef def = b3DefaultBodyDef();
	def.type = dynamic ? b3_dynamicBody : b3_staticBody;
	def.position = e->pos;
	def.rotation = m != NULL ? m->quat : sYawQuat( e->yaw );
	def.enableSleep = false;
	def.name = "object";
	if ( dynamic )
	{
		def.linearDamping = 0.05f;
		def.angularDamping = 0.35f;
	}
	e->body = b3CreateBody( c->world, &def );
	e->has_body = 1u;

	b3ShapeDef shape = b3DefaultShapeDef();
	sColliderSurface( e->kind, e->material, &shape.baseMaterial.friction, &shape.baseMaterial.restitution );
	shape.filter.categoryBits = SIM_CAT_SOLID;
	shape.filter.maskBits = SIM_CAT_SOLID | SIM_CAT_MESH;
	shape.density = 1.0f; // replaced below
	if ( dynamic && e->mass < 500.0f )
	{
		shape.baseMaterial.friction = 0.80f; // corners dig into grass and gravel
	}

	b3Vec3 h = e->half;
	if ( m != NULL && ( dynamic || m->state != SIM_MOVABLE_HOME ) )
	{
		// A few centimetres of play, so a panel does not jam between its
		// neighbours and a truck parked against a tent does not shiver.
		h.x -= b3MinFloat( 0.04f, 0.05f * h.x );
		h.y -= b3MinFloat( 0.02f, 0.03f * h.y );
		h.z -= b3MinFloat( 0.04f, 0.05f * h.z );
	}
	b3BoxHull box = b3MakeBoxHull( h.x, h.y, h.z );
	b3CreateHullShape( e->body, &shape, &box.base );

	if ( dynamic )
	{
		// Vehicles and kitchens carry their weight low; a wall panel does not.
		int bulky = e->mass >= 700.0f && h.x > 0.6f && h.z > 0.6f;
		float cy = bulky ? -0.22f * h.y : 0.0f;
		float k = e->mass / 3.0f;
		b3MassData md;
		md.mass = e->mass;
		md.center = ( b3Vec3 ){ 0.0f, cy, 0.0f };
		md.inertia = ( b3Matrix3 ){
			.cx = { k * ( h.y * h.y + h.z * h.z ), 0.0f, 0.0f },
			.cy = { 0.0f, k * ( h.x * h.x + h.z * h.z ), 0.0f },
			.cz = { 0.0f, 0.0f, k * ( h.x * h.x + h.y * h.y ) },
		};
		b3Body_SetMassData( e->body, md );
	}
}

// ---------------------------------------------------------------------------
// MOVABLE objects
// ---------------------------------------------------------------------------

static void sRecordPose( CrashWorld* c, Movable* m )
{
	const SimColliderRuntime* e = &c->cols[m->col];
	SimMovedObject* r = &c->moved[m->record];
	r->id = e->id;
	r->flags = ( m->state == SIM_MOVABLE_AWAKE ? SIM_MOVED_AWAKE : 0u ) | ( m->just_moved ? SIM_MOVED_JUST : 0u );
	r->pos[0] = e->pos.x;
	r->pos[1] = e->pos.y;
	r->pos[2] = e->pos.z;
	r->quat[0] = m->quat.v.x;
	r->quat[1] = m->quat.v.y;
	r->quat[2] = m->quat.v.z;
	r->quat[3] = m->quat.s;
	r->vel[0] = m->vel.x;
	r->vel[1] = m->vel.y;
	r->vel[2] = m->vel.z;
}

static void sReadPose( CrashWorld* c, Movable* m )
{
	SimColliderRuntime* e = &c->cols[m->col];
	b3WorldTransform xf = b3Body_GetTransform( e->body );
	e->pos = xf.p;
	m->quat = xf.q;
	e->axis[0] = b3RotateVector( xf.q, ( b3Vec3 ){ 1.0f, 0.0f, 0.0f } );
	e->axis[1] = b3RotateVector( xf.q, ( b3Vec3 ){ 0.0f, 1.0f, 0.0f } );
	e->axis[2] = b3RotateVector( xf.q, ( b3Vec3 ){ 0.0f, 0.0f, 1.0f } );
	m->vel = b3Body_GetLinearVelocity( e->body );
}

// Freeze an awake object where it lies. `forced` = it may still be in the air.
static void sSettle( CrashWorld* c, uint32_t slot, int forced )
{
	Movable* m = &c->movables[c->awake[slot]];
	SimColliderRuntime* e = &c->cols[m->col];
	sReadPose( c, m );
	if ( forced )
	{
		b3QueryFilter f = b3DefaultQueryFilter();
		f.categoryBits = SIM_CAT_SOLID;
		f.maskBits = SIM_CAT_MESH;
		const float eh[3] = { e->half.x, e->half.y, e->half.z };
		float low = sBoxReach( e->axis, eh, ( b3Vec3 ){ 0.0f, 1.0f, 0.0f } );
		b3RayResult hit = b3World_CastRayClosest( c->world, e->pos, ( b3Vec3 ){ 0.0f, -80.0f, 0.0f }, f );
		float gap = hit.hit ? e->pos.y - hit.point.y - low : 0.0f;
		if ( gap > 0.0f )
		{
			e->pos.y -= gap;
		}
	}
	m->state = SIM_MOVABLE_REST;
	m->vel = b3Vec3_zero;
	e->is_awake = 0u;
	sMakeBody( c, e, 0 );
	sRecordPose( c, m );

	c->awake_count--;
	for ( uint32_t i = slot; i < c->awake_count; ++i )
	{
		c->awake[i] = c->awake[i + 1u];
	}
	for ( uint32_t i = 0; i < c->awake_count; ++i )
	{
		c->movables[c->awake[i]].scan_valid = 0u;
	}
	c->near_valid = 0u;
}

// Closing speed that knocks it loose. Once off its feet it only has friction.
static float sLooseSpeed( const CrashWorld* c, const SimColliderRuntime* e )
{
	const Movable* m = &c->movables[e->movable - 1u];
	return m->state == SIM_MOVABLE_HOME ? e->break_speed
										: b3MinFloat( e->break_speed, b3MaxFloat( 0.8f, 0.3f * e->break_speed ) );
}

static void sRelease( CrashWorld* c, SimColliderRuntime* e )
{
	Movable* m = &c->movables[e->movable - 1u];
	if ( c->awake_count == SIM_MAX_AWAKE )
	{
		sSettle( c, 0u, 1 );
	}
	if ( m->state == SIM_MOVABLE_HOME )
	{
		m->record = c->moved_count++;
	}
	m->state = SIM_MOVABLE_AWAKE;
	m->just_moved = 1u;
	m->awake_ticks = 0u;
	m->slow_ticks = 0u;
	m->scan_valid = 0u;
	m->vel = b3Vec3_zero;
	e->broken = 1u;
	e->is_awake = 1u;
	e->radius_xz = sqrtf( e->half.x * e->half.x + e->half.y * e->half.y + e->half.z * e->half.z );
	sMakeBody( c, e, 1 );
	c->awake[c->awake_count++] = (uint16_t)( e->movable - 1u );
	c->near_valid = 0u;
	sRecordPose( c, m );
}

// Leaning on something that has nowhere to go must not wake it forever: after a
// few tries on the same spot it takes a real push.
static int sYieldsToLean( Movable* m, const SimColliderRuntime* e, float v_n )
{
	b3Vec3 d = b3Sub( e->pos, m->lean_pos );
	m->leans = b3Dot( d, d ) < 0.02f * 0.02f ? m->leans + 1u : 0u;
	m->lean_pos = e->pos;
	return m->leans < 4u || v_n > 0.05f;
}

static void sEmit( SimImpactSink* sink, const SimColliderRuntime* e, b3Vec3 world, b3Vec3 local, b3Vec3 normal,
				   float speed, float impulse, uint32_t flags )
{
	if ( *sink->count >= sink->capacity )
	{
		return;
	}
	SimImpactEvent* dst = &sink->events[( *sink->count )++];
	dst->world_pos[0] = world.x;
	dst->world_pos[1] = world.y;
	dst->world_pos[2] = world.z;
	dst->local_pos[0] = local.x;
	dst->local_pos[1] = local.y;
	dst->local_pos[2] = local.z;
	dst->world_normal[0] = normal.x;
	dst->world_normal[1] = normal.y;
	dst->world_normal[2] = normal.z;
	dst->approach_speed = speed;
	dst->impulse = impulse;
	dst->collider_id = e->id;
	dst->collider_kind = e->kind;
	dst->material = e->material;
	dst->flags = flags;
}

// Give every solid object a loose one could reach soon a static body, and
// remember what it could knock over.
static void sScanNeighbours( CrashWorld* c, Movable* m )
{
	const SimColliderRuntime* e = &c->cols[m->col];
	float reach = e->radius_xz + 12.0f;
	m->scan_pos = e->pos;
	m->scan_valid = 1u;
	m->nb_count = 0u;
	uint32_t n = sObjectCount( c );
	for ( uint32_t i = 0; i < n; ++i )
	{
		SimColliderRuntime* o = sObject( c, i );
		float dx = o->pos.x - e->pos.x, dz = o->pos.z - e->pos.z;
		float r = reach + o->radius_xz;
		if ( dx * dx + dz * dz >= r * r || o == e || o->is_awake )
		{
			continue;
		}
		if ( ( o->is_frangible || o->is_breakable ) && o->broken )
		{
			continue;
		}
		if ( !o->is_frangible && !o->has_body )
		{
			sMakeBody( c, o, 0 );
		}
		if ( ( o->is_frangible || o->is_breakable || o->movable != 0u ) && m->nb_count < SIM_MAX_NEIGHBOURS )
		{
			m->nb[m->nb_count++] = (uint16_t)i;
		}
	}
}

// Drag, settling and the chain reaction of one loose object, before the step.
static void sDriveAwake( CrashWorld* c, Movable* m, SimImpactSink* sink )
{
	SimColliderRuntime* e = &c->cols[m->col];
	m->awake_ticks++;
	float speed = b3Length( m->vel );

	if ( ( m->awake_ticks & 7u ) == 1u )
	{
		// Air drag of the box at this speed, plus a bleed that grows with time so
		// that nothing rocks or rolls forever.
		float area = b3MinFloat( e->half.x * e->half.y, e->half.z * e->half.y ) * 4.0f;
		float drag = 0.6f * area / e->mass * speed;
		float t = (float)m->awake_ticks * SIM_DT;
		float bleed = t > 1.5f ? b3MinFloat( 3.0f, 0.6f * ( t - 1.5f ) ) : 0.0f;
		b3Body_SetLinearDamping( e->body, b3MinFloat( 4.0f, 0.05f + drag + bleed ) );
		b3Body_SetAngularDamping( e->body, 0.35f + 0.5f * drag + 2.0f * bleed );
	}

	b3Vec3 moved = b3Sub( e->pos, m->scan_pos );
	if ( !m->scan_valid || moved.x * moved.x + moved.z * moved.z > 64.0f )
	{
		sScanNeighbours( c, m );
	}
	if ( speed < 0.6f )
	{
		return;
	}

	// Compare like with like: break speeds are written for the car's mass.
	float weight = sqrtf( e->mass / b3Body_GetMass( c->vehicle->chassis ) );
	float grow = 0.05f + speed * SIM_DT;
	const float he[3] = { e->half.x + grow, e->half.y + 0.02f, e->half.z + grow };
	for ( uint32_t k = 0; k < m->nb_count; ++k )
	{
		SimColliderRuntime* o = sObject( c, m->nb[k] );
		b3Vec3 d = b3Sub( o->pos, e->pos );
		float r = e->radius_xz + o->radius_xz + grow;
		if ( d.x * d.x + d.z * d.z >= r * r || o->is_awake || ( o->broken && o->movable == 0u ) )
		{
			continue;
		}
		const float ho[3] = { o->half.x, o->half.y, o->half.z };
		if ( !sBoxOverlap( e->pos, e->axis, he, o->pos, o->axis, ho ) )
		{
			continue;
		}
		float dl = b3Length( d );
		float toward = dl > 1.0e-3f ? b3Dot( m->vel, d ) / dl : speed;
		float need = o->movable != 0u ? sLooseSpeed( c, o ) : ( o->is_breakable ? o->break_speed : 0.0f );
		if ( toward < 0.4f || toward * b3MaxFloat( weight, o->is_frangible ? 1.0f : 0.0f ) < need )
		{
			continue;
		}
		b3Vec3 dir = b3MulSV( 1.0f / speed, m->vel );
		int first = !o->broken;
		if ( o->movable != 0u )
		{
			sRelease( c, o );
			if ( m->state != SIM_MOVABLE_AWAKE )
			{
				return; // it was the oldest of 32 and has just been settled
			}
		}
		else
		{
			o->broken = 1u;
			sDropBody( o );
		}
		if ( first )
		{
			sEmit( sink, o, o->pos, b3Vec3_zero, b3Neg( dir ), toward, e->mass * toward,
				   SIM_IMPACT_REMOTE | SIM_IMPACT_BROKEN );
		}
	}
}

static void sFinishAwake( CrashWorld* c )
{
	for ( uint32_t i = 0; i < c->awake_count; )
	{
		Movable* m = &c->movables[c->awake[i]];
		SimColliderRuntime* e = &c->cols[m->col];
		sReadPose( c, m );
		b3Vec3 w = b3Body_GetAngularVelocity( e->body );
		int slow = b3Dot( m->vel, m->vel ) < 0.20f * 0.20f && b3Dot( w, w ) < 0.25f * 0.25f;
		m->slow_ticks = slow ? m->slow_ticks + 1u : ( m->slow_ticks > 2u ? m->slow_ticks - 2u : 0u );
		sRecordPose( c, m );
		if ( m->slow_ticks >= 48u )
		{
			sSettle( c, i, 0 );
		}
		else if ( m->awake_ticks > 4800u || e->pos.y < c->floor_y - 3.0f )
		{
			sSettle( c, i, 1 );
		}
		else
		{
			++i;
		}
	}
}

// ---------------------------------------------------------------------------
// The car side
// ---------------------------------------------------------------------------

typedef struct CarNow
{
	b3BodyId body;
	b3Vec3 pos;
	b3Vec3 axis[3];
	b3Vec3 com; // world
	b3Vec3 local_com;
	b3Vec3 v, w; // velocity this tick would end with if nothing touched the car
	b3Matrix3 inv_i;
	float mass, inv_m;
} CarNow;

static b3Vec3 sCarVelocityAt( const CarNow* car, b3Vec3 p )
{
	return b3Add( car->v, b3Cross( car->w, b3Sub( p, car->com ) ) );
}

static void sPushCarAt( CarNow* car, b3Vec3 impulse, b3Vec3 p )
{
	b3Body_ApplyLinearImpulse( car->body, impulse, p, true );
	car->v = b3MulAdd( car->v, car->inv_m, impulse );
	car->w = b3Add( car->w, b3MulMV( car->inv_i, b3Cross( b3Sub( p, car->com ), impulse ) ) );
}

static float sInvMassAlong( b3Matrix3 inv_i, float inv_m, b3Vec3 r, b3Vec3 n )
{
	return inv_m + b3Dot( b3Cross( b3MulMV( inv_i, b3Cross( r, n ) ), r ), n );
}

// How the object gives way before the car has to: `depth` metres at about
// `force` newtons.
static void sObjectCrush( const SimColliderRuntime* e, float v_hit, float* depth, float* force )
{
	switch ( e->kind )
	{
		case SIM_COLLIDER_TIRE_STACK:
			// Tyres fold and the stack slides back. Nearly its whole thickness.
			*depth = b3ClampFloat( 1.5f * b3MinFloat( e->half.x, e->half.z ), 0.30f, 1.40f );
			*force = 330000.0f;
			return;
		case SIM_COLLIDER_ARMCO_RAIL:
			*depth = e->deform_max + 0.008f * b3MinFloat( v_hit, 60.0f );
			*force = 400000.0f;
			return;
		case SIM_COLLIDER_CONCRETE_WALL:
			*depth = 0.02f + e->deform_max;
			*force = 900000.0f;
			return;
		case SIM_COLLIDER_TREE_TRUNK:
			*depth = 0.10f;
			*force = 450000.0f;
			return;
		case SIM_COLLIDER_BOULDER:
			*depth = 0.04f;
			*force = 700000.0f;
			return;
		default:
			break;
	}
	*depth = b3ClampFloat( e->deform_max, 0.03f, 1.5f );
	switch ( e->material )
	{
		case SIM_MAT_CONCRETE:
		case SIM_MAT_ROCK:
			*force = 700000.0f;
			return;
		case SIM_MAT_STEEL:
			*force = 260000.0f;
			return;
		case SIM_MAT_WOOD:
			*force = 170000.0f;
			return;
		default:
			*force = 90000.0f;
			return;
	}
}

// The most force (N) the crushing car and object can put up at this depth and
// closing speed. The car's own part is written as the g load of a square hit.
static float sCrushForce( const CarNow* car, const SimColliderRuntime* e, b3Vec3 local_n, float depth, float v_n,
						  float v_hit, float engaged )
{
	float obj_depth, obj_force;
	sObjectCrush( e, v_hit, &obj_depth, &obj_force );

	float ax = b3AbsFloat( local_n.x ), ay = b3AbsFloat( local_n.y ), az = b3AbsFloat( local_n.z );
	float a0, a1, av, solid; // g, g per m, g per m/s, depth where the hard parts meet
	if ( ay > ax && ay > az )
	{
		a0 = 26.0f, a1 = 160.0f, av = 1.7f, solid = 0.25f; // floor or halo
	}
	else if ( az >= ax )
	{
		a0 = 22.0f, a1 = 62.0f, av = 1.95f, solid = local_n.z < 0.0f ? 1.15f : 0.80f; // nose, gearbox
	}
	else
	{
		a0 = 26.0f, a1 = 95.0f, av = 1.7f, solid = 0.45f; // sidepod
	}
	float own = b3MaxFloat( 0.0f, depth - obj_depth );
	float over = b3MaxFloat( 0.0f, own - solid );
	float g = a0 + a1 * own + av * b3MaxFloat( 0.0f, v_n ) + 320.0f * over * over;
	// A corner or an edge has less structure behind it than the full face.
	float f_car = car->mass * SIM_G * b3MinFloat( g, 900.0f ) * ( 0.50f + 0.50f * engaged );

	if ( depth >= obj_depth )
	{
		return f_car;
	}
	float x = depth / obj_depth;
	float shape = e->kind == SIM_COLLIDER_TIRE_STACK ? 0.30f + 1.10f * x : 0.70f + 0.45f * x;
	float rate = e->kind == SIM_COLLIDER_TIRE_STACK ? 4200.0f : 3200.0f;
	return b3MinFloat( f_car, obj_force * shape + rate * b3MaxFloat( 0.0f, v_n ) );
}

static CrushContact* sFindContact( CrashWorld* c, const SimColliderRuntime* e )
{
	for ( uint32_t i = 0; i < SIM_MAX_CRUSH; ++i )
	{
		if ( c->contacts[i].col == e )
		{
			return &c->contacts[i];
		}
	}
	return NULL;
}

// Is this end of a barrier segment closed off by the next segment? Then it is
// not a face the car can hit.
static int sFaceCovered( CrashWorld* c, const SimColliderRuntime* e, int axis, float sign )
{
	float h = axis == 0 ? e->half.x : e->half.z;
	b3Vec3 p = b3MulAdd( e->pos, sign * ( h + 0.30f ), e->axis[axis] );
	for ( uint32_t i = 0; i < c->near_count; ++i )
	{
		const SimColliderRuntime* o = sObject( c, c->near[i] );
		if ( o == e || o->is_awake || ( o->broken && o->movable == 0u ) )
		{
			continue;
		}
		b3Vec3 d = b3Sub( p, o->pos );
		if ( b3AbsFloat( b3Dot( d, o->axis[0] ) ) < o->half.x + 0.12f &&
			 b3AbsFloat( b3Dot( d, o->axis[2] ) ) < o->half.z + 0.12f && b3AbsFloat( d.y ) < o->half.y + 0.25f )
		{
			return 1;
		}
	}
	return 0;
}

static b3Vec3 sContactNormal( const CarNow* car, const SimColliderRuntime* e, const CrushContact* k )
{
	return b3MulSV( k->sign, k->on_car ? car->axis[k->axis] : e->axis[k->axis] );
}

// The ends of a barrier segment that its neighbours close off, as normals.
static int sClosedEnds( CrashWorld* c, const CarNow* car, const SimColliderRuntime* e, b3Vec3 out[2] )
{
	int count = 0;
	if ( e->is_awake || e->axis[1].y < 0.95f || e->kind == SIM_COLLIDER_TREE_TRUNK || e->kind == SIM_COLLIDER_BOULDER )
	{
		return 0;
	}
	b3Vec3 d = b3Sub( car->pos, e->pos );
	for ( int a = 0; a < 3; a += 2 )
	{
		float sign = b3Dot( d, e->axis[a] ) >= 0.0f ? 1.0f : -1.0f;
		if ( sFaceCovered( c, e, a, sign ) )
		{
			out[count++] = b3MulSV( sign, e->axis[a] );
		}
	}
	return count;
}

typedef struct FaceTry
{
	b3Vec3 n;
	float overlap;
	int usable;
} FaceTry;

// Face i of the pair: 0..2 the object's axes, 3..5 the car's.
static FaceTry sTryFace( const CarNow* car, const SimColliderRuntime* e, int i, const b3Vec3* closed, int closed_count,
						 CrushContact* out )
{
	const float he[3] = { e->half.x, e->half.y, e->half.z };
	b3Vec3 axis = i >= 3 ? car->axis[i - 3] : e->axis[i];
	float proj = b3Dot( b3Sub( car->pos, e->pos ), axis );
	float sign = proj >= 0.0f ? 1.0f : -1.0f;
	FaceTry t;
	t.n = b3MulSV( sign, axis );
	t.overlap = sBoxReach( car->axis, kCarHalf, axis ) + sBoxReach( e->axis, he, axis ) - b3AbsFloat( proj );
	// A top or a bottom counts only when the car is really on it or under it.
	t.usable = b3AbsFloat( t.n.y ) < 0.7f || t.overlap < 0.35f;
	for ( int j = 0; j < closed_count; ++j )
	{
		t.usable &= b3Dot( t.n, closed[j] ) <= 0.25f;
	}
	out->on_car = i >= 3;
	out->axis = (uint8_t)( i % 3 );
	out->sign = sign;
	return t;
}

// A bent panel can carry the nose past the undented line before the next
// panel touches the car. At that join, keep the side the car entered from.
// Restrict this to a shared end and a side strike. A separate parallel rail,
// a landing on top or a free end must still pick its own face.
static void sJoinedRailFace( CrashWorld* c, const CarNow* car, const SimColliderRuntime* e, CrushContact* k )
{
	if ( e->kind != SIM_COLLIDER_ARMCO_RAIL || e->movable )
	{
		return;
	}
	int side = e->half.x < e->half.z ? 0 : 2;
	b3Vec3 normal = sContactNormal( car, e, k );
	if ( b3AbsFloat( normal.y ) > 0.5f || b3AbsFloat( b3Dot( normal, e->axis[side] ) ) < 0.5f )
	{
		return;
	}
	b3Vec3 along = e->axis[2 - side];
	float len = side == 0 ? e->half.z : e->half.x;
	float at = b3Dot( b3Sub( car->pos, e->pos ), along );
	b3Vec3 joint = b3MulAdd( e->pos, at < 0.0f ? -len : len, along );
	for ( uint32_t j = 0; j < SIM_MAX_CRUSH; ++j )
	{
		const CrushContact* o = &c->contacts[j];
		const SimColliderRuntime* other = o->col;
		if ( !other || other->kind != e->kind || other->movable || o->on_car || o->axis == 1 )
		{
			continue;
		}
		int os = other->half.x < other->half.z ? 0 : 2;
		if ( o->axis != os )
		{
			continue;
		}
		float align = b3Dot( other->axis[os], e->axis[side] );
		b3Vec3 d = b3Sub( joint, other->pos );
		float end = b3AbsFloat( b3Dot( d, other->axis[2 - os] ) );
		float h = os == 0 ? other->half.z : other->half.x;
		if ( b3AbsFloat( align ) > 0.92f && b3AbsFloat( end - h ) < 0.45f &&
			 b3AbsFloat( b3Dot( d, other->axis[os] ) ) < 0.40f && b3AbsFloat( d.y ) < other->half.y + e->half.y )
		{
			k->on_car = 0u;
			k->axis = (uint8_t)side;
			k->sign = align < 0.0f ? -o->sign : o->sign;
			return;
		}
	}
}

// Pick the face the car came in through: the one it crossed last. Overlap alone
// would choose the side of a rail the nose has already pushed half a metre in.
static void sPickFace( CrashWorld* c, const CarNow* car, const SimColliderRuntime* e, b3Vec3 v_obj, CrushContact* k )
{
	b3Vec3 closed[2];
	int closed_count = sClosedEnds( c, car, e, closed );
	float best = 1.0e30f, fallback = 1.0e30f;
	CrushContact pick = *k, spare = *k;
	for ( int i = 0; i < 6; ++i )
	{
		CrushContact at = *k;
		FaceTry t = sTryFace( car, e, i, closed, closed_count, &at );
		if ( t.overlap < fallback )
		{
			fallback = t.overlap;
			spare = at;
		}
		if ( !t.usable )
		{
			continue;
		}
		// The hull corner that leads along -n.
		b3Vec3 p = car->pos;
		for ( int j = 0; j < 3; ++j )
		{
			p = b3MulAdd( p, b3Dot( car->axis[j], t.n ) >= 0.0f ? -kCarHalf[j] : kCarHalf[j], car->axis[j] );
		}
		float closing = -b3Dot( b3Sub( sCarVelocityAt( car, p ), v_obj ), t.n );
		// A lip lower than the ride height slips under the floor.
		float since = t.n.y > 0.7f && t.overlap < 0.09f ? 0.0f : t.overlap / b3MaxFloat( closing, 0.5f );
		if ( since < best )
		{
			best = since;
			pick = at;
		}
	}
	*k = best < 1.0e30f ? pick : spare;
	sJoinedRailFace( c, car, e, k );
}

void crash_push_car( CrashWorld* c, b3Vec3 impulse, b3Vec3 local, float peak_g )
{
	float dv = b3Length( impulse ) / b3Body_GetMass( c->vehicle->chassis );
	float per_tick = peak_g * SIM_G * SIM_DT;
	uint32_t ticks = 1u;
	while ( (float)ticks * per_tick < dv && ticks < 24u )
	{
		++ticks;
	}
	CrushPulse* slot = NULL;
	for ( uint32_t i = 0; i < SIM_MAX_PULSES && slot == NULL; ++i )
	{
		slot = c->pulses[i].ticks == 0u ? &c->pulses[i] : NULL;
	}
	if ( slot == NULL )
	{
		b3Body_ApplyLinearImpulse( c->vehicle->chassis, impulse, b3Body_GetWorldPoint( c->vehicle->chassis, local ), true );
		return;
	}
	slot->impulse = b3MulSV( 1.0f / (float)ticks, impulse );
	slot->local = local;
	slot->ticks = ticks;
}

float crash_pending_push( const CrashWorld* c, b3Vec3 n )
{
	float sum = 0.0f;
	for ( uint32_t i = 0; i < SIM_MAX_PULSES; ++i )
	{
		const CrushPulse* p = &c->pulses[i];
		sum += (float)p->ticks * b3MaxFloat( 0.0f, b3Dot( p->impulse, n ) );
	}
	return sum;
}

// Where a push along n acts. A level push works at the height of the centre of
// mass above the ground, whichever way the car leans: a nose that has dropped
// off a bank must not let the wall trip the car over it.
static b3Vec3 sPushPoint( const CarNow* car, b3Vec3 local, b3Vec3 n )
{
	b3Vec3 p = b3Body_GetWorldPoint( car->body, local );
	if ( b3AbsFloat( n.y ) < 0.5f )
	{
		p.y = car->com.y + b3ClampFloat( local.y - car->local_com.y, -0.12f, 0.12f );
	}
	return p;
}

static void sRunPulses( CrashWorld* c, CarNow* car )
{
	for ( uint32_t i = 0; i < SIM_MAX_PULSES; ++i )
	{
		CrushPulse* p = &c->pulses[i];
		if ( p->ticks > 0u )
		{
			p->ticks--;
			sPushCarAt( car, p->impulse, sPushPoint( car, p->local, b3Normalize( p->impulse ) ) );
		}
	}
}

// One contact of the current tick between finding it and solving it.
typedef struct CarHit
{
	SimColliderRuntime* e;
	CrushContact* k;
	b3Vec3 n;	  // out of the object, into the car
	b3Vec3 at;	  // centre of the overlap, world
	b3Vec3 local; // the same on the car
	b3Vec3 lever; // where the force acts, chassis-local
	float depth;
	float width;
	uint8_t fresh;
} CarHit;

static int sFindHit( CrashWorld* c, const CarNow* car, SimColliderRuntime* e, CarHit* out )
{
	float dx = e->pos.x - car->pos.x, dz = e->pos.z - car->pos.z, dy = e->pos.y - car->pos.y;
	float r = SIM_CAR_RADIUS + e->radius_xz;
	float ry = SIM_CAR_REACH_Y + ( e->movable != 0u ? e->radius_xz + e->half.y : e->half.y );
	if ( dx * dx + dz * dz >= r * r || b3AbsFloat( dy ) >= ry )
	{
		return 0;
	}
	const float he[3] = { e->half.x, e->half.y, e->half.z };
	if ( !sBoxOverlap( car->pos, car->axis, kCarHalf, e->pos, e->axis, he ) )
	{
		return 0;
	}

	CrushContact* k = sFindContact( c, e );
	int fresh = k == NULL;
	if ( fresh )
	{
		k = sFindContact( c, NULL );
		if ( k == NULL )
		{
			return 0; // 24 contacts already hold the car
		}
		memset( k, 0, sizeof( *k ) );
		sPickFace( c, car, e, e->is_awake ? b3Body_GetLinearVelocity( e->body ) : b3Vec3_zero, k );
		k->col = e;
	}
	k->touched = 1u;

	b3Vec3 d = b3Sub( car->pos, e->pos );
	b3Vec3 n = sContactNormal( car, e, k );
	float depth = sBoxReach( car->axis, kCarHalf, n ) + sBoxReach( e->axis, he, n ) - b3Dot( d, n );

	if ( !fresh && depth > 1.2f )
	{
		// Sliding round a tree or a rolling truck can turn the held face into the
		// wrong one. Take the shallowest face then, with no push for the change.
		b3Vec3 closed[2];
		int closed_count = sClosedEnds( c, car, e, closed );
		float shallow = depth;
		CrushContact alt = *k;
		for ( int i = 0; i < 6; ++i )
		{
			CrushContact at = *k;
			FaceTry t = sTryFace( car, e, i, closed, closed_count, &at );
			if ( t.usable && t.overlap < shallow )
			{
				shallow = t.overlap;
				alt = at;
			}
		}
		if ( depth > 2.0f * shallow + 1.2f )
		{
			*k = alt;
			k->rebounded = 1u;
			n = sContactNormal( car, e, k );
			depth = shallow;
			k->set = depth;
		}
	}

	out->e = e;
	out->k = k;
	out->n = n;
	out->depth = depth;
	out->fresh = (uint8_t)fresh;
	out->at = k->on_car ? sFaceContactPoint( car->pos, car->axis, kCarHalf, k->axis, b3Neg( n ), e->pos, e->axis, he,
											 &out->width )
						: sFaceContactPoint( e->pos, e->axis, he, k->axis, n, car->pos, car->axis, kCarHalf,
											 &out->width );
	b3Vec3 local = b3Body_GetLocalPoint( car->body, out->at );
	local.x = b3ClampFloat( local.x, -kCarHalf[0], kCarHalf[0] );
	local.y = b3ClampFloat( local.y, -kCarHalf[1], kCarHalf[1] );
	local.z = b3ClampFloat( local.z, -kCarHalf[2], kCarHalf[2] );
	out->local = local;

	// The crushed structure meets a wall over its whole height, so a level hit
	// works at the height of the centre of mass (see sHoldLevel).
	out->lever = local;
	if ( b3AbsFloat( n.y ) < 0.5f )
	{
		out->lever.y = car->local_com.y;
	}
	return 1;
}

// The patch of bodywork pressed against the object is about half a metre high
// and resists tipping over it. It lets the tail kick up a little in a hard hit.
static void sHoldLevel( CarNow* car, b3Vec3 n, float j, float v_hit )
{
	if ( b3AbsFloat( n.y ) > 0.5f )
	{
		return;
	}
	b3Vec3 a = b3Normalize( ( b3Vec3 ){ -n.z, 0.0f, n.x } ); // turning about +a lifts the far side
	float inv = b3Dot( b3MulMV( car->inv_i, a ), a );
	float kick = b3MinFloat( 0.022f * v_hit, 1.1f );
	float want = ( kick - b3Dot( car->w, a ) ) / inv;
	b3Vec3 turn = b3MulSV( b3ClampFloat( want, -0.22f * j, 0.22f * j ), a );
	b3Body_ApplyAngularImpulse( car->body, turn, true );
	car->w = b3Add( car->w, b3MulMV( car->inv_i, turn ) );
}

// `share` is the part of the remaining work this contact takes: two segments of
// one wall carry the car together instead of doubling the wall.
static float sSolveHit( CrashWorld* c, CarNow* car, const CarHit* h, float share, float used, SimImpactSink* sink )
{
	SimColliderRuntime* e = h->e;
	CrushContact* k = h->k;
	b3Vec3 n = h->n;
	float depth = h->depth;
	b3Vec3 p = sPushPoint( car, h->lever, n );
	b3Vec3 local_n = b3Body_GetLocalVector( car->body, n );

	b3Vec3 v_obj = e->is_awake ? b3Body_GetWorldPointVelocity( e->body, h->at ) : b3Vec3_zero;
	b3Vec3 v_rel = b3Sub( sCarVelocityAt( car, p ), v_obj );
	float v_n = -b3Dot( v_rel, n ); // closing > 0

	float inv_car = sInvMassAlong( car->inv_i, car->inv_m, b3Sub( p, car->com ), n );
	float engaged = b3ClampFloat( car->inv_m / inv_car, 0.2f, 1.0f );

	// --- what happens to the object ---
	uint32_t flags = 0u;
	int first_knock = 0;
	if ( e->is_breakable && v_n >= e->break_speed )
	{
		// It shears at the foot. The car keeps the share of its speed that is left
		// after bringing the pole up to speed, over the length of its nose.
		e->broken = 1u;
		sDropBody( e );
		k->col = NULL;
		float keep = car->mass / ( car->mass + 1.4f * e->mass );
		float cn = -b3Dot( car->v, n );
		b3Vec3 vt = b3MulAdd( car->v, cn, n );
		b3Vec3 j = b3MulAdd( b3MulSV( car->mass * ( 1.0f - keep ) * b3MaxFloat( 0.0f, cn ), n ),
							 -car->mass * 0.25f * ( 1.0f - keep ), vt );
		crash_push_car( c, j, h->lever, 32.0f + 0.9f * v_n );
		float part = sqrtf( 1.4f * e->mass / ( 1.4f * e->mass + car->mass ) );
		flags = vehicle_charge_impact( c->vehicle, v_n * part, h->local, local_n, e->kind, e->material ) | SIM_IMPACT_BROKEN | SIM_IMPACT_DEFORMED;
		sEmit( sink, e, h->at, h->local, n, v_n, b3Length( j ), flags );
		return 0.0f;
	}
	if ( e->movable != 0u && !e->is_awake && v_n >= sLooseSpeed( c, e ) )
	{
		first_knock = !e->broken;
		sRelease( c, e );
	}

	float inv_obj = 0.0f;
	b3Matrix3 obj_inv_i = { 0 };
	b3Vec3 obj_com = e->pos;
	if ( e->is_awake )
	{
		obj_inv_i = b3Body_GetWorldInverseRotationalInertia( e->body );
		obj_com = b3Body_GetWorldCenter( e->body );
		inv_obj = sInvMassAlong( obj_inv_i, 1.0f / e->mass, b3Sub( h->at, obj_com ), n );
	}
	float m_eff = 1.0f / ( inv_car + inv_obj );

	// --- start of a crush: event and damage ---
	if ( h->fresh )
	{
		// The next segment of a rail that is already bent back this far: carry on.
		for ( uint32_t i = 0; i < SIM_MAX_CRUSH; ++i )
		{
			const CrushContact* o = &c->contacts[i];
			if ( o->col != NULL && o != k && b3Dot( sContactNormal( car, o->col, o ), n ) > 0.85f )
			{
				k->set = b3MaxFloat( k->set, b3MinFloat( depth, o->set ) );
			}
		}
	}
	if ( h->fresh || ( k->rebounded && v_n > b3MaxFloat( SIM_EMIT_SPEED, 0.25f * k->v_hit ) && depth > k->set ) )
	{
		k->v_hit = b3MaxFloat( v_n, 0.0f );
		k->rebounded = 0u;
		if ( v_n >= SIM_EMIT_SPEED || first_knock )
		{
			float part = e->is_awake ? sqrtf( e->mass / ( e->mass + car->mass ) ) : 1.0f;
			// A corner takes less of the energy than a square hit, and scraping
			// along at speed costs something even when the angle is small.
			float square = v_n * ( 0.65f + 0.35f * sqrtf( engaged ) );
			float scrape = 0.12f * b3MinFloat( 60.0f, b3Length( b3MulAdd( v_rel, v_n, n ) ) );
			float v_eq = part * sqrtf( square * square + scrape * scrape );
			flags = vehicle_charge_impact( c->vehicle, v_eq, h->local, local_n, e->kind, e->material );
			flags |= e->deform_max > 0.0f || e->kind == SIM_COLLIDER_TIRE_STACK ? SIM_IMPACT_DEFORMED : 0u;
			flags |= first_knock ? SIM_IMPACT_BROKEN : 0u;
			sEmit( sink, e, h->at, h->local, n, v_n, m_eff * v_n, flags );
		}
	}

	// --- the crush itself ---
	float friction, bounce;
	sColliderSurface( e->kind, e->material, &friction, &bounce );
	float spring = 0.0f;
	if ( !k->rebounded && k->v_hit > 2.0f )
	{
		if ( e->is_awake )
		{
			// Light things are flung ahead of the car, a truck is not.
			spring = b3MinFloat( 0.12f * k->v_hit, 5.0f ) * b3ClampFloat( ( 500.0f - e->mass ) / 400.0f, 0.0f, 1.0f );
		}
		else
		{
			int tyre = e->kind == SIM_COLLIDER_TIRE_STACK;
			float ratio = tyre ? 0.12f : ( e->kind == SIM_COLLIDER_ARMCO_RAIL ? 0.09f : 0.05f );
			spring = b3MinFloat( ratio * k->v_hit, tyre ? 3.0f : 2.2f );
		}
	}
	// The structure springs back until the hull is no deeper in the object than
	// the dent one can see, so a wreck never stays parked inside a wall.
	float buried = depth - ( 0.40f + 0.6f * e->deform_max );
	if ( k->rebounded && buried > 0.0f && !e->is_awake )
	{
		float out = m_eff * ( v_n + b3MinFloat( 1.6f, 4.0f * buried ) );
		out = share * b3ClampFloat( out, 0.0f, 3.0f * SIM_G * SIM_DT * car->mass );
		if ( v_n < 1.6f )
		{
			sPushCarAt( car, b3MulSV( out, n ), p );
			return out;
		}
	}
	if ( depth + v_n * SIM_DT < k->set && v_n > 0.0f )
	{
		return 0.0f; // rolling back into its own dent
	}
	float bias = b3MinFloat( 0.15f * b3MaxFloat( 0.0f, depth - k->set ) / SIM_DT, 0.6f );
	float want = m_eff * ( v_n + spring + bias );
	if ( want <= 0.0f || v_n <= -spring )
	{
		k->rebounded = v_n < 0.0f ? 1u : k->rebounded;
		return 0.0f;
	}
	float cap = b3MaxFloat( 0.0f, sCrushForce( car, e, local_n, depth, v_n, k->v_hit, engaged ) * SIM_DT - used );
	float j = share * b3MinFloat( want, cap );
	// A slow push may overcome static friction before the normal impact
	// threshold. Use the fixed support only to decide whether it yields.
	// Once it does, use BOTH masses at the contact, just as on a hard hit.
	if ( e->movable != 0u && e->mass < 1000.0f && !e->is_awake && v_n < 1.0f && b3AbsFloat( n.y ) < 0.5f &&
		 j > 0.9f * SIM_G * SIM_DT * e->mass && sYieldsToLean( &c->movables[e->movable - 1u], e, v_n ) )
	{
		int first = !e->broken;
		sRelease( c, e );
		obj_inv_i = b3Body_GetWorldInverseRotationalInertia( e->body );
		obj_com = b3Body_GetWorldCenter( e->body );
		inv_obj = sInvMassAlong( obj_inv_i, 1.0f / e->mass, b3Sub( h->at, obj_com ), n );
		// No stored rebound or position correction to launch a newly freed object.
		want = b3MaxFloat( 0.0f, v_n ) / ( inv_car + inv_obj );
		j = share * b3MinFloat( want, cap );
		if ( first )
		{
			sEmit( sink, e, h->at, h->local, n, b3MaxFloat( v_n, 0.0f ), j, SIM_IMPACT_BROKEN );
		}
	}
	if ( want > cap )
	{
		k->set = b3MaxFloat( k->set, depth ); // still folding
	}
	else
	{
		k->rebounded = 1u;
		k->set = b3MaxFloat( k->set, depth - 0.004f );
	}
	if ( j <= 0.0f )
	{
		return 0.0f;
	}

	// A car that comes over a rail with its nose up is not on a ramp: what lies
	// under the floor folds. It carries the car but hardly lifts it, and it cannot
	// hold it either: the scrape costs a few g until something stands in the way.
	float mu = sqrtf( 0.5f * friction );
	float drag = mu * j;
	if ( n.y > 0.5f )
	{
		drag = b3MinFloat( drag, share * 8.0f * SIM_G * SIM_DT * car->mass );
		j = b3MinFloat( j, b3MaxFloat( 0.0f, ( SIM_CLIMB_SPEED - car->v.y ) * car->mass / n.y ) );
	}

	b3Vec3 total = b3MulSV( j, n );
	b3Vec3 v_t = b3MulAdd( v_rel, v_n, n );
	if ( b3AbsFloat( n.y ) < 0.5f )
	{
		v_t.y *= 0.1f; // folding bodywork does not climb what it folds against
	}
	float speed_t = b3Length( v_t );
	if ( speed_t > 0.02f )
	{
		b3Vec3 t = b3MulSV( 1.0f / speed_t, v_t );
		float inv_t = sInvMassAlong( car->inv_i, car->inv_m, b3Sub( p, car->com ), t );
		if ( e->is_awake )
		{
			inv_t += sInvMassAlong( obj_inv_i, 1.0f / e->mass, b3Sub( h->at, obj_com ), t );
		}
		total = b3MulAdd( total, -b3MinFloat( drag, 0.7f * speed_t / inv_t ), t );
	}
	sPushCarAt( car, total, p );
	sHoldLevel( car, n, j, k->v_hit );

	if ( e->is_awake )
	{
		b3Vec3 back = b3Neg( total );
		// The nose is a wedge: something light goes up over it and off to the side
		// it was struck on, which also clears the car's path.
		float light = b3ClampFloat( ( 450.0f - e->mass ) / 330.0f, 0.0f, 1.0f );
		if ( light > 0.0f && b3AbsFloat( n.y ) < 0.5f )
		{
			back = b3MulAdd( back, 0.16f * light * j, ( b3Vec3 ){ 0.0f, 1.0f, 0.0f } );
			float off = b3ClampFloat( b3Dot( b3Sub( obj_com, car->pos ), car->axis[0] ) / 0.95f, -1.0f, 1.0f );
			back = b3MulAdd( back, 0.30f * light * j * off, car->axis[0] );
		}
		b3Body_ApplyLinearImpulse( e->body, back, h->at, true );
	}
	return j;
}

// A folding rail can run out of stroke with the car still closing. At a joint that
// would put the cabin on the back of the next panel and reverse the contact normal.
// Spend the remaining normal kinetic energy over the distance to the rail face.
// Count the work the crush solver already did, including adjacent panels. A central
// impulse cannot spin the car, add bounce or take away speed along the fence.
static void sRailSupport( CarNow* car, const CarHit* h, b3Vec3 incoming )
{
	const SimColliderRuntime* e = h->e;
	// A free end can present a corner or a face of the car. Only a supported
	// side of the rail can absorb work over the panel's folding distance.
	if ( e->kind != SIM_COLLIDER_ARMCO_RAIL || e->movable || h->k->on_car )
	{
		return;
	}
	int axis = e->half.x < e->half.z ? 0 : 2;
	if ( h->k->axis != axis )
	{
		return;
	}
	b3Vec3 n = h->n;
	float before = -b3Dot( incoming, n );
	float closing = -b3Dot( car->v, n );
	if ( before <= 0.0f || closing <= 0.0f )
	{
		return;
	}
	float half = axis == 0 ? e->half.x : e->half.z;
	float left = b3Dot( b3Sub( car->com, e->pos ), n ) - half;
	float limit = left > 0.0f ? b3MaxFloat( 0.0f, before - before * before * SIM_DT / ( 2.0f * left ) ) : 0.0f;
	if ( closing > limit )
	{
		sPushCarAt( car, b3MulSV( car->mass * ( closing - limit ), n ), car->com );
	}
}

static void sSolveHits( CrashWorld* c, CarNow* car, const CarHit* hits, int count, SimImpactSink* sink )
{
	b3Vec3 incoming = car->v;
	float done[SIM_MAX_CRUSH];
	for ( int i = 0; i < count; ++i )
	{
		// Work already done against the same push, and the width still to come.
		float used = 0.0f, ahead = 0.0f;
		for ( int o = 0; o < count; ++o )
		{
			float same = b3Dot( hits[o].n, hits[i].n );
			if ( same > 0.0f && o < i )
			{
				used += done[o] * same;
			}
			else if ( same > 0.85f && o > i )
			{
				ahead += hits[o].width;
			}
		}
		done[i] = sSolveHit( c, car, &hits[i], hits[i].width / ( hits[i].width + ahead ), used, sink );
	}
	for ( int i = 0; i < count; ++i )
	{
		sRailSupport( car, &hits[i], incoming );
	}
}

static void sRefreshNear( CrashWorld* c, b3Vec3 at )
{
	float dx = at.x - c->near_center.x, dz = at.z - c->near_center.z;
	if ( c->near_valid && dx * dx + dz * dz < SIM_NEAR_MARGIN * SIM_NEAR_MARGIN )
	{
		return;
	}
	c->near_center = at;
	c->near_valid = 1u;
	c->near_count = 0u;
	c->near_soft_count = 0u;
	uint32_t n = sObjectCount( c );
	const float reach = SIM_CAR_RADIUS + SIM_NEAR_MARGIN + 1.5f;
	for ( uint32_t i = 0; i < n; ++i )
	{
		const SimColliderRuntime* e = sObject( c, i );
		float ex = e->pos.x - at.x, ez = e->pos.z - at.z;
		float r = reach + e->radius_xz;
		if ( ex * ex + ez * ez >= r * r || e->is_awake )
		{
			continue;
		}
		if ( e->is_frangible )
		{
			c->near_soft[c->near_soft_count++] = (uint16_t)( i - c->prop_count );
		}
		else
		{
			c->near[c->near_count++] = (uint16_t)i;
		}
	}
}

void crash_pre_step( CrashWorld* c, SimImpactSink* sink )
{
	for ( uint32_t i = 0; i < c->awake_count; ++i )
	{
		c->movables[c->awake[i]].just_moved = 0u;
	}
	for ( uint32_t i = 0; i < c->awake_count; ++i )
	{
		sDriveAwake( c, &c->movables[c->awake[i]], sink );
	}

	Vehicle* v = c->vehicle;
	b3WorldTransform xf = b3Body_GetTransform( v->chassis );
	sRefreshNear( c, xf.p );

	int pulsing = 0;
	for ( uint32_t i = 0; i < SIM_MAX_PULSES; ++i )
	{
		pulsing |= c->pulses[i].ticks > 0u;
	}
	if ( c->near_count == 0u && c->awake_count == 0u && !pulsing )
	{
		return;
	}

	CarNow car;
	car.body = v->chassis;
	car.pos = xf.p;
	car.axis[0] = b3RotateVector( xf.q, ( b3Vec3 ){ 1.0f, 0.0f, 0.0f } );
	car.axis[1] = b3RotateVector( xf.q, ( b3Vec3 ){ 0.0f, 1.0f, 0.0f } );
	car.axis[2] = b3RotateVector( xf.q, ( b3Vec3 ){ 0.0f, 0.0f, 1.0f } );

	// Cheap reject first: on a clean lap nothing below this loop ever runs.
	int busy = c->awake_count > 0u || pulsing;
	for ( uint32_t i = 0; i < c->near_count && !busy; ++i )
	{
		const SimColliderRuntime* e = sObject( c, c->near[i] );
		float dx = e->pos.x - car.pos.x, dz = e->pos.z - car.pos.z;
		float r = SIM_CAR_RADIUS + e->radius_xz;
		busy = dx * dx + dz * dz < r * r;
	}
	if ( busy )
	{
		car.com = b3Body_GetWorldCenter( v->chassis );
		car.local_com = b3Body_GetLocalCenter( v->chassis );
		car.mass = b3Body_GetMass( v->chassis );
		car.inv_m = 1.0f / car.mass;
		car.inv_i = b3Body_GetWorldInverseRotationalInertia( v->chassis );
		car.v = b3Add( b3Body_GetLinearVelocity( v->chassis ),
					   b3MulSV( SIM_DT, b3Add( b3MulSV( car.inv_m, v->step_force ), ( b3Vec3 ){ 0.0f, -SIM_G, 0.0f } ) ) );
		car.w = b3Add( b3Body_GetAngularVelocity( v->chassis ), b3MulSV( SIM_DT, b3MulMV( car.inv_i, v->step_torque ) ) );

		sRunPulses( c, &car );

		CarHit hits[SIM_MAX_CRUSH];
		int hit_count = 0;
		for ( uint32_t i = 0; i < c->near_count && hit_count < (int)SIM_MAX_CRUSH; ++i )
		{
			SimColliderRuntime* e = sObject( c, c->near[i] );
			if ( !e->is_awake && !( e->broken && e->movable == 0u ) )
			{
				hit_count += sFindHit( c, &car, e, &hits[hit_count] );
			}
		}
		for ( uint32_t i = 0; i < c->awake_count && hit_count < (int)SIM_MAX_CRUSH; ++i )
		{
			SimColliderRuntime* e = &c->cols[c->movables[c->awake[i]].col];
			hit_count += sFindHit( c, &car, e, &hits[hit_count] );
		}
		sSolveHits( c, &car, hits, hit_count, sink );
	}
	for ( uint32_t i = 0; i < SIM_MAX_CRUSH; ++i )
	{
		if ( !c->contacts[i].touched )
		{
			c->contacts[i].col = NULL;
		}
		c->contacts[i].touched = 0u;
	}
}

// ---------------------------------------------------------------------------
// Foam boards and flexible bollards: no body, no solid resistance
// ---------------------------------------------------------------------------

static void sStepSoft( CrashWorld* c, SimImpactSink* sink )
{
	if ( c->near_soft_count == 0u )
	{
		return;
	}
	b3BodyId chassis = c->vehicle->chassis;
	b3WorldTransform xf = b3Body_GetTransform( chassis );
	b3Vec3 cA = xf.p;
	b3Vec3 uA[3];
	uA[0] = b3RotateVector( xf.q, ( b3Vec3 ){ 1.0f, 0.0f, 0.0f } );
	uA[1] = b3RotateVector( xf.q, ( b3Vec3 ){ 0.0f, 1.0f, 0.0f } );
	uA[2] = b3RotateVector( xf.q, ( b3Vec3 ){ 0.0f, 0.0f, 1.0f } );
	const float eA[3] = { 0.95f, 0.50f, 2.35f };
	b3Vec3 local_com = b3Body_GetLocalCenter( chassis );
	float m_car = b3Body_GetMass( chassis );

	for ( uint32_t i = 0; i < c->near_soft_count; ++i )
	{
		SimColliderRuntime* e = &c->cols[c->near_soft[i]];
		if ( e->broken )
		{
			continue;
		}
		float dx = e->pos.x - cA.x, dz = e->pos.z - cA.z, dy = e->pos.y - cA.y;
		float r = SIM_CAR_RADIUS + e->radius_xz;
		if ( dx * dx + dz * dz >= r * r || b3AbsFloat( dy ) >= 0.85f + e->half.y )
		{
			continue;
		}
		const float eB[3] = { e->half.x, e->half.y, e->half.z };
		if ( !sBoxOverlap( cA, uA, eA, e->pos, e->axis, eB ) )
		{
			continue;
		}

		// Hit point near the centre of mass height before any impulse, so a tall
		// board never pitches the car.
		b3Vec3 local = b3Body_GetLocalPoint( chassis, e->pos );
		local.x = b3ClampFloat( local.x, -0.95f, 0.95f );
		local.y = b3ClampFloat( local.y, local_com.y - 0.10f, local_com.y + 0.10f );
		local.z = b3ClampFloat( local.z, -2.20f, 2.20f );
		b3Vec3 world_hit = b3Body_GetWorldPoint( chassis, local );
		b3Vec3 v_rel = b3Body_GetWorldPointVelocity( chassis, world_hit );
		float sp = b3Length( v_rel );
		int foam = e->kind == SIM_COLLIDER_FOAM_BOARD;

		if ( sp < 0.45f )
		{
			// Creeping: it leans on the car instead of being ghosted through.
			b3Vec3 sep = { cA.x - e->pos.x, 0.0f, cA.z - e->pos.z };
			float len = b3Length( sep );
			if ( len <= 1.0e-4f )
			{
				sep = ( b3Vec3 ){ -uA[2].x, 0.0f, -uA[2].z };
				len = b3Length( sep );
			}
			sep = len > 1.0e-4f ? b3MulSV( 1.0f / len, sep ) : ( b3Vec3 ){ 0.0f, 0.0f, -1.0f };
			b3Body_ApplyLinearImpulse( chassis, b3MulSV( ( foam ? 1200.0f : 1800.0f ) * SIM_DT, sep ), world_hit, true );
			continue;
		}

		// A slow nudge folds it down with gentle drag, a fast hit shatters it.
		int nudge = e->break_speed > 0.0f && sp < e->break_speed;
		float m_obj = e->mass > 0.1f ? e->mass : ( foam ? 4.0f : 6.0f );
		float coef = nudge ? ( foam ? 0.40f : 0.55f ) : ( foam ? 0.65f : 0.85f );
		float j = ( m_car * m_obj / ( m_car + m_obj ) ) * sp * coef;
		b3Vec3 dir = b3MulSV( 1.0f / sp, v_rel );
		b3Body_ApplyLinearImpulse( chassis, b3MulSV( -j, dir ), world_hit, true );
		e->broken = 1u;

		uint32_t flags = 0u;
		vehicle_apply_impact_ex( c->vehicle, sp, local, e->kind, e->material, &flags );
		sEmit( sink, e, world_hit, local, b3Neg( dir ), sp, j, SIM_IMPACT_BROKEN | flags );
	}
}

void crash_post_step( CrashWorld* c, SimImpactSink* sink )
{
	sStepSoft( c, sink );
	sFinishAwake( c );
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

void crash_bind( CrashWorld* c, b3WorldId world, Vehicle* v, float floor_y )
{
	c->world = world;
	c->vehicle = v;
	c->floor_y = floor_y;
	c->dirty = 0u;
	c->near_valid = 0u;
	for ( uint32_t i = 0; i < sObjectCount( c ); ++i )
	{
		SimColliderRuntime* e = sObject( c, i );
		e->has_body = 0u; // the old world took them along
		e->body = b3_nullBodyId;
	}
}

int crash_set_colliders( CrashWorld* c, SimColliderRuntime* cols, uint32_t count )
{
	free( c->movables );
	c->movables = NULL;
	c->movable_count = 0u;
	c->cols = cols;
	c->col_count = count;
	uint32_t n = 0u;
	for ( uint32_t i = 0; i < count; ++i )
	{
		cols[i].movable = cols[i].kind == SIM_COLLIDER_MOVABLE ? (uint16_t)( ++n ) : 0u;
	}
	if ( n > 0u )
	{
		c->movables = (Movable*)calloc( n, sizeof( Movable ) );
		if ( c->movables == NULL )
		{
			for ( uint32_t i = 0; i < count; ++i )
			{
				cols[i].movable = 0u;
			}
			return -1;
		}
	}
	c->movable_count = n;
	for ( uint32_t i = 0; i < count; ++i )
	{
		if ( cols[i].movable != 0u )
		{
			Movable* m = &c->movables[cols[i].movable - 1u];
			m->col = i;
			m->home = cols[i].pos;
			m->quat = sYawQuat( cols[i].yaw );
		}
	}
	crash_reset( c );
	return 0;
}

void crash_reset( CrashWorld* c )
{
	for ( uint32_t i = 0; i < c->movable_count; ++i )
	{
		Movable* m = &c->movables[i];
		if ( m->state == SIM_MOVABLE_HOME )
		{
			continue;
		}
		SimColliderRuntime* e = &c->cols[m->col];
		m->state = SIM_MOVABLE_HOME;
		m->just_moved = 0u;
		m->scan_valid = 0u;
		m->leans = 0u;
		m->lean_pos = b3Vec3_zero;
		m->vel = b3Vec3_zero;
		m->quat = sYawQuat( e->yaw );
		e->pos = m->home;
		e->is_awake = 0u;
		e->radius_xz = sqrtf( e->half.x * e->half.x + e->half.z * e->half.z );
		sSetYawAxes( e );
	}
	for ( uint32_t i = 0; i < c->col_count; ++i )
	{
		c->cols[i].broken = 0u;
	}
	memset( c->contacts, 0, sizeof( c->contacts ) );
	memset( c->pulses, 0, sizeof( c->pulses ) );
	c->awake_count = 0u;
	c->moved_count = 0u;
	c->near_valid = 0u;
}

void crash_free( CrashWorld* c )
{
	free( c->movables );
	memset( c, 0, sizeof( *c ) );
}
