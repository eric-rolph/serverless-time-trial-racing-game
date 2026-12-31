#!/usr/bin/env python3
"""Circuit designer, part 1: the plan view (numpy only).

Every seed gets a character (power, technical, flowing, stadium, mountain, street) and two principles
of well-loved circuits as its signature. The lap is told before it is drawn:

  1. the story: two or three straights, the stop at the end of each, what happens between them (fast
     linked bends, one long loaded corner, a chain of medium corners, a chicane) and the corner that
     decides the speed down the next straight
  2. the outline: every corner of the story is a vertex with an angle and a radius; the lengths of the
     straights and links are solved so that the loop closes
  3. every vertex becomes a corner with an exact curvature template (single, tightening, opening,
     equal or unequal double apex, or triple apex)
  4. the links between corners stay straight; a few of the longer ones may bend into one lazy arc
  5. many candidates are scored on a simulated speed profile and returned best first

docs/GREAT-TRACKS.md says where the story comes from. terrain.py puts the plan into rolling country,
circuit_build.py adds barriers, places for people, the mesh and the gates.

Plan coordinates are (x, z). Heading is atan2(dz, dx). The game's side vector is (tz, -tx), so a
bend with increasing heading turns toward side -1.
"""
from __future__ import annotations

import functools
import math

import numpy as np

import circuit_quality as Q
import corner_features as features

DEG = math.pi / 180
DS = 2.5               # sample spacing, fixed by the kernel
RMIN = 18.5            # half width 7.5 + shoulder 8 = 15.5 m; tighter folds the inside shoulder
LEG_GAP = 44.0         # smallest centreline distance between two legs
START_HALF = 135.0     # flat, straight start area each side of the line
START_CLEAR = 58.0     # no other leg closer than this to the start straight's centreline

# length: metres of lap. main, st2, st3: metres of straight road between the corners at their ends (st3 None:
# two straights). ess: radius of the first of a run of linked bends. wind: share of the links that bend, very gently.
# acts: what can happen between one named straight and the next, long acts and short ones; plan: which of them a
# lap has, in any order. Each starts with the stop at the end of a straight and leads to the corner before the
# next one (see _story). opener: chance of a fast first corner before the first stop. fold: how compact the map
# is. climb: gradient of the hills a driver should remember, against: chance of a corner that leans the wrong
# way, hills: how many small ones there may be besides the one large shape, grade: the steepest allowed.
# cross: crossfall of the straights. answer: chance of a second stop soon after the first without the seed
# asking for it.
_STOP = "hairpin|tight|chicane"
CHARACTERS = {
    "power": dict(
        length=(4500, 5200), main=(900, 1250), st2=(620, 900), st3=(430, 640), ess=(95, 170), wind=.70, fold=(.10, .32), answer=.70, opener=.45,
        long=("tight|hairpin =link loaded|esses =link medium?", "hairpin =link medium =link sweeps", "chicane|tight =run loaded =link sweep?", "tight =link sweep =run hairpin|tight",
              "chicane =link sweeps =link loaded?"),
        short=("chicane =link sweep", "tight|hairpin =link sweep", "chicane|tight =run sweep", "hairpin =link medium?", _STOP), plan=("long", "short", "short"),
        width=13.4, bank=.055, against=0.3, relief=(20, 46), grade=.095, climb=.070, hills=1, wave=(620, 900), cross=.020),
    "technical": dict(
        length=(3900, 4700), main=(560, 780), st2=(300, 430), st3=(230, 330), ess=(55, 95), wind=.80, fold=(.14, .36), answer=0, opener=.30,
        long=("hairpin|tight =link esses =link medium =link double|loaded", "chicane|tight =link medium =link double =link esses?", "tight =link falloff =link complex",
              "medium =link double|loaded =link tight =link sweep?", "tight|hairpin =link complex =link hairpin|tight"),
        short=("chicane =link complex", "hairpin =link falloff", "tight|hairpin =link complex", "medium =link hairpin|tight", "chicane|tight =link esses"), plan=("long", "short", "short"),
        width=12.4, bank=.06, against=0.8, relief=(28, 56), grade=.115, climb=.090, hills=2, wave=(440, 680), cross=.022),
    "flowing": dict(
        length=(4400, 5200), main=(620, 880), st2=(460, 660), st3=None, ess=(70, 125), wind=.80, fold=(.12, .34), answer=0, opener=.60,
        long=("tight|medium =link esses =link sweep =link loaded =run hairpin|tight", "tight =run sweep =link loaded =link esses", "medium|chicane =link esses =link loaded =link tight",
              "hairpin|tight =link sweeps =link esses =link medium =link loaded?"),
        short=("chicane|tight =link sweeps =link medium", "hairpin|chicane =link sweep =run medium =link sweeps?", "tight =link sweep =link double", "medium =run sweep =link tight"),
        plan=("long", "short"),
        width=13.0, bank=.07, against=0.4, relief=(32, 60), grade=.115, climb=.095, hills=2, wave=(560, 820), cross=.022),
    "stadium": dict(
        length=(4100, 5000), main=(760, 1150), st2=(380, 560), st3=(370, 500), ess=(70, 120), wind=.70, fold=(.14, .36), answer=.70, opener=.20,
        long=("tight|chicane =link complex =link hairpin =link loaded", "tight|chicane =link loaded =link medium =link hairpin?", "hairpin =link sweeps|esses =link complex",
              "tight =link complex =link loaded"),
        short=("hairpin|tight", "tight|hairpin =link sweep", "tight =link complex", "chicane =link medium", "hairpin =link sweeps|esses"), plan=("long", "short", "short"),
        width=13.6, bank=.055, against=0.3, relief=(16, 34), grade=.070, climb=.050, hills=1, wave=(520, 760), cross=.020),
    "mountain": dict(
        length=(3900, 4800), main=(560, 760), st2=(470, 660), st3=None, ess=(60, 110), wind=.85, fold=(.12, .34), answer=0, opener=.55,
        long=("tight =link sweep =link medium =link flick|esses =link tight?", "hairpin|tight =run sweep =link loaded|double =link esses|flick", "medium =link falloff =link sweep =link esses =link hairpin?",
              "tight =link esses =link loaded =link flick"),
        short=("hairpin =link loaded =link medium =link complex?", "medium =link sweep =link complex", "hairpin|tight =link falloff =link sweep", "tight =link flick =link loaded?"),
        plan=("long", "short"),
        width=11.9, bank=.07, against=0.8, relief=(38, 62), grade=.130, climb=.110, hills=2, wave=(760, 1150), cross=.025),
    "street": dict(
        length=(3500, 4500), main=(760, 1050), st2=(320, 480), st3=(260, 380), ess=(60, 100), wind=.45, fold=(.08, .32), answer=.2, opener=0,
        long=("chicane =link square =block square|hairpin =block sweep =link square", "square =link sweeps|esses =link square =block square?", "square =block hairpin =link square =link sweep",
              "hairpin =block square =link chicane =link square"),
        short=("square =block square", "hairpin|square =link medium?", "chicane|square =block square =block hairpin", "square =block square =link sweep"), plan=("long", "short", "short"),
        width=11.8, bank=.02, against=0, relief=(7, 14), grade=.060, climb=0, hills=0, wave=(560, 820), cross=.018),
}
NAMES = list(CHARACTERS)
BIOMES = ("alpine", "eifel", "moab")
# The principles a circuit can have as its signature (docs/GREAT-TRACKS.md). Every seed gets one that the
# plan makes and, where the character has hills, one that the land makes.
PLAN_MARKS = ("rhythm", "great", "answer", "decider", "banked")
LAND_MARKS = ("compression", "crest", "falling", "uphill", "plunge")
# What a street circuit, which has no hills, is remembered for: a stretch where the houses close in, a short rise
# over a bridge that hides the next corner, or a fast bend round a wall that nobody can see past.
STREET_MARKS = ("narrows", "rise", "blind wall")
NARROW = 9.6                                                # metres of road between the houses
BIOME_WEIGHTS = {
    "power": (.28, .34, .38), "technical": (.38, .34, .28), "flowing": (.22, .60, .18),
    "stadium": (.30, .36, .34), "mountain": (.50, .06, .44), "street": (.38, .30, .32),
}


def stream(seed: int, variant: int, *tag: int) -> np.random.Generator:
    """Independent random stream for one purpose of one seed."""
    seed = int(seed) & 0xFFFFFFFFFFFFFFFF
    return np.random.default_rng([seed & 0xFFFFFFFF, seed >> 32, int(variant) & 0xFFFFFFFF, *tag])


def _slot(seed: int, count: int, tag: int) -> int:
    """Shuffled blocks of `count`, so seeds next to each other never get the same one."""
    block, slot = divmod(int(seed), count)

    def perm(b):
        return np.random.default_rng([b & 0xFFFFFFFF, tag]).permutation(count)

    p = perm(block)
    if p[0] == perm(block - 1)[-1]:
        p[[0, 1]] = p[[1, 0]]          # keeps the last entry, so the next block's test stays right
    return int(p[slot])


