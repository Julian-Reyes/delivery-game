# Design

Living description of the game and its architecture. Update it in the same commit as any
change that makes it wrong.

## Status

The owner reordered the build after step 2: the neighborhood came first, on top of the
simple arcade handling from the step 2 sandbox, which they like the feel of.

| Step | What                                                         | State   |
| ---- | ------------------------------------------------------------ | ------- |
| 1    | Scaffold, scripts, docs, `brand.ts`                          | Done    |
| 2    | Core loop, renderer with perf caps, debug overlay, input     | Done    |
| 4    | Neighborhood, lighting, fog, colliders                       | Done    |
| 4b   | Map expansion: hillside favela, Niemeyer, Vidigal (layout)   | Started |
| 3    | Cargo and pay pure functions with tests                      | Pending |
| 5    | Bike controller, wheelie, crash and respawn, camera          | Partial |
| 6    | Delivery loop: title, order picker, waypoint, HUD, results   | Pending |
| 7    | Traffic: cars in the city, motorbikes in the favela          | Done    |
| 8    | Touch controls, placeholder sounds, performance pass, report | Pending |

Step 5 so far: `bike/rider.ts` is a placeholder that keeps the sandbox handling and adds
terrain following, steering that tightens when held (a tap or gentle turn uses the
original 1.9 rad/s from 6 m/s; holding full lock ramps over 0.35 s to 3.8 rad/s from
3.5 m/s with more lean, about twice as sharp: at 46 km/h the circle drops from about 6.7 m
to 3.4 m), airtime off ramps and crests, sliding along walls, and backing up: hold
the brake at a standstill and after 0.35 s the rider paddles the bike backwards with their
feet at 2.1 m/s at most, steering slowly and reversed, stopping as soon as the brake is let
go. It also publishes `telemetry` (speed, throttle, brake, airtime, landings, scraping)
each step for the sound and, later, the cargo model.

The bike and rider (`bike/bikeModel.ts`) are a small commuter motorcycle (spoked wheels
that roll with the speed, a front end that turns about the raked steering head, tank,
seat, engine with fins, exhaust, twin shocks, mirrors, number plate, delivery box on the
rack) and a rider in helmet, jacket, gloves and boots. Arms reach the grips by two-bone IK
and follow the bars; legs sit on the pegs, drop to the ground below 1.8 m/s, and paddle
while backing up. Rigid parts are merged per moving piece and the limbs are rewritten
into one mesh each frame: six draw calls in all. The chase camera
with its anti-clipping spring arm is in. Still to do: keep or refine the handling the owner
likes, wheelies, crash and respawn, a proper bike model, and the `RideSample` cargo signals.

## The game

You ride a motorcycle for a fictional delivery app in a stylized Rio de Janeiro hillside
neighborhood. Names are placeholders kept in `src/brand.ts`.

The hook: how you ride affects the cargo.

| Cargo kind | Example      | Rule                                                               |
| ---------- | ------------ | ------------------------------------------------------------------ |
| Fragile    | Soup         | Damaged by bumps, hard braking, landings and crashes               |
| Upright    | Drinks       | Spills when you lean hard into turns; a little under hard braking  |
| Timed      | Ice cream    | Melts on a timer; condition falls slowly, then fast past the limit |
| Robust     | Phone        | Unaffected by riding                                               |
| Heavy      | Gas cylinder | Robust, but changes handling: slower lean, longer braking          |

Pay = base (from route distance) + tip (from cargo condition and delivery time against a par
time). Stars 1–5 come from the same two inputs. Pay is shown in R$.

### First version scope

Title screen, one compact neighborhood (steep hills, speed bumps, a cobblestone street,
ramps, buildings), a bike that feels good, simple traffic, the delivery loop with a results
screen and running earnings, HUD, debug overlay, and the performance budget in `CLAUDE.md`.

### Out of scope for now

Big open map, story, upgrades shop, saving progress, real audio, multiplayer, Steam or iOS
packaging. The design leaves room for them: simulation state is plain data separate from
rendering (ready to serialize), input is abstracted, and the build uses a relative base so
it can be wrapped later (for example Capacitor for iOS, a desktop shell for Steam).

## The neighborhood

