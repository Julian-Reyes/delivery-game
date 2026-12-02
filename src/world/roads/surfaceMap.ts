import type { RoadEdge, RoadGraph, RoadSurface } from './graph';

/**
 * What the road under a point is paved with, for the sound and feel of riding on it. A
 * hash grid of every edge's segments, so the lookup each frame touches only the few
 * segments nearby. Pure, like the rest of the road graph.
 */

const CELL = 8;
/** A point this far beyond a road's edge still counts as on it (wheel on the kerb line). */
const EDGE_SLACK = 0.5;

interface Piece {
  edge: RoadEdge;
  ax: number;
  az: number;
  bx: number;
  bz: number;
}

export class SurfaceMap {
  private readonly cells = new Map<string, Piece[]>();

  constructor(graph: RoadGraph, accept: (edge: RoadEdge) => boolean = () => true) {
    for (const edge of graph.edges) {
      if (!accept(edge)) continue;
      const reach = edge.width / 2 + EDGE_SLACK;
      for (let i = 1; i < edge.points.length; i++) {
        const a = edge.points[i - 1];
        const b = edge.points[i];
        if (!a || !b) continue;
        const piece: Piece = { edge, ax: a.x, az: a.z, bx: b.x, bz: b.z };
        const x0 = Math.floor((Math.min(a.x, b.x) - reach) / CELL);
        const x1 = Math.floor((Math.max(a.x, b.x) + reach) / CELL);
        const z0 = Math.floor((Math.min(a.z, b.z) - reach) / CELL);
        const z1 = Math.floor((Math.max(a.z, b.z) + reach) / CELL);
        for (let cx = x0; cx <= x1; cx++) {
          for (let cz = z0; cz <= z1; cz++) {
            const key = `${cx},${cz}`;
            const list = this.cells.get(key);
            if (list) list.push(piece);
            else this.cells.set(key, [piece]);
          }
        }
      }
    }
  }

  /** The surface of the road under (x, z), the nearest if two overlap, or null off-road. */
  at(x: number, z: number): RoadSurface | null {
    const pieces = this.cells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`);
    if (!pieces) return null;
    let best: RoadSurface | null = null;
    let bestGap = Infinity;
    for (const piece of pieces) {
      const dx = piece.bx - piece.ax;
      const dz = piece.bz - piece.az;
      const length2 = dx * dx + dz * dz;
      const t =
        length2 > 0
          ? Math.max(0, Math.min(1, ((x - piece.ax) * dx + (z - piece.az) * dz) / length2))
          : 0;
      const distance = Math.hypot(x - piece.ax - dx * t, z - piece.az - dz * t);
      const gap = distance - piece.edge.width / 2;
      if (gap <= EDGE_SLACK && gap < bestGap) {
        bestGap = gap;
        best = piece.edge.surface;
      }
    }
    return best;
  }
}
