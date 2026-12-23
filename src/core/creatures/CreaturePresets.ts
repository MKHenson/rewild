import { LocomotionSetName } from 'models';
import { ChainShape, Selector, WaterType } from 'rewild-renderer';
import { FlockSettings } from './Flocking';
import { Appetite } from './Prey';

/** How near the player a habitat's creatures spawn. */
export interface SpawnRangeSettings {
  /** Metres from the player inside which a group spawns. Defaults by type. */
  spawnRadius?: number;
  /** Metres from the player past which a group despawns. Larger than
   *  `spawnRadius`. Defaults by type. */
  despawnRadius?: number;
  /** Metres a new group keeps from every other group of its kind. Left out,
   *  groups land where they fall. */
  groupSpacing?: number;
}

/** Where a land creature may be. Selectors read as in biome scatter rules. */
export interface LandHabitatSettings extends SpawnRangeSettings {
  type: 'land';
  /** Degrees from horizontal. */
  slope?: Selector;
  /** Absolute world metres. */
  height?: Selector;
  /** Metres of water over the ground; 0 when dry. */
  waterDepth?: Selector;
}

/** Metres of water a creature keeps to, measured up from the bed or down
 *  from the surface at rest. */
export interface SwimBand {
  from: 'bed' | 'surface';
  band: [number, number];
}

/** Where a water creature may be. Heights are of its pivot. */
export interface WaterHabitatSettings extends SpawnRangeSettings {
  type: 'water';
  /** Metres kept above the bed. */
  bedMargin: number;
  /** Metres kept below the surface at rest. */
  surfaceMargin: number;
  /** Narrows the heights between the margins. Left out, it uses all of them. */
  swim?: SwimBand;
  /** Metres of water from the bed to the surface at rest. */
  depth?: Selector;
  /** Metres to dry ground, up to SHORE_CAP. */
  shore?: Selector;
  /** Water type names it lives in. Any water when left out. */
  waterTypes?: WaterType['name'][];
}

/** Dry ground a bed creature may walk on too. */
export interface BedLandSettings {
  /** Degrees from horizontal. */
  slope?: Selector;
}

/** Where a creature that walks the bed under the water may be. */
export interface BedHabitatSettings extends SpawnRangeSettings {
  type: 'bed';
  /** Lets it walk out onto dry ground, as a crab does, instead of stranding.
   *  It prefers the water. */
  land?: BedLandSettings;
  /** Metres of water from the bed to the surface at rest. */
  depth?: Selector;
  /** Metres to dry ground, up to SHORE_CAP. */
  shore?: Selector;
  /** Water type names it lives in. Any water when left out. */
  waterTypes?: WaterType['name'][];
}

/** Where a flying creature may be. */
export interface AirHabitatSettings extends SpawnRangeSettings {
  type: 'air';
  /** Lowest and highest metres above the ground or the water. */
  band: [number, number];
  /** Seconds of flight ahead it checks for rising ground. */
  lookAhead: number;
}

export type HabitatSettings =
  | LandHabitatSettings
  | WaterHabitatSettings
  | BedHabitatSettings
  | AirHabitatSettings;

/** Something a creature may do while it waits. */
export interface WanderAction {
  /** The action played for the whole wait. Null stands in idle. */
  meaning: string | null;
  /** Relative chance against the other actions. */
  weight: number;
}

/** How a creature keeps station through a wait, as a hovering fish does. */
export interface HoldSettings {
  /** Metres from the spot it drifts to, at most. */
  drift: number;
  /** Seconds between drifts, picked at random in this range. */
  every: [number, number];
  /** m/s it drifts at. */
  speed: number;
}

export interface WanderSettings {
  /** Metres from home a target may be. */
  radius: number;
  /** Seconds to wait at a target, picked at random in this range. */
  wait: [number, number];
  /** One is picked by weight for each wait. None stands in idle. */
  actions: WanderAction[];
  /** Picks each point further round home, so the creature circles it. */
  circle?: boolean;
  /** Holds the spot through each wait with small drifts, instead of stopping. */
  hold?: HoldSettings;
  /** Chance, 0 to 1, each point is one its habitat prefers, such as the water
   *  for a crab that may walk on land. Left out, any point in the habitat. */
  prefer?: number;
  /** Chance, 0 to 1, each point is at the top of its height range, however
   *  far below it swims, as a shark that shows its fin. */
  rise?: number;
}

export interface SeekSettings {
  /** Metres from the player at which the mode takes control. */
  radius: number;
  /** Metres from the player at which it lets go. Larger than `radius`. */
  release: number;
  /** Locomotion set used while in control. */
  locomotion?: LocomotionSetName;
  /** m/s the player must move at before it notices them, so a still player
   *  can come close. Left out, it notices a still player too. */
  startle?: number;
  /** Evade only: as one member starts to evade, its group's home moves on
   *  away from the threat and the rest follow. Left out, true. */
  spookGroup?: boolean;
  /** Evade only: whether it flees the player, or only predators. Left out,
   *  true. */
  player?: boolean;
  /** m/s it moves at while in control. Left out, its run speed. */
  speed?: number;
  /** Evade only, for a swimmer: the chance it flees up to the surface, not
   *  away from the threat's depth. Left out, 0. */
  surface?: number;
}

/** How a creature travels with its group while their home is on the move. */
export interface RoamSettings extends FlockSettings {
  /** Seconds it may take, at most, to notice its home start or stop, picked
   *  at random each time, so a group does not move as one. Defaults to
   *  DEFAULT_ROAM_LAG. */
  lag?: number;
  /** Each member follows a mate ahead of it, and only the first its home, so
   *  a turn passes back through the group, as in a pod of whales. The home
   *  must travel at the cruise speed or faster, or the first overtakes it and
   *  circles back. */
  follow?: boolean;
  /** m/s it swims at most to keep up with its group, at least the home's
   *  speed. Left out, its run speed. */
  maxSpeed?: number;
  /** It keeps with its group while their home rests too, milling round it,
   *  as a pod does. A number is the chance it does at each rest, the same
   *  for its whole group. Left out, it lets go and wanders on its own. */
  rest?: boolean | number;
  /** Metres round the home it swims in a ring while the home rests, its
   *  group all the same way round. Needs `rest`. */
  mill?: number;
}

/**
 * How a predator hunts: it picks prey near it and makes runs at it. Before
 * each run it moves to a spot `standoff` metres off and sweeps round to face
 * it, then charges the nearest member, attacking as it comes within reach. A
 * kill ends the hunt and fills it by its meal. It digests over time, and the
 * hungrier it is, the likelier it hunts and the further it looks. On land and
 * in water alike; a swimmer or flier also follows its prey up and down.
 */
