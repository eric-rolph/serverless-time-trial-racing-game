// compounds.inc — the tyre compounds of track version 3 (docs/DRIVING-NEXT.md §8).
//
// One row per compound, in the order of SIM_COMPOUND_*. All numbers are
// choices [C] until the stint check of package 7 has tuned them: no source
// names the 2026 compounds.
//
//   grip      friction against the medium (soft and hard as on version 2; with
//             1.020 the soft was 0.9 % quicker on its first lap, limit 0.8)
//   lo, hi    the window (deg C): full grip between them
//   life      tread life against the medium            (package 7)
//   graining  how readily it grains                    (package 7)
//   blister   from here the hot tread sheds rubber and heat (deg C);
//             blistering as damage is package 7
//   flex      flexing heat against the medium
//   stiff     bristle stiffness against the medium
//
//        ident   grip    lo     hi     life   graining blister flex   stiff
COMPOUND( SOFT,   1.014f, 75.0f, 95.0f, 0.65f, 1.4f,    120.0f, 1.10f, 0.96f )
COMPOUND( MEDIUM, 1.000f, 82.0f, 100.0f, 1.00f, 1.0f,   127.0f, 1.00f, 1.00f )
COMPOUND( HARD,   0.984f, 90.0f, 110.0f, 1.60f, 0.7f,   135.0f, 0.93f, 1.04f )
