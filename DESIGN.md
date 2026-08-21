# Layers — design concept

A conversational workspace whose interface grows to fit the work.

The spine is a chat. As you work, the agent spawns **panels** — a 3D view, a
spreadsheet, a chart, a diff, a map — that it *writes on demand*. Panels are not
configurations of prebuilt widgets; they are real modules on disk, in your
project, each with its own development transcript. You refine a panel by talking
to it, the same way you refine the work itself.

> You work your project as much as you work the tools that help you manage it.

---

## 1. The core inversion

Most "adaptive UI" work is **arrangement**: an AI reshuffles components a human
wrote in advance. The ceiling is low — you can only ever get recombinations of
what was anticipated.

Layers does **generation**. The panel set is open-ended because panels are
authored at need. The interesting consequence is that the app's UI becomes a
*project artifact*: it lives beside the code it's about, evolves with it, and is
versioned with it.

This normally raises an alarm — LLM-authored UI at runtime is a classic way to
build something that demos once and never works again. The design defuses it not
by restricting what panels can do, but by **where generated code lives**:

| Trap | Why Layers avoids it |
|---|---|
| Ephemeral `eval` in the render loop | Panels are files. Readable, diffable, git-versioned. |
| A bad generation bricks the app | Panels are isolated; a thrower dies alone (§4). |
| "Why does it look like this?" | The panel's transcript answers it (§6). |
| Regression with no way back | Every panel version is retained; revert is one action (§6). |
| Re-solving the same panel forever | Panel stdlib + forkable library (§5, §8). |

## 2. The layers

The name earns itself — these are genuinely stacked, each depending only on the
one below.

| Layer | Responsibility | Authored by |
|---|---|---|
| **Project** | On-disk truth: conversation, panels, layouts, state | Persisted |
| **Agent** | Provider-agnostic sessions; the conversation agent + per-panel builders | You |
| **Library** | Panel templates, lineage, stdlib primitives | Mixed |
| **Layout** | Arrangement, pinning, user overrides, stability budget | You |
| **Panel runtime** | Mount, isolate, message-route, bind, supervise, error-contain | You |
| **Contract** | The declared edge of a panel: inputs, outputs, actions, MCP, capabilities | You |
| **Shell** | The chat spine, focus model, command surface | You |

Everything above the contract is fixed and hand-written. Everything *inside* a
panel is unbounded and agent-written. The contract is the membrane.

## 3. The panel contract — the load-bearing decision

This is the single most consequential choice in the system. Too narrow and
panels can't do 3D or spreadsheets. Too loose and nothing composes, layout is
impossible, and isolation leaks.

**The resolution: the contract governs a panel's *edges*, never its interior.**
Inside, do anything — WebGL, canvas, WASM, a virtualized grid. At the boundary,
declare everything.

### What a panel is, concretely

A directory, whose `panel.jsx` default-exports a **React component**:

```
.layers/panels/revenue-grid/
  manifest.json      # the declared edge — inputs, outputs, actions, mcp, layout
  panel.jsx          # default-exports a React component
  transcript.jsonl   # this panel's builder conversation (§6)
  state.json         # panel-local persisted state (machine-local)
  versions/          # every accepted generation (§6)
```

React, specifically, for three reasons that outweigh the build step it implies:
the stdlib (§5) becomes one component library shared by shell and panels; a
declarative panel is a fraction of the code an imperative one would be, so
there is less to generate and less to get wrong; and models write React far
better than they write DOM manipulation against a bespoke API. Transforming a
single file with esbuild is ~1–5ms — invisible beside an agent round-trip.

The `PanelHost` interface below is the **transport**. What a panel author — human
or agent — actually writes against is a small set of hooks over it:

```jsx
import { useInput, useOutput, useAction, usePanelState } from '@layers/panel'
import { Grid } from '@layers/grid'

export default function RevenueGrid() {
  const rows = useInput('rows')                              // reactive, declared in manifest
  const publish = useOutput('selection')                     // agent-readable *and* bindable (§13)
  const [grouping, setGrouping] = usePanelState('grouping', 'region')  // survives reload
  useAction('set_grouping', ({ field }) => setGrouping(field))         // control *and* MCP tool
  return <Grid rows={rows} groupBy={grouping} onSelect={publish} />
}
```

That is the whole authoring surface. Everything else — isolation, capability
gating, layout, reload, MCP exposure — is the host's job, not the panel's.

```jsonc
// panels/revenue-grid/manifest.json
{
  "id": "revenue-grid",
  "title": "Revenue grid",
  "icon": "table",           // how it is found again once closed — §7
  "contract": 1,
  "entry": "panel.js",

  "inputs":  [{ "name": "rows", "type": "table", "required": true }],

  // One declaration, two projections: an agent-readable resource and a bindable
  // source for another panel's input (§13).
  "outputs": [
    { "name": "selection", "type": "row-ids",
      "description": "Rows the user has selected" },

    { "name": "visible_rows", "type": "table",
      "description": "Rows currently rendered",
      "trust": "untrusted",     // travels across bindings — see §13
      "rate": "high" }          // host coalesces; never one message per frame
  ],

  // One declaration, two projections: a rendered control and an agent-callable tool.
  "actions": [
    { "name": "set_grouping",
      "title": "Group by",
      "args": { "field": { "type": "string", "enum": ["region", "quarter", "rep"] } },
      "control": { "as": "select", "slot": "toolbar" } },

    { "name": "export_csv",
      "title": "Export CSV",
      "args": {},
      "control": { "as": "button", "slot": "menu" } },

    { "name": "recompute_totals",
      "title": "Recompute",
      "args": { "precision": { "type": "integer", "default": 2 } },
      "control": false }         // agent-only: callable, but no button
  ],

  // Inbound only: the MCP servers this panel may reach.
  "mcp": { "consumes": ["postgres.readonly"] },

  "capabilities": ["read:dataset", "persist:local"],
  "stdlib": ["grid", "format"],

  // "server": { ... }   // optional backend half, separately permissioned — §4

  "layout": { "minW": 480, "minH": 320, "aspect": "flexible", "slot": "main" }
}
```

### Actions: controls and tools are one declaration

An action projects two ways by default — the shell renders it as a control, and
the workspace MCP server (§10) exposes it as a tool. Either projection can be
switched off: `"control": false` for agent-only operations, `"agent": false` for
affordances that shouldn't be automated. Both hit the same handler, the same
argument schema, the same validation.

This is worth more than the tidiness suggests:

- **Parity by construction.** The two surfaces cannot drift, because there is
  only one surface. No class of "things the UI can do that the agent can't."
- **The agent can demonstrate.** "Set that up for me" becomes visible — you
  watch the controls move rather than reading a description of what changed.
- **Everything is replayable.** Every interaction, human or agent, is a named
  call with typed arguments — so it logs, undoes, and reproduces.