export interface HuntSettings {
  /** Kinds it hunts, by template name or 'player', each with its appetite: it
   *  notices prey of that kind within `radius` × appetite. */
  prey: Appetite;
  /** Its appetite at its largest size: `prey` holds at its smallest, and each
   *  kind eases between the two as it grows. Left out, `prey` at every size. */
  grown?: Appetite;
  /** Metres it notices prey of appetite 1 within, all but full. */
  radius: number;
  /** Metres it notices prey of appetite 1 within, empty. Left out, `radius`. */
  starvingRadius?: number;
  /** Share of a full belly a kill of each kind gives. Kinds left out give
   *  nothing. */
  meals: Record<string, number>;
  /** Seconds it takes to go from full to empty. */
  digest: number;
  /** Chance a second, empty, that it starts a hunt once rested, with prey in
   *  reach. It scales with hunger, so a full one never hunts. */
  eagerness: number;
  /** Metres from its prey past which it gives up. Larger than `radius`. */
  release: number;
  /** Metres from the prey's middle it moves out to before each run. */
  standoff: number;
  /** m/s it moves at between runs. */
  speed: number;
  /** Seconds a run lasts at most. */
  runTime: number;
  /** Runs one hunt makes at most. */
  runs: number;
  /** Fullness, 0 to 1, under which neither a kill nor its last run ends its
   *  hunt: it takes another of a school, or makes more runs, until it is
   *  this full. Left out, either ends it. */
  sated?: number;
  /** Seconds after a hunt before it looks again, picked at random in this range. */
  rest: [number, number];
  /** Locomotion set used during runs. */
  locomotion?: LocomotionSetName;
  /** Its group hunts together: none starts a hunt until the group is
   *  hungry, then the one that picks prey calls the members within this many
   *  metres, and the pack spreads round the prey. Left out, it hunts alone. */
  pack?: number;
  /** Metres under its swim band it dives to while it hunts. Left out, it
   *  follows its prey down as far as the bed. */
  dive?: number;
  /** Its appetite for prey hurt under a share of its health, in place of its
   *  appetite when greater. */
  wounded?: WoundedSettings;
  /** Its taste for any dead body with bites left, whatever its kind. */
  carrion?: CarrionSettings;
  /** Its nerve against the player, from its smallest to its largest: the
   *  chance it goes through with each run at them. Their hurt adds to it.
   *  Failing, it bolts. Left out, it always goes through. */
  nerve?: [number, number];
  /** How a run it loses its nerve on ends. Needs `nerve`. */
  bolt?: BoltSettings;
  /** How prey gets away from it, and its pack. */
  lose?: LoseSettings;
  /** Its runs at prey near the surface may end in a leap out of the water.
   *  Needs the water's surface. */
  breach?: BreachSettings;
  /** It leaps at insects on the surface between hunts. Needs the water's
   *  surface. */
  rise?: RiseSettings;
}

/**
 * A run that leaps out of the water at prey near the surface from under it,
 * biting as it passes. An arc aims from where it is at where the prey is,
 * between its leap's `angle` and its `steep` angle. A steep breach keeps
 * deep under the prey, then launches straight up at it at the `steep` angle.
 */
export interface BreachSettings {
  /** Chance each run breaches. */
  chance: number;
  /** Chance a breach is steep. Needs the leap's `steep`. */
  steep: number;
  /** Metres under the surface its prey must be within. */
  surface: number;
  /** Metres under the surface it leaps from, at most. */
  depth: number;
  /** Metres under its prey it must be, at the least. */
  under: number;
  /** Metres across from its prey within which it leaps. */
  distance: number;
  /** Metres under its prey it lines up at, at most: half its runs line up
   *  level, the rest lower. */
  low: number;
  /** Chance each run is a stalk instead: it sinks `low` under its prey,
   *  closes on it there, and breaches steeply from below. Only at prey within
   *  `surface`. */
  stalk: number;
  /** Chance it keeps its hold on what its breach grabs once it is back in
   *  the water, else it lets go at the top of the arc. A bite through a
   *  breach always grabs prey that can be held, with the attack's `grab`. */
  hold?: number;
  leap: LeapSettings;
}

/**
 * Leaps at an insect on the surface, as a trout rising to a fly, most often
 * in the morning. Each fills it a little, and it rises only while not full.
 */
export interface RiseSettings {
  /** Seconds between rises in the morning, picked in this range. */
  every: [number, number];
  /** Share of its morning rises it makes the rest of the day. */
  day: number;
  /** Metres under the surface it rises from, in this range. */
  depth: [number, number];
  /** Share of a full belly each insect gives. */
  meal: number;
  leap: LeapSettings;
}

/** A taste for hurt prey. */
export interface WoundedSettings {
  /** Share of its health hurt prey has under. */
  below: number;
  appetite: Appetite;
}

/**
 * Prey further than `distance` from it and every hunter of its pack gets away
 * by `chance` a second. The whole pack lets it go together, and leaves it be
 * for `forget` seconds.
 */
export interface LoseSettings {
  distance: number;
  chance: number;
  forget: number;
}

/** A taste for bodies. */
export interface CarrionSettings {
  /** Appetite for a body. */
  appetite: number;
  /** Share of a full belly a body of a kind `meals` leaves out gives. */
  meal: number;
}

/** It turns tail from the player, and maybe comes back. */
export interface BoltSettings {
  /** Seconds it swims off and down for, picked in this range. */
  time: [number, number];
  /** Chance it comes back to run again, else its hunt ends. */
  back: number;
}

/** A blow a creature deals by playing an action clip, such as a bite. */
export interface AttackSettings {
  /** The action it plays. */
  meaning: string;
  /** Metres from its pivot to its target's body within which the blow lands. */
  reach: number;
  damage: number;
  /** Seconds into the action the blow lands, if its target is still in reach. */
  hitAt: number;
  /** Seconds after one attack before the next may start. */
  cooldown: number;
  /** Its reach and damage grow with its scale. */
  scaled?: boolean;
  /** Holds prey that can be held and drags it off after the blow. */
  grab?: GrabSettings;
}

/** A body as a capsule along its nose, in model metres from its pivot. */
export interface BodySettings {
  /** Metres from its pivot to its nose, and to its tail. */
  nose: number;
  tail: number;
  /** Metres from its middle line to its side. */
  radius: number;
}

/** Takes prey in its jaws and drags it down and away, shaking it. */
export interface GrabSettings {
  /** Scale it must be drawn at, at the least, to grab. Left out, any. */
  size?: number;
  /** Chance a blow that does not kill grabs its prey. */
  chance: number;
  /** Metres ahead of its pivot it holds its prey: past its nose, so a held
   *  player's eye is clear of the body. */
  mouth: number;
  /** Metres under its nose line it holds its prey. Left out, 0. */
  drop?: number;
  /** Metres ahead of its pivot, and under its nose line, it holds prey
   *  other than the player, across its jaws. Left out, `mouth` and `drop`. */
  bite?: number;
  biteDrop?: number;
  /** What it holds, other than the player, dies of the hold as it lets go,
   *  and lies there for it to feed on. */
  fatal?: boolean;
  /** Seconds it holds on, picked in this range. */
  hold: [number, number];
  /** Metres away the spot it drags to lies, picked in this range. */
  distance: [number, number];
  /** m/s it drags at. */
  speed: number;
  /** Seconds between shakes of its head, picked in this range. */
  every: [number, number];
  /** Chance each struggle breaks the prey free. */
  struggle: number;
  /** Seconds after it lets go before it grabs again. */
  cooldown: number;
}

