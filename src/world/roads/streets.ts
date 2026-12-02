import { createRandom } from '../random';
import { BIKE_TURN_RADIUS, ROAD_KINDS } from './graph';
import type { AreaId, RoadKind, RoadPoint } from './graph';
import { filletPath, fitProfile, tooSteep } from './design';
import type { Control, DesignedRoad, RoadPlan } from './design';
import { ROAD_SHOULDER } from '../terrain';
import { PlanDistances } from './distances';

/**
 * Grows the small streets of a favela from its main roads: secondary streets, lanes and
 * alleys that wind along the hillside, loop back into other roads where the heights allow,
 * or end in a small turning space; then stairs between roads at different heights.
 *
 * Every step of every street is checked as it grows: it must stay on the ground (no deep
 * cuttings), within its kind's grade, inside the area, and far enough from every other
 * road to leave room for a row of houses. Deterministic for a seed.
 */

export interface StreetArea {
  area: AreaId;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

interface Segment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  width: number;
  road: DesignedRoad;
  pedestrian: boolean;
}

const STEP = 8;
const TURNS = [-0.5, -0.25, 0, 0.25, 0.5];
/** A new street heads straight out this far before it may turn, to get clear of its host. */
const LEAVE_STEPS = 3;
const LEAVE_TURNS = [-0.1, 0, 0.1];
/** How far off square a crossroads street crosses its trunk. */
const CROSSROAD_SKEW = 0.7;
/** How fast a street must climb out of the cutting its trunk runs in, per metre. */
const CUTTING_RECOVERY = 0.06;
/** Deepest cutting or highest fill a growing street may need at any step. */
const MAX_CUT = 3;
/** Room between the edges of two roads for a row of houses (back to back or facing). */
const HOUSE_ROOM = 8;
/**
 * Pedestrian stairs squeeze between houses, but must stay out of other roads' flat beds
 * (half-width plus shoulder), or the terrain cannot be cut for both.
 */
const STAIR_ROOM = ROAD_SHOULDER + 1;
const HASH_CELL = 12;
/** Clearance is checked in pieces this long. */
const PIECE = 2;
/** Junctions on the same road at least this far apart. */
const JUNCTION_SPACING = 22;
/** No street starts this close to either end of the road it grows from. */
const END_CLEARANCE = 30;
const PAD_RADIUS = Math.ceil(BIKE_TURN_RADIUS * 10) / 10 + 0.4;
/** Level landing at each end of a stair flight, beyond the road's own approach. */
const STAIR_LANDING = 4;
/** Metres over which a flight eases from its landing into its full pitch. */
const STAIR_EASE = 3;
/** Stairways at least this far apart at either end. */
const STAIR_SPACING = 30;
const MAX_STAIR_GRADE = 0.75;
/** Longest straight distance a flight may span, landings included. */
const STAIR_REACH = 100;
/** A flight must save this much walking, and the way round be this many times longer. */
const STAIR_MIN_SAVING = 40;
const STAIR_MIN_RATIO = 2.5;
const STAIR_ROUNDS = 5;
const STAIR_TRIES_PER_PAIR = 6;
/**
 * A stair landing may be closer to another junction than a street could: people on foot
 * need no room to turn.
 */
const STAIR_JUNCTION_SPACING = 12;
/** A flight leaves a road at no less than about 37 degrees to it. */
const STAIR_MIN_SIN = 0.6;
/** Landing points tried on each road a flight could reach, at least this far apart. */
const STAIR_TARGETS = 4;
const STAIR_TARGET_SPREAD = 8;
/** Flights added in the same round this far apart, as the walking distances go stale. */
const STAIR_ROUND_SPACING = 60;

/**
 * Share of a flight's climb done at `u` (0 to 1 along it): a steady pitch, eased in and
 * out over `ease` of its length at each end with parabolic bends.
 */
function easedFlight(u: number, ease: number): number {
  if (ease <= 0) return u;
  const pitch = 1 / (1 - ease);
  if (u < ease) return (pitch * u * u) / (2 * ease);
  if (u > 1 - ease) return 1 - (pitch * (1 - u) * (1 - u)) / (2 * ease);
  return pitch * (u - ease / 2);
}

/**
 * How far a road joining `road` runs level before it may climb: across that road's
 * half-width and the flat shoulder the terrain keeps beside it.
 */
export function approachRun(road: DesignedRoad): number {
  return (road.width ?? ROAD_KINDS[road.kind].width) / 2 + ROAD_SHOULDER + 0.5;
}

export class SegmentIndex {
  private readonly cells = new Map<number, Segment[]>();

  private key(ix: number, iz: number): number {
    return (ix + 4000) * 8000 + (iz + 4000);
  }

