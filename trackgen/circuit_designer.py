#!/usr/bin/env python3
"""Circuit designer, part 1: the plan view (numpy only).

Every seed gets a character (power, technical, flowing, stadium, mountain, street) and that
character decides what kind of lap is drawn:

  1. grow a cluster of Voronoi cells; its boundary is one simple closed polygon
  2. edit it like a designer: one long main straight, hairpin arms, esses, sweepers, chicanes,
     kinks, a bowl
  3. every polygon vertex becomes a corner with an exact curvature template (single, tightening,
     opening, equal or unequal double apex, or triple apex)
  4. the links between corners are bent into long arcs and lazy S-curves whose curvature is zero
     where they meet a corner; only the main straight and some street blocks stay straight
  5. many candidates are scored on a simulated speed profile and returned best first

terrain.py puts the plan into rolling country, circuit_build.py adds barriers, places for people,
the mesh and the gates.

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

# lattice hex|square. cells, compact, stretch: size and growth bias of the cell cluster (low
# compact gives fingers, so the lap folds back on itself). lmin: shortest edge of the first outline.
# slow/med/fast: radius ranges, mix their shares; with the car of the game they are taken below 110,
# at 110 to 175 and above 175 km/h. signature: how much a seed likes each kind of remarkable corner,
# pick: how many kinds it gets (circuit_quality.TARGETS says what comes out). vmean: km/h of a good lap. wind: how far links bend. straight: chance that a link stays straight, blocks: how many may.
# loaded: chance of one long corner of 60 m radius or more. climb: gradient of the hills a driver should
# remember, against: chance of a corner that leans the wrong way, hills: how many of them, grade: the steepest allowed.
CHARACTERS = {
    "power": dict(
        lattice="hex", jitter=.75, stretch=(1.2, 3.0), cells=(4, 7), compact=(-1.4, .4), lmin=170,
        length=(3700, 4450), corners=(8, 12), main=(880, 1250), slow=(19, 30), med=(46, 88), fast=(115, 240),
        mix=(.22, .30, .48), esses=(0, 1), sweepers=(0, 1), chicanes=(0, 1), bow=.20, bowl=0,
        signature=dict(lobe=.9, arm=.5, chicane=.6, ess=.4, sweep=.8), pick=2,
        loaded=0.75, blocks=1, compound=.45, fill=0.85, wind=.95, straight=.25, zones=(3, 6), vmean=(196, 235), fold=(.20, .38),
        width=13.4, bank=.055, against=0.3, relief=(14, 24), grade=.095, climb=.070, hills=3, wave=(620, 900)),
    "technical": dict(
        lattice="hex", jitter=.80, stretch=(1.0, 1.9), cells=(7, 13), compact=(-2.0, -.4), lmin=95,
        length=(3150, 3900), corners=(12, 17), main=(560, 800), slow=(19, 29), med=(40, 80), fast=(95, 170),
        mix=(.36, .42, .22), esses=(0, 1), sweepers=(0, 0), chicanes=(0, 1), bow=.25, bowl=0,
        signature=dict(flick=.7, lobe=.8, arm=.8, ess=.8), pick=3,
        loaded=0.6, blocks=0, compound=.65, fill=0.65, wind=1.05, straight=.10, zones=(2, 5), vmean=(160, 190), fold=(.16, .30),
        width=12.2, bank=.06, against=0.7, relief=(18, 30), grade=.115, climb=.090, hills=4, wave=(440, 680)),
    "flowing": dict(
        lattice="hex", jitter=.70, stretch=(1.1, 2.4), cells=(5, 11), compact=(-1.9, -.2), lmin=130,
        length=(3700, 4450), corners=(10, 15), main=(600, 880), slow=(21, 34), med=(58, 108), fast=(125, 260),
        mix=(.18, .42, .40), esses=(0, 1), sweepers=(0, 1), chicanes=(0, 0), bow=.35, bowl=0,
        signature=dict(ess=1.0, lobe=.8, sweep=.7, arm=.4), pick=3,
        loaded=0.9, blocks=0, compound=.65, fill=0.85, wind=1.15, straight=.05, zones=(2, 4), vmean=(196, 232), fold=(.18, .36),
        width=13.0, bank=.07, against=0.4, relief=(24, 38), grade=.115, climb=.095, hills=4, wave=(560, 820)),
    "stadium": dict(
        lattice="hex", jitter=.60, stretch=(1.0, 2.4), cells=(5, 9), compact=(-1.6, .5), lmin=100,
        length=(3200, 3950), corners=(9, 14), main=(740, 1080), slow=(19, 30), med=(42, 80), fast=(100, 190),
        mix=(.25, .35, .40), esses=(0, 1), sweepers=(0, 0), chicanes=(0, 1), bow=.25, bowl=1,
        signature=dict(lobe=1.0, arm=.6, ess=.6, chicane=.6, sweep=.4), pick=2,
        loaded=1, blocks=1, compound=.55, fill=0.80, wind=1.00, straight=.15, zones=(3, 5), vmean=(172, 208), fold=(.22, .40),
        width=13.6, bank=.055, against=0.3, relief=(8, 14), grade=.070, climb=.050, hills=2, wave=(520, 760)),
    "mountain": dict(
        lattice="hex", jitter=.85, stretch=(1.4, 2.8), cells=(7, 13), compact=(-2.2, -.6), lmin=85,
        length=(3400, 4350), corners=(12, 18), main=(560, 780), slow=(19, 29), med=(42, 88), fast=(105, 210),
        mix=(.32, .38, .30), esses=(0, 1), sweepers=(0, 1), chicanes=(0, 0), bow=.30, bowl=0,
        signature=dict(flick=.9, arm=.9, lobe=.7, ess=.6, sweep=.6), pick=3,
        loaded=0.7, blocks=0, compound=.60, fill=0.60, wind=1.20, straight=.03, zones=(2, 4), vmean=(168, 206), fold=(.16, .32),
        width=11.9, bank=.07, against=0.7, relief=(34, 50), grade=.130, climb=.110, hills=5, wave=(760, 1150)),
    "street": dict(
        lattice="square", jitter=.16, stretch=(1.2, 2.6), cells=(5, 11), compact=(-1.7, .0), lmin=120,
        length=(3200, 3950), corners=(11, 17), main=(720, 1000), slow=(19, 27), med=(30, 58), fast=(85, 160),
        mix=(.42, .32, .26), esses=(0, 0), sweepers=(0, 1), chicanes=(0, 1), bow=.30, bowl=0,
        signature=dict(chicane=.9, sweep=.8, flick=.5, ess=.3, arm=.3), pick=2,
        loaded=0.4, blocks=3, compound=.25, fill=.35, wind=.45, straight=.50, zones=(3, 6), vmean=(158, 192), fold=(.18, .38),
        width=11.8, bank=.02, against=0.5, relief=(4, 7), grade=.045, climb=0, hills=0, wave=(560, 820)),
}
NAMES = list(CHARACTERS)
BIOMES = ("alpine", "eifel", "moab")
BIOME_WEIGHTS = {
    "power": (.28, .34, .38), "technical": (.38, .34, .28), "flowing": (.22, .60, .18),
    "stadium": (.30, .36, .34), "mountain": (.50, .06, .44), "street": (.38, .30, .32),
}


def stream(seed: int, variant: int, *tag: int) -> np.random.Generator:
    """Independent random stream for one purpose of one seed."""
    seed = int(seed) & 0xFFFFFFFFFFFFFFFF
    return np.random.default_rng([seed & 0xFFFFFFFF, seed >> 32, int(variant) & 0xFFFFFFFF, *tag])


def character_for(seed: int) -> str:
    """Shuffled blocks of six, so rotations next to each other never share a character."""
    block, slot = divmod(int(seed), len(NAMES))

    def perm(b):
        return np.random.default_rng([b & 0xFFFFFFFF, 0x5EED]).permutation(len(NAMES))

    p = perm(block)
    if p[0] == perm(block - 1)[-1]:
        p[[0, 1]] = p[[1, 0]]          # keeps the last entry, so the next block's test stays right
    return NAMES[p[slot]]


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
        if c["deg"] > 30 and c["v"] > 175:
            kind, worth = "fast", max(worth, .5 + c["g"] / 5)
        if c["s"] > 105 and c["deg"] > 85 and c["v"] > 110:
            kind, worth = "long", 1. + c["s"] / 400
        if o["type"] == "ess":
            kind, worth = "ess", 1.05
        if any(near(c, a, 0, 120) for a, _ in T["blind"]) and c["deg"] > 28 and c["v"] > 95:
            kind, worth = "brow", max(worth, 1.0)
        if any(near(c, a, -70, 110) for a, _ in T["hollows"]) and c["deg"] > 25 and c["v"] > 130:
            kind, worth = "hollow", max(worth, 1.1)
        if o["type"] == "chicane":
            kind, worth = "chicane", max(worth, .9)
        if o["type"] == "hairpin" or c["deg"] > 128 and c["v"] < 100:
            kind, worth = "hairpin", max(worth, 1.15)
        if slope < -.065 and c["v"] < 150 and c["deg"] > 40:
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


# ---------------------------------------------------------------- 1. cell cluster
class _Cells(dict):
    """Voronoi cells, computed when first asked for (growth only visits the middle of the lattice).
    cells[i] = (vertices CCW, neighbour label of edge k = v[k]->v[k+1]); labels < 0 are the box."""

    def __init__(self, sites, half):
        super().__init__()
        self.sites, self.half = sites.tolist(), half
        self.d2 = ((sites[:, None] - sites[None]) ** 2).sum(-1)

    def __missing__(self, i):
        px, py = self.sites[i]; h = self.half; d2 = self.d2[i]
        V = [(-h, -h), (h, -h), (h, h), (-h, h)]
        lab = [-1, -2, -3, -4]; reach = 1e9
        order = np.argsort(d2, kind="stable")[1:]
        for j, dist in zip(order.tolist(), d2[order].tolist()):
            if dist > reach:
                break
            qx, qy = self.sites[j]
            a, b = qx - px, qy - py
            c = 0.5 * (qx * qx + qy * qy - px * px - py * py)
            s = [a * x + b * y - c for x, y in V]
            if max(s) <= 0:
                continue
            NV, NL, m = [], [], len(V)
            for k in range(m):
                k1 = (k + 1) % m
                if (s[k] <= 0) != (s[k1] <= 0):
                    t = s[k] / (s[k] - s[k1])
                    cut = (V[k][0] + t * (V[k1][0] - V[k][0]), V[k][1] + t * (V[k1][1] - V[k][1]))
                if s[k] <= 0:
                    NV.append(V[k]); NL.append(lab[k])
                    if s[k1] > 0:
                        NV.append(cut); NL.append(j)
                elif s[k1] <= 0:
                    NV.append(cut); NL.append(lab[k])
            V, lab = NV, NL
            reach = 4 * max([(x - px) ** 2 + (y - py) ** 2 for x, y in V])
        self[i] = V, lab
        return self[i]


def _sites(rng, C):
    n = 9
    g = np.arange(n) - (n - 1) / 2
    x, y = np.meshgrid(g, g)
    x = x.astype(float); y = y.astype(float)
    if C["lattice"] == "hex":
        x[::2] += 0.5
        y *= math.sqrt(3) / 2
    p = np.column_stack([x.ravel(), y.ravel()])
    p += rng.uniform(-.5, .5, p.shape) * C["jitter"]
    st = math.sqrt(rng.uniform(1.0, 1.0 + (C["stretch"][1] - 1) * .5))
    p[:, 0] *= st; p[:, 1] /= st
    a = rng.uniform(0, math.pi)
    return p @ np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]]), a


def _grow(rng, sites, cells, C, axis):
    """Add cells one by one. A cell may join only if it meets the cluster in exactly one arc, so
    the cluster never gets a hole and its boundary stays one simple loop."""
    want = int(rng.integers(C["cells"][0], C["cells"][1] + 1))
    comp = rng.uniform(*C["compact"])
    ratio = rng.uniform(*C["stretch"])
    ax = np.array([math.cos(axis), math.sin(axis)])
    S = {int(np.argmin((sites ** 2).sum(1)))}
    while len(S) < want:
        c0 = sites[sorted(S)].mean(0)
        cand, w = [], []
        for c in sorted({j for i in S for j in cells[i][1] if j >= 0 and j not in S}):
            lab = cells[c][1]
            if min(lab) < 0:
                continue
            f = [j in S for j in lab]
            if sum(f[k] != f[k - 1] for k in range(len(f))) != 2:
                continue
            r = sites[c] - c0
            u = r @ ax; v2 = max(0.0, float(r @ r - u * u))
            cand.append(c)
            w.append(comp * 1.3 * (sum(f) - 1) - .55 * math.sqrt(v2) * (ratio - 1) - .12 * abs(u) + rng.gumbel() * .8)
        if not cand:
            return None
        S.add(cand[int(np.argmax(w))])
    return S


def _boundary(S, cells):
    nxt, pt = {}, {}
    for i in sorted(S):
        V, lab = cells[i]
        m = len(V)
        for k in range(m):
            if lab[k] in S:
                continue
            a = frozenset((i, lab[k - 1], lab[k])); b = frozenset((i, lab[k], lab[(k + 1) % m]))
            if a in nxt:
                return None
            nxt[a] = b; pt[a] = V[k]
    k0 = min(nxt, key=sorted); k, out = k0, []
    for _ in range(len(nxt)):
        out.append(pt[k]); k = nxt.get(k)
        if k is None:
            return None
        if k == k0:
            break
    return np.array(out) if len(out) == len(nxt) else None


# ---------------------------------------------------------------- 2. polygon helpers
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


def deflect(P):
    d = np.roll(P, -1, 0) - P
    h = np.arctan2(d[:, 1], d[:, 0])
    return (h - np.roll(h, 1) + math.pi) % (2 * math.pi) - math.pi


def edges(P):
    return np.hypot(*(np.roll(P, -1, 0) - P).T)


def _chord_free(P, k):
    """Does the polygon stay simple when vertex k goes? Only the new edge can cross another one."""
    n = len(P); a, b = P[k - 1], P[(k + 1) % n]; i = (k + 2 + np.arange(n - 4)) % n; A, B = P[i], P[(i + 1) % n]; d, e = b - a, B - A
    side = lambda p: d[0] * (p[:, 1] - a[1]) - d[1] * (p[:, 0] - a[0])
    other = lambda p: e[:, 0] * (p[1] - A[:, 1]) - e[:, 1] * (p[0] - A[:, 0])
    return not ((side(A) * side(B) <= 0) & (other(a) * other(b) <= 0)).any()


def _thin(P, target):
    """Drop the least significant vertices while the polygon stays simple."""
    while len(P) > target:
        a, c = np.roll(P, 1, 0), np.roll(P, -1, 0)
        ar = np.abs((P - a)[:, 0] * (c - a)[:, 1] - (P - a)[:, 1] * (c - a)[:, 0])
        for k in np.argsort(ar, kind="stable"):
            if _chord_free(P, int(k)):
                P = np.delete(P, k, 0)
                break
        else:
            return P
    return P


def _long_edge(rng, P, want):
    """Replace a run of vertices by its chord to make one edge of about `want` metres."""
    n = len(P); best = []
    for i in range(n):
        for m in range(1, min(5, n - 4)):
            j = (i + m) % n
            L = float(np.hypot(*(P[j] - P[i])))
            if L < .85 * want or L > 1.35 * want:
                continue
            Q = np.delete(P, [(i + k) % n for k in range(1, m)], 0)
            if len(Q) < 5 or seg_dist(Q) < 44:
                continue
            best.append((abs(L - want) / want + .25 * m + .3 * rng.uniform(), len(best), Q))
    return min(best)[2] if best else None


def _merge_short(P, lmin):
    while len(P) > 5:
        e = edges(P); k = int(np.argmin(e))
        if e[k] >= lmin:
            return P
        th = np.abs(deflect(P)); j = (k + 1) % len(P)
        P = np.delete(P, k if th[k] < th[j] else j, 0)
    return P


def _cut_tips(P, w=58.0, lim=160 * DEG):
    """A vertex sharper than `lim` becomes a two-vertex hairpin about w metres wide."""
    for _ in range(6):
        th = deflect(P); k = int(np.argmax(np.abs(th)))
        if abs(th[k]) < lim:
            return P
        inner = math.pi - abs(th[k]); c = 0.5 * w / math.sin(inner / 2)
        e = edges(P); c = min(c, .45 * e[k], .45 * e[k - 1])
        a, v, b = P[k - 1], P[k], P[(k + 1) % len(P)]
        P = np.vstack([P[:k], v + (a - v) / np.hypot(*(a - v)) * c, v + (b - v) / np.hypot(*(b - v)) * c, P[k + 1:]])
    return P


# ---------------------------------------------------------------- 3. feature edits
# A shape is (P, tag): vertices and what each was put there for ("" = plain).
def _insert(shape, k, pts, tag):
    P, g = shape
    return np.vstack([P[:k + 1], pts, P[k + 1:]]), g[:k + 1] + [tag] * len(pts) + g[k + 1:]


def _edge(P, k):
    a, b = P[k], P[(k + 1) % len(P)]
    L = float(np.hypot(*(b - a))); u = (b - a) / L
    return a, u, np.array([-u[1], u[0]]), L


def _area2(P):
    return float(P[:, 0] @ np.roll(P[:, 1], -1) - P[:, 1] @ np.roll(P[:, 0], -1))


def _spike(rng, shape, inward):
    """Hairpin arm: one far vertex. The arc turns well before it, so the tip is virtual."""
    P, g = shape
    e = edges(P); main = int(np.argmax(e)); inn = 1 if _area2(P) > 0 else -1
    for k in rng.permutation(len(P)):
        if k == main or not 190 < e[k] < 720:
            continue
        a, u, nl, L = _edge(P, k)
        nrm = nl * inn * (1 if rng.uniform() < inward else -1)
        inner = math.pi - rng.uniform(134, 160) * DEG
        w0 = rng.uniform(78, 130); h = .5 * w0 / math.tan(inner / 2)
        c = rng.uniform(.3, .7) * L; lean = rng.uniform(-.35, .35) * h
        if c - w0 / 2 < 58 or L - c - w0 / 2 < 58:
            continue
        m = a + u * c
        Q = _insert(shape, k, [m - u * w0 / 2, m + nrm * h + u * lean, m + u * w0 / 2], "arm")
        if seg_dist(Q[0]) >= 52 and np.abs(deflect(Q[0])).max() < 163 * DEG:
            Q[1][k + 2] = "hairpin"
            return Q
    return shape


def _esses(rng, shape):
    """Alternating vertices about an edge: 3 to 5 linked bends."""
    P, g = shape
    e = edges(P); ks = [k for k in np.argsort(-e, kind="stable")[1:] if e[k] > 330]
    if not ks:
        return shape
    k = int(ks[int(rng.integers(0, min(3, len(ks))))])
    a, u, nl, L = _edge(P, k)
    m = int(rng.integers(3, 6)); lam = min(rng.uniform(105, 185), (L - 150) / (m - 1))
    if lam < 72:
        return shape
    t0 = rng.uniform(70, max(71, L - 70 - lam * (m - 1))); sg = 1 if rng.uniform() < .5 else -1
    amp = rng.uniform(.17, .29) * lam; trend = rng.uniform(.8, 1.25)
    Q = _insert(shape, k, [a + u * (t0 + lam * i) + nl * sg * amp * trend ** i * (1 if i % 2 else -1) for i in range(m)], "ess")
    return Q if seg_dist(Q[0]) >= 45 else shape


def _lobe(rng, shape, inward):
    """A great curve: the road runs out along one side of a tongue of land and comes back along the
    other, through one long corner of 55 m radius or more."""
    P, g = shape
    e = edges(P); main = int(np.argmax(e)); inn = 1 if _area2(P) > 0 else -1
    for k in rng.permutation(len(P)):
        if k == main or not 270 < e[k] < 900:
            continue
        a, u, nl, L = _edge(P, k); nrm = nl * inn * (1 if rng.uniform() < inward else -1)
        inner = math.pi - rng.uniform(128, 152) * DEG; w0 = rng.uniform(175, min(330., L - 90)); h = .5 * w0 / math.tan(inner / 2)
        c = rng.uniform(.3, .7) * L; lean = rng.uniform(-.3, .3) * h
        if c - w0 / 2 < 40 or L - c - w0 / 2 < 40 or h > 620:
            continue
        m = a + u * c
        Q = _insert(shape, k, [m - u * w0 / 2, m + nrm * h + u * lean, m + u * w0 / 2], "arm")
        if seg_dist(Q[0]) >= 60 and np.abs(deflect(Q[0])).max() < 160 * DEG:
            Q[1][k + 2] = "lobe"
            return Q
    return shape


def _flick(rng, shape):
    """Two short bends hard after each other, for a road that falls off a hill."""
    P, g = shape
    e = edges(P); main = int(np.argmax(e)); ks = [k for k in range(len(P)) if k != main and 230 < e[k] < 620]
    if not ks:
        return shape
    k = ks[int(rng.integers(len(ks)))]; a, u, nl, L = _edge(P, k); nl = nl * (1 if rng.uniform() < .5 else -1)
    ang = rng.uniform(56, 82) * DEG; d = rng.uniform(44, 62); t = rng.uniform(.38, .55) * L; p = a + u * t
    Q = _insert(shape, k, [p, p + u * d / math.tan(ang) + nl * d], "flick")
    return Q if seg_dist(Q[0]) >= 38 else shape


def _sweepers(rng, shape):
    """A fast pair: the road swings one way and back, both bends nearly flat out."""
    P, g = shape
    e = edges(P); main = int(np.argmax(e))
    ks = [k for k in np.argsort(-e, kind="stable") if e[k] > 380 and k != main]
    if not ks:
        return shape
    k = int(ks[int(rng.integers(0, min(2, len(ks))))])
    a, u, nl, L = _edge(P, k)
    span = rng.uniform(.32, .46) * L; off = span * math.tan(rng.uniform(26, 42) * DEG) * (1 if rng.uniform() < .5 else -1)
    t = rng.uniform(.28, .72 - span / L) * L if span / L < .44 else .28 * L
    Q = _insert(shape, k, [a + u * t - nl * off * .5, a + u * (t + span) + nl * off * .5], "sweep")
    return Q if seg_dist(Q[0]) >= 48 else shape


def _chicane(rng, shape):
    """Two-vertex flick (or four-vertex bus stop) breaking a long straight."""
    P, g = shape
    e = edges(P); main = int(np.argmax(e))
    ks = [k for k in np.argsort(-e, kind="stable") if e[k] > 400 and k != main] or ([main] if e[main] > 980 else [])
    if not ks:
        return shape
    k = int(ks[0]); a, u, nl, L = _edge(P, k); nl = nl * (1 if rng.uniform() < .5 else -1)
    t = rng.uniform(.45, .72) * L; ang = rng.uniform(48, 72) * DEG; d = rng.uniform(32, 46)
    p = a + u * t; q = p + u * d / math.tan(ang) + nl * d
    pts = [p, q]
    if rng.uniform() < .35 and L - t > 260:
        run = rng.uniform(80, 125); pts = [p, q, q + u * run, p + u * (run + 2 * d / math.tan(ang))]
    Q = _insert(shape, k, pts, "chicane")
    return Q if seg_dist(Q[0]) >= 34 else shape


def _bows(rng, shape, share):
    """A flat-out kink: one vertex a little off the chord of a medium edge."""
    k = 0
    while k < len(shape[0]):
        P = shape[0]; e = edges(P); main = int(np.argmax(e))
        if k != main and 190 < e[k] < 640 and rng.uniform() < share:
            a, u, nl, L = _edge(P, k)
            v = a + u * L * rng.uniform(.35, .65) + nl * L * rng.uniform(.05, .14) * (1 if rng.uniform() < .5 else -1)
            Q = _insert(shape, k, [v], "kink")
            if seg_dist(Q[0]) >= 50:
                shape = Q; k += 1
        k += 1
    return shape


# ---------------------------------------------------------------- 4. curvature templates
ASYMMETRIC = ("late_double", "early_double")


def template(kind, th, a):
    """Unit-radius profile [(k0,k1,len)] turning exactly th radians. a = ramp length / radius."""
    a = min(a, .75 * th)
    if kind in ("tightening", "opening"):
        k1 = .42                                   # entry curvature relative to the apex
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


def _pick_radius(rng, th, C):
    d = abs(th) / DEG
    ps, pm, pf = C["mix"]
    if d < 24:
        ps, pm, pf = 0, .15, .85
    elif d < 50:
        ps = ps * .45
    elif d > 100:
        pf *= .35
    r = rng.uniform() * (ps + pm + pf)
    lo, hi = C["slow"] if r < ps else C["med"] if r < ps + pm else C["fast"]
    if d < 24:
        lo, hi = lo * 1.4, hi * 1.6
    return math.exp(rng.uniform(math.log(lo), math.log(hi)))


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


def _corners(rng, shape, C, taste, smin=6.0):
    """Radius and template per vertex. An edge too short for two minimum corners loses a vertex."""
    P, tag = shape
    for _ in range(24):
        flat = np.abs(deflect(P)) < 5 * DEG
        if flat.any():
            k = int(np.argmax(flat)); P = np.delete(P, k, 0); tag = tag[:k] + tag[k + 1:]
            if len(P) < 6 or seg_dist(P) < 34:
                return None
            continue
        th = deflect(P); n = len(P); e = edges(P); main = int(np.argmax(e)); ends = (main, (main + 1) % n)
        kinds, ramps, T, R = [], [], np.zeros((n, 2)), np.zeros(n)
        bowl = -1                                   # one long loaded corner; the stadium's is a banked bowl
        if C["bowl"] or rng.uniform() < C["loaded"]:
            fit = [i for i in range(n) if 80 * DEG < abs(th[i]) < 150 * DEG and tag[i] in ("", "arm", "lobe") and i not in ends]
            bowl = max(fit, key=lambda i: min(e[i - 1], e[i]) / math.tan(abs(th[i]) / 2), default=-1)
        for i in range(n):
            t = abs(th[i]); kd = "single"
            if tag[i] == "lobe":
                kd = taste["lobe"] if i != bowl or not C["bowl"] else "single"
            elif t > 58 * DEG and rng.uniform() < C["compound"] and tag[i] not in ("chicane", "hairpin", "ess", "flick") and i != bowl:
                kd = ["tightening", "opening", "double"][int(rng.integers(0, 3))]
                if kd == "double":
                    kd = "opening" if t < 88 * DEG else "triple" if t > 135 * DEG and rng.uniform() < .5 else kd
            if kd == "double" and t >= 92 * DEG:
                kd = taste["double"]
            a = rng.uniform(.40, .80) if t < 125 * DEG else .35
            kinds.append(kd); ramps.append(a); T[i] = _shape(kd, float(t), a)[1]
            room = min((e[i - 1] - smin) / T[i, 0], (e[i] - smin) / T[i, 1])
            R[i] = _pick_radius(rng, th[i], C) * (.8 if kd != "single" else 1)
            if i == bowl:
                R[i] = rng.uniform(60, 88) if C["bowl"] else rng.uniform(70, 130)
            elif tag[i] == "lobe":
                R[i] = rng.uniform(56, 95) * (1 if kd == "single" else .62)
            elif tag[i] == "sweep":
                R[i] = rng.uniform(110, 200)
            elif tag[i] == "kink":
                R[i] = min(420., rng.uniform(.6, .9) * room)
            elif tag[i] == "ess":
                R[i] = min(240., rng.uniform(.40, .52) * room * 2)
            elif tag[i] == "chicane":
                R[i] = rng.uniform(RMIN, 34)
            elif tag[i] == "flick":
                R[i] = rng.uniform(21, 32)
            elif t > 125 * DEG and kd == "single":
                R[i] = rng.uniform(RMIN + .5, 30)
            elif i not in ends and rng.uniform() < C["fill"]:
                R[i] = max(R[i], min(240., rng.uniform(.6, .95) * room))
        least = np.array([least_radius(t, g) for t, g in zip(th, tag)]); R = np.maximum(R, least)
        floor = least * T[:, 1] + np.roll(least * T[:, 0], -1) + smin
        bad = np.nonzero(floor > e)[0]
        if not len(bad):
            return P, tag, dict(th=th, kinds=kinds, ramps=ramps, T=T, R=_fit(e, T, R, least, floor), want=R, bowl=bowl, main=main)
        k = int(bad[np.argmax((floor - e)[bad])]); j = (k + 1) % n
        for m in sorted((k, j), key=lambda m: abs(th[m])):
            Q = np.delete(P, m, 0)
            if len(Q) >= 6 and seg_dist(Q) >= 48 and np.abs(deflect(Q)).max() < 163 * DEG:
                P = Q; tag = tag[:m] + tag[m + 1:]
                break
        else:
            return None
    return None


# ---------------------------------------------------------------- 5. bent links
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
    """Turn the straight links into arcs and S-curves. at[i] and off[i] rotate the road's heading
    at the entry and exit of corner i, so the corner itself turns th + off - at."""
    n = len(P); e = edges(P); gap = e - F["R"] * F["T"][:, 1] - np.roll(F["R"] * F["T"][:, 0], -1)
    amount, arc, kept = np.zeros(n), np.zeros(n, bool), np.zeros(n, bool); left = C["blocks"]
    for k in range(n):
        j = (k + 1) % n; keep = rng.uniform() < C["straight"]; pick = rng.uniform(); amp = rng.uniform(.45, 1.)
        sg = 1 if rng.uniform() < .5 else -1; follow = rng.uniform()
        if k == F["main"] or gap[k] < 45 or keep and left > 0:
            kept[k] = True; left -= k != F["main"] and gap[k] >= 45
            continue
        arc[k] = pick < .62
        if arc[k]:                                  # one long arc, mostly in the sense of the sharper neighbour
            if follow < .7:
                sg = 1 if F["th"][k if abs(F["th"][k]) > abs(F["th"][j]) else j] > 0 else -1
            amount[k] = sg * amp * min(50 * DEG, gap[k] / 175) * C["wind"]
        else:                                       # lazy S
            amount[k] = sg * amp * min(21 * DEG, gap[k] / 700) * C["wind"]

    def solve(a):
        off = np.where(arc, -a / 2, a); at = np.roll(np.where(arc, a / 2, a), 1)
        return _solve(P, tag, F, off, at)

    turned = np.zeros(n, bool)
    for _ in range(14):
        plan, weak = solve(amount)
        if plan:
            break
        first = weak & ~turned; turned |= weak      # try the other way before bending less
        amount = np.where(first, -amount * .9, np.where(weak, amount * .55, amount))
        amount[np.abs(amount) < 1.2 * DEG] = 0
    if plan is None:
        return None
    for k in np.flatnonzero(~kept & (np.abs(amount) < 4 * DEG) & (gap > 45)):
        for size in (15, 9, 5):                     # nothing longer than a car park stays dead straight
            for way in (1, -1):
                trial = amount.copy(); trial[k] = way * size * DEG; arc[k] = True; got = solve(trial)[0]
                if got:
                    break
            if got:
                plan, amount = got, trial
                break
    return plan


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


# ---------------------------------------------------------------- 6. speed model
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

    ok = [q for q in z if (q[2] - q[3]) * 3.6 > 80 and q[4] > 210 and q[2] > 56 and corner(q) >= 45]
    return sorted(ok, key=lambda q: -((q[2] - q[3]) + .02 * min(q[4], 700)))


# ---------------------------------------------------------------- 7. candidates
def _band(x, lo, hi, soft):
    return max(0., lo - x, x - hi) / soft


def _clearance(p, ds, skip=100.):
    n = len(p); a = np.arange(0, n, 2); d = (p[a, None, 0] - p[None, :, 0]) ** 2 + (p[a, None, 1] - p[None, :, 1]) ** 2
    i = np.abs(a[:, None] - np.arange(n)[None]); d[np.minimum(i, n - i) * ds < skip] = 1e9
    return math.sqrt(float(d.min()))


def _heavy(c):
    """A corner worth braking for at the end of the main straight."""
    return c["deg"] >= 55 and c["r"] < 60


def _flip(sec, L):
    swap = {"tightening": "opening", "opening": "tightening",
            "late_double": "early_double", "early_double": "late_double"}
    return [dict(s, s0=L - s["s1"], s1=L - s["s0"], dir=-s["dir"], deg=s["deg"] if s["dir"] else -s["deg"],
                 kind=swap.get(s["kind"], s["kind"])) for s in sec[::-1]]


def _start(p, sec, L):
    """Drive toward the better braking corner and put the line on the main straight."""
    m = next(i for i, s in enumerate(sec) if s["kind"] == "main")
    before, after = sec[m - 1], sec[(m + 1) % len(sec)]

    def worth(c):
        return (c["deg"] >= 55) + (c["r"] < 60) + min(c["deg"], 120) / 400 - c["r"] / 400

    if worth(before) > worth(after):
        p = p[::-1]; sec = _flip(sec, L)
        m = next(i for i, s in enumerate(sec) if s["kind"] == "main"); after = sec[(m + 1) % len(sec)]
    run = sec[m]["s1"] - sec[m]["s0"]
    first = min(max(250., .56 * run), 600., run - START_HALF - 10)
    return p, sec, after, run, first, sec[m]["s1"] - first


LOOKS = 2.5         # points of the driven lap that one point of the map's looks is worth
LAP_MAX = 100.      # the guide car needs about 1.25 times this, and the referee stops a lap at 180 s


def candidate(rng, C, taste):
    """One plan, or (None, reason)."""
    sites, axis = _sites(rng, C)
    cells = _Cells(sites, 12.0)
    S = _grow(rng, sites, cells, C, axis)
    P = _boundary(S, cells) if S else None
    if P is None or seg_dist(P) <= 1e-9:
        return None, "cells"
    L = rng.uniform(*C["length"]) * 1.07                  # rounding the corners shortens the polygon

    def count(key):
        return int(rng.integers(C[key][0], C[key][1] + 1))

    want = taste["pieces"]; nc, ess, swp, chi = count("corners"), count("esses"), count("sweepers"), count("chicanes")
    ess, swp, chi = max(ess, want.count("ess")), max(swp, want.count("sweep")), max(chi, want.count("chicane"))
    arm, lobe, flick = want.count("arm"), want.count("lobe"), want.count("flick")
    P = _thin(P * (L / edges(P).sum()), max(5, nc - 3 * arm - 2 * lobe - 3 * ess - 2 * swp - 2 * chi - 2 * flick - int(2 * C["bow"] + .5)) + 2)
    P = P * (L / edges(P).sum() * (1 - .08 * arm - .12 * lobe))
    P = _long_edge(rng, P, rng.uniform(*C["main"]) + 90)
    if P is None:
        return None, "main straight"
    P = _cut_tips(_merge_short(P, C["lmin"]))
    shape = (P, [""] * len(P))
    for _ in range(lobe):
        shape = _lobe(rng, shape, .6)
    for _ in range(arm):
        shape = _spike(rng, shape, .62)
    for _ in range(ess):
        shape = _esses(rng, shape)
    for _ in range(swp):
        shape = _sweepers(rng, shape)
    for _ in range(flick):
        shape = _flick(rng, shape)
    for _ in range(chi):
        shape = _chicane(rng, shape)
    shape = _bows(rng, shape, C["bow"])
    if seg_dist(shape[0]) < 34:
        return None, "edges too close"
    f = _corners(rng, shape, C, taste)
    if f is None:
        return None, "corners do not fit"
    P, tag, F = f
    F = _bend(rng, P, tag, F, C)
    if F is None:
        return None, "links do not fit"
    p, sec, L, err = _lay(P, tag, F, 1.0)
    lo, hi = C["length"]
    if err > .01 or not max(2900, lo * .95) <= L <= min(4550, hi * 1.03):
        return None, "length"
    p, sec, t1, run, first, s0 = _start(p, sec, L)
    if run < 2 * START_HALF + 100 or first < 225:
        return None, "main straight too short"
    if t1["deg"] < 50 or t1["r"] > 68:
        return None, "turn 1 is no braking corner"
    q, _ = resample(p, 5.0, s0); ds = L / len(q); n = len(q)
    if np.hypot(*(q - q.mean(0)).T).max() > 755:          # the land around it would need too many triangles
        return None, "too spread out"
    clr = _clearance(q, ds)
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
    c["score"], c["info"] = _score(C, sec, L, v, b, k, lap, ds, clr, q, run, z, taste)
    return c, None


def _outline(q):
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


def _score(C, sec, L, v, b, k, lap, ds, clr, q, run, z, taste):
    """First opinion, cheap enough for every candidate; ranked() lets the best ones be driven."""
    cs = [s for s in sec if s["dir"]]; n = len(cs)
    vn = np.array([v[int((c["s0"] + c["s1"]) / 2 / ds) % len(v)] for c in cs]) * 3.6; share = [float(((vn >= lo) & (vn < hi)).sum()) for lo, hi in ((0, 110), (110, 175), (175, 999))]
    flip = float(np.mean([cs[i]["dir"] != cs[i - 1]["dir"] for i in range(n)]))
    fold = 2 * math.pi * abs(_area2(q)) / L ** 2; hull, depth = _outline(q)
    s = 1.4 * min(float(np.abs(np.diff(np.append(vn, vn[0]))).mean()) / 55, 1.) + .25 * min(len({c["kind"] for c in cs}), 5)
    s -= sum(.35 * _band(x, lo, hi, 1.) for x, (lo, hi) in zip(share, taste["mix"]))
    s += .35 * len({c["tag"] for c in cs} & set(taste["pieces"]) | ({"hairpin"} & {c["tag"] for c in cs}))
    s -= 2.0 * _band(len(z), *C["zones"], 1.5) + 1.2 * _band(n, *C["corners"], 3) + 1.5 * _band(L / lap * 3.6, *C["vmean"], 15)
    s -= 1.5 * _band(run, *C["main"], 120) + 2.5 * _band(flip, .30, .75, .2) + 1.0 * _band(clr, 50, 1e9, 12)
    s -= .55 * max(0, sum(c["r"] < 21.5 for c in cs) - 2) + .15 * max(0, sum(c["r"] < 27 for c in cs) - 5)
    return s + _shape_score(C, cs, sec, k, b, ds, q, L, run, taste, fold, hull, depth), dict(
        zones=len(z), corners=n, fold=round(fold, 3), hull=round(hull, 2), flip=round(flip, 2), main=round(run, 1), lap=round(lap, 1), clearance=round(clr, 1))


def _shape_score(C, cs, sec, k, b, ds, q, L, run, taste, fold, hull, depth):
    """How the map looks, and whether it is the kind of map this seed likes."""
    s = .9 * any(c["r"] >= 56 and c["deg"] >= 85 for c in cs) - 2.2 * _band(hull, 0, .40, .15) + 1.0 * (taste["inner"] and depth > 35)
    s -= .5 * max(0, sum(not c["dir"] and c["r"] > 3000 and c["s1"] - c["s0"] >= 60 for c in sec) - 1 - C["blocks"])
    e = np.linalg.eigvalsh(np.cov(q.T)); slim = .5 * math.log(e[1] / e[0])
    s -= 2.6 * _band(fold, *C["fold"], .08) + 1.6 * min(abs(fold - taste["fold"]) / .08, 2.) + 1.8 * min(abs(slim - taste["slim"]), 1.)
    s += .9 * min(np.mean([c["kind"] != "single" for c in cs]) / max(.7 * C["compound"], 1e-6), 1.0)
    dull = max((m * ds for _, m in runs((np.abs(k) < 1 / 900.) & ~b)), default=0)   # longest dead run
    return s - 1.0 * _band(dull, 0, run + 30, 150)


def taste_for(seed: int, variant: int, name: str):
    """What this seed likes, so that neighbours do not all pick one ideal: the outline, and the
    remarkable corners the lap is built around."""
    C = CHARACTERS[name]; r = stream(seed, variant, 5); like = C["signature"]
    taste = dict(inner=bool(r.uniform() < .55), fold=r.uniform(*C["fold"]), slim=r.uniform(.05, 1.15), mix=Q.TARGETS[name]["mix"])
    order = sorted(like, key=lambda p: -(like[p] * r.uniform(.35, 1.)))
    taste["pieces"] = order[:C["pick"]] + (["arm"] if "arm" in order[:C["pick"]] and r.uniform() < .35 else [])
    taste["lobe"] = ("single", "opening", "tightening", "double")[int(r.integers(4))]
    taste["double"] = ("double", *ASYMMETRIC)[int(r.integers(3))]
    return taste


def ranked(seed: int, variant: int, name: str, batch: int, want=90, tries=2400, keep=6, driven=30):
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
        c["total"] = round(c["drive"] + LOOKS * c["score"], 6)
    ok.sort(key=lambda c: (-c["total"], c["try"]))
    return ok[:keep], dict(tried=t + 1, valid=valid, reject=why)


def _kind(o):
    """Corner type of a section before its neighbours are looked at."""
    if o["tag"] in ("chicane", "flick"):
        return "chicane"
    if o["tag"] == "ess":
        return "ess"
    if o["deg"] < 36 and o["r"] > 45:
        return "bend"
    return "hairpin" if o["deg"] >= 128 and o["r"] < 36 and o["kind"] == "single" else "double" if o["kind"] in ("triple", *ASYMMETRIC) else o["kind"]


# ---------------------------------------------------------------- 8. final plan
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

    # Bank limit per corner: most lean 1 to 4 degrees, a great curve up to 7, and here and there one
    # leans the wrong way, so that the car wants to run wide.
    bank = np.full(n, min(.03, C["bank"])); against = rng.uniform() < C["against"]
    odd = [s for s in sec if s["dir"] and s["tag"] in ("", "arm") and 35 < s["deg"] < 110 and 32 < s["r"] < 120 and 250 < s["s0"] < L - 250]
    odd = odd[int(rng.integers(len(odd)))] if against and odd else None
    for s in sec:
        if s["dir"]:
            great = s["tag"] in ("bowl", "lobe") or s["r"] >= 58 and s["deg"] > 95
            g = -rng.uniform(.018, .030) if s is odd else rng.uniform(.085, .118) if great and name != "street" else rng.uniform(.4, 1.) * C["bank"]
            m = int(((s["s1"] - s["s0"]) % L) / ds); s["bank"] = round(float(g), 4)
            bank[(int(s["s0"] / ds) - 14 + np.arange(m + 28)) % n] = g
    w = np.full(n, C["width"] + rng.uniform(-.3, .3))
    for s in sec:                                            # quick changes of direction on a narrower road
        if s["tag"] in ("ess", "flick"):
            w[(int(s["s0"] / ds) - 6 + np.arange(int(((s["s1"] - s["s0"]) % L) / ds) + 12)) % n] -= .8
    for e in pz:                                             # room to go side by side into a corner
        w[(e[0] - 24 + np.arange(e[1] + 34)) % n] += 1.8
    plans = features.design(name, sec, v, ds, w, bank, smooth(k, 15), stream(seed, variant, 6, c["try"]))
    w = smooth(w, 21)
    t1_end = int(((t1["s1"] - s0) % L) / ds)                 # grid width is held to turn 1
    i = np.arange(n)
    w[(i < 40) | (i > n - 40)] = np.maximum(w, 14.6)[(i < 40) | (i > n - 40)]
    w[i < t1_end] = np.maximum(w, 13.2)[i < t1_end]
    w = np.clip(rate_limit(np.clip(w, 11., 15.), .040 * ds), 11., 15.)
    c = dict(c, xz=q, sec=sec, L=L, ds=ds, k=k, v=v, brk=b, lap=lap, zones=z, passing=pz, bank=smooth(bank, 25),
             width=w, main=run, first=first, plans=plans)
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