/** Hurts the player on touch, as a jellyfish does. */
export interface StingSettings {
  /** Metres from its pivot to the player's body within which it stings. */
  reach: number;
  damage: number;
  /** Seconds between stings. */
  cooldown: number;
}

export interface SkittishSettings {
  /** Metres from the player within which it may take fright. */
  distance: number;
  /** Chance it takes fright each time the player comes within `distance`, at
   *  its smallest size, falling to none at its largest. */
  chance: number;
  /** Seconds it flees for. */
  time: [number, number];
}

export interface MovementSettings {
  /** m/s. */
  walkSpeed: number;
  /** m/s. */
  runSpeed: number;
  /** rad/s. */
  turnRate: number;
  /** m/s². */
  acceleration: number;
  /** m/s it never slows below inside its habitat. */
  cruiseSpeed?: number;
  /** Left out, it runs at its run speed for as long as it likes. */
  stamina?: StaminaSettings;
  /** Seconds its speed takes to fall by about two thirds as it coasts, as
   *  water drags on a fish. Left out, it slows at `acceleration`. */
  glide?: number;
  /** m/s it changes height at. Left out, it stands on the ground. */
  climbSpeed?: number;
  /** Radians it rolls at its full turn rate. */
  bank?: number;
  /** Radians it tilts its nose toward its climb, at most. Needs `climbSpeed`. */
  pitch?: number;
  /** Body lengths it keeps between itself and a group mate, steering round
   *  and easing out of them. Left out, it keeps none. */
  space?: number;
  /** Its body, which it keeps clear of the player while a mode asks it to. */
  body?: BodySettings;
  /** Times its turn rate and acceleration at its smallest size, easing to 1
   *  at its largest. Left out, 1. */
  nimble?: number;
  /** Share of its speeds it swims at its smallest size, easing to all of them
   *  at its largest. Left out, 1. */
  smallSpeed?: number;
  /** Share of its run speed it sprints at its smallest size, easing to all
   *  of it at its largest. Left out, `smallSpeed`. */
  smallSprint?: number;
  /** A fright the player gives it as they come close, the smaller it is the
   *  likelier. */
  skittish?: SkittishSettings;
  /** A fright the player gives it as they touch its `body`. Needs `body`. */
  touch?: TouchSettings;
  modes: {
    wander?: WanderSettings;
    evade?: SeekSettings;
    seek?: SeekSettings;
    roam?: RoamSettings;
    /** Needs the preset's `attack`. */
    hunt?: HuntSettings;
    play?: PlaySettings;
    inspect?: InspectSettings;
    filter?: FilterSettings;
    tow?: TowSettings;
  };
}

/** It flees a player that touches it, as a whale shark sinks away from a
 *  diver who bumps it. */
export interface TouchSettings {
  /** Metres from its body within which the player touches it. */
  gap: number;
  /** Seconds it flees for, picked in this range. */
  time: [number, number];
}

/**
 * Bouts of filter feeding with its mouth open: it skims the surface, and
 * swims through schools it feeds on near it, taking the members it passes.
 * Its mouth opens and closes with the `mouth-open` and `mouth-close`
 * overlays.
 */
export interface FilterSettings {
  /** Seconds between bouts, picked in this range. */
  every: [number, number];
  /** Seconds a bout lasts, picked in this range. */
  length: [number, number];
  /** m/s it feeds at. */
  speed: number;
  /** Model metres under the surface its pivot skims at. */
  skim: number;
  /** Metres from its home it skims to, at most. */
  roam: number;
  /** Schools it swims through, each with its appetite: it notices one
   *  within `radius` × appetite. */
  prey: Appetite;
  radius: number;
  /** Model metres ahead of its pivot its mouth lies, and under its nose
   *  line. */
  mouth: number;
  drop: number;
  /** Model metres from its mouth within which it takes members. */
  gulp: number;
  /** Members a second it takes, at most. */
  rate: number;
  /** Members it takes before a bout ends. */
  meal: number;
}

/**
 * Lets the player hold on to it, as to a whale shark's fin: it carries them
 * calmly at the surface a while, then dives with them and shakes them off.
 * The player lets go when they like.
 */
export interface TowSettings {
  /** Model metres from its pivot the player's eye holds at: ahead (negative
   *  behind), under its line (negative over) and to its +X side. */
  hold: number;
  drop: number;
  side: number;
  /** Model metres round the hold within which the player can take it. */
  grip: number;
  /** Model metres under the surface its pivot keeps while it is calm. */
  skim: number;
  /** m/s it swims at while calm, and as it dives. */
  speed: number;
  diveSpeed: number;
  /** Seconds it is calm for, and dives for, picked in these ranges. */
  calm: [number, number];
  dive: [number, number];
  /** Seconds after a tow before it lets the player hold on again. */
  cooldown: number;
}

/**
 * Visits to a still player while it is curious: it circles them, hangs near
 * them, spy hops while they are above the water, and opens its mouth.
 */
export interface InspectSettings {
  /** Its curiosity, 0 to 1, starts at a level of its own picked in this
   *  range, nearer the top the smaller it is. */
  level: [number, number];
  /** Seconds its curiosity takes to rise from nothing to its level. */
  rise: number;
  /** Curiosity it must have to visit: its group's, on average, in a group. */
  threshold: number;
  /** Share of its curiosity a visit leaves it. */
  after: number;
  /** Seconds after a visit before its curiosity rises again, picked in this
   *  range. */
  rest: [number, number];
  /** Metres from the player it notices them within. */
  radius: number;
  /** m/s the player must move under to be visited. */
  still: number;
  /** It may slow below its cruise speed to hang still, and stops to watch a
   *  player under the water. Left out, it keeps swimming and passes by. */
  hover?: boolean;
  /** Chance a visit it sees through ends with it hunting the player, whatever
   *  its hunger. Needs a hunt. */
  strike?: number;
  /** Seconds a visit lasts, picked in this range. */
  visit: [number, number];
  /** Metres from the player it circles at, picked in this range. */
  circle: [number, number];
  /** m/s it swims at through a visit. */
  speed: number;
}

/**
 * Bouts of play: leaps, following something near and tail slaps, as the
 * preset's `leap` and `tailSlap` allow. Group mates near it join by chance.
 */
