import type { Point } from '../types';

const rad = Math.PI / 180;
export function distance(a: Point, b: Point) {
  const arc = Math.sin((b.lat - a.lat) * rad / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, arc)));
}

// Regional grid for Nagpur. Longitude cells assume the search does not cross the date line.
export class LocalGrid<T extends { center: Point }> {
  private cells = new Map<string, T[]>();
  constructor(items: readonly T[], private cellSize = 0.01) {
    for (const item of items) {
      const key = this.key(Math.floor(item.center.lat / cellSize), Math.floor(item.center.lng / cellSize));
      const cell = this.cells.get(key) ?? [];
      cell.push(item);
      this.cells.set(key, cell);
    }
  }
  private key(row: number, col: number) { return row + '/' + col; }
  within(center: Point, radius: number) {
    const result: T[] = [];
    const latDelta = radius / 110_500;
    const lngDelta = latDelta / Math.max(0.01, Math.cos((Math.abs(center.lat) + latDelta) * rad));
    for (let row = Math.floor((center.lat - latDelta) / this.cellSize); row <= Math.floor((center.lat + latDelta) / this.cellSize); row++) {
      for (let col = Math.floor((center.lng - lngDelta) / this.cellSize); col <= Math.floor((center.lng + lngDelta) / this.cellSize); col++) {
        for (const item of this.cells.get(this.key(row, col)) ?? []) {
          if (distance(center, item.center) <= radius) result.push(item);
        }
      }
    }
    return result;
  }
}
