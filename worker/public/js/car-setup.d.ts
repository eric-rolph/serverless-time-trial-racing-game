export interface CarSetup { wing: number; bias: number; gearing: number }
export function readSetup(view: DataView, offset: number): CarSetup;
export function writeSetup(view: DataView, offset: number, setup: CarSetup): void;
export function validSetup(value: unknown): value is CarSetup;
export const STOCK: Readonly<CarSetup>;
export const LIMITS: Readonly<CarSetup>;