export interface PlaySettings {
  /** Seconds between bouts, picked in this range. */
  every: [number, number];
  /** Seconds a bout lasts, picked in this range. */
  length: [number, number];
  /** Fullness, 0 to 1, its hunt must have for it to play. */
  fed: number;
  /** Chance, 0 to 1, each group mate within `joinRadius` joins a bout. */
  join: number;
  joinRadius: number;
  /** Prey kinds it follows besides its group mates, and how keen it is on
   *  each, as a hunt's appetite. */
  follows: Record<string, number>;
  /** Metres it looks for something to follow. */
  followRadius: number;
  /** m/s it plays at, at most. */
  speed: number;
  /** Metres from its home it strays, at most, while it plays, so it keeps
   *  near its group. */
  leash: number;
  /** Now and then takes the player on its nose and carries them off. */
  carry?: CarrySettings;
}

/**
 * Play with the player: it swims up, takes them on its nose and carries them
 * off, now under the water and now at the top, then lets go or leaps with
 * them and lets go at the top of the arc. It means no harm, but takes their
 * breath and leaves them far from where it found them.
 */
export interface CarrySettings {
  /** Chance a turn following the player becomes a carry. */
  chance: number;
  /** Metres from its hold to the player within which it takes them. */
  reach: number;
  /** Seconds it swims at the player before it gives up. */
  approach: number;
  /** Model metres ahead of its pivot it holds the player. */
  mouth: number;
  /** Model metres under its nose line it holds them; negative is over it. */
  drop: number;
  /** Damage it does as it takes them. */
  nip: number;
  /** Seconds it carries them, picked in this range. */
  hold: [number, number];
  /** Seconds of each stretch under the water, and at the top, picked in
   *  these ranges. */
  under: [number, number];
  top: [number, number];
  /** Metres under the surface it takes them, picked in this range. */
  depth: [number, number];
  /** Model metres under the surface its pivot keeps at the top. */
  ride: number;
  /** m/s it carries them at. */
  speed: number;
  /** Chance it ends with a leap, letting go at the top of the arc. */
  toss: number;
  /** Chance each struggle breaks the player free. */
  struggle: number;
  /** Seconds after a carry before it carries again. */
  cooldown: number;
}

/** A ballistic arc out of the water and back. */
export interface LeapSettings {
  /** m/s it leaves the water at. */
  speed: number;
  /** Radians nose up it leaves the water at. */
  angle: number;
  /** Metres under the surface its run up starts, as far as the water allows. */
  depth: number;
  /** Seconds between leaps as its group travels, picked in this range. Left
   *  out, it leaps only in play. */
  travel?: [number, number];
  /** Chance, 0 to 1, a leap breaches near straight up at `angle` radians and
   *  falls back on its side. */
  steep?: { chance: number; angle: number };
  /** Radians a second its pitch turns at as it runs up. Left out, 1.2. */
  pitchRate?: number;
  /** Metres ahead that must be inside its habitat. Left out, 30. */
  clear?: number;
  /** Times its stroke it beats at its top rate as it launches steep, from
   *  its run up through the air. Set, it keeps its stroke through any other
   *  leap; left out, its stroke fades in the air. */
  stroke?: number;
}

/** Lifting the flukes out at the surface and bringing them down hard. */
export interface TailSlapSettings {
  /** Slaps each time, picked in this range. */
  slaps: [number, number];
  /** Metres under the surface its pivot sits as it slaps, at scale 1. */
  depth: number;
  /** Seconds between slaps as it keeps with its group, picked in this
   *  range. Left out, it slaps only in play. */
  every?: [number, number];
}

/** It stands nose up with its head out of the water and looks round. */
export interface SpyHopSettings {
  /** Seconds it stands, picked in this range. */
  stand: [number, number];
  /** Radians nose up it stands at. */
  pitch: number;
}

/** How a creature's head follows the player. */
export interface LookAtSettings {
  /** Metres from the player at which it looks. */
  radius: number;
  /** Radians left or right of forward. Past this it looks forward again. */
  yawLimit: number;
  /** Radians above or below forward. Past this it looks forward again. */
  pitchLimit: number;
  /** Seconds the head takes to settle on a new direction. */
  smoothing: number;
}

/** How a creature's feet follow the terrain. */
export interface FootIKSettings {
  /** Seconds a foot takes to settle on a new height. */
  smoothing: number;
  /** Part of a leg's reach a foot may move up or down. */
  maxStep: number;
  /** Part of the slope along the body it pitches to, 0 to 1. Three or more legs only. */
  pitch?: number;
  /** Part of the slope across the body it rolls to, 0 to 1. Three or more legs only. */
  roll?: number;
}

/** Beats then glides in turn while cruising. */
export interface BurstSettings {
  /** Tail beats in each burst, picked at random in this range. */
  beats: [number, number];
  /** Seconds of each glide, picked at random in this range. */
  coast: [number, number];
}

/**
 * How the swim driver bends the spine. `stiff` and `wavelength` shape the
 * wave along the template's `bones.spine`.
 */
export interface SwimSettings extends ChainShape {
  /** Radians the tail swings either side while cruising. */
  amplitude: number;
  /** Metres it moves for each tail beat, about 0.7 of its body length. */
  stride: number;
  /** Tail beats a second while it hovers. */
  hoverBeat: number;
  /** Share of its stroke it beats while it hovers. Left out, HOVER_SHARE. */
  hoverShare?: number;
  /** Tail beats a second at most, bursts and escapes included. */
  maxBeat: number;
  /** Radians the spine curves from front to back, at most. It curves to lie
   *  along the arc it swims. */
  turnCurve: number;
  /** Left out, it beats steadily while cruising. */
  burst?: BurstSettings;
  /** Radians the body snaps into a C as it starts to flee. Left out, it does not. */
  escape?: number;
  /** An action played as it starts to flee, and by chance as a burst starts. */
  dash?: DashSettings;
  /** Left out, the back of its spine keeps step with its body. */
  flop?: FlopSettings;
}

/** How the back of the spine trails the body's turns. */
export interface FlopSettings {
  /** Seconds, about, each point behind the pivot trails the one in front.
   *  Higher is floppier. */
  delay: number;
  /** 0 to 1: higher swings each point further past where it settles, and
   *  for longer. */
  bounce: number;
}

export interface DashSettings {
  /** The action it plays. The template's `clips` maps it to a clip, else the
   *  clip of that name. */
  meaning: string;
  /** Chance, 0 to 1, it plays as a burst starts. */
  chance: number;
}

