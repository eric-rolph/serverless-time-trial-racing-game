// materials.inc — the one table of ground materials (docs/DRIVING-NEXT.md §6).
//
// The kernel reads it in surface.c. physics/tests/materials_dump.c writes it
// out as JSON for the game (worker/public/js/materials.js) and the generator
// (trackgen/materials.json); a test fails when the copies differ. A change of
// any number here is a new SIM_MATERIALS_EDITION (surface.c) and new kernel
// bytes.
//
// The order is the material's number in a track file and never changes; new
// materials go at the end. Names are binding (SYSTEMS.md §3).
//
// MAT( ident, name,
//      texture, law, grip, wet,
//      rolling, roll_v, dig, dig_v, drive,
//      soft, heat, flags,
//      picture, picture_is_stand_in, sound, sound_is_stand_in )
//
// texture  micro roughness of the surface on the scale of the tyre lab
//          (RF2-BENCH.md, row B16: 0.05 polished .. 0.45 very sharp), 0.25 =
//          bedded-in asphalt. 0 where the ground is not a paved surface.
// law      1: dry grip follows the texture, grip = 1 + 1.25 (texture - 0.25),
//          the slope of the lab's GT slick (0.78, 1.00, 1.26 of its base grip
//          at 0.05, 0.25, 0.45). A test holds grip to that line.
//          0: grip is a number of its own (loose ground, paint, or a choice).
// grip     dry, against bedded-in asphalt.
// wet      times grip when the contact is fully wet.
// rolling  rolling drag as a share of the wheel load (the tyre's own 0.0135
//          is part of it), roll_v in N per m/s of patch speed on top.
// dig      digging drag as a share of a quarter of the car's weight, dig_v
//          the same per m/s.
// drive    share of the tyre's driving force that moves the car, above
//          crawling speed. On loose stones and sand the rest throws the
//          ground backwards. 1 on ground that holds together.
// soft     scale of the tyre spring, 1 on hard ground.
// heat     times the sliding power that heats the tread.
// flags    MAT_HARD: a water film lies on it and costs grip with speed.
//          MAT_LINE: rubber and marbles of the driven line count on it.
//          MAT_LOOSE: the old three-way output calls it grass.
//
// Where a number comes from: [existing] today's kernel, [lab] the tyre lab,
// [E] an estimate without a source, [C] a choice. See the table in §6.

//   ident             name                 texture law grip    wet    rolling  roll_v dig    dig_v   drive  soft   heat  flags
MAT( ASPHALT,          "asphalt",           0.250f, 1,  1.000f, 1.00f, 0.0135f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD | MAT_LINE,
	 "asphalt-old", 0, "oldAsphalt", 0 )
MAT( ASPHALT_NEW,      "asphalt-new",       0.226f, 1,  0.970f, 0.85f, 0.0135f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD | MAT_LINE,
	 "asphalt-new", 0, "freshAsphalt", 0 )
MAT( ASPHALT_COARSE,   "asphalt-coarse",    0.270f, 1,  1.025f, 1.08f, 0.0135f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD | MAT_LINE,
	 "asphalt-coarse", 0, "coarseAsphalt", 0 )
MAT( ASPHALT_POLISHED, "asphalt-polished",  0.202f, 1,  0.940f, 0.80f, 0.0135f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD | MAT_LINE,
	 "asphalt-new", 1, "freshAsphalt", 1 )
MAT( CONCRETE,         "concrete",          0.194f, 1,  0.930f, 0.92f, 0.0135f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD | MAT_LINE,
	 "concrete", 0, "concrete", 0 )
MAT( PAINT,            "paint",             0.198f, 1,  0.935f, 0.72f, 0.0135f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD,
	 "marking", 0, "paint", 0 )
MAT( KERB,             "kerb",              0.198f, 1,  0.935f, 0.72f, 0.0135f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD,
	 "kerb", 0, "flatKerb,rampedKerb,rumbleKerb,sausageKerb", 0 )
MAT( TURF,             "turf",              0.000f, 0,  0.800f, 0.45f, 0.0300f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, 0,
	 "artificial-turf", 0, "artificialTurf", 0 )
MAT( RUNOFF,           "run-off",           0.202f, 1,  0.940f, 0.95f, 0.0135f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD,
	 "run-off", 0, "pavedRunoff", 0 )
MAT( RUNOFF_ABRASIVE,  "run-off-abrasive",  0.400f, 0,  0.950f, 1.00f, 0.0300f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 2.0f, MAT_HARD,
	 "run-off", 1, "abrasiveRunoff", 0 )
MAT( GRASS,            "grass",             0.000f, 0,  0.550f, 0.62f, 0.0950f, 12.0f, 0.00f, 0.000f, 1.00f, 0.82f, 1.0f, MAT_LOOSE,
	 "grass", 0, "grass", 0 )
MAT( GRAVEL,           "gravel",            0.000f, 0,  0.600f, 0.90f, 0.0500f, 0.0f,  0.30f, 0.001f, 0.40f, 0.80f, 1.0f, MAT_LOOSE,
	 "gravel", 0, "gravel", 0 )
MAT( SAND,             "sand",              0.000f, 0,  0.500f, 1.05f, 0.0600f, 0.0f,  0.38f, 0.000f, 0.40f, 0.75f, 1.0f, MAT_LOOSE,
	 "sand", 0, "sand", 0 )
MAT( DIRT,             "dirt",              0.000f, 0,  0.650f, 0.55f, 0.0400f, 0.0f,  0.08f, 0.000f, 1.00f, 0.90f, 1.0f, MAT_LOOSE,
	 "dirt", 0, "dirt", 0 )
MAT( GRASS_GRID,       "grass-grid",        0.000f, 0,  0.700f, 0.80f, 0.0300f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, 0,
	 "grass", 1, "concrete", 1 )
MAT( COBBLES,          "cobbles",           0.000f, 0,  0.800f, 0.70f, 0.0200f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD,
	 "concrete", 1, "coarseAsphalt", 1 )
MAT( METAL,            "metal",             0.000f, 0,  0.750f, 0.45f, 0.0135f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD,
	 "concrete", 1, "paint", 1 )
