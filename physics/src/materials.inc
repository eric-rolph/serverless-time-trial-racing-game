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
// dig      digging drag of a freely rolling wheel as a share of a quarter of
//          the car's weight, at walking speed; faster, the wheel skims and
//          the share falls (surface.c). dig_v the same per m/s: 0 everywhere
//          since package 3b, a bed does not bite harder with speed.
// drive    share of the tyre's driving force that moves the car, above
//          crawling speed. On loose stones and sand the rest throws the
//          ground backwards. 1 on ground that holds together.
// soft     scale of the tyre spring, 1 on hard ground.
// heat     times the sliding power that heats the tread.
// flags    MAT_HARD: a water film lies on it and costs grip with speed.
//          MAT_LINE: rubber and marbles of the driven line count on it.
//          MAT_LOOSE: the old three-way output calls it grass.
//          MAT_PAINT: a painted surface; wet, it loses a little more above
//          70 km/h (surface.c).
//
// Where a number comes from: [existing] today's kernel, [lab] the tyre lab,
// [S] a source that was read (artifacts/apex/TYRE-DATA.md), [E] an estimate
// without a source, [C] a choice. See the table in §6.
//
// Gravel and sand (package 3b). The digging is the rolling resistance of
// the design tables: pea gravel 0.25 and sand 0.15 of the weight [S:
// Caltrans Traffic Safety Bulletin 24, table 1, after AASHTO]; it does not
// grow with the downforce, so nothing of it stands in `rolling`. Two road
// cars rolling into a circuit's bed of round gravel lost 0.24 g (0.205 to
// 0.294) at 40 to 52 km/h, and 0.80 g with the brakes on [S: Ambroz,
// Trajkovski and Kunc, Sustainability 12 (2020) 1761]: the grip of gravel is
// set by that braked figure (0.48; it was 0.60 [E]). Sand slows a rolling
// car less than gravel. `drive`, and the grip of sand, have no source.
//
// Grass (question 20). Until the first release of version 3 it kept the
// kernel's old 0.55, 9.5 % and 12 N per m/s and wheel, none of which had a
// source, and a car stopped sooner on the lawn than in the gravel trap beside
// it. Now a locked tyre holds clearly less than in gravel and rolling drags
// with the load only [C: the order gravel, sand, grass is a trap's purpose;
// 0.45 and 0.05 are estimates E].
//
// paint-road is plain road paint with glass beads, as on a street circuit,
// a crossing or an old line: wet it holds 0.53 of the wet asphalt beside it
// [S: University of Minnesota for MnDOT, report 2025-30, tables 6.2 and
// 6.3: 43 to 49 % less]. `paint` and `kerb` are circuit paint with grit and
// keep 0.67 [C]. Dry, no measurement with a slick was found: 0.935 [E].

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
MAT( PAINT,            "paint",             0.198f, 1,  0.935f, 0.72f, 0.0135f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD | MAT_PAINT,
	 "marking", 0, "paint", 0 )
MAT( KERB,             "kerb",              0.198f, 1,  0.935f, 0.72f, 0.0135f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD | MAT_PAINT,
	 "kerb", 0, "flatKerb,rampedKerb,rumbleKerb,sausageKerb", 0 )
MAT( TURF,             "turf",              0.000f, 0,  0.800f, 0.45f, 0.0300f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, 0,
	 "artificial-turf", 0, "artificialTurf", 0 )
MAT( RUNOFF,           "run-off",           0.202f, 1,  0.940f, 0.95f, 0.0135f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD,
	 "run-off", 0, "pavedRunoff", 0 )
MAT( RUNOFF_ABRASIVE,  "run-off-abrasive",  0.400f, 0,  0.950f, 1.00f, 0.0300f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 2.0f, MAT_HARD,
	 "run-off", 1, "abrasiveRunoff", 0 )
MAT( GRASS,            "grass",             0.000f, 0,  0.450f, 0.62f, 0.0500f, 0.0f,  0.00f, 0.000f, 1.00f, 0.82f, 1.0f, MAT_LOOSE,
	 "grass", 0, "grass", 0 )
MAT( GRAVEL,           "gravel",            0.000f, 0,  0.480f, 0.90f, 0.0135f, 0.0f,  0.250f, 0.000f, 0.30f, 0.80f, 1.0f, MAT_LOOSE,
	 "gravel", 0, "gravel", 0 )
MAT( SAND,             "sand",              0.000f, 0,  0.500f, 1.05f, 0.0135f, 0.0f,  0.145f, 0.000f, 0.20f, 0.75f, 1.0f, MAT_LOOSE,
	 "sand", 0, "sand", 0 )
MAT( DIRT,             "dirt",              0.000f, 0,  0.650f, 0.55f, 0.0400f, 0.0f,  0.08f, 0.000f, 1.00f, 0.90f, 1.0f, MAT_LOOSE,
	 "dirt", 0, "dirt", 0 )
MAT( GRASS_GRID,       "grass-grid",        0.000f, 0,  0.700f, 0.80f, 0.0300f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, 0,
	 "grass", 1, "concrete", 1 )
MAT( COBBLES,          "cobbles",           0.000f, 0,  0.800f, 0.70f, 0.0200f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD,
	 "concrete", 1, "coarseAsphalt", 1 )
MAT( METAL,            "metal",             0.000f, 0,  0.750f, 0.45f, 0.0135f, 0.0f,  0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD,
	 "concrete", 1, "paint", 1 )
MAT( PAINT_ROAD,       "paint-road",        0.198f, 1,  0.935f, 0.567f, 0.0135f, 0.0f, 0.00f, 0.000f, 1.00f, 1.00f, 1.0f, MAT_HARD | MAT_PAINT,
	 "marking", 1, "paint", 1 )