A fictional 300 m square hillside neighborhood, built entirely in code at startup.
`src/world/layout.ts` is the single source of truth (pure data and functions, unit-tested):
street positions, `heightAt(x, z)`, `surfaceAt(x, z)`, speed bumps, ramps and spawn. Traffic
routes and order locations should read from it too.

- **Shape:** sea and beach to the south, then a mosaic promenade and a flat seafront avenue
  that ends in a tunnel mouth at each side. Four hill streets climb north from the avenue,
  crossed by four level cross streets on terraces at 5, 13, 20 and 28 m. The east side of
  the hill is higher than the west. One block is a park; the second cross street is
  cobblestone.
- **Grid:** everything sits on 2.5 m cells so road and sidewalk edges are exact. Roads are
  10 m wide (the avenue 15 m) with 2.5 m sidewalks raised by a 14 cm kerb.
- **Buildings** (`buildings.ts`): rows fill every block edge wall to wall, which also seals
  the map. Four styles by height up the hill: balconied apartment blocks on the seafront,
  shops with roller shutters, awnings and signs, painted houses with a contrasting base
  band and clay tile roofs, and unfinished brick-and-concrete houses with blue water tanks
  towards the top.
- **Street life** (`props.ts`): utility poles with tangled overhead wires, coconut palms,
  shade trees, festa junina bunting over the cobblestone street, parked cars and vans,
  plastic bar tables, beach parasols, eight promenade kiosks (between the palms, coconuts on
  the counter, tables at every other one), and two offshore islands.
- **Terrain** (`terrain.ts`, `terrainMesh.ts`): the hills around the city are real ground
  now, on a 4 m grid covering the whole world (x −682..282, z −262..642). It blends out of
  the city's edge without a step, so `layout.ts` still owns the city's ground. See the map
  expansion section.
- **Textures** (`textures.ts`): painted with the 2D canvas at startup, so there are no image
  files. Shop names are invented and generic; the fictional app appears on a few signs.
- **Draw calls:** one mesh per ground texture (7), one for all vertex-colored geometry, one
  each for ramps and bumps, road markings, signs, wires, sea and sky, plus the terrain
  chunks in view. About 36 in total with the rider and its shadow pass.
- **Shade:** building shadows on the ground are baked into the ground's vertex colors from
  the sun direction. Only the rider casts a real-time shadow.
- **Physics:** the ground, terrain, ramps and speed bumps are triangle-mesh colliders; buildings,
  parked cars, kiosks and the map boundary are boxes.

Known gaps: the city is one merged mesh, so nothing is frustum-culled (split it by block if
triangle count becomes a problem on phones); ramps can be ridden into from behind; poles
and trees have no colliders.

## Map expansion (step 4b)