def character_for(seed: int) -> str:
    """Shuffled blocks of six, so rotations next to each other never share a character."""
    return NAMES[_slot(seed, len(NAMES), 0x5EED)]


def signature_for(seed: int, name: str):
    """The two principles this seed is built around. The first is never the neighbour's, and a second
    one from the plan's list is neither neighbour's first: two seeds in a row never share both."""
    first = PLAN_MARKS[_slot(seed, len(PLAN_MARKS), 0x51C)]
    if CHARACTERS[name]["climb"] >= .07:
        return first, LAND_MARKS[_slot(seed, len(LAND_MARKS), 0x1A9D)]
    taken = {first, PLAN_MARKS[_slot(seed - 1, len(PLAN_MARKS), 0x51C)], PLAN_MARKS[_slot(seed + 1, len(PLAN_MARKS), 0x51C)]}
    rest = [p for p in PLAN_MARKS if p not in taken]
    return first, rest[int(stream(seed, 0, 0x51D).integers(len(rest)))]


def biome_for(seed: int, variant: int, character: str) -> str:
    return BIOMES[int(stream(seed, variant, 0xB10).choice(3, p=BIOME_WEIGHTS[character]))]


# ---------------------------------------------------------------- names
# Fictional places only. _REAL holds the towns, landmarks, brands and unlucky words the parts could
# spell; every combination was read once, so read the new ones when a part is added.
_PARTS = {
    "eifel": (("Adler", "Ahorn", "Basalt", "Bussard", "Dachs", "Distel", "Dohlen", "Dorn", "Falken", "Farn",
               "Fichten", "Fuchs", "Funken", "Ginster", "Habichts", "Hasel", "Hirsch", "Holunder", "Kessel",
               "Kobalt", "Kranich", "Luchs", "Marder", "Nebel", "Otter", "Quarz", "Raben", "Regen", "Reiher",
               "Schiefer", "Schlehen", "Silber", "Sperber", "Tannen", "Wacholder", "Wetter", "Zeder"),
              ("au", "bach", "born", "brück", "eck", "feld", "grund", "hain", "hang", "hof", "kamm",
               "moor", "rath", "scheid", "stein", "tal", "wald", "weiler", "winkel"),
              ("{} Ring", "{} Ring", "{}", "{} Circuit", "Waldkurs {}", "{} Waldring", "Circuit {}")),
    "alpine": (("Arv", "Bel", "Brev", "Cald", "Cerv", "Chant", "Cor", "Dorm", "Ferr", "Grand", "Lav", "Lun", "Mar",
                "Mont", "Morv", "Nev", "Orl", "Pral", "Riv", "Roc", "Salv", "Serr", "Sorv", "Tor", "Tress", "Valm",
                "Vern"),
               ("aine", "alette", "anche", "asse", "avel", "ello", "enza", "erano", "etta", "eval",
                "ière", "ina", "ino", "isel", "olet", "one", "orin", "ossa", "ouse", "uzel"),
               ("Circuit de {}", "Autodromo {}", "Col de {}", "Val {}", "{} Alpine Circuit", "{}ring", "Pista {}",
                "{} Pass Circuit")),
    "moab": (("Amber", "Basalt", "Cactus", "Cinder", "Coyote", "Dusty", "Ember", "Falcon", "Flint", "Gila",
              "Juniper", "Kestrel", "Lizard", "Lone", "Mirage", "Ochre", "Raven", "Rust",
              "Saltbush", "Sidewinder", "Sienna", "Silent", "Sundown", "Tumbleweed", "Vulture", "Wagon", "Whiskey"),
             ("Arch", "Basin", "Bend", "Bluff", "Butte", "Canyon", "Creek", "Fork", "Gulch", "Hollow", "Mesa",
              "Narrows", "Needle", "Pass", "Pinnacle", "Point", "Ridge", "Rim", "Springs", "Wash"),
             ("{} Raceway", "{} Circuit", "{}", "{} Speedway", "{} Park", "{} Road Course")),
    "street": (("Alder", "Amber", "Anchor", "Beacon", "Bishop", "Canal", "Cobble", "Copper", "Cutler", "Foundry",
                "Garnet", "Harbor", "Ivory", "Lantern", "Ledger", "Marble", "Mercer", "Old Mint", "Opal",
                "Orchard", "Quarry", "Regent", "Saffron", "Station", "Tanner", "Tide", "Velvet", "Weaver"),
               ("Bridge", "Court", "Cross", "Docks", "Gate", "Green", "Heights", "Hill", "Landing", "Lane",
                "Market", "Parade", "Pier", "Quarter", "Quay", "Row", "Square", "Wharf", "Yards"),
               ("{} Circuit", "{} Street Circuit", "{} Grand Prix", "Streets of {}", "{} City Circuit", "{}")),
}
_REAL = frozenset(w for line in (
    "adlerhof adlerstein ahorntal ahornwald basaltstein dachsbach distelrath dornau dornbach dorneck dornfeld",
    "dornhain dornscheid dornstein dornweiler falkenau falkenbach falkeneck falkenfeld falkenhain falkenhof falkenrath falkenstein falkenwald funkenstein",
    "farnbach farnborn fichtenau fichtenhain fichtenwald fuchsbach fuchseck fuchshain fuchshof fuchstal",
    "habichtswald haselau haselbach haselbrück haselfeld haselgrund haselhof haselrath haselstein haseltal hirschau",
    "hirschbach hirscheck hirschfeld hirschgrund hirschstein hirschtal hirschwald kesselbach kesselfeld kesseltal",
    "kranichau kranichfeld kranichstein nebelstein otterbach ottertal rabenau rabeneck rabengrund rabenscheid rabenstein",
    "rabenwald regenbach regenstein regental regenwald reiherbach schieferstein silberbach silberborn silberhof",
    "silberstein silbertal sperberhof tannenbach tanneneck tannenfeld tannenhof tannenwald wacholderhain wetterau",
    "wetterbach wetterborn wetterfeld wetterstein",
    "arvière belino belone calderano caldetta cervello cervière cervina cervino cervone corina corino corone",
    "dormello dormouse ferrière ferrino ferrone grandina lavanche lavasse lavello lavina lavone lunetta lunina marina",
    "marino marone marossa montaine montasse montello monterano montetta montina montino montière montone nevière",
    "orlina pralina rivello rivina rivière rocina salvino serrello serrina serrone torello torina torino",
    "torone toretta vernetta vernina vernone vernière chantone chantello",
    "amber|creek cactus|springs cinder|butte coyote|creek coyote|springs coyote|butte falcon|ridge falcon|butte flint|creek",
    "flint|ridge flint|hollow gila|bend juniper|springs juniper|hollow lone|butte lone|mesa lone|creek lone|needle",
    "lone|pinnacle raven|ridge raven|rim raven|creek sidewinder|canyon whiskey|creek wagon|wash juniper|canyon",
    "whiskey|springs sundown|pass wagon|creek coyote|canyon juniper|creek lizard|point falcon|point flint|springs",
    "amber|court beacon|hill bishop|landing bishop|lane canal|row canal|quarter canal|lane harbor|bridge harbor|landing",
    "harbor|square mercer|court orchard|lane orchard|hill quarry|bridge quarry|lane regent|cross regent|square",
    "marble|hill opal|court tanner|row foundry|square foundry|lane foundry|row station|square station|hill weaver|row",
    "copper|square alder|lane harbor|hill harbor|gate harbor|yards harbor|heights bishop|gate",
    "anchor|landing copper|hill marble|bridge quarry|hill station|bridge tide|landing") for w in line.split())


def name_for(seed: int, variant: int, character: str, biome: str) -> str:
    """Steps through a shuffled list of places, so seeds near each other never share one."""
    key = "street" if character == "street" else biome; a, b, forms = _PARTS[key]
    spaced = key in ("moab", "street"); rng = stream(seed, variant, 0x4A3E)
    n = len(a) * len(b); order = np.random.default_rng([0x9A3E, list(_PARTS).index(key)]).permutation(n)
    at = int(seed) + 97 * int(variant)
    for k in range(n):
        x, y = divmod(int(order[(at + 211 * k) % n]), len(b)); x, y = a[x], b[y]
        if not spaced and x[-1].lower() == y[0] or (x + ("|" if spaced else "") + y).lower() in _REAL:
            continue
        form = forms[int(rng.integers(len(forms)))]
        if form == "{}ring" and y[-1] not in "ln":
            form = "Circuit {}"
        name = form.format(x + (" " if spaced else "") + y)
        if len(name) <= 26:
            return name
    return "Circuit " + str(int(seed) % 1000000)


