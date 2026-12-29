/** Part of the event key: raised with every change of the layout. */
export const WORLD_LAYOUT_VERSION: number;
export const MESH_BASE_Y: number;
export const MESH_FULL_H: number;
export function perimeterSubdivisions(a: number[], b: number[]): number;
export function perimeterMeshHeight(room: number): number;

export interface WorldCollider {
  id: number;
  kind: number;
  material: number;
  pos: [number, number, number];
  yaw: number;
  half: [number, number, number];
  mass: number;
  breakSpeed: number;
  deformMax: number;
  /** Browser only, never packed: what it is, whose it is, and its place in layout.items. */
  tag?: string;
  owner?: string;
  item?: number;
}

type Vec3 = [number, number, number];

/** One loose or drawn-on-its-own thing beside the road. pos is the centre of its bottom, on the ground. */
export interface LayoutItem {
  index: number;
  tag: string;
  owner: string;
  colliderId: number;
  pos: Vec3;
  yaw: number;
  half: Vec3;
  seed: number;
  variant: number;
}

export interface StandDef {
  id: number;
  kind: "main" | "wing" | "terrace";
  idx: number;
  front: number;
  base: Vec3;
  th: Vec3;
  sh: Vec3;
  out: 1 | -1;
  L: number;
  tiers: number;
  isMain: boolean;
  roof: boolean;
  skirtDepth: number;
  panelIds: number[];
  blockId: number;
}

export interface CrowdBank {
  id: number;
  idx: number;
  side: 1 | -1;
  base: Vec3;
  th: Vec3;
  sh: Vec3;
  out: 1 | -1;
  L: number;
  depth: number;
  rise: number;
  rows: number;
  group: number;
}

export interface RailCrowd {
  id: number;
  idx: number;
  side: 1 | -1;
  base: Vec3;
  th: Vec3;
  sh: Vec3;
  out: 1 | -1;
  L: number;
  rows: number;
}

export const COLLIDER_KIND: {
  readonly TIRE_STACK: 0;
  readonly ARMCO_RAIL: 1;
  readonly CONCRETE_WALL: 2;
  readonly TREE_TRUNK: 3;
  readonly BOULDER: 4;
  readonly FOAM_BOARD: 5;
  readonly FLEX_BOLLARD: 6;
  readonly BREAKABLE_POST: 7;
  readonly FLOODLIGHT_MAST: 8;
  readonly CAR: 9;
  readonly MOVABLE: 10;
  readonly TERRAIN: 0xFFFF;
};

export const COLLIDER_MAT: {
  readonly RUBBER: 0;
  readonly STEEL: 1;
  readonly CONCRETE: 2;
  readonly WOOD: 3;
  readonly ROCK: 4;
  readonly FOAM: 5;
  readonly PLASTIC: 6;
};

/** One of the solids a formation is grown together from. u, w: its middle in the frame of the formation; from, to: shares of its height. */
export interface RockBody {
  shape: "finger" | "talus" | "cliff" | "bench" | "whale";
  u: number;
  w: number;
  hx: number;
  hz: number;
  from: number;
  to: number;
  slip: number;
  jolt: number;
}

/** Free-standing sandstone. lo, hi: ground height under it; h: height above hi; gap: m to the road edge, 0 when close. */
export interface RockFormation {
  kind: "fin" | "butte" | "ledge" | "dome";
  x: number;
  z: number;
  yaw: number;
  hx: number;
  hz: number;
  h: number;
  lo: number;
  hi: number;
  gap: number;
  seed: number;
  bodies: RockBody[];
}

export const MAX_WORLD_COLLIDERS: number;
/** Metres from the middle of the road to the first barrier at every station, by side; FAR where none stands. barriers = [[ax, az, bx, bz]]. */
export function barrierReach(track: unknown, barriers: readonly (readonly number[])[], FAR?: number): { wall: [Float64Array, Float64Array]; [key: string]: any };
/** Height (m) of the advertising boards in front of the grass banks. */
export const BANK_BOARD_H: number;
/** m past the road edge: the nearest a town's catch fence stands, and so the limit for its TV cameras. */
export const TOWN_WALL_AT: number;
/** The places of the TV cameras of a lap, as in broadcastPlan of presentation.js. Shots run from station first to end - 1. */
export function broadcastCameras(
  track: unknown,
  options?: { heliHeight?: number; wallAt?: number },
): { pos: Vec3; first: number; end: number; archetype: "pitwall" | "telephoto" | "kerbside" | "helicopter" | "crane" }[];
export const WORLD_COLLIDER_STRIDE: number;

export function fnv1a64(bytes: Uint8Array): bigint;
export function parseTrackBytes(bufOrView: ArrayBuffer | ArrayBufferView): unknown | null;
export function parseTrackExt(bytes: Uint8Array, offset: number): any | null;
export function terrainVertexCount(track: unknown): number;
export function inferCircuitBiome(track: unknown, hash?: bigint | null): "eifel" | "moab" | "alpine";
/** Outline of one body, for the drawn rock and for its colliders alike. */
export function rockRing(
  f: RockFormation,
  body: RockBody,
  noise: (x: number, z: number, size: number) => number,
): { ring: { x: number; z: number; nx: number; nz: number; crack: number; push: number }[]; R: number; sx: number; sz: number; around: number; least: number };
export function buildWorldLayout(
  trackOrBytes: unknown,
  hash?: bigint | null,
): {
  worldColliders: WorldCollider[];
  items: LayoutItem[];
  standDefs: StandDef[];
  banks: CrowdBank[];
  railCrowds: RailCrowd[];
  /** meshRoom: per run, per post, metres to the nearest place without catch fence. */
  perimeterLayout?: { runs: any[]; railSpans: any[]; railLevels: number[][]; meshRoom: Float32Array[]; [key: string]: any } | null;
  pitLane?: any;
  raceDaySites?: any;
  sampleGroundHeight?: (x: number, z: number) => number;
  /** What the woods, fields and roads are planned from; noise and shares run 0..1. reach: m from the centre line within which every tree is solid. */
  land: {
    noise: (x: number, z: number, size: number) => number;
    woodShare: (x: number, z: number, steep?: number) => number;
    openShare: (x: number, z: number) => number;
    broadShare: (x: number, z: number, wood: number) => number;
    inSight: (x: number, z: number, pad: number) => boolean;
    nearPath: (x: number, z: number, r: number) => boolean;
    street: boolean;
    reach: number;
  };
  formations: RockFormation[];
  /** Beyond any reach: drawn only. */
  farms: { x: number; z: number; yaw: number; lo: number; hi: number; seed: number }[];
  /** Service roads, each a line of [x, z, half width]. */
  paths: [number, number, number][][];
  /** Where they end: turning places, [x, z, radius]. */
  yards: [number, number, number][];
  [key: string]: any;
} | null;
type PitProfile = "sweep" | "taper" | "parallel" | "dogleg";
/** Offline site comparison only. A preview has no race or replay identity. */
export function previewPitSide(trackOrBytes: unknown, sideOut: -1 | 1,
  profiles?: { entry: PitProfile; exit: PitProfile }): ReturnType<typeof buildWorldLayout>;
export function buildWorldColliders(trackOrBytes: unknown, hash?: bigint | null): WorldCollider[];
export function packWorldColliders(list: readonly WorldCollider[]): Uint8Array;