  add(segment: Segment): void {
    const pad = segment.width / 2 + HOUSE_ROOM;
    const ix0 = Math.floor((Math.min(segment.ax, segment.bx) - pad) / HASH_CELL);
    const ix1 = Math.floor((Math.max(segment.ax, segment.bx) + pad) / HASH_CELL);
    const iz0 = Math.floor((Math.min(segment.az, segment.bz) - pad) / HASH_CELL);
    const iz1 = Math.floor((Math.max(segment.az, segment.bz) + pad) / HASH_CELL);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const k = this.key(ix, iz);
        let bucket = this.cells.get(k);
        if (!bucket) this.cells.set(k, (bucket = []));
        bucket.push(segment);
      }
    }
  }

  addRoad(road: DesignedRoad, pedestrian: boolean): void {
    const width = road.width ?? ROAD_KINDS[road.kind].width;
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1];
      const b = road.points[i];
      if (a && b) this.add({ ax: a.x, az: a.z, bx: b.x, bz: b.z, width, road, pedestrian });
    }
  }

  /** Segments near a box, each once. */
  near(x0: number, z0: number, x1: number, z1: number): Set<Segment> {
    const found = new Set<Segment>();
    for (let ix = Math.floor(x0 / HASH_CELL); ix <= Math.floor(x1 / HASH_CELL); ix++) {
      for (let iz = Math.floor(z0 / HASH_CELL); iz <= Math.floor(z1 / HASH_CELL); iz++) {
        for (const segment of this.cells.get(this.key(ix, iz)) ?? []) found.add(segment);
      }
    }
    return found;
  }
}

function pointToSegment(px: number, pz: number, s: Segment): number {
  const dx = s.bx - s.ax;
  const dz = s.bz - s.az;
  const length2 = dx * dx + dz * dz;
  const t =
    length2 > 0 ? Math.max(0, Math.min(1, ((px - s.ax) * dx + (pz - s.az) * dz) / length2)) : 0;
  return Math.hypot(px - (s.ax + dx * t), pz - (s.az + dz * t));
}

function segmentGap(ax: number, az: number, bx: number, bz: number, s: Segment): number {
  // Two segments either cross (gap 0) or are closest at one of the four endpoints.
  const cross = (ux: number, uz: number, vx: number, vz: number): number => ux * vz - uz * vx;
  const d1 = cross(bx - ax, bz - az, s.ax - ax, s.az - az);
  const d2 = cross(bx - ax, bz - az, s.bx - ax, s.bz - az);
  const d3 = cross(s.bx - s.ax, s.bz - s.az, ax - s.ax, az - s.az);
  const d4 = cross(s.bx - s.ax, s.bz - s.az, bx - s.ax, bz - s.az);
  if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
  const self: Segment = { ...s, ax, az, bx, bz };
  return Math.min(
    pointToSegment(ax, az, s),
    pointToSegment(bx, bz, s),
    pointToSegment(s.ax, s.az, self),
    pointToSegment(s.bx, s.bz, self),
  );
}

/** Horizontal distance from a point to a road's centreline. */
function distanceToRoad(p: { x: number; z: number }, road: DesignedRoad): number {
  let best = Infinity;
  for (let i = 1; i < road.points.length; i++) {
    const a = road.points[i - 1];
    const b = road.points[i];
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const length2 = dx * dx + dz * dz;
    const t =
      length2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / length2)) : 0;
    best = Math.min(best, Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t)));
  }
  return best;
}

/**
 * Whether a path joining `road` at `junction` runs over that road's paving anywhere but at
 * the junction, out to where the angle between them (`sine`) has separated them. The
 * clearance checks excuse the road joined near the junction, so this catches a path that
 * leaves at a glancing angle or curls back alongside.
 */
export function overrunsRoad(
  path: readonly { x: number; z: number }[],
  width: number,
  road: DesignedRoad,
  junction: { x: number; z: number },
  sine: number,
): boolean {
  const touching = ((road.width ?? ROAD_KINDS[road.kind].width) + width) / 2;
  const exempt = touching / Math.max(0.17, sine) + 2;
  return path.some(
    (p) =>
      Math.hypot(p.x - junction.x, p.z - junction.z) >= exempt &&
      distanceToRoad(p, road) < touching + 1,
  );
}

/** Most a new road may sit above or below a road whose flat bed overlaps its own. */
const MAX_STACK = 5.5;

/**
 * Whether a new road would sit too far above or below a road it passes close to. The
 * terrain is carved flat under each road out past its shoulder, and where two beds overlap
 * the lower wins; the road skirts hide only so deep a drop at the edge. Checks the roads
 * joined too: one can curl back under the new road. Near a junction their heights match.
 */