# Corners people talk about get a name from what stands or lives there and from what the road does.
_CORNERS = {
    "eifel": (("Ahorn", "Amsel", "Brunnen", "Dachs", "Eichel", "Eulen", "Förster", "Hexen", "Igel", "Iltis", "Köhler", "Linden",
               "Mühlen", "Schäfer", "Schmiede", "Steinbruch", "Weiher", "Ziegel", "Hasen", "Holzfäller"),
              dict(hairpin="{}kehre", chicane="{}-Schikane", ess="{}-S", long="{}bogen", fast="{}kurve", brow="{}kuppe", hollow="{}senke",
                   falling="{}sturz", plain="{}eck")),
    "alpine": (("des Aigles", "du Berger", "des Bûcherons", "de la Cascade", "des Chamois", "du Chalet", "du Facteur", "de la Fontaine", "du Gué",
                "des Loups", "des Marmottes", "de l'Ours", "du Pressoir", "du Refuge", "des Sapins", "de la Scierie", "du Torrent", "du Vieux Four"),
               dict(hairpin="Épingle {}", chicane="Chicane {}", ess="Esses {}", long="Grande Courbe {}", fast="Courbe {}", brow="Crête {}",
                    hollow="Combe {}", falling="Plongeon {}", plain="Virage {}")),
    "moab": (("Bootleg", "Buzzard", "Campfire", "Cottonwood", "Dry Well", "Gunpowder", "Horsethief", "Lost Mule", "Mineshaft", "Outlaw",
              "Prospector", "Rattler", "Roadrunner", "Scorpion", "Thunder", "Tin Kettle", "Wagon Wheel", "Windmill"),
             dict(hairpin="{} Hairpin", chicane="{} Chicane", ess="{} Esses", long="{} Bowl", fast="{} Sweep", brow="{} Rise", hollow="{} Wash",
                  falling="{} Drop", plain="{} Corner")),
    "street": (("Bakery", "Brewery", "Clocktower", "Customs House", "Ferry", "Fishmarket", "Fountain", "Grain Store", "Library", "Museum",
                "Old Bank", "Opera", "Post Office", "Ropeworks", "Theatre", "Town Hall", "Tram Depot"),
               dict(hairpin="{} Hairpin", chicane="{} Chicane", ess="{} Esses", long="{} Curve", fast="{} Sweep", brow="{} Hill", hollow="{} Dip",
                    falling="{} Drop", plain="{} Corner")),
}


