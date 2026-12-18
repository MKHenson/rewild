import { createWaterQuerySample } from 'rewild-renderer';
import { Creature } from '../routing/Creature';
import { Player } from '../routing/player/Player';
import { SCHOOL_BUDGET, getCreatureSpawner } from '../routing/CreatureSpawner';
import { SIM_RADIUS } from '../creatures/Population';
import { Hunt } from '../creatures/modes/Hunt';
import { SchoolAsset } from '../routing/SchoolAsset';
import { CreatureWatch } from './CreatureWatch';

/** Metres from a creature `goToCreature` puts the player. */
const VISIT_DISTANCE = 4;
/** Metres in front of the player `strandCreature` drops a creature. */
const DROP_DISTANCE = 2;

/** Live creatures in game, alive or dead, nearest the player first. */
function nearestCreatures(player: Player): Creature[] {
  const p = player.asset.transform.position;
  const distance = (c: Creature) => c.transform.position.distanceTo(p);
  return [...Creature.live]
    .filter((c) => c.vitals)
    .sort((a, b) => distance(a) - distance(b));
}

/** Live predators in game, nearest the player first. */
function predators(player: Player) {
  const p = player.asset.transform.position;
  const found: { creature: Creature; hunt: Hunt; distance: number }[] = [];
  for (const creature of Creature.live) {
    const hunt = creature.movement?.modes.find((m) => m instanceof Hunt);
    if (hunt instanceof Hunt)
      found.push({
        creature,
        hunt,
        distance: creature.transform.position.distanceTo(p),
      });
  }
  return found.sort((a, b) => a.distance - b.distance);
}

/** Live schools that hunt, nearest the player first, by their homes. */
function huntingSchools(player: Player): SchoolAsset[] {
  const p = player.asset.transform.position;
  const distance = (s: SchoolAsset) =>
    Math.hypot(s.school!.home.x - p.x, s.school!.home.z - p.z);
  return [...SchoolAsset.live]
    .filter((s) => s.hunt && s.school)
    .sort((a, b) => distance(a) - distance(b));
}

/** The creature a vitals command acts on, or null after saying why not. */
function pickCreature(command: string, index: number): Creature | null {
  const player = Player.current;
  if (!player?.asset) {
    console.log(`${command} — no player in game.`);
    return null;
  }
  const creature = nearestCreatures(player)[index];
  if (!creature) console.log(`${command} — no live creature at that index.`);
  return creature ?? null;
}