export function stacksOver(
  index: SegmentIndex,
  points: readonly RoadPoint[],
  width: number,
): boolean {
  // Its own legs too, where it doubles back in a hairpin. Points close along the road are
  // within the grade of each other, so only the far leg can fail.
  const own = width + ROAD_SHOULDER * 2;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!p) continue;
    for (let j = i + 1; j < points.length; j++) {
      const q = points[j];
      if (q && Math.abs(q.y - p.y) > MAX_STACK && Math.hypot(q.x - p.x, q.z - p.z) < own) {
        return true;
      }
    }
  }
  for (const p of points) {
    const reach = width / 2 + ROAD_SHOULDER * 2 + 8;
    const roads = new Set<DesignedRoad>();
    for (const s of index.near(p.x - reach, p.z - reach, p.x + reach, p.z + reach))
      roads.add(s.road);
    for (const other of roads) {
      const otherWidth = other.width ?? ROAD_KINDS[other.kind].width;
      const overlap = (width + otherWidth) / 2 + ROAD_SHOULDER * 2;
      for (const q of other.points) {
        if (Math.hypot(q.x - p.x, q.z - p.z) < overlap && Math.abs(q.y - p.y) > MAX_STACK) {
          return true;
        }
      }
    }
  }
  return false;
}

/** Where segment ab crosses segment pq, as fractions along each, or null if they miss. */
function crossingAt(
  a: { x: number; z: number },
  b: { x: number; z: number },
  p: { x: number; z: number },
  q: { x: number; z: number },
): { t: number; u: number } | null {
  const denominator = (b.x - a.x) * (q.z - p.z) - (b.z - a.z) * (q.x - p.x);
  if (Math.abs(denominator) < 1e-12) return null;
  const t = ((p.x - a.x) * (q.z - p.z) - (p.z - a.z) * (q.x - p.x)) / denominator;
  const u = ((p.x - a.x) * (b.z - a.z) - (p.z - a.z) * (b.x - a.x)) / denominator;
  return t > 0 && t < 1 && u >= 0 && u <= 1 ? { t, u } : null;
}

/** A junction a new street hangs off: it may come close to that road near that point. */
interface Anchor {
  road: DesignedRoad;
  x: number;
  z: number;
  radius: number;
}

/**
 * Whether a straight run is far enough from every road, except near the junctions it is
 * allowed to approach. Checked in short pieces, so only the part near a junction is excused.
 */
export function clearOf(
  index: SegmentIndex,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  width: number,
  pedestrian: boolean,
  anchors: readonly Anchor[],
  /** Room to leave between road edges; less than a full row of houses for short links. */
  room: number = HOUSE_ROOM,
): boolean {
  // One lookup for the whole run; each piece then checks only the segments near it.
  const reach = width / 2 + HOUSE_ROOM + 8;
  const nearby = [
    ...index.near(
      Math.min(ax, bx) - reach,
      Math.min(az, bz) - reach,
      Math.max(ax, bx) + reach,
      Math.max(az, bz) + reach,
    ),
  ];
  if (nearby.length === 0) return true;
  const pieces = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / PIECE));
  for (let k = 0; k < pieces; k++) {
    const t0 = k / pieces;
    const t1 = (k + 1) / pieces;
    if (
      !clearPiece(
        nearby,
        ax + (bx - ax) * t0,
        az + (bz - az) * t0,
        ax + (bx - ax) * t1,
        az + (bz - az) * t1,
        width,
        pedestrian,
        anchors,
        room,
      )
    ) {
      return false;
    }
  }
  return true;
}

function clearPiece(
  nearby: readonly Segment[],
  ax: number,
  az: number,
  bx: number,
  bz: number,
  width: number,
  pedestrian: boolean,
  anchors: readonly Anchor[],
  houseRoom: number,
): boolean {
  const x0 = Math.min(ax, bx);
  const x1 = Math.max(ax, bx);
  const z0 = Math.min(az, bz);
  const z1 = Math.max(az, bz);
  for (const s of nearby) {
    const room = pedestrian || s.pedestrian ? STAIR_ROOM : houseRoom;
    const needed = (width + s.width) / 2 + room;
    // Boxes further apart than the room needed can't be too close.
    if (
      Math.min(s.ax, s.bx) - x1 >= needed ||
      x0 - Math.max(s.ax, s.bx) >= needed ||
      Math.min(s.az, s.bz) - z1 >= needed ||
      z0 - Math.max(s.az, s.bz) >= needed
    )
      continue;
    if (segmentGap(ax, az, bx, bz, s) >= needed) continue;
    const excused = anchors.some(
      (anchor) =>
        anchor.road === s.road &&
        Math.hypot(ax - anchor.x, az - anchor.z) < anchor.radius &&
        Math.hypot(bx - anchor.x, bz - anchor.z) < anchor.radius,
    );
    if (!excused) return false;
  }
  return true;
}

