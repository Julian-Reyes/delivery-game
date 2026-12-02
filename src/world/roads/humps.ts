import { createRandom } from '../random';
import type { RoadEdge, RoadGraph, RoadKind } from './graph';

/**
 * Lombadas on the favela roads: low humps across the road, the thing you feel most riding
 * up a morro, and what jolts the cargo. Placed from the road graph so the map stays the
 * source of truth: at intervals along the bigger roads and lanes, only on straight stretches
 * that are not too steep, and well clear of junctions and road ends, where you are already
 * slowing down. Deterministic for a seed.
 */

/** Metres between humps, on average, by kind; kinds not listed get none. */
const SPACING: Partial<Record<RoadKind, number>> = { main: 110, secondary: 80, lane: 70 };
/** Each gap varies this much either way, as a share of the spacing. */
const JITTER = 0.3;
/** Kept this far from either end of an edge (junctions, dead ends). */
const END_CLEAR = 18;
/** Straight enough: the heading may change at most this much within LOOK either side. */
const MAX_BEND = 0.2;
const LOOK = 6;
/** Not on the steepest climbs, where you are already crawling in first gear. */
const MAX_GRADE = 0.18;

export interface Hump {
  edge: number;
  /** Centre of the hump on the road's centreline. */
  x: number;
  y: number;
  z: number;
  /** Direction of travel over it (0 faces +z). */
  heading: number;
  /** Rise of the road per metre along `heading`, so the hump can follow it. */
  grade: number;
  /** Across the road, kerb to kerb. */
  width: number;
}

interface Station {
  x: number;
  y: number;
  z: number;
  heading: number;
}

/** Position, height and heading `distance` metres along an edge's centreline. */
function stationAt(edge: RoadEdge, distance: number): Station | null {
  let travelled = 0;
  for (let i = 1; i < edge.points.length; i++) {
    const a = edge.points[i - 1];
    const b = edge.points[i];
    if (!a || !b) continue;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (travelled + length >= distance && length > 0) {
      const t = (distance - travelled) / length;
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        z: a.z + (b.z - a.z) * t,
        heading: Math.atan2(b.x - a.x, b.z - a.z),
      };
    }
    travelled += length;
  }
  return null;
}

function wrap(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

export function planHumps(graph: RoadGraph, seed: number): Hump[] {
  const random = createRandom(seed * 7547 + 3);
  const humps: Hump[] = [];
  for (const edge of graph.edges) {
    if (edge.area !== 'hillside') continue;
    const spacing = SPACING[edge.kind];
    if (!spacing || edge.length < END_CLEAR * 2) continue;
    // The first hump somewhere in the first gap, so short roads get one only sometimes.
    let at = END_CLEAR + random() * spacing * (1 - JITTER);
    while (at < edge.length - END_CLEAR) {
      const here = stationAt(edge, at);
      const before = stationAt(edge, at - LOOK);
      const after = stationAt(edge, at + LOOK);
      if (here && before && after) {
        const bend = Math.max(
          Math.abs(wrap(here.heading - before.heading)),
          Math.abs(wrap(after.heading - here.heading)),
        );
        const grade = (after.y - before.y) / (LOOK * 2);
        if (bend <= MAX_BEND && Math.abs(grade) <= MAX_GRADE) {
          humps.push({
            edge: edge.id,
            x: here.x,
            y: here.y,
            z: here.z,
            heading: here.heading,
            grade,
            width: edge.width,
          });
          at += spacing * (1 - JITTER + random() * JITTER * 2);
          continue;
        }
      }
      // Not a good spot: try a little further on.
      at += 4;
    }
  }
  return humps;
}
