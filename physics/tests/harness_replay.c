// harness_replay.c — replays a file of tick records on a track file in the
// native build and prints the state hash every 400 ticks and at the end.
//
//   harness_replay track.bin inputs.bin [wet]
//
// For comparing a native build with the wasm kernel, tick for tick, on a
// track of any version (tools/native-agree.mjs does the other half). No world
// objects are registered: both sides drive the bare track.
#include "sim/sim.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned char* slurp( const char* path, size_t* len )
{
	FILE* f = fopen( path, "rb" );
	if ( f == NULL )
	{
		return NULL;
	}
	fseek( f, 0, SEEK_END );
	long n = ftell( f );
	fseek( f, 0, SEEK_SET );
	unsigned char* p = (unsigned char*)malloc( (size_t)n + 4 );
	*len = fread( p, 1, (size_t)n, f );
	fclose( f );
	return p;
}

int main( int argc, char** argv )
{
	size_t track_len = 0, in_len = 0;
	unsigned char* track = argc > 2 ? slurp( argv[1], &track_len ) : NULL;
	unsigned char* in = argc > 2 ? slurp( argv[2], &in_len ) : NULL;
	if ( track == NULL || in == NULL )
	{
		fprintf( stderr, "usage: harness_replay track.bin inputs.bin [wet]\n" );
		return 2;
	}
	int32_t rc = sim_load_track( (sim_ptr_t)track, (uint32_t)track_len );
	if ( rc != 0 )
	{
		fprintf( stderr, "track refused: %d\n", rc );
		return 2;
	}
	sim_set_wetness( argc > 3 ? 1.0f : 0.0f );
	sim_reset();
	size_t n = in_len / 8;
	for ( size_t i = 0; i < n; ++i )
	{
		int16_t steer;
		uint16_t throttle, brake, flags;
		memcpy( &steer, in + 8 * i, 2 );
		memcpy( &throttle, in + 8 * i + 2, 2 );
		memcpy( &brake, in + 8 * i + 4, 2 );
		memcpy( &flags, in + 8 * i + 6, 2 );
		sim_step( steer, throttle, brake, flags );
		if ( ( i + 1 ) % 400 == 0 || i + 1 == n )
		{
			printf( "%08x%08x\n", sim_state_hash_hi(), sim_state_hash_lo() );
		}
	}
	free( track );
	free( in );
	return 0;
}
