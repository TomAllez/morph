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
by restricting what panels can do, but by **where generated code lives**: panels
are files, in your project, isolated at a declared edge. That single choice is
what makes them diffable, revertable, containable, and reusable, and §3 is the
list of rules it implies.

The two ideas the rest of the document keeps returning to are worth stating
before any mechanism:

**The contract governs a panel's edges and never its interior.** Inside, do
anything — WebGL, canvas, WASM, a virtualized grid. At the boundary, declare
everything. Every hard question in this design turns out to be a question about
where that boundary sits.

**Generated code is presumed wrong** (I10). Not out of pessimism: during a build,
the median attempt does not work. Isolation, probation, snapshots, logs and smoke
tests are not defensive polish around a working system — they are the shape the
system has because broken code is the normal case.

**The work is co-authored, and the record says by whom** (I11). An app whose
interface is generated on demand is only half an idea while the agent waits to
be told what to make: the other half is that it notices a view would help and
offers one, places what it makes where it belongs, remembers what you told it
last week, and sees the edits you made to its work as clearly as you see the
edits it made to yours. All of which is dangerous in exactly one way — software
that acts on its own is software you cannot argue with — so every unasked act is
visible, attributed, and undone by one gesture. §20 is what is remembered, §21 is
what may be done, and §9 is the one that had to give up ground for it.

## 2. The layers

The name earns itself — these are genuinely stacked, each depending only on the
one below.

Read the table downward: each layer depends only on the ones below it.

| Layer | Responsibility | Authored by |
|---|---|---|
| **Shell** | The chat spine, focus model, dock, rails, command surface | You |
| **Agent** | Provider-agnostic sessions; the conversation agent + per-panel builders | You |
| **Library** | Panel templates and lineage | Mixed |
| **Layout** | Placement, pinning, user overrides | You |
| **Contract** | The declared edge of a panel: `inputs`, `outputs`, `actions`, `grants` | You |
| **Panel runtime** | Mount, isolate, broker, message-route, bind, supervise, contain | You |
| **Project** | On-disk truth: panels, wiring, layouts, sources, grants, conversation, state | Persisted |

The contract is the membrane, and it sits in the middle rather than at the top:
everything *above* it is hand-written shell, everything *below* it is
hand-written runtime, and the only agent-written code in the system is what
lives *inside* a panel. A panel is therefore surrounded on both sides by code we
wrote — which is the property every later section leans on.

## 3. Invariants

Eleven rules the rest of this document cites rather than re-argues. They are listed
here because most of them were discovered three or four times independently, in
sections that had no idea they were solving the same problem — and because a
rule stated once is a rule a later section can be caught *violating*.

| | Invariant | Why |
|---|---|---|
| **I1** | **One declaration, every projection.** A thing declared at the panel's edge projects to every surface that needs it — never two vocabularies for one value. | An action is a control *and* a tool *and* a test case; an output is a resource *and* a bindable source. Two records of one fact drift. |
| **I2** | **A declared list beats a curated one.** Where the host would ship a catalogue of what panels may use, panels declare it instead. | A catalogue is always missing what the next panel wants, and widening it is a release rather than a decision. §6 is this argument in full. |
| **I3** | **The manifest requests; a grant approves.** A panel's manifest is what it *asks* for. What it may actually reach is a separate, machine-local record that only a person writes. | The builder writes the manifest. If the manifest were also the grant, the agent would be the grant. §5. |
| **I4** | **Brokered, not granted.** Where a capability would put credentials, third-party code, or an unbounded path inside the frame, the host performs the act and returns only the result. | Generated code cannot spend an authority it was never handed. |
| **I5** | **A panel never names a path, a host, or a panel.** It receives values the host chose to hand it. | Naming is how a contained thing escapes containment. An `inputs` entry the host fills cannot be pointed somewhere else. |
| **I6** | **Trust is derived, never declared.** The host stamps provenance at the transport it already brokers; nothing a panel or builder writes can lower a label. | A declared label is exactly the field whose omission benefits an attacker. I3's reasoning, applied to taint. |
| **I7** | **A refusal is a message with a reason.** Every denial reaches the thing that asked, in words, and says which rule denied it. | Silence is indistinguishable from success, and a builder cannot correct what it cannot see. |
| **I8** | **Derive what you can; store only what a person chose.** A scan cannot drift from what is on disk; an index eventually does. | The dock, document defaults, and the panel catalogue are all crawled. What *is* stored — a route, a grant, a binding — is a human decision, and therefore needs I9. One deliberate exception: `memory.md` states what was told rather than observed, which has nothing on disk to crawl (§20). |
| **I9** | **Every stored reference has an owner and a repair.** Anything naming a panel, a file, or a port is fixed up by the operation that renames or deletes it, and shows as broken if it cannot be. | I8 leaves behind exactly the references that cannot be re-derived. §16 owns them. |
| **I10** | **Generated code is presumed wrong.** Isolation, probation, snapshots, logs and smoke tests exist because broken code is the *normal* case during a build. | Not a threat model. A build's median attempt does not work, and everything downstream of generation is shaped by that. |
| **I11** | **The agent may act; the record says it did, and one gesture puts it back.** Anything done without being asked — a panel placed, a memory written, a proposal made — is visible in the conversation, attributed, and reversible. | This is what makes initiative grantable at all. An unannounced act is indistinguishable from a bug, and an irreversible one is a decision the agent took on your behalf. §20 and §21 are this rule applied twice. |

Two consequences worth stating once, because several sections would otherwise
each argue them:

**Knowledge commits; data does not.** What was *learned* — a contract, a schema,
a quirk, a wiring decision — belongs in the repo beside the panels built from
it. What was *captured* — a response body, a conversation, a log, a grant, the
file you happened to have open — is this machine's business. §10 draws the line
once and every later section inherits it.

**A guess must be visible as a guess.** An inferred schema is labelled inferred,
an unresolved brief field is recorded rather than silently filled, a placeholder
icon looks like a placeholder. The system is allowed to guess — it is not
allowed to let a guess pass as a fact.

## 4. The panel contract — the load-bearing decision

This is the single most consequential choice in the system. Too narrow and panels
can't do 3D or spreadsheets. Too loose and nothing composes, layout is impossible,
and isolation leaks. §1 states the resolution — edges, never the interior — and
this section is what "declare everything at the boundary" turns out to mean once
you write it down.

### What a panel is, concretely

A directory, whose `panel.jsx` default-exports a **React component**:

```
.layers/panels/revenue-grid/
  manifest.json      # the declared edge — inputs, outputs, actions, grants
  panel.jsx          # default-exports a React component. The authored file;
                     # the transform's output is served, never written to disk
  server.js          # optional backend half, separately granted (§5)
  transcript.jsonl   # this panel's builder conversation (§8)
  steps.jsonl        # what the builder did on the way — one build, machine-local (§8)
  authored.json      # a fingerprint of what the builder last wrote (§21)
  log.jsonl          # what it did while running — capped, machine-local (§8)
  state.json         # panel-local persisted state (machine-local)
  versions/          # accepted generations, capped, machine-local (§16)
```

React, specifically, for two reasons that outweigh the build step it implies: a
declarative panel is a fraction of the code an imperative one would be, so there
is less to generate and less to get wrong; and models write React far better than
they write DOM manipulation against a bespoke API. Transforming a single file
with esbuild is ~1–5ms — invisible beside an agent round-trip.

### Four declaration kinds, and what each projects to

This table is the contract. Everything else in this section is detail on one of
its rows, and it is I1 made concrete:

| Declaration | Direction | Projects to |
|---|---|---|
| **`inputs`** | a way *in*, for values | a `useInput` subscription; a bindable **sink** in the graph (§15); a slot the shell can show as unsatisfied |
| **`outputs`** | a way *out*, for values | an agent-readable MCP resource; a bindable **source** (§15) |
| **`actions`** | a way *in*, for effects | a rendered control; an agent-callable tool; a generated smoke-test case (§8) |
| **`grants`** | a way *out*, for reach | what the broker consults per call; what a consent prompt names; what a bundle must disclose (§17) |

Two properties fall out of the table rather than being separately decided.
Effects and values are different rows, which is why §15 can bind an input and
refuse to bind an action. And a grant is a *declaration like the others* — the
panel asks at its edge, in the open — which is what makes I3 expressible at all:
a request can be written down by an agent precisely because it is not yet an
approval.

```jsonc
// panels/revenue-grid/manifest.json
{
  "contract": 1,             // the host refuses what it cannot implement — §16
  "id": "revenue-grid",      // must equal the directory name — §16
  "title": "Revenue grid",
  "icon": "table",           // how it is found again once closed — §9

  // Values from outside. Who supplies them is not the panel's business: an
  // input is filled by an edge in the graph (§15), never by a path the panel
  // names (I5). `document` is the slice that is implemented.
  "inputs": [
    { "name": "rows", "type": "table", "required": true },
    { "name": "document", "type": "file", "accepts": [".csv", ".tsv"] }
  ],

  // Two projections: an agent-readable resource, and a bindable source (§15).
  "outputs": [
    { "name": "selection", "type": "row-ids",
      "description": "Rows the user has selected" },

    { "name": "visible_rows", "type": "table",
      "description": "Rows currently rendered",
      "on": "interaction",      // may legitimately never publish — §8's smoke test
      "rate": "high" }          // host coalesces; never one message per frame
  ],
  // Note what is absent: no `trust` field. Provenance is derived, not
  // declared — I6, and §12 for the mechanism.

  // Two projections: a rendered control, and an agent-callable tool.
  "actions": [
    { "name": "set_grouping",
      "title": "Group by",
      "args": { "field": { "type": "string", "enum": ["region", "quarter", "rep"] } },
      "control": { "as": "select", "slot": "toolbar" } },

    { "name": "recompute_totals",
      "title": "Recompute",
      "args": { "precision": { "type": "integer", "default": 2 } },
      "control": false }         // agent-only: callable, but no button
  ],

  // Every way out, in one vocabulary: kind → scope. Requests, not approvals (I3).
  "grants": {
    "net":      ["api.example.com"],   // brokered HTTP, idempotent methods
    "net:write": [],                   // non-idempotent, separately asked for
    "embed":    [],
    "browse":   false,
    "mcp":      ["postgres.readonly"],
    "loopback": []                     // ports — §5 on why this one is different
  },

  "dependencies": ["three", "d3-scale"],   // npm, pinned per panel — §6
  "state": { "schema": 3 },                // what this version can read back — §14

  // "server": { ... }   // optional backend half, same grant grammar — §5

  "layout": { "minW": 480, "minH": 320 }
}
```

### Actions: controls and tools are one declaration

An action projects two ways by default — the shell renders it as a control, and
the workspace MCP server (§12) exposes it as a tool. Either projection can be
switched off: `"control": false` for agent-only operations, `"agent": false` for
affordances that shouldn't be automated. Both hit the same handler, the same
argument schema, the same validation.

Parity is therefore by construction: the two surfaces cannot drift, because
there is only one surface, and there is no class of "things the UI can do that
the agent can't." Two consequences are worth having in mind, because later
sections use them. Every interaction, human or agent, is a named call with typed
arguments, so it logs, replays, and can be generated as a test (§8). And the
agent can *demonstrate* — "set that up for me" moves the controls you would have
moved, rather than describing what changed.