export interface StreetOptions {
  seed: number;
  area: StreetArea;
  groundAt: (x: number, z: number) => number;
  /** Roads the streets may grow from, already in the plan. */
  trunks: readonly DesignedRoad[];
  /** How many street starts to try along each trunk, per 100 m. */
  density: number;
  /**
   * Grow a street off both sides of the same point, making four-way crossroads on the
   * trunks, and skip the second generation of lanes off the new streets.
   */
  crossroads?: boolean;
  /** Other roads already planned that new streets must keep clear of. */
  avoid?: readonly DesignedRoad[];
  junctions: Junctions;
  /** Shortest street that may end in a turning space instead of meeting another road. */
  minDeadEnd?: number;
}

/**
 * Where roads already meet, so new junctions keep a sensible distance from each other and
 * from road ends. Shared by the streets and the stairs.
 */
export class Junctions {
  private readonly points = new Map<DesignedRoad, { x: number; z: number }[]>();

  /** Whether a new junction at (x, z) keeps its distance from the others on `road`. */
  spaced(road: DesignedRoad, x: number, z: number, spacing: number = JUNCTION_SPACING): boolean {
    return (this.points.get(road) ?? []).every((j) => Math.hypot(j.x - x, j.z - z) >= spacing);
  }

  mark(road: DesignedRoad, x: number, z: number): void {
    const list = this.points.get(road) ?? [];
    list.push({ x, z });
    this.points.set(road, list);
  }

  markEnds(road: DesignedRoad): void {
    const first = road.points[0];
    const last = road.points[road.points.length - 1];
    if (first) this.mark(road, first.x, first.z);
    if (last) this.mark(road, last.x, last.z);
  }
}

interface Tip {
  x: number;
  z: number;
  y: number;
  heading: number;
}

/** Direction of a road at one of its points, as a heading (0 = +z, π/2 = +x). */
function headingAt(points: readonly RoadPoint[], i: number): number {
  const a = points[Math.max(0, i - 2)];
  const b = points[Math.min(points.length - 1, i + 2)];
  if (!a || !b) return 0;
  return Math.atan2(b.x - a.x, b.z - a.z);
}

/** How much a road bends around a point, in radians over about 24 m. */
function bendAt(points: readonly RoadPoint[], i: number): number {
  const before = headingAt(points, Math.max(2, i - 6));
  const after = headingAt(points, Math.min(points.length - 3, i + 6));
  return Math.abs(Math.atan2(Math.sin(after - before), Math.cos(after - before)));
}

