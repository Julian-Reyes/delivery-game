import { describe, expect, it } from 'vitest';
import { RoadPlan } from './design';
import { PlanDistances } from './distances';
import { RoadGraph } from './graph';
import type { RoadPoint } from './graph';
import { addSpines } from './spines';
import { Junctions } from './streets';
import { gradeIssues, overlapIssues, turnIssues } from './validate';

const area = { area: 'hillside' as const, x0: -100, x1: 100, z0: 0, z1: 220 };
/** A plain hillside rising northward at 30%, steeper than any lane may climb straight up. */
const groundAt = (_: number, z: number): number => z * 0.3;

function contour(z: number, x0 = -95, x1 = 95): RoadPoint[] {
  const steps = Math.ceil((x1 - x0) / 2);
  return Array.from({ length: steps + 1 }, (_, i) => ({
    x: x0 + ((x1 - x0) * i) / steps,
    y: groundAt(0, z),
    z,
  }));
}

describe('addSpines', () => {
  it('climbs from one road along the hill to the next and on up', () => {
    const plan = new RoadPlan();
    const junctions = new Junctions();
    const low = plan.add({ name: 'Low', kind: 'lane', area: 'hillside', points: contour(20) });
    const high = plan.add({ name: 'High', kind: 'lane', area: 'hillside', points: contour(110) });
    for (const road of [low, high]) junctions.markEnds(road);
    const spines = addSpines(plan, {
      seed: 1,
      area,
      groundAt,
      roads: [low, high],
      junctions,
      maxY: 50,
    });
    expect(spines.length).toBeGreaterThan(0);

    const graph = new RoadGraph();
    plan.commit(graph);
    expect(overlapIssues(graph)).toEqual([]);
    expect(gradeIssues(graph)).toEqual([]);
    expect(turnIssues(graph).filter((issue) => issue.kind !== 'dead-end')).toEqual([]);
    // The two roads, 90 m apart up the hill, are now joined by a climb.
    const distances = new PlanDistances(plan);
    const route = distances.route({ x: 0, y: 6, z: 20 }, { x: 0, y: 33, z: 110 });
    expect(route).toBeLessThan(400);
    // And something climbs on above the upper road.
    const top = Math.max(...spines.flatMap((road) => road.points.map((p) => p.z)));
    expect(top).toBeGreaterThan(140);
  });

  it('carries on from a road that stops part way up the hill', () => {
    const plan = new RoadPlan();
    const junctions = new Junctions();
    // Ends at x = 0 in the open, as a main road does at its top square.
    const road = plan.add({
      name: 'Main',
      kind: 'lane',
      area: 'hillside',
      points: contour(40, -95, 0),
    });
    junctions.markEnds(road);
    plan.pad(0, 40, 4.5);
    const spines = addSpines(plan, { seed: 2, area, groundAt, roads: [road], junctions, maxY: 45 });
    const end = road.points[road.points.length - 1];
    const onward = spines.find((spine) => {
      const first = spine.points[0];
      return first && end && Math.hypot(first.x - end.x, first.z - end.z) < 0.01;
    });
    expect(onward).toBeDefined();
  });
});
