# Scripting (Rhizome)

A visual scripting system for Rewild. Levels and containers get graphs of nodes joined by links.
The graphs decide what happens, when, and in what order: triggers, quests, doors, cutscenes. The
nodes come from a built-in library, and users can write their own. This page is the working
proposal. Decisions are marked **Decided** as we make them; everything else is open.

> **Where the name comes from.** A _rhizome_ is a root network that spreads underground, joining
> one shoot to the next. Rhizome is the milestone that builds this system.

---

## The short version

- **Graphs decide, routing does.** A graph runs in its own core, which passes triggers and data
  between nodes. `rewild-routing`'s `StateMachine` and `Container` load, mount and update the real
  things. A level hosts its graph: it tells the core what happened and carries out the commands it
  gets back. Graphs retire the parts of the current wiring they replace.
- **Graphs are data, nodes are code.** A graph is JSON stored with its level. Each node type is
  code registered in a library, like `BehaviourManager` does for behaviours. The game interprets
  graphs; it does not compile them.
- **Four kinds of pin.** _Inputs_ and _outputs_ are triggers: they say _when_. _Params_ and
  _results_ are data: they say _with what_. Linking a result to a param passes data between nodes.
- **Links are instant.** Waiting is done by nodes: a _Delay_ node for one pause, a timeline for
  choreography.
- **Containers are simple.** A container holds assets at world positions, loads and places them on
  `Enter`, and cleans them up when removed. It has a graph, holds other containers, and declares the
  inputs, outputs, params and results shown on its node. Each container exists once; every node for it in a
  graph points at that one container.
- **The graph lays itself out.** Authors connect nodes; the editor decides where they go.
- **Time lives in a timeline node.** A cinematic is a node that holds tracks and markers.
- **The runtime is the debugger.** Every trigger passes through one dispatch point, so link
  highlights, breakpoints and a trace come almost for free.
- **The editor owns the graphs; the game only runs them.** The editor is DOM UI.
- **User code runs sandboxed.** Games are shared publicly, so another person's script must never
  run with the player's page, session or account.

---

## Decided

