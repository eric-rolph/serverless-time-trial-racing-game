// compounds.inc — the tyre compounds of track version 3 (docs/DRIVING-NEXT.md §8).
//
// Five dry compounds as in 2026, C1 the hardest to C5 the softest; there is
// no C6 in 2026 [S: artifacts/apex/TYRE-DATA.md §5]. A circuit names three of
// them as its hard, medium and soft (the TYR1 chunk of the track file,
// docs/CONTRACTS.md §8); without the chunk they are C2, C3 and C4. C3 is the
// reference: the friction level of tyre2.c is its.
//
//   grip      friction against C3. For one quick lap at Monza 2026 (87 s) C4
//             was 0.2 to 0.3 s quicker than C3 and C5 0.5 to 0.6 s quicker
//             than C4 [S, second hand: Pirelli as quoted in a search summary],
//             and 1 % of grip is worth about 0.3 s a lap [S: Pat Symonds,
//             Autosport, 8 December 2024]: +0.8 % and +1.8 %. C1 to C2 and C2
//             to C3 are taken as 0.8 % each [E].
//   lo, hi    the window (deg C): full grip between them. No figure for 2026
//             was found; C1 runs hottest and C5 coolest [E]. C3 keeps the
//             window the heat flows of tyre2.c were set for.
//   life      tread life against C3: a softer compound loses about a quarter
//             more per lap [M: 98 tyre cases of 2025 and 2026, wide spread]
//             (package 7 reads it)
//   graining  how readily it grains                    (package 7) [E]
//   blister   from here the hot tread sheds rubber and heat (deg C);
//             blistering as damage is package 7 [E]
//   flex      flexing heat against C3 [E]
//   stiff     bristle stiffness against C3 [E]
//
//        ident grip    lo     hi      life   graining blister flex   stiff
COMPOUND( C1,   0.984f, 94.0f, 114.0f, 1.56f, 0.6f,    139.0f, 0.90f, 1.06f )
COMPOUND( C2,   0.992f, 88.0f, 107.0f, 1.25f, 0.8f,    133.0f, 0.95f, 1.03f )
COMPOUND( C3,   1.000f, 82.0f, 100.0f, 1.00f, 1.0f,    127.0f, 1.00f, 1.00f )
COMPOUND( C4,   1.008f, 79.0f, 97.0f,  0.80f, 1.2f,    123.0f, 1.05f, 0.98f )
COMPOUND( C5,   1.026f, 74.0f, 93.0f,  0.64f, 1.4f,    119.0f, 1.10f, 0.96f )
