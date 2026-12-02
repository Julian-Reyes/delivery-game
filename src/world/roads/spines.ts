import { createRandom } from '../random';
import { BIKE_TURN_RADIUS, ROAD_KINDS } from './graph';
import type { RoadPoint } from './graph';
import { filletPath, fitProfile } from './design';
import type { Control, DesignedRoad, RoadPlan } from './design';
import { ROAD_SHOULDER } from '../terrain';
import { SegmentIndex, approachRun, clearOf, overrunsRoad, stacksOver } from './streets';
import type { Junctions, StreetArea } from './streets';

/**
 * Climbing streets (ladeiras): the lanes that go up a favela rather than along it. Each
 * one climbs a strip of the hill in a zigzag, at a steady grade a motorcycle can ride,
 * from a road at the bottom of its strip to the top of the neighborhood. Where it meets a
 * road on the way up it crosses it and carries on, so it ties every road it passes into
 * a loop. Laid before the terraces, which then run from one climbing street to the next
 * instead of ending in the open.
 */

/** Planned grade of the zigzag legs, under the lane limit to leave room for the bends. */
const GRADE = 0.17;
const STEP = 8;
/**
 * Most a heading may change per step. A hairpin is two such corners in a row, rounded
 * tight: a wide hairpin on a steep hill spends too long heading straight up it.
 */
const MAX_TURN = 1.1;
/** Strips are this wide, so terraces between two climbing streets fit two house rows. */
const SPACING = 95;
const JITTER = 15;
/** The outermost strips run this far in from the sides of the area. */
const EDGE_STRIP = 35;
/** The zigzag swings this far either side of its strip's centre line. */
const HALF_WIDTH = 30;
/** Starts are taken from roads within this of a strip's centre line. */
const CATCH = 18;
/** Start points tried per road crossing a strip. */
const START_TRIES = 3;
const MAX_LENGTH = 700;
const MIN_LENGTH = 40;
const MAX_CUT = 3.5;
const CUTTING_RECOVERY = 0.06;
/** How far ahead a climbing street looks for a road to cross when its way is blocked. */
const JOIN_REACH = 30;
const HOUSE_ROOM = 8;
const PAD_RADIUS = Math.ceil(BIKE_TURN_RADIUS * 10) / 10 + 0.4;
/** A road a climbing street crosses must be met at least this square on, as a sine. */
const MIN_SIN = 0.6;
/** Narrowest angle a climbing street may leave its road at, as a sine (about 27 degrees). */
const LEAVE_MIN_SIN = 0.45;
/** Heading changes tried around the planned one at each step. */
const NUDGES = [0, -0.25, 0.25, -0.5, 0.5, -0.8, 0.8];
/** How far a climbing street may swing round to meet a road square on. */
const JOIN_SWING = 1.3;
/** Metres back along the climbing street over which a height difference at a join can spread. */
const JOIN_SPREAD = 20;
/** A climbing street may join its own road only this far round from where it left it. */
const HOST_GAP = 80;
/** Near its start a climbing street may stay this close to the road it left. */
const START_ROOM = 40;
/** Carrying on from a road's end, the zigzag keeps this much further out past the end. */
const ONWARD_CLEAR = 15;
/** Times a climbing street may be cut short to make its fitted profile work. */
const FIT_TRIES = 4;
/**
 * The legs of a hairpin must open out before they are far apart in height: the ground is
 * carved flat under each out past its shoulder, the lower leg wins where the two overlap,
 * and the upper leg's skirt hides only so deep a drop.
 */
const OWN_BED = ROAD_KINDS.lane.width + ROAD_SHOULDER * 2 + 1;
const STACK_MARGIN = 4.5;

type Point2 = { x: number; z: number };