def name_corners(corners, m, seed: int, variant: int, character: str, biome: str, most=7):
    """Name the corners a driver would remember. m: circuit_quality.measure() of the finished road."""
    words, forms = _CORNERS["street" if character == "street" else biome]; order = stream(seed, variant, 0xC0E).permutation(len(words))
    T = m["trace"]; n = len(T["v"]); cs = m["corners"]; near = lambda c, a, lo, hi: lo <= ((c["at"] - a + n // 2) % n - n // 2) * T["mean"] <= hi
    marks = []
    for k, (o, c) in enumerate(zip(corners, cs)):
        slope = float(T["slope"][(c["at"] + np.arange(-6, 7)) % n].mean()); kind, worth = "plain", .2 + c["drop"] / 160 + (.6 if k == 0 else 0)
        if c["deg"] > 30 and c["v"] > Q.FAST:
            kind, worth = "fast", max(worth, .5 + c["g"] / 4)
        if c["s"] > 105 and c["deg"] > 85 and c["v"] > 92:
            kind, worth = "long", 1. + c["s"] / 400
        if o["type"] == "ess":
            kind, worth = "ess", 1.05
        if any(near(c, a, 0, 120) for a, _ in T["blind"]) and c["deg"] > 28 and c["v"] > 80:
            kind, worth = "brow", max(worth, 1.0)
        if any(near(c, a, -70, 110) for a, _ in T["hollows"]) and c["deg"] > 25 and c["v"] > 110:
            kind, worth = "hollow", max(worth, 1.1)
        if o["type"] == "chicane":
            kind, worth = "chicane", max(worth, .9)
        if o["type"] == "hairpin" or c["deg"] > 128 and c["v"] < 84:
            kind, worth = "hairpin", max(worth, 1.15)
        if slope < -.065 and c["v"] < 126 and c["deg"] > 40:
            kind, worth = "falling", max(worth, 1.3)
        marks.append((worth, k, kind))
    taken, used, names = set(), 0, {}
    for worth, k, kind in sorted(marks, key=lambda x: (-round(x[0], 4), x[1])):
        beside = {(k - 1) % len(cs), (k + 1) % len(cs)}
        if len(names) >= most or worth < .55 or sum(x == kind for x in taken) or kind in ("ess", "chicane") and beside & set(names):
            continue                                         # one corner of a kind; the rest keep their numbers
        name = forms[kind].format(words[int(order[used % len(order)])]); used += 1
        names[k] = name; taken = taken | {kind}
    for k, name in names.items():
        corners[k]["name"] = name
    return names


# ---------------------------------------------------------------- 1. polygon helpers
def seg_dist(P):
    """Min distance between non-adjacent edges of a closed polygon (0 if it crosses itself)."""
    n = len(P); A = P; B = np.roll(P, -1, 0); D = B - A
    i, j = np.triu_indices(n, 2)
    ok = ~((i == 0) & (j == n - 1)); i, j = i[ok], j[ok]

    def cr(a, b):
        return a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]

    o1 = cr(D[i], A[j] - A[i]) * cr(D[i], B[j] - A[i]); o2 = cr(D[j], A[i] - A[j]) * cr(D[j], B[i] - A[j])
    if ((o1 < 0) & (o2 < 0)).any():
        return 0.0

    def pd(p, a, d):
        t = np.clip(((p - a) * d).sum(1) / np.maximum((d * d).sum(1), 1e-9), 0, 1)
        return np.hypot(*(p - a - d * t[:, None]).T)

    return float(np.min([pd(A[i], A[j], D[j]).min(), pd(B[i], A[j], D[j]).min(),
                         pd(A[j], A[i], D[i]).min(), pd(B[j], A[i], D[i]).min()]))


def edges(P):
    return np.hypot(*(np.roll(P, -1, 0) - P).T)


def _area2(P):
    return float(P[:, 0] @ np.roll(P[:, 1], -1) - P[:, 1] @ np.roll(P[:, 0], -1))


# ---------------------------------------------------------------- 2. the story of the lap
# Metres of straight road between two corners: least, wanted from..to, most. The named straights take their
# range from the character and may differ from what was wanted by a fifth when the loop is closed.
GAPS = dict(inside=(6, 7, 26, 44), link=(28, 70, 150, 270), run=(140, 180, 290, 480), block=(90, 110, 210, 300))


def _v(lo, hi, R, tag="", kind="single", s=1, gap="inside"):
    """One corner of a piece: degrees from..to, radius from..to, turning with (1) or against (-1) its piece."""
    return dict(a=(lo, hi), R=R, tag=tag, kind=kind, s=s, gap=gap)


def _piece(rng, name, C, taste):
    """The corners of one piece of the story. Radii: with the car of the game a bend of 95 m on the
    line is taken at 150 to 160 km/h, one of 170 m at 200."""
    pick = lambda *x: x[int(rng.integers(len(x)))]
    if name == "hairpin":
        return [_v(138, 164, (19.5, 27), "hairpin")]
    if name == "tight":
        return [_v(74, 112, (22, 38), kind=pick("single", "opening", "tightening"))]
    if name == "square":                                    # a street corner
        return [_v(82, 97, (21, 36))]
    if name == "chicane":
        a = rng.uniform(46, 64)
        return [_v(a - 3, a + 3, (21, 31), "chicane"), _v(a - 9, a + 5, (21, 31), "chicane", s=-1)]
    if name == "flick":                                     # two short bends hard after each other, for a road that falls off a hill
        return [_v(54, 80, (23, 34), "flick"), _v(54, 80, (23, 34), "flick", s=-1)]
    if name == "esses":                                     # each exit places the car for the next, and no two bends are alike
        m = int(rng.integers(3, 5)) + ("rhythm" in taste["marks"]); r = rng.uniform(*C["ess"]); trend = rng.uniform(.80, 1.28); out = []
        for i in range(m):
            lo, hi = (28, 60) if i in (0, m - 1) else (46, 88)
            out.append(_v(lo, hi, (.9 * r * trend ** i, 1.1 * r * trend ** i), "ess", pick("single", "opening", "tightening"), 1 - 2 * (i % 2)))
        return out
    if name == "sweep":
        return [_v(30, 78, (105, 230), "sweep", pick("single", "opening", "tightening"))]
    if name == "sweeps":                                    # the road swings one way and back, both bends nearly flat out
        return [_v(28, 66, (105, 205), "sweep", pick("single", "tightening"), gap="link"), _v(28, 66, (105, 205), "sweep", pick("single", "opening"), -1)]
    if name == "loaded":                                    # the corner everybody talks about: 300 to 650 m under load
        return [_v(105, 164, (62, 92), "bowl") if C is CHARACTERS["stadium"] else _v(105, 164, (95, 165), "lobe", taste["lobe"])]
    if name == "medium":
        return [_v(56, 112, (36, 80), kind=pick("single", "opening", "tightening", "tightening"))]
    if name == "opener":                                    # a fast first corner; the grid stays 15 m wide through it
        return [_v(48, 92, (80, 150), "opener", kind=pick("single", "opening"))]
    if name == "falloff":                                   # a slow corner, and at once a second that leans the wrong way
        s = pick(1, 1, -1)
        return [_v(62, 100, (24, 34)), _v(56, 104, (33, 48), "odd", s=s)]
    if name == "double":
        return [_v(135, 160, (40, 62), kind=taste["double"])]
    if name == "complex":                                   # a chain of medium corners
        signs = pick((1, 1), (1, -1), (1, 1, -1), (1, -1, 1), (1, -1, -1))
        return [_v(52, 104, (34, 68), kind=pick("single", "opening", "tightening", "tightening"), s=x, gap="link") for x in signs[:-1]] + [_v(52, 104, (34, 68), s=signs[-1])]
    if name == "decider":                                   # the exit onto a straight: opening, so the throttle goes down early or too early
        return [_v(60, 124, (42, 88), kind=pick("opening", "opening", "opening", "single"))]
    raise ValueError(name)


def _story(rng, C, taste):
    """The lap as corners in driving order from the first one after the start straight: (corners, what
    follows each: a named gap). The seed's principles choose among the alternatives and add what is missing."""
    marks = taste["marks"]; told = []; stops = {"hairpin", "tight", "square", "chicane"}; pools = {x: [a.split() for a in C[x]] for x in ("long", "short")}
    acts = []
    for x in rng.permutation(C["plan"]):                    # acts in any order, none of them twice
        acts.append(pools[x].pop(int(rng.integers(len(pools[x])))))
    for want, piece in (("rhythm", "esses"), ("great", "loaded")):
        if want in marks and not any(piece in t.rstrip("?").split("|") for a in acts for t in a):
            acts[int(rng.integers(len(acts)))] += ["=link", piece]
    if rng.uniform() < .6 * C["against"] and not any("falloff" in a for a in acts):
        soft = [(a, i) for a in acts for i, t in enumerate(a) if t.rstrip("?") in ("medium", "complex", "square")]
        if soft:                                            # a slow corner and one behind it that leans the wrong way
            a, i = soft[int(rng.integers(len(soft)))]; a[i] = "falloff"
    for a in acts:                                          # a long act often does without one of its pieces: real laps breathe between their corners
        spare = [i for i in range(1, len(a) - 1) if a[i].rstrip("?") in ("sweep", "sweeps", "medium", "complex", "flick", "square", "tight")]
        if len(a) >= 5 and spare and rng.uniform() < .6:
            i = spare[int(rng.integers(len(spare)))]; del a[i:i + 2]
    if rng.uniform() < C["opener"]:
        acts[0] = ["opener", "=link" if rng.uniform() < .5 else "=run"] + acts[0]
    later = [g for g in ("=st2", "=st3") if C[g[1:]]]; lap = []
    for gap, act in zip(["=main"] + [later[int(x)] for x in rng.permutation(len(later))], acts):
        lap += [gap, *act]
        if act[-1] not in ("hairpin|tight", "tight", "medium") or rng.uniform() < .6:      # else that corner leads onto the straight itself
            lap += ["=link", "decider"]
    if taste["pair"]:                                       # a second stop 5 to 12 s after the first, each after a real straight
        at = next(i for i, t in enumerate(lap) if t[0] != "=" and set(t.rstrip("?").split("|")) & stops)
        lap[at + 1:at + 1] = ["=answer", "tight|hairpin" if C is not CHARACTERS["street"] else "square"]
    k = 0
    while k < len(lap):
        t = lap[k]; k += 1
        if t[0] == "=":
            told.append(t[1:]); continue
        options = t.rstrip("?").split("|"); forced = [o for o, m in (("esses", "rhythm"), ("loaded", "great")) if o in options and m in marks]
        if t.endswith("?") and not forced and rng.uniform() < .5:
            k += 1; continue                                # left out, with the link that led on from it
        told.append(_piece(rng, forced[0] if forced else options[int(rng.integers(len(options)))], C, taste))
    V, after, turns = [], [], 0
    for x, gap in zip(told[1::2], told[2::2] + told[:1]):
        if x[0]["tag"] == "hairpin":                        # the second one is wider, so that it asks for another speed; a third is a corner
            x = [x[0], _v(134, 160, (40, 54), "", "opening"), _v(84, 116, (30, 42))][min(turns, 2):][:1]; turns += 1
        hand = len(after)
        for v in x:
            V.append(dict(v, hand=hand))
        for v in V[-len(x):-1]:
            after.append(v["gap"])
        after.append(gap)
    return V, after


def _close(U, base, want, lo, hi):
    """Lengths of the straight parts that close the loop, as near to what the story wants as their
    ranges allow: least squares over the two closing conditions, those that reach a limit held there."""
    g = want.copy(); free = np.ones(len(g), bool); room = (hi - lo) ** 2
    for _ in range(8):
        A = U[free] * room[free, None]; M = U[free].T @ A
        if abs(np.linalg.det(M)) < 1e-6 * max(1., np.abs(M).max()) ** 2:
            return None
        g[free] -= A @ np.linalg.solve(M, U.T @ (base + g))
        out = (g < lo - 1e-9) | (g > hi + 1e-9)
        if not out.any():
            return g
        g = np.clip(g, lo, hi); free &= ~out
        if free.sum() < 2:
            return None
    return None


def _outline(rng, C, taste):
    """Story -> polygon with a corner at every vertex: (P, tags, corner data) or (None, reason)."""
    V, after = _story(rng, C, taste); n = len(V); hands = max(v["hand"] for v in V) + 1; why = "angles do not add up"
    lo, hi = np.array([v["a"] for v in V]).T; rel = np.array([v["s"] for v in V]); tag = [v["tag"] for v in V]; kinds = [v["kind"] for v in V]
    length = rng.uniform(*C["length"]); mirror = rng.uniform() < .5
    for _ in range(36):                                     # which way each piece turns: the lap must turn round once, and close
        a = rng.uniform(lo, hi); sg = rel * np.where(rng.uniform(size=hands) < .7, 1, -1)[[v["hand"] for v in V]]; need = 360. - float(sg @ a)
        ramp = np.where(a < 125, rng.uniform(.24, .50, n), .28); R = np.exp(rng.uniform(np.log([v["R"][0] for v in V]), np.log([v["R"][1] for v in V])))
        want = np.array([rng.uniform(*(GAPS[g][1:3] if g in GAPS else (370, 500) if g == "answer" else C[g])) for g in after])
        cap = np.where(sg * need > 0, hi - a, a - lo)
        if cap.sum() < abs(need) + 1e-9:
            continue
        a = a + np.sign(need) * sg * cap * abs(need) / cap.sum(); th = sg * a * DEG; T = np.zeros((n, 2)); arcs = 0.
        for i in range(n):
            t = float(a[i] * DEG); R[i] = max(R[i], 1.03 * least_radius(t, tag[i]))
            if tag[i] == "lobe":
                R[i] = float(np.clip(R[i], 300. / t, 650. / t))
            seg, T[i] = _shape(kinds[i], t, float(ramp[i])); arcs += sum(l for _, _, l in seg) * R[i]
        base = R * T[:, 1] + np.roll(R * T[:, 0], -1)
        soft = np.array([g in GAPS and g != "inside" for g in after]); named = np.array([g not in GAPS for g in after])
        spec = np.array([GAPS[g][0::3] if g in GAPS else (.8 * w, 1.2 * w) for g, w in zip(after, want)])
        # stretch the links so that the lap comes out at the length this seed wants
        want[soft] = np.clip(want[soft] * np.clip((length - arcs - want[~soft].sum()) / want[soft].sum(), .55, 3.), spec[soft, 0], spec[soft, 1])
        U = _rot(np.cumsum(th)); g = _close(U, base, want, spec[:, 0], spec[:, 1]); why = "loop does not close"
        if g is None:
            continue
        P = np.vstack([[0., 0.], np.cumsum(U * (base + g)[:, None], 0)[:-1]]); why = "edges too close"
        if seg_dist(P) >= 34:
            break
    else:
        return None, why
    if mirror:                                              # the same story the other way round the map
        P = P * [1, -1]; th = -th
    bowl = next((i for i, t in enumerate(tag) if t in ("lobe", "bowl")), -1)
    return (P, tag, dict(th=th, kinds=kinds, ramps=ramp.tolist(), T=T, R=R, want=R, bowl=bowl, main=n - 1, soft=soft & ~named)), None


# ---------------------------------------------------------------- 3. curvature templates
ASYMMETRIC = ("late_double", "early_double")


def template(kind, th, a):
    """Unit-radius profile [(k0,k1,len)] turning exactly th radians. a = ramp length / radius."""
    a = min(a, .75 * th)
    if kind in ("tightening", "opening"):
        k1 = .32                                   # entry curvature relative to the apex
        ra, rb = min(.5, .4 * th), min(.45, .3 * th)
        mid = (th - .5 * k1 * ra - .5 * rb) / (.5 * (k1 + 1))
        seg = [(0, k1, ra), (k1, 1, mid), (1, 0, rb)]
        return seg if kind == "tightening" else [(b, c, l) for c, b, l in seg[::-1]]
    if kind in ASYMMETRIC:
        # Two unequal loads. Unwind between them without a straight. The
        # integral of curvature is th, so the usual tangent fit still applies.
        first, dip = .68, .26
        ramp, release, gap = min(a, .42, .2 * th), min(.38, .17 * th), .18 * th
        left = th - (ramp * (1 + first) + release * (1 + 2 * dip + first)) / 2 - dip * gap
        seg = [(0, first, ramp), (first, first, .42 * left / first), (first, dip, release),
               (dip, dip, gap), (dip, 1, release), (1, 1, .58 * left), (1, 0, ramp)]
        return seg if kind == "late_double" else [(b, c, l) for c, b, l in seg[::-1]]
    if kind in ("double", "triple"):
        k = 2 if kind == "double" else 3
        kr, m, r = .34, .50, min(a, .45)
        rem = th - r - 2 * (k - 1) * .5 * (1 + kr) * m
        if rem > .5:
            h = rem * (.80 if k == 2 else .74) / k; g = (rem - h * k) / (k - 1) / kr
            seg = [(0, 1, r), (1, 1, h)]
            for _ in range(k - 1):
                seg += [(1, kr, m), (kr, kr, g), (kr, 1, m), (1, 1, h)]
            return seg + [(1, 0, r)]
    return [(0, 1, a), (1, 1, th - a), (1, 0, a)]


_GX = np.array([-0.7745966692414834, 0, 0.7745966692414834]); _GW = np.array([5, 8, 5]) / 18


def integrate(seg, R, step=.5):
    """Positions from the origin, heading 0, turning left. Gauss-Legendre on each piece keeps the
    position error far below a micrometre."""
    out = [np.zeros((1, 2))]; x = y = h = 0.0
    for k0, k1, l in seg:
        if l <= 0:
            continue
        k0, k1, L = k0 / R, k1 / R, l * R
        m = max(2, int(math.ceil(L / step))); ds = L / m
        s = (np.arange(m) * ds)[:, None] + ds * (_GX + 1) / 2
        th = h + k0 * s + .5 * (k1 - k0) / L * s * s
        xs = x + np.cumsum((np.cos(th) * _GW).sum(1) * ds); ys = y + np.cumsum((np.sin(th) * _GW).sum(1) * ds)
        out.append(np.column_stack([xs, ys])); x, y, h = xs[-1], ys[-1], h + .5 * (k0 + k1) * L
    return np.vstack(out), h


@functools.lru_cache(4096)
def _shape(kind, th, a):
    """A template and its two tangent lengths at unit radius."""
    seg = template(kind, th, a); p, h = integrate(seg, 1.0, .25)
    x, y = p[-1]
    return seg, (x - y / math.tan(h), y / math.sin(h))


def least_radius(th, tag=""):
    """Smallest radius that still looks like a corner: a small change of direction needs a wide
    curve, or the road reads as a broken line (45 degrees: 31 m, 30: 62 m, 20: 126 m)."""
    return RMIN * max(1., ((42 if tag in ("chicane", "flick") else 60) * DEG / max(abs(th), 6 * DEG)) ** 1.75)


def _fit(e, T, R, least, floor):
    """Shrink radii above their least value until neighbouring tangents fit on their edge."""
    x = np.maximum(R - least, 0)
    for _ in range(80):
        used = x * T[:, 1] + np.roll(x * T[:, 0], -1)
        f = np.where(used > 0, np.minimum(1, (e - floor) / np.maximum(used, 1e-9)), 1)
        if f.min() > 1 - 1e-9:
            break
        x = x * np.minimum(f, np.roll(f, 1))
    return least + x


# ---------------------------------------------------------------- 4. links
_U = np.linspace(0, 1, 49); _SW = np.ones(49); _SW[1:-1:2] = 4; _SW[2:-1:2] = 2; _SW /= 3 * 48
_RISE = 3 * _U ** 2 - 2 * _U ** 3; _HUMP = 16 * _U ** 2 * (1 - _U) ** 2


def _links(A, hA, B, dh):
    """Curves from pose (A, hA) to B, turning dh, with zero curvature at both ends.
    heading(u) = hA + dh*rise(u) + b*hump(u); b is found so the curve points at B, then the length
    scales it to reach B. Returns b, length and peak curvature."""
    D = B - A; g = np.hypot(*D.T); aim = np.arctan2(D[:, 1], D[:, 0])
    rel = (hA - aim + math.pi) % (2 * math.pi) - math.pi
    b = -(rel + .5 * dh) / .5333
    for _ in range(12):
        h = rel[:, None] + dh[:, None] * _RISE + b[:, None] * _HUMP
        c, s = (np.cos(h) * _SW).sum(1), (np.sin(h) * _SW).sum(1)
        b = b - np.arctan2(s, c) / .5333
    h = rel[:, None] + dh[:, None] * _RISE + b[:, None] * _HUMP
    L = g / np.maximum((np.cos(h) * _SW).sum(1), 1e-6)
    k = (dh[:, None] * 6 * _U * (1 - _U) + b[:, None] * 32 * _U * (1 - _U) * (1 - 2 * _U)) / L[:, None]
    return b, L, k


def _rot(h):
    return np.column_stack([np.cos(h), np.sin(h)])


def _solve(P, tag, F, off, at):
    """Corners and links for one set of link bends: (plan or None, links that ask for too much)."""
    n = len(P); d = np.roll(P, -1, 0) - P; e = np.hypot(*d.T); head = np.arctan2(d[:, 1], d[:, 0])
    th = F["th"] + off - at
    bad = (np.sign(th) != np.sign(F["th"])) | (np.abs(th) < 12 * DEG) | (np.abs(th) > 166 * DEG)
    T = np.zeros((n, 2)); segs = [None] * n; least = np.full(n, RMIN)
    for i in range(n):
        if not bad[i]:
            segs[i], T[i] = _shape(F["kinds"][i], float(abs(th[i])), F["ramps"][i])
            least[i] = least_radius(th[i], tag[i])
    if bad.any():                                   # a corner was bent too far
        return None, bad | np.roll(bad, -1)
    floor = least * T[:, 1] + np.roll(least * T[:, 0], -1) + 6
    if (floor > e).any():
        return None, floor > e
    R = _fit(e, T, np.maximum(np.minimum(F["want"], F["R"] * 1.15), least), least, floor)
    hi, ho = np.roll(head, 1) + at, head + off
    A = P + _rot(ho) * (T[:, 1] * R)[:, None]; B = np.roll(P - _rot(hi) * (T[:, 0] * R)[:, None], -1, 0)
    dh = np.roll(at, -1) - off; weak = ((B - A) * _rot(head)).sum(1) < 4
    if weak.any():
        return None, weak
    b, L, k = _links(A, ho, B, dh)
    weak = (np.abs(k).max(1) > 1 / 95.) & ((np.abs(off) + np.abs(np.roll(at, -1))) > 1e-3)
    if weak.any():
        return None, weak
    return dict(F, th=th, T=T, R=R, segs=segs, hi=hi, ho=ho, A=A, b=b, dh=dh, L=L, k=k), weak


def _bend(rng, P, tag, F, C):
    """Roads laid with a ruler between perfect arcs are what gives a drawn circuit away: on laps of real ones a
    fifth of the road bends so gently that nobody calls it a corner. So most links bend a little, some of them one
    way and back; a named straight at most as much as still counts as straight (1/900 per metre), and the start
    straight not at all. Two corners close together that turn the same way often keep turning between them:
    one corner with two apexes.
    at[i] and off[i] rotate the road's heading at the entry and exit of corner i, so the corner itself
    turns th + off - at."""
    n = len(P); e = edges(P); gap = e - F["R"] * F["T"][:, 1] - np.roll(F["R"] * F["T"][:, 0], -1); amount = np.zeros(n); sway = np.zeros(n)
    for k in range(n):
        pick, amp, sg, both = rng.uniform(), rng.uniform(.55, 1.), 1 if rng.uniform() < .5 else -1, rng.uniform()
        a, b = np.sign(F["th"][k]), np.sign(F["th"][(k + 1) % n])
        if k == F["main"] or pick > C["wind"] or gap[k] < 24:
            continue
        if not F["soft"][k]:
            amount[k] = sg * amp * gap[k] / 1380
        elif a == b and gap[k] < 150 and both < .5:
            amount[k] = a * min(24 * DEG, (.5 + .5 * amp) * gap[k] / 210)
        elif gap[k] > 60 and both < .7:
            sway[k] = sg * amp * min(8 * DEG, gap[k] / 850)
        elif gap[k] > 60:
            amount[k] = sg * amp * min(24 * DEG, gap[k] / (330 if both > .94 else 560))
    for _ in range(8):
        plan, weak = _solve(P, tag, F, sway - amount / 2, np.roll(sway + amount / 2, 1))
        if plan or not (amount.any() or sway.any()):
            return plan
        for x in (amount, sway):
            x[weak | np.roll(weak, 1)] *= .5; x[np.abs(x) < 1 * DEG] = 0
    return _solve(P, tag, F, np.zeros(n), np.zeros(n))[0]


def _lay(P, tag, F, step):
    """Dense centreline and section list from polygon, corners and links."""
    n = len(P); pts, sec, s, err = [], [], 0.0, 0.0
    for i in range(n):
        R = F["R"][i]; h0 = F["hi"][i]; ui = np.array([math.cos(h0), math.sin(h0)])
        p, _ = integrate(F["segs"][i], R, step)
        sg = 1 if F["th"][i] > 0 else -1
        q = P[i] - ui * F["T"][i, 0] * R + p[:, :1] * ui + p[:, 1:] * (np.array([-ui[1], ui[0]]) * sg)
        err = max(err, float(np.hypot(*(q[-1] - F["A"][i]))))
        L = sum(l for _, _, l in F["segs"][i]) * R
        pts.append(q)
        sec.append(dict(s0=s, s1=s + L, kind=F["kinds"][i], tag="bowl" if i == F["bowl"] else tag[i],
                        dir=sg, deg=abs(F["th"][i]) / DEG, r=float(R)))
        s += L
        L = float(F["L"][i]); m = max(2, int(math.ceil(L / step))); ds = L / m
        u = ((np.arange(m) * ds)[:, None] + ds * (_GX + 1) / 2) / L
        h = F["ho"][i] + F["dh"][i] * (3 * u ** 2 - 2 * u ** 3) + F["b"][i] * 16 * u ** 2 * (1 - u) ** 2
        q2 = q[-1] + np.column_stack([np.cumsum((np.cos(h) * _GW).sum(1) * ds), np.cumsum((np.sin(h) * _GW).sum(1) * ds)])
        end = P[(i + 1) % n] - _rot(F["hi"][[(i + 1) % n]])[0] * F["T"][(i + 1) % n, 0] * F["R"][(i + 1) % n]
        fix = end - q2[-1]; err = max(err, float(np.hypot(*fix)))
        q2 = q2 + fix * (np.arange(1, m + 1) / m)[:, None]
        pts.append(q2[:-1])
        km = float(np.abs(F["k"][i]).max())
        sec.append(dict(s0=s, s1=s + L, kind="main" if i == F["main"] else "link", tag="", dir=0,
                        deg=float(F["dh"][i]) / DEG, r=1 / max(km, 1e-6)))
        s += L
    return np.vstack(pts), sec, s, err


def resample(p, spacing, s_from=0.0):
    q = np.vstack([p, p[:1]]); d = np.hypot(*np.diff(q, axis=0).T); s = np.concatenate([[0], np.cumsum(d)])
    n = max(64, int(round(s[-1] / spacing))); t = (np.arange(n) * s[-1] / n + s_from) % s[-1]
    return np.column_stack([np.interp(t, s, q[:, 0]), np.interp(t, s, q[:, 1])]), float(s[-1])


# ---------------------------------------------------------------- 5. speed model
def heading_rate(p, ds):
    d = np.roll(p, -1, 0) - p; h = np.arctan2(d[:, 1], d[:, 0])
    k = ((h - np.roll(h, 1) + math.pi) % (2 * math.pi) - math.pi) / ds
    return (np.roll(k, 1) + 2 * k + np.roll(k, -1)) / 4


def speeds(k, ds):
    """A good flying lap of the game's car on level ground: speed, brake flag, seconds. The bends are
    spread over 36 m, about what a racing line does to them; circuit_quality lays a real line."""
    v, _, _ = Q.drive(smooth(k, int(36 / ds) | 1), np.zeros(len(k)), np.zeros(len(k)), np.full(len(k), ds))
    return v, (np.roll(v, -1) ** 2 - v ** 2) / (2 * ds) < -3., float((ds / v).sum())


def runs(f):
    """Circular runs of True as (start, length)."""
    n = len(f)
    if f.all() or not f.any():
        return []
    z = int(np.argmin(f)); e = np.diff(np.concatenate([[0], np.roll(f, -z).astype(int), [0]]))
    return [((int(a) + z) % n, int(b - a)) for a, b in zip(np.nonzero(e == 1)[0], np.nonzero(e == -1)[0])]


def braking_zones(v, b, k, ds):
    """Braking events: (start, length, speed in, speed out, run before it in metres)."""
    n = len(v); out = []
    for s, m in runs(b):
        i, r = (s - 1) % n, 0
        while r < n and abs(k[i]) < 1 / 170. and not b[i]:
            r += 1; i = (i - 1) % n
        if m * ds >= 12:
            out.append((s, m, float(v[s]), float(v[(s + m) % n]), r * ds))
    return out


def long_runs(k, ds, least=190.):
    """How many well separated stretches are open enough to run flat out side by side. The game
    needs two for its drag-reduction zones and measures them like this (worker/public/js/ai-race.js),
    from 0.0045; the limit here leaves a margin for rounding."""
    n = len(k); got = []
    for a, m in sorted(runs(np.abs(k) < .0042), key=lambda r: -r[1]):
        mid = (a + m / 2) * ds; L = n * ds
        if m * ds >= least and all(abs((mid - x + L / 2) % L - L / 2) >= max(90., .08 * L) for x in got):
            got.append(mid)
    return len(got)


def passing_zones(z, sec, L, ds, s0=0.):
    """The braking events where a pass can happen, best first: a long run, a big drop in speed and a
    real corner at the end. s0 is where sample 0 lies in the sections' own distance."""
    def corner(q):
        end = (s0 + (q[0] + q[1]) * ds) % L
        c = min((c for c in sec if c["dir"]), key=lambda c: (c["s1"] - end + 8) % L)
        return c["deg"] if (end - c["s0"] + 12) % L < c["s1"] - c["s0"] + 20 else 0.

    ok = [q for q in z if (q[2] - q[3]) * 3.6 > 90 and q[4] > 210 and q[2] > 55 and corner(q) >= 45]
    return sorted(ok, key=lambda q: -((q[2] - q[3]) + .02 * min(q[4], 700)))


# ---------------------------------------------------------------- 6. candidates
def _band(x, lo, hi, soft):
    return max(0., lo - x, x - hi) / soft


def _clearance(p, ds, skip=100.):
    """Smallest distance to another leg, and how much of the lap has one beside it within 100 m."""
    n = len(p); a = np.arange(0, n, 2); d = (p[a, None, 0] - p[None, :, 0]) ** 2 + (p[a, None, 1] - p[None, :, 1]) ** 2
    i = np.abs(a[:, None] - np.arange(n)[None]); i = np.minimum(i, n - i) * ds; d[i < skip] = 1e9; near = math.sqrt(float(d.min()))
    d[i < 300] = 1e9
    return near, float((d.min(1) < 100 ** 2).mean())


def _start(p, sec, L):
    """Put the line on the main straight, 250 m or more before the first corner of the story."""
    m = next(i for i, s in enumerate(sec) if s["kind"] == "main"); after = sec[(m + 1) % len(sec)]
    run = sec[m]["s1"] - sec[m]["s0"]
    first = min(max(250., .56 * run), 600., run - START_HALF - 10)
    return p, sec, after, run, first, sec[m]["s1"] - first


LOOKS = 2.5         # points of the driven lap that one point of the map's looks is worth
LAP_MAX = 113.      # the guide car needs about 1.1 times this, and the referee stops a lap at 180 s
SPREAD = 900.       # farthest point of the lap from its middle: the land around it has to fit the grid


def candidate(rng, C, taste):
    """One plan, or (None, reason)."""
    got, why = _outline(rng, C, taste)
    if got is None:
        return None, why
    P, tag, F = got
    F = _bend(rng, P, tag, F, C)
    if F is None:
        return None, "links do not fit"
    p, sec, L, err = _lay(P, tag, F, 1.0)
    lo, hi = C["length"]
    if err > .01 or not max(3400, lo * .93) <= L <= min(5250, hi * 1.04):
        return None, "length"
    p, sec, t1, run, first, s0 = _start(p, sec, L)
    if run < 2 * START_HALF + 100 or first < 250:
        return None, "main straight too short"
    if t1["deg"] < 45 or t1["r"] > 68 and t1["tag"] != "opener":
        return None, "turn 1 is no real corner"
    q, _ = resample(p, 5.0, s0); ds = L / len(q); n = len(q)
    if np.hypot(*(q - q.mean(0)).T).max() > SPREAD:        # the land around it would need too many triangles
        return None, "too spread out"
    clr, legs = _clearance(q, ds)
    if clr < LEG_GAP + .5:
        return None, "legs too close"
    s = np.arange(n) * ds; far = (s > first + 60) & (s < L - (run - first) - 60)
    t = q[1] - q[-1]; t = t / np.hypot(*t); r = q[far] - q[0]
    lon, lat = np.abs(r @ t), np.abs(r @ np.array([t[1], -t[0]]))
    if ((lon < START_HALF + 25) & (lat < START_CLEAR)).any():
        return None, "start area not clear"
    k = heading_rate(q, ds); v, b, lap = speeds(k, ds)
    if lap > LAP_MAX:
        return None, "lap"
    if long_runs(smooth(k, 3), ds, 188.) < 2:
        return None, "one straight only"
    c = dict(P=P, tag=tag, F=F, L=L, err=err, clearance=clr, q=q, sec=sec, s0=s0)
    z = passing_zones(braking_zones(v, b, k, ds), sec, L, ds, s0)
    if len(z) < 2:
        return None, "one overtaking spot only"
    c["score"], c["info"] = _score(sec, L, lap, clr, legs, q, run, z, taste); c["steep"] = _banked_site(sec, z, L, ds, s0) is not None
    return c, None


def _hull(q):
    """How much of the lap runs along its own convex hull, and how far inside it the line is."""
    p = sorted(map(tuple, q[::3].tolist())); H = []
    for pts in (p, p[::-1]):
        h = []
        for x in pts:
            while len(h) > 1 and (h[-1][0] - h[-2][0]) * (x[1] - h[-2][1]) <= (h[-1][1] - h[-2][1]) * (x[0] - h[-2][0]):
                h.pop()
            h.append(x)
        H += h[:-1]
    H = np.array(H); E = np.roll(H, -1, 0) - H; r = q[:, None] - H[None]
    t = np.clip((r * E).sum(-1) / (E * E).sum(1), 0, 1); d = np.hypot(*np.moveaxis(r - E * t[..., None], -1, 0)).min(1)
    return float((d < 14).mean()), float(d[0])


def _score(sec, L, lap, clr, legs, q, run, z, taste):
    """How the map looks, and whether it is the kind of map this seed likes: cheap enough for every
    candidate. ranked() lets the best ones be driven, and the driven lap is what counts."""
    cs = [s for s in sec if s["dir"]]; n = len(cs); fold = 2 * math.pi * abs(_area2(q)) / L ** 2; hull, depth = _hull(q)
    flip = float(np.mean([cs[i]["dir"] != cs[i - 1]["dir"] for i in range(n)]))
    e = np.linalg.eigvalsh(np.cov(q.T)); slim = .5 * math.log(e[1] / e[0])
    s = .6 * (taste["inner"] and depth > 35) - 1.6 * _band(hull, .30, .58, .15) - 1.0 * _band(clr, 50, 1e9, 12)
    s -= 1.6 * min(abs(fold - taste["fold"]) / .07, 3.5) + 1.8 * min(abs(slim - taste["slim"]) / .5, 1.) + 2.2 * min(abs(legs - taste["legs"]) / .12, 2.)
    return s, dict(zones=len(z), corners=n, fold=round(fold, 3), slim=round(slim, 2), legs=round(legs, 2), hull=round(hull, 2), flip=round(flip, 2), main=round(run, 1), lap=round(lap, 1), clearance=round(clr, 1))


def taste_for(seed: int, variant: int, name: str):
    """What this seed likes, so that neighbours do not all pick one ideal: the outline, the shape of its
    long corners, a pass and an answer, and the two principles the lap is built around."""
    C = CHARACTERS[name]; r = stream(seed, variant, 5)
    taste = dict(inner=bool(r.uniform() < .55), fold=r.uniform(*C["fold"]), slim=r.uniform(.15, 1.5), marks=signature_for(seed, name))
    taste["legs"] = max(0., r.uniform(-.06, .36))         # some laps are folded, so that two roads run side by side
    taste["pair"] = "answer" in taste["marks"] or bool(r.uniform() < C["answer"])
    taste["lobe"] = ("single", "opening", "tightening", "double", *ASYMMETRIC)[int(r.integers(6))]
    taste["double"] = ("double", *ASYMMETRIC)[int(r.integers(3))]
    taste["street"] = STREET_MARKS[_slot(seed // len(NAMES), len(STREET_MARKS), 0x57E)]       # every block of six seeds has one street circuit
    return taste


def _banked_site(sec, z, L, ds, s0=0.):
    """The corner at the end of a passing zone that can carry a steep bank: wide enough for two lines, or None."""
    ends = [x for x in sec if x["dir"] and x["deg"] >= 75 and 24 < x["r"] < 60 and any(0 <= (x["s0"] - s0 + 30 - e[0] * ds) % L < e[1] * ds + 90 for e in z)]
    return max(ends, key=lambda x: x["deg"] * x["r"], default=None)


LAST = 7.5         # seconds: a last corner that takes longer than this only keeps the driver from the straight


def drags(m):
    """Seconds by which the last corner of a lap is too long."""
    return max(0., m["shape"]["cs"][-1]["t"] - LAST) if m["shape"]["cs"] else 0.


MARK = 5.           # points of the driven lap that a principle of the seed's signature is worth when the lap has it
PAIR = 9.           # the same for a pass and an answer, where the seed wants one


def ranked(seed: int, variant: int, name: str, batch: int, want=90, tries=2400, keep=7, driven=50):
    """Best candidates of one deterministic batch, best first."""
    C = CHARACTERS[name]; ok, why = [], {}; taste = taste_for(seed, variant, name)
    for t in range(tries):
        c, w = candidate(stream(seed, variant, 1, batch, t), C, taste)
        if c is None:
            why[w] = why.get(w, 0) + 1
            continue
        c["try"] = t; ok.append(c)
        if len(ok) >= want or t >= 900 and len(ok) >= want // 2:
            break
    ok.sort(key=lambda c: (-c["score"], c["try"])); valid = len(ok); ok = ok[:driven]
    for c in ok:                                     # drive the best ones and judge the lap itself
        n = len(c["q"]); L = c["L"]
        cs = [dict(o, i0=int(round((o["s0"] - c["s0"]) % L / L * n)) % n, i1=int(round((o["s1"] - c["s0"]) % L / L * n)) % n, type=_kind(o)) for o in c["sec"] if o["dir"]]
        m = Q.measure(c["q"], np.zeros(n), np.full(n, C["width"]), cs); c["drive"], c["parts"] = Q.score(m, name, hills=False)
        c["marks"] = sorted((Q.principles(m) | ({"banked"} if c["steep"] else set())) & set(taste["marks"]))
        c["whole"] = len(c["marks"]) == sum(x in PLAN_MARKS for x in taste["marks"])       # all that the plan can promise of the signature
        c["total"] = round(c["drive"] + LOOKS * c["score"] + MARK * len(c["marks"]) + PAIR * (taste["pair"] and m["pairs"] > 0) - 5 * drags(m), 6)
    ok.sort(key=lambda c: (not c["whole"], -c["total"], c["try"]))
    return ok[:keep], dict(tried=t + 1 if tries else 0, valid=valid, reject=why)


def _kind(o):
    """Corner type of a section before its neighbours are looked at."""
    if o["tag"] in ("chicane", "flick"):
        return "chicane"
    if o["tag"] == "ess":
        return "ess"
    if o["deg"] < 36 and o["r"] > 45:
        return "bend"
    return "hairpin" if o["deg"] >= 128 and o["r"] < 36 and o["kind"] == "single" else "double" if o["kind"] in ("triple", *ASYMMETRIC) else o["kind"]


# ---------------------------------------------------------------- 7. final plan
def rate_limit(w, rate):
    """Raise a circular profile just enough that it never changes faster than `rate` per sample."""
    w = w.tolist(); n = len(w)
    for rng_ in (range(2 * n), range(2 * n - 1, -1, -1)):
        prev = 0.
        for i in rng_:
            w[i % n] = prev = max(w[i % n], prev - rate)
    return np.array(w)


def smooth(a, w):
    """Circular moving average over an odd number of samples."""
    n = len(a); w = min(w, n - 1 | 1); c = np.cumsum(np.concatenate([[0.], a, a, a])); h = w // 2
    i = np.arange(n, 2 * n)
    return (c[i + h + 1] - c[i - h]) / w


LEAST = dict(mountain=11., street=11.)       # metres of road. The rules: 12, except on old and on street circuits


def _street_mark(want, sec, z, v, n, ds):
    """Where a street circuit gets the thing it is remembered for: {what: place}. The one the seed asks for, or
    the next one that finds a place."""
    L = n * ds; busy = np.zeros(n, bool)
    for a, m, *_ in z:
        busy[(a + np.arange(-int(25 / ds), m + int(15 / ds))) % n] = True
    for what in STREET_MARKS[STREET_MARKS.index(want):] + STREET_MARKS[:STREET_MARKS.index(want)]:
        if what == "blind wall":
            fast = [s for s in sec if s["dir"] and s["deg"] >= 40 and s["r"] >= 42 and START_HALF + 60 < s["s0"] < L - 300]
            if fast:
                s = max(fast, key=lambda s: v[int(s["s0"] / ds):int(s["s1"] / ds) + 1].min())
                return {what: (int(s["s0"] / ds), int((s["s1"] - s["s0"]) / ds), -s["dir"])}
            continue
        reach = 75 if what == "narrows" else 60; at = []
        for k, s in enumerate(sec):
            if s["dir"] or s["kind"] == "main" or s["s1"] - s["s0"] < reach + 40:
                continue
            for x in np.arange(s["s0"] + reach * .6, s["s1"] - reach * .5, 10.):
                i = int(x / ds)
                if START_HALF + 100 < x < L - START_HALF - 100 and not busy[(i + np.arange(-int(.4 * reach / ds), int(.7 * reach / ds))) % n].any():
                    at.append((v[i] * (1.3 if what == "rise" and s["s1"] - x < 80 else 1.), i))       # a rise is best just before a bend
        if at:
            return {what: max(at)[1]}
    return {}


def finish(c, seed: int, variant: int, name: str):
    """2.5 m samples from the line, random map rotation, speeds, bank limits and width."""
    C = CHARACTERS[name]; rng = stream(seed, variant, 2, c["try"])
    p, sec, L, _ = _lay(c["P"], c["tag"], c["F"], .4)
    p, sec, t1, run, first, s0 = _start(p, sec, L)
    a = rng.uniform(0, 2 * math.pi); R = np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]])
    q, _ = resample(p, DS, s0); q = (q - q.mean(0)) @ R; n = len(q); ds = L / n
    sec = sorted((dict(s, s0=(s["s0"] - s0) % L, s1=(s["s1"] - s0) % L) for s in sec), key=lambda s: s["s0"])
    k = heading_rate(q, ds); v, b, lap = speeds(k, ds)
    z = braking_zones(v, b, k, ds); pz = passing_zones(z, sec, L, ds)

    # Bank limit per corner: most lean 1 to 4 degrees, a great curve up to 10 % as the rules allow, and
    # here and there one leans the wrong way, so that the car wants to run wide. A seed with "banked"
    # in its signature gets one steeper, wider corner at the end of a straight, where two lines work.
    marks = signature_for(seed, name); steep = _banked_site(sec, pz, L, ds) if "banked" in marks else None
    bank = np.full(n, min(.03, C["bank"])); against = rng.uniform() < C["against"]
    odd = [s for s in sec if s["dir"] and s["tag"] in ("", "odd") and s is not steep and 35 < s["deg"] < 115 and 28 < s["r"] < 120 and 250 < s["s0"] < L - 250
           and v[(int(s["s0"] / ds) - np.arange(12)) % n].max() < 34.7]         # the rules: only where cars arrive at 125 km/h or less
    made = [s for s in odd if s["tag"] == "odd"]                # the story asked for one
    odd = made[0] if made else odd[int(rng.integers(len(odd)))] if against and odd else None
    for s in sec:
        if s["dir"]:
            great = s["tag"] in ("bowl", "lobe") or s["r"] >= 58 and s["deg"] > 95
            g = -rng.uniform(.020, .032) if s is odd else rng.uniform(.070, .098) if great and name != "street" else rng.uniform(.4, 1.) * C["bank"]
            g = rng.uniform(.108, .122) if s is steep else g
            m = int(((s["s1"] - s["s0"]) % L) / ds); s["bank"] = round(float(g), 4)
            bank[(int(s["s0"] / ds) - 14 + np.arange(m + 28)) % n] = g
    w = np.full(n, C["width"] + rng.uniform(-.3, .3))
    for s in sec:                                            # quick changes of direction on a narrower road
        if s["tag"] in ("ess", "flick"):
            w[(int(s["s0"] / ds) - 6 + np.arange(int(((s["s1"] - s["s0"]) % L) / ds) + 12)) % n] -= .8
    for e in pz:                                             # room to go side by side into a corner
        w[(e[0] - 24 + np.arange(e[1] + 34)) % n] += 1.8
    if steep:
        w[(int(steep["s0"] / ds) - 30 + np.arange(int(((steep["s1"] - steep["s0"]) % L) / ds) + 50)) % n] = 15.
    plans = features.design(name, sec, v, ds, w, bank, smooth(k, 15), stream(seed, variant, 6, c["try"]))
    if steep:                                                # whatever else was planned for this corner, its bank stays
        bank[(int(steep["s0"] / ds) - 14 + np.arange(int(((steep["s1"] - steep["s0"]) % L) / ds) + 28)) % n] = steep["bank"]
    w = smooth(w, 21)
    t1_end = int(((t1["s1"] - s0) % L) / ds)                 # grid width is held to turn 1
    i = np.arange(n)
    w[(i < t1_end + 6) | (i > n - 40)] = 15.                     # the rules: 15 m on the grid and through the first corner
    floor = np.full(n, LEAST.get(name, 12.)); street = _street_mark(taste_for(seed, variant, name)["street"], sec, z, v, n, ds) if name == "street" else {}
    if "narrows" in street:                                  # 1 m in 25 m, down to one car and a half
        j = (street["narrows"] + np.arange(-int(75 / ds), int(75 / ds) + 1)) % n; w[j] = floor[j] = NARROW
    w = np.clip(rate_limit(np.clip(w, floor, 15.), .040 * ds), floor, 15.)
    c = dict(c, **street, street=next(iter(street), None), style=name, xz=q, sec=sec, L=L, ds=ds, k=k, v=v, brk=b, lap=lap, zones=z, passing=pz, bank=smooth(bank, 25),
             width=w, main=run, first=first, plans=plans, marks=marks, steep=steep)
    return c