| Decision                                     | Notes                                                                                          |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| The graph editor is DOM UI (`rewild-ui`)     | The browser and editor manage graphs; the game only consumes them                              |
| Inputs / outputs / params / results pins     | See [Pins](#pins)                                                                              |
| Links are instant                            | Waiting is done by nodes. See [Links](#links)                                                  |
| Containers carry graphs and nest             | See [Containers](#containers)                                                                  |
| A container exists once                      | A container node in any graph points at that one container, not a copy                         |
| Container assets are at world positions      | No relative positions. An asset added to another container is a copy                           |
| A second `Enter` reaches the graph           | Assets are placed once; the graph runs its `Enter` again                                       |
| Scripts are prefabs of logic                 | See [Reusing logic](#reusing-logic)                                                            |
| Asset access follows the container tree      | See [Which assets a graph can reach](#which-assets-a-graph-can-reach)                          |
| Graphs lay themselves out                    | Free drag-and-drop graphs become wired messes. See [Layout](#layout)                           |
| Scripting replaces existing routing concepts | Which ones is decided later. See [What it retires](#what-it-retires)                           |
| Play runs in the editor viewport             | See [Play in the editor](#play-in-the-editor)                                                  |
| User code is in the first version            | Not in the first tickets. See [Running scripts](#running-scripts-interpreted-compiled-or-rust) |
| In multiplayer, the server runs graphs       | Assumed for now. See [Multiplayer](#multiplayer)                                               |

---

## What exists today

| Piece         | Where                                     | What it gives scripting                                           |
| ------------- | ----------------------------------------- | ----------------------------------------------------------------- |
| Node / Pin    | `rewild-routing/lib/Node.ts`, `Pin.ts`    | Named trigger pins and an init / mount / update / unmount life    |
| Link          | `rewild-routing/lib/Link.ts`              | A connection from a source pin to a destination pin               |
| StateMachine  | `rewild-routing/lib/StateMachine.ts`      | Active nodes, `sendSignal`, the per-frame loop                    |
| Level         | `src/core/routing/InGameLevel.ts`         | Hosts the graphs of the level and its containers, and places and removes containers as they ask |
| Behaviours    | `src/core/routing/BehaviourManager.ts`    | A registry of named factories, with `serialize` / `restore`       |
| Trigger volume | `src/core/routing/TriggerVolumeAsset.ts` | A sphere placed in a container that tells the graph when the player enters or leaves |
| Asset actions | `src/core/routing/actions.ts`             | Asset types declare actions (`unlock`, `lock`, `toggle`)          |
| `startEvent`  | `ILevel` in `models.d.ts`                 | A field reserved for a level's entry event, unused today          |

---

## Pins

**Decided.** A node has four kinds of pin:

| Pin    | Kind    | Direction | What it does                                                                             |
| ------ | ------- | --------- | ---------------------------------------------------------------------------------------- |
| Input  | Trigger | In        | A trigger arriving calls the node's `onEnter` with the input it came in by               |
| Output | Trigger | Out       | The node fires it when it exits, or at any point it chooses                              |
| Param  | Data    | In        | A value the node reads. Edited in the editor when unlinked, read from a link when linked |
| Result | Data    | Out       | A value the node produces. Linked to params on other nodes                               |

**Naming.** **Decided.** _Pin_ is the umbrella word for the four kinds, in the code and the editor.
_Portal_ means only the in-world doorway between levels (`PortalAsset`).

A node definition:

```ts
const MoveTo: NodeDefinition = {
  id: 'rewild.move-to',
  version: 1,
  category: 'Actions',
  description: 'Moves an asset to a point over a duration.',
  inputs: ['start', 'cancel'],
  outputs: ['finished', 'cancelled'],
  params: {
    target: { type: 'asset' },
    to: { type: 'vec3' },
    seconds: { type: 'number', default: 2, min: 0 },
    easing: {
      type: 'enum',
      values: ['linear', 'ease-in-out'],
      default: 'ease-in-out',
    },
  },
  results: {
    progress: { type: 'number' },
  },
};
```

- **Types.** `bool`, `number`, `vec3`, `quat`, `string`, `enum`, `asset`, `level`, `container`,
  `sound`, `list<T>`. Asset references are ids, as `doAssetAction` already uses. A result links only
  to a param of the same type, or one with a defined conversion.
- **When data moves.** A node reads its params in `onEnter`. A linked param reads the upstream
  node's result as it stands at that moment. Nothing is copied when a result changes. A _pure_ node
  (maths, compare, distance) has params and results but no triggers, and is evaluated when read.
- **Long-running nodes** such as _Move To_ or _Play Animation_ stay active between `onEnter` and
  firing their output, using the mount / update / unmount life that containers already have. A node
  that is not running does not update.
- **State is plain data.** A node's state serializes like a behaviour's `BehaviourState`, so a save
  game can restore a graph mid-cutscene. A save holds each node's state, its results and whether it
  is running. Saved nodes that no longer match the graph are skipped and reported.
- **Versioned.** Saved graphs record each node's `definitionId` and `version`, and a definition ships
  migrations for its old versions, covering params, links and saved state. Graphs sync between
  devices, so old graphs will meet new code.
- **Unknown nodes are left out.** A level whose graph has a node the game no longer has, or has in
  another version, still loads. The node and its links are skipped with a warning, and stay in the
  saved graph.
- **Defaults.** A param with no value and no link reads its default, and so does a param linked to a
  node that has never run, which reads the result's default. A pin that declares no default uses the
  empty value of its type: `0`, `false`, an empty list, or nothing for a reference.
- **Limits.** A number read from a link is clamped to the param's `min` and `max`.

### Fan-out order

**Decided.** An output linked to several inputs fires them in the order the graph lists its links.
New links go at the end. With a computed layout, the order cannot be "top to bottom on screen", so
each link shows its number in the editor, and the Properties panel can move a link up or down.

Everything a link sets off finishes before the next link fires.

---

## Links

A link joins an output to an input, or a result to a param.

**Decided: links are instant and hold no state.** A trigger crosses a link in the same step it is
fired. Anything that waits is a node.

Why not delays on links:

- **One way to say time.** A graph has no time axis: its columns are order, not seconds. A timeline
  has a time axis: position is seconds. A delay on a link is a third, hidden kind of time that
  belongs to neither, and it reads wrongly in both. In a timeline, a delayed link would make an event
  happen later than where it is drawn.
- **A delay needs controls a link cannot have.** A pause often has to be cancelled (the player left
  the trigger), restarted, or read (seconds left, for a countdown). A _Delay_ node has `start`,
  `cancel` and `restart` inputs, `finished` and `cancelled` outputs, and a `remaining` result. On a
  link, there is nowhere to put them.
- **Links stay simple data.** All state lives in nodes, so a save game, the debugger and an LLM only
  ever deal with node state. A link is `from` and `to`, nothing more. Its order is its place in the
  graph's list of links.
- **Breakpoints stay exact.** A breakpoint on an instant link fires at the moment the trigger was
  fired, so the trace reads in order.

The cases a delay would cover, and what covers them instead:

| Case                                         | Covered by                                        |
| -------------------------------------------- | ------------------------------------------------- |
| "Two seconds later, play the sound"          | A _Delay_ node                                    |
| Several timed steps                          | A timeline                                        |
| Let the world settle a frame (after a spawn) | A _Next Frame_ node                               |
| Several things in a set order                | A _Sequence_ node, or the link order on a fan-out |

**A loop needs a node that waits.** Links are instant, so a loop without one never ends. The core
stops a graph that sets off more than 1000 triggers in one step, and reports the node it stopped at.

**Delays are in seconds, on the game clock.** A frame count runs at different speeds on a 60 Hz
monitor and a 90 or 120 Hz headset. _Next Frame_ is the one frame-based node, and it only means
"after this frame", never a count.

---

## Containers

**Decided.** Containers are the unit of scripting.

- A container has a graph. Its graph can hold other containers, which appear as nodes.
- A container declares its own inputs, outputs, params and results. They appear as pins on its node
  wherever it is placed. Inside its own graph, they appear on two boundary nodes: _Start_ shows its
  inputs and params, _End_ its outputs and results. A graph has one of each, and they cannot be
  removed. `Enter` and `Exit` are the default input and output, and every container has them.
- **Triggers and data cross at once.** A trigger goes into a container and out of it in the same
  step. A param or result is read through the container as it stands at that moment. When several
  nodes stand for one container, its params are read from the node that triggered it last, and its
  outputs fire on all of them.
- **Assets.** Every asset in a container is available to the scripts inside it.
- A container cannot contain itself, directly or through others. The editor refuses such a link.

The **project** and **level** keep their own graphs, as the scope table below shows. A level graph
is the top container of that level.

### What a container does

**Decided.** A container stays simple:

- **It holds assets at world positions.** What you see in the editor is where they are in the game.
- **The first `Enter`** loads its assets and places them in the world. This is today's
  `Container.mount`. Entering it again while it is running does not load or place them again,
  but the trigger still reaches its graph's `Enter`. A container can be entered on purpose to
  replay its logic (a cinematic from the start), and its graph decides what a repeat means. After
  it exits and is removed, the next `Enter` is a first one again, and its graph starts fresh.
- **Its other inputs** do nothing until it has been entered.
- **Its assets are in the world before its graph runs**, so the graph can act on them at once.
- **When it exits** it stops everything still running inside it, child containers included, and
  cleans up its assets as `Container.unMount` and `dispose` do today.
- **An asset added to a second container is a copy**, with its own id. Assets are never shared
  between containers.
- **A container exists once.** A container node in a graph points at the container itself. If two
  graphs hold a node for the same container, both trigger and read the one container.

**A cinematic is a container.** Place the actors, camera marks and props at world positions, add a
timeline to its graph, link `Enter` to the timeline and the timeline's end to `Exit`. Entering the
container loads the scene and plays it; leaving cleans it up.

### Reusing logic

**Decided.** Because each container exists once, a container is not the way to reuse a piece of
logic in many places. That is the job of a **script**: a prefab of logic. It is a graph with a
signature and no assets of its own. Its inputs, outputs, params and results show on its node like
any other, and it acts on assets passed in as params.

- **Scripts go inside scripts**, and inside containers. Each use is a reference: editing the script
  changes every use. A script cannot contain itself, directly or through others.
- **Each use runs on its own.** Two uses of a script are two instances, each with its own state.
- **A script lives as long as the graph it is used in**, so it stops when its container exits.

A _Locked Door_ script takes a `door` asset and a `key` item as params. Any container can use it on
any door it holds. Scripts are shared at the project level, so every level can use them. The
library's built-in nodes and users' code nodes are scripts too, from the outside.

### Which assets a graph can reach

**Decided: access follows the container tree.** A graph can reach only assets that are sure to
outlive it:

| From a container's graph    | Reach                                                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Its own assets              | Directly                                                                                                                       |
| Its ancestors' assets       | Directly. An ancestor is always running while its children are                                                                 |
| Its children's assets       | No. A child can exit first. It exposes what it wants as results, which read empty once it exits                                |
| Siblings and other branches | No. Send a trigger to a common ancestor, which triggers the other container's input, and that container acts on its own assets |
| From a script               | Only the assets passed in as params                                                                                            |

Because a container stops everything inside it when it exits, nothing can be left holding one of
its assets after cleanup. There is no need to track who else is using an asset.

A container's ancestors are found from the graphs that hold a node for it. If several do, it reaches
only the containers that all of them are sure of (`src/core/graph/containerTree.ts`). So a container
nested in another reaches its parent's assets once the level's graph no longer holds it too.

The level holds no assets of its own, so its graph starts containers and joins them together. A
trigger volume or an asset action belongs in the graph of the container that holds the asset. The
editor offers only assets in reach, and marks a node that names one out of reach. In the game, an
action out of reach does nothing and warns.

---

## Layout

**Decided.** The editor lays the graph out. Authors connect nodes and set params; they do not
position nodes.

Proposal:

- **Layered, left to right, by trigger flow.** Each node sits in a column by its distance from the
  graph's inputs. Within a column, the order is chosen to cross as few links as possible.
- **Every link is a wire from pin to pin.** **Decided.** Trigger wires are solid. Data wires are
  dashed and in another colour, so the flow still reads first. Both count when columns are chosen.
- **Loops are return wires.** **Decided.** A trigger back to an earlier node is drawn as a wire
  routed below the graph, so it never crosses the main flow.
- **Ghost references, if return wires get messy.** For later. Instead of a wire, the output ends in
  a small ghost of the target node beside it (`↩ Open Door ▸ start`). Hovering the ghost highlights
  the real node; clicking it jumps there. The target shows a matching mark on its input, listing
  what reaches it from afar. This suits long links as well as loops.
- **Containers fold.** A container node shows only its pins; opening it shows its own graph. Most
  graphs stay small because of this.
- **The layout is not saved.** It is computed from the graph each time. The file holds only nodes,
  params and links, which also makes it smaller and easier for an LLM to read and write.
- **Engine.** A layered layout for graphs of tens of nodes is a few hundred lines to write.
  [ELK](https://eclipse.dev/elk/) (`elkjs`) does it well with port support, but is a large dependency.
  We wrote our own, and reach for ELK only if it is not good enough.

---

## Time and cinematics

**Proposal: time lives in a Timeline node, not across the whole graph.**

A graph answers _what happens next_. A timeline answers _what is happening at second 4.2_. Mixing
them on one canvas makes both harder to read. So:

- A **Timeline** is a long-running node. Its editor is a track view: camera path and cuts, asset
  transforms, animation clips, sounds, atmosphere knobs (time of day, fog, weather), fades and
  letterbox, subtitles.
- **Markers** on the timeline are outputs. A marker at 3.0 s named `door-opens` appears as a pin on
  the node, so the graph can react ("unlock the portal when the door opens").
- **Tracks are a function of time.** Scrubbing in the editor evaluates tracks at any time, forwards
  or backwards. Markers fire only during play, since graph logic cannot run in reverse.
- The timeline runs on the game `Clock`, so pausing, slow motion and breakpoints stop it too.
- **Timeline params** bind tracks to assets at run time, so one timeline can be reused with
  different actors.

A _Delay_ node covers a single pause ("open the door, two seconds later play the sound"). The
timeline is for anything with more than a few timed steps.

**A timeline can start graphs.** A _Trigger_ track holds markers. Each marker is an output, so
anything in the graph can start at a point in the timeline, including a container. Time is then read
in one place: the timeline says _when_, the graph says _what follows_. Logic started this way runs
forwards only, like any marker.

### Placing things from a timeline

**Proposal, to try when the timeline is built: a timeline places assets its container already
holds.** A _Presence_ track has a clip
per asset. The asset is in the world while its clip runs and absent outside it.

- **The asset belongs to the container**, at its world position like any other. It is placed where
  the author put it in the editor, so there is still one way to position things.
- **It is loaded on the container's first `Enter`**, with the rest, but kept out of the world until
  its clip starts. Nothing loads mid-cinematic, so there is no hitch when it appears.
- **Presence is a function of time**, like any track, so scrubbing shows and hides it correctly in
  both directions.
- **Transform tracks move it** from that position once it is in the world.
- **At the end of the timeline**, each clip either holds (the asset stays where it ended) or
  restores (the asset returns to how it was before the timeline). Hold is the default, so a
  cinematic can leave the world changed: the bridge has fallen.
- **It is cleaned up with its container**, so the tree rule for access still holds.

**Spawning from a template** (a flock of twenty birds at a mark, none of them placed by hand) is a
second kind of clip, for later. Its instances belong to the timeline and are removed when the
container exits.

---

## Visual debugging

All triggers go through the core's `GraphRunner.dispatch`, so one hook instruments everything:

- **Live view.** A link flashes when a trigger crosses it. A running node glows and shows its
  progress, so a _Delay_ shows its countdown. Hovering a param shows the value it last read.
  The runner counts the triggers that cross each link and keeps what each param last read.
  `GraphRunner.inspect` gives that for one graph as plain JSON, and `src/ui/stores/LiveGraphStore.ts`
  asks for the open graph ten times a second while the level runs in the editor. A node type shows
  progress by giving its elapsed and total seconds (`progress` in `NodeImplementation`).
- **Breakpoints** on a node (before `onEnter`) or on a link (when a trigger crosses). Breaking
  pauses the game clock and the state machine loop, not the JavaScript debugger, so the world
  freezes and stays inspectable.
- **Step** to the next trigger, then resume.
- **Trace.** A ring buffer of recent triggers (time, link, node) in pre-allocated typed arrays, so
  tracing allocates nothing per frame. A trace panel lists them and clicking one selects the link.
- **Watches** on variables and results.
- The debugger talks to the runtime through messages, so it can later attach to a game running on
  another device, such as a headset.

### Play in the editor

**Decided.** Play runs the open level in the editor viewport, with the panels still beside it.

- **The game has its own renderer**, drawn over the editor's viewport, which pauses. The game never
  touches the editor's scene, so Stop only has to remove the game.
- **Play saves first.** The game loads the saved level, so an edit made while it runs shows on the
  next Play.
- **Keys go to one side at a time.** Escape frees the mouse for the panels. Keys typed into a panel
  do not reach the game, and a click on the game takes the mouse and keys back.
- **The terrain tools and deleting levels are off** while the game runs, since it may be reading a
  level's files. Opening another level stops it.

---

## Graphs, code, or both

**Proposal: both, with a clear split, and no round-tripping.**

- **Graphs orchestrate.** Which objects, which order, what waits for what. These are the parts
  designers change most and the parts that benefit from being seen.
- **Code computes.** An algorithm (a puzzle check, a custom AI rule) is a code node with the same
  four kinds of pin, and it sits in a graph like any other node.
- We do **not** generate editable code from graphs or graphs from code. Two-way sync is costly and
  brittle. A graph is always a graph; a code node is always code.

---

## Running scripts: interpreted, compiled or Rust

**Proposal: interpret graphs in TypeScript. Keep the graph format engine-neutral.**

- A graph runs at _event_ rate, not per pixel or per vertex. A trigger hop is a few array reads.
  The heavy work sits inside nodes, which are ordinary compiled code. Compiling the graph itself buys
  nothing measurable until a graph runs every frame for thousands of objects, and that case should be
  a built-in node instead.
- **Porting.** Whether a headset build stays on the web stack or goes native is unknown until there
  is hardware to test on. So the graph JSON stays the portable part: a native runtime could read the
  same files, with the node library rewritten behind the same definitions. Node definitions are
  therefore plain JSON schemas, never TypeScript-only types.
- **Our nodes** are TypeScript in the bundle, like behaviours are now.
- **User nodes** are in the first version, after the graph, editor and library tickets. They are the
  hard part, because games are shared and played by others. Options:

| Option                   | Sandbox                                                   | Ports to native             | Authoring                | Speed             |
| ------------------------ | --------------------------------------------------------- | --------------------------- | ------------------------ | ----------------- |
| Plain JS in the page     | None: can read the session and call the API as the player | No                          | Easiest                  | Fastest           |
| JS in a Web Worker       | Partial: no DOM, but still has network                    | No                          | Easy, async only         | Fast              |
| QuickJS compiled to WASM | Full: sees only what we hand it                           | Yes: QuickJS embeds in Rust | JS / TS (types stripped) | Interpreter speed |
| Luau                     | Full, built for user content                              | Yes                         | A new language for users | Good              |
| User-compiled WASM       | Full                                                      | Yes (wasmtime)              | Hard: needs a toolchain  | Fastest sandboxed |

**Decided: a user node is a WASM file.** The game hands it a fixed set of host functions (read a
param, set a result, fire an output, act on an asset) and nothing else. The module cannot reach the
page, the network or the session. The same files run in a native build under wasmtime, and on the
server.

- **A WASM file is a project asset**, uploaded and synced like the project's other files. Its node
  definition (pins, description, version) is stored beside it.
- **It is checked when it is added.** Its imports must all be host functions, and it must export
  what its definition says.
- **It has limits.** WASM on the browser's main thread cannot be stopped from outside, so a script
  stuck in a loop would freeze the game. The module is metered when it is added: a counter is
  written into its loops, and the call stops with an error once a budget is spent. Memory has a cap
  as well.

**How authors make the file is decided later.** The first way is the simplest: compile it
elsewhere and upload it. Ways to write it in the editor can follow. QuickJS is itself compiled to
WASM, so it is one more module on the same host functions, not a different sandbox:

| Author writes  | Becomes                                    | Notes                                                                                                                                          |
| -------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| A `.wasm` file | Itself                                     | Any language (Rust, C, Zig). Fastest. Needs the author's own toolchain                                                                         |
| AssemblyScript | WASM, compiled in the editor               | TypeScript-like syntax with `i32` / `f32` types, as `rewild-routing` already uses. Not full TypeScript: no `any`, few unions, limited closures |
| TypeScript     | Runs in the QuickJS module, types stripped | Full TypeScript. Interpreter speed. Easiest for users and for Claude                                                                           |

All three run on the server, since they are all WASM. Speed favours AssemblyScript; ease favours
QuickJS.

### Core and host

The runtime has two halves, kept apart from the first line of code:

- **The core** runs graphs: triggers, links in order, param reads, node state, _Delay_ and the
  other timing nodes, save and restore, breakpoints and the trace. It knows nothing about the game.
- **The host** is the game. It implements the nodes that touch the world (move an asset, play a
  sound, unlock a portal) and tells the core what happened (the player entered a trigger volume).

They talk through a narrow interface:

- **Each frame, the host calls the core once** with the time step and the events since the last
  frame, and gets back a buffer of commands (`asset 12: unlock`, `sound: thunder-near`). This is the
  rule the Rust code already follows: one call does a whole job, never one call per trigger.
- **Commands are plain data**, so the same buffer can be run by the game, recorded by the
  debugger, or sent over the network.

This shape is what keeps Rust open without starting there:

| Host                | What it runs                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| The browser game    | The core in TypeScript now; in Rust compiled to WASM later, in the module the game already loads |
| A native build      | The same Rust core, natively                                                                     |
| The server          | Logic commands only. A Rust core runs in a small Rust service or as WASM inside the JVM          |
| Multiplayer clients | No graph at all: they run the presentation commands the server sends them                        |

The last row is why the split matters most. The server's command buffer _is_ the multiplayer
message stream: logic commands change the world on the server, and presentation commands (camera,
fade, sound) go to each player.

The core is written in TypeScript.

---

## Multiplayer

**Assumed: the server runs graphs.** There is no multiplayer today, so this only shapes choices
that would be hard to undo later:

- **Nodes say where they run.** Logic (branch, variables, unlock, travel, spawn) is the server's.
  Presentation (camera cuts, fades, subtitles, sounds, timelines' cosmetic tracks) is each player's.
  A node definition records which it is, so a graph can later be split between server and clients
  without being rewritten.
- **The server is Ktor, in Kotlin.** It cannot run the TypeScript core. It runs the Rust core,
  in a small Rust service beside it or as WASM inside the JVM. See [Core and host](#core-and-host).
- **Triggers from players are requests.** A player touching a trigger volume asks the server to
  fire it; the server decides. Single player is the same with the server and the player on one
  machine.

---

## The library

The library is what makes the system usable on day one. Built-in nodes, by category:

| Category  | Nodes                                                                                                                                    |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Events    | Level start, level ready, container enter / exit, trigger volume enter / exit, player near, interact, key press, item picked up, creature died, timer |
| Flow      | Sequence, branch, switch, gate, once, do N times, random, all-of (join), any-of, delay, next frame                                       |
| Actions   | Asset actions, travel to level, play sound, spawn creature, play animation, move to, show message, give item                             |
| World     | Set weather, set time of day, set atmosphere knob, set lighting                                                                          |
| Cinematic | Timeline, camera cut, fade, letterbox, subtitle, lock player input                                                                       |
| Data      | Maths, compare, vectors, distance, get player, get asset, variables (graph / level / project)                                            |

Built so far: level start, level ready, container, trigger volume, branch, sequence, delay, next frame, travel to
level, message user and the asset actions.

- The flow nodes touch nothing in the game, so they are part of the core
  (`rewild-routing/lib/graph/flowNodes.ts`). The rest are in `src/core/graph/gameNodes.ts`.
- _Level start_ fires on the first frame, while the terrain is still loading. Containers are entered
  then, since the player start is in one and decides which terrain loads. A container's `Enter` is
  that early too.
- _Level ready_ fires once the ground under the player has loaded and they can move. It works in any
  graph. In a container entered after that, it fires just after the container is entered.
- One _Trigger volume_ node covers both events: outputs `entered` and `exited`, and an `inside` result
  that a _Branch_ can read.
- A node's outputs are fixed by its definition, so a _Sequence_ has four. Chain them for more.
- _Message User_ shows a title, text and picture in a dialog (`openModal`), keeps them in the personal
  assistant (`addToAssistant`), or both. `exit` fires when the dialog closes, or at once without one.
  Dialogs show one at a time, each waiting for other messages and menus to close. The node runs until
  all its dialogs have closed.
- _Next Frame_ and _Delay_ hold one wait at a time. Starting one again while it waits does nothing.

**Asset actions become nodes automatically.** The `assetActions` table in `actions.ts` lists what
each asset type can do. The library reads it and makes a node per action, such as
`rewild.portal.unlock`, so a new asset type with actions appears in the graph editor with no extra
work.

---

## Where scripts live

| Scope     | Runs while               | Typical use                                                                                                                |
| --------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Project   | The game is running      | Story progress across levels, global variables                                                                             |
| Level     | The level is loaded      | The top container: which containers start, the level's events                                                              |
| Container | The container is mounted | Logic for the content in it; unloads with it                                                                               |
| Asset     | The asset is mounted     | Stays a behaviour. Graph behaviours come later, if at all, since a graph per creature times a thousand creatures is costly |

The level's graph is stored in the level record as `graph`, next to `sceneGraph`. A container's is
stored on the container, as its `graph`. Both sync with the level. A graph's pins are its `signature`.

Adding a container in the editor adds its node to the level's graph, linked from the level's start.
Deleting the container removes its nodes from every graph. Every other change is the author's: to
nest a container, add a _Container_ node to the outer one's graph and remove its node from the
level's.

---

## The graph panel

The _Graph_ panel sits under the viewport and edits the graphs of the open level.

- **Open a container.** The folder button on a container's node opens its graph. So does _Open_ in
  the Properties panel, for a container selected in the scene graph. The path at the top left leads
  back.
- **Declare pins.** Select _Start_ or _End_ in a container's graph to add, rename and remove its pins
  in the Properties panel. Links and values follow a renamed pin in every graph. Those that no longer
  fit a removed or retyped pin are dropped.

- **Look around.** Drag the background, or anything with the middle button, to pan. The wheel zooms at
  the mouse. _Fit_, or the F key, shows the whole graph.
- **Events.** A node that starts a chain (category _Events_) has a green title with a lightning icon.
- **Add.** Shift+A opens a dialog to search the library and pick a node. The new node goes after the
  selected one: it is linked from that node's first output, and takes over the links that output had.
  With a wire selected it goes in the middle of that wire. It is then selected, so Shift+A again
  carries on from it.
- **Add at an end.** A plus follows each node whose outputs are all unlinked, and opens the same
  dialog. So does dragging from a pin to the background, which adds a branch and moves no links.
- **Link.** Drag from one pin to another, or press one and then the other. The pins that can take the
  link are outlined and the rest are dimmed. A param holds one link, so a new one replaces it.
- **Edit.** The Properties panel shows the selected node: its params, and each output's links in the
  order they fire, with controls to move or remove them. A param that names an asset offers only
  assets of the type its definition asks for (`assetType`).
- **Remove.** The Delete key removes the selected wire, or the selected node and its links.

Edits are saved with the level. The pure edits are in `rewild-routing/lib/graph/editGraph.ts`, and
`src/ui/stores/GraphStore.ts` applies them to the open level.
The layout is `src/ui/utils/layoutGraph.ts`: groups of nodes that are not linked to each other are
stacked, and unlinked nodes go in rows below them. An output with several links shows each one's number
on its wire.

---

## What it retires

**Decided** that scripting replaces parts of what exists. Which parts is decided later, as the
work reaches each one. Candidates:

| Today                                           | Becomes                                                  |
| ----------------------------------------------- | -------------------------------------------------------- |
| `Level.addChild` auto-wiring                    | Links in the level graph, created for a new level        |
| `ILevel.startEvent` (unused)                    | Removed; the level graph's start is the entry point      |
| `ActionSelect` property and asset-action wiring | Action nodes generated from `assetActions`               |
| `PortalTrigger` travelling to `targetLevel`     | A _player touched_ output and a _Travel to level_ node   |
| Small behaviours such as `Spin`                 | Nodes, where they are triggered rather than always on    |

`Level.addChild` links nothing. A link from the level's start to a container's `Enter` is what starts
it with the level. A level without a graph gets one on load that starts all its containers. A container without one gets
an empty graph, so it stays in the world once entered.

---

## Claude in the editor (later)

The system should be easy for an LLM to drive from the start, even though the integration comes
later:

- **Node definitions double as tool definitions.** Each has an id, a description and typed pins,
  which is what an LLM needs to choose and wire nodes.
- **The graph format is compact and stable**, with no layout in it.
- **Validation errors are structured** (node, pin, reason), so the model can fix its own mistakes.
- **The debug trace is feedback.** "Run it and tell me why the door didn't open" becomes a loop
  over the trace.
- Bring your own key: the API key stays on the device and is never synced to the server.

---

## Open questions

1. Timeline placement: _Presence_ tracks over the container's own assets? Tried when the timeline
   is built. (See [Time and cinematics](#time-and-cinematics).)
2. How authors make user WASM files: uploaded only, or also written in the editor (AssemblyScript,
   QuickJS)?
3. Which of the candidates in [What it retires](#what-it-retires) go. Decided as the work reaches
   each one.

---

## First slice (suggested)

- [x] 1. Play in the editor: run the level in the editor viewport and return to the editor on Stop.
- [x] 2. Graph data model and runtime over `rewild-routing`: the four pin kinds, state serialization and
      versioned node definitions. Unit tested, no UI.
- [x] 3. Level graphs, with existing levels migrated so they behave the same.
- [x] 4. A small library: level start, trigger volume, branch, sequence, delay, asset actions, travel.
- [x] 5. The graph editor panel with computed layout: add, link, edit params.
- [ ] 6. Live view and the trace, then breakpoints. The live view is built.
- [x] 7. Container signatures and nesting.
- [ ] 8. Scripts (graphs with a signature and no assets).
- [ ] 9. The timeline.
- [ ] 10. User nodes: uploaded WASM files, checked, metered and run on the host functions.
- [ ] 11. Claude, later.
