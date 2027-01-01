export const RATED_FROM: number;
export const RATED_LAST: number;
export const RATED_BEST: number;
export const DIVISIONS: readonly number[];
export function ratingOf(results: Array<{ period: number; ms: number; reference: number | null }>): { rating: number | null; division: number | null; circuits: number };
