export const MINUTE = 60_000;
export const nonnegative = (value: number) => Number.isFinite(value) ? Math.max(0, value) : 0;
export const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
export const capacityOf = (capacity: number) => Math.floor(nonnegative(capacity));
export const cityTime = (timestamp: number) => new Date(timestamp + 330 * MINUTE);
export const compareId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
