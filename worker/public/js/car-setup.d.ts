export interface CarSetup { wing: number; bias: number; gearing: number }
export interface CarSetup3 extends CarSetup {
  pressureFront: number; pressureRear: number; migration: number;
  diffEntry: number; diffMid: number; diffExit: number; recovery: number; deploy: number;
}
export function readSetup(view: DataView, offset: number): CarSetup;
export function writeSetup(view: DataView, offset: number, setup: CarSetup): void;
export function validSetup(value: unknown): value is CarSetup;
export const STOCK: Readonly<CarSetup>;
export const LIMITS: Readonly<CarSetup>;
export const FIELDS3: readonly (keyof CarSetup3)[];
export const STOCK3: Readonly<CarSetup3>;
export const LIMITS3: Readonly<CarSetup3>;
export const LOWEST3: Readonly<Partial<CarSetup3>>;
export function isSetup3(value: unknown): value is CarSetup3;
export function validSetup3(value: unknown): value is CarSetup3;
export function readSetup3(view: DataView, offset: number): CarSetup3;
export function writeSetup3(view: DataView, offset: number, setup: CarSetup3): void;
export function setupBytes(version: number): number;
export function readLogSetup(view: DataView, version: number, tail: number): CarSetup | CarSetup3 | null;
export const CONTROL: Readonly<Record<"BRAKE_BALANCE" | "BRAKE_MIGRATION" | "DIFF_ENTRY" | "DIFF_MID" | "DIFF_EXIT" | "RECOVERY" | "DEPLOY", number>>;
export const CONTROL_FIELD: readonly (keyof CarSetup3 | null)[];
export const CONTROL_MASK: number;
export function controlFlag(which: number, down?: boolean): number;
export function flagsValid(flags: number, version: number): boolean;
export function setupUsesControls(setup: unknown): boolean;