export function growStreets(plan: RoadPlan, options: StreetOptions): DesignedRoad[] {
  const { area, groundAt } = options;
  const random = createRandom(options.seed * 48271 + 11);
  const index = new SegmentIndex();
  for (const trunk of options.trunks) index.addRoad(trunk, false);
  for (const road of options.avoid ?? []) index.addRoad(road, road.kind === 'stairs');
  const added: DesignedRoad[] = [];

  const inside = (x: number, z: number, margin: number): boolean =>
    x > area.x0 + margin && x < area.x1 - margin && z > area.z0 + margin && z < area.z1 - margin;

  const { junctions } = options;
  const spacedFrom = (road: DesignedRoad, x: number, z: number): boolean =>
    junctions.spaced(road, x, z);
  const markJunction = (road: DesignedRoad, x: number, z: number): void => {
    junctions.mark(road, x, z);
  };
  for (const trunk of options.trunks) junctions.markEnds(trunk);

  /**
   * Grow one street from a point on `host`. Returns null if it came out too short or
   * could not be fitted.
   */
  const grow = (
    host: DesignedRoad,
    start: RoadPoint,
    heading: number,
    kind: RoadKind,
    /** The other half of a crossroads, which this street may touch at its start. */
    partner: DesignedRoad | null = null,
  ) => {
    const spec = ROAD_KINDS[kind];
    const width = spec.width;
    const hostWidth = host.width ?? ROAD_KINDS[host.kind].width;
    const startAnchor: Anchor = {
      road: host,
      x: start.x,
      z: start.z,
      // A diagonal crossing leaves its trunk at a narrow angle, so it stays close for
      // longer before the two diverge.
      radius:
        ((width + hostWidth) / 2 + HOUSE_ROOM) /
          (options.crossroads ? Math.cos(CROSSROAD_SKEW) : 1) +
        4,
    };
    const startAnchors: Anchor[] = partner
      ? [startAnchor, { road: partner, x: start.x, z: start.z, radius: startAnchor.radius }]
      : [startAnchor];
    // Most streets wander along the slope at a gentle grade; some climb.
    const targetGrade = (random() < 0.3 ? 0.6 : 0.15) * spec.maxGrade * (random() < 0.5 ? -1 : 1);
    const maxLength = 50 + random() * 130;
    const tip: Tip = { x: start.x, z: start.z, y: start.y, heading };
    // Main roads often run in a cutting; a street may start in it and climb out.
    const startCut = Math.abs(groundAt(start.x, start.z) - start.y);
    const allowedCut = (along: number): number =>
      Math.max(MAX_CUT, startCut + 1 - along * CUTTING_RECOVERY);
    const controls: Control[] = [[start.x, start.z]];
    let length = 0;

    while (length < maxLength) {
      let best: (Tip & { score: number }) | null = null;
      for (const turn of length < LEAVE_STEPS * STEP ? LEAVE_TURNS : TURNS) {
        const h = tip.heading + turn + (random() - 0.5) * 0.15;
        const x = tip.x + Math.sin(h) * STEP;
        const z = tip.z + Math.cos(h) * STEP;
        if (!inside(x, z, 6)) continue;
        const ground = groundAt(x, z);
        const climb = Math.max(
          -spec.maxGrade * STEP * 0.9,
          Math.min(spec.maxGrade * STEP * 0.9, ground - tip.y),
        );
        const y = tip.y + climb;
        if (Math.abs(ground - y) > allowedCut(length + STEP)) continue;
        if (!clearOf(index, tip.x, tip.z, x, z, width, false, startAnchors)) continue;
        const score =
          Math.abs(ground - (tip.y + targetGrade * STEP)) + Math.abs(turn) * 2 + random() * 0.8;
        if (!best || score < best.score) best = { x, z, y, heading: h, score };
      }
      if (!best) break;
      controls.push([best.x, best.z]);
      tip.x = best.x;
      tip.z = best.z;
      tip.y = best.y;
      tip.heading = best.heading;
      length += STEP;
    }
    if (length < 32) return null;

    // Finish: join a road just ahead if the heights allow, otherwise a turning space.
    let end: { road: DesignedRoad; point: RoadPoint } | null = null;
    for (const s of index.near(tip.x - 30, tip.z - 30, tip.x + 30, tip.z + 30)) {
      if (s.pedestrian || s.road === host) continue;
      const candidates = s.road.points.filter((p) => Math.hypot(p.x - tip.x, p.z - tip.z) < 28);
      for (const p of candidates) {
        const run = Math.hypot(p.x - tip.x, p.z - tip.z);
        if (run < 8) continue;
        // Arrive roughly head on, not doubling back.
        const toward = Math.atan2(p.x - tip.x, p.z - tip.z);
        if (
          Math.abs(Math.atan2(Math.sin(toward - tip.heading), Math.cos(toward - tip.heading))) > 0.7
        )
          continue;
        const climb = Math.max(0, run - approachRun(s.road));
        if (Math.abs(p.y - tip.y) > climb * spec.maxGrade * 0.8) continue;
        if (!spacedFrom(s.road, p.x, p.z)) continue;
        const otherWidth = s.road.width ?? ROAD_KINDS[s.road.kind].width;
        const endAnchor: Anchor = {
          road: s.road,
          x: p.x,
          z: p.z,
          radius: (width + otherWidth) / 2 + HOUSE_ROOM + 4,
        };
        if (!clearOf(index, tip.x, tip.z, p.x, p.z, width, false, [...startAnchors, endAnchor]))
          continue;
        if (!end || run < Math.hypot(end.point.x - tip.x, end.point.z - tip.z))
          end = { road: s.road, point: p };
      }
    }

    let path: { x: number; z: number }[];
    const finalControls: Control[] = end ? [...controls, [end.point.x, end.point.z]] : controls;
    try {
      path = filletPath(finalControls, spec.minRadius * 1.2);
    } catch {
      return null;
    }
    if (!end && length < (options.minDeadEnd ?? 0)) return null;
    if (!end) {
      // The turning space needs room too.
      const pad = PAD_RADIUS + HOUSE_ROOM / 2;
      for (const s of index.near(
        tip.x - pad - 8,
        tip.z - pad - 8,
        tip.x + pad + 8,
        tip.z + pad + 8,
      )) {
        if (pointToSegment(tip.x, tip.z, s) < pad + s.width / 2) return null;
      }
    }
    const heights = fitProfile(path, groundAt, spec.maxGrade * 0.97, start.y, end?.point.y, {
      start: approachRun(host),
      end: end ? approachRun(end.road) : 0,
    });
    if (tooSteep(path, heights, spec.maxGrade)) return null;
    // The fitted profile must still sit on the ground.
    let along = 0;
    for (const [i, p] of path.entries()) {
      const before = path[i - 1];
      if (before) along += Math.hypot(p.x - before.x, p.z - before.z);
      if (Math.abs(groundAt(p.x, p.z) - (heights[i] ?? 0)) > allowedCut(along) + 1.5) return null;
    }

    const road = plan.add({
      name: kind === 'secondary' ? 'Rua' : kind === 'lane' ? 'Travessa' : 'Beco',
      kind,
      area: area.area,
      points: path.map((p, i) => ({ x: p.x, y: heights[i] ?? 0, z: p.z })),
    });
    // Commit the junctions now that the street is accepted.
    plan.junction(host, start.x, start.z);
    markJunction(host, start.x, start.z);
    if (end) {
      plan.junction(end.road, end.point.x, end.point.z);
      markJunction(end.road, end.point.x, end.point.z);
      markJunction(road, end.point.x, end.point.z);
    } else {
      plan.pad(tip.x, tip.z, PAD_RADIUS);
      // filletPath ends exactly on the last control, so the pad sits on the end node.
      const last = road.points[road.points.length - 1];
      if (last) plan.pad(last.x, last.z, PAD_RADIUS);
    }
    junctions.markEnds(road);
    index.addRoad(road, false);
    added.push(road);
    return road;
  };

  /** Try street starts along a road, both sides, on its straighter stretches. */
  const sprout = (host: DesignedRoad, kinds: readonly RoadKind[]) => {
    const spacing = 100 / options.density;
    let next = spacing * (0.3 + random() * 0.7);
    let hostLength = 0;
    for (let i = 1; i < host.points.length; i++) {
      const a = host.points[i - 1];
      const b = host.points[i];
      if (a && b) hostLength += Math.hypot(b.x - a.x, b.z - a.z);
    }
    let travelled = 0;
    for (let i = 3; i < host.points.length - 3; i++) {
      const a = host.points[i - 1];
      const p = host.points[i];
      if (!a || !p) continue;
      travelled += Math.hypot(p.x - a.x, p.z - a.z);
      if (travelled < next) continue;
      // Keep clear of the host's own ends: entrances, junctions and squares.
      if (travelled < END_CLEARANCE || hostLength - travelled < END_CLEARANCE) continue;
      next = travelled + spacing * (0.6 + random() * 0.8);
      if (bendAt(host.points, i) > 0.35 || !spacedFrom(host, p.x, p.z) || !inside(p.x, p.z, 8))
        continue;
      const kind = kinds[Math.floor(random() * kinds.length)] ?? 'lane';
      const first = random() < 0.5 ? 1 : -1;
      if (options.crossroads) {
        // One street straight through the trunk, crossing it on a diagonal: square on, it
        // would climb the full slope, steeper than any street may.
        const out = headingAt(host.points, i) + first * (Math.PI / 2 - CROSSROAD_SKEW);
        const half = grow(host, p, out, kind);
        grow(host, p, out + Math.PI, kind, half);
      } else {
        const out = headingAt(host.points, i) + first * (Math.PI / 2 + (random() - 0.5) * 0.5);
        grow(host, p, out, kind);
      }
    }
  };

  for (const trunk of options.trunks) {
    sprout(
      trunk,
      options.crossroads ? ['lane', 'lane', 'secondary'] : ['secondary', 'lane', 'lane'],
    );
  }
  // Second generation: lanes and alleys off the first streets.
  if (!options.crossroads) for (const street of [...added]) sprout(street, ['lane', 'alley']);

  return added;
}