// Creature spawning. Whether a creature appears depends on the spawner being
// mounted, the chunk under it having heights, the biome weight and the habitat
// at its home, and its distance; these print them apart.
export function registerCreatureDebugCommands() {
  (window as any).watchCreatures = (kind?: string) => {
    CreatureWatch.watch(kind ?? null);
    console.log(
      kind
        ? `watchCreatures('${kind}') — the panel follows the nearest group of ` +
            `${kind}, and keeps to it until none of it is left. Columns: mode ` +
            `(! while alarmed), the action that has its body, play (its turn ` +
            `and seconds left, or seconds to its next bout), hunt (phase, ` +
            `fullness, prey), breath (phase, seconds), health, speed, depth ` +
            `under the surface, metres from its home and from you. A school ` +
            `kind, such as 'sardine-school', shows the nearest school as a ` +
            `whole: its state, members, threat, home, spread and speed. ` +
            `watchCreatures() closes it.`
        : 'watchCreatures() — closed. watchCreatures(kind) watches a kind, ' +
            "such as 'orca'."
    );
  };

  (window as any).watchedAct = (action = 'leap', index = 0) => {
    console.log(
      `watchedAct('${action}', ${index}) — ${CreatureWatch.act(action, index)}. ` +
        "Actions: 'leap', 'slap', 'spyhop', 'play', 'inspect', 'carry'. index is the " +
        "panel's # column."
    );
  };

  (window as any).showCreatureSpawns = (limit = 20, creature?: string) => {
    const spawner = getCreatureSpawner();
    if (!spawner) {
      console.log(
        'showCreatureSpawns(limit = 20, creature?) — no spawner is mounted. Creatures ' +
          'spawn only in game, on a level with terrain.'
      );
      return;
    }

    const report = spawner.describe();
    console.log(
      `showCreatureSpawns() — climate '${report.climate}', player ` +
        `${report.player?.map((v) => v.toFixed(1)).join(', ') ?? 'missing'} ` +
        `in chunk ${report.playerChunk ?? '-'}, heights ` +
        `${report.heightsLoaded ? 'loaded' : 'not loaded'}. ` +
        `${report.live} creatures live or loading, ${report.chunks} chunks ` +
        `planned, ${report.groups.length} groups, ${report.emptySlots} empty ` +
        `slots waiting to refill. A chunk is planned once its heights load ` +
        `within ${SIM_RADIUS}m. A group's creatures spawn when its home is ` +
        `within its habitat's spawnRadius and despawn past its despawnRadius; ` +
        `the group stays, its home moving while within ${SIM_RADIUS}m, until ` +
        `its last member dies.`
    );
    console.log('Biome weights at the player:', report.biomes);
    if (report.water)
      console.log('Sea biome weights at the player:', report.seaBiomes);
    const groups = creature
      ? report.groups.filter((g) => g.creature === creature)
      : report.groups;
    const creatures = creature
      ? report.creatures.filter((c) => c.name === creature)
      : report.creatures;
    console.log(
      `Planned ${creature ? `'${creature}' ` : ''}groups, nearest first:`
    );
    console.table(groups.slice(0, limit));
    console.log(
      'Live creatures, nearest first. y should match ground for land creatures:'
    );
    console.table(creatures.slice(0, limit));
  };

  (window as any).showSeaBiomes = () => {
    const spawner = getCreatureSpawner();
    if (!spawner) {
      console.log(
        'showSeaBiomes() — no spawner is mounted. It reads the water in game, on a level with terrain.'
      );
      return;
    }
    const { water, seaBiomes } = spawner.describe();
    if (!water) {
      console.log('showSeaBiomes() — the player is not over water.');
      return;
    }
    const share = Object.values(seaBiomes).reduce((a, b) => a + b, 0);
    console.log(
      `showSeaBiomes() — ${water.depth} m deep, ${water.shore} m from shore, ` +
        `coverage ${water.coverage}. The sea biomes hold ${share.toFixed(2)} ` +
        `of the bed; the land biome under them holds the rest.`
    );
    console.table(seaBiomes);
  };

  (window as any).showCreaturesNear = (radius = 30) => {
    const player = getCreatureSpawner()?.gameData?.player?.asset;
    if (!player) {
      console.log('showCreaturesNear(radius = 30) — no player in game.');
      return;
    }
    const p = player.transform.position;
    const water = createWaterQuerySample();
    const rows = [];
    for (const creature of Creature.live) {
      const movement = creature.movement;
      if (!movement) continue;
      const { x, y, z, habitat, world } = movement;
      const distance = Math.hypot(x - p.x, y - p.y, z - p.z);
      if (distance > radius) continue;
      const wet = world.sampleWater(x, z, water) && water.wet;
      rows.push({
        name: creature.name,
        distance: +distance.toFixed(1),
        y: +y.toFixed(2),
        ground: +(world.sampleHeight(x, z) ?? NaN).toFixed(2),
        waterDepth: wet ? +water.depth.toFixed(2) : 0,
        mode: movement.activeMode,
        speed: +movement.speed.toFixed(2),
        inHabitat: habitat.canBe(x, z),
        canPass: habitat.canPass?.(x, z) ?? '-',
        stranded: movement.stranded,
        health: creature.vitals
          ? +creature.vitals.health.value.toFixed(1)
          : '-',
        dead: creature.dead,
        blocked: movement.blocked,
        gait: creature.swim?.gait ?? '-',
      });
    }
    rows.sort((a, b) => a.distance - b.distance);
    console.log(
      `showCreaturesNear(${radius}) — ${rows.length} creatures. A swimmer is ` +
        `stranded where the water is shallower than its bedMargin plus ` +
        `surfaceMargin; outside its habitat it still swims where it can pass.`
    );
    console.table(rows);
  };

  (window as any).showSchools = (limit = 20) => {
    const spawner = getCreatureSpawner();
    if (!spawner) {
      console.log(
        'showSchools(limit = 20) — no spawner is mounted. Schools swim only ' +
          'in game, on a level with terrain.'
      );
      return;
    }
    const report = spawner.describe();
    const members = report.schools.reduce((n, s) => n + s.members, 0);
    console.log(
      `showSchools() — ${report.schools.length} schools live, ${members} ` +
        `members. Spawned schools hold ${report.schoolMembers} of the ` +
        `${SCHOOL_BUDGET} member budget; placed schools sit outside it. ` +
        `x, y, z is the school's home; evade means members felt the player. ` +
        `lod: near steers every frame, far steers ten times a second, point ` +
        `is far and out of view and moves as one, its members frozen.`
    );
    console.table(report.schools.slice(0, limit));
  };

  (window as any).goToSchool = (index = 0) => {
    const spawner = getCreatureSpawner();
    const player = spawner?.gameData?.player;
    if (!spawner || !player?.movement.capsuleBody) {
      console.log(
        'goToSchool(index = 0) — no spawner is mounted. Schools swim only in ' +
          'game, on a level with terrain.'
      );
      return;
    }
    const target = spawner.liveSchools()[index];
    if (!target) {
      console.log(`goToSchool(${index}) — no live school at that index.`);
      return;
    }
    const school = target.school!;
    school.settle();
    const { home, count } = school;
    if (count === 0) {
      console.log(
        `goToSchool(${index}) — ${target.id} has no members (state ` +
          `${school.state}). Its home had no water to swim in when it spawned.`
      );
      return;
    }

    let cx = 0;
    let cy = 0;
    let cz = 0;
    let y0 = Infinity;
    let y1 = -Infinity;
    let reach = 0;
    for (let i = 0; i < count; i++) {
      cx += school.px[i] / count;
      cy += school.py[i] / count;
      cz += school.pz[i] / count;
      y0 = Math.min(y0, school.py[i]);
      y1 = Math.max(y1, school.py[i]);
    }
    for (let i = 0; i < count; i++)
      reach = Math.max(reach, Math.hypot(school.px[i] - cx, school.pz[i] - cz));

    const terrain = spawner.gameData!.renderer.terrainRenderer;
    const water = createWaterQuerySample();
    const wet = terrain.waterQuery.sample(cx, cz, water) && water.wet;
    const standZ = cz - VISIT_DISTANCE * 0.75;
    const ground = terrain.sampleHeight(cx, standZ) ?? cy;
    player.teleport(cx, Math.max(ground + 1, cy), standZ);
    console.log(
      `goToSchool(${index}) — ${target.id} (${target.presetName}), state ` +
        `${school.state}. Moved you 3m short of its members, looking along +Z.`
    );
    console.table({
      members: count,
      drawn: target.drawn,
      bodyLength: +school.length.toFixed(3),
      centre: `${cx.toFixed(1)}, ${cy.toFixed(2)}, ${cz.toFixed(1)}`,
      memberY: `${y0.toFixed(2)} to ${y1.toFixed(2)}`,
      widest: +reach.toFixed(1),
      waterLevel: wet ? +water.level.toFixed(2) : 'dry',
      waterDepth: wet ? +water.depth.toFixed(2) : 0,
      homeFromCentre: +Math.hypot(home.x - cx, home.z - cz).toFixed(1),
    });
  };

  (window as any).goToCreature = (index = 0, creature?: string) => {
    const spawner = getCreatureSpawner();
    const player = spawner?.gameData?.player;
    if (!spawner || !player?.movement.capsuleBody) {
      console.log(
        'goToCreature(index = 0, creature?) — no spawner is mounted. Creatures spawn ' +
          'only in game, on a level with terrain.'
      );
      return;
    }
    const target = spawner
      .liveCreatures()
      .filter((c) => !creature || c.name === creature)[index];
    if (!target) {
      console.log(
        `goToCreature(${index}${creature ? `, '${creature}'` : ''}) — no ` +
          `live creature at that index.`
      );
      return;
    }

    const { x, y, z } = target.transform.position;
    const ground =
      spawner.gameData!.renderer.terrainRenderer.sampleHeight(
        x,
        z - VISIT_DISTANCE
      ) ?? y;
    player.teleport(x, Math.max(ground, y) + 2, z - VISIT_DISTANCE);
    console.log(
      `goToCreature(${index}) — ${target.id} at ${x.toFixed(1)}, ` +
        `${y.toFixed(1)}, ${z.toFixed(1)}. Look along +Z.`
    );
  };

  (window as any).goToGroup = (creature: string, index = 0) => {
    const spawner = getCreatureSpawner();
    const player = spawner?.gameData?.player;
    const population = spawner?.groups;
    if (!spawner || !player?.movement.capsuleBody || !population) {
      console.log(
        'goToGroup(creature, index = 0) — no spawner is mounted. Groups live ' +
          'only in game, on a level with terrain.'
      );
      return;
    }
    const p = player.asset.transform.position;
    const away = (r: { home: { x: number; z: number } }) =>
      Math.hypot(r.home.x - p.x, r.home.z - p.z);
    const target = population.records
      .filter((r) => r.creature === creature)
      .sort((a, b) => away(a) - away(b))[index];
    if (!target) {
      const counts: Record<string, number> = {};
      for (const r of population.records)
        counts[r.creature] = (counts[r.creature] ?? 0) + 1;
      console.log(
        `goToGroup('${creature}', ${index}) — no group of it is planned. ` +
          `Chunks plan within ${SIM_RADIUS}m of the player, ` +
          `${population.chunks} so far. Planned groups by creature:`,
        counts
      );
      return;
    }

    const { x, z } = target.home;
    const ground =
      spawner.gameData!.renderer.terrainRenderer.sampleHeight(x, z) ?? p.y;
    player.teleport(x, ground + 2, z);
    console.log(
      `goToGroup('${creature}', ${index}) — ${target.id}, ${target.alive} ` +
        `alive, ${Math.round(away(target))}m away, home at ${x.toFixed(1)}, ` +
        `${z.toFixed(1)}, ${target.home.resting ? 'resting' : 'travelling'}.`
    );
  };

  (window as any).refillCreatures = () => {
    const population = getCreatureSpawner()?.groups;
    if (!population) {
      console.log(
        'refillCreatures() — no spawner is mounted. Groups live only in game.'
      );
      return;
    }
    population.hurryRefills();
    console.log(
      `refillCreatures() — empty slots within ${SIM_RADIUS}m refill at the ` +
        `next spawn check, out of each creature's spawnRadius.`
    );
  };

  (window as any).hurtCreature = (amount = 25, index = 0) => {
    const command = `hurtCreature(${amount}, ${index})`;
    const creature = pickCreature(command, index);
    if (!creature?.vitals || !Player.current) return;
    creature.damage(amount, Player.current.source);
    const { health } = creature.vitals;
    const state = creature.dead ? ', dead' : '';
    console.log(
      `${command} — ${creature.id} (${creature.name}) at ` +
        `${health.value.toFixed(1)} of ${health.max}${state}. A hurt ` +
        `creature with an evade mode flees from you for a few seconds.`
    );
  };

  (window as any).killCreature = (index = 0) => {
    const command = `killCreature(${index})`;
    const creature = pickCreature(command, index);
    if (!creature?.vitals || !Player.current) return;
    creature.damage(creature.vitals.health.value, Player.current.source);
    console.log(
      `${command} — killed ${creature.id} (${creature.name}). It rolls over, ` +
        `goes limp and sinks or floats by preset, and despawns after its ` +
        `death.despawn seconds or past 80m.`
    );
  };

  (window as any).showHunts = () => {
    const player = Player.current;
    if (!player?.asset) {
      console.log('showHunts() — no player in game.');
      return;
    }
    const rows = predators(player).map(({ creature, hunt, distance }) => ({
      id: creature.id,
      name: creature.name,
      distance: +distance.toFixed(1),
      mode: creature.movement?.activeMode ?? null,
      phase: hunt.phase,
      prey: hunt.prey?.kind ?? '-',
      kills: hunt.kills,
      pack: hunt.pack ? hunt.pack.size : '-',
      fullness: Number.isNaN(hunt.fullness) ? '-' : +hunt.fullness.toFixed(2),
      timer: Number.isNaN(hunt.timer) ? '-' : +hunt.timer.toFixed(1),
      dead: creature.dead,
    }));
    console.log(
      `showHunts() — ${rows.length} predators. timer is the seconds left of ` +
        `the phase; in rest it looks for prey once it runs out, and starts a ` +
        `hunt by a chance that grows as fullness falls (0 empty, 1 full).`
    );
    console.table(rows);
  };

  (window as any).startHunt = (index = 0) => {
    const command = `startHunt(${index})`;
    const player = Player.current;
    if (!player?.asset) {
      console.log(`${command} — no player in game.`);
      return;
    }
    const found = predators(player)[index];
    if (!found) {
      console.log(`${command} — no live predator at that index.`);
      return;
    }
    const { creature, hunt } = found;
    hunt.hurry();
    const { radius, starvingRadius, prey } = hunt.settings;
    const reach = radius + hunt.hunger * ((starvingRadius ?? radius) - radius);
    console.log(
      `${command} — ${creature.id} (${creature.name}) looks for prey now, ` +
        `whatever its hunger, within ${reach.toFixed(0)}m × appetite: ` +
        `${JSON.stringify(prey)}. It hunts none outside its habitat.`
    );
  };

  (window as any).showSchoolHunts = () => {
    const player = Player.current;
    if (!player?.asset) {
      console.log('showSchoolHunts() — no player in game.');
      return;
    }
    const p = player.asset.transform.position;
    const rows = huntingSchools(player).map((s) => {
      const hunt = s.hunt!;
      const { home, state, count } = s.school!;
      return {
        kind: s.kind,
        members: count,
        distance: +Math.hypot(home.x - p.x, home.z - p.z).toFixed(1),
        state,
        prey: hunt.target?.kind ?? '-',
        seconds: hunt.hunting ? +hunt.time.toFixed(1) : '-',
        caught: hunt.hunting ? hunt.caught : '-',
        chasers: hunt.hunting ? hunt.chasers : '-',
        resting: hunt.hunting ? '-' : +Math.max(0, hunt.resting).toFixed(1),
      };
    });
    console.log(
      `showSchoolHunts() — ${rows.length} schools that hunt. resting is the ` +
        `seconds before it next looks for prey; with none in reach it looks ` +
        `again every few seconds. A school that takes fright ends its hunt.`
    );
    console.table(rows);
  };

  (window as any).startSchoolHunt = (index = 0) => {
    const command = `startSchoolHunt(${index})`;
    const player = Player.current;
    if (!player?.asset) {
      console.log(`${command} — no player in game.`);
      return;
    }
    const found = huntingSchools(player)[index];
    if (!found) {
      console.log(`${command} — no live school that hunts at that index.`);
      return;
    }
    const hunt = found.hunt!;
    hunt.hurry();
    const { radius, prey } = hunt.settings;
    console.log(
      `${command} — the ${found.kind} looks for prey now, within ` +
        `${radius}m × appetite of its home: ${JSON.stringify(prey)}. It ` +
        `hunts none outside its habitat.`
    );
  };

  (window as any).setFullness = (fullness: number, index = 0) => {
    const command = `setFullness(${fullness}, ${index})`;
    const player = Player.current;
    if (!player?.asset) {
      console.log(`${command} — no player in game.`);
      return;
    }
    const found = predators(player)[index];
    if (!found) {
      console.log(`${command} — no live predator at that index.`);
      return;
    }
    const { creature, hunt } = found;
    hunt.fullness = Math.max(0, Math.min(1, fullness));
    console.log(
      `${command} — ${creature.id} (${creature.name}) is now ` +
        `${Math.round(hunt.fullness * 100)}% full. 0 hunts most eagerly and ` +
        `furthest; 1 does not hunt.`
    );
  };

  (window as any).strandCreature = (index = 0) => {
    const command = `strandCreature(${index})`;
    const creature = pickCreature(command, index);
    const player = Player.current;
    const movement = creature?.movement;
    if (!creature || !movement || !player) return;
    const m = player.asset.transform.matrixWorld.elements;
    const forward = Math.hypot(m[8], m[10]) || 1;
    const { position } = player.asset.transform;
    const x = position.x - (m[8] / forward) * DROP_DISTANCE;
    const z = position.z - (m[10] / forward) * DROP_DISTANCE;
    const ground = movement.world.sampleHeight(x, z);
    if (ground === null) {
      console.log(`${command} — the ground in front of you is not loaded.`);
      return;
    }
    movement.x = x;
    movement.y = ground;
    movement.z = z;
    movement.verticalSpeed = 0;
    const stranded = movement.habitat.stranded?.(x, z) ?? false;
    console.log(
      `${command} — dropped ${creature.id} (${creature.name}) ${DROP_DISTANCE}m ` +
        `in front of you. ` +
        (stranded
          ? `It is stranded: by its preset it flails, holds its pose or plays a clip, and loses health until it dies.`
          : `It is not stranded there. Stand on dry ground and try again.`)
    );
  };
}