function wrap(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

/** Heading straight uphill and how steep the ground is there, smoothed over a few metres. */
function fallLine(
  groundAt: (x: number, z: number) => number,
  x: number,
  z: number,
): { heading: number; slope: number } {
  const d = 6;
  const gx = (groundAt(x + d, z) - groundAt(x - d, z)) / (2 * d);
  const gz = (groundAt(x, z + d) - groundAt(x, z - d)) / (2 * d);
  return { heading: Math.atan2(gx, gz), slope: Math.hypot(gx, gz) };
}

function headingAt(points: readonly RoadPoint[], i: number): number {
  const a = points[Math.max(0, i - 2)];
  const b = points[Math.min(points.length - 1, i + 2)];
  if (!a || !b) return 0;
  return Math.atan2(b.x - a.x, b.z - a.z);
}

/** Arc length from the start of a road to one of its points, cached per road. */
const lengths = new WeakMap<DesignedRoad, number[]>();
function chainageAt(road: DesignedRoad, i: number): number {
  let out = lengths.get(road);
  if (!out) {
    const list = [0];
    for (let k = 1; k < road.points.length; k++) {
      const a = road.points[k - 1];
      const b = road.points[k];
      list.push((list[k - 1] ?? 0) + (a && b ? Math.hypot(b.x - a.x, b.z - a.z) : 0));
    }
    lengths.set(road, list);
    out = list;
  }
  return out[i] ?? 0;
}

/**
 * How far along a fitted road its profile first goes wrong: a step steeper than a lane
 * may climb, or deeper into (or higher off) the ground than `allowed` at that distance.
 */
function firstFailure(
  path: readonly Point2[],
  heights: readonly number[],
  groundAt: (x: number, z: number) => number,
  allowed: (along: number) => number,
): number | null {
  const maxGrade = ROAD_KINDS.lane.maxGrade + 1e-6;
  let along = 0;
  for (let k = 0; k < path.length; k++) {
    const p = path[k];
    const h = heights[k];
    if (!p || h === undefined) continue;
    const before = path[k - 1];
    const hb = heights[k - 1];
    if (before && hb !== undefined) {
      const run = Math.hypot(p.x - before.x, p.z - before.z);
      along += run;
      if (run > 1e-6 && Math.abs(h - hb) / run > maxGrade) return along;
    }
    if (Math.abs(groundAt(p.x, p.z) - h) > allowed(along)) return along;
  }
  return null;
}

export interface SpineOptions {
  seed: number;
  area: StreetArea;
  groundAt: (x: number, z: number) => number;
  /** Roads already planned; climbing streets start from them, cross them, and keep clear. */
  roads: readonly DesignedRoad[];
  junctions: Junctions;
  /** Climbing streets stop where the ground reaches this height. */
  maxY: number;
}

interface Start {
  road: DesignedRoad;
  point: RoadPoint;
  /** Centre line of the strip, as an x. */
  strip: number;
  /** Already a junction (the far side of a crossing): no spacing check. */
  through: boolean;
  /** The end of a road that stops in the open: carry straight on from it. */
  onward?: boolean;
}

export function addSpines(plan: RoadPlan, options: SpineOptions): DesignedRoad[] {
  const { area, groundAt, junctions } = options;
  const random = createRandom(options.seed * 69621 + 5);
  const index = new SegmentIndex();
  const roads = options.roads.filter((road) => road.kind !== 'stairs');
  for (const road of options.roads) index.addRoad(road, road.kind === 'stairs');
  const spec = ROAD_KINDS.lane;
  const width = spec.width;
  const added: DesignedRoad[] = [];
  const margin = 10;
  const inside = (x: number, z: number): boolean =>
    x > area.x0 + margin && x < area.x1 - margin && z > area.z0 + margin && z < area.z1 - margin;

  /** Lay one climbing street from `start`; returns where it crossed a road, if it did. */
  const climb = (start: Start): Start | null => {
    const { road: host, point: a } = start;
    const i = host.points.indexOf(a);
    const along = headingAt(host.points, i);
    const up = fallLine(groundAt, a.x, a.z);
    let heading: number;
    let departure: number;
    if (start.onward) {
      // Carry straight on from the end of a road that stops in the open.
      heading = i === 0 ? along + Math.PI : along;
      departure = 1;
    } else {
      // Leave along the first leg of the zigzag, towards the strip's centre where it can:
      // straight up the fall line would be steeper than a lane may climb. On a steep hill
      // that is a narrow angle to a road along the contour, so it is held to LEAVE_MIN_SIN.
      const across = up.slope > GRADE ? Math.acos(GRADE / up.slope) : 0;
      const departAt = (swing: number): number => {
        const leg = up.heading + swing * across;
        const sine = Math.sin(leg - along);
        if (Math.abs(sine) >= LEAVE_MIN_SIN) return leg;
        // Too shallow: turn it towards uphill until it leaves at the narrowest angle allowed.
        const side = Math.sign(Math.sin(up.heading - along)) || 1;
        const steeper = along + side * Math.asin(LEAVE_MIN_SIN);
        return Math.cos(steeper - up.heading) > 0 ? steeper : leg;
      };
      const towards = a.x < start.strip ? 1 : -1;
      heading = departAt(towards);
      if (
        Math.cos(heading - up.heading) <= 0 ||
        Math.abs(Math.sin(heading - along)) < LEAVE_MIN_SIN
      ) {
        heading = departAt(-towards);
      }
      if (Math.cos(heading - up.heading) <= 0) return null;
      departure = Math.abs(Math.sin(heading - along));
      if (departure < LEAVE_MIN_SIN - 1e-6) return null;
      if (!start.through && !junctions.spaced(host, a.x, a.z)) return null;
    }
    // Which way the zigzag is heading across the slope.
    let swing = Math.sin(heading) >= 0 ? 1 : -1;

    const hostWidth = host.width ?? ROAD_KINDS[host.kind].width;
    const anchors = [
      // The first leg climbs away from its road only slowly, across the slope; carrying
      // straight on from a road's end, it leaves at once.
      {
        road: host,
        x: a.x,
        z: a.z,
        radius: start.onward
          ? (width + hostWidth) / 2 + HOUSE_ROOM + 4
          : Math.max(START_ROOM, ((width + hostWidth) / 2 + HOUSE_ROOM) / departure + 4),
      },
    ];
    const startCut = Math.abs(groundAt(a.x, a.z) - a.y);
    const allowedCut = (d: number): number =>
      Math.max(MAX_CUT, startCut + 1 - d * CUTTING_RECOVERY);

    // Straight out across the host's shoulder before the zigzag starts.
    const leave = approachRun(host) / departure + STEP;
    const out = { x: a.x + Math.sin(heading) * leave, z: a.z + Math.cos(heading) * leave };
    const lift = spec.maxGrade * 0.9 * (leave - approachRun(host) / departure);
    const tip = {
      ...out,
      y: a.y + Math.max(-lift, Math.min(lift, groundAt(out.x, out.z) - a.y)),
    };
    if (!inside(tip.x, tip.z)) return null;
    if (!clearOf(index, a.x, a.z, tip.x, tip.z, width, false, anchors)) return null;
    const controls: Control[] = [
      [a.x, a.z],
      [tip.x, tip.z],
    ];
    // Heights along the way, to keep the legs of a hairpin apart (see `overLeg`).
    const levels = [a.y, tip.y];
    const overLeg = (x: number, z: number, y: number): boolean => {
      for (let k = 0; k + 3 < controls.length; k++) {
        const p = controls[k];
        const q = controls[k + 1];
        const yp = levels[k];
        if (!p || !q || yp === undefined) continue;
        const dx = q[0] - p[0];
        const dz = q[1] - p[1];
        const t = Math.max(
          0,
          Math.min(1, ((x - p[0]) * dx + (z - p[1]) * dz) / (dx * dx + dz * dz)),
        );
        const gap = Math.hypot(x - p[0] - dx * t, z - p[1] - dz * t);
        if (gap < OWN_BED && Math.abs(y - yp) > STACK_MARGIN) return true;
      }
      return false;
    };
    let length = leave;
    let blocked = false;
    for (let guard = 0; length < MAX_LENGTH && guard < 200; guard++) {
      if (groundAt(tip.x, tip.z) >= options.maxY) break;
      const fall = fallLine(groundAt, tip.x, tip.z);
      const across = fall.slope > GRADE ? Math.acos(GRADE / fall.slope) : 0;
      // Of the two ways across the slope at the planned grade, the one the zigzag is
      // swinging; at the edge of its strip it turns back the other way.
      const legs = [fall.heading + across, fall.heading - across];
      let desired = legs.find((h) => Math.sign(Math.sin(h)) === swing) ?? fall.heading;
      const offset = tip.x - start.strip;
      if (offset * swing > HALF_WIDTH) {
        swing = -swing;
        desired = legs.find((h) => Math.sign(Math.sin(h)) === swing) ?? fall.heading;
      }
      const aim = Math.max(-MAX_TURN, Math.min(MAX_TURN, wrap(desired - heading)));
      // Steer for the leg, but take whichever nearby heading keeps closest to the ground:
      // the terraced hill is lumpier than the smoothed fall line suggests.
      let best: { x: number; z: number; y: number; h: number; score: number } | null = null;
      let anyClear = false;
      let anyInside = false;
      for (const nudge of NUDGES) {
        const turn = Math.max(-MAX_TURN, Math.min(MAX_TURN, aim + nudge));
        const h = heading + turn;
        const x = tip.x + Math.sin(h) * STEP;
        const z = tip.z + Math.cos(h) * STEP;
        if (!inside(x, z)) continue;
        anyInside = true;
        const ground = groundAt(x, z);
        const limit = spec.maxGrade * STEP * 0.9;
        const y = tip.y + Math.max(-limit, Math.min(limit, ground - tip.y));
        const cut = Math.abs(ground - y);
        if (cut > allowedCut(length + STEP)) continue;
        if (overLeg(x, z, y)) continue;
        if (!clearOf(index, tip.x, tip.z, x, z, width, false, anchors)) continue;
        anyClear = true;
        const score = cut + Math.abs(nudge) * 2.5;
        if (!best || score < best.score) best = { x, z, y, h, score };
      }
      if (!anyInside) {
        swing = -swing;
        continue;
      }
      if (!best) {
        blocked = !anyClear;
        break;
      }
      const { x, z, y, h } = best;
      controls.push([x, z]);
      levels.push(y);
      tip.x = x;
      tip.z = z;
      tip.y = y;
      heading = h;
      length += STEP;
    }

    // Blocked by a road: cross it if the heights allow, otherwise end short of it.
    let end: { road: DesignedRoad; point: RoadPoint; index: number } | null = null;
    if (blocked) {
      for (const road of roads) {
        for (const [k, p] of road.points.entries()) {
          // Its own road only on another leg, further round a hairpin.
          if (road === host && Math.abs(chainageAt(road, k) - chainageAt(host, i)) < HOST_GAP)
            continue;
          const run = Math.hypot(p.x - tip.x, p.z - tip.z);
          if (run < 6 || run > JOIN_REACH) continue;
          const toward = Math.atan2(p.x - tip.x, p.z - tip.z);
          // It may swing round into the road for the last few metres.
          if (Math.abs(wrap(toward - heading)) > JOIN_SWING) continue;
          const sine = Math.abs(Math.sin(toward - headingAt(road.points, k)));
          if (sine < MIN_SIN) continue;
          // The fitted profile can spread a difference back along the last few steps.
          const rise = Math.max(0, run - approachRun(road)) + JOIN_SPREAD;
          if (Math.abs(p.y - tip.y) > rise * spec.maxGrade * 0.8) continue;
          if (!junctions.spaced(road, p.x, p.z)) continue;
          const roadWidth = road.width ?? ROAD_KINDS[road.kind].width;
          const anchor = {
            road,
            x: p.x,
            z: p.z,
            radius: ((width + roadWidth) / 2 + HOUSE_ROOM) / sine + 4,
          };
          if (!clearOf(index, tip.x, tip.z, p.x, p.z, width, false, [...anchors, anchor])) continue;
          if (!end || run < Math.hypot(end.point.x - tip.x, end.point.z - tip.z))
            end = { road, point: p, index: k };
        }
      }
    }

    if (length < (end ? STEP * 2 : MIN_LENGTH)) return null;

    // Round the corners and fit the heights. The trace only estimates them; where the
    // fitted profile comes out too steep or too deep in the hill, cut the street short
    // before that point and end it in a turning space instead.
    const radius = spec.minRadius * 1.2;
    let kept = controls;
    let path: Point2[];
    let heights: number[];
    for (let attempt = 0; ; attempt++) {
      if (attempt >= FIT_TRIES) return null;
      const finalControls: Control[] = end ? [...kept, [end.point.x, end.point.z]] : kept;
      try {
        path = filletPath(finalControls, radius);
      } catch {
        return null;
      }
      heights = fitProfile(path, groundAt, spec.maxGrade * 0.97, a.y, end?.point.y, {
        start: approachRun(host),
        end: end ? approachRun(end.road) : 0,
      });
      const failure = firstFailure(path, heights, groundAt, (d) => allowedCut(d) + 1.5);
      if (failure === null) break;
      end = null;
      const shorter: Control[] = [];
      let run = 0;
      for (const [k, c] of kept.entries()) {
        const before = kept[k - 1];
        if (before) run += Math.hypot(c[0] - before[0], c[1] - before[1]);
        if (run > failure - STEP) break;
        shorter.push(c);
      }
      if (run < MIN_LENGTH || shorter.length < 3) return null;
      kept = shorter;
    }
    if (!end) {
      // A turning space at the top, with room round it.
      const top = kept[kept.length - 1] ?? [tip.x, tip.z];
      const pad = PAD_RADIUS + HOUSE_ROOM / 2;
      if (!clearOf(index, top[0] - 0.01, top[1], top[0] + 0.01, top[1], pad * 2, false, anchors))
        return null;
    }
    // Joining its own road further round, the far end is that junction's business.
    const fromHost =
      end?.road === host
        ? path.filter((p) => Math.hypot(p.x - end.point.x, p.z - end.point.z) > START_ROOM)
        : path;
    if (overrunsRoad(fromHost, width, host, a, departure)) return null;
    if (end) {
      // Measure the angle it actually arrives at, after the corners are rounded.
      const last = path[path.length - 1];
      const before = path[Math.max(0, path.length - 4)];
      const arrive = last && before ? Math.atan2(last.x - before.x, last.z - before.z) : heading;
      const sine = Math.abs(Math.sin(arrive - headingAt(end.road.points, end.index)));
      if (sine < LEAVE_MIN_SIN) return null;
      if (overrunsRoad(path, width, end.road, end.point, sine)) return null;
    }

    const points = path.map((p, k) => ({ x: p.x, y: heights[k] ?? 0, z: p.z }));
    if (stacksOver(index, points, width)) return null;

    // Paralelepípedo: granite setts grip on a steep climb where smooth concrete would not.
    const road = plan.add({
      name: 'Ladeira',
      kind: 'lane',
      surface: 'cobble',
      area: area.area,
      points,
    });
    plan.junction(host, a.x, a.z);
    if (!start.through) junctions.mark(host, a.x, a.z);
    if (end) {
      plan.junction(end.road, end.point.x, end.point.z);
      junctions.mark(end.road, end.point.x, end.point.z);
    } else {
      const last = road.points[road.points.length - 1];
      if (last) plan.pad(last.x, last.z, PAD_RADIUS);
    }
    junctions.markEnds(road);
    index.addRoad(road, false);
    roads.push(road);
    added.push(road);
    return end ? { road: end.road, point: end.point, strip: start.strip, through: true } : null;
  };

  // First carry on from the roads that stop in the open, such as a main road that ends
  // part way up the hill: the climbing street takes over where it leaves off.
  for (const road of options.roads) {
    if (road.kind === 'stairs') continue;
    for (const end of [road.points[0], road.points[road.points.length - 1]]) {
      if (!end || !inside(end.x, end.z)) continue;
      const joined = options.roads.some(
        (other) =>
          other !== road && other.points.some((p) => Math.hypot(p.x - end.x, p.z - end.z) < 1),
      );
      if (joined) continue;
      // Its strip lies beyond the end, so the zigzag does not swing back over the road.
      const k = end === road.points[0] ? 0 : road.points.length - 1;
      const out = headingAt(road.points, k) + (k === 0 ? Math.PI : 0);
      const strip = end.x + Math.sin(out) * (HALF_WIDTH + ONWARD_CLEAR);
      let next: Start | null = { road, point: end, strip, through: true, onward: true };
      for (let hop = 0; next && hop < 12; hop++) next = climb(next);
    }
  }

  // Then one strip along each side of the area, where the contours run out, and the rest
  // spread evenly between, shifted a little by the seed.
  const first = area.x0 + EDGE_STRIP;
  const last = area.x1 - EDGE_STRIP;
  const count = Math.max(1, Math.round((last - first) / SPACING));
  const strips = Array.from({ length: count + 1 }, (_, k) => {
    const jitter = k === 0 || k === count ? 0 : (random() - 0.5) * 2 * JITTER;
    return first + ((last - first) * k) / count + jitter;
  });
  for (const centre of strips) {
    // Every road crossing the strip, lowest first: the first climbing street starts at the
    // bottom and crosses the roads above; later starts fill in what it could not reach.
    const starts: { road: DesignedRoad; choices: RoadPoint[]; strip: number }[] = [];
    for (const road of roads) {
      // A zigzag road crosses the strip several times: one start per crossing.
      let run: RoadPoint[] = [];
      for (const p of [...road.points, null]) {
        if (p && Math.abs(p.x - centre) < CATCH) {
          run.push(p);
        } else if (run.length > 0) {
          // Where the road sits on the hill rather than down in a cutting, nearest the
          // centre line first.
          const cutAt = (q: RoadPoint): number => Math.abs(groundAt(q.x, q.z) - q.y);
          const choices = run
            .filter((q, k) => k % 3 === 0 && junctions.spaced(road, q.x, q.z))
            .sort(
              (m, n) =>
                cutAt(m) + Math.abs(m.x - centre) * 0.1 - cutAt(n) - Math.abs(n.x - centre) * 0.1,
            )
            .slice(0, START_TRIES);
          if (choices.length > 0) starts.push({ road, choices, strip: centre });
          run = [];
        }
      }
    }
    starts.sort((p, q) => (p.choices[0]?.y ?? 0) - (q.choices[0]?.y ?? 0));
    for (const { road, choices, strip: centreLine } of starts) {
      for (const point of choices) {
        // A climbing street in this strip already crossed this road here.
        if (
          added.some((spine) =>
            spine.points.some((p) => Math.hypot(p.x - point.x, p.z - point.z) < 30),
          )
        )
          break;
        const before = added.length;
        let next: Start | null = { road, point, strip: centreLine, through: false };
        for (let hop = 0; next && hop < 12; hop++) next = climb(next);
        if (added.length > before) break;
      }
    }
  }
  return added;
}
