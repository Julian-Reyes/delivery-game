import { describe, expect, it } from 'vitest';
import { RoadGraph, defaultSurface } from './graph';
import { buildRoadNetwork } from './network';
import { SurfaceMap } from './surfaceMap';

describe('SurfaceMap', () => {
  it('finds the paving under a point, and nothing off the road', () => {
    const graph = new RoadGraph();
    const a = graph.node(0, 0, 0);
    const b = graph.node(40, 0, 0);
    const c = graph.node(40, 0, 40);
    graph.edge(a, b, [], { kind: 'lane', area: 'hillside', surface: 'cobble' });
    graph.edge(b, c, [], { kind: 'secondary', area: 'hillside' });
    const map = new SurfaceMap(graph);
    expect(map.at(20, 0.5)).toBe('cobble');
    expect(map.at(40, 20)).toBe('asphalt');
    expect(map.at(20, 10)).toBeNull();
  });

  it('paves the hillside: cobbled climbing streets, concrete lanes, asphalt main roads', () => {
    const graph = buildRoadNetwork();
    const hillside = graph.edges.filter((edge) => edge.area === 'hillside');
    for (const edge of hillside) {
      if (edge.name === 'Ladeira') expect(edge.surface).toBe('cobble');
      else expect(edge.surface).toBe(defaultSurface(edge.kind));
    }
    const surfaces = new Set(hillside.map((edge) => edge.surface));
    expect(surfaces).toEqual(new Set(['asphalt', 'cobble', 'concrete', 'steps']));
  });
});