The owner asked for two favela areas added to the same continuous world, structure first:
plain blocks, no texturing or detail until both layouts play well. Real Rio district and
street names are allowed for these (owner's decision); real landmarks and businesses still
are not.

- **Area 1, hillside (first):** behind the top of the city, x about −200..200, z 150..560.
  The ground rises from the top terrace (28 m) to a ridge at about 130 m. A hand-drawn main
  road climbs it in switchback legs and comes back down, entering the city at the x = −30
  and x = 90 hill streets; a stair climbs from the x = 30 street. Secondary streets, lanes,
  alleys, stairs and dead ends are generated from a seed off the main roads.
- **Area 2, Avenida Niemeyer and Vidigal (second):** the west tunnel mouth becomes a winding
  cliff road along the coast, with one entrance to Vidigal and its steep main road climbing
  a headland. A ridge keeps it apart from Area 1.
- **Edges:** steep wooded slopes with walls hidden in them, backdrop hills further out, fog.

Order of work: road graph and debug map (done), terrain system and extended world (done), Area 1
main roads (done), Area 1 small streets (done), Area 1 buildings and delivery spots (done), then Area 2.

### Terrain

`createNaturalHeight(seed)` is the landscape before roads: a hillside massif behind the city
with a winding stream ravine, the ridge between the two areas, the headland, hills over the
east tunnel, high ground rising towards every land edge (so you never see under the world's
edge), value-noise roughness, soft terracing in both favela areas, and cliffs down to a
cove-lined coast. Road generators read it to lay roads along the hills. `buildTerrain(seed,
roads)` samples it on the grid and carves every non-city road in: a flat bed 0.15 m under
the road surface, 1.5 m shoulders, then cut and fill banks at 1.1:1 back to natural ground.
`Terrain.heightAt` uses the same triangle split as the mesh, so anything placed with it sits
on what you see.

The mesh is split into 192 m chunks (about 18 hold land) with one vertex-colored material
and normals from the height grid, so chunks shade seamlessly. Cells inside the city or under
the sea are skipped. The collider is one triangle mesh. Draw calls went from 24 to about 36,
about 120k triangles in view.

### Area 1 main roads

The x = −30 and x = 90 hill streets carry on through gaps in the top row of buildings
(`NORTH_EXITS_X` in `layout.ts`, climbing at 10% instead of the steep bank behind the
city) to entrance nodes on the city's edge. From there (`roads/hillside.ts`):

- **Estrada do Morro** (main, 7 m) zigzags up from the west entrance in four legs and
  hairpins to a square with a turning pad about 70 m above the city. The legs run across
  the slope, which rises about 28% northward. Which side each hairpin is on is fixed;
  how far up the hill it sits is solved against the ground so each leg climbs at about
  7%, and the ground is averaged across the hairpin that follows so the road arrives a
  little above the ground and leaves a little below it. Road cuts are typically under
  7 m, up to about 12 m at a hairpin.
- **Rua da Subida** (main) climbs diagonally from the east entrance and meets the
  Estrada's second leg square on, west of the ravine, where the two are at the same
  height. Up one, down the other makes a loop through the city.

### Area 1 small streets

Grown from a seed on top of the main roads, in six passes, each checked step by step
(on the ground, within its kind's grade and curve limits, inside the area, and far enough
from every other road to leave a row of houses between):

- **Climbing streets** (`roads/spines.ts`, first): ladeiras, the lanes that go up the
  hill rather than along it. One carries straight on from any road that stops in the open
  (the Estrada's top square), then one climbs each strip of the hill, about 95 m wide, with
  a strip down each side where the contours run out. Each zigzags within its strip at about
  17%, with tight hairpins (a wide one on a 30–40% slope would spend too long heading
  straight up it), steering step by step to stay near the ground and keeping its own legs
  apart until they are close in height. Where it meets a road it crosses and carries on,
  so every road it passes joins a loop; it ends at the top of the neighborhood or in a
  turning pad. A profile that comes out too steep or too deep is cut short, not dropped.
- **Cross streets** (`roads/crossings.ts`): straight streets cutting diagonally
  across the main roads from one leg to another, where the grade allows; then
  **crossroads**, a street grown off both sides of the same point on a main road, crossing
  it on a 40° diagonal (square on would climb the whole 28% slope). About 15–20 junctions
  per kilometre of main road, a few of them four-way.
- **Terrace lanes** (`roads/terraces.ts`, 3 m): traced from contour lines of the ground
  every 5.5 m of height, smoothed, trimmed wherever they would crowd a road or bend too
  tightly, then joined at each end to the nearest road within reach by a short connector
  at up to 22%, or ended in a turning pad. A lane with no way in is dropped, and so is one
  with only one way in unless it is at least 150 m long (a short stub only adds a dead end;
  the same rule applies to crossroads and grown streets). With climbing streets running up
  the hill, most terraces reach a road at both ends. They are
  level, so they sit on the ground with almost no cut or fill: the shelves houses are
  built on.
- **Grown streets** (`roads/streets.ts`): secondary streets, lanes and alleys that set
  off square from a road, then wander in 8 m steps along the slope at a gentle target
  grade, ending by joining a road ahead or in a turning pad.
- **Link lanes** (`roads/links.ts`): the passes above leave a network that is mostly
  branches off the main roads, so two doors 40 m apart can be 300 m apart by road. This
  pass measures that (`roads/distances.ts`, shortest distances along the plan) and, in
  rounds, joins the most roundabout pairs of nearby roads, and dead ends near another
  road, with a short lane or alley: square or angled off each road, flat across its bed,
  then a diagonal climb at up to 25%. Each must save at least 50 m of riding and be 2
  times shorter than the way round, keep a row of small houses (6 m) from other roads,
  never run over the paving of the roads it joins, and never sit more than 5.5 m above or
  below a road whose flat bed overlaps its own (the skirts hide only so much).
- **Stairs** (last): straight flights to a road at least 4 m higher, no steeper than 75%,
  leaving each road at 37° or more, with level landings across each road's width and
  shoulder. A long staircase lands on every road its line crosses, as a chain of flights.
  Ranked by how much walking they save (at least 40 m, and 2.5 times the flight), in rounds.

Paving follows the kind of road (`defaultSurface` in `roads/graph.ts`): the main and
secondary roads are asphalt, lanes and alleys poured concrete with slab joints and cracks,
and the climbing streets cobbled (paralelepípedo). `roadMesh.ts` draws each road strip with
the matching ground texture, laid along the road so cobble rows and joints run across it,
one mesh per paving (three draw calls). `roads/surfaceMap.ts` answers what the road under a
point is paved with, from a hash grid, so the cobblestone rumble plays on the hillside too.

Lombadas (`roads/humps.ts`): the same yellow and black humps as in the city, across the
main and secondary roads and the lanes about every 110, 80 and 70 m, only on straight
stretches no steeper than 18% and at least 18 m from junctions and road ends. Seed 1 gets 26. They are built into the extras mesh, which is also a ground collider, so the bike rides
over them like the city's and the cargo model will feel them as jolts.

Roads stacked close above one another on the slope get 6 m concrete retaining walls down
their edges (the road skirts), so the lower road's bed never shows as a gap under the upper
one.

Anything joining a road runs level across that road's half-width and shoulder before
climbing (`approachRun`), so it meets the flat bed the terrain cuts for the road, then
eases into its grade over 6 m (stairs over 3 m) instead of kinking: the 4 m terrain grid
cannot follow a sharp knee, and the ground would poke through the road there. Where two
beds overlap, the lower wins, so ground never rises through a road surface. Every fitted
profile is checked step by step against its kind's grade (`tooSteep`) before it is kept.

Seed 1 gives about 3.6 km of rideable hillside road (1 km of it main road); fifteen seeds
all validate cleanly. Over ten seeds, laying climbing streets first took the network from
18 dead ends on average to 8 (6–9 per seed), from 3.0 km of rideable road to 3.5 km
(the top of the hill, above the Estrada, now has streets), and from 19 independent loops
to 21. Between the same points on the original roads, rides are about as roundabout as
before (median 2.13 times the straight distance, was 2.16); between random points they
are longer (2.5, was 2.2), because the new streets at the top are reached by long climbs.
Generating the network takes about 0.9 s on a desktop.

Known gaps: rides are still about twice the straight distance; links and stairs could do
more now there is more to join. Climbing streets wind more than a hand-laid one would, and
some seeds (4) are sparser between the Estrada's legs. Blocks between roads are
still large in places; the autopilot follows whole edges, so it rides to the end of the
last one rather than stopping mid-way.

### Area 1 buildings and delivery spots

`houses.ts` (pure) plans the footprints; `houseMesh.ts` draws them. Each house is a
rotated rectangle placed only if it is inside the area, clear of every road surface and
turning pad, not over a neighbour (walls may touch), and on buildable ground:

- **Front rows** along both sides of every street and stairway, facing it, 4–10 m wide,
  with a footpath gap now and then; every street's front row is placed before any back
  row so no street loses its frontage.
- **Two back rows** behind each, also facing the street, reached by the gaps between.
- **Infill** on a shuffled jittered 4.5 m grid, facing downhill, only within 35 m of a
  street or stair, so the favela has a ragged edge with open hillside beyond. A few
  small courtyards are kept open first.
- **On the ground:** the floor is at the front door; the foundation goes down to the
  lowest point under the footprint (up to 8 m on the downhill side); a house with the
  hill rising behind it gains storeys (up to 5) until its roof clears the slope.

**Look** (`houseMesh.ts`, `facades.ts`, `favelaProps.ts`): every house has a finish (bare
brick, bare concrete block, or painted plaster in a strong colour) and its walls are split
into bays and floors, each mapped to a tile of a canvas-painted facade atlas: barred and
shuttered windows, small windows, doors, roller shutters, all with grime streaks. Plaster
and block tiles are pale so the house colour tints them. All walls are one textured draw
call. Roofs get an overhanging slab and, at random, a parapet or a part-built next floor,
rebar sticking up (as lines), and a blue water tank. Pickup shops get roller shutters and
an awning. A bare block foundation shows where the slope drops away.

Streets get a 1.4 m concrete apron out to the house fronts; poles every ~26 m with sagging
cables between them and drops to nearby houses; cars parked along main and secondary
roads (with colliders, never at junctions or in bends); and about 130 parked motorbikes,
many with a delivery box, as one instanced mesh. The favela ground is bare earth.

**Life** (`favelaLife.ts`): about 130 people walk the streets and stairs (at the road edge,
out of the bike's way, or anywhere across a stair), turning onto another street at each
corner; others stand at their doors or sit at plastic tables outside nine corner bars.
Each body part (torso and arms, head, legs) is one instanced mesh, so the crowd is three
draw calls; legs swing as they walk. Washing hangs on lines across lanes between houses
facing each other and on rooftop lines; twelve kites sway high over the hill on long
strings; trees grow in open patches; pot plants by doors and on roofs; air conditioners
under windows; satellite dishes; murals on some side walls (a facade tile left
untinted). People and kites are scenery animated per frame, with no collisions yet.

With the favela in view: about 35–42 draw calls, 260–375k triangles and 1 ms of CPU per
frame on a desktop. Triangles are the cost to watch on phones; the walls could be split by chunk
for culling if needed.

Delivery spots (`DeliverySpot`): four pickups at shops on the main roads, spread 90 m
apart, and sixteen drop-offs, half at doors on rideable streets and half where you park on
the nearest rideable road and walk (stairs and paths) at most 90 m; walk-up doors are at
most 20 m from a path. Every spot is checked reachable by bike from the spawn. Green
(pickup) and blue (drop-off) posts mark them in the world, and the map shows them with a
dashed line from where you park.

With the houses in, autopilot rides from the city to the top square, three dead-end
pads and three drop-off doors all arrived, none stuck, within 2 m of the centreline.

`roads/design.ts` holds the tools: `filletPath` (straights joined by arcs, hairpins as two
corners), `fitProfile` (follows the smoothed ground within a grade limit, smoothing the
knees so crests don't throw the bike), and `RoadPlan` (junctions, turning pads, splitting
designed roads into graph edges). Roads outside the city are drawn from the graph by
`roadMesh.ts`: a strip per edge, skirts down each side to hide fills, and pad discs; one
draw call, and the same triangles are the ride collider. The top-of-city boundary wall is
gone; three walls hidden in the steep ground at the world's land edges replace it.

### Road graph

`src/world/roads/` is the source of truth for where you can ride and walk, pure and unit-
tested. Nodes are junctions and dead ends; edges carry the full centreline with heights, a
kind, a width, a surface and an area. The original city is mirrored into it from
`layout.ts` (a test checks they agree). `buildRoadNetwork(seed)` builds the whole network;
`?seed=N` in the address picks a layout.

| Kind      | Width | Max grade | Min radius | Bike |
| --------- | ----- | --------- | ---------- | ---- |
| avenue    | 15 m  | 2%        | 40 m       | yes  |
| street    | 10 m  | 36%       | 20 m       | yes  |
| main      | 7 m   | 12%       | 10 m       | yes  |
| secondary | 5 m   | 18%       | 7 m        | yes  |
| lane      | 3 m   | 25%       | 4.5 m      | yes  |
| alley     | 2 m   | 25%       | 4.5 m      | yes  |
| stairs    | 2 m   | any       | –          | no   |

The city's grid streets keep their steep straight climbs (up to 35%). Everything new winds.

The bike can't reverse and turns no tighter than about 3.7 m radius, so the validator
(`validate.ts`) checks turns as the bike would ride them: a corner is passable if the line
from outside edge to inside corner and back has enough radius. It reports grades and curves
beyond each kind's limit, roads running into or over each other except at junctions (no
bridges yet: nothing builds a deck, and the terrain can only be carved for one road),
dead ends without a turning pad, edges the bike can't
reach from the spawn, and edges it can enter but never leave. `route.ts` finds the shortest
riding or walking route, for delivery distances and the waypoint later.

**Minimap** (`ui/minimap.ts`), bottom left while riding, in the style of an open-world
radar: round, heading-up, the bike's white arrow in the middle, zooming out from 75 m to
150 m radius with speed, an N on the rim, and pickups and drop-offs as round blips. Inside the city the ground is painted
pixel by pixel from `surfaceAt`, so every street has its true width: the 15 m four-lane
seafront avenue in bright cream with its double yellow line and lane dashes, the 10 m side
streets in grey with dark pavements, sand on the beach, the promenade's black and white
waves, the park in green. Outside the city: water deepening offshore, muted land with
relief shading, favela roads from the graph with paved edges, house footprints. Painted
once into an offscreen canvas; each frame draws a rotated crop.

**Camera views and the pause menu.** Esc (the pause action) pauses the game and opens a
settings menu (`ui/settingsMenu.ts`) where the player picks one of three views: far chase
(the original spring-arm camera), close chase (nearer and lower), and first person from
the rider's eyes (an anchor in the bike model; the view turns and pitches with the bike but
stays level through corners, as a rider holds their head; the helmet is hidden, the field of view widens to 75° and the near plane drops so the bars, mirrors and
clocks show at the bottom). Mouse, keyboard and gamepad all work it; keyboard and gamepad
through the input actions. The choice is remembered in local storage. The sound ducks while
paused.

**Handedness.** The world is right-handed with y up, so facing +z, +x is on your LEFT.
The code calls +z north and +x east, which makes the world a mirror image of a real
compass (east on the left when facing north). Both maps draw +x on the left so they match
what you see. This matters for real geography: from the beach looking out to sea (−z),
−x is on your left, so anything meant to be west of the beach (Avenida Niemeyer, Vidigal)
must go at +x to appear on the right as it does in Rio.

**M** shows the debug map: relief and 5 m contours, roads coloured by area, pedestrian routes
dashed, rings where areas meet, red crosses on validation problems, and the rider. Scroll to
zoom, drag to pan, click to drop the rider on the nearest road there.

**Autopilot** (dev builds): `await __game.autopilot.ride(x, z)` rides the bike along the
graph's route to the road nearest (x, z) using ordinary inputs, and reports whether it
arrived, the furthest it strayed from the centreline, the longest time in the air, and
where it got stuck. Seed 1: up the Estrada, 931 m in 47 s, 1.2 m off at most; down the
Subida, 2.1 m off and one 0.35 s hop; up the Subida, 2 m off.

**C** (dev builds) switches to a free camera: W/S fly, A/D turn, Q/E height. It tilts
towards top-down the higher it goes and turns the fog off.

## Tech

- three.js, TypeScript (strict), Vite. No UI framework; HUD and menus are DOM/CSS.
- `@dimforge/rapier3d-compat` for collision and queries only.
- Vitest for unit tests, ESLint + typescript-eslint + Prettier.
- No asset files yet: geometry in code, WebAudio-synthesized sounds, canvas-painted
  textures, system fonts.

## Folder structure

```
src/
  brand.ts     display name + fictional app name
  main.ts      boot, screen switching
  core/        fixed-step loop, renderer setup, perf caps, debug overlay
  input/       actions + keyboard, gamepad, touch sources
  sim/         pure logic: engine, cargo, pay, orders, tuning (+ tests). No three.js/Rapier/DOM.
  physics/     Rapier world, colliders, queries
  bike/        controller, bike mesh, camera rig
  world/       neighborhood layout, merged geometry, lighting, fog
    roads/     road graph, city streets, validation, routing (pure, tested)
  traffic/     traffic simulation (pure, tested), instanced vehicles
  game/        delivery state machine, session earnings
  ui/          title, order picker, HUD, results, debug map (DOM)
  audio/       synthesized placeholder sounds
```

Folders are created when their step is built.

## Traffic

`traffic/traffic.ts` (pure, tested) runs 22 cars and vans on the city streets and 30
motorbikes on the favela's roads, lanes and alleys, stepped at the fixed 60 Hz rate. They
follow the road graph on the right-hand side (on the avenue, two lanes each way, the outer
one clear of the parked cars; on the favela roads, clear of the parked cars there), pick a
road at random as each junction comes up, turn round at dead ends, and cars reaching a
tunnel mouth come back out of the other one. Speeds come from the road kind and slow for
bends (sideways grip) and junctions; each vehicle keeps a gap to what is in front of it in
its corridor, and to anything just round the corner on the road it is turning into, and
always stops for the player. Two vehicles stuck crossing nose to nose edge past each other
after a couple of seconds; waiting in a queue behind someone going the same way never
counts as stuck. The player starts in the right-hand lane, so traffic queues behind the
bike rather than stopping head on in front of it.

`traffic/trafficView.ts` draws them as instanced meshes (car, van, motorbike, rider), tinted
per vehicle and interpolated between steps; motorbikes lean into bends. Cars and vans carry
moving box colliders (`Physics.addMovingBox`) that pair with nothing but answer the rider's
queries, so they are solid to ride into at almost no cost; motorbikes do not, so the
narrow lanes stay passable. Traffic keeps moving on the title screen and stops while
paused.

## Sound

Synthesised with the Web Audio API (`audio/bikeAudio.ts`), no recordings. The engine is
driven by a pure engine and gearbox model (`sim/engine.ts`, numbers in `sim/tuning.ts`): a
150 cc single with five gears, revs tied to road speed through the gear, a slipping
clutch to pull away, shifts up near the top under power (never with the throttle shut)
and down as the revs sag, a 0.2 s throttle cut per shift, and free revving in the air.

The sound is a single cylinder firing every second revolution: a pulse-spectrum
oscillator at the firing rate (12 Hz putt-putt at idle, about 75 Hz at the redline), noise
pulsed at the same rate for roughness, a soft clipper and a low-pass filter that open with
throttle so it barks under load and goes muffled on the overrun, and a few exhaust pops
when the throttle snaps shut at high revs. Also wind with speed, tyre squeal under hard
braking, a scrape along walls, a thump on landing, cobblestone rumble, and foot scuffs
while backing up. Audio starts with the first click or key press (browsers require a
gesture) and suspends while the tab is hidden.

## Physics approach

A custom arcade bike controller, with Rapier used only for collision and queries.

- **Bike:** our code integrates speed, heading, lean, pitch (wheelie) and airtime at a fixed
  60 Hz step. Rendering interpolates between steps.
- **Ground:** two wheel raycasts against Rapier colliders give ground height and slope, so
  hills, speed bumps and ramps need no special cases.
- **Collisions:** a shape-cast on the bike's capsule detects buildings and traffic. Impact
  speed above a threshold triggers crash and respawn.
- **Traffic:** kinematic bodies on fixed routes.
- **Camera:** a spring arm with a ray cast that pulls in before clipping.

Why not a fully simulated rigid-body bike: two-wheelers are unstable and the solver fights
the feel. Why not drop the physics library: hand-written collision for ramps, buildings and
traffic gets expensive as the map grows. Cost accepted: roughly 1–2 MB of WASM.

## Cargo damage model

Each physics step the bike emits a plain `RideSample`: vertical jolt, braking deceleration,
lean angle, airtime, landing impact, collision impact and `dt`. The pure function
`stepCargo(state, sample, spec)` returns the new cargo state; condition runs from 1 to 0.
`computePay(...)` is a second pure function. Both live in `src/sim/` with tests, and all
their numbers live in `src/sim/tuning.ts`.

Heavy cargo carries handling modifiers in its spec that the bike controller reads.

## Performance plan

- City merged into a few vertex-colored meshes; traffic and props instanced.
- One directional light with a small shadow frustum that follows the bike. Only the bike
  and vehicles cast; building shade is baked into vertex colors.
- Pixel ratio at most 1.5, 60 FPS limiter, loop stops on `visibilitychange`.
- Debug overlay (F3): FPS, draw calls, triangles.
- 4x CPU slowdown: keep main-thread time under about 4 ms per frame unthrottled, and confirm
  by hand with DevTools CPU throttling.

## Decisions

- Fictional hillside neighborhood in the spirit of Rio; no real landmarks. The expansion may
  use real district and street names (owner's decision).
- Touch layout: steer buttons on one side, throttle and brake on the other. Tilt steering
  later.
- UI text in English, pay in R$.
- TypeScript pinned to 6.x because typescript-eslint does not yet support 7.