/**
 * Pedestrian stairs between roads at different heights: straight flights where the hill
 * makes walking round a long way. The flights that save the most walking go in first, in
 * rounds, re-measuring the network between rounds. Each must clear every other road.
 */
export function addStairs(
  plan: RoadPlan,
  roads: readonly DesignedRoad[],
  options: {
    seed: number;
    area: StreetArea;
    groundAt: (x: number, z: number) => number;
    junctions: Junctions;
  },
): DesignedRoad[] {
  const random = createRandom(options.seed * 69621 + 3);
  const index = new SegmentIndex();
  for (const road of roads) index.addRoad(road, road.kind === 'stairs');
  const width = ROAD_KINDS.stairs.width;
  const used: { x: number; z: number }[] = [];
  const added: DesignedRoad[] = [];
  const usedNear = (p: { x: number; z: number }, spacing: number, list = used): boolean =>
    list.some((u) => Math.hypot(u.x - p.x, u.z - p.z) < spacing);

  /** A straight flight from a to b, level across each road first, or null if it does not fit. */
  const flight = (
    from: DesignedRoad,
    a: RoadPoint,
    to: DesignedRoad,
    b: RoadPoint,
  ): RoadPoint[] | null => {
    const run = Math.hypot(b.x - a.x, b.z - a.z);
    // One terrain cell further than a road would, since the flight drops away steeply.
    const fromLevel = approachRun(from) + STAIR_LANDING;
    const toLevel = approachRun(to) + STAIR_LANDING;
    const flightRun = run - fromLevel - toLevel;
    // The flight eases out of each landing rather than kinking: the terrain grid cannot
    // follow a sharp knee under it. The share of the flight spent easing at each end:
    const ease = flightRun > 0 ? Math.min(0.3, STAIR_EASE / flightRun) : 0;
    // No flight steeper than a real stairway, about 37 degrees.
    if (flightRun < 6 || Math.abs(b.y - a.y) / (flightRun * (1 - ease)) > MAX_STAIR_GRADE)
      return null;
    // A flight leaves each road well off its line: at a glancing angle it would run along
    // the road's shoulder. The more angled, the further it stays near the road.
    const across = (road: DesignedRoad, p: RoadPoint): number => {
      const i = road.points.indexOf(p);
      const h = headingAt(road.points, i < 0 ? 0 : i);
      return Math.abs(Math.sin(h) * (b.z - a.z) - Math.cos(h) * (b.x - a.x)) / run;
    };
    const sinFrom = across(from, a);
    const sinTo = across(to, b);
    if (sinFrom < STAIR_MIN_SIN || sinTo < STAIR_MIN_SIN) return null;
    const room = (road: DesignedRoad): number =>
      ((road.width ?? ROAD_KINDS[road.kind].width) + width) / 2 + STAIR_ROOM;
    const anchors: Anchor[] = [
      { road: from, x: a.x, z: a.z, radius: fromLevel + 4 + room(from) / sinFrom },
      { road: to, x: b.x, z: b.z, radius: toLevel + 4 + room(to) / sinTo },
    ];
    // The flight must not bury itself or float far off the hill.
    const steps = Math.ceil(run / 2);
    const points: RoadPoint[] = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      const u = Math.min(1, Math.max(0, (t * run - fromLevel) / flightRun));
      const y = a.y + (b.y - a.y) * easedFlight(u, ease);
      if (Math.abs(options.groundAt(x, z) - y) > 4) return null;
      points.push({ x, y, z });
    }
    if (overrunsRoad(points, width, from, a, sinFrom) || overrunsRoad(points, width, to, b, sinTo))
      return null;
    return clearOf(index, a.x, a.z, b.x, b.z, width, true, anchors) ? points : null;
  };

  /**
   * The stops of a staircase from a to b: where its straight line crosses other roads it
   * lands on them, so a long staircase climbs as flights between the roads it crosses.
   */
  const stops = (
    from: DesignedRoad,
    a: RoadPoint,
    to: DesignedRoad,
    b: RoadPoint,
  ): { road: DesignedRoad; point: RoadPoint }[] | null => {
    const crossings: { t: number; road: DesignedRoad; point: RoadPoint }[] = [];
    for (const road of roads) {
      if (road === from || road === to || road.kind === 'stairs') continue;
      for (let i = 1; i < road.points.length; i++) {
        const p = road.points[i - 1];
        const q = road.points[i];
        if (!p || !q) continue;
        const hit = crossingAt(a, b, p, q);
        if (!hit) continue;
        const { t } = hit;
        // Land on the road's own point nearest the crossing, where the junction goes.
        const point = hit.u < 0.5 ? p : q;
        if (!options.junctions.spaced(road, point.x, point.z, STAIR_JUNCTION_SPACING)) return null;
        if (usedNear(point, STAIR_SPACING)) return null;
        crossings.push({ t, road, point });
      }
    }
    crossings.sort((p, q) => p.t - q.t);
    // A road crossed twice would put two landings on it a few metres apart.
    if (new Set(crossings.map((c) => c.road)).size < crossings.length) return null;
    return [
      { road: from, point: a },
      ...crossings.map(({ road, point }) => ({ road, point })),
      { road: to, point: b },
    ];
  };

  const boxes = new Map(
    roads.map((road) => [
      road,
      {
        x0: Math.min(...road.points.map((p) => p.x)),
        x1: Math.max(...road.points.map((p) => p.x)),
        z0: Math.min(...road.points.map((p) => p.z)),
        z1: Math.max(...road.points.map((p) => p.z)),
        y1: Math.max(...road.points.map((p) => p.y)),
      },
    ]),
  );
  const walking = (): boolean => true;
  for (let round = 0; round < STAIR_ROUNDS; round++) {
    const distances = new PlanDistances(plan, walking);
    const candidates: {
      from: DesignedRoad;
      a: RoadPoint;
      to: DesignedRoad;
      b: RoadPoint;
      score: number;
    }[] = [];
    for (const from of roads) {
      if (from.kind === 'stairs') continue;
      for (let i = 4; i < from.points.length - 4; i += 3 + Math.floor(random() * 3)) {
        const a = from.points[i];
        if (!a || usedNear(a, STAIR_SPACING)) continue;
        if (!options.junctions.spaced(from, a.x, a.z, STAIR_JUNCTION_SPACING)) continue;
        // The nearest point uphill on each other road that a flight can reach.
        for (const to of roads) {
          if (to === from || to.kind === 'stairs') continue;
          const box = boxes.get(to);
          if (
            !box ||
            a.x < box.x0 - STAIR_REACH ||
            a.x > box.x1 + STAIR_REACH ||
            a.z < box.z0 - STAIR_REACH ||
            a.z > box.z1 + STAIR_REACH ||
            a.y > box.y1 - 4
          )
            continue;
          const reachable: { point: RoadPoint; run: number }[] = [];
          for (const b of to.points) {
            const run = Math.hypot(b.x - a.x, b.z - a.z);
            if (run < 12 || run > STAIR_REACH || b.y - a.y < 4) continue;
            const flightRun = run - approachRun(from) - approachRun(to) - 2 * STAIR_LANDING;
            if (flightRun < 6 || (b.y - a.y) / flightRun > MAX_STAIR_GRADE) continue;
            if (
              usedNear(b, STAIR_SPACING) ||
              !options.junctions.spaced(to, b.x, b.z, STAIR_JUNCTION_SPACING)
            )
              continue;
            reachable.push({ point: b, run });
          }
          // The nearest few, spread along the road, so a blocked line has alternatives.
          reachable.sort((p, q) => p.run - q.run);
          const targets: { point: RoadPoint; run: number }[] = [];
          for (const target of reachable) {
            if (targets.length >= STAIR_TARGETS) break;
            if (
              usedNear(
                target.point,
                STAIR_TARGET_SPREAD,
                targets.map((t) => t.point),
              )
            )
              continue;
            targets.push(target);
          }
          for (const { point: b, run } of targets) {
            const around = distances.route(a, b);
            if (around < run * STAIR_MIN_RATIO) continue;
            const score = around - run;
            if (score >= STAIR_MIN_SAVING) candidates.push({ from, a, to, b, score });
          }
        }
      }
    }
    candidates.sort((p, q) => q.score - p.score);

    const accepted: { x: number; z: number }[] = [];
    // Many candidates are near copies of each other; try only the best few per pair of roads.
    const triesPerPair = new Map<string, number>();
    for (const { from, a, to, b } of candidates) {
      const pair = `${roads.indexOf(from)}:${roads.indexOf(to)}`;
      const tries = triesPerPair.get(pair) ?? 0;
      if (tries >= STAIR_TRIES_PER_PAIR) continue;
      if (usedNear(a, STAIR_SPACING) || usedNear(b, STAIR_SPACING)) continue;
      if (usedNear(a, STAIR_ROUND_SPACING, accepted) || usedNear(b, STAIR_ROUND_SPACING, accepted))
        continue;
      if (
        !options.junctions.spaced(from, a.x, a.z, STAIR_JUNCTION_SPACING) ||
        !options.junctions.spaced(to, b.x, b.z, STAIR_JUNCTION_SPACING)
      )
        continue;
      triesPerPair.set(pair, tries + 1);
      const chain = stops(from, a, to, b);
      if (!chain) continue;
      const flights: RoadPoint[][] = [];
      for (let k = 1; k < chain.length; k++) {
        const start = chain[k - 1];
        const end = chain[k];
        const points = start && end ? flight(start.road, start.point, end.road, end.point) : null;
        if (!points) break;
        flights.push(points);
      }
      if (flights.length !== chain.length - 1) continue;
      for (const points of flights) {
        const stairs = plan.add({
          name: 'Escadaria',
          kind: 'stairs',
          area: options.area.area,
          points,
        });
        index.addRoad(stairs, true);
        added.push(stairs);
      }
      for (const { road, point } of chain) {
        plan.junction(road, point.x, point.z);
        options.junctions.mark(road, point.x, point.z);
        used.push({ x: point.x, z: point.z });
        accepted.push({ x: point.x, z: point.z });
      }
    }
    if (accepted.length === 0) break;
  }
  return added;
}
