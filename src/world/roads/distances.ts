import { RoadGraph, isRideable, nearestOnGraph } from './graph';
import type { GraphPosition, RoadEdge, RoadPoint } from './graph';
import type { RoadPlan } from './design';

/**
 * How far apart two points are along the roads of a plan, ignoring which turns the bike
 * can make: a measure of how roundabout the network is, for the passes that add short cuts.
 * A snapshot: build a new one after adding roads.
 */
export class PlanDistances {
  private readonly graph = new RoadGraph();
  private readonly table: Float64Array;
  private readonly positions = new Map<RoadPoint, GraphPosition | null>();
  /** Accepted edge segments by grid cell, for finding the road under a point quickly. */
  private readonly cells = new Map<number, { edge: number; i: number; along: number }[]>();

  constructor(
    plan: RoadPlan,
    private readonly accept: (edge: RoadEdge) => boolean = isRideable,
  ) {
    plan.commit(this.graph);
    this.table = allDistances(this.graph, accept);
    for (const edge of this.graph.edges) {
      if (!accept(edge)) continue;
      let along = 0;
      for (let i = 1; i < edge.points.length; i++) {
        const a = edge.points[i - 1];
        const b = edge.points[i];
        if (!a || !b) continue;
        const ix0 = Math.floor(Math.min(a.x, b.x) / CELL);
        const ix1 = Math.floor(Math.max(a.x, b.x) / CELL);
        const iz0 = Math.floor(Math.min(a.z, b.z) / CELL);
        const iz1 = Math.floor(Math.max(a.z, b.z) / CELL);
        for (let ix = ix0; ix <= ix1; ix++) {
          for (let iz = iz0; iz <= iz1; iz++) {
            const key = cellKey(ix, iz);
            let bucket = this.cells.get(key);
            if (!bucket) this.cells.set(key, (bucket = []));
            bucket.push({ edge: edge.id, i, along });
          }
        }
        along += Math.hypot(b.x - a.x, b.z - a.z);
      }
    }
  }

  /** Length of the shortest way between two points, each snapped to the nearest road. */
  route(p: RoadPoint, q: RoadPoint): number {
    const pa = this.locate(p);
    const pb = this.locate(q);
    if (!pa || !pb) return Infinity;
    if (pa.edge === pb.edge) return Math.abs(pa.along - pb.along);
    const n = this.graph.nodes.length;
    const ea = this.graph.getEdge(pa.edge);
    const eb = this.graph.getEdge(pb.edge);
    let best = Infinity;
    for (const [na, da] of [
      [ea.from, pa.along],
      [ea.to, ea.length - pa.along],
    ] as const) {
      for (const [nb, db] of [
        [eb.from, pb.along],
        [eb.to, eb.length - pb.along],
      ] as const) {
        best = Math.min(best, da + (this.table[na * n + nb] ?? Infinity) + db);
      }
    }
    return best;
  }

  private locate(p: RoadPoint): GraphPosition | null {
    let found = this.positions.get(p);
    if (found === undefined) {
      // Points asked about lie on roads, so the nearest segment is almost always in the
      // surrounding cells; fall back to a full search when not.
      found = this.nearby(p) ?? nearestOnGraph(this.graph, p.x, p.z, this.accept);
      this.positions.set(p, found);
    }
    return found;
  }

  private nearby(p: RoadPoint): GraphPosition | null {
    const cx = Math.floor(p.x / CELL);
    const cz = Math.floor(p.z / CELL);
    let best: GraphPosition | null = null;
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iz = cz - 1; iz <= cz + 1; iz++) {
        for (const { edge, i, along } of this.cells.get(cellKey(ix, iz)) ?? []) {
          const points = this.graph.getEdge(edge).points;
          const a = points[i - 1];
          const b = points[i];
          if (!a || !b) continue;
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const length2 = dx * dx + dz * dz;
          const t =
            length2 > 0
              ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / length2))
              : 0;
          const x = a.x + dx * t;
          const z = a.z + dz * t;
          const distance = Math.hypot(p.x - x, p.z - z);
          if (!best || distance < best.distance) {
            best = { edge, along: along + Math.sqrt(length2) * t, distance, x, y: a.y, z };
          }
        }
      }
    }
    // Anything further than a cell away might have a nearer segment outside the search.
    return best && best.distance <= CELL ? best : null;
  }
}

const CELL = 8;

function cellKey(ix: number, iz: number): number {
  return (ix + 5000) * 10000 + (iz + 5000);
}

/** Undirected shortest distances between every pair of nodes, over accepted edges. */
function allDistances(graph: RoadGraph, accept: (edge: RoadEdge) => boolean): Float64Array {
  const n = graph.nodes.length;
  const out = new Float64Array(n * n).fill(Infinity);
  const done = new Uint8Array(n);
  for (let source = 0; source < n; source++) {
    const d = out.subarray(source * n, source * n + n);
    done.fill(0);
    d[source] = 0;
    // O(n²) Dijkstra: the graph has a few hundred nodes at most.
    for (;;) {
      let u = -1;
      let best = Infinity;
      for (let i = 0; i < n; i++) {
        const v = d[i] ?? Infinity;
        if (!done[i] && v < best) {
          best = v;
          u = i;
        }
      }
      if (u < 0) break;
      done[u] = 1;
      for (const id of graph.edgesAt(u)) {
        const edge = graph.getEdge(id);
        if (!accept(edge)) continue;
        const other = edge.from === u ? edge.to : edge.from;
        const via = best + edge.length;
        if (via < (d[other] ?? Infinity)) d[other] = via;
      }
    }
  }
  return out;
}
