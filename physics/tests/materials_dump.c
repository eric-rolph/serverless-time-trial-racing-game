// materials_dump.c — writes the table of materials (src/materials.inc) for the
// game and the generator, and checks that their copies are this table.
//
//   materials_dump                     the JSON text
//   materials_dump --js                the same as a JavaScript module
//   materials_dump --check <json> <js> exit 1 if a copy differs
//
// The copies are trackgen/materials.json and worker/public/js/materials.js.
// Line ends are not compared.

#include "gen3.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAT_HARD 1u
#define MAT_LINE 2u
#define MAT_LOOSE 4u
#define MAT_PAINT 8u

typedef struct Row
{
	const char* name;
	float texture;
	int law;
	float grip, wet, rolling, roll_v, dig, dig_v, drive, soft, heat;
	unsigned flags;
	const char* picture;
	int picture_stand_in;
	const char* sound;
	int sound_stand_in;
} Row;

#define MAT( ident, name, texture, law, grip, wet, rolling, roll_v, dig, dig_v, drive, soft, heat, flags, pic, pic_s,   \
			 snd, snd_s )                                                                                              \
	{ name, texture, law, grip, wet, rolling, roll_v, dig, dig_v, drive, soft, heat, flags, pic, pic_s, snd, snd_s },
static const Row kRow[SURFACE_MATERIAL_COUNT] = {
#include "materials.inc"
};
#undef MAT

static char g_text[32768];
static size_t g_len;

static void out( const char* fmt, ... )
#if defined( __GNUC__ )
	__attribute__( ( format( printf, 1, 2 ) ) )
#endif
	;

#include <stdarg.h>
static void out( const char* fmt, ... )
{
	va_list ap;
	va_start( ap, fmt );
	g_len += (size_t)vsnprintf( g_text + g_len, sizeof g_text - g_len, fmt, ap );
	va_end( ap );
}

// A number as the table has it: the shortest text that reads back as the
// same float.
static const char* num( float v )
{
	static char buf[16][32];
	static int at;
	char* b = buf[at++ & 15];
	for ( int digits = 1; digits <= 9; ++digits )
	{
		snprintf( b, 32, "%.*g", digits, (double)v );
		if ( strtof( b, NULL ) == v )
		{
			break;
		}
	}
	return b;
}

static void build( int js )
{
	g_len = 0;
	if ( js )
	{
		out( "// Written by physics/tests/materials_dump.c from physics/src/materials.inc. Do not edit: a test compares.\n" );
		out( "export const MATERIALS = " );
	}
	out( "{\n  \"edition\": %u,\n  \"format\": %u,\n  \"maxBands\": %u,\n  \"textureLaw\": { \"reference\": 0.25, \"slope\": 1.25 },\n"
		 "  \"materials\": [\n",
		 SURFACE_EDITION, SURFACE_FORMAT, SURFACE_MAX_BANDS );
	for ( int i = 0; i < SURFACE_MATERIAL_COUNT; ++i )
	{
		const Row* m = &kRow[i];
		out( "    { \"id\": %d, \"name\": \"%s\", \"texture\": %s, \"law\": %s, \"grip\": %s, \"wet\": %s, \"rolling\": %s, "
			 "\"rollV\": %s,\n      \"dig\": %s, \"digV\": %s, \"drive\": %s, \"soft\": %s, \"heat\": %s, \"hard\": %s, \"line\": %s, "
			 "\"loose\": %s, \"painted\": %s,\n      \"picture\": \"%s\", \"pictureStandIn\": %s, \"sound\": [",
			 i, m->name, num( m->texture ), m->law ? "true" : "false", num( m->grip ), num( m->wet ), num( m->rolling ),
			 num( m->roll_v ), num( m->dig ), num( m->dig_v ), num( m->drive ), num( m->soft ), num( m->heat ),
			 ( m->flags & MAT_HARD ) ? "true" : "false", ( m->flags & MAT_LINE ) ? "true" : "false",
			 ( m->flags & MAT_LOOSE ) ? "true" : "false", ( m->flags & MAT_PAINT ) ? "true" : "false", m->picture, m->picture_stand_in ? "true" : "false" );
		// One sound, or one per kind of kerb.
		const char* s = m->sound;
		while ( *s != '\0' )
		{
			const char* comma = strchr( s, ',' );
			size_t n = comma != NULL ? (size_t)( comma - s ) : strlen( s );
			out( "%s\"%.*s\"", s == m->sound ? "" : ", ", (int)n, s );
			s += n + ( comma != NULL ? 1 : 0 );
		}
		out( "], \"soundStandIn\": %s }%s\n", m->sound_stand_in ? "true" : "false",
			 i + 1 < SURFACE_MATERIAL_COUNT ? "," : "" );
	}
	out( "  ]\n}%s\n", js ? ";" : "" );
}

static int same_as_file( const char* path )
{
	FILE* f = fopen( path, "rb" );
	if ( f == NULL )
	{
		printf( "FAIL: cannot read %s\n", path );
		return 0;
	}
	size_t at = 0;
	int c, ok = 1;
	while ( ( c = fgetc( f ) ) != EOF )
	{
		if ( c == '\r' )
		{
			continue;
		}
		if ( at >= g_len || g_text[at] != (char)c )
		{
			ok = 0;
			break;
		}
		at++;
	}
	fclose( f );
	ok = ok && at == g_len;
	printf( "%s: %s\n", ok ? "ok" : "FAIL", path );
	return ok;
}

int main( int argc, char** argv )
{
	if ( argc == 4 && strcmp( argv[1], "--check" ) == 0 )
	{
		build( 0 );
		int ok = same_as_file( argv[2] );
		build( 1 );
		ok &= same_as_file( argv[3] );
		// A material with neither a picture nor a sound cannot be shown or heard.
		for ( int i = 0; i < SURFACE_MATERIAL_COUNT; ++i )
		{
			if ( kRow[i].picture[0] == '\0' || kRow[i].sound[0] == '\0' )
			{
				printf( "FAIL: %s has no %s\n", kRow[i].name, kRow[i].picture[0] == '\0' ? "picture" : "sound" );
				ok = 0;
			}
		}
		printf( ok ? "materials: the copies are the kernel's table\n" : "materials: a copy differs; write them again\n" );
		return ok ? 0 : 1;
	}
	build( argc == 2 && strcmp( argv[1], "--js" ) == 0 );
	fwrite( g_text, 1, g_len, stdout );
	return 0;
}