/** What a creature does in the wrong medium, as a fish on land. */
export interface StrandedSettings {
  /** `flail` rolls onto its side and beats in bursts (swim driver only);
   *  `pose` holds its pose; `clip` plays `clip` on a loop. */
  act: 'flail' | 'pose' | 'clip';
  /** The action `clip` plays. */
  clip?: string;
  /** Health a second it loses. */
  damage: number;
  /** Metres its pivot sits above the ground while it lies there. Left out, a
   *  share of its body length for the swim driver, else 0. */
  lift?: number;
}

/** What its body does once it dies. */
export interface DeathSettings {
  /** Which way a body in the water goes: down to the bed, up to the
   *  surface, or nowhere. */
  drift: 'sink' | 'float' | 'stay';
  /** Seconds a body lasts before it despawns. */
  despawn: number;
  /** An action played once as it dies, then held on its last frame. Left
   *  out, it holds the pose it died in. */
  clip?: string;
  /** Metres under the surface a floating body's pivot rides, so only as
   *  much of it shows as should. Left out, FLOAT_DEPTH. */
  floatDepth?: number;
}

/** How a creature comes up to breathe, as a whale does. */
export interface BreathSettings {
  /** Seconds under water between breaths, picked at random in this range. */
  every: [number, number];
  /** Blows each time it comes up, picked at random in this range. */
  breaths: [number, number];
  /** Seconds between blows while up, picked at random in this range. */
  gap: [number, number];
  /** Metres under the surface its pivot sits while up, at scale 1. */
  depth: number;
  /** Metres ahead of its pivot its blowhole lies, at scale 1. */
  blowhole: number;
  /** Size of its blow, as a share of the sea spray's blow at scale 1. */
  spout: number;
  /** Seconds a full breath lasts under water. Out of air, it goes up
   *  whatever it is doing. A blow or a leap fills it. Left out, it never
   *  runs out. */
  hold?: number;
}

/** How a creature calls, as a pod of orcas does. */
export interface CallSettings {
  /** The sound it plays. */
  sound: string;
  /** Seconds between calls, picked at random in this range. */
  every: [number, number];
}

/**
 * How a creature bleeds: a cloud from each wound a creature or the player
 * gives it, then smaller ones while it is badly hurt, and on until its body
 * is gone once it dies of its wounds.
 */
export interface BleedSettings {
  /** The particle effect it bleeds, by name (PARTICLE_EFFECTS). */
  effect: string;
  /** The effect of the clouds it trails while it keeps bleeding. Left out,
   *  `effect`. */
  trail?: string;
  /** Scale of a wound's cloud. */
  size: number;
  /** Share of its health under which it keeps bleeding. */
  below: number;
  /** Seconds between clouds while it keeps bleeding, picked in this range. */
  every: [number, number];
  /** Scale of each of those clouds, as a share of a wound's. */
  trickle: number;
}

/**
 * How long a creature can run flat out. Above `easy` it tires, the faster
 * the quicker; below it, it recovers. As it tires its top speed falls from
 * its run speed to `easy`.
 */
export interface StaminaSettings {
  /** m/s it can keep up for ever. At least its cruise speed. */
  easy: number;
  /** Seconds it lasts at its run speed, fresh. */
  sprint: number;
  /** Seconds it takes to recover from spent, below `easy`. */
  recover: number;
  /** Share of its stamina each wound gives back, as fright does. */
  surge?: number;
}

/** How a hurt creature turns on what hurt it in place of fleeing, by
 *  hunting it. Needs a hunt. */
export interface RetaliateSettings {
  /** Chance, 0 to 1, each blow turns it. */
  chance: number;
  /** Share of its health under which it always flees. */
  below: number;
  /** Prey kinds it turns on: template names, or 'player'. */
  against: string[];
}

/** A creature's settings. A template names one with `preset`. */
export interface CreaturePreset {
  /** `swim` needs `swim` and the template's `bones.spine`. */
  driver: 'clips' | 'swim';
  swim?: SwimSettings;
  movement: MovementSettings;
  /** Needs the template's `bones.lookAt`. Left out, the head follows clips. */
  lookAt?: LookAtSettings;
  /** Needs the template's `bones.legs`. Left out, the feet follow clips. */
  footIK?: FootIKSettings;
  /** One entry in Sinew. */
  habitat: HabitatSettings[];
  /** Health at full. Defaults to DEFAULT_HEALTH. */
  health?: number;
  /** Scale a spawned one is drawn at, picked in this range. Left out, 1. */
  size?: [number, number];
  /** Left out, it stands still in the wrong medium and comes to no harm. */
  stranded?: StrandedSettings;
  /** Left out, a body sinks and lasts DEFAULT_DESPAWN seconds. */
  death?: DeathSettings;
  /** How far other creatures fear it from, as a share of their own fear of
   *  the player. Left out, they do not fear it. */
  fright?: number;
  /** Share of its `fright` it gives at its smallest size, easing to all of
   *  it at its largest. Left out, 1. */
  smallFright?: number;
  /** The blow its hunt deals. */
  attack?: AttackSettings;
  /** Left out, a hurt creature always flees. */
  retaliate?: RetaliateSettings;
  /** Needs `climbSpeed` and the water's surface. */
  leap?: LeapSettings;
  tailSlap?: TailSlapSettings;
  /** Needs the water's surface. */
  spyHop?: SpyHopSettings;
  sting?: StingSettings;
  /** Left out, it never comes up to breathe. */
  breath?: BreathSettings;
  /** Left out, it makes no calls. */
  calls?: CallSettings;
  bleed?: BleedSettings;
  /** Bites a hunter can take of its body at full size, the kill's included,
   *  each a share of the meal it makes. Its bites and its meal grow with its
   *  scale. Left out, 1: the killer eats it whole. */
  food?: number;
}