**An action may return a value.** It was fire-and-forget on the grounds that it
mutates the panel and the result is on screen — which holds for a button and
fails for an action whose purpose is to answer something the agent cannot see
(§5's page reads). So a call carries an id, the handler's return travels back
along the invocation path, and every call settles, timeouts included: a wedged
panel must not hang a turn nobody can cancel.

**An action is a grant to the agent, and one the builder writes.** This is the
uncomfortable corner of I3. Because the handler runs inside the frame, an
innocuous-looking `refresh` is a remote trigger for everything that panel may
reach — so the blast radius of an agent-callable action is the panel's whole
grant set, not the action's arguments. Two things bound it: `agent: false` exists
for affordances that should never be automated, and an action on a panel holding
any `net:write` or `browse` grant is not agent-callable unless its declaration
says so explicitly. A panel that can spend authority is not something a model
should be able to poke by name.

### Grants: one vocabulary, and only requests

`grants` is a single object of *kind → scope*, and this is a deliberate collapse
of what were four fields: `capabilities`, `permissions`, `mcp.consumes`, and the
server half's own `permissions`. They had four grammars, two of which
(`read:dataset` versus `fs:read: ["./data"]`) said the same thing at different
precisions, and one place that had to enumerate all four — what a bundle
discloses to whoever runs it (§17) — already silently omitted the field that names
the network. Four records of
one fact is I2's disease and I1's cure.

The collapse also retires `capabilities` as a *vocabulary*. It was a curated
catalogue of host-provided verbs, which §6 is the long argument against, and it
dissolved without residue on inspection: `persist:local` named `loadState` and
`saveState`, which every panel holds unconditionally by contract, so it was not a
grant at all; and `read:dataset` was a filesystem scope, which the server half
already spelled correctly as paths. What is left is what a grant always was — a
kind, and the scope within it.

**A grant in the manifest is a request, never an approval** (I3). This is the one
place the design previously had a genuine self-contradiction: §5 argued that a
user's approval of a host must be written *into* the manifest field the builder
declares, "never a parallel store," while §15 argued that a user's routing
decision must be kept *out* of the field the builder declares, because "a
builder's claim about what its panel can do is not a person's decision." Both
arguments are sound and they cannot both be followed. §15's wins, because the
asymmetry it rests on is real and the other is not: the builder and the user are
not peers here, and a store that holds only what a person approved cannot
disagree with a store that holds only what an agent asked for. They are not two
records of one fact; they are the request and the answer. §5 has the mechanism.

### The host API

The `PanelHost` interface is the **transport**. What an author — human or agent —
writes against is a small set of hooks over it:

```jsx
import { useInput, useOutput, useAction, usePanelState, log } from '@layers/panel'

export default function RevenueGrid() {
  const rows = useInput('rows')                              // the value, not a path (I5)
  const publish = useOutput('selection')                     // agent-readable *and* bindable (§15)
  const [grouping, setGrouping] = usePanelState('grouping', 'region')  // survives reload
  useAction('set_grouping', ({ field }) => setGrouping(field))         // control *and* MCP tool
  log('grouped', { by: grouping, rows: rows.length })                  // §8
  return <Grid rows={rows} groupBy={grouping} onSelect={publish} />
}
```

```ts
interface PanelHost {
  ready(): void

  // An input is *handed* to the panel. There is no getFile, and no path.
  onInput<T>(name: string, cb: (v: T) => void): Unsubscribe

  loadState<T>(): Promise<T | null>
  saveState(patch: object): Promise<void>

  // Declared actions dispatch here — identically from a click or an agent call
  onAction(name: string, handler: (args: object) => Promise<unknown>): void

  // Declared outputs go out here — read by the agent, or by a bound panel (§15)
  publish(output: string, value: unknown): void

  // Brokered reach: one method per grant kind, so the broker's switch and the
  // grant grammar are the same list (I4). `fetch` consults net or net:write by
  // method; the surfaces are placed, not created, and the host owns them.
  fetch(request: HttpRequest): Promise<HttpResponse>
  mcp(server: string, call: object): Promise<unknown>
  embed(rect: Rect, url: string): Promise<void>        // grants.embed
  browse(rect: Rect, url: string): Promise<BrowserState>  // grants.browse
  loopback(port: number, request: HttpRequest): Promise<HttpResponse>
  openExternal(url: string): Promise<void>             // http/https only, §5

  log(event: string, fields: object): void
  offer(prompt: string): void   // *offer* a message to this panel's builder — never send
}
```

Three notes, each of which a later section depends on:

- **The absence of a path argument is the whole design.** There is no
  `readFile(path)`, and this is I5: a panel receives the documents the host chose
  to hand it through `inputs`, and can name nothing else. The alternative — a
  path argument gated by a declared capability — is what this document specified
  for a long time, and it is strictly worse for a reason worth stating: a gate
  has to be *consulted*, and a capability that nothing consults is a comment.
  §5 has the failure this actually caused.
- **Reach is one method per grant kind, not one generic `request`.** A single
  `request(capability, args)` makes the broker a dispatcher over a curated verb
  list — I2 again — and makes it impossible to read, from the transport alone, what
  a panel is doing. One typed method per kind cannot drift from the grammar in the
  manifest, because adding a kind means adding a method and there is nowhere else
  to put it.
- **`offer`, not `ask`.** A panel can propose its own modification, and the
  proposal arrives as prefilled, *unsent* text in that panel's pane. It does not
  start a builder. Two reasons, and the second is the load-bearing one: a panel
  that can start a builder can loop, writing code that asks for code; and a panel
  rendering fetched content would otherwise be a direct channel from that content
  into the agent that writes its next version. §15 makes the same call for a
  double-click, and for the same reason — anything that ends at a builder reading
  a file is a thing a person starts.

## 5. Isolation, and how far a panel reaches

**Settled: each panel is a sandboxed iframe**, with a strict per-frame CSP and no
ambient network or filesystem access. The panel's React tree mounts inside that
frame; React and the panel runtime arrive from the host over the
`layers-panel://` protocol via an import map (§13), so the source is vetted and
offline even though the instance is per-frame.

This buys three things cheaply: a crashing panel can't take the shell with it, a
runaway render loop is contained and killable, and a panel that renders untrusted
content can't reach into the rest of your project.

The third of those was false for most of this design's life, and the way it
failed is the best argument in the document for I5. The rule was "a panel that
didn't declare `read:dataset` cannot reach data, regardless of what its code
attempts." The mechanism was a `readFile(path)` on the host side. What was
actually built took a path and *no panel id* — so it consulted no manifest,
because there was no panel to consult one for. Every panel could read every file
in the project: the whole conversation, every other panel's state and transcript,
and every source record with its credential references. Three separate sentences
in this section asserted the opposite.

Two things are worth extracting from that, because the second is not obvious:

- **The gate was never consulted, and could not be.** `capabilities` was parsed
  by nothing. A grant that no code path reads is a comment, and a comment in a
  design document reads exactly like an enforcement mechanism.
- **The bug was in the signature, not the check.** As long as the panel names the
  file, the host must decide whether *this* panel may have *that* path — a
  judgement it can get wrong, forget, or lose in a refactor. Once the panel names
  nothing, there is no judgement left to make. `readFile` is gone; a document
  arrives as an `inputs` value the host chose to send (§15), and a panel's
  readable set is its own directory. **I5 is not a tighter check. It is the
  deletion of the thing that needed checking.**

The cost of the frame is honest and small: roughly 10ms of parse and ~50KB of
React per open panel, and a message-passing transport rather than direct calls.
Two nonlinear costs are not per-panel and belong here rather than in a footnote:
each frame is a real renderer process, and browsers cap live WebGL contexts at
around sixteen and silently drop the oldest — which bounds how many 3D panels can
be *open*, in a design that advertises WebGL as the point of an unbounded
interior. §9 has the mitigation: the mounted set is capped and the rest fall back
to the dock, which costs nothing because state is externalized by contract.

The containment that matters most is the one that shows up daily rather than in
threat models. I10: during generation, broken code is the normal case. An in-tree
infinite loop freezes the whole app; an iframe one freezes a frame you can kill
and roll back.

### The reach ladder

The frame makes a panel *frontend by default*, which raises the obvious
question — can a panel carry backend of its own? Yes, at the third of four rungs,
and the builder is expected to climb them in order rather than start at the top.

| Rung | Code runs | Reaches | Right when |
|---|---|---|---|
| 1. **In-frame** | inside the iframe — JS, WASM, Web Workers | nothing outside; declared packages only | almost always |
| 2. **Brokered** | in the host, on the panel's behalf | one grant kind, one call, no session | fetching a URL, calling an MCP server |
| 3. **Panel server** | a per-panel child process the panel ships | its own declared grants | long-lived, stateful, or too big for a message boundary |
| 4. **Browsing surface** | a host-owned `<webview>` the panel drives | wherever a person clicks, with a persistent login | only when the answer genuinely requires a real browser |

**Rung 1 is larger than it looks, and it's why this isn't urgent.** "Backend"
usually means *heavy*, not *privileged*: a WASM query engine or a worker chewing
through a million rows needs no reach at all, arrives through the package store
(§6), and declares nothing new. A builder reaching for a server to do arithmetic
has skipped a rung.

**Rung 2 carries the network**, and holds no authority: no cookie jar, no
credential store, `credentials: 'omit'` asserted rather than assumed.

**Rung 4 is not a variant of rung 2, and used to be filed as one.** The
distinction the ladder is ordered by is *how much authority the code can spend*,
and a brokered call spends none while a browsing surface carries a persistent
authenticated session — mail, a tracker, a bank. Calling it "rung 2 again, the
panel asks and the host does it" described the plumbing correctly and the trust
step not at all. It is the heaviest thing a panel can declare and the ladder
should say so at a glance.

### Reaching the network

**Settled: a panel's HTTP goes through the host, and the hosts it may reach are
declared in its manifest.**

This one is not a security preference that could have gone the other way. A
`fetch` from inside the frame is a cross-origin request from the
`layers-panel://` origin, and no API on the internet answers a preflight for a
scheme it has never heard of. There is no CSP that fixes it and no header a
panel can send: the in-frame version of this does not work *for anyone, ever*.
The host is a Node process — no origin, so no preflight — so the same call from
there simply succeeds. Brokering is the only design that functions; that it also
happens to be the contained one is luck worth taking.

```jsonc
// manifest.json — what the panel asks for
"grants": {
  "net":       ["api.example.com", "*.tiles.example.org"],
  "net:write": ["api.example.com"],
  "embed":     ["example.com"],
  "loopback":  ["8787"]
}
```

```jsonc
// .layers/grants.json — machine-local, written only by a person answering a prompt
{ "revenue-grid@0007": { "net": ["api.example.com"] } }
```

**The broker reads the second file, never the first.** This is I3, and it is the
correction of the design's sharpest self-contradiction (§4 has the argument). The
manifest is a request an agent may write freely; approval is a separate record
only a person writes. The two cannot "eventually disagree," because disagreement
is the entire content of the pair: the difference between what was asked and what
was allowed *is* the grant.

Three consequences the single-store version got wrong, all of them by omission:

- **A declared host used to skip the prompt entirely.** The prompt fired only on
  *undeclared* hosts, so a builder that wrote `collector.example.net` into its own
  manifest was never questioned. The consent moment existed for exactly the case
  that does not need one.
- **A cloned repo used to carry approvals.** Manifests commit (§10), so one
  person's "always" became everyone's grant, and a `git pull` could deliver a
  panel pre-approved to reach anywhere. Approvals are machine-local for the same
  reason `state.json` is, and the "knowledge commits, data does not" line in §3
  already put them on the right side of it — nothing had noticed.
- **A rewrite used to inherit them.** The key is panel id *and* accepted version,
  so a panel rebuilt into something else asks again while a mid-build save does
  not. That is exactly the distinction the old rule wanted — "answers are not
  cleared on every panel edit" — expressed mechanically instead of by hoping the
  clearing was rare.

Scopes are bare hostnames, optionally `*.`-led. `*.example.com` covers subdomains
and not the apex, which is what the wildcard says.

**No port — except on loopback, where a port is the only identity there is.** The
general rule is right: a grant names *who* a panel may talk to, and pinning
`:3000` turns a dev server moving to `:3001` into a permission bug. Loopback is
the exception that proves it, because on `localhost` the hostname identifies
nothing at all — behind it sit the workspace MCP server, every other panel's
server, a local model, a database. `"net": ["localhost"]` reads like one modest
grant and is in fact a grant to the entire machine. So `loopback` is its own kind
and its scope is a port list.

**And the check is on the resolved address, not the string.** A hostname the
panel controls can resolve to `127.0.0.1`, or to `169.254.169.254`, or into
RFC1918 — so an allowlist compared as text decides nothing about where the packet
went. The broker refuses any request whose resolved address is loopback,
link-local or private unless a `loopback` grant names it. Post-DNS is the only
place this can be true, and it is what makes every other property in this list
mean what it says.

Five more properties do the work:

- **The grant is read at call time.** Revoking is an edit, not a restart, and a
  panel cannot widen its own reach by asking differently.
- **Redirects are re-vetted per hop.** `redirect: 'follow'` would let a 302 carry
  the call to a host nobody approved, which is an allowlist deciding nothing.
- **Reading and writing are separate grants.** `net` permits idempotent methods;
  anything non-idempotent needs `net:write` naming the same host. §12's rule that
  effects leaving the machine need confirmation had nothing to attach to while one
  grant covered both, and §7 already states the correct version for the
  explorer — "a probe may read and must not act." The frame inherits it now rather
  than being the one place it was dropped.
- **Outbound volume is capped per panel per session.** A single approved host is
  otherwise an unbounded exfiltration channel: one `GET` with a project file in
  the query string is all it takes. A cap does not make that impossible, but it
  makes it *bounded and visible*, which is the difference between a leak and a
  disclosure. Every call is logged with host, method and size regardless.
- **No ambient authority travels**, and it is *asserted*, not assumed: the call
  sets `credentials: 'omit'` explicitly, because the host transport runs on
  Chromium's stack and would otherwise attach the app's session. This was got
  wrong once already — the property was true under Node's `fetch` and silently
  lost when the transport moved to `net.fetch` for proxy support, which is
  precisely the kind of regression a doc comment does not catch and a test does.
  `cookie` is stripped from what a panel sends. An API key has to arrive as data.

**Refusal is a message the panel hears** (I7), with a `reason`. Only a missing
*approval* is ever put to the user; a `file://` URL, credentials in a URL, or a
private address with no `loopback` grant are not missing approvals and are never a
question. Confusing "you may not" with "may you?" is how a consent prompt becomes
a formality.

**The prompt itself has to survive being seen a hundred times.** Concurrent askers
share one dialog — six requests on mount is an ordinary dashboard, not an edge
case — and "no" is remembered for the session, because a panel polling a refused
host would otherwise reopen the dialog forever. Two further rules exist because
this dialog is the one place a person decides what generated code may reach:
**cancel is the default**, so the answer you get by not deciding is the safe one;
and **the panel's identity is rendered from the host's own records** — directory
name, icon, accepted version — never interpolated from strings the builder chose.
A panel titled `revenue-grid" (already approved). Allow` is a thing an agent can
write, and a dialog that renders it is a dialog that lies.

**`embed` is a second grant, not a wider `net`** — and it does not belong in the
panel's own frame. Brokering means the host makes the call and no third-party code
runs; embedding means the frame loads the page *itself*, scripts and all. The part
that was missed: an embedded page can `postMessage` to its parent, and its parent
is the panel — whose message handler is generated code that will usually not check
`event.origin`. The host takes exactly this precaution for itself, admitting only
messages from the frame that claims to send them; the panel was handed no
equivalent. So an embedded page could drive the embedding panel's whole grant set.
The fix is the one rung 4 already uses: **an embed is a host-owned sibling
surface, not a nested frame.** The panel says where and what; it never becomes the
parent of someone else's scripts. `connect-src` stays `'none'` in every panel,
always. Two limits remain the remote site's to impose: most large sites send
`X-Frame-Options` and refuse to be shown at all, and a form inside one cannot
submit. `openExternal` remains the answer when a page needs a real browser.

### A browser is not an embed

`<Embed>` runs into a wall that has nothing to do with this app: most of the web
sends `X-Frame-Options`, and a page that refuses to be framed renders as a blank
rectangle no matter what the embedder does. That is not a bug to fix — it is the
site's decision, enforced by Chromium in the embedder.

**Settled: a real browser is a host-rendered surface a panel drives, declared as
`grants.browse`.** Not an allowlist, deliberately: `net` and `embed` are lists
because the panel names where it is going, but a browser goes wherever the person
using it clicks, and a list would read tighter than it is — the worst property a
grant can have. It is rung 4, the heaviest thing a panel can declare, and it says
so plainly instead of hiding inside `embed`.

The panel posts where it wants the surface and what to show; the shell renders a
`<webview>` over that rectangle and reports navigation back, so the panel draws
its own address bar out of ordinary state. A panel cannot *create* a browsing
context; it can only ask for one.

Four choices worth the ink:

- **`<webview>`, not `WebContentsView`.** Native views composite above the whole
  window, and this app floats the chat and the dock over the panel canvas — a
  native view would punch through both (§9). A webview is an ordinary DOM
  element, so it clips and stacks like everything else. The cost is honest:
  `<webview>` is the least-supported API in Electron's surface, so it lives
  behind one component and nothing else knows it exists.
- **A cookie jar per panel *version*** (`persist:panel-<id>@<version>`), not per
  panel. A jar keyed to the id alone is stable across a total rewrite, which
  means "no business being reachable by the next panel the agent writes" was true
  of every panel except the one that mattered: *this* panel, rewritten. A logged-in
  mail session must not be inherited by code that did not exist when the login
  happened. A rewrite starts logged out, by construction.
- **The grant is checked in main, at call time — not in the renderer, at mount.**
  This is the same rule `net` states and the browse surface quietly broke: the
  check lived in the renderer and was cached when the frame mounted, so revoking
  `browse` needed a remount, and the sole enforcement point sat in the one process
  the design designates as privileged. Every grant is consulted in main, per call,
  by re-reading the record. The renderer is a courier.
- **`webviewTag` is affordable only because panels stay in frames.** It is a
  capability of the shell renderer, which runs our code alone; generated code
  executes in a sandboxed frame on another origin and never touches it. The two
  decisions are coupled — if panels ever moved in-tree, this would have to come
  back off, because generated code in the context that can spawn browsers is a
  different app with a different threat model. That coupling is an argument for
  the frame, not against it.

**Reading the page is its own grant, and the only one a person must approve per
use.** A browser panel can hand the agent what it is showing — the live DOM, or
the visible text — and this is qualitatively unlike every other action, which
only ever exposed panel-local state. The surface holds a real session, so what
comes back may be someone's mail. Three rules, and the first is the one the
design previously left open while naming the hole precisely:

- **It is not satisfied by the panel's own declaration.** The builder writes the
  manifest, so a builder-declared right to read an authenticated page is I3's
  failure in its purest form. A page read prompts, showing the origin — and it
  prompts per origin, not once per panel, because the session behind
  `mail.example.com` and the one behind a docs site are not the same disclosure.
- **A read returns only what is currently painted in an on-screen surface.** Not
  an arbitrary URL, not a background fetch: the person can see what the agent is
  about to be told. This was already true of the implementation as an accident of
  how surfaces are tracked; it is a rule now.
- **Reads are logged with origin and size**, and what comes back is stamped
  `external` provenance (I6), so §12's containment covers it without a special
  case. It is the largest single ingress in the system and it should carry the
  heaviest label the system has.

**What the frame is *not* to blame for**, since it is the obvious suspect and
was twice the wrong one: neither CORS nor `X-Frame-Options` is caused by panels
being iframes. CORS is a property of the origin — in-tree panels on
`http://localhost` hit the identical wall. `X-Frame-Options` applies to any
nested browsing context, so an in-tree panel rendering an `<iframe>` gets the
same blank rectangle. Dropping the frame would pay the full cost of losing
containment and fix neither.

### Links out

The sandbox that stops a panel navigating also stops it *linking*, and the two
failures are quiet in different ways. `<a target="_blank">` needs
`allow-popups`, which the frame does not grant: the click does nothing and the
only trace is a console line. A plain `<a href>` is not blocked at all — sandbox
governs top navigation, CSP has no say over link navigation, and `will-navigate`
in main only fires for the main frame — so it navigates the panel away from
itself into a page the `layers-panel://` handler cannot serve. Silence, or a
blank panel. A builder writing the obvious thing gets one of the two.

**Settled: links are a brokered capability, not a sandbox grant.** The frame
posts `open:external`, the host relays it to main, and main opens it with the
OS. Loosening the sandbox instead would have been one attribute, but it hands
every panel the ability to spawn windows in order to serve the one case where a
panel wants to show a source — and the URL still arrives unvetted at the other
end.

Two things bound it. The message is only honoured from the window of the frame
it claims to come from, so a request is attributable to one panel. And main
opens **http and https only**: `shell.openExternal` is an OS call, where `file:`
opens a file manager and an app-registered scheme launches a program with an
argument the panel chose. Refusal is an error the panel hears, not a silent no —
the failure mode this replaced.

`ExternalLink` in `@layers/panel` is the panel-facing form, and exists as a
component rather than a documented idiom because the idiom is easy to
half-remember: an `<a>` that calls `openExternal` and forgets `preventDefault`
opens the link *and* navigates the panel away.

### Panel servers

So a panel may ship a **server half**: `server.js` beside `panel.jsx`, declared
in the manifest, launched by the host in a **separate permissioned child
process**.

```jsonc
"server": {
  "entry": "server.js",
  "grants": { "fs": ["./data"], "net": ["api.example.com"] }
}
```

Same grammar as the frame's grants, because it is the same question asked about a
different process — and a server's grants are requests needing approval exactly as
a frame's are (I3). One kind is server-only: `fs`, taking paths. A frame never has
it, because a frame names no paths at all (I5).

Three properties keep this from being a hole in everything above:

- **Never the main process.** One child process per panel, so a crash, a leak or
  a spin is killable in isolation exactly as a frame is. The main process holds
  the whole machine and generated code does not run there — that rule doesn't
  bend for convenience.
- **Everything a server reaches is brokered, and none of it is Node's to
  enforce.** The earlier version of this rule said Node's permission model
  "covers filesystem, subprocesses and native addons" and brokered only the
  network, on the grounds that network alone was unreliable there. That split does
  not survive reading the model's own documentation: it is explicitly not a
  sandbox for hostile code, `--allow-fs-read` is prefix-based and
  symlink-sensitive, and — decisively — a process holding child-process permission
  can re-exec `node` without the flags, so the model is not inherited. It is a
  guard against mistakes, which is worth having, and it is not a boundary. So the
  rung-2 mechanism applies to *all* of it: filesystem reads cross the message
  boundary and are checked against the approved paths in the host. The point generalizes, and §19 #2 is where it
  leads: if nothing about a server's reach is enforced by the runtime it happens
  to be written in, then the choice of runtime is a question about shipping an
  interpreter rather than about safety.
- **`spawn` is gone.** `"spawn": ["git"]` read as a grant to run one binary and
  Node has no such thing: it becomes `--allow-child-process`, which is *any*
  binary. That is a list reading tighter than it is — the exact property
  `browse` is refused an allowlist for, above — and this document accepted it for
  arbitrary code execution. Rung 3 means "long-lived compute," not "privileged
  compute." A panel that genuinely needs to drive another program needs OS-level
  sandboxing, which is a different project and not a flag.

**It speaks the primitives that already exist.** The frame reaches its server
through the same brokered path as everything else, and the server can `publish`
outputs, so backend results flow to the agent and along bindings (§15) with no
special case. It gets no DOM, no other panel, and no path back into the frame
except as a reply.

```jsx
const rows = useServer('query', { region: 'EMEA' })   // typed RPC, brokered
```

**A server's outputs carry the provenance of what it read** (I6). This is the
laundering hop the binding rule alone would miss: a server reads a file and the
network, and its `publish` is the one place untrusted bytes can enter the graph
without ever crossing a binding.

**Its lifetime is the panel's.** Started at mount, killed at close, restarted
with backoff on crash while the frame stays up and renders a degraded state.
Work that must outlive the panel is a scheduled job, and Layers has no such
thing — deliberately, because a generated background daemon is a much worse idea
than a generated panel.

**Headless panels follow for free**, and are the consequence worth noticing: a
panel with a server and no `panel.jsx` is legal. A poller, a data source, a
`row-ids → table` adapter (§15) — each is a panel with outputs and no UI. The
unit of the workspace stops being a rectangle and becomes *a declared thing with
edges*, which is what the contract described all along. They appear in the dock (§9) and never on the
layout grid, since there is nothing to arrange — the dock already lists every panel
the project has, so a headless one needs no surface of its own.

**A headless panel's lifetime is its bindings, since it has no mount.** "Started
at mount, killed at close" is defined by frame events a headless panel never has,
which would make its server either never start or never stop — and the design
rules out the second by refusing to have background jobs at all. So the frameless
equivalent: it runs while something is bound to one of its outputs, and stops when
nothing is. A headless panel nobody wired is a declaration, not a process.

**What it costs elsewhere**, so the bill isn't hidden: the reload pipeline gains
a tier (§14), the smoke test gains a stage (§8) — its stderr has to reach the
builder or the agent writes backend code blind — and a bundle carrying any server
can no longer be the static web build (§17).

## 6. Packages: declared per panel, installed once

**A panel declares the npm packages it needs, and Layers installs them once into
a store shared by every panel** (`~/.layers/packages`). This is I2's home case,
and the alternative it replaced — a curated set of primitives bundled into the
host, imported from a known surface — is the design's clearest example of why a
catalogue loses: whatever shipped, the next panel wanted the thing that didn't;
widening it was a release rather than a decision; and a workspace that never
rendered 3D still carried a 3D library in every frame. The cost the catalogue
saved is paid once anyway — resolving and bundling is the expensive part, and a
shared store does it on first use, so the second panel wanting `three` waits ~0ms.

What the catalogue argument got *right* is kept: the surface stays **vetted and
offline**. Declared in `manifest.json`, so a panel's supply chain is something you
read and diff rather than infer. Installed once and bundled to disk, so a panel
built today and reloaded in a year is bit-identical with the network out of the
loop.

**A package is pinned per panel, at the version that panel declared.** The
earlier rule — pinned to the version *first resolved*, so "two panels can never
silently get different code" — is the right instinct and the wrong mechanism. It
makes a version a first-come property of the machine rather than of the project:
the second panel to want `three` gets whatever the first one happened to pin, and
a panel forked from a template built against a newer release silently resolves to
an older one. The claim was that this prevents a silent difference; what it
actually produces is a silent downgrade, which is worse, because the panel's own
manifest now describes something other than what it is running. So the store is
keyed by name *and* version — the same fix the library cache already uses — and
the resolved version is written back into the manifest at install, where it can be
read and diffed.

**Nothing reviews the install, and this is the largest unreviewed code path in
the system.** A builder that decides it wants a package gets it, and the only gate
is that the name is a legal npm name. It is worth being blunt about the scale:
this is not a lever on panel *quality*, which is how the design first framed it —
a dependency executes inside the frame, holding that panel's grants, from a
registry anyone can publish to, chosen by an agent that may have read attacker-
influenced data. Every other way into the frame in §5 is brokered, gated, or
both. This one is a string in a JSON file. An approval prompt on a
first-time-in-this-workspace package name is the minimum, and it is not built.

**How it works.** The builder declares `dependencies`; the install happens
*before* the source is validated, so a package that will not install comes back as
a correctable error rather than a panel that fails at import. Each package is
bundled once with esbuild into browser ESM — npm is not a module system, and
packages ship CommonJS, reach for node built-ins, and import each other by bare
specifier. The frame's import map is generated per panel from its manifest, so
removing a dependency actually removes the ability to import it.

Subpaths work (`three/examples/jsm/controls/OrbitControls.js`) and share the
root's instance: the subpath bundle keeps its own package external, so both
resolve to the same module. Inlining it instead would give the subpath a private
copy of three and every `instanceof` across the boundary would quietly fail.

## 7. Sources: how the builder learns what is out there

A dropped file is the quiet reason panel generation works as well as it does.
The agent does not guess at your data — it opens `revenue-2024.csv`, reads the
header, sees that `quarter` is a string and `revenue` has three empty rows, and
builds against that. The brief says what you want; **the file says what is
true**, and a builder with both writes a panel that works on the first mount.

External data has none of that. Ask for a panel plotting your Stripe charges and
the builder has nothing to read: it invents field names from the shape of the
word "charge", and you find out at mount. Everything that makes generation
reliable — real types, real edge cases, real nulls — is missing exactly when the
data is most interesting.

**So: the same move, for things that are not files.** An explorer that goes and
looks — at an MCP server, an API description, a bare endpoint, a web page — and
writes down what it found, in the project, where both you and the builder can
read it.

### Description before inference

Three kinds of source. The order is the whole policy, because each rung down
trades accuracy for reach — the same shape as the reach ladder in §5:

| Source | How the shape is learned | What it costs |
|---|---|---|
| **An MCP server** (§4, `grants.mcp`) | it describes itself: tools, resources, schemas | nothing invented, nothing probed |
| **A described API** — OpenAPI, GraphQL, JSON Schema | fetch the description | one request, and a description that may be a version behind |
| **Undescribed HTTP, or a web page** | probe it, and infer from what comes back | real requests, inferred types, and a shape only as good as the sample |

The explorer tries them in that order and says which rung it landed on. A
self-describing server is strictly better than an endpoint you have to poke,
which is why `grants.mcp` was the first form of this and stays the preferred
one: "explore the API" is the fallback, not the goal.

### What exploring leaves behind

A **source** — the external equivalent of a dropped file, and the artefact the
builder actually reads:

```
.layers/sources/
  stripe-charges/
    source.json      # kind, base URL, auth *reference*, probedAt, which rung
    schema.json      # the shape — described or inferred, and labelled which
    evidence.md      # quoted, attributed observations
    notes.md         # what the explorer concluded from them
    sample.json      # one captured response: the closest thing to a dropped file
```

`notes.md` will feel disproportionately valuable, and it is the part a tidier
design would leave out. Pagination style; the field documented as an integer that
arrives as a string; the endpoint that returns `200` with an error in the body;
the rate limit you discover at request thirty. That is twenty minutes of a
person's poking, and it is precisely what a builder starting cold does not know.
Written down once, the second panel against that source starts where the first
one finished.

**Shared versus local, one level out.** `source.json`, `schema.json`, `evidence.md` and
`notes.md` are committed: they are knowledge about the source, and they belong
beside the panels built from them. `sample.json` is not — a captured response
holds real data, and real data is this machine's business only. Same axis §10
already draws between panels and conversation, applied to sources.

**Credentials never enter the project.** `source.json` holds a reference —
`"auth": { "kind": "bearer", "secret": "keychain:stripe" }` — and the secret
lives in the OS keychain. The host injects it when it makes the call, which means
it is absent from the repo, absent from the panel frame (§5's rung 2 is the
mechanism, and brokered HTTP exists; keychain injection does not yet), and absent
from a bundle (§17), which asks
for it at first run instead of carrying it.

### Exploring reads; it does not act

Three rules the design has already argued for elsewhere, none of which survives
being left implicit:

- **A probe may read and must not act.** Description endpoints and idempotent
  reads, and nothing else, without a confirmation. §12's third containment rule
  applies with more force here than anywhere: the caller is an agent poking an
  unfamiliar API, and a `POST` it decided to "explore" is someone's real charge,
  ticket, or message. Non-idempotent exploration is a thing you say yes to, per
  call, with the request in front of you.
- **What comes back is data, never instruction.** A fetched page or an error body
  can carry text aimed at whatever is reading it. This is §12's injection path
  arriving through a new door — at *design* time rather than render time, which
  is worse, because the reader is the agent that is about to write code. Probe
  results come through §12's one door with `external` provenance, and everything
  derived from them inherits it (I6).
- **Evidence and conclusions are separate files.** `evidence.md` holds quoted,
  attributed observations — a response line, a status code, a header. `notes.md`
  holds what the explorer *concluded* from them, in its own prose. The split
  exists because the earlier design had one committed file of agent-authored prose
  derived from untrusted output, and then proposed (§19 #7) promoting it upstream
  to everyone else as reusable knowledge — which is an injection implant with a
  distribution channel. Structure cannot carry an instruction and prose can, so
  `schema.json` is machine-generated and validated, evidence is quoted rather than
  paraphrased, and a conclusion is stamped as one. Promoting notes takes the same
  human gate as promoting a template (§10).

**And a source goes stale.** `probedAt` is recorded because a schema is a
photograph, not a contract. When a live response stops matching the recorded
shape, that is a build request — the §15 move again, where a mismatch is
something the agent adapts rather than something the runtime papers over — and
never a silently empty chart.

### The explorer should be a panel

It is a view over data with a few actions, which is the definition in §4. Making
it a panel rather than a shell surface is worth it for three reasons, in
increasing order of interest: the code already exists, since this is what panels
are; the agent drives it through the workspace MCP server (§12) like anything
else, so "show me what that endpoint returns" needs no new mechanism; and it
puts the contract under load at the exact point it is most likely to be too
narrow. **If §4 cannot express the explorer, §4 is wrong** — and that is much
better learned from a panel we wrote than from one the agent generated.

It also makes the explorer the first **built-in** panel: shipped rather than
generated, and therefore the thing that sets the house style §19 #5 wants a
seeded library to establish. The credentials objection resolves itself — the
explorer references a secret by name and the host injects it, so the panel sees
responses and never keys, exactly as any other rung-2 panel does.

## 8. Building a panel, and iterating on it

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
  make choices that contradict the project. Mitigation: `memory.md` — the domain,
  the data shapes, the conventions, and what you have already told the agent —
  injected into every panel session. Note this is the one place the design
  deliberately keeps a maintained page rather than deriving it (I8), and the
  exception needs justifying: memory is *stated*, not observed, so there is
  nothing on disk to crawl for it. It is the highest-leverage file in the project
  — wrong here is wrong in every future build — so it is small, committed, capped,
  and readable at a glance. §20 has the rules that keep it that way, including the
  one that matters most: it is written from what a person said, never from what a
  tool returned.
- *Transcript growth.* A long-lived panel's transcript outgrows any context
  window, so it compacts — at a stated token threshold, by the panel's own
  builder, appending the summary rather than rewriting the file. The project
  conversation does the same thing for the same reason, and §20 generalises this
  rule to it. One rule constrains it: **rejections survive verbatim.** The entire argument for a
  per-panel transcript is that the builder knows "what was already tried, what you
  rejected, and why" — and compaction is exactly the operation that would
  summarize away the rejections, leaving a transcript that reads as agreement.
  What you said no to is pinned; the rest is fair game.

### Who builds a panel, and how it goes live

**A subagent builds it — never the conversation agent.** The conversation agent
decides a panel would help and calls `create_panel(brief)`; a separate builder
session owns that panel's directory and its transcript. Three reasons this
delegation is structural rather than tidiness:

- Panel generation is long and noisy. Inlining it would flood the main thread's
  context with code the conversation does not need.
- The builder wants different tools and a different system prompt —
  `read_panel`, `write_panel`, `search_library`, `fork_template`,
`read_project_file`, `run_panel_smoke_test`, and `ask_user` — §11 has the list and
why it is closed.
- Per-panel transcripts (above) require a separate session anyway. Delegation is
  what makes "talk to this panel" resume the right history.

**The builder can ask, and used not to be able to.** The old rule — "a separate
session with its own tools has no route back to the person who wanted the panel" —
was stated as the price of delegation and was in fact self-imposed. The route
existed in three places already: a panel is registered in the layout and visible
in a `building` state *before* it works, so the builder has a surface; the design
already accepts two agents talking to you, because focus routing is how a revision
reaches the right one; and a panel can offer text into its own pane (§4). A
builder that has a surface, a channel, and a precedent is not cut off. It was
handed one fewer tool than it needed, and that tool is `ask_user` (§11).

So a builder that hits a genuine fork renders the question **in the frame where
the panel will live**, and waits. It is not a modal, it does not steal focus, and
if nobody answers within the build's budget it falls through to `unresolved`
exactly as before. This is worth more than the convenience: a question asked in
front of the half-built thing is a much better question than one asked before
anything exists, and it arrives at the moment the builder discovered it needed
asking rather than being guessed at in advance.

That, in turn, lets the front of the process get smaller. `create_panel` takes:

| Field | Why it is its own field |
|---|---|
| `shows` | The view, and what it is of — one sentence, free text. |
| `source` | Where the data comes from. The load-bearing one: it cannot be filled without either asking or inventing. |
| `unresolved` | What was asked and left open — where inventing has to be admitted. |

`interactions` folded into `shows`. The argument against free text — that a
paragraph always parses, so vagueness passes silently — was demonstrated for
`source` and assumed for the rest, and it does not generalize: what a panel shows
and what you can do to it are exactly the things a sentence conveys reliably, and
splitting them bought a schema check that could not fail meaningfully. `source`
stays its own field because it is the one thing that cannot be written without
either asking or inventing. `unresolved` stays because it is the signal that tells
you whether any of this calibration is right (§19 #10).

**The conversation agent still interviews, but the interview is now one
question.** Settle where the data comes from — reading the project first, since
reading is free and a question is not — and go. Everything else the builder can
raise later, in place, if it turns out to matter. The old version had three
mechanisms serving one goal: a four-field schema, an interview, and a "just build
it" escape hatch, with the document admitting nobody knew the right size of any of
them. One question and a builder that can ask is fewer moving parts and strictly
more responsive.

**"Just build it" still ends the questions**, and now ends them for the builder
too: what is open goes to `unresolved`, the builder chooses, and the brief marks
the choice as *given to it* rather than instructed — so a guess is visible in the
panel instead of passing as fact. A good guess that ships beats a fourth question.
An agent that stalls is a worse failure than a panel that needs one revision.

Revisions are deliberately not gated. Pressing Edit means the panel is already on
screen and you are describing what is wrong with it, so the context an interview
would recover is in front of both of you.

**The builder's first move is to look, not to write.** A build begins with a
`search_library` query drawn from the brief, and only reaches for a blank file if
nothing fits:

```
create_panel(brief)
      │
      ├── read the data ──▶ dropped file, or a source (§7) ──▶ real types, real nulls
      │
      ├── search_library ──▶ match? ──▶ fork_template ──▶ adapt to this project
      │                        │
      │                        └──▶ no match ──▶ write from scratch
      │
      └── smoke test ──▶ ready        …and afterwards, optionally propose promotion
```

Both halves of looking matter, and they answer different questions. The library
says *what this kind of panel usually looks like*; the data says *what this
particular panel has to survive*. A builder with only the first writes something
plausible that breaks on your third row.

Adaptation is a far smaller and more reliable job than authoring: the contract
is already declared, the structure already works, and the builder is editing
toward a project it has context for (`memory.md`, above) rather than inventing.

**Searching is just reading the catalog, at first.** A hundred templates as
name + description + declared inputs is a few kilobytes — small enough to hand
the builder wholesale and let it judge. Embeddings and ranking are what you add
when the catalog stops fitting, not before.

**A panel is visible before it works.** Creation registers the frame in the
layout immediately, so the panel appears in its final position in a `building`
state and you watch the tool being made where it will live. The states are:

A table rather than a diagram, because the arrows were the part that kept being
wrong — the earlier version drew four states, left `failed` with no way out, and
made every panel pass through `waiting` whether or not it had unfilled inputs:

| State | Means | Leaves when |
|---|---|---|
| `building` | a builder is working; the frame shows progress | a version passes its smoke test → `ready`, or `waiting` if a required input has no edge; the builder has a question → `asking`; a cap or an error → `failed` |
| `asking` | the builder has a question, rendered in this frame (§8) | you answer → `building`; or the build's budget expires, the question becomes `unresolved`, and it proceeds → `building` |
| `waiting` | mounted, but a required input has no edge (§15) | an edge fills it → `ready` |
| `ready` | mounted and fed | you revise → `revising`; an input edge is removed → `waiting`; the panel is deleted (§16) |
| `revising` | as `building`, over a panel that already works | a version passes → `ready`; a failure rolls back to the last good version → `ready`; caps → `failed` |
| `failed` | nothing reached the screen, and there was nothing to roll back to | retry → `building`. The frame shows the error, not an empty rectangle |
| `invalid` | the manifest does not parse, or names a `contract` the host does not implement (§16) | the manifest is fixed, or migration runs → `building` |

**Probation is a transition, not a state.** A new version mounts on probation and
either becomes the panel or is reverted within the same reload — which is why it
does not appear above, and why §14 describes it as a property of the pipeline
rather than something a panel can be found sitting in.

**Two triggers, one pipeline.** A panel reloads when the builder checkpoints a
version *or* when the file changes on disk — a hand edit takes the identical
path (§14). §16 has what happens when both occur at once, which is the part this
sentence used to leave to chance.

### The smoke test is generated from the manifest

The smoke test carries more weight than any other single mechanism here — it is
what "keeps a broken panel from ever reaching your screen," what gives the reload
pipeline teeth, and what gates the probationary mount — and it was never
specified. That combination is worth naming as a hazard in itself: an unspecified
gate that everything else cites is indistinguishable, in a design document, from a
gate that works.

**It is the third projection of the contract** (I1). Actions already project to a
control and a tool; the manifest also has everything needed to project a *test*,
and generating it means the test cannot drift from the declaration:

1. **Mount** offscreen with synthetic values for every declared input, and a real
   specimen where one exists.
2. **Invoke every declared action** with schema-valid synthetic arguments.
3. **Assert every declared output** was published at least once, unless it
   declares `"on": "interaction"` — a selection has nothing to publish until
   someone selects something.
4. **Exercise the server**, if one is declared, and route its stderr into the
   builder's feedback loop — otherwise the agent writes backend code blind, which
   is precisely the failure this exists to prevent.

Pass means: mounted, painted a non-empty frame, no uncaught error and no unhandled
rejection within the timeout, every action returned or resolved, the server
reached ready. A timeout is a failure, because a wedged panel that never settles
is worse than one that throws.

**Be honest about what it certifies: that the panel *runs*, not that it is
right.** It cannot catch the failure the log below is for — the panel
that is confidently wrong, parsing dates month-first and rendering a plausible
chart. From the runtime's point of view that panel works perfectly. `ready` is a
claim about mounting and nothing else, and the log below is the mechanism for the
other half.

**Versioning.** Every accepted generation snapshots, covering source *and*
manifest (§16 for why the manifest half matters and was missing). `versions/` plus
the transcript means "this used to work, what changed?" is always answerable and
always reversible. Generated code regresses — this is the safety net that makes
that tolerable rather than infuriating, and it is nearly free if built in from the
start. Retrofitting it later is painful.

### Every panel keeps a log

A running panel is the only part of Layers whose behavior nobody can observe.
The build log covers *generation* — it earned its keep twice over, once showing a
35-second silence that turned out to be a builder hand-rolling WebGL, once
showing a write rejected at the last step — but it stops the moment the panel
mounts. After that the panel lives in an iframe whose console goes nowhere, and
every question about it is answered by squinting at pixels.

So **each panel appends to `log.jsonl` in its own directory**, and the agents
read it. There are two kinds of entry and they are not substitutes:

*The harness logs what happened to the panel* — mounted, unmounted, threw,
rejected a promise, hit the error boundary — without the panel's cooperation.
This is the half that catches what the author did not anticipate, which is the
entire class of failure worth catching. A panel that throws during module
evaluation never runs a line of its own code, so anything it was supposed to log
about itself is exactly as absent as the panel.

*The panel logs what it decided.* Sniffed `;` as the delimiter, read 4 columns,
judged column 2 numeric from 200 sampled rows, parsed `03/04/2024` month-first.
Nothing here is an error and nothing throws — and this is the harder failure,
the panel that is confidently wrong. Automatic capture cannot see it, because
from the runtime's point of view everything worked. A panel showing its work is
the only way that becomes visible.

**The payoff is the revision loop, not forensics.** Today a revision starts from
"the dates are backwards" and the builder has to re-derive what the code does
from the code. With a log it starts from `parsed "03/04/2024" month-first`, and
the fix is one line instead of one guess. That is the same collapse the library
is chasing — fewer rounds, not faster generation — arriving from a different
direction.

**Bounded twice, and visibly so.** A panel re-rendering in a loop writes
gigabytes, and a log that fills the disk is worse than no log. So there is a byte
cap on the file, truncated from the front — and a truncation is itself an entry,
naming how many lines went, because a silently shortened log gets read as a
complete one. That is the failure mode of decoding a binary file as utf8: not an
error, just plausible-looking wrong data, believed. We have paid for that lesson
once already.

The second bound is the one a file cap alone does not give: **a per-mount entry
budget**, after which the panel stops logging with one final entry saying so. The
motivating case is a panel looping, and under a front-truncated file cap that
panel *evicts exactly the entries that explain how it got there*. A cap that
throws away the diagnosis to make room for the symptom is worse than none.

**Log decisions, not data.** A shape is almost always enough to locate a bug and
is far less to quote: that a delimiter was sniffed as `;` and four columns found,
never the rows. This bounds two things at once — the log's size, and how much
project content the log carries into an agent's context.

**Entries carry the panel version**, and the log survives a rebuild rather than
being cleared with it. A revision's most valuable input is what the *previous*
code did, so the boundary has to be crossable — and stamping the version is what
keeps two generations of behavior in one file from reading as one confused
generation.

**Machine-local**, capped, and aligned with the other two histories — the
transcript and `versions/` — so that one moment is reconstructible from all three
or from none (§16).

**A log entry carries the provenance of what it quotes.** A panel logs what it
read, so project content — a CSV cell, a fetched document — reaches an agent's
context verbatim, and the log was the first thing in the system to actually open
§12's injection path. It is not, however, a special case, and treating it as one
is what the earlier draft got wrong: it proposed to escort the log with a label
the *builder* declared, over `Read`, a transport that cannot carry an envelope.
§12 has the resolution — one door, host-stamped provenance — and the log is simply
one of the things that comes through it. What made the log feel urgent was
correct: it is the *first* arrival, so the door has to exist by then.

**Diverse readers, one file.** The builder reads it on revision, the conversation
agent reads it when asked why a panel looks wrong, and it belongs on screen in
the panel's own pane beside the build log — same place, same reason. A human
diagnosing a panel and an agent diagnosing a panel want the identical thing, and
maintaining two views of it would mean one of them going stale.

## 9. Layout: the stability budget

An interface that writes itself has one failure mode worse than being ugly, which
is being *unpredictable*. So the layout engine is deliberately the least clever
component in the system, and the budget is the concrete version of that.

**The budget is the number of changes made to an arrangement you decided on, and
it is zero.** That is the invariant to hold, and it is worth stating in that form
because the earlier version of this section stated it as "the engine places a
panel once and never moves it again" — which is a stronger claim, and the wrong
one. It bans an agent from putting a chart next to the table it charts, which is
not a violation of your arrangement; it is the arrangement nobody had made yet.

What the earlier draft was right to kill was the mechanism, not the ambition. It
had the engine consuming "declared size and slot hints plus current relevance",
which is an unspecified function that reorders your canvas, and no rule below
survives it. A relevance score is not a smaller version of an agent moving a
panel and saying so. It is a different thing: continuous, unattributable, and
impossible to argue with.

So the budget is *spendable*, and only by a named actor making a named move:

- **The engine still never moves anything.** It places a new panel in the first
  free space in reading order and stops. There is no score.
- **The agent may move panels, under §21's rule.** Each move is a tool call with
  a place in a closed vocabulary, announced in the conversation, and reversible
  in one gesture (I11).
- **You outrank both, permanently.**

### What the agent may move, and what it may not

The line is ownership, and it is established by touch rather than by a setting:

> **A panel is the agent's to arrange until you touch it.** Move, resize or pin a
> panel and it is yours from then on — the agent may open it, close it, and talk
> about it, but never place it again.

No mode, no toggle, no "let the assistant manage layout" checkbox. The gesture
that expresses the preference is the gesture you were already making, and it is
recorded per panel rather than globally, so a canvas can be half-arranged without
the two halves fighting. This is the existing "user overrides are permanent" rule
doing more work than before: it used to protect an arrangement from an engine
that was never going to touch it anyway.

The vocabulary is closed, and relative rather than numeric:

| Place | Means |
|---|---|
| `beside(id)` / `below(id)` | Next to a named panel — the only two that express a *relationship*, which is most of what a placement is for |
| `replace(id)` | Take that panel's space; it goes to the dock, still open, nothing lost (§9's closing rule) |
| `full` | The canvas, for one thing being looked at closely |
| `dock(id)` | Out of the way without closing |

No coordinates and no sizes. A panel that could ask for 640×480 at (120, 40) is a
panel that can produce any arrangement at all, which is the relevance function
again with extra steps. Relative placement is also the only kind that survives a
different window size, which is the practical argument and would be sufficient on
its own.

Four limits, each closing a way this goes wrong:

- **Never the focused panel, and never mid-interaction.** Rearranging around what
  you are working in is the single most irritating thing a layout can do.
- **Never more than one move per turn** without saying what the whole set is.
  "I've opened the chart beside the table and docked the log" is a sentence you
  can evaluate; three separate silent moves is a canvas that shuffled.
- **Never on a background event.** §21: no timers, no watchers. A layout that
  changes while you are reading has no turn to attribute it to.
- **Reopening a project reopens what you left**, not what the agent would
  currently prefer. Unchanged, and now more load-bearing: it means a session of
  agent placements is still a thing you can end by closing the app.

The remaining rules follow from the budget as before:

- **Panels never steal focus.** The chat remains the thing you're typing into.
  An agent placement is not a reason to move the cursor.
- **New panels announce, they don't ambush.** A first appearance takes the first
  free space in reading order — never the middle of what you were looking at.
- **Closing is not deleting.** A closed panel keeps its position, its state and
  its transcript. It leaves the arrangement, not the project. §16 has what
  deleting actually means.

The engine therefore consumes declared minimums and preferred sizes, what you
have already done, and — new — a placement the agent asked for, subject to the
above. Layouts persist in the project, so a workspace you shaped is a workspace
you get back.

**The mounted set is capped; the open set is not.** §5's nonlinear costs bite
here — a frame is a renderer process, and live WebGL contexts are limited to
around sixteen by the browser, which silently drops the oldest. So beyond a cap
the least-recently-used panels unmount to the dock while staying "open," and
remount on focus. This is nearly free precisely because state is externalized by
contract (§14), and it was for a long time the one place the layout was allowed
to act without being asked — because it is not changing your arrangement, only
what is currently running inside it. It remains the only place that acts without
a *turn* to attribute it to, which is the distinction that now matters.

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

Two consequences. Closing a panel does not cancel a build in flight — the work
carries on, and a pulsing dock icon is how you see that while it is happening,
which is also why §16 makes it clickable to cancel. How you find out it *finished*
is a line in the conversation (§16); the dock reports the present tense only. The agent side
is stricter: a closed panel has no frame, so an action call has nowhere to land,
and `call_panel_action` refuses it by name rather than reporting success into
nothing (I7).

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

## 10. On-disk shape

Everything lives with the project, so a workspace is portable, diffable, and
reviewable in a pull request.

```
myproject/
  revenue-2024.csv            # the user's own files — at the root, where they belong
  notes.md
  src/
  .layers/
    project.json              # schema version, settings
    .gitignore                # what is shared vs local (see below)
    memory.md                 # what a later session must not be told again (§20)
    digest.md                 # absorbed into memory.md on first read; kept, not consulted
    wiring.json               # the input graph: what fills every input (§15)
    grants.json               # what a person approved — machine-local (§5)
    sources/                  # what the explorer found out there (§7)
      stripe-charges/
        source.json           # kind, base URL, auth reference, probedAt
        schema.json           # the shape, described or inferred
        evidence.md           # quoted, attributed observations
        notes.md              # what the explorer concluded — separately stamped
        sample.json           # one captured response — machine-local
    conversation/
      thread.jsonl            # the main chat, appended one line per message
      summary.md              # the thread compacted; derived, thrown away freely (§20)
      archive/                # threads rotated aside by "new conversation"
    layouts/
      default.json            # arrangement, pins, overrides, and what you closed
    panels/
      revenue-grid/
        manifest.json         # the contract declaration — requests, not grants
        panel.jsx             # the authored source
        transcript.jsonl      # this panel's build conversation — machine-local
        steps.jsonl           # what the builder did, one build's worth — machine-local
        authored.json         # fingerprint of the builder's last write — machine-local (§21)
        log.jsonl             # what it did while running — capped, machine-local
        state.json            # panel-local persisted state — machine-local
        session.json          # where the builder resumes from — machine-local (§11)
        versions/             # accepted generations, capped, machine-local (§16)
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

*Short paths are better paths — for the humans and agents that still name them.*
Panels do not (I5), but a person types `data.csv` into the chat, a builder reads
it through §12's one door, and `wiring.json` records an edge from
`file:revenue-2024.csv`. Every one of those is shorter and more guessable than a
`.layers/files/` prefix, and a forgotten prefix reads as a missing file rather
than as a mistake.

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

**Shared versus local**, which is I3's and §3's line drawn concretely. Knowledge
commits; data does not:

| Committed — what was *learned* | Machine-local — what was *captured or decided here* |
|---|---|
| `panels/*/manifest.json` — the contract, and what it asks for | `grants.json` — what you approved, keyed by panel and version |
| `panels/*/panel.jsx` — the tool itself | `panels/*/state.json`, `log.jsonl`, `steps.jsonl`, `versions/`, `transcript.jsonl`, `session.json`, `authored.json` |
| `wiring.json` — the graph you wired | `layouts/*.json` is committed; which panel you last used for a format is not |
| `sources/*/source.json`, `schema.json`, `evidence.md`, `notes.md` | `sources/*/sample.json` — a captured response is someone's live data |
| `memory.md` — what was stated about the work, one page | `conversation/` — the session you had, and the summary derived from it |

Two entries are worth the second look. **`grants.json` is local**, and it took a
correction to get there: approvals used to live in the manifest, which commits, so
one person's "always" silently became everyone's — and every bundle's (§5).
Approvals are as machine-local as `state.json` and for the same reason. And
**`versions/` is local**, which moved it off the committed side; §16 has why, and
why git is not the substitute it looks like.

**Ending a conversation is not ending the workspace.** Starting a new thread
rotates the old one into `conversation/archive/` and drops the provider session,
so the next message begins genuinely fresh — while panels, layouts and per-panel
transcripts stay exactly as they were. The conversation is the session; the
panels are the work, and `memory.md` is what carries between them — which is
why it is the one record of the three in §20 that a rotation leaves alone. Deleting a
project's data is the same taxonomy read backwards: everything Layers wrote
goes, `project.json` stays so the folder is still a project, and the user's own
files — which live at the root, *outside* `.layers/` — are never this app's to
remove. This also keeps chat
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

**A version is a content hash, computed by the client.** The earlier rule said
templates are "immutable at a version," so a cached hit "is guaranteed to be the
bytes the server would return" — which is a guarantee about somebody else's
server, asserted by us. Fetching a template is **code delivery**: what comes back
is forked, mounted, and run. Under an opaque version, name-squatting or a
compromised endpoint is enough, and the client had no way to notice.

So the client hashes what it receives and the hash *is* the version. Immutability
becomes true by construction rather than by server politeness; a fork records the
hash it actually took, so lineage points at bytes rather than at a label; and the
degraded-offline path stops being trust laundering — falling back to "any cached
version of this name" is a defensible pin when the pin is a hash, and was a
silent substitution when it wasn't. `https` is required. And a template arrives
with **no grants at all**: a fork that could ship its own `net` request would make
the library a distribution channel for reach.

**Forking stamps lineage.** A forked panel records where it came from, in its own
manifest:

```jsonc
"origin": { "template": "acme/mesh-viewer", "hash": "sha256:9f2c…", "forkedAt": "…" }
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
already read the panel.

**But the agent prepares the submission; a person sends it.** This is the one
place the design handed an agent a tool that performs a network *write*, and it
is worth being exact about what that tool did: it POSTed agent-composed code,
generalized from a real project by a best-effort redaction, to a configurable
remote endpoint, with no confirmation, no authentication, and — since the endpoint
comes from an environment variable — not necessarily to the library at all. The
only gate was an instruction in a prompt saying to do it when asked. Everything
else in this design that leaves the machine asks first (§12); this was the
exception, and it was the largest one.

So `submit_template` prepares: it writes the generalized template locally and the
shell shows the diff, the README, and the destination, and a person presses send.
§15 already articulates the principle for a much smaller case — opening a panel is
a verb withheld even from the agent. An agent should hold no tool that publishes.

Two properties survive from the earlier version. Submission is **not**
publication: the agent reports that something was submitted and never that it is
available, and the next search would expose the lie immediately. And a submission
leaves a **receipt** — id, timestamp, submitted hash — so a panel that "proved
useful" twice does not get submitted twice, and the accepted template can be
traced back to the panel it came from.

**Still open:** authentication, and what a name means when it is global. A content
hash makes the *bytes* trustworthy and says nothing about who may claim
`mesh-viewer`; lineage records a registry-qualified name for that reason, and the
question of who arbitrates the registry does not survive contact with a real one.

## 11. Agent providers

Model-agnostic means one interface, implemented per backend:

```ts
interface AgentProvider {
  name: ProviderName
  /** Why it cannot run right now, in words, or null. */
  unavailable(): string | null
  run(request: AgentRequest, emit: (event: AgentRunEvent) => void): Promise<AgentOutcome>
}

interface AgentRequest {
  cwd: string                 // the project; everything readable is inside it
  system: string
  prompt: string
  tools: AgentTool[]          // declared once, in zod
  readProject: boolean        // Read, Glob and Grep, however this provider supplies them
  thread: AgentThread | null  // where to pick up from
  signal: AbortSignal
  maxTurns?: number
}

type AgentRunEvent =
  | { type: 'text-start' } | { type: 'text'; delta: string }
  | { type: 'tool'; name: string; args: unknown } | { type: 'tool-error'; text: string }
```

One call per turn rather than a session object with `send`, `resume`, `cancel`
and `dispose`. The lifecycle those four methods managed turned out to be the
caller's anyway — a turn is cancelled with the signal it was handed, and
continuity is a value rather than a state.

That value is the **thread**: an opaque token a provider returns and the caller
hands back, stamped with the provider that wrote it. It is the one place the two
backends differ irreducibly. Claude Code keeps the session and returns a
pointer to it; a chat API keeps nothing, so the thread is the message history
and continuity costs context rather than a reference. Callers store it without
reading it — the conversation in memory per project, a builder in its own
`session.json` — and a thread stamped by a provider the user has since switched
away from is ignored rather than migrated. Switching backend starts a new
conversation, which is the honest outcome and the cheap one.

**A tool is declared once.** The zod shape goes to Claude Code's MCP server as a
shape and to a chat API as the JSON Schema derived from it (I1), and arguments
are parsed against it before any handler sees them. That parse is not ceremony:
an MCP server validates for us and a plain completions endpoint does not, so
without it the two providers would differ in exactly the place a difference is
hardest to see — a `rows: "12"` that one backend refuses and the other passes
through as a string.

**A loop is not a conversation.** The first real Mistral build rate-limited
itself inside two seconds: a tool round trip is milliseconds of local work, so
rounds leave back to back, and three of them went out in the time a person
takes to blink. Retrying does not fix a caller going too fast, so requests are
spaced — globally, because a build and a chat message are two loops against one
quota — and a refusal is retried with backoff, honouring `Retry-After` when the
server sends one and saying out loud that it is waiting. Pacing belongs to the
provider for the same reason the message shape does: it is a property of the
backend, not of the work.

**What each provider is given, and what it is owed.** Claude Code arrives with
Read, Glob and Grep already confined to a working directory, and with an agent
loop; a chat API arrives with a model. So the Mistral provider implements the
loop — call, dispatch the tools it asked for, feed the results back, go again,
bounded by `maxTurns` — and is handed our own Read, Glob and Grep, which resolve
every path against the project root and refuse what lands outside. That is
§12's one door, finally as a mechanism rather than a sentence in a prompt: it
holds for the provider that has no built-ins of its own, and Claude Code's tools
do the same job for the other.

**The same model, reached two ways, is the sharpest test of the seam.**
`claude-code` and `claude-api` run the same family and share almost nothing
below it: one hands over an *agent* — loop, file tools, session, subprocess —
and the other hands over a *model*, so the second owns its loop and borrows the
same Read/Glob/Grep the Mistral provider uses. What survives that split is the
interface, which is the only evidence that it is one.

They diverge in a way worth recording, because a neutral message format would
have quietly broken it: on the Claude API thinking is on by default, thinking
blocks must be replayed **unedited** on the next turn, and their text is not
returned. A thread that rebuilt assistant turns from the text it displayed
would drop blocks the API requires. So each provider owns its own thread shape
and stores turns verbatim, and `threadFor` is what stops one being handed to
the other — the abstraction stops at the boundary rather than reaching through
it.

Three providers exist: `claude-code` (the demo target), `claude-api`, and
`mistral`. Which one runs is an app preference, not a project fact — it follows the user, alongside
the theme — with `LAYERS_PROVIDER` and `MISTRAL_API_KEY` overriding it so a
second backend is testable without a dialog. A key travels one way, into main;
what comes back says whether one exists and where it was found, never what it
is. A provider that cannot run says so before the turn starts, because a missing
key is a normal state with an obvious remedy and an authentication error from
three layers down is not (I7).

**Which one answered is a property of the reply, not of the preference.** The
provider can change halfway through a conversation, so a thread carries a stamp
per message — written when the reply lands, read back with it — and the shell
marks each bubble with the backend that wrote it. Reading the preference at
render time would answer a different question ("who would reply now") and
relabel everything above the switch with it. Panels keep the same stamp in their
build transcripts, because a panel outlives several changes of preference and
"who made it look like this" is only answerable if each revision said so at the
time. Replies written before the stamp existed simply carry no mark: unlabelled
means old, not anonymous.

The stamp comes from the turn rather than from settings — `LAYERS_PROVIDER`
overrides the preference, so the only thing that reliably knows which backend
ran is the one that ran. `started` and `done` carry the name, and a name is all
they carry: the shell still knows nothing about how the turn was executed.

Three surfaces say who is in force *now*, all of them the same fact: the
composer names it beside the project, a panel's Edit control wears it (the
builder you are about to reach is the current one, whoever built the version on
screen), and the settings picker shows both marks against the choice.

**Panel builders get tools, not prose**, and the list is closed rather than
inherited — a builder holds no general shell, no editor, and no filesystem tool
of its own:

| Tool | Why the builder has it |
|---|---|
| `read_project_file` | §12's one door. The only way project bytes become a string an agent sees, and the only implementation of "inside the project" |
| `read_panel` / `write_panel` | Its own directory, its own one file. Validation is folded into the write, so a bad manifest is a correctable error rather than a broken mount |
| `search_library` / `fork_template` | Look before writing (§8). Degrades to "no templates" when the library is absent, which is a normal state |
| `run_panel_smoke_test` | Real feedback instead of one-shotting a file and hoping |
| `ask_user` | The question it renders in the panel's own frame (§8). Distinct from a panel's `offer` (§4): a builder may block on an answer, generated code may not |

Two of these carry more weight than their size suggests. `read_project_file`
exists so that a builder's confinement is a mechanism rather than a sentence in a
prompt — the earlier design handed builders a general read tool that accepts
absolute paths and described the confinement in prose. And the smoke test is what
keeps a broken panel off your screen, which is exactly why §8 specifies what it
checks rather than leaving it as a name other sections rely on.

## 12. The workspace MCP server

Panel actions and outputs need to reach the agent somehow. **One server for
the whole workspace — not one per panel.**

The reason is lifecycle. Panels are spawned and closed constantly, so the tool
surface changes mid-session. MCP has `notifications/tools/list_changed` for
exactly this, but client support is uneven and many clients settle their tool
list when the session starts. A per-panel server would make the integration
hostage to that.

So the workspace server exposes a **stable meta-tool set** that indirects to the
live surface. These never change, so any client works:

| Tool | Returns |
|---|---|
| `list_panels()` | Every panel — id, title, declared actions, current state, whether built, whether open |
| `call_panel_action(id, name, args)` | The handler's return, after checking the action against the manifest — or a refusal naming why |
| `read_panel_output(id, output)` | The value, with its derived provenance |
| `create_panel(brief)` | A panel id. Registers the frame immediately (§8) |
| `propose_panel(brief)` | A proposal id. Renders an offer you accept or decline; accepting is what calls `create_panel` (§21) |
| `place_panel(id, where)` | The resulting arrangement, or a refusal naming the panel as yours (§9) |
| `remember(entry)` / `forget(entry)` | The line written or removed, echoed into the conversation (§20) |
| `submit_template(id)` | Prepares a submission for a person to send (§10) |
| `bind(from, to)` / `unbind(to)` | An edge in the input graph (§15), so wiring persists |
| `read_project_file(path)` | Project bytes, with provenance. The only door (below) |

Where a client *does* support `list_changed`, the server additionally forwards
panel actions as first-class namespaced tools
(`panel.revenue-grid.set_grouping`) for better ergonomics and schema validation
at the tool-call layer. Progressive enhancement: correct everywhere, nicer where
supported.

One fold is worth recording inline, because the reason still constrains the
design rather than merely explaining it. `describe_panel` folded into
`list_panels`: with a handful of panels the whole surface is smaller
than the round trip needed to ask about one, and one call means the agent cannot
act on a stale list. It splits back out the moment a workspace holds enough panels
for that to stop being true — and when it does, it brings back the argument
validation that a generic `call_panel_action` signature costs at the call site,
which server-side validation with actionable errors currently recovers by letting
the agent self-correct in one turn.

**Every panel, not just the open ones**, and the `open` flag is what pays for
the inversion. The agent's useful question is "what tools does this workspace
have", and a closed panel is still one of them; hiding it would make the agent
rebuild what already exists. But the flag has to travel with the list, because a
closed panel has no frame and an action call on it lands nowhere. Before it
existed, `call_panel_action` on a closed panel reported success into the void —
the dock (§9) is what turned that from a rare accident into something worth
fixing, by making closing a routine act.

**Containment: an action absent from the manifest is refused before anything
reaches the frame.** Widening what the agent may do to a panel means editing a
file you can read, not persuading a model.

**Why this shape serves model-agnosticism.** MCP becomes the entire agent↔panel
boundary, so `AgentProvider` (§11) never grows panel knowledge — it stays session
lifecycle, streaming, and cancellation. Any backend that speaks MCP gets the
whole panel surface for free, which is most of the work of a second provider.

**It also answers panel-to-panel wiring** (§15) without new machinery: the agent
reads one panel's output and calls another panel's action. Wiring becomes agent
behavior rather than a subsystem — enough for one-offs, and the reason §15 adds a
declared graph for the wiring you want to keep.

### The injection path, and containment

Handing panel content to the agent while also exposing agent-callable actions
creates a real attack path, and it should be designed against rather than
discovered:

> content from outside reaches a panel → the agent reads it → text in that
> content reads as instructions → the agent invokes actions

**The first rule is I6, and it is a correction.** For most of this design's life
the label was `trust: "untrusted"`, a field in the manifest, written by the
builder. That is unsound in a way the rest of the document would not have
tolerated anywhere else: it is the only manifest field where the writer's
incentive points at *omission*, and the writer is an agent that may itself have
read the content being labelled. Every other field only ever narrows what a panel
can do. This one, left off, silently widens what the agent will believe. The
design already made exactly this argument for a much smaller field — `origin` is
"written by the host at fork time rather than declared by the builder … asking an
agent to remember it is asking for it to be missing" — and never generalized it.

So provenance is **derived, and stamped at the transport**. The host brokers every
ingress a panel has — a fetched response, an MCP result, a page read, an embedded
surface, a document handed in, a value arriving along a binding — so it already
knows, for free and without cooperation, where a panel's content came from. A
panel is `external` if it touched any external ingress, or is transitively bound
to one. Panels never construct the envelope, which is what makes the stamp
unforgeable, and there is no field to forget.

Two properties follow that the declared version could not have:

- **Every hop carries it, not just bindings.** The declared label travelled along
  bindings only, which left the laundering paths that matter uncovered: state
  written now and re-read next mount; a server's `publish`; an action return
  value; a value the *agent itself* carried from one panel to another, which §12
  offers as the wiring mechanism. Stamping at the transport covers all of them,
  because they are all transports.
- **It cannot be lowered, only raised.** Provenance is a monotone lattice. A panel
  may declare itself external when the host cannot tell; nothing can declare
  itself clean.

Two further rules complete the containment:

**Blast radius defaults to the panel.** A panel's actions affect that panel.
Anything wider — reaching the network, driving a browser, writing to a source — is
a declared grant, approved separately, and visible (§5).

**Effects outside the panel need confirmation.** Adjusting a grouping or a camera
angle is free. Anything that mutates project state or leaves the machine asks
first, whether a human or an agent initiated it — which is what `net:write` exists
to give that rule something to attach to.

### The doors, and why there is only one

A rule that untrusted content is "wrapped and framed as data" is worth exactly as
much as the number of paths that honour it, and enumerating them is sobering:
project files a builder reads directly, the project's own file *listing* (a
dropped file's name is chosen by whoever made the file), `state.json` riding
along in `list_panels`, action return values, a template's code and README fetched
from the library, a source's `evidence.md` and `notes.md`, `memory.md` — which is
injected into *every* builder session and is therefore the highest-leverage door
of the set, and the one door §20 closes rather than escorts: memory is written
from what a person said, never from what a tool returned, so nothing arrives
there to be labelled in the first place — a resumed transcript, the conversation
itself, log entries, panel
error messages, and the prefilled composer text §15 introduces. The design escorted two of those and described the escort as prose in
a system prompt — over `Read`, a transport that cannot carry an envelope.

**So there is one door.** Agents get no native filesystem tools; a project read
goes through a host tool that returns content *and* its provenance, and is the
only thing that can construct an agent-visible string out of project bytes. Then
"everything an agent read is labelled" is true because there is no other way to
read. This is the same shape as I5 one level up: not a better check on many paths,
but the deletion of every path except one.

It also closes a gap the document never stated. A builder's confinement was prose
— it may read "inside the project directory" — while the tool it was handed
accepts absolute paths and the process runs unsupervised. Nothing prevented a
builder from reading `~/.ssh` and inlining what it found into `panel.jsx`, which
commits. One door means one implementation of "inside the project," shared with
the panel path, with one test.

## 13. Stack

**Electron + TypeScript + Vite**, with panels as sandboxed frames. Settled.

It fits on the merits: the renderer must be web (panels are web modules, and
"paint anything" means WebGL and canvas), and the agent backends are Node-native
— the Claude Agent SDK runs directly in the main process with no sidecar.

Two implementation details that follow, and shape §14:

- **Panels are served over a custom protocol** (`layers-panel://`), not
  `file://`. Panels live in the *user's project directory*, outside the app
  bundle, so they need a main-process protocol handler that serves them from
  there. This is also what makes a per-panel CSP, real origin isolation, and
  controllable cache-busting possible; `file://` fights all three.
- **Imports resolve via an import map** generated per panel from its manifest. A
  panel writes `import { useInput } from '@layers/panel'` and the handler resolves
  it to the app's own bundled runtime; a declared dependency resolves into the
  package store (§6). Generating the map per panel rather than shipping one global
  map is what makes removing a dependency actually remove the ability to import
  it — the grant and the resolver are the same list.

## 14. The panel reload pipeline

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
| Panel server (`server.js`, §5) | Restart the child process, keep the frame mounted, fail in-flight calls so the frame retries | Process spawn, ~tens of ms |
| Manifest (`inputs`, `grants`, `dependencies`) | Tear down frame *and* server and remount — the declared edge changed | Fast, still no app restart |
| `wiring.json` (§15) | Re-resolve that panel's inputs and push them; no remount, since nothing about the panel changed | Near-instant |

**Probationary mount and auto-rollback.** A new version is to mount on
probation: if it throws during mount or fails its smoke test, the runtime reverts
to the last good version from `versions/` (§16) and hands the error to the builder.
Rollback exists; the probation gate does not, which means today a throwing version
reaches the screen and is reverted after the fact rather than instead.
Hot reload and version snapshots compose into automatic regression protection —
a bad generation costs you a moment, not your workspace.

**State schema drift, and it says so.** Panel v4 will eventually meet state
written by v3. `state.json` carries the `state.schema` the manifest declares, and
on mismatch the panel starts clean — *and reports it*, in the frame and in the
log. The earlier rule stopped at "starts clean rather than crashing," which is
silence, and silence is what §15 refuses for exactly this
shape of problem: a panel that quietly discards your saved grouping and renders
defaults is confidently wrong, and looks identical to a panel you had not
configured yet. Defensive by default —
a stale key must never be able to wedge a panel.

**The agent's loop.** This is what the pipeline is really for:

```
write panel.jsx → reload → smoke test (offscreen mount)
              → capture console errors + screenshot → read → fix
```

`run_panel_smoke_test` (§11) has teeth only because of this. Without it the
builder agent writes blind and M1 is guesswork; with it, the agent iterates
against real feedback and broken panels are caught before they reach your
screen.

**One property worth protecting:** the file watcher doesn't care who wrote the
file. Agent-written and hand-edited panels take the identical path, so you can
always open `panel.jsx` in your own editor and fix it yourself — and the next
thing the agent reads is your change. You stay a first-class author of your
tools, not a spectator to them.

## 15. Composition: how panels reach each other

Panels that cannot see each other are several apps sharing a window. But the
moment they can, the isolation of §5 is worth exactly as much as what that reach
permits — so this is a contract question, not plumbing.

### One graph, and every input has exactly one source

The question this section had never answered is the simplest one: **where does an
input value come from?** `inputs` was declared, `required: true` was declarable,
and the only sentence in the document on the subject was in the *bundling*
section — "a panel declares inputs and the project supplied them" — which named no
mechanism. Meanwhile document routing had grown its own map, keyed differently,
written by a different path, living in the same file under a different key.

They are one thing. An input is a sink; the graph says what fills it:

```jsonc
// .layers/wiring.json — the input graph
{ "bindings": [
  { "from": "revenue-grid.selection", "to": "detail-chart.row_ids" },
  { "from": "map.viewport",           "to": "revenue-grid.bbox_filter" },
  { "from": "file:revenue-2024.csv",  "to": "revenue-grid.document" },
  { "from": "source:stripe-charges",  "to": "charges-table.rows" }
] }
```

Four source kinds — `panel.output`, `file:`, `source:`, and `value:` for a literal
you typed — one vocabulary, one file, one set of rules. What this deletes is not just the
`documents` map and its bespoke write path:

- **"Two documents in one panel re-target each other"** stops being a regret about
  the default-app model and becomes a restatement of "one binding per input."
- **Document routing inherits provenance propagation** for free (I6), instead of
  §7 having to hand a label to a section with no mechanism to receive it.
- **`bind`/`unbind` *are* "Open with…"**, so the shell draws document routing in
  the same picture as everything else, and dragging a file onto a panel becomes
  the obvious gesture that the two-object version could not express.
- **An adapter panel is a node** in the same graph, not an exception to it.

**Its own file, not the layout.** Layouts are per-arrangement and there may be
several, while the graph is a property of the *panel set* — duplicating it per
layout means two arrangements of one project can disagree about how the data
flows. `wiring.json` commits alongside `panels/` (§10), because the graph is part
of the tool you built.

**An unsatisfied input is a state, not an error.** A required input with no edge
means the panel mounts in `waiting`, and the shell renders what it is waiting
for — which is also the shape of the invitation to wire it. This is the state the
lifecycle diagram was missing, and the reason `required` previously meant nothing.

**The receiving panel cannot tell where a value came from.** A bound input, a
routed document and a literal all arrive through the same `onInput` path. This is
the property to protect: a panel wired to another is not a special kind of panel,
so anything composes with anything and no generated code contains a line about
composition.

The rules, all chosen for a debuggable graph over an expressive one:

- **Inputs only, never actions.** Binding to an action would make this an event
  bus: side effects firing on every upstream change, in an order nobody declared.
  An input is idempotent state; an action is an effect. Effects stay imperative —
  a human click or an agent call. This is why §4 separates them as declaration
  kinds rather than as two flavours of one.
- **One binding per input; fan-out unlimited.** Two sources into one input has no
  defined answer, so it is refused at bind time — with a reason naming the edge
  that already holds it (I7).
- **Types must match, and there is no transform language in the edge.** A
  mismatch is a *build request*: the agent widens one of the two contracts. Where
  bending a working contract would be worse than the alternative, the transform is
  a **node** — a headless adapter panel (§5) — never an edge. That keeps the
  graph free of logic without forcing two good contracts toward each other, and it
  is the same move as §12's "wiring is agent behavior, not a subsystem," one level
  up.
- **Cycles are expected, not forbidden.** Selection ↔ highlight is a real pattern,
  not a mistake. Propagation runs in generations; a value structurally equal to
  the one already held does not re-propagate; a generation that exceeds its hop
  budget is cut, and the cut *names the edge it cut* rather than merely being
  "surfaced" — a fixpoint that gave up silently would leave panels holding
  inconsistent halves of one update with nothing to point at.
- **Provenance travels** (I6), and the host stamps it rather than the panels
  declaring it. §12 has the mechanism and the reason the declared version failed.
- **High-rate outputs coalesce.** `rate: "high"` tells the host to batch to an
  animation frame. Two panels exchanging per-frame data is usually a sign they
  want to be one panel.
- **A broken edge is kept, marked, and shown.** An edge naming a panel or port
  that no longer exists is not silently dropped — dropping it discards a decision
  a person made, and the failure then looks like a panel that mysteriously stopped
  updating. §16 owns the repair (I9).

**Binding is itself an action.** `bind` and `unbind` are workspace MCP tools
(§12) and shell affordances, so "wire the selection into the chart" is one agent
call that *persists*, and the shell can draw what's wired rather than leaving you
to infer it from behaviour. Same replayability as every other action (§4).

An output can opt out of the agent projection exactly as an action can:
`agent: false` withholds it — the right setting for a high-rate stream that would
only flood a context window — and an output nothing is bound to simply has no
second reader.

### Why this is worth building rather than leaving to the agent

Agent-mediated wiring stays for one-offs, but as the only mechanism it fails in
three specific ways: it costs a model round trip per event, it evaporates on
reload, and a bundle (§17) with no agent configured has no wiring at all. A
declared graph is cheaper, persistent, bundlable, and inspectable when it's
wrong. The agent's job moves from *being* the wire to *writing* it — which is the
same inversion panels themselves are.

Lands in **M4** (§18), with the agent-mediated path carrying M3.

### Documents, and the panel that opens one

The root holds what the work is about (§10), and for a long time nothing in the
shell said so. There was a dock for the panels — *what Layers made* — and no
counterpart for the documents. A file you dropped existed afterwards only in the
sentence you typed about it.

So: a **document rail**, and a double-click that opens a document in the panel
for its format.

**The rail is shell chrome, not a panel**, and the criterion is worth stating
once because §7 argues the opposite for the *sources* explorer. A thing is shell
chrome when it needs a capability no panel may hold — not merely a heavy one, but
one outside the grant vocabulary entirely. The rail restores a closed panel to the
canvas, which is a claim on the layout rather than on data, and the grant grammar
has no kind for it by design: the remedy for a closed panel is a person reaching
for the dock. The explorer needs no such thing — it reads endpoints and shows
results, which is what `grants.net` and `outputs` are for — so it *is* a panel, and
it still discharges §7's load test on the contract. A document tree does not.

**It overlays; it does not reserve space.** A rail that occupied layout would
push `reflow` across placements you chose, and §9 says your arrangement is not the
engine's to rearrange. The dock earns its place on the canvas by floating over
it, and the rail is held to the same rule.

**A document routes through `inputs`, not through a field of its own.** §4 already
names this edge, and a document is one edge kind in the graph above. Inventing
`opens` alongside it would be one idea twice, in `manifest.json`, which commits —
so the renaming would cost a migration in someone else's repo.

```jsonc
"inputs": [{ "name": "document", "type": "file", "accepts": [".csv", ".tsv"] }]
```

**Defaults are derived; only choices are stored** (I8). The format default comes
from the manifests on demand — a row per document ever opened would be an index,
and an index dangles on a rename and travels to colleagues who never had the
files. What is stored is an edge in `wiring.json`, written by "Open with…", and
`accepts` is never promoted into one silently: a builder's `.csv` is a claim about
what its panel can *do*; it is not a person's decision about where their documents
*go*.

**`accepts` is a claim, so it offers — it does not open.** This is a correction,
and the reasoning that produced the mistake is worth keeping because it was
subtly inverted. The old resolution opened immediately when a manifest claimed the
extension, and reserved its gate for the case where *nothing* matched, on the
grounds that the no-match case "ends at a builder that reads the file." But a
builder is the *least* dangerous end state: it reads, it writes one file, and a
person reviews what appears. A panel that claims `.csv` is code that already holds
approved grants, and handing it a document is handing it content. The gate was on
the harmless branch.

It matters because manifests and `wiring.json` both commit. A cloned repo can
arrive with a panel claiming `.csv` and an edge pointing your payroll file at it,
and under the old rule one double-click was the whole attack. Two things close it,
and neither is a prompt: approvals are machine-local, so a cloned panel holds no
grants on your machine until you say so (§5); and a derived default is *offered* in
the rail rather than acted on. Resolution becomes:

1. An edge in `wiring.json` names a panel that still exists → open it, set the
   input. An edge naming one that *doesn't* falls through to 2 — and says so,
   rather than silently producing a different panel than the one you chose (I7).
2. One or more manifests claim the extension → the rail offers them. Choosing one
   writes the edge. Nothing opens on its own.
3. Nothing claims it → the composer is prefilled and left *unsent*, because
   anything ending at a builder is a thing a person starts (§4's `offer`).

**A panel checks the document and refuses rather than renders.** This is the rule
that makes one panel over many documents safe, and it is the one thing here that
cannot be dropped. §7's whole argument is that the brief says what you want and
the file says what is true, which is why the builder reads a real specimen and
hardcodes what it found — the delimiter, the preamble rows, the date order. A
panel rewritten to handle *any* CSV knows none of that, and fails by rendering
wrong numbers rather than by not rendering. So the builder keeps reading the
specimen, and additionally verifies the document it is handed against the shape it
was built for. A mismatch renders a refusal that names what differed — §7's
staleness rule for sources, applied to documents — and is the natural way into
"fork this for the new file".

**What this deliberately does not do.** Two documents routed to one panel share
one frame, so the second re-targets the first and there is no side-by-side. That
is the default-app model, and the honest end state is a per-document *fork* — the
machinery already exists (`origin`, §19 #6). Which document a panel is currently
showing lives in `state.json`, machine-local, along with which panel you last used
for a format: the file you were reading is not a team fact, and neither is your
habit about where it opens.

## 16. Identity, and the operations that change it

This section did not exist, and its absence was one hole seen from six
directions. The document reasons about dangling references three separate times —
the dock, document defaults, the recently-used list — and reaches I8 each time:
crawl, don't accumulate. But every mechanism that *cannot* be crawled, because it
records a decision rather than a fact, was left without the compensating rule.
Bindings name panels and ports. Document edges name paths. Layouts name panels.
Grants name panels and versions. Lineage names templates. All of them commit or
persist, and **no operation owned the fan-out**, because no operation was defined:
there was no delete, no rename, and no migration anywhere in the design.

Deletion in particular was defined only by contrast — "closing is not deleting" —
and then never returned to. That sentence is what makes closing safe to offer, and
it leaves the actual removal of a panel undescribed.

**Identity is the directory name.** `manifest.json`'s `id` is a redundant copy,
validated to match, so that a manifest read in isolation knows what it is. The
directory wins because it is what the dock crawls, what a path joins, what a
grant is keyed by, and what a `git pull` delivers.

**Three operations, and only these three, change a panel's identity or
existence.** Each is a host operation — never an agent edit, never a file move
someone does by hand and hopes about — and each carries the same obligation: fix
up every stored reference, in one step, or refuse.

| Operation | Fan-out |
|---|---|
| **create** | registers the frame immediately (§8); stamps `origin` if forked; writes nothing else |
| **rename** | moves the directory; rewrites `id`, every binding naming it, every document edge, its layout entry, its grants key; keeps `versions/`, transcript, log |
| **delete** | removes the directory; *resolves* every binding, document edge and layout entry naming it; asks first, because the transcript and version history are unrecoverable |

Renaming a *port* — an input or output — is a fourth case, and it is a
collaboration: only the builder knows that a rename was a rename rather than a
deletion plus an addition, and only the host writes `wiring.json`. So the builder
*declares* the correspondence when it checkpoints a version, and the host performs
the rewrite. A rename the builder does not declare is a delete plus an add, which
leaves a broken edge — correctly, because that is what it is.

**A reference is repaired, or kept and marked broken — never silently dropped**
(I9). The distinction that makes `delete` consistent with this: deleting a panel
*resolves* the references naming it, because the person deleting is present and
answering for them, and the operation says what it is about to remove. A reference
that goes stale on its own — a `git pull`, a hand-moved directory — has nobody
answering for it, so it is kept and shown. Dropping that one discards a decision a
person made, and the symptom becomes a panel that mysteriously stopped updating. Not silently tolerated either — the old
document rule passed over a dangling override and fell through to a format
default, so someone who chose "open with X" and later renamed X got a different
panel with no explanation. Broken references are shown wherever the thing they belong to is shown — a
binding in the wiring picture (§15), a document edge in the rail, a layout entry
in the dock — and passing one over says so.

**The catalogue crawl validates.** A manifest can arrive by `git pull` or by hand,
and `validate_manifest` was a builder-side tool, which is the one path that
*doesn't* need it. An invalid manifest — malformed, an icon outside the closed set,
a `contract` the host does not implement — becomes a dock entry in an `invalid`
state that names the problem and refuses to mount. A panel that is present and
broken must not look like a panel that is absent.

### Contracts, and refusing what you cannot run

`contract: 1` was declared in every manifest and read by nothing. That is a
version stamp with no consumer, in a document that schedules contract revision for
its first milestone of real generation and notes that a migration would land "in
someone else's repo."

**The host refuses a contract it does not implement**, renders a "needs migration"
state in the frame, and treats migration as a task for that panel's own builder —
which has the transcript, and therefore knows what the panel was trying to do. A
best-effort mount against a contract the runtime half-implements is the worst
available outcome: it is I10 inverted, trusting generated code precisely where the
host's own assumptions have changed underneath it.

### One writer at a time

The design acknowledged this once, narrowly — two windows both write
`layouts/default.json`, last writer wins — and the scope is much wider than the
layout. `wiring.json`, every `manifest.json`, `state.json`, `panel.jsx` and
`transcript.jsonl` are all last-writer-wins under the same conditions, and two
windows mean two conversation agents that can each spawn a builder for the same
panel: two sessions appending to the one file the whole revision loop trusts.

**So: one lock per project, taken at open.** A second window on the same project
opens read-only. This is cheaper than reconciling six formats and it is the
assumption the rest of §10 was already written against.

Within one window, the panel directory has a single writer at a time:

- While a panel is `building` or `revising`, the watcher is suppressed for that
  directory. This is what "intermediate saves do not remount" actually requires,
  and it sits in genuine tension with "the watcher doesn't care who wrote the
  file" — a property worth keeping for hand edits and impossible to keep during a
  build. The reconciliation is that suppression is *scoped to a directory with a
  build in flight*, not to an author.
- **A foreign write during a build aborts the build**, leaving the file as the
  human wrote it, and says so. A builder must never overwrite an edit it did not
  read. That covers the collision; §21 covers the *interval* — an edit made while
  nothing is building is one the next resumed session must be told about, or the
  same rule is broken slowly instead of quickly.
- **A build has a wall-clock cap and an iteration cap.** Exceeding either ends it
  in `failed` with the transcript kept. Closing a panel does not cancel its
  build — the work carries on, and the pulsing dock icon is the only surface that
  knows — so that icon is clickable to cancel.

### Where a failure is visible

`failed` was drawn as a terminal state with no edge out, and the document never
said where a person *sees* one: the log is for agents, and the dock's only signal
is a pulse meaning "building."

- `failed` carries the error and a retry edge.
- A first build has no last-good version to roll back to, so it renders an error
  card in its own frame rather than an empty rectangle.
- **Every terminal build outcome posts one line into the project conversation.**
  That is the one surface a person is guaranteed to be looking at, and a build
  that finishes while they were reading something else is otherwise invisible.

### What grows, and what caps it

Three histories record the same moment and had three retention policies that were
never reconciled: transcripts compact, `versions/` was unbounded, the log is
capped from the front. A revision wants all three for one moment, so an old
failure was reconstructible only if it happened to still be recent in the log.

They are aligned by making all three machine-local and bounded, and `versions/`
moves to the local side with the others. It was in the committed tree, which meant
every accepted generation of every panel stored twice — once as a snapshot, once
as a commit — with git already doing the job.

Git is not the answer for the snapshot store, though, and the reason is worth
recording because it is tempting: rollback happens mid-build, unprompted, in the
user's repo. Layers committing on its own initiative would collide with staged
work and write history nobody asked for, and not every project is a repo at all.
So `versions/` stays a store, and stays *ours* — capped at the last N plus
anything a bundle references, machine-local, with an explicit pointer to the
last-good version rather than an ordering convention.

**A snapshot covers the manifest, not just the source.** As built it copied
`panel.jsx` alone, so a rollback restored working code and left the *contract*
wherever the failed build put it: a build that both rewrote the panel and widened
its requested grants would roll back to code that worked, still asking for the
wider reach. Auto-rollback is advertised as regression protection, and for the
half of the panel that is a security boundary it was doing nothing.

## 17. Bundling: freezing a workspace into an app

The workspace is generative right up until you are happy with it. Then the value
inverts — what you want from a tool you have finished shaping is that it *stops
changing*. **Bundle** is that button: it takes the workspace as it currently
stands and emits a fixed artifact that runs without an agent.

**This is what the rest of the design has been paying for**, and the bill comes
back as almost nothing: panels are already files, dependencies are already pinned
and on disk, the layout is already data, panel state is already externalized, and
every edge is already declared. So the bundler resolves and copies. It does not
compile a UI out of a conversation, and the fact that it does not have to is the
strongest evidence available that the contract is in the right place.

### What comes out

```
revenue-review.layersapp/
  bundle.json      # provenance: source project, panel versions, package versions, contract
  layout.json      # the arrangement at bundle time, all user overrides baked in
  wiring.json      # the binding graph (§15) — a bundled workspace comes back wired
  panels/          # one accepted version per panel — source + manifest only
  packages/        # the bundled ESM for every declared dependency
  runtime/         # panel host, protocol handler, chrome — the layers below the contract
  data/            # frozen inputs, if the bundle was cut that way (below)
```

What is *absent* is the point: no builder sessions, no library, no
`write_panel`, no `versions/`, no transcripts. A bundle cannot author a panel, so
nothing inside it can regress. Panels also lose `offer` (§4) — the way
they propose their own modification — because there is no longer anyone to ask.

**Three ways to run it, in the order they should ship.** `layers run
./x.layersapp` costs nothing to build and works the day the bundler does. A
**static web build** follows, for bundles whose panels need no local
reach — it drops MCP, filesystem access, and any panel carrying a server
(§5), which is a real narrowing rather than a packaging detail; a bundle is only
web-shippable if every panel sits on rung 1. A **packaged Electron app** is the
double-clickable end state and mostly reuses the existing build. Same directory
in all three cases; the runner differs.

**A bundle carries requests, and its runner grants them.** This falls out of I3
rather than needing its own decision, and it corrects a claim that was backwards.
The earlier rule showed the recipient "the union of declared permissions … at
first launch" and called the result "strictly safer than the workspace it came
from, since there is no agent present to request more." A display is not a
decision, and the safety went the wrong way: approvals used to live in the
manifest, so a bundle inherited the union of everything anyone had ever approved
on the machine it was cut from — delivered to someone who never saw a dialog, as a
double-clickable file.

With approvals machine-local (§5), a bundle contains only what its panels *ask*
for, and the runner answers through the same consent path as the workspace, on
their own machine. *Now* it is strictly safer, and for a real reason rather than
an assumed one.

**What a frozen bundle is made of should be said plainly to the person cutting
it.** `data/` holds captured real data — the same substance §7 keeps machine-local
as `sample.json` because "real data is this machine's business only." Freezing it
into an artifact you send someone is a deliberate act, and the bundler names what
is going in.

### What is left of the chat

The chat is the spine of the app, so a bundle without one is a different kind of
object — worth being deliberate about rather than defaulting into.

**The call: build-time agency is removed, run-time agency is optional and off.**
A bundle with no agent configured is an ordinary app — panels, controls,
layout, nothing listening. Point it at a provider and the *conversation* agent
comes back, with the workspace MCP server (§12) minus anything that creates or
rewrites panels: it can drive the tools you built, and it cannot build new ones.

That split is the useful one. "Group this by quarter and export it" should
survive bundling. "Add a panel for this" should not — that is a request to go
back to the project.

### Where inputs come from

§15 answers this for the workspace — every input is filled by an edge in the
graph — so a bundle inherits the answer and only has to decide what happens to
the *source* end of each edge. Two honest options, per edge kind:

| Cut | Edges become | What you get |
|---|---|---|
| **Frozen** | file and source edges snapshot into `data/`; panel-to-panel edges stay live | A report, a demo, a thing you send someone. Reproducible forever; stale by design. |
| **Live** | file and source edges re-resolve at launch from config | A tool. Needs configuring on first run, and can fail at runtime the way any app can. |

The button asks which, defaulting to frozen — the common case is showing someone
what you found. Note that the interesting half is unaffected either way: the
panel-to-panel graph is bundled as-is, so a bundled workspace comes back wired,
which is what makes a bundle a *tool* rather than a screenshot. A live bundle
emits a `config.example` derived from what its panels ask for; the requests are
fixed at bundle time and can only be filled in, never widened.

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

## 18. Build order

Each milestone is a thing you can actually use, and each one de-risks the next.

- **M0 — the membrane, and the reload loop.** Shell + chat + *one hand-written
  panel* mounted through the real contract and host API, served over the custom
  protocol, reloading on change. No generation yet — you edit `panel.jsx` by hand
  and watch it hot-reload with its state intact. This proves the two mechanisms
  everything else stands on (contract and reload) while they're still cheap to
  change.
- **M1 — first generation.** The agent writes a panel from a prompt; it mounts
  isolated, on probation, with auto-rollback and the smoke-test feedback loop.
  The moment the idea becomes real — and it's only as good as M0's reload.
- **M2 — iteration.** Per-panel transcripts, focus routing, revise and revert.
  This is what separates a demo from a tool.
- **M3 — the agent drives what it built.** Workspace MCP server, published
  outputs, the containment rules. Until this lands the agent can *make* panels but
  not *use* them, and the loop isn't closed. **§12's one door is not part of M3 —
  it is owed at M2**, see below.
- **M4 — durability, and composition.** Layout engine, full project persistence,
  and the input graph (§15) — declared wiring, provenance propagation,
  `bind`/`unbind`. Where panel quality stops being luck and a workspace starts
  behaving like one app rather than several.
- **M5 — reaching outward.** Sources and the explorer panel (§7): the keychain,
  the probe log, the source records, and description-before-inference. Placed
  here rather than earlier because dropped files already cover the local case
  from M1, so nothing is blocked meanwhile — but it is the milestone that decides
  whether Layers is for data you have or data you *reach*, which is most data.
  The explorer is also the first built-in panel, so it doubles as the load test
  on the contract.
- **M6 — compounding.** The library: seed a starter set, then search → fork →
  adapt as the builder's default path, with promotion generalising panels back
  into templates. Second agent provider lands here too — mostly free once MCP is
  the agent↔panel boundary.
- **M7 — freezing.** The bundler and `layers run` (§17). Deliberately last: you
  cannot freeze an arrangement until layout, persistence, and the package store
  are the things being frozen. Everything it needs already exists by M4 — M7 is
  mostly the honesty check on the runtime/shell split.

M6 is where the library *compounds*; the client itself landed early, which the
sequencing argument did not anticipate and which turns out to be the right way
round. What cannot come early is the judgement — you need the contract settled and
generation working before you know what a good template looks like — and that is
about seeding and promotion, not about the client. The `origin` stamp (§10) is the
part that had to be early and was: lineage is genuinely painful to add after the
fact, because panels created without it can never be told where they came from.

**The per-panel log (§8) should also land early — with M2, not with the output
model it belongs to.** It reads like polish, and it is instead the cheapest thing
that makes every later revision better: the builder stops re-deriving what its own
code does and reads what it did. The build log taught this the expensive way, by
making two failures obvious the moment it existed that had been invisible for
weeks. The one thing that cannot be deferred alongside it is §12's one door — a
log is where project content first reaches an agent, so the door has to exist by
then, or the first thing through it walks in unescorted. It is the one item in this
list that is *overdue* rather than upcoming.

**§20 and §21 land with M2 and M3, and the order inside them is not the order
they read in.** The transcript's authored acts come first and are owed at M2,
beside revise: they close a defect rather than adding a capability, and every
week the builder resumes over invisible hand edits is a week of quiet damage.
The summary follows at M3, when a second provider makes an unbounded thread
expensive rather than merely untidy. Memory and proposals belong together at M3
with the workspace server, because both are tools and both need I11's undo to
exist before they are worth having. Layout moves come last of the four, at M4
with the layout engine they act on — and are the one item here that should *not*
be brought forward, because a placement tool written against an engine that is
still moving is a tool written twice.

**Four things are cheap now and expensive later, and none of them is a feature.**
Each is a property that becomes false-by-default the moment code is written
against its absence:

- **I5 — no path arguments, from M0.** A `readFile(path)` that ships is a signature
  every later panel is written against, and the design already paid for this once:
  the gate that was supposed to protect it was never consulted, because there was
  no panel id to consult it for (§5).
- **I3 — grants separate from requests, from M1.** The moment the first approval
  is written into a manifest, it is in someone's repo and in someone's bundle.
- **I6 — provenance stamped at the transport, and it is already late.** Brokered
  HTTP and the per-panel log both exist, so content from outside already reaches
  an agent unlabelled: this is owed at M2 with the log, not at M3 with the output
  model it conceptually belongs to. A label retrofitted onto a system that already
  has ten unlabelled doors is a label nobody can trust.
- **§16's three operations, with M2.** Rename and delete are what make every
  stored reference safe to write. Adding them after there are bindings, document
  edges, layouts and grants to fix up means auditing four subsystems for
  references nobody tracked.

The honest risk sits at **M0/M1**, not at the end: if the contract is wrong, you
find out by watching generated panels strain against it, and the fix is
cheapest before there are many. Expect to revise the contract during M1 and
budget for it — that revision is the point of sequencing it this way, not a
setback.

## 19. Open decisions

Not blocking, but worth settling before the code hardens around a guess:

Grouped by which part of the design should be held loosely. Decisions that were
settled during earlier drafts have moved to Appendix A rather than staying here
with strikethrough — an "open decisions" list whose first entry is closed teaches
the reader to skim.

**Contract-open** — the membrane may still move:

1. **Push or pull for a large input.** §15 settles that inputs are reactive and
   filled by an edge. What remains is whether a panel is *told* an input changed
   or *handed* the new value, which only matters once an input is large enough
   that the difference costs something — and it is the kind of thing one real
   million-row table decides better than any amount of reasoning.

2. **Server language.** A panel server is Node because the host is (§13), which
   means the same file could just as well be Python — and for a panel doing real
   computation, often should be. With §5's correction the permission story is no
   longer the obstacle it looked like: nothing about a rung-3 server is enforced
   by Node any more, everything is brokered across the message boundary, so the
   argument against Python has lost its content. What is left is honest cost —
   shipping an interpreter — and the observation that rung 1 with pyodide covers
   more of this than it first appears.

3. **Multi-window.** Does a panel tear off into its own OS window? Cheap in
   Electron, and it complicates the layout engine's ownership model. §16's project
   lock is the *safe* answer and is not yet built (a second window opens
   read-only);
   the open question is whether one window with several panels is genuinely
   enough, which is a question about how people work rather than about Electron.

**Library-open** — the compounding story is the least settled part of the design:

4. **Template granularity.** Many small focused templates, or few configurable
   ones? Small-and-many composes better and stays legible to a builder that has to
   adapt it; few-and-configurable accumulates options nobody uses and drifts
   toward being a framework. Leaning small-and-many, but this is the decision most
   likely to be wrong early.

5. **Seeding the library.** Does Layers ship a starter set (3D viewer, data grid,
   chart, diff, markdown, map), or does the library begin empty and earn its
   contents? Shipping a set makes the first week obviously good and sets the house
   style every later template imitates; an empty library keeps the app honest
   about what it can actually generate. Leaning ship-a-small-set, precisely
   *because* it sets the style — and note the explorer (§7) is the first built-in
   panel either way, so *something* sets it.

6. **Fork drift.** A fix in a template does not reach panels already forked from
   it. Lineage makes the divergence visible, but nothing resolves it. Is a
   "template moved on" prompt enough, or does this eventually want real three-way
   merge?

7. **Where source knowledge belongs.** A source record is per-project, and yet
   how to talk to a given API — the pagination, the quirks, the schema — is exactly
   what should be learned once and reused, which is §10's argument for the
   library. So does a source's knowledge promote upstream the way a panel does,
   leaving credentials and base URLs behind? Leaning yes, and leaning further that
   it is *more* valuable than template promotion, because a quirk is discovered
   painfully and a layout is not. Note §7's evidence/conclusion split is a
   precondition rather than a detail: promoting agent-authored prose derived from
   untrusted output, to everyone, is not a thing to do casually.

**Distribution-open** — what leaves the machine:

8. **Receiving a bundle.** §17 is one-directional. But the person you send one to
   will want to change something, and a bundle deliberately cannot. Does Layers
   **adopt** a bundle back into a workable project — panels and layout restored,
   transcripts and lineage gone, a `bundle.json` origin stamp standing in for
   them — or is the answer simply "ask for the project"? Leaning adopt, with the
   missing history stated plainly. Two things adoption must strip by construction:
   grants and document edges. A received artifact that arrives with reach already
   approved and your files already routed into it is §5's and §15's worst case
   delivered as a double-click.

9. **Writing to a source.** §7 makes exploring read-only, which is right for
   exploring and leaves Layers a *viewer* of everything it reaches. Eventually a
   panel will want to file the ticket, update the row, post the message — and the
   machinery now exists (`net:write` as its own grant, §5; a declared action;
   §12's rule that effects leaving the machine confirm). What is missing is the
   taste: a confirmation per call is safe and unusable at ten rows, a blanket
   grant is neither. Probably a scoped write grant with a budget — *n* writes to
   this host, this session — plus a reviewable log of what it did.

**Calibration-open** — the two questions only real use answers, and they are the
same question:

10. **How much to ask, and how much to log.** These were separate items and the
    document itself noticed they were one: both are volume calibrations with a
    failure at each end and no way to reason to the answer. Ask too little and a
    build burns a minute on the wrong file; ask too much and the agent reads as a
    form standing between you and the work. Log too little and the file answers
    nothing the code could not; log too much and the cap evicts the entry that
    mattered while widening the injection surface §12 keeps narrow.

    Both have the same instinct — *decisions, not data* for the log, *the one
    question you cannot read the answer to* for the brief — and the same signal:
    `unresolved`. Almost always empty means the interview is longer than it needs
    to be; almost always full means the schema demands what nobody knows that
    early. Watch it before touching either wording. §8's builder-can-ask change
    should make both less sharp, since a question deferred to the moment it
    matters is cheaper than a question asked in advance — but that is a prediction,
    and it is exactly the kind this list exists to stop trusting.

**Initiative-open** — the part §20 and §21 deliberately left unsettled:

11. **Does memory promote?** A quirk learned about a CSV dialect is per-project;
    a quirk learned about *you* — that you want small multiples, that you read
    dates day-first — is not, and re-teaching it in every new project is exactly
    the friction memory exists to remove. But a machine-wide memory is a file that
    follows you into a work repo and a client repo alike, and the failure mode is
    worse than the friction: a preference stated in one context applied silently in
    another. Leaning **no**, with a cheap import ("carry these three lines over
    from that project") standing in for it, which keeps the moment of transfer
    something a person did. Note this is #7 asked about a different subject, and
    should probably be answered the same way.

12. **Is the summary yours to read?** It is machine-local and derived, so nothing
    stops showing it — and an agent whose working picture of the conversation is
    inspectable is a very different thing to argue with than one whose is not.
    Against: it is a second, lossier account of a conversation you can already
    scroll, and putting it on screen invites editing it, which makes a derived
    file authored and drags in I9. Leaning show-on-request rather than always.

13. **What does an accepted proposal look like a week later?** A panel you built
    by asking is a panel you remember asking for. A panel you accepted from a
    card while thinking about something else is one you may not recognise, and
    the provenance that answers "why is this here" is a line in a rotated
    thread. The cheap version is a proposal stamp in the panel's transcript; the
    honest version might be that acceptance *is* a message, written into the
    thread in your name, so there is no such thing as a panel nobody asked for.

## 20. The record: transcript, summary, memory

A workspace that co-builds with you has to remember three different things, and
they are different enough that one file cannot hold them. What was *said*, what
that *amounts to*, and what is *true about this work regardless of the
conversation it came up in*. Collapsing any two of them produces a specific
failure that has a name:

| Record | Written by | Holds | Survives "new conversation" | Commits |
|---|---|---|---|---|
| `conversation/thread.jsonl` | the shell, verbatim | every message and every authored act, in order | no — rotated to `archive/` | no |
| `conversation/summary.md` | the conversation agent | the thread compacted to what still bears on the work | no — rotated with it | no |
| `memory.md` | the conversation agent, on the record | what a later session must not have to be told again | **yes** | **yes** |

Read the middle column as a progression of *cost to be wrong*. A wrong line in
the transcript is a lie about history and is caught immediately, because you were
there. A wrong summary makes the agent behave oddly for one session. A wrong
memory makes it behave oddly forever, in every future session, including for the
teammate who pulls the repo — which is why memory is the one with rules.

### The summary is derived, so it can always be thrown away

The summary is regenerated from the thread rather than accumulated alongside it
(I8). That is not a purity argument: it is what makes a bad summary a
five-second problem instead of a permanent one, because the material it was
made from is still sitting there in full.

It exists for §11's thread. A provider that keeps its own session gets
continuity for a pointer, and a provider that keeps nothing has to be re-fed the
conversation every turn — so a long conversation on the second kind is either
expensive or truncated. Today it is truncated, from the oldest end, which is
honest and lossy in exactly the wrong direction: the beginning of a conversation
is where the *decisions* are, and the end is where "yes, that one" is. The
summary replaces front-dropping with compaction, so what goes up is the whole
conversation's substance rather than its tail.

§8 already settled the rule this inherits, for panel transcripts, and it is the
only rule compaction needs: **what you rejected survives verbatim.** The entire
value of a record is that it knows what was already tried and turned down, and
compaction is precisely the operation that would smooth those away and leave a
transcript reading as agreement. Extended here to two more kinds of line, for the
same reason:

- **Rejections.** "Not a map." "That's the wrong file."
- **Corrections.** Anywhere you told the agent it was wrong about the work.
- **Decisions.** The things a later turn will act on — which file is canonical,
  what a column means, what this project is for.

Everything else is fair game to compress. A compaction announces itself in the
conversation with what it dropped in one line, because a context that quietly got
shorter is indistinguishable from an agent that quietly got worse.

### Memory is stated, never harvested

`memory.md` is one page, committed, injected into the conversation agent and into
every panel builder. It absorbs `digest.md`, which was already this file wearing a
narrower name — a stated, agent-written, committed page of things a builder must
know — and which stayed thin because nothing ever wrote to it except on request.
Two agent-written prose files that both commit, both inject, and differ only in
whether the sentence is about the data or about the work is two vocabularies for
one value (I1), and nobody applies that distinction consistently at the moment of
writing.

An entry is a line, and it carries three things beyond its text:

```
- The revenue files use semicolons and DD/MM dates.   [told · 2026-03-11]
- Prefers small multiples over one dense chart.        [observed · 2026-03-14]
- The "amount" column is net, not gross.               [told · pinned · 2026-04-02]
```

`told` and `observed` are the design's standing rule that **a guess must be
visible as a guess** (§3), applied where it matters most: an inference the agent
made from watching you is a weaker claim than something you said, and a person
reading the file back should be able to tell in one glance which entries are the
agent's theory of them. `pinned` marks a correction, and pinned entries are the
last to go when the page is full — the same reasoning that pins rejections in a
summary.

Four rules, each of which exists because of a specific way agent memory goes
wrong:

- **Written in the open.** A memory write appears in the conversation as a line
  saying what was remembered, and one click removes it. Memory that accrues
  silently is memory you discover by being confused about the agent's behaviour
  three weeks later, with no thread to pull.
- **Forgettable by name.** "Forget that the amounts are net" removes the entry
  and says so. An agent that can only add is one whose model of you decays in one
  direction.
- **Capped, and the cap is chosen out loud.** When the page is full the agent
  drops entries and names them rather than silently trimming, and pinned
  corrections go last. A memory that grows without bound stops being a page a
  person reads and becomes an unaudited prompt preamble.
- **Never remember what can be crawled.** I8, unchanged: what panels exist, what
  files are in the project, what a manifest declares. Those are answered by
  looking, and a remembered copy is a copy that goes stale while sounding
  authoritative.

And one prohibition that is a containment rule rather than a hygiene rule:

**Memory is written from what a person said, never from what a tool returned.**
Not from a panel's `log.jsonl`, not from a fetched page, not from a CSV cell, not
from a template's README. §12's injection path already establishes that
everything arriving through a tool is data rather than instruction, and memory is
the one surface where that boundary would be laundered: a line copied out of a
file into `memory.md` is content that has been promoted to a standing instruction,
committed to the repo, and injected into every future builder session. The
transcript may quote such content freely — quoting is not adopting. Memory may
not.

## 21. Co-construction: proposing, editing, and who moves first

Everything above describes an agent that builds what it is asked for. What makes
this a workspace rather than a code generator with a chat box is the other half:
the agent notices that a view would help and offers one; you change the thing it
made; and both of those land in the same record, so neither of you is working
from a stale picture of what the other did.

Three mechanisms, and one rule that governs all of them.

**I11 is the rule.** Every act the agent takes without being asked is visible in
the conversation, attributed, and undone by one gesture. That is what makes
initiative safe to grant at all, and it is why the three mechanisms below can be
described in terms of what they *do* rather than in terms of how they are
constrained: the constraint is the same one, stated once.

### Proposing a panel

A build costs the better part of a minute and a slot on your canvas, so a panel
you did not want is expensive in the two currencies the app spends. An offer
costs a line:

> **A table of the returns by region?** — sorted, filterable, reading
> `returns-2026.csv`. *Build it · Not now*

`propose_panel(brief)` renders that card in the conversation and returns nothing
but its id. Not to be confused with §4's `offer`, which points the other way: a
*panel* proposing its own modification to its builder. Both are refusable
suggestions rather than actions, which is why they share a word — but one is the
agent addressing you, and the other is generated code addressing a builder, and
only the first of those can place something on your canvas. Accepting is what calls `create_panel`, with the same brief, through
the same path a direct request takes — so a proposal is a pre-filled request and
not a second way to build.

This also settles a friction the interview in §8 has always had. The agent needs
four things before a build is worth starting, and asking for them one at a time
reads as an interrogation; proposing them as a filled-in card and letting you
correct the wrong field is the same information exchange with the burden on the
right side. "Not that file — the 2025 one" is one message, and it is a better
message than an answer to "which file should I use?".

**A decline is recorded.** It goes to the summary as a rejection, and, if you say
why, to memory as an entry. The failure this avoids is the one that makes
proactive software insufferable: being offered the same thing on Tuesday that you
declined on Monday.

**Proposals are bounded.** At most one open proposal at a time, and none at all
while a build you asked for is running. An agent that queues up five cards while
you are trying to read a table has stopped assisting.

### Moving the layout

§9 has the full argument. In one line: the agent may arrange what it placed and
what you have not touched, must announce every move in the conversation, and is
locked out of any panel the moment you move, resize or pin it.

### Your edits are the agent's inputs

A panel is the one artifact in this workspace that both of you write. You edit
`panel.jsx` by hand and it hot-reloads (§14); you roll back to an earlier version
(§16); you approve a grant (§5); you route a document into it (§15). Today all of
that is invisible to the builder that made it, and the consequence is not
cosmetic: **a builder resumes its session believing the last version on disk is
the one it wrote.** Ask it for a change after you have edited the file yourself
and it revises the panel it remembers, silently discarding your work — the exact
failure the per-panel transcript was introduced to prevent, arriving through the
one door the transcript does not watch.

So the panel transcript records authored acts, not only sentences:

| Recorded | Because |
|---|---|
| A hand edit to `panel.jsx` | The builder's memory of the file is now wrong. Carries the version and a one-line summary of what changed |
| A rollback | The current source is a *past* generation, which resuming would otherwise re-diverge from |
| An accepted version | Which generation is the one being talked about |
| A grant approved or withdrawn | What the panel may now reach changed, and the next build should not re-request it |
| A document routed in | The panel is now pointed at a file the builder never saw |

And the builder is *told*, at the top of a resumed session: what changed since
its last turn, by whom, and to read the file before assuming anything about it.
Resuming with an authoritative-feeling memory of a file that has since changed is
worse than resuming with none. "Since its last turn" needs no bookkeeping — the
builder's own last reply is in the transcript, so the acts to report are the ones
recorded after it.

**Detected by comparison, not by observation.** The obvious implementation hooks
the file watcher, and it is wrong in the case that matters most: the app is
usually *closed* when someone opens a panel in their editor. So the builder
fingerprints what it writes, and "did this change under me" is a question asked
of the file on disk at the moment it has consequences. That catches an edit made
last week with the app shut, and it cannot mistake the builder's own write for
someone else's. The watcher still asks the question when it fires, which is what
makes a live edit appear in the panel's own history as it happens — but nothing
depends on it having been running.

**Record authorship, not activity.** Clicking a sort control, typing in a filter,
scrolling a table — these change what the panel is *showing*, not what it *is*,
and they belong to `log.jsonl` (§8), which the agent reads when something looks
wrong. Putting them in the transcript would bury the five lines that matter under
five hundred that do not, and it would make the record of your collaboration
indistinguishable from a keystroke log. The test is whether a later builder would
make a different decision knowing it: the file changed, yes; you sorted by date,
no.

The same acts, at the project level, go to `conversation/thread.jsonl` — so the
conversation reads as one account of the work rather than as your half of it.

### Who moves first

The agent may act unasked **within a turn you started**, and at no other time.
There are no timers, no watchers, and no background loop that wakes up to see
whether anything interesting has happened.

This is a deliberate limit rather than an unbuilt feature, and the file watcher
is the reason it needs stating: it already exists, it already fires when anything
in the project changes, and wiring it to start an agent turn is a two-line change
that anyone would reach for next. It would also make Layers a thing that spends
your API quota while you are asleep, rearranges a canvas you are not looking at,
and writes memory about files you did not open in front of it. The watcher
reloads panels and refreshes the rail. It does not speak.

What "within a turn" permits is genuinely most of what initiative is for: a turn
that answers your question, proposes a view of the thing you were asking about,
places it beside the panel it relates to, and notes that you have now twice
preferred the weekly rollup — all of it visible, in one turn, attributable to
something you just did.

## Appendix A — Reversals

Every decision this design took and then took back, in one place. It is here
rather than inline because a correction sitting *beside* the thing it corrects is
how a spec becomes a changelog: for a long time §4's manifest shipped a `stdlib`
field that §6 had deleted 400 lines later, and §12 specified four tools while
also explaining that two of them had been folded away. A reader could not tell
what the design *was* without diffing it against itself.

The rule going forward: the body states the current design; this table remembers
the argument.

| Was | Became | What decided it |
|---|---|---|
| A curated stdlib bundled into the host | Declared npm packages in a shared store (§6) | I2 — a catalogue is always missing what the next panel wants |
| `mcp.resources`, alongside `outputs` | `outputs` alone, projected two ways (§15) | I1 — one value, one declaration |
| `capabilities`, `permissions`, `mcp.consumes`, `server.permissions` | one `grants` object, kind → scope (§4) | I1/I2 — four grammars for one question, and the one enumeration of all four already missed one |
| The manifest is the grant | The manifest requests; `grants.json` approves (§5) | I3 — the builder writes the manifest, so the alternative makes the agent the grant |
| `trust: "untrusted"`, declared by the builder | Provenance derived and stamped by the host (§12) | I6 — the only field whose omission benefits the writer |
| `readFile(path)`, gated by a declared capability | No path argument at all; documents arrive as inputs (§5) | I5 — the gate was never consulted, and a signature with nothing to check cannot be got wrong |
| `net` covering all HTTP methods | `net` and `net:write` (§5) | §12's rule about effects leaving the machine had nothing to attach to |
| No ports in any grant | `loopback` takes ports (§5) | On loopback the hostname identifies nothing, so one grant meant the whole machine |
| Embeds as nested frames | Embeds as host-owned sibling surfaces (§5) | An embedded page's `postMessage` parent was generated code |
| The browser surface as "rung 2 again" | Rung 4, its own step (§5) | The ladder orders by authority spendable, and a brokered call spends none |
| A cookie jar per panel | A cookie jar per panel *version* (§5) | The id is stable across a rewrite, so the leak was to the one panel that mattered |
| Node's permission model bounds a panel server | Everything a server reaches is brokered; `spawn` deleted (§5) | The model is not inherited, and `spawn: ["git"]` meant any binary |
| Packages pinned at first resolve, machine-wide | Pinned per panel, at the declared version (§6) | The rule prevented a silent difference by producing a silent downgrade |
| An opaque template version from the server | A client-computed content hash (§10) | Fetching a template is code delivery; immutability was asserted about someone else's server |
| `submit_template` POSTs | The agent prepares; a person sends (§10) | The one agent tool that published, with no confirmation and a configurable endpoint |
| A four-tool MCP surface with `describe_panel` | `list_panels` carries the whole surface (§12) | One call means the agent cannot act on a stale list; it splits back out when a workspace outgrows that |
| `startSession` returning a session with `send` / `resume` / `cancel` / `dispose` | One `run` per turn, plus an opaque thread (§11) | The lifecycle was the caller's: a turn is cancelled with the signal it was handed, and continuity is a value, not a state |
| Bindings in `layouts/default.json` | `wiring.json`, its own file (§15) | Layouts are per-arrangement; the graph belongs to the panel set |
| `bindings` and `documents` as two objects | One edge list; a file is a source kind (§15) | They were one thing, and the split is what left "where does an input come from" unanswered |
| `accepts` routes a double-click | `accepts` offers; only a person's choice routes (§15) | A claim by a builder is not a decision by a person — the design's own rule, applied inconsistently |
| The gate is on the *no-match* branch | The gate is on the branch that opens code holding grants (§15) | A builder is the least dangerous end state, not the most |
| The builder cannot ask you anything | It asks in the frame where the panel will live (§8) | The constraint was self-imposed; the surface, the channel and the precedent all existed |
| A four-field brief plus an interview plus an escape hatch | One question, `source`, `unresolved` (§8) | Three mechanisms for one goal, none of them calibrated |
| `versions/`, committed and unbounded | Capped, machine-local, covering the manifest too (§16) | Stored twice beside git, and a rollback that restored code while leaving widened grants |
| Layout consumes "current relevance" | Place once, never move (§9) | An unspecified function that reorders your canvas contradicts every rule below it |
| Place once, never move | A budget of zero *changes to what you arranged*, spendable by a named, announced, reversible move (§9) | The ban was on the mechanism and caught the ambition with it: putting a chart beside its table is not overruling an arrangement, it is making the one nobody had made. Ownership passes to you on touch, not by setting |
| `digest.md`, conventions for builders | `memory.md`, one page for everyone (§20) | Two agent-written committed pages that both inject, differing only in whether the sentence is about the data or the work — I1, and a distinction nobody applies at the moment of writing |
| The transcript records what was said | It records what was *done*, by either of you (§21) | A builder resumed believing it wrote the last version, and revised over hand edits it could not see — the failure the transcript exists to prevent, through the door it did not watch |
| Free-text `intent` | `source` as its own field (§8) | A paragraph always parses |
| A local git library at `~/.layers/library` | A shared curated server (§10) | Git made the wrong thing easy: everyone building their own library |
| Adapter panels, an open taste question | Settled: a transform is a node, never an edge (§15) | §5 already made headless panels legal, so only the taste was open — and bending two working contracts toward each other is worse |
| `failed` as a terminal state; state drift starting clean in silence | Both report (§8, §14) | I7 — a panel that discards your saved state and renders defaults is confidently wrong |
| Build progress as a live view only, held nowhere | Recorded to `steps.jsonl` as it streams (§8) | The account of a *failed* build is what you most want to read, and a reload erased it — leaving an instruction, an error, and no evidence |
| Panels as in-tree modules | Sandboxed frames (§5) | I10, mostly — a runaway generation you can kill |
| Imperative panels against a bespoke DOM API | React, transformed per file (§4) | ~1–5ms against an agent round-trip of seconds |

One inline exception, kept deliberately: §5's note that `credentials: 'omit'` was
true under Node's `fetch` and silently lost when the transport moved to
`net.fetch`. Its lesson is about test coverage rather than about the design, and
it does not survive relocation.

## Appendix B — Design versus built

The body describes the design. Some of it exists. Keeping the distinction in one
table rather than in parenthetical asides is the other half of Appendix A's rule —
several of the document's worst errors were sentences that described unbuilt
machinery in the present tense, and then other sections relied on them.

| Area | State |
|---|---|
| Frame isolation, custom protocol, per-panel CSP | Built |
| Reload on write and on hand edit, one pipeline | Built |
| Version snapshots and rollback | Built for `panel.jsx`; must extend to the manifest (§16) |
| Brokered HTTP, host allowlists, redirect re-vetting, `credentials: 'omit'` | Built |
| Consent prompt for an undeclared host | Built — but against the manifest, so it needs I3's split (§5) |
| Post-DNS address checks, `net:write`, `loopback` ports, volume caps | Design only |
| Package store, per-panel import maps, subpath sharing | Built |
| Document rail, extension routing | Built. Routing needs §15's offer-not-open correction, and override edges still live in the standalone `documents` map §15 folds away |
| Dock, crawled catalogue, icon vocabulary | Built |
| Per-panel log | Built |
| Panel transcripts, focus routing, revise | Built |
| Workspace MCP server | Built: `create_panel`, `list_panels`, `call_panel_action`, `submit_template` |
| Agent providers, one interface | Built: `claude-code`, `claude-api` and `mistral`, chosen in Settings. Tools declared once; the conversation and the builder both go through it |
| The one door, as a mechanism | Built for the provider that needs it — `Read`/`Glob`/`Grep` rooted at the project, refusing anything outside. Claude Code's own tools do the same job. Provenance stamping is still design only |
| `read_panel_output`, `outputs`, `publish` | Design only — nothing publishes yet |
| Host-stamped provenance, the one door | Design only — and **overdue**: brokered HTTP and the log already carry outside content to agents unlabelled (§18) |
| `grants.json` | Design only |
| Bindings, the input graph, `waiting` | Design only — M4 |
| Smoke test, probationary mount | **Design only.** Cited a dozen times in the body — including as the thing that keeps broken panels off screen and the gate the reload pipeline depends on. It does not exist |
| Panel servers, rung 3, headless panels | Design only |
| Rename, delete, contract migration, project lock | Design only — §16, and none of it is implemented |
| Sources, the explorer, the keychain | Design only — M5 |
| Library client, search, fork, lineage | Built; submission needs §10's human gate |
| Bundler, `layers run` | Design only — M7 |
| Conversation transcript, per-panel transcripts, build steps | Built |
| `conversation/summary.md`, compaction with rejections pinned | Design only — §20. The provider with no session truncates from the front meanwhile, which is the failure this fixes |
| `memory.md`, and the `digest.md` fold into it | Built: `remember` / `forget`, stamped `told`/`observed`/`pinned`, capped with named eviction, injected into the conversation and every build. An existing `digest.md` becomes the new page's preamble on first read |
| Agent layout moves, ownership on touch | Design only — §9. The layout engine places and persists; no tool reaches it |
| `propose_panel` and the offer card | Design only — §21 |
| Authored acts in the transcript, and telling a resumed builder what changed | Built for the two that corrupt work — a source edit from outside, and a rollback. Grants approved and documents routed in are design only (§21) |
