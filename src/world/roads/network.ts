import { HILLSIDE, createNaturalHeight } from '../terrain';
import { addCityStreets } from './city';
import { RoadPlan } from './design';
import { RoadGraph } from './graph';
import { planHillsideMainRoads } from './hillside';
import { Junctions, addStairs, growStreets } from './streets';
import { addTerraces } from './terraces';
import { addCrossStreets } from './crossings';
import { addLinks } from './links';
import { addSpines } from './spines';

/**
 * The whole road network, city and hillside neighborhoods together. Deterministic for a
 * given seed, so a layout can be reproduced and refined; the seed only drives the
 * generated parts (the city and the hand-drawn main roads never change).
 */

export const DEFAULT_MAP_SEED = 1;

/** Shortest hillside street that may end in a turning space rather than meet another road. */
const MIN_DEAD_END = 150;

export function buildRoadNetwork(seed: number = DEFAULT_MAP_SEED): RoadGraph {
  const graph = new RoadGraph();
  addCityStreets(graph);
  const natural = createNaturalHeight(seed);
  const plan = new RoadPlan();
  const hillsideArea = { area: 'hillside' as const, ...HILLSIDE };
  const mains = planHillsideMainRoads(plan, natural);
  const junctions = new Junctions();
  // Climbing streets up each strip of the hill, so the terraces have roads to run between.
  const spines = addSpines(plan, {
    seed,
    area: hillsideArea,
    groundAt: natural,
    roads: [mains.estrada, mains.subida],
    junctions,
    maxY: 150,
  });
  const crossings = addCrossStreets(plan, {
    seed,
    area: hillsideArea,
    groundAt: natural,
    mains: [mains.estrada, mains.subida],
    junctions,
    avoid: spines,
  });
  // Crossroads every so often along the main roads: a street off both sides at once.
  const crossroads = growStreets(plan, {
    seed: seed + 7919,
    area: hillsideArea,
    groundAt: natural,
    trunks: [mains.estrada, mains.subida],
    density: 5,
    junctions,
    crossroads: true,
    avoid: [...spines, ...crossings],
    minDeadEnd: MIN_DEAD_END,
  });
  const terraces = addTerraces(plan, {
    seed,
    area: hillsideArea,
    groundAt: natural,
    roads: [mains.estrada, mains.subida, ...crossings, ...crossroads, ...spines],
    junctions,
    minY: 36,
    maxY: 150,
    minDeadEnd: MIN_DEAD_END,
  });
  const streets = growStreets(plan, {
    seed,
    area: hillsideArea,
    groundAt: natural,
    trunks: [mains.estrada, mains.subida, ...crossings, ...crossroads, ...spines, ...terraces],
    density: 4,
    junctions,
    minDeadEnd: MIN_DEAD_END,
  });
  const grown = [
    mains.estrada,
    mains.subida,
    ...crossings,
    ...crossroads,
    ...spines,
    ...terraces,
    ...streets,
  ];
  // Close the loops: join roads that are near on the ground but far apart by road.
  const links = addLinks(plan, { area: hillsideArea, groundAt: natural, roads: grown, junctions });
  addStairs(plan, [...grown, ...links], {
    seed,
    area: hillsideArea,
    groundAt: natural,
    junctions,
  });
  plan.commit(graph);
  return graph;
}
