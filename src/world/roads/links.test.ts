import { describe, expect, it } from 'vitest';
import { RoadPlan } from './design';
import type { DesignedRoad } from './design';
import { PlanDistances } from './distances';
import { RoadGraph } from './graph';
import type { RoadPoint } from './graph';
import { addLinks } from './links';
import { Junctions, addStairs } from './streets';
import { gradeIssues, overlapIssues, turnIssues } from './validate';

const area = { area: 'hillside' as const, x0: -100, x1: 300, z0: -100, z1: 300 };

function straight(x0: number, z0: number, x1: number, z1: number, y = 0): RoadPoint[] {
  const steps = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 2);
  return Array.from({ length: steps + 1 }, (_, i) => ({
    x: x0 + ((x1 - x0) * i) / steps,
    y,
    z: z0 + ((z1 - z0) * i) / steps,
  }));
}

/**
 * Two long parallel lanes 40 m apart, joined only at their east ends: from one west end
 * to the other is 40 m on the ground but 440 m by road.
 */
function hairpin(): { plan: RoadPlan; junctions: Junctions; roads: DesignedRoad[] } {
  const plan = new RoadPlan();
  const junctions = new Junctions();
  const south = plan.add({
    name: 'South',
    kind: 'lane',
    area: 'hillside',
    points: straight(0, 0, 200, 0),
  });
  const north = plan.add({
    name: 'North',
    kind: 'lane',
    area: 'hillside',
    points: straight(0, 40, 200, 40),
  });
  const east = plan.add({
    name: 'East',
    kind: 'lane',
    area: 'hillside',
    points: straight(200, 0, 200, 40),
  });
  for (const road of [south, north, east]) junctions.markEnds(road);
  // Turning space at the two west ends, as the generators leave at every dead end.
  plan.pad(0, 0, 4.5);
  plan.pad(0, 40, 4.5);
  return { plan, junctions, roads: [south, north, east] };
}

describe('PlanDistances', () => {
  it('measures along the roads, not across', () => {
    const { plan } = hairpin();
    const distances = new PlanDistances(plan);
    expect(distances.route({ x: 10, y: 0, z: 0 }, { x: 10, y: 0, z: 40 })).toBeCloseTo(420, 0);
    expect(distances.route({ x: 50, y: 0, z: 0 }, { x: 150, y: 0, z: 0 })).toBeCloseTo(100, 0);
  });
});

describe('addLinks', () => {
  it('joins two roads that are close on the ground but far apart by road', () => {
    const { plan, junctions, roads } = hairpin();
    const links = addLinks(plan, { area, groundAt: () => 0, roads, junctions });
    expect(links.length).toBeGreaterThan(0);

    const graph = new RoadGraph();
    plan.commit(graph);
    expect(overlapIssues(graph)).toEqual([]);
    expect(gradeIssues(graph)).toEqual([]);
    expect(turnIssues(graph)).toEqual([]);
    const after = new PlanDistances(plan);
    expect(after.route({ x: 10, y: 0, z: 0 }, { x: 10, y: 0, z: 40 })).toBeLessThan(200);
  });

  it('adds nothing a lane could not climb', () => {
    const { plan, junctions, roads } = hairpin();
    const north = roads[1];
    // Lift the north lane 20 m: 40 m apart is far too steep for any lane.
    if (north) for (const p of north.points) p.y = 20;
    const links = addLinks(plan, { area, groundAt: (_, z) => z / 2, roads, junctions });
    expect(links).toEqual([]);
  });
});

describe('addStairs', () => {
  it('climbs between roads at different heights where walking round is far', () => {
    const { plan, junctions, roads } = hairpin();
    const north = roads[1];
    const east = roads[2];
    // North lane 12 m up: too steep to ride straight up, fine for a flight of stairs.
    if (north) for (const p of north.points) p.y = 12;
    if (east) for (const [i, p] of east.points.entries()) p.y = (12 * i) / (east.points.length - 1);
    const groundAt = (_: number, z: number): number => Math.max(0, Math.min(12, (z - 10) * 0.6));
    const stairs = addStairs(plan, roads, { seed: 1, area, groundAt, junctions });
    expect(stairs.length).toBeGreaterThan(0);
    for (const flight of stairs) expect(flight.kind).toBe('stairs');
    const walking = new PlanDistances(plan, () => true);
    expect(walking.route({ x: 10, y: 0, z: 0 }, { x: 10, y: 12, z: 40 })).toBeLessThan(200);
  });
});