- **Panels look like each other.** The shell renders declared controls in
  consistent chrome instead of each generated panel inventing its own buttons.
  Same argument as the stdlib (§5), applied to affordances.

### MCP: the inbound grant

`mcp.consumes` declares the MCP servers a panel may reach — its live data
sources. This is a grant, gated exactly like `capabilities`: a panel cannot
reach a server it didn't declare, and widening the list is a reviewable change
rather than silent scope creep.

There is no `mcp.resources` list, and there used to be. The outbound direction
is `outputs`, which the host projects *as* MCP resources — one declaration
rather than two vocabularies for the same values. §13 is the argument.

What it buys, either way: the agent's model of your workspace is accurate.
"What's in the grid right now?" is answered by reading a resource rather than
screenshotting and squinting. `trust: "untrusted"` marks values whose content
originates outside the project — see §10 for why that flag is load-bearing, and
§13 for how it travels.

And the host API a panel is handed — small on purpose:

```ts
interface PanelHost {
  ready(): void
  getInput<T>(name: string): Promise<T>
  onInput<T>(name: string, cb: (v: T) => void): Unsubscribe

  loadState<T>(): Promise<T | null>
  saveState(patch: object): Promise<void>

  // Declared actions dispatch here — identically from a click or an agent call
  onAction(name: string, handler: (args: object) => Promise<unknown>): void

  // Declared outputs go out here — read by the agent, or by a bound panel (§13)
  publish(output: string, value: unknown): void

  request(capability: string, args: object): Promise<unknown>  // gated by manifest
  ask(prompt: string): void      // hand a message to *this panel's* builder agent
}
```

Two notes worth flagging:

- **`request` is capability-gated by the manifest.** A panel that didn't declare
  `read:dataset` cannot reach data, regardless of what its code attempts. The
  manifest is the grant, and the agent must ask to widen it — which surfaces to
  you as a reviewable change rather than silent scope creep.
- **`ask` is the interesting one.** A panel can request its own modification.
  Combined with focus (§6), it's how "make this log-scale" reaches the right
  agent session with the right history.

## 4. Isolation, and how far a panel reaches

**Settled: each panel is a sandboxed iframe**, with a strict per-frame CSP and no
ambient network or filesystem access — all outside contact goes through
`request`. The panel's React tree mounts inside that frame; React itself and the
stdlib arrive from the host over the `layers-panel://` protocol via an import
map (§11), so the source is vetted and offline even though the instance is
per-frame.