export const CREATURE_PRESETS: Record<string, CreaturePreset> = {
  chicken: {
    driver: 'clips',
    movement: {
      walkSpeed: 0.6,
      runSpeed: 2.5,
      turnRate: 4,
      acceleration: 6,
      modes: {
        wander: {
          radius: 6,
          wait: [2, 6],
          actions: [
            { meaning: 'eat', weight: 3 },
            { meaning: null, weight: 2 },
            { meaning: 'rest', weight: 3 },
          ],
        },
        evade: { radius: 5, release: 8, locomotion: 'flee' },
      },
    },
    lookAt: { radius: 12, yawLimit: 1.75, pitchLimit: 0.9, smoothing: 0.18 },
    habitat: [
      {
        type: 'land',
        slope: { from: 35, to: 30 },
        waterDepth: { from: 0.3, to: 0.2 },
      },
    ],
  },
  tuna: {
    driver: 'swim',
    swim: {
      stiff: 0.15,
      wavelength: 1.1,
      head: 0.12,
      amplitude: 0.5,
      stride: 0.8,
      hoverBeat: 0.8,
      maxBeat: 3,
      turnCurve: 0.9,
      burst: { beats: [3, 6], coast: [0.4, 1] },
      escape: 1.2,
      dash: { meaning: 'dash', chance: 0.2 },
    },
    movement: {
      walkSpeed: 1.6,
      runSpeed: 6,
      turnRate: 1.6,
      acceleration: 4,
      cruiseSpeed: 1,
      glide: 1.5,
      climbSpeed: 0.6,
      pitch: 0.4,
      stamina: { easy: 3.5, sprint: 3, recover: 6 },
      modes: {
        wander: { radius: 15, wait: [0, 0], actions: [] },
        evade: {
          radius: 3,
          release: 7,
          startle: 0.5,
          spookGroup: false,
          surface: 0.5,
        },
        roam: {
          cruiseSpeed: 1.2,
          neighbourRadius: 6,
          spacing: 1.8,
          separation: 2.5,
          alignment: 1.2,
          cohesion: 0.8,
          home: 0.6,
          homeRadius: 8,
          rest: 0.5,
          mill: 4,
        },
        hunt: {
          prey: { 'sardine-school': 1, 'mackerel-school': 1 },
          radius: 12,
          starvingRadius: 35,
          meals: { 'sardine-school': 0.15, 'mackerel-school': 0.5 },
          digest: 600,
          eagerness: 0.1,
          release: 25,
          standoff: 6,
          speed: 2.6,
          runTime: 3,
          runs: 3,
          rest: [10, 25],
          pack: 15,
          breach: {
            chance: 0.5,
            steep: 0.65,
            surface: 3,
            depth: 6,
            under: 1,
            distance: 5,
            low: 3,
            stalk: 0.3,
            leap: {
              speed: 6,
              angle: 0.8,
              depth: 2,
              steep: { chance: 0, angle: 1.35 },
              pitchRate: 5,
              clear: 6,
              stroke: 1.5,
            },
          },
        },
      },
    },
    habitat: [
      {
        type: 'water',
        bedMargin: 0.4,
        surfaceMargin: 1,
        depth: { from: 4, to: 6 },
        swim: { from: 'surface', band: [1, 12] },
        waterTypes: ['ocean'],
      },
    ],
    health: 60,
    food: 2,
    bleed: {
      effect: 'blood',
      trail: 'blood-trail',
      size: 0.6,
      below: 0.6,
      every: [0.04, 0.08],
      trickle: 0.5,
    },
    stranded: { act: 'flail', damage: 2 },
    death: { drift: 'sink', despawn: 90 },
    fright: 1,
    attack: {
      meaning: 'bite',
      reach: 0.8,
      damage: 10,
      hitAt: 0.15,
      cooldown: 1.5,
    },
  },
  trout: {
    driver: 'swim',
    swim: {
      stiff: 0.1,
      wavelength: 1,
      head: 0.15,
      amplitude: 0.55,
      stride: 0.3,
      hoverBeat: 0.6,
      maxBeat: 4,
      turnCurve: 1,
      burst: { beats: [2, 4], coast: [0.5, 1.5] },
      escape: 1.3,
      dash: { meaning: 'dash', chance: 0.25 },
    },
    movement: {
      walkSpeed: 0.4,
      runSpeed: 4.5,
      turnRate: 6,
      acceleration: 6,
      glide: 0.8,
      climbSpeed: 0.3,
      pitch: 0.35,
      modes: {
        wander: {
          radius: 10,
          wait: [4, 12],
          actions: [],
          hold: { drift: 0.6, every: [1.5, 4], speed: 0.15 },
        },
        evade: { radius: 3, release: 6, startle: 0.5, spookGroup: false },
        hunt: {
          prey: { 'minnow-school': 1 },
          radius: 6,
          starvingRadius: 15,
          meals: { 'minnow-school': 0.2 },
          digest: 600,
          eagerness: 0.1,
          release: 15,
          standoff: 3,
          speed: 1.2,
          runTime: 4,
          runs: 2,
          rest: [15, 40],
          breach: {
            chance: 0.4,
            steep: 0.7,
            surface: 0.5,
            depth: 2,
            under: 0.3,
            distance: 2,
            low: 1,
            stalk: 0.25,
            leap: {
              speed: 3.5,
              angle: 0.9,
              depth: 1,
              steep: { chance: 0, angle: 1.4 },
              pitchRate: 8,
              clear: 2,
              stroke: 1.6,
            },
          },
          rise: {
            every: [60, 150],
            day: 0.1,
            depth: [0.3, 1.5],
            meal: 0.02,
            leap: {
              speed: 3.5,
              angle: 1,
              depth: 1,
              steep: { chance: 0.85, angle: 1.4 },
              pitchRate: 8,
              clear: 1.5,
              stroke: 1.6,
            },
          },
        },
      },
    },
    habitat: [
      {
        type: 'water',
        bedMargin: 0.08,
        surfaceMargin: 0.12,
        depth: { from: 0.3, to: 0.45 },
        waterTypes: ['lake'],
        spawnRadius: 35,
        despawnRadius: 40,
      },
    ],
    health: 30,
    stranded: { act: 'flail', damage: 1.5 },
    death: { drift: 'float', despawn: 90 },
    fright: 1,
    attack: {
      meaning: 'bite',
      reach: 0.35,
      damage: 10,
      hitAt: 0.1,
      cooldown: 1.5,
    },
  },
  crab: {
    driver: 'clips',
    movement: {
      walkSpeed: 0.2,
      runSpeed: 1.5,
      turnRate: 2,
      acceleration: 2,
      modes: {
        wander: {
          radius: 20,
          wait: [3, 8],
          actions: [
            { meaning: 'feed', weight: 3 },
            { meaning: null, weight: 2 },
          ],
        },
        evade: { radius: 2.0, release: 6, startle: 0.5, spookGroup: false },
      },
    },
    habitat: [
      {
        type: 'bed',
        depth: [
          { from: 0, to: 0.02 },
          { from: 8, to: 6 },
        ],
        land: { slope: { from: 35, to: 30 } },
        spawnRadius: 30,
        despawnRadius: 35,
      },
    ],
    health: 25,
    death: { drift: 'sink', despawn: 60, clip: 'death' },
  },
  jellyfish: {
    driver: 'clips',
    movement: {
      walkSpeed: 0.15,
      runSpeed: 0.3,
      turnRate: 0.4,
      acceleration: 0.2,
      glide: 3,
      climbSpeed: 0.1,
      modes: {
        wander: {
          radius: 6,
          wait: [2, 6],
          actions: [],
          hold: { drift: 0.5, every: [3, 6], speed: 0.05 },
        },
      },
    },
    habitat: [
      {
        type: 'water',
        bedMargin: 1,
        surfaceMargin: 0.5,
        depth: { from: 3, to: 5 },
        waterTypes: ['ocean'],
      },
    ],
    health: 10,
    stranded: { act: 'pose', damage: 2 },
    death: { drift: 'stay', despawn: 60 },
    sting: { reach: 0.6, damage: 8, cooldown: 2 },
  },
  'great-white-shark': {
    driver: 'swim',
    swim: {
      stiff: 0.2,
      wavelength: 1,
      head: 0.15,
      amplitude: 0.4,
      stride: 2.5,
      hoverBeat: 0.5,
      maxBeat: 3.5,
      turnCurve: 0.8,
    },
    movement: {
      walkSpeed: 1.2,
      runSpeed: 15,
      turnRate: 2,
      acceleration: 8,
      cruiseSpeed: 0.8,
      glide: 2,
      climbSpeed: 3,
      pitch: 0.5,
      stamina: { easy: 5, sprint: 3, recover: 8, surge: 0.6 },
      body: { nose: 1.45, tail: 4.9, radius: 0.7 },
      nimble: 2,
      smallSpeed: 0.4,
      smallSprint: 0.75,
      skittish: { distance: 6, chance: 0.4, time: [2, 4] },
      modes: {
        wander: {
          radius: 25,
          wait: [0, 0],
          actions: [],
          circle: true,
          rise: 0.4,
        },
        hunt: {
          prey: { 'mackerel-school': 1, tuna: 1, player: 0.15 },
          grown: { 'mackerel-school': 0.5, tuna: 1, player: 1.5 },
          wounded: { below: 0.8, appetite: { player: 3 } },
          carrion: { appetite: 2, meal: 0.5 },
          nerve: [0.4, 0.9],
          bolt: { time: [2, 4], back: 0.75 },
          radius: 25,
          starvingRadius: 100,
          meals: { tuna: 1 / 3, 'mackerel-school': 0.15, player: 0.5 },
          digest: 900,
          eagerness: 0.2,
          release: 40,
          standoff: 15,
          speed: 7,
          runTime: 4,
          runs: 4,
          sated: 0.8,
          rest: [10, 20],
          locomotion: 'flee',
          breach: {
            chance: 0.5,
            steep: 0.65,
            surface: 6,
            depth: 15,
            under: 3,
            distance: 12,
            low: 8,
            stalk: 0.4,
            hold: 0.5,
            leap: {
              speed: 9,
              angle: 0.6,
              depth: 4,
              steep: { chance: 0, angle: 1.35 },
              pitchRate: 3.5,
              clear: 15,
              stroke: 1.4,
            },
          },
        },
        inspect: {
          level: [0.3, 1],
          rise: 60,
          threshold: 0.4,
          after: 0.3,
          rest: [90, 180],
          radius: 35,
          still: 100,
          visit: [10, 20],
          strike: 0.5,
          circle: [6, 12],
          speed: 2.5,
        },
        evade: { radius: 5, release: 15, locomotion: 'flee', player: false },
      },
    },
    habitat: [
      {
        type: 'water',
        bedMargin: 1.2,
        surfaceMargin: 1.2,
        swim: { from: 'surface', band: [1.2, 12] },
        depth: { from: 4, to: 6 },
        waterTypes: ['ocean'],
        spawnRadius: 150,
        despawnRadius: 180,
      },
    ],
    health: 150,
    size: [0.25, 1],
    food: 20,
    bleed: {
      effect: 'blood',
      trail: 'blood-trail',
      size: 1.2,
      below: 0.5,
      every: [0.04, 0.08],
      trickle: 0.5,
    },
    stranded: { act: 'flail', damage: 5 },
    death: { drift: 'sink', despawn: 120 },
    fright: 2.5,
    smallFright: 0.3,
    attack: {
      meaning: 'bite',
      reach: 2,
      damage: 30,
      hitAt: 0.42,
      cooldown: 3,
      scaled: true,
      grab: {
        size: 0.6,
        chance: 0.5,
        mouth: 2,
        drop: 0.6,
        bite: 1.1,
        biteDrop: 0.35,
        fatal: true,
        hold: [8, 12],
        distance: [20, 40],
        speed: 6,
        every: [1.2, 2.2],
        struggle: 0.08,
        cooldown: 60,
      },
    },
    retaliate: { chance: 0.5, below: 0.3, against: ['player'] },
  },
  'whale-shark': {
    driver: 'swim',
    swim: {
      stiff: 0.3,
      wavelength: 1.1,
      head: 0.1,
      amplitude: 0.3,
      stride: 4.5,
      hoverBeat: 0.3,
      maxBeat: 1.2,
      turnCurve: 0.5,
      flop: { delay: 0.1, bounce: 0.4 },
    },
    movement: {
      walkSpeed: 1,
      runSpeed: 3,
      turnRate: 0.35,
      acceleration: 0.8,
      cruiseSpeed: 0.8,
      glide: 4,
      climbSpeed: 0.6,
      pitch: 0.3,
      stamina: { easy: 1.5, sprint: 20, recover: 30 },
      body: { nose: 2.8, tail: 8.6, radius: 1 },
      touch: { gap: 0.3, time: [6, 10] },
      modes: {
        wander: {
          radius: 40,
          wait: [0, 0],
          actions: [],
          circle: true,
          rise: 0.5,
        },
        filter: {
          every: [40, 120],
          length: [30, 60],
          speed: 0.8,
          skim: 0.6,
          roam: 40,
          prey: { 'sardine-school': 1, 'sardine-shoal': 1 },
          radius: 40,
          mouth: 2.7,
          drop: 0.3,
          gulp: 1.2,
          rate: 4,
          meal: 40,
        },
        tow: {
          hold: -3.2,
          drop: -1,
          side: 0.6,
          grip: 1.2,
          skim: 0.6,
          speed: 1.2,
          diveSpeed: 1.8,
          calm: [12, 20],
          dive: [6, 10],
          cooldown: 30,
        },
        inspect: {
          level: [0.1, 0.5],
          rise: 120,
          threshold: 0.3,
          after: 0.2,
          rest: [180, 360],
          radius: 30,
          still: 1.5,
          visit: [15, 25],
          circle: [8, 14],
          speed: 1,
        },
        evade: {
          radius: 6,
          release: 20,
          player: false,
          speed: 2.5,
          spookGroup: false,
        },
      },
    },
    habitat: [
      {
        type: 'water',
        bedMargin: 2.5,
        surfaceMargin: 0.6,
        swim: { from: 'surface', band: [0.6, 10] },
        depth: { from: 6, to: 8 },
        waterTypes: ['ocean'],
        spawnRadius: 250,
        despawnRadius: 300,
        groupSpacing: 400,
      },
    ],
    health: 1500,
    size: [0.6, 1],
    food: 80,
    bleed: {
      effect: 'blood',
      trail: 'blood-trail',
      size: 2,
      below: 0.5,
      every: [0.06, 0.12],
      trickle: 0.5,
    },
    stranded: { act: 'pose', damage: 1 },
    death: { drift: 'sink', despawn: 240 },
    fright: 0.8,
  },
  orca: {
    driver: 'swim',
    swim: {
      stiff: 0,
      wavelength: 1.2,
      head: 0.15,
      vertical: true,
      amplitude: 0.35,
      stride: 5,
      hoverBeat: 0.3,
      hoverShare: 0.4,
      maxBeat: 2.6,
      turnCurve: 0.6,
      burst: { beats: [3, 6], coast: [0.6, 1.2] },
      flop: { delay: 0.08, bounce: 0.6 },
    },
    movement: {
      walkSpeed: 3,
      runSpeed: 13,
      turnRate: 0.9,
      acceleration: 4,
      cruiseSpeed: 2.5,
      glide: 3,
      climbSpeed: 1.5,
      pitch: 0.45,
      space: 1.1,
      body: { nose: 3.6, tail: 5.1, radius: 1.3 },
      stamina: { easy: 4.5, sprint: 6, recover: 8 },
      modes: {
        wander: { radius: 30, wait: [0, 0], actions: [] },
        play: {
          every: [60, 180],
          length: [20, 40],
          fed: 0.4,
          join: 0.6,
          joinRadius: 40,
          follows: {
            player: 1,
            jellyfish: 1,
            'sardine-school': 0.5,
            'mackerel-school': 0.5,
          },
          followRadius: 30,
          speed: 5,
          leash: 30,
          carry: {
            chance: 0.3,
            reach: 2,
            approach: 15,
            mouth: 4.2,
            drop: -0.7,
            nip: 8,
            hold: [20, 35],
            under: [4, 8],
            top: [4, 8],
            depth: [3, 7],
            ride: 0.4,
            speed: 4,
            toss: 0.4,
            struggle: 0.03,
            cooldown: 900,
          },
        },
        inspect: {
          level: [0.3, 1],
          rise: 150,
          threshold: 0.5,
          after: 0.2,
          rest: [240, 420],
          radius: 40,
          still: 2,
          visit: [20, 30],
          circle: [10, 15],
          speed: 3,
          hover: true,
        },
        roam: {
          cruiseSpeed: 3,
          neighbourRadius: 30,
          spacing: 8,
          separation: 2.5,
          alignment: 1.2,
          cohesion: 0.8,
          home: 0.6,
          homeRadius: 20,
          lag: 8,
          follow: true,
          maxSpeed: 3.5,
          rest: true,
        },
        hunt: {
          prey: {
            tuna: 1,
            'great-white-shark': 1,
            'whale-shark': 0.3,
            player: 0.05,
          },
          radius: 30,
          starvingRadius: 120,
          meals: {
            tuna: 0.6,
            'great-white-shark': 2.5,
            'whale-shark': 3,
            player: 0.3,
          },
          digest: 1200,
          eagerness: 0.1,
          release: 100,
          standoff: 20,
          speed: 4,
          runTime: 8,
          runs: 5,
          rest: [30, 60],
          pack: 40,
          lose: { distance: 35, chance: 0.25, forget: 90 },
        },
      },
    },
    lookAt: { radius: 20, yawLimit: 0.5, pitchLimit: 0.35, smoothing: 0.6 },
    habitat: [
      {
        type: 'water',
        bedMargin: 2,
        surfaceMargin: 1,
        swim: { from: 'surface', band: [1, 10] },
        depth: { from: 3.5, to: 4.5 },
        waterTypes: ['ocean'],
        spawnRadius: 250,
        despawnRadius: 300,
        groupSpacing: 600,
      },
    ],
    health: 400,
    size: [0.45, 1.1],
    breath: {
      every: [25, 50],
      breaths: [1, 1],
      gap: [3, 3],
      depth: 0.5,
      blowhole: 1.8,
      spout: 1,
      hold: 60,
    },
    calls: { sound: 'orca-call', every: [20, 60] },
    bleed: {
      effect: 'blood',
      trail: 'blood-trail',
      size: 1.4,
      below: 0.5,
      every: [0.04, 0.08],
      trickle: 0.5,
    },
    stranded: { act: 'pose', damage: 1 },
    death: { drift: 'float', despawn: 180, floatDepth: 0.8 },
    fright: 3,
    attack: {
      meaning: 'bite',
      reach: 4,
      damage: 48,
      hitAt: 0.2,
      cooldown: 3,
    },
    retaliate: { chance: 0.35, below: 0.3, against: ['player'] },
    leap: {
      speed: 10,
      angle: 0.85,
      depth: 5,
      travel: [60, 180],
      steep: { chance: 0.4, angle: 1.35 },
    },
    tailSlap: { slaps: [1, 3], depth: 0.6, every: [60, 150] },
    spyHop: { stand: [3, 5], pitch: 1.35 },
  },
  crow: {
    driver: 'clips',
    movement: {
      walkSpeed: 6,
      runSpeed: 9,
      turnRate: 0.9,
      acceleration: 4,
      cruiseSpeed: 5,
      climbSpeed: 3,
      bank: 0.5,
      modes: {
        wander: { radius: 30, wait: [0, 0], actions: [], circle: true },
      },
    },
    habitat: [{ type: 'air', band: [15, 30], lookAhead: 3 }],
  },
  lioness: {
    driver: 'clips',
    movement: {
      walkSpeed: 0.78,
      runSpeed: 11.5,
      turnRate: 2.5,
      acceleration: 8,
      modes: {
        wander: { radius: 15, wait: [4, 10], actions: [] },
        evade: { radius: 10, release: 18 },
        roam: {
          cruiseSpeed: 0.78,
          neighbourRadius: 12,
          spacing: 3,
          separation: 2.5,
          alignment: 1.2,
          cohesion: 0.8,
          home: 0.6,
          homeRadius: 12,
        },
      },
    },
    lookAt: { radius: 18, yawLimit: 1.4, pitchLimit: 0.6, smoothing: 0.25 },
    habitat: [
      {
        type: 'land',
        slope: { from: 40, to: 35 },
        waterDepth: { from: 0.5, to: 0.4 },
      },
    ],
  },
  trex: {
    driver: 'clips',
    movement: {
      walkSpeed: 6.6,
      runSpeed: 7.5,
      turnRate: 0.8,
      acceleration: 2,
      modes: {
        wander: { radius: 40, wait: [6, 15], actions: [] },
      },
    },
    lookAt: { radius: 80, yawLimit: 1.3, pitchLimit: 1.1, smoothing: 0.5 },
    footIK: { smoothing: 0.15, maxStep: 0.35 },
    habitat: [
      {
        type: 'land',
        slope: { from: 30, to: 25 },
        waterDepth: { from: 2, to: 1.5 },
      },
    ],
  },
};

export function getCreaturePreset(name: string): CreaturePreset {
  const preset = CREATURE_PRESETS[name];
  if (!preset) throw new Error(`Unknown creature preset '${name}'.`);
  return preset;
}
