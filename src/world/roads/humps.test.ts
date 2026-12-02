import { describe, expect, it } from 'vitest';
import { planHumps } from './humps';
import { buildRoadNetwork } from './network';

describe('planHumps', () => {
  const graph = buildRoadNetwork();
  const humps = planHumps(graph, 1);

  it('puts humps on the favela roads and lanes, never on alleys or stairs', () => {
    expect(humps.length).toBeGreaterThan(15);
    for (const hump of humps) {
      const edge = graph.getEdge(hump.edge);
      expect(edge.area).toBe('hillside');
      expect(['main', 'secondary', 'lane']).toContain(edge.kind);
    }
  });

  it('keeps clear of junctions and road ends, and of each other', () => {
    for (const hump of humps) {
      for (const node of graph.nodes) {
        if (graph.edgesAt(node.id).length === 0) continue;
        expect(Math.hypot(node.x - hump.x, node.z - hump.z)).toBeGreaterThan(12);
      }
    }
    for (const [i, a] of humps.entries()) {
      for (const b of humps.slice(i + 1)) {
        if (a.edge === b.edge) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(30);
      }
    }
  });

  it('sits on straight, gentle stretches', () => {
    for (const hump of humps) expect(Math.abs(hump.grade)).toBeLessThanOrEqual(0.18);
  });

  it('is the same for the same seed', () => {
    expect(planHumps(graph, 1)).toEqual(humps);
  });
});
