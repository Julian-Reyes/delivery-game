import { ROAD_KINDS } from './graph';
import type { RoadPoint } from './graph';
import { PlanDistances } from './distances';
import { filletPath, fitProfile } from './design';
import type { Control, DesignedRoad, RoadPlan } from './design';
import { SegmentIndex, approachRun, clearOf, overrunsRoad } from './streets';
import { ROAD_SHOULDER } from '../terrain';
import type { Junctions, StreetArea } from './streets';

/**
 * Link lanes: short lanes that close the loops the other passes leave open. The grown
 * network is mostly branches hanging off the main roads, so two doors 40 m apart can be
 * 300 m apart by road, and many lanes end in a turning pad. This pass looks for the places
 * where the network is most roundabout (two roads close together on the ground but far
 * apart by road, or a dead end near another road) and joins them with a lane, if the hill,
 * the grade and the houses between allow it. Real favelas are like that: a maze of short
 * cuts, not a tree.
 *
 * Each link leaves both roads square on, runs flat across their width and shoulder, then
 * climbs on a diagonal between them; the corners are rounded to the lane's radius.
 */

/** Shortest and longest straight distance between the two ends of a link. */
const MIN_RUN = 14;
const MAX_RUN = 90;
/** Links are planned at a little under the lane limit, so rounding never pushes them over. */
const PLAN_GRADE = 0.21;
/** Straight out from each road before the link may turn. */
const MIN_LEAVE = 8;
/** A link must save at least this much riding between its ends to be worth building. */
const MIN_SAVING = 70;
/** And the route it replaces must be this many times longer than the link. */
const MIN_RATIO = 2.4;
/** Joining a dead end to the network counts as this much saving on top. */
const DEAD_END_BONUS = 90;
/** Deepest cutting or highest fill a link may need anywhere along it. */
const MAX_CUT = 3.5;
/** Room for a row of houses between a link and the road it leaves (as in `streets.ts`). */
const HOUSE_ROOM = 8;
/** Room between a link and roads it passes: one row of small houses. */
const LINK_ROOM = 6;
/** Most a link may sit above or below a road whose flat bed overlaps its own. */
const MAX_STACK = 5.5;
/** How fast a link must climb out of the cutting a main road runs in, per metre. */
const CUTTING_RECOVERY = 0.06;
/** Road points sampled for link ends this far apart. */
const SAMPLE = 6;
/** Links accepted in one round must be this far apart (route distances go stale). */
const ROUND_SPACING = 70;
const ROUNDS = 12;
/** Links shorter than this are alleys, the rest lanes. */
const ALLEY_LENGTH = 32;
/** Angles off square a link may leave a road at, tried in order. */
const SKEWS = [0, 0.45, 0.8];

export interface LinkOptions {
  area: StreetArea;
  groundAt: (x: number, z: number) => number;
  /** Every rideable road planned in the area so far. */
  roads: readonly DesignedRoad[];
  junctions: Junctions;
  /** Stop after this many links. */
  maxLinks?: number;
}

interface End {
  road: DesignedRoad;
  index: number;
  point: RoadPoint;
  /** The end of a road with nothing beyond it. */
  tip: boolean;
}

interface Candidate {
  from: End;
  to: End;
  run: number;
  score: number;
}

function headingAt(points: readonly RoadPoint[], i: number): { x: number; z: number } {
  const a = points[Math.max(0, i - 2)];
  const b = points[Math.min(points.length - 1, i + 2)];
  if (!a || !b) return { x: 0, z: 1 };
  const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  return { x: (b.x - a.x) / length, z: (b.z - a.z) / length };
}