def corner_list(c, n):
    """Corners for the TRX1 chunk, in lap order from the line."""
    L, ds, v, k = c["L"], c["ds"], c["v"], c["k"]; out = []
    for s in c["sec"]:
        kink = not s["dir"]
        if kink and (s["kind"] == "main" or abs(s["deg"]) < 14 or s["r"] > 420):
            continue
        i0 = int(round(s["s0"] / ds)) % n; m = max(3, int(round(((s["s1"] - s["s0"]) % L) / ds)))
        idx = (i0 + np.arange(m)) % n
        turn = s["dir"] or (1 if s["deg"] > 0 else -1)
        ka = np.abs(smooth(k, 3))[idx]; mid = np.flatnonzero(ka > .97 * ka.max())
        apex = int(idx[int(mid[len(mid) // 2])])
        t = s["kind"]
        t = ("bend" if kink or (s["deg"] < 36 and s["r"] > 45) else "hairpin" if s["deg"] >= 128 and s["r"] < 36 and t == "single"
             else "double" if t in ("triple", *ASYMMETRIC) else t)
        back = v[(i0 - np.arange(0, int(160 / ds))) % n]
        out.append(dict(i0=i0, apex=apex, i1=int((i0 + m) % n), dir=int(-turn), type=t, deg=round(abs(float(s["deg"])), 1),
                        r=round(float(s["r"]), 1), vIn=round(float(back.max()), 1), vApex=round(float(v[idx].min()), 1),
                        tag=s["tag"]))
    m = len(out)                                             # linked alternating corners
    link = [((out[(i + 1) % m]["i0"] - out[i]["i1"]) % n) * ds < 45 and out[i]["dir"] != out[(i + 1) % m]["dir"] for i in range(m)]
    for i in range(m):
        o = out[i]
        if o["type"] not in ("single", "bend") or not (link[i] or link[i - 1]):
            continue
        chain = 1 + (link[i] and 1 + link[(i + 1) % m]) + (link[i - 1] and 1 + link[i - 2])
        if o["tag"] == "chicane" or (chain == 2 and o["r"] < 45 and o["type"] == "single" and
                                     out[(i + 1) % m if link[i] else i - 1]["r"] < 45):
            o["type"] = "chicane"
        elif o["tag"] == "ess" or chain >= 3:
            o["type"] = "ess"
    return out
