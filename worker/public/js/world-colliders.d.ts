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

export const MAX_WORLD_COLLIDERS: number;
export const WORLD_COLLIDER_STRIDE: number;

export function fnv1a64(bytes: Uint8Array): bigint;
export function parseTrackBytes(bufOrView: ArrayBuffer | ArrayBufferView): unknown | null;
export function inferCircuitBiome(track: unknown, hash?: bigint | null): "eifel" | "moab" | "alpine";
export function buildWorldLayout(
  trackOrBytes: unknown,
  hash?: bigint | null,
): {
  worldColliders: WorldCollider[];
  pitLane?: any;
  raceDaySites?: any;
  sampleGroundHeight?: (x: number, z: number) => number;
  [key: string]: any;
} | null;
export function buildWorldColliders(trackOrBytes: unknown, hash?: bigint | null): WorldCollider[];
export function packWorldColliders(list: readonly WorldCollider[]): Uint8Array;