export function addLinks(plan: RoadPlan, options: LinkOptions): DesignedRoad[] {
  const { area, groundAt, junctions } = options;
  const maxLinks = options.maxLinks ?? Infinity;
  const roads = options.roads.filter((road) => ROAD_KINDS[road.kind].motorcycle);
  const index = new SegmentIndex();
  for (const road of roads) index.addRoad(road, false);
  const inside = (p: { x: number; z: number }, margin: number): boolean =>
    p.x > area.x0 + margin &&
    p.x < area.x1 - margin &&
    p.z > area.z0 + margin &&
    p.z < area.z1 - margin;
  const width = ROAD_KINDS.lane.width;
  const added: DesignedRoad[] = [];

  /** Whether a road end has no other road at it. */
  const isTip = (road: DesignedRoad, p: RoadPoint): boolean =>
    !roads.some(
      (other) => other !== road && other.points.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 1),
    );

  /** Points along each road where a link may start or end. */
  const ends = (): End[] => {
    const out: End[] = [];
    for (const road of roads) {
      const last = road.points.length - 1;
      let travelled = 0;
      let next = SAMPLE;
      for (let i = 1; i < last; i++) {
        const a = road.points[i - 1];
        const p = road.points[i];
        if (!a || !p) continue;
        travelled += Math.hypot(p.x - a.x, p.z - a.z);
        if (travelled < next) continue;
        next = travelled + SAMPLE;
        if (inside(p, 8) && junctions.spaced(road, p.x, p.z)) {
          out.push({ road, index: i, point: p, tip: false });
        }
      }
      for (const i of [0, last]) {
        const p = road.points[i];
        if (p && inside(p, 8) && isTip(road, p)) out.push({ road, index: i, point: p, tip: true });
      }
    }
    return out;
  };

  /**
   * Directions a link may set off in from a road end, best first: from a tip straight on,
   * or turned towards the other end (the turning pad leaves room); from the side of a road
   * square on, or angled towards the other end, which gives a climbing link more run.
   */
  const departures = (end: End, toward: RoadPoint): { x: number; z: number }[] => {
    const along = headingAt(end.road.points, end.index);
    const dx = toward.x - end.point.x;
    const dz = toward.z - end.point.z;
    const reach = Math.hypot(dx, dz) || 1;
    if (end.tip) {
      const ahead = end.index === 0 ? { x: -along.x, z: -along.z } : along;
      const direct = { x: dx / reach, z: dz / reach };
      const facing = ahead.x * direct.x + ahead.z * direct.z;
      if (facing <= 0) return [];
      return facing > 0.95 ? [ahead] : [ahead, direct];
    }
    const side = along.z * dx - along.x * dz >= 0 ? 1 : -1;
    const square = { x: along.z * side, z: -along.x * side };
    // Lean towards the other end along the road.
    const lean = along.x * dx + along.z * dz >= 0 ? 1 : -1;
    return SKEWS.map((skew) => {
      const c = Math.cos(skew);
      const s = Math.sin(skew) * lean;
      return { x: square.x * c + along.x * s, z: square.z * c + along.z * s };
    });
  };

  /** Lay out a link between two road ends and check it, or null if it does not fit. */
  const build = (from: End, to: End): DesignedRoad | null => {
    for (const outA of departures(from, to.point)) {
      for (const outB of departures(to, from.point)) {
        const design = layout(from, to, outA, outB);
        if (design) return design;
      }
    }
    return null;
  };

  const layout = (
    from: End,
    to: End,
    outA: { x: number; z: number },
    outB: { x: number; z: number },
  ): DesignedRoad | null => {
    const a = from.point;
    const b = to.point;
    const leaveA = Math.max(MIN_LEAVE, approachRun(from.road) + 2);
    const leaveB = Math.max(MIN_LEAVE, approachRun(to.road) + 2);
    const controls: Control[] = [
      [a.x, a.z],
      [a.x + outA.x * leaveA, a.z + outA.z * leaveA],
      [b.x + outB.x * leaveB, b.z + outB.z * leaveB],
      [b.x, b.z],
    ];
    const spec = ROAD_KINDS.lane;
    let path: { x: number; z: number }[];
    try {
      path = filletPath(controls, spec.minRadius * 1.2);
    } catch {
      return null;
    }
    if (!path.every((p) => inside(p, 6))) return null;
    let length = 0;
    for (let i = 1; i < path.length; i++) {
      const p = path[i - 1];
      const q = path[i];
      if (p && q) length += Math.hypot(q.x - p.x, q.z - p.z);
    }
    const flatA = approachRun(from.road);
    const flatB = approachRun(to.road);
    if (Math.abs(b.y - a.y) > (length - flatA - flatB) * PLAN_GRADE) return null;

    const heights = fitProfile(path, groundAt, spec.maxGrade * 0.97, a.y, b.y, {
      start: flatA,
      end: flatB,
    });
    // Main roads often run in a cutting or on a fill; a link may start in it and climb out.
    const cutA = Math.abs(groundAt(a.x, a.z) - a.y);
    const cutB = Math.abs(groundAt(b.x, b.z) - b.y);
    let along = 0;
    for (let i = 0; i < path.length; i++) {
      const p = path[i];
      const h = heights[i];
      const prior = path[i - 1];
      if (p && prior) along += Math.hypot(p.x - prior.x, p.z - prior.z);
      const allowed = Math.max(
        MAX_CUT,
        cutA + 1 - along * CUTTING_RECOVERY,
        cutB + 1 - (length - along) * CUTTING_RECOVERY,
      );
      if (!p || h === undefined || Math.abs(groundAt(p.x, p.z) - h) > allowed) return null;
      const before = path[i - 1];
      const hb = heights[i - 1];
      if (before && hb !== undefined) {
        const run = Math.hypot(p.x - before.x, p.z - before.z);
        if (run > 1e-6 && Math.abs(h - hb) / run > spec.maxGrade) return null;
      }
    }

    // Near each junction the link may come close to the road it joins, out to where it has
    // drawn a row of houses' width away; an angled link takes longer to get there.
    const anchorRadius = (end: End, out: { x: number; z: number }, leave: number): number => {
      const square = end.tip
        ? 1
        : Math.abs(
            out.x * headingAt(end.road.points, end.index).z -
              out.z * headingAt(end.road.points, end.index).x,
          );
      const roadWidth = end.road.width ?? ROAD_KINDS[end.road.kind].width;
      return leave + ((roadWidth + width) / 2 + HOUSE_ROOM) / Math.max(0.5, square) + 2;
    };
    const anchors = [
      { road: from.road, x: a.x, z: a.z, radius: anchorRadius(from, outA, leaveA) },
      { road: to.road, x: b.x, z: b.z, radius: anchorRadius(to, outB, leaveB) },
    ];
    for (let i = 1; i < path.length; i++) {
      const p = path[i - 1];
      const q = path[i];
      if (p && q && !clearOf(index, p.x, p.z, q.x, q.z, width, false, anchors, LINK_ROOM))
        return null;
    }

    // The terrain is carved flat under each road out past its shoulder, and where two beds
    // overlap the lower wins; the road skirts hide only so deep a drop at the edge.
    const points = path.map((p, i) => ({ x: p.x, y: heights[i] ?? a.y, z: p.z }));
    for (const p of points) {
      const reach = width / 2 + ROAD_SHOULDER * 2 + 8;
      for (const s of index.near(p.x - reach, p.z - reach, p.x + reach, p.z + reach)) {
        // The roads joined too: one can curl back under the link. Near the junction their
        // heights match anyway.
        const other = s.road;
        const otherWidth = other.width ?? ROAD_KINDS[other.kind].width;
        const overlap = (width + otherWidth) / 2 + ROAD_SHOULDER * 2;
        for (const q of other.points) {
          if (Math.hypot(q.x - p.x, q.z - p.z) < overlap && Math.abs(q.y - p.y) > MAX_STACK) {
            return null;
          }
        }
      }
    }

    // Near a junction the clearance check excuses the road joined; still, the link must not
    // run over that road's paving except where they meet (as the validator checks).
    for (const [end, out] of [
      [from, outA],
      [to, outB],
    ] as const) {
      const along = headingAt(end.road.points, end.index);
      const sine = end.tip ? 1 : Math.abs(out.x * along.z - out.z * along.x);
      if (overrunsRoad(path, width, end.road, end.point, sine)) return null;
    }

    const kind = length < ALLEY_LENGTH ? 'alley' : 'lane';
    return {
      name: kind === 'alley' ? 'Beco' : 'Travessa',
      kind,
      area: area.area,
      points,
    };
  };

  for (let round = 0; round < ROUNDS && added.length < maxLinks; round++) {
    const distances = new PlanDistances(plan);
    const routeLength = (p: RoadPoint, q: RoadPoint): number => distances.route(p, q);

    const candidates: Candidate[] = [];
    const all = ends();
    for (const from of all) {
      // The nearest feasible end on each other road.
      const nearest = new Map<DesignedRoad, { to: End; run: number }>();
      for (const to of all) {
        if (to.road === from.road) continue;
        const a = from.point;
        const b = to.point;
        const run = Math.hypot(b.x - a.x, b.z - a.z);
        if (run < MIN_RUN || run > MAX_RUN) continue;
        const climb = run * 1.1 - approachRun(from.road) - approachRun(to.road);
        if (Math.abs(b.y - a.y) > climb * PLAN_GRADE) continue;
        const known = nearest.get(to.road);
        if (!known || run < known.run) nearest.set(to.road, { to, run });
      }
      for (const { to, run } of nearest.values()) {
        // A link to a dead end is considered from the dead end's side, with its heading.
        if (!from.tip && to.tip) continue;
        const route = routeLength(from.point, to.point);
        const estimate = run * 1.3;
        if (route < estimate * MIN_RATIO) continue;
        const score =
          route - estimate + (from.tip ? DEAD_END_BONUS : 0) + (to.tip ? DEAD_END_BONUS : 0);
        if (score < MIN_SAVING) continue;
        candidates.push({ from, to, run, score });
      }
    }
    candidates.sort((p, q) => q.score - p.score);

    const accepted: RoadPoint[] = [];
    for (const { from, to } of candidates) {
      if (added.length >= maxLinks) break;
      const near = (p: RoadPoint): boolean =>
        accepted.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < ROUND_SPACING);
      if (near(from.point) || near(to.point)) continue;
      // An earlier link this round may have used up the spacing at either end.
      if (!from.tip && !junctions.spaced(from.road, from.point.x, from.point.z)) continue;
      if (!to.tip && !junctions.spaced(to.road, to.point.x, to.point.z)) continue;
      const design = build(from, to);
      if (!design) continue;
      const link = plan.add(design);
      for (const end of [from, to]) {
        plan.junction(end.road, end.point.x, end.point.z);
        junctions.mark(end.road, end.point.x, end.point.z);
      }
      junctions.markEnds(link);
      index.addRoad(link, false);
      roads.push(link);
      added.push(link);
      accepted.push(from.point, to.point);
    }
    if (accepted.length === 0) break;
  }
  return added;
}