This buys three things cheaply: a crashing panel can't take the shell with it, a
runaway render loop is contained and killable, and a panel that renders
untrusted content (a fetched document, a model's output) can't reach into the
rest of your project. Given panels are generated code that will sometimes handle
untrusted data, this isn't optional hygiene — it's what makes generation safe
enough to be casual about.

The cost is honest and small: roughly 10ms of parse and ~50KB of React per open
panel, and a message-passing transport rather than direct calls. The second is
the reason to choose it now rather than later — but note the hooks in §3 are
identical either way, so if this proves wrong, panels themselves do not change.

The containment that matters most is the one that shows up daily rather than in
threat models: during generation, broken code is the normal case, not the
exception. An in-tree infinite loop freezes the whole app; an iframe one freezes
a frame you can kill and roll back.

### The reach ladder

The frame makes a panel *frontend by default*, which raises the obvious
question — can a panel carry backend of its own? Yes, at the third of three
rungs, and the builder is expected to climb them in order rather than start at
the top.

| Rung | Code runs | Reaches | Right when |
|---|---|---|---|
| 1. **In-frame** | inside the iframe — JS, WASM, Web Workers | nothing outside; declared packages only | almost always |
| 2. **Brokered** | in the host, on the panel's behalf, via `request` | one capability, one call | one-shot and generic: read a file, fetch a URL |
| 3. **Panel server** | a per-panel child process the panel ships | its own declared permissions | long-lived, stateful, spawns processes, or too big for a message boundary |

**Rung 1 is larger than it looks, and it's why this isn't urgent.** "Backend"
usually means *heavy*, not *privileged*: a WASM query engine or a worker chewing
through a million rows needs no reach at all, arrives through the package store
(§5), and declares nothing new. A builder reaching for a server to do arithmetic
has skipped a rung.

**Rung 2 already exists.** `request` is host code, so credentials never enter the
frame and the manifest is the grant (§3). Its ceiling is that the host's
capability set is *curated* — and §5 is the story of a curated list losing to a
declared one. A fixed catalogue is always missing what the next panel wants.

### Panel servers

So a panel may ship a **server half**: `server.js` beside `panel.jsx`, declared
in the manifest, launched by the host in a **separate permissioned child
process**.

```jsonc
"server": {
  "entry": "server.js",
  "permissions": {
    "fs:read": ["./data"],           // paths, not a boolean
    "net":     ["api.example.com"],  // an allowlist, brokered by the host
    "spawn":   ["git"]
  }
}
```

Three properties keep this from being a hole in everything above:

- **Never the main process.** One child process per panel, so a crash, a leak or
  a spin is killable in isolation exactly as a frame is. The main process holds
  the whole machine and generated code does not run there — that rule doesn't
  bend for convenience.
- **Permissions are enforced by the runtime, not by the code's intentions.**
  Node's own permission model covers filesystem, subprocesses and native addons.
  Network is not reliably gated there, so outbound network stays **brokered by
  the host** against the declared allowlist rather than handed to the process —
  the rung-2 mechanism, reused where rung 3 can't be trusted to police itself.
- **Approval is mandatory, at declaration time.** §5 admits that a package
  install lands unreviewed and that an approval prompt is the obvious next step.
  For a server it is not optional: an agent deciding a panel wants filesystem and
  network access asks a human once, in a prompt that shows the permissions. This
  is the largest expansion of the trust surface in the design and it should feel
  like it.

**It speaks the primitives that already exist.** The frame reaches its server
through `request` — still the only way out — and the server can `publish` outputs,
so backend results flow to the agent and along bindings (§13) with no special
case. It gets no DOM, no other panel, and no path back into the frame except as a
reply.

```jsx
const rows = useServer('query', { region: 'EMEA' })   // typed RPC over request
```

**Its lifetime is the panel's.** Started at mount, killed at close, restarted
with backoff on crash while the frame stays up and renders a degraded state.
Work that must outlive the panel is a scheduled job, and Layers has no such
thing — deliberately, because a generated background daemon is a much worse idea
than a generated panel.

**Headless panels follow for free**, and are the consequence worth noticing: a
panel with a server and no `panel.jsx` is legal. A poller, a data source, a
`row-ids → table` adapter (§16 #9) — each is a panel with outputs and no UI. The
unit of the workspace stops being a rectangle and becomes *a declared thing with
edges*, which is what the contract described all along. They live in the
workspace inspector rather than the layout grid, since there is nothing to
arrange.

**What it costs elsewhere**, so the bill isn't hidden:

- the reload pipeline gains a tier (§12) — a changed server restarts the process,
  keeps the frame, and fails in-flight calls
- the smoke test must exercise the server, and its stderr has to join the
  builder's feedback loop; otherwise the agent writes backend code blind, which
  is precisely the failure §12 exists to prevent
- a bundle (§14) containing any panel server cannot be the static web build, and
  its permission set must be shown to whoever runs it, not just to whoever cut it

## 5. Packages: declared per panel, installed once

**Superseded the curated stdlib.** The original plan was a pre-bundled set of
primitives shipped with the host — a plotting library, a grid, a 3D helper —
imported from a known surface. What replaced it: **a panel declares the npm
packages it needs, and Layers installs them once into a store shared by every
panel** (`~/.layers/packages`, beside the library).

Why the curated list lost:

- **It is always wrong.** Whatever ships, the next panel wants the thing that
  didn't, and widening it is a release rather than a decision.
- **It taxes everyone for the heaviest member.** A workspace that never renders
  3D would still carry a 3D library in every frame.
- **The cost it saves is paid once anyway.** The expensive part is resolving and
  bundling a package, and a shared store does that on first use. The second
  panel wanting `three` waits ~0ms.

What the stdlib argument got *right*, and is kept verbatim: the surface stays
**vetted and offline**. Declared in `manifest.json`, so a panel's supply chain is
something you read and diff rather than infer. Pinned to the version first
resolved, so two panels can never silently get different code. Installed once and
bundled to disk, so a panel built today and reloaded in a year is bit-identical
with the network out of the loop.

The remaining honest cost: **nothing reviews the install**. A builder that
decides it wants a package gets it, and the only gate is that the name is a legal
npm name. §5 originally called curation "the main lever you have on panel
quality"; that lever is now the declaration being visible after the fact rather
than approved before it. An approval prompt is the obvious next step and is not
built.

Two mechanisms remain for not starting from scratch. This is the first.

**How it works.** The builder passes `dependencies` to `write_panel`; the
install happens *before* the source is validated, so a package that will not
install comes back as a correctable error rather than a panel that fails at
import. Each package is bundled once with esbuild into browser ESM — npm is not
a module system, and packages ship CommonJS, reach for node built-ins, and
import each other by bare specifier. The frame's import map is generated per
panel from its manifest, so removing a dependency actually removes the ability
to import it.

Subpaths work (`three/examples/jsm/controls/OrbitControls.js`) and share the
root's instance: the subpath bundle keeps its own package external, so both
resolve to the same module. Inlining it instead would give the subpath a private
copy of three and every `instanceof` across the boundary would quietly fail.

## 6. Per-panel transcripts, and how messages get routed

Every panel owns its build conversation. When you ask for a change, that panel's
builder session resumes with the full history of how it came to be — so the
agent knows what was already tried, what you rejected, and why the code looks
the way it does. This is the mechanism that makes iterative panel refinement
work instead of degrading into repeated from-scratch rewrites.

**Routing.** A message needs to land in exactly one of two places: the project
conversation, or a panel's builder. Guessing is the wrong move — a
misrouted message either corrupts a panel or pollutes the main thread.
So: **explicit focus.** Focus a panel and you're talking to it; the shell shows
unambiguously who is listening. Unfocused, you're talking to the project.

**Two known costs, and their mitigations:**

- *Context fragmentation.* A panel builder that knows only its own panel will
  make choices that contradict the project. Mitigation: inject a compact,
  maintained project digest into every panel session — the domain, the data
  shapes, the conventions, the design tokens.
- *Transcript growth.* A long-lived panel's transcript outgrows any context
  window. Mitigation: transcripts are compacted, but every **version** is kept
  whole. Lineage survives even when conversation detail is summarized away.

### Who builds a panel, and how it goes live

**A subagent builds it — never the conversation agent.** The conversation agent
decides a panel would help and calls `create_panel(brief)`; a separate builder
session owns that panel's directory and its transcript. Three reasons this
delegation is structural rather than tidiness:

- Panel generation is long and noisy. Inlining it would flood the main thread's
  context with code the conversation does not need.
- The builder wants different tools and a different system prompt —
  `write_panel`, `read_stdlib_docs`, `validate_manifest`, `run_panel_smoke_test`.
- Per-panel transcripts (above) require a separate session anyway. Delegation is
  what makes "talk to this panel" resume the right history.

**The builder cannot ask you anything.** That is the price of the delegation
above: a separate session with its own tools has no route back to the person who
wanted the panel. It gets one brief and spends a minute on it. So the brief earns
more scrutiny than a sentence of intent, and `create_panel` takes it in parts:

| Field | Why it is its own field |
|---|---|
| `shows` | The view, and what it is of. |
| `source` | Where the data comes from. The load-bearing one: it cannot be filled without either asking or inventing. |
| `interactions` | What the user can do to it, or that it is read-only. |
| `unresolved` | What was asked and left open — where inventing has to be admitted. |

A single free-text `intent` was the earlier shape, and it accepts vagueness
silently because a paragraph always parses. Separate fields do not. The schema is
the floor, and it fails at the point where a question was skipped rather than a
minute later, on screen, pointed at the wrong file.

**So the conversation agent interviews first.** This is the one place the shell
deliberately slows down. Settle what goes on screen, where its data comes from
and what can be done to it — asking only what is not already in the conversation
or readable in the project, since reading is free and a question is not. Then
invite anything else and wait for an actual go-ahead.

With an escape hatch that matters as much as the gate: **"just build it" ends the
questions.** What is still open goes to `unresolved`, the builder chooses, and the
brief marks the choice as *given to it* rather than instructed — so a guess can be
visible in the panel instead of passing as fact. Panels are refined by talking to
them and every version is kept, so a good guess that ships beats a fourth
question. An agent that stalls is a worse failure than a panel that needs one
revision.

Revisions are deliberately not gated. Pressing Edit means the panel is already on
screen and you are describing what is wrong with it, so the context an interview
would recover is in front of both of you.

**The builder's first move is to look, not to write.** A build begins with a
`search_library` query drawn from the brief, and only reaches for a blank file if
nothing fits:

```
create_panel(brief)
      │
      ├── search_library ──▶ match? ──▶ fork_template ──▶ adapt to this project
      │                        │
      │                        └──▶ no match ──▶ compose from stdlib (§5)
      │
      └── smoke test ──▶ ready        …and afterwards, optionally propose promotion
```

Adaptation is a far smaller and more reliable job than authoring: the contract
is already declared, the structure already works, and the builder is editing
toward a project it has context for (the digest, above) rather than inventing.

**Searching is just reading the catalog, at first.** A hundred templates as
name + description + declared inputs is a few kilobytes — small enough to hand
the builder wholesale and let it judge. Embeddings and ranking are what you add
when the catalog stops fitting, not before.

**A panel is visible before it works.** Creation registers the frame in the
layout immediately, so the panel appears in its final position in a `building`
state and you watch the tool being made where it will live. The states are:

```
building ──▶ ready ──▶ revising ──▶ ready
   │                       │
   └──────▶ failed ◀───────┘        (rolled back to the last good version)
```

**Two triggers, one pipeline.** A panel reloads when the builder checkpoints a
version *or* when the file changes on disk — a hand edit takes the identical
path (§12). Intermediate saves during a build do not remount; the panel stays in
`building` and shows progress, so you never watch it flicker through half-written
states. What reaches the screen is a version that passed its smoke test.

**Versioning.** Every accepted generation snapshots. `versions/` plus the
transcript means "this used to work, what changed?" is always answerable and
always reversible. Generated code regresses — this is the safety net that makes
that tolerable rather than infuriating, and it's nearly free if built in from
the start. Retrofitting it later is painful.

## 7. Layout and the stability budget

You chose conservative-and-earned, which for a generative app translates to
concrete rules rather than a vibe:

- **Panels never steal focus.** The chat remains the thing you're typing into.
- **New panels announce, they don't ambush.** A first-time panel arrives docked
  or collapsed, not center-stage.
- **User overrides are permanent.** Pin, resize, or move a panel and the layout
  engine treats that as fixed. It arranges around your decisions, never over
  them.
- **Closing is not deleting.** A closed panel keeps its position, its state and
  its transcript. It leaves the arrangement, not the project.
- **Reopening a project reopens what you left**, not what the agent would
  currently prefer.

The layout engine takes each panel's declared size and slot hints plus current
relevance and produces an arrangement — but always subject to the overrides
above. Layouts persist in the project, so a workspace you shaped is a workspace
you get back.

### The dock: what exists, versus what you can see

The layout is the **open** set; the panels directory is the **full** set. The
dock is the difference — a thin icon rail on the left edge listing every panel
the project has, whether or not it is on the canvas. Click to close, click again
to get it back where you left it.

Rule four means nothing without a way back. Lacking one, the only route to a
closed panel is asking for it again — and you get a *second* panel, because
`revenue-grid` is taken and the builder starts from nothing. Everything the close
preserved sits on disk, unreachable. So the dock is not a convenience bolted onto
closing; it is the half that makes closing safe to offer.

**Crawled, not accumulated.** The dock rescans the directory rather than tracking
what this session happened to see. A scan cannot drift from what is actually
there and an index eventually does — and it means a panel that arrived in a `git
pull`, or one the agent wrote while you were reading something else, appears
because it *is* there, not because something remembered to announce it.

The left edge specifically: the composer sits along the bottom and the transcript
rises up the middle, so the left rail is the one edge clear of both. A dock that
overlapped the chat would break the first rule to satisfy the fourth.

Two consequences worth stating. Closing a panel does not cancel a build in
flight — the work carries on, and the dock is then the only place that can tell
you so, which is what a pulsing icon means. The agent side is stricter: a closed
panel has no frame, so an action call has nowhere to land. `call_panel_action`
refuses it and says the panel is closed (§10) rather than reporting success into
nothing.

### The icon: declared by the builder

The dock draws `manifest.json`'s `icon`, and the **builder** sets it — not the
shell, and not you. The asymmetry with `title` is the whole point: a title is
chosen *before* the work, when the panel is still a request, while an icon
describes what the panel turned out to **be**, which only the finished panel
knows. So a generated panel opens as a neutral placeholder and resolves into its
real glyph when the build declares one — you watch it settle.

The vocabulary is a **closed list** of 76 names, shared by the builder's
validation and the renderer, and a name outside it is rejected at build time.
That is a bundling constraint rather than taste: a name→component lookup at
runtime is opaque to the bundler, so an open vocabulary means the entire icon
library survives tree-shaking. Measured here — the curated list costs **26 kB**
minified against **742 kB** for all of lucide, so the closed set is worth ~29×.
It also leaves a small enough menu to choose well from.

Choose for what a panel *is*, not what it is about. A table of earthquakes is a
table; a map of them is a map; a chart of them over time is a chart. The dock is
read at a glance, so the shape of the tool is the signal worth spending the
glyph on.

## 8. On-disk shape

Everything lives with the project, so a workspace is portable, diffable, and
reviewable in a pull request.

```
myproject/
  revenue-2024.csv            # the user's own files — at the root, where they belong
  notes.md
  src/
  .layers/
    project.json              # schema version, settings, capability grants
    .gitignore                # what is shared vs local (see below)
    digest.md                 # project context injected into panel sessions
    wiring.json               # the binding graph: output → input (§13)
    conversation/
      thread.jsonl            # the main chat, appended one line per message
    layouts/
      default.json            # arrangement, pins, overrides, and what you closed
    panels/
      revenue-grid/
        manifest.json         # the contract declaration
        panel.js              # generated source
        transcript.jsonl      # this panel's build conversation
        state.json            # panel-local persisted state
        versions/             # every accepted generation
```

**`.layers/` holds what Layers made; the root holds what the work is about.**
That line is the whole rule, and it is why a file you drop into the conversation
lands at the project root rather than in a `.layers/files/` of its own. Three
reasons, in order of weight.

*A project folder should be legible without knowing Layers exists.* The point of
keeping state in the folder rather than a database is that the folder is the
truth — but a folder whose actual content is buried two levels inside a hidden
directory only pays that off for Layers itself. Open it in a file manager and
`revenue-2024.csv` should be right there. Someone who never launches Layers
again still has their project; someone who wants to edit the data in a
spreadsheet does not have to go looking.

*It makes linking coherent.* Layers can be pointed at a folder that already has
work in it — a git repo, a directory of data. There the user's files are
*already* at the root, so a `.layers/files/` would mean a project has two file
locations depending on how it was created, and every panel and every prompt
would have to straddle both. One location is not merely simpler; it is the only
version with a single answer to "where is the data".

*Short paths are better paths.* `usePanelFile('data.csv')` is what an agent
writes correctly on the first try, and it is the path a person would have
guessed. `.layers/files/data.csv` is a prefix to be remembered, and a forgotten
prefix reads as a missing file rather than as a mistake.

The cost is a shared namespace: a drop can collide with a file already there.
Attachment refuses to overwrite — `data.csv` landing beside an existing
`data.csv` becomes `data-2.csv` — which is the rule a browser's download folder
uses, for the same reason.

**Dropping copies; it does not send.** The file is staged on the composer and
waits for you to say what it is for. A file arrives with intent attached — which
column matters, what to plot, what to compare it against — and sending on drop
spent the turn before any of that could be typed, so the agent's first move was
a guess and the real instruction arrived second, against a panel already built.
Unstaging a file leaves it in the project: the copy was the thing you asked for
by dropping it, and reaching into someone's folder to delete is not an undo.

**Shared versus local.** The tools you build are worth committing; the session
you had is not. `panels/`, `layouts/` and `wiring.json` are meant to land in the
repo — that is the point of authoring them in-project — while `conversation/`
and each panel's `state.json` are machine-local and gitignored by default. This also keeps chat
history out of a team repo by construction rather than by remembering to.

Dropped files sit outside `.layers/` entirely, so whether they are committed is
the repo's business rather than ours — which is the right default: a dataset can
be the most important thing in the project or far too large to version, and
nothing Layers can inspect tells it which.

### The library

The library is **not** in the project, and **not** on your machine. It is a
**shared, curated server**. Projects hold *instances*; the library holds
*templates*. A 3D viewer should be built well once and adapted thereafter — and
"once" means once across everyone, not once per person.

That is a change from the original plan, which was a local git repo at
`~/.layers/library`. Git bought history, diffing and revert for free, and a
remote turned a personal library into a team one. But it made the wrong thing
easy: *everyone builds their own library*, and the whole value is that a good
mesh viewer exists exactly once. Curation is the point — a library anyone can
write to is a folder.

So Layers ships a **client**:

| Call | Purpose |
|---|---|
| `GET /v1/templates?q=` | Search. Returns summaries — name, title, description, keywords, dependencies, version. |
| `GET /v1/templates/<name>` | One template whole: code, actions, README. |
| `POST /v1/templates` | Submit a generalized panel. Reviewed, not published. |

Configured by `LAYERS_LIBRARY_URL`. Absent is a normal state, not an error.

**A build never blocks on the library.** Panel generation is already slow and an
outage is not a reason to fail. Every read falls back to a local cache, every
failure degrades to "no templates", and a builder that finds nothing writes from
scratch — exactly what it did before the library existed. Stale beats empty:
rebuilding a viewer that already exists because the network blipped is the worst
outcome available.

**Templates are immutable at a version.** The cache is keyed by name *and*
version, so a cached hit is guaranteed to be the bytes the server would return —
which is what makes an offline fork of a previously seen template *safe* rather
than merely likely. Versions are opaque: a sha, a semver, a snowflake. Nothing
in the client parses one.

**Forking stamps lineage.** A forked panel records where it came from, in its own
manifest:

```jsonc
"origin": { "template": "mesh-viewer", "version": "v7", "forkedAt": "…" }
```

Written by the host at fork time rather than declared by the builder — it is the
one field that can never be reconstructed later, and asking an agent to remember
it is asking for it to be missing. A later revision cannot clear it: where a
panel came from does not change when it is edited. That pointer is what makes
"the template improved — do you want those changes?" answerable later.
Deliberately a *signal*, not an auto-merge: a fork adapted to a project is not
something upstream gets to overwrite.

**Promotion is an agent task, not a copy.** A panel that proved useful has its
project's data shapes baked in; promoting it verbatim would produce a bad
template. So promotion means *generalizing*: strip the file paths and column
names, make it read what it needs rather than what happens to be here, write the
README that makes it findable. The conversation agent does this inline — it can
already read the panel — and only when asked.

And because the library is curated, `submit_template` **submits**. The agent is
told to report that it was submitted and never that it is available; the next
`search_library` would expose the lie immediately.

**Still open:** authentication (submissions are anonymous), and what a name means
when it is global — today `mesh-viewer` is assumed unique, which will not survive
contact with a real registry.

## 9. Agent providers

Model-agnostic means one interface, implemented per backend:

```ts
interface AgentProvider {
  startSession(opts: { system: string; tools: ToolDef[]; cwd?: string }): Session
}
interface Session {
  send(message: string): AsyncIterable<Event>   // streamed
  resume(transcript: Transcript): void
  cancel(): void
  dispose(): void
}
```

Claude Code is the first implementation and the demo target. The requirements it
imposes are the right ones to design against — streaming, tool dispatch,
cancellation, session resume, subprocess lifecycle — so a second backend is a
matter of satisfying an interface that already exists rather than discovering it
late.

**Panel builders get tools, not prose.** A builder session is handed
`read_panel`, `write_panel`, `read_stdlib_docs`, `validate_manifest`,
`run_panel_smoke_test`. The agent iterates against real feedback instead of
one-shotting a file and hoping. `validate_manifest` and the smoke test are what
keep a broken panel from ever reaching your screen.

## 10. The workspace MCP server

Panel actions and resources need to reach the agent somehow. **One server for
the whole workspace — not one per panel.**

The reason is lifecycle. Panels are spawned and closed constantly, so the tool
surface changes mid-session. MCP has `notifications/tools/list_changed` for
exactly this, but client support is uneven and many clients settle their tool
list when the session starts. A per-panel server would make the integration
hostage to that.

So the workspace server exposes a **stable meta-tool set** that indirects to the
live surface:

| Tool | Returns |
|---|---|
| `list_panels()` | Open panels — id, title, whether focused |
| `describe_panel(id)` | Its actions with JSON Schemas, its resources |
| `invoke_panel_action(id, action, args)` | Result, validated server-side |
| `read_panel_resource(id, resource)` | Content, plus its trust label |

These four never change, so any client works. Where a client *does* support
`list_changed`, the server additionally forwards panel actions as first-class
namespaced tools (`panel.revenue-grid.set_grouping`) for better ergonomics and
schema validation at the tool-call layer. Progressive enhancement: correct
everywhere, nicer where supported.

**What actually landed (M3), and where it differs.** Two tools, not four:

| Tool | Returns |
|---|---|
| `list_panels()` | Every panel — id, title, declared actions, current state, whether its builder has finished, and whether it is open |
| `call_panel_action(id, name, args)` | Confirmation, after checking the action against the manifest — or a refusal if the panel is closed |

`describe_panel` folded into `list_panels`: with a handful of panels the whole
surface is smaller than the round-trip needed to ask about one, and one tool
call means the agent cannot act on a stale list. It splits back out the moment a
workspace holds enough panels for that to stop being true.

**Every panel, not just the open ones**, which inverts the row above — and the
`open` flag is what pays for the inversion. The agent's useful question is "what
tools does this workspace have", and a closed panel is still one of them; hiding
it would make the agent rebuild what already exists. But the flag has to travel
with the list, because a closed panel has no frame and an action call on it lands
nowhere. Before it existed, `call_panel_action` on a closed panel reported
success into the void — the dock (§7) is what turned that from a rare accident
into something worth fixing, by making closing a routine act.

`read_panel_resource` is not built. Panels publish nothing yet, so `state.json`
rides along in `list_panels` instead — enough for "what is it showing", and
short of the resource model §3 describes. The trust labelling below is unbuilt
with it, and must land *with* the first published resource rather than after.

The containment rule is real, though, and it lives in `agent.ts`: an action
absent from the panel's `manifest.json` is refused before anything reaches the
frame. The manifest is the grant, so widening what the agent may do to a panel
means editing a file you can read — not persuading a model.

**The cost of indirection**, stated honestly: `invoke_panel_action` has a
generic signature, so the agent loses argument validation at the call site.
`describe_panel` handing back real JSON Schemas plus server-side validation with
actionable errors recovers most of it — the agent self-corrects in one turn
instead of being caught by the protocol.

**Why this shape serves model-agnosticism.** MCP becomes the entire agent↔panel
boundary, so `AgentProvider` (§9) never grows panel knowledge — it stays session
lifecycle, streaming, and cancellation. Any backend that speaks MCP gets the
whole panel surface for free, which is most of the work of a second provider.

**It also answers panel-to-panel wiring** (§13) without new machinery: the agent
reads one panel's resource and calls another panel's action. Wiring becomes
agent behavior rather than a subsystem — enough for one-offs, and the reason §13
adds a declared graph for the wiring you want to keep.

### The injection path, and containment

Publishing panel content to the agent while also exposing agent-callable actions
creates a real attack path, and it should be designed against rather than
discovered:

> untrusted content rendered in a panel → published as a resource → agent reads
> it → text in that content reads as instructions → agent invokes actions

Three rules contain it:

1. **`trust: "untrusted"` is load-bearing.** Resources marked untrusted are
   wrapped when handed to the agent and framed as data. Content inside them is
   never treated as instruction, no matter how it's phrased.
2. **Blast radius defaults to the panel.** A panel's actions can only affect
   that panel. Anything wider — writing project files, calling other panels,
   network — is a declared capability, visible in the manifest.
3. **Effects outside the panel need confirmation.** Adjusting a grouping or a
   camera angle is free. Anything that mutates project state or leaves the
   machine asks first, whether a human or an agent initiated it.

## 11. Stack

**Electron + TypeScript + Vite**, with panels as sandboxed frames. Settled.

It fits on the merits: the renderer must be web (panels are web modules, and
"paint anything" means WebGL and canvas), and the agent backends are Node-native
— the Claude Agent SDK runs directly in the main process with no sidecar.

Two implementation details that follow, and shape §12:

- **Panels are served over a custom protocol** (`layers-panel://`), not
  `file://`. Panels live in the *user's project directory*, outside the app
  bundle, so they need a main-process protocol handler that serves them from
  there. This is also what makes a per-panel CSP, real origin isolation, and
  controllable cache-busting possible; `file://` fights all three.
- **Stdlib imports resolve via an import map** in the panel frame. A generated
  panel writes `import { Grid } from '@layers/grid'` and the handler resolves it
  to the app's bundled stdlib (§5) — so panels get vetted, offline primitives
  with no per-panel install step.

## 12. The panel reload pipeline

Hot reload is a baseline requirement, not a refinement. Two audiences need it,
by different mechanisms:

- **You, developing the shell.** Ordinary Vite HMR. Nothing special.
- **The agent, developing panels.** This pipeline — and it must work in a
  *packaged* app, because that's where generation happens. Shipping a Vite dev
  server to end users is not an option, so panel reload is ours to build.

**It's cheap, because the contract already did the hard part.** Conventional HMR
does deep magic (react-refresh and friends) to preserve component state across a
reload. Layers doesn't need any of it: `loadState`/`saveState` already
externalizes panel state by contract. Reload is re-import, remount, restore.

**Three tiers**, distinguished by what changed:

| Changed | Action | Cost |
|---|---|---|
| Panel interior (`panel.jsx`) | Transform, re-import at a bumped version token, remount in the existing frame, restore state | Near-instant (~1–5ms transform) |
| Panel server (`server.js`, §4) | Restart the child process, keep the frame mounted, fail in-flight calls so the frame retries | Process spawn, ~tens of ms |
| Manifest (inputs, capabilities, permissions, stdlib) | Tear down frame *and* server and remount — grants and input wiring changed | Fast, still no app restart |

**Probationary mount and auto-rollback.** A new version mounts on probation. If
it throws during mount or fails its smoke test, the runtime reverts to the last
good version from `versions/` (§6) and hands the error to the builder agent.
Hot reload and version snapshots compose into automatic regression protection —
a bad generation costs you a moment, not your workspace.

**State schema drift.** Panel v4 will eventually meet state written by v3.
`state.json` carries a schema version and the panel declares what it can read;
on mismatch the panel starts clean rather than crashing. Defensive by default —
a stale key must never be able to wedge a panel.

**The agent's loop.** This is what the pipeline is really for:

```
write panel.js → reload → smoke test (offscreen mount)
              → capture console errors + screenshot → read → fix
```

`run_panel_smoke_test` (§9) has teeth only because of this. Without it the
builder agent writes blind and M1 is guesswork; with it, the agent iterates
against real feedback and broken panels are caught before they reach your
screen.

**One property worth protecting:** the file watcher doesn't care who wrote the
file. Agent-written and hand-edited panels take the identical path, so you can
always open `panel.js` in your own editor and fix it yourself — and the next
thing the agent reads is your change. You stay a first-class author of your
tools, not a spectator to them.

## 13. Composition: how panels reach each other

Panels that cannot see each other are several apps sharing a window. But the
moment they can, the isolation of §4 is worth exactly as much as what that reach
permits — so this is a contract question, not plumbing.

**What existed before this section, honestly: three half-mechanisms that didn't
join up.** `outputs` was declared in the manifest and *nothing consumed it* — a
panel could publish into the void. `mcp.resources` published the same values
under a second name, for the agent only. And §10 gave a real path — the agent
reads one panel's resource and calls another's action — but an imperative one: it
happens once, survives nothing, and costs a round trip per event.

The settlement is mostly deletion. Outputs and resources were one idea twice.

### An output is a way out, the way an action is a way in

The same move §3 already makes for actions, applied to the other direction:

| Declaration | Projections |
|---|---|
| **action** — a way in | a rendered control; an agent-callable tool |
| **output** — a way out | an agent-readable MCP resource; a bindable source for another panel's input |

So `mcp.resources` folds into `outputs` and `emit` folds into `publish`. An
output can opt out of either projection exactly as an action can: `agent: false`
withholds it from the agent — the right setting for a high-rate stream that would
only flood a context window — and an output nothing is bound to simply has no
second reader.

### Bindings

A **binding** joins one panel's output to another panel's declared input:

```jsonc
// .layers/wiring.json
{ "bindings": [
  { "from": "revenue-grid.selection", "to": "detail-chart.row_ids" },
  { "from": "map.viewport",           "to": "revenue-grid.bbox_filter" }
] }
```

**Its own file, not the layout.** Open decision §16 #3 leaned toward putting
bindings in `layouts/default.json`; that's wrong on reflection. Layouts are
per-arrangement and there may be several, while the graph is a property of the
*panel set* — duplicating it per layout means two arrangements of one project can
disagree about how the data flows. A workspace you wired comes back wired
however you have it arranged, and `wiring.json` commits alongside `panels/` (§8),
because the graph is part of the tool you built.

**The receiving panel cannot tell.** A bound input arrives through the same
`onInput` path as a project-supplied one. This is the property to protect: a
panel wired to another is not a special kind of panel, so anything composes with
anything and no generated code contains a single line about composition.

The rules, all chosen for a debuggable graph over an expressive one:

- **Inputs only, never actions.** Binding to an action would make this an event
  bus: side effects firing on every upstream change, in an order nobody declared.
  An input is idempotent state; an action is an effect. Effects stay imperative —
  a human click or an agent call.
- **One binding per input; fan-out unlimited.** Two sources into one input has no
  defined answer, so it's refused at bind time rather than resolved by arrival
  order.
- **Types must match, and there is no transform language.** A mismatch is a
  *build request*: the agent widens one of the two contracts, which is precisely
  what it's good at. Keeping logic out of the graph is what keeps the graph
  readable — and it's the same argument as §10's "wiring is agent behavior, not a
  subsystem," moved one level up.
- **Cycles are expected, not forbidden.** Selection ↔ highlight is a real
  pattern, not a mistake. Propagation runs in generations; a value structurally
  equal to the one already held does not re-propagate; a generation that exceeds
  its hop budget is cut and surfaced. Convergence by fixpoint, with a bound.
- **Trust travels.** A panel bound to an `untrusted` output is itself rendering
  untrusted content, and its own outputs inherit the label. Without this, §10's
  containment has a laundering hole — pass untrusted content through one hop and
  it arrives clean.
- **High-rate outputs coalesce.** `rate: "high"` tells the host to batch to an
  animation frame. Two panels exchanging per-frame data is usually a sign they
  want to be one panel.

**Binding is itself an action.** `bind` and `unbind` are workspace MCP tools
(§10) and shell affordances, so "wire the selection into the chart" is one agent
call that *persists*, and the shell can draw what's wired rather than leaving you
to infer it from behaviour. Same replayability as every other action (§3).

### Why this is worth building rather than leaving to the agent

Agent-mediated wiring stays for one-offs, but as the only mechanism it fails in
three specific ways: it costs a model round trip per event, it evaporates on
reload, and a bundle (§14) with no agent configured has no wiring at all. A
declared graph is cheaper, persistent, bundlable, and inspectable when it's
wrong. The agent's job moves from *being* the wire to *writing* it — which is the
same inversion panels themselves are.

Lands in **M4** (§15), with the agent-mediated path carrying M3.

## 14. Bundling: freezing a workspace into an app

The workspace is generative right up until you are happy with it. Then the value
inverts — what you want from a tool you have finished shaping is that it *stops
changing*. **Bundle** is that button: it takes the workspace as it currently
stands and emits a fixed artifact that runs without an agent.

**This is what the rest of the design has been paying for.** Bundling is close to
a copy operation here, and that is not luck:

- Panels are files, not `eval` in a render loop (§1) — there is something to copy.
- Dependencies are pinned at first resolve and bundled to disk (§5) — the supply
  chain is already frozen, offline, and bit-identical.
- Layout persists with your overrides baked in (§7) — the arrangement you earned
  is data, not a runtime negotiation.
- Panel state is externalized by contract (§12) — a starting state can be
  *chosen* rather than scraped out of a live tree.
- Contracts declare every edge (§3) — the bundler knows what each panel needs
  without understanding its interior.

So the bundler resolves and copies; it does not compile a UI out of a
conversation.

### What comes out

```
revenue-review.layersapp/
  bundle.json      # provenance: source project, panel versions, package versions, contract
  layout.json      # the arrangement at bundle time, all user overrides baked in
  wiring.json      # the binding graph (§13) — a bundled workspace comes back wired
  panels/          # one accepted version per panel — source + manifest only
  packages/        # the bundled ESM for every declared dependency
  runtime/         # panel host, protocol handler, chrome — the layers below the contract
  data/            # frozen inputs, if the bundle was cut that way (below)
```

What is *absent* is the point: no builder sessions, no library, no
`write_panel`, no `versions/`, no transcripts. A bundle cannot author a panel, so
nothing inside it can regress. Panels also lose `ask` (§3) — the hook that
requests their own modification — because there is no longer anyone to ask.

**Three ways to run it, in the order they should ship.** `layers run
./x.layersapp` costs nothing to build and works the day the bundler does. A
**static web build** follows, for bundles whose panels need no local
capabilities — it drops MCP, filesystem access, and any panel carrying a server
(§4), which is a real narrowing rather than a packaging detail; a bundle is only
web-shippable if every panel sits on rung 1. A **packaged Electron app** is the
double-clickable end state and mostly reuses the existing build. Same directory
in all three cases; the runner differs.

**A bundle's permissions are shown to whoever runs it.** Panel servers turn a
bundle into something that reads files and reaches the network on a stranger's
machine, so the union of declared permissions is presented at first launch — not
buried in `bundle.json` for the person who cut it.

### What is left of the chat

The chat is the spine of the app, so a bundle without one is a different kind of
object — worth being deliberate about rather than defaulting into.

**The call: build-time agency is removed, run-time agency is optional and off.**
A bundle with no agent configured is an ordinary app — panels, controls,
layout, nothing listening. Point it at a provider and the *conversation* agent
comes back, with the workspace MCP server (§10) minus anything that creates or
rewrites panels: it can drive the tools you built, and it cannot build new ones.

That split is the useful one. "Group this by quarter and export it" should
survive bundling. "Add a panel for this" should not — that is a request to go
back to the project.

### Where inputs come from — the one real decision

A panel declares inputs and the project supplied them. A bundle has to answer
that question itself, and there are only two honest answers:

| Cut | Inputs | What you get |
|---|---|---|
| **Frozen** | snapshotted into `data/` | A report, a demo, a thing you send someone. Reproducible forever; stale by design. |
| **Live** | resolved at launch from declared sources (`mcp.consumes`, files, config) | A tool. Needs configuring on first run, and can fail at runtime the way any app can. |

The button asks which, defaulting to frozen — the common case is showing
someone what you found. A live bundle emits a `config.example` derived from the
union of every panel's `mcp.consumes` and `capabilities`: the grants are fixed
at bundle time and can only be *filled in*, never widened. That makes a bundle
strictly safer than the workspace it came from, since there is no agent present
to request more and no reviewer present to approve it.

### Provenance, and the way back

`bundle.json` records the source project, the accepted version id of every
panel, and the resolved version of every package. A bundle therefore points at
the project that produced it, and re-bundling after a revision is one action —
**bundling is not a fork and not a one-way door.** It copies out; it takes
nothing out of the project. The artifact is also dated by construction, which
is what keeps "which version is this?" from becoming folklore.

**The cost, stated honestly:** the runtime now has to be shippable in two
shapes, which means everything below the contract must be genuinely independent
of the shell. That is already the claim §2 makes — bundling is just the test
that proves it, and anything the runtime reaches back into the shell for is a
leak the bundler will find. Worth knowing early even though the bundler lands
late, because it is a constraint on M0's module boundaries.

## 15. Build order

Each milestone is a thing you can actually use, and each one de-risks the next.

- **M0 — the membrane, and the reload loop.** Shell + chat + *one hand-written
  panel* mounted through the real contract and host API, served over the custom
  protocol, reloading on change. No generation yet — you edit `panel.js` by hand
  and watch it hot-reload with its state intact. This proves the two mechanisms
  everything else stands on (contract and reload) while they're still cheap to
  change.
- **M1 — first generation.** The agent writes a panel from a prompt; it mounts
  isolated, on probation, with auto-rollback and the smoke-test feedback loop.
  The moment the idea becomes real — and it's only as good as M0's reload.
- **M2 — iteration.** Per-panel transcripts, focus routing, revise and revert.
  This is what separates a demo from a tool.
- **M3 — the agent drives what it built.** Workspace MCP server, published
  resources, the containment rules. Until this lands the agent can *make* panels
  but not *use* them, and the loop isn't closed.
- **M4 — durability, and composition.** Panel stdlib, layout engine, full project
  persistence, and the binding graph (§13) — declared wiring, trust propagation,
  `bind`/`unbind`. Where panel quality stops being luck and a workspace starts
  behaving like one app rather than several.
- **M5 — compounding.** The library: seed a starter set, then search → fork →
  adapt as the builder's default path, with promotion generalising panels back
  into templates. Second agent provider lands here too — mostly free once MCP is
  the agent↔panel boundary.
- **M6 — freezing.** The bundler and `layers run` (§14). Deliberately last: you
  cannot freeze an arrangement until layout, persistence, and the package store
  are the things being frozen. Everything it needs already exists by M4 — M6 is
  mostly the honesty check on the runtime/shell split.

The library cannot come earlier: you need the contract settled and generation
working before you know what a good template looks like. But the `origin` stamp
(§8) should be written from **M1**, even while nothing forks yet — lineage is
the one part of this that is genuinely painful to add after the fact, because
panels created without it can never be told where they came from.

The honest risk sits at **M0/M1**, not at the end: if the contract is wrong, you
find out by watching generated panels strain against it, and the fix is
cheapest before there are many. Expect to revise the contract during M1 and
budget for it — that revision is the point of sequencing it this way, not a
setback.

## 16. Open decisions

Not blocking, but worth settling before the code hardens around a guess:

1. ~~**Panel language.**~~ **Settled: React (`.jsx`), transformed per file.** The
   earlier worry — that a compile step in the reload path would slow the agent's
   feedback loop — does not survive measurement: a single-file esbuild transform
   is ~1–5ms against an agent round-trip of seconds. See §3.
2. **Data flow.** Snapshot-at-spawn is simple but goes stale; reactive
   declared-dependency is right but more machinery. Leaning reactive via
   `onInput`, with `request` for pull.
3. ~~**Persistent panel-to-panel wiring.**~~ **Settled: a declared binding
   graph, in its own `wiring.json` — not in the layout.** The layout was the
   earlier guess and does not survive scrutiny: layouts are per-arrangement and
   there may be several, while the graph belongs to the panel set. See §13, which
   also folds `mcp.resources` into `outputs` on the way. The agent-mediated path
   (§10) still carries M3.
4. **Multi-window.** Does a panel tear off into its own OS window? Cheap in
   Electron, but it complicates the layout engine's ownership model. Related:
   two windows on one project currently both write `layouts/default.json`, last
   writer wins — there is no watching or locking yet.

5. **Template granularity.** Many small focused templates, or few configurable
   ones? Small-and-many composes better and stays legible to a builder that has
   to adapt it; few-and-configurable accumulates options nobody uses and drifts
   toward being a framework. Leaning small-and-many, built from stdlib
   primitives, but this is the decision most likely to be wrong early.

6. **Seeding the library.** Does Layers ship a starter set (3D viewer, data
   grid, chart, diff, markdown, map), or does the library begin empty and earn
   its contents? Shipping a set makes the first week obviously good and sets the
   house style every later template imitates; an empty library keeps the app
   honest about what it can actually generate. Leaning ship-a-small-set,
   precisely *because* it sets the style.

7. **Fork drift.** A fix in a template does not reach panels already forked from
   it. Lineage makes the divergence visible, but nothing resolves it. Is a
   "template moved on" prompt enough, or does this eventually want real
   three-way merge?

8. **Receiving a bundle.** §14 is one-directional: you bundle out. But the
   person you send it to will want to change something, and a bundle is
   deliberately unable to. Does Layers **adopt** a bundle back into a workable
   project — panels and layout restored, transcripts and lineage gone, a
   `bundle.json` origin stamp standing in for them — or is the answer simply
   "ask for the project"? Adoption is cheap to implement and reuses the fork
   machinery (§8); the risk is that it makes the bundle look like a distribution
   format for *projects*, which it is not. Leaning adopt, with the missing
   history stated plainly rather than papered over.

9. **Adapter panels.** §13 forbids transforms in a binding, so a type mismatch is
   resolved by editing one of the two contracts. The third option is a
   one-in-one-out **adapter panel** — no UI, whose whole job is `row-ids →
   table`. §4 makes this *legal* (a headless panel is just a panel), which
   settles the mechanism and leaves the taste question: it keeps two working
   contracts from being bent toward each other, at the cost of a workspace that
   accumulates invisible plumbing nobody remembers wiring. Leaning allow, never
   as the builder's first move.

10. **Server language.** A panel server is Node because the host is (§11), which
    means the same file could just as well be Python — and for a panel doing real
    computation, often should be. The permission story is what breaks: Node's
    model is in-process and does not transfer, so a Python server would need OS
    sandboxing to reach the same guarantee. Deferred, not dismissed; rung 1 with
    pyodide covers more of this than it first appears.

11. **How much to ask.** The brief's required fields are enforced, but *how many
    questions they cost* is calibrated in prose — "one short round", "read first,
    ask second" — and that is a guess only real conversations can check. Ask too
    little and a build burns a minute on the wrong file; ask too much and the
    agent reads as a form standing between you and the work. The useful signal is
    `unresolved` itself: almost always empty means the interview is longer than it
    needs to be, almost always full means the schema is demanding things nobody
    knows that early. Watch it before touching the wording.
