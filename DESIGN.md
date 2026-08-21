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
| "Why does it look like this?" | The panel's transcript answers it (§7). |
| Regression with no way back | Every panel version is retained; revert is one action (§7). |
| Re-solving the same panel forever | Panel stdlib + forkable library (§5, §9). |

## 2. The layers

The name earns itself — these are genuinely stacked, each depending only on the
one below.

| Layer | Responsibility | Authored by |
|---|---|---|
| **Project** | On-disk truth: conversation, panels, layouts, sources, state | Persisted |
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
  transcript.jsonl   # this panel's builder conversation (§7)
  state.json         # panel-local persisted state (machine-local)
  versions/          # every accepted generation (§7)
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
  const publish = useOutput('selection')                     // agent-readable *and* bindable (§14)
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
  "icon": "table",           // how it is found again once closed — §8
  "contract": 1,
  "entry": "panel.js",

  // One narrow slice of this is implemented: a single `document` input of type
  // `file`, with `accepts` naming the extensions the panel can open. That is
  // what routes a double-click in the document rail (§14).
  "inputs":  [{ "name": "rows", "type": "table", "required": true }],

  // One declaration, two projections: an agent-readable resource and a bindable
  // source for another panel's input (§14).
  "outputs": [
    { "name": "selection", "type": "row-ids",
      "description": "Rows the user has selected" },

    { "name": "visible_rows", "type": "table",
      "description": "Rows currently rendered",
      "trust": "untrusted",     // travels across bindings — see §14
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
the workspace MCP server (§11) exposes it as a tool. Either projection can be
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
rather than two vocabularies for the same values. §14 is the argument.

What it buys, either way: the agent's model of your workspace is accurate.
"What's in the grid right now?" is answered by reading a resource rather than
screenshotting and squinting. `trust: "untrusted"` marks values whose content
originates outside the project — see §11 for why that flag is load-bearing, and
§14 for how it travels.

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

  // Declared outputs go out here — read by the agent, or by a bound panel (§14)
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
  Combined with focus (§7), it's how "make this log-scale" reaches the right
  agent session with the right history.

## 4. Isolation, and how far a panel reaches

**Settled: each panel is a sandboxed iframe**, with a strict per-frame CSP and no
ambient network or filesystem access — all outside contact goes through
`request`. The panel's React tree mounts inside that frame; React itself and the
stdlib arrive from the host over the `layers-panel://` protocol via an import
map (§12), so the source is vetted and offline even though the instance is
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

**Rung 2 carries the network.** `request` is host code, so credentials never
enter the frame and the manifest is the grant (§3). Its ceiling is that the
host's capability set is *curated* — and §5 is the story of a curated list losing
to a declared one. A fixed catalogue is always missing what the next panel wants.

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
"permissions": {
  "net":   ["api.example.com", "*.tiles.example.org"],
  "embed": ["example.com"]
}
```

Bare hostnames, optionally `*.`-led. No scheme (https, or http on loopback) and
no port, because a grant names *who* a panel may talk to and a port is not an
identity — pinning one turns a dev server moving from 3000 to 3001 into a
permission bug. `*.example.com` covers subdomains and not the apex, which is
what the wildcard says; a panel wanting both declares both.

Four properties do the work:

- **The grant is read at call time, from disk.** Revoking a host is an edit, not
  a restart, and a panel cannot widen its own reach by asking differently.
- **Redirects are re-vetted per hop.** `redirect: 'follow'` would let a 302 carry
  the call to a host nobody declared, which is an allowlist deciding nothing.
- **No ambient authority travels**, and it is *asserted*, not assumed: the call
  sets `credentials: 'omit'` explicitly, because the host transport runs on
  Chromium's stack and would otherwise attach the app's session. This was got
  wrong once already — the property was true under Node's `fetch` and silently
  lost when the transport moved to `net.fetch` for proxy support, which is
  precisely the kind of regression a doc comment does not catch and a test does.
  There is no cookie jar and no credential
  store on this path, and `cookie` is stripped from what a panel sends. A
  generated panel cannot spend an authority it was never handed. An API key has
  to arrive as data — a project file, or state the user typed.
- **Refusal is a message the panel hears.** Same rule as `open:external`: a panel
  that asked for something it may not have can say so on screen.

**`embed` is a second grant, not a wider `net`.** Brokering means the host makes
the call and no third-party code runs; embedding means the frame loads the page
*itself*, scripts and all. Those are different amounts of trust and they get
different lines in the manifest. `embed` widens `frame-src` and nothing else —
`connect-src` stays `'none'` in every panel, always. Two limits are the remote
site's to impose rather than ours: most large sites send `X-Frame-Options` and
refuse to be framed at all, and a form inside an embedded page cannot submit,
because a nested frame never holds more sandbox privilege than the frame around
it. `openExternal` remains the answer when a page needs a real browser.

**Settled: a refusal is a question, not a verdict.** Default-deny on its own is a
dead end — a builder that forgets a hostname ships a panel that refuses its own
calls, and the user meets an error instead of a working panel. So the first time
a panel reaches an undeclared host, the host asks: *always*, *for now*, or *no*.
"Always" writes the host into `manifest.json` — the same field the builder
declares, never a parallel store of user-approved hosts, because two records of
what a panel may reach would eventually disagree.

This is also the consent moment the network grant otherwise lacked. Read-a-
project-file plus reach-a-host is an exfiltration path an agent could assemble
without anyone reading the manifest, and logging every call made that
*auditable* but not *approved*. One mechanism closes both.

Three properties keep the prompt from becoming the thing users click through:

- **"No" is remembered for the session.** A panel polling a refused host would
  otherwise reopen the dialog forever, and a modal you cannot escape is worse
  than the capability it guards. Escape and the close button both mean no.
- **Concurrent askers share one dialog.** Six requests on mount is an ordinary
  dashboard, not an edge case; without this it is six stacked modals.
- **Answers are not cleared on every panel edit.** Re-asking after each save
  during a build would train exactly the reflex a consent prompt must not create.
  They are cleared when the workspace changes, which is a different question.

Only an undeclared *host* is ever put to the user. A `file://` URL or credentials
in a URL are not missing grants and are never a question — hence `reason` on the
refusal, so the two cannot be confused.

### A browser is not an embed

`<Embed>` runs into a wall that has nothing to do with this app: most of the web
sends `X-Frame-Options`, and a page that refuses to be framed renders as a blank
rectangle no matter what the embedder does. That is not a bug to fix — it is the
site's decision, enforced by Chromium in the embedder.

**Settled: a real browser is a host-rendered surface a panel drives, declared as
`permissions.browse`.** Not an allowlist, deliberately: `net` and `embed` are
lists because the panel names where it is going, but a browser goes wherever the
person using it clicks, and a list would read tighter than it is — the worst
property a grant can have. It is the heaviest thing a panel can declare and it
says so plainly instead of hiding inside `embed`.

The mechanism is rung 2 again — the panel asks, the host does it. The panel posts
where it wants the surface and what to show; the shell renders a `<webview>` over
that rectangle and reports navigation back, so the panel draws its own address
bar out of ordinary state. A panel cannot *create* a browsing context; it can
only ask for one, and the shell checks the manifest first.

Three choices worth the ink:

- **`<webview>`, not `WebContentsView`.** Native views composite above the whole
  window, and this app floats the chat and the dock over the panel canvas — a
  native view would punch through both (§7). A webview is an ordinary DOM
  element, so it clips and stacks like everything else. The cost is honest:
  `<webview>` is the least-supported API in Electron's surface, so it lives
  behind one component and nothing else knows it exists.
- **A cookie jar per panel** (`persist:panel-<id>`). A browser panel means real
  logins, and they have no business being reachable by the next panel the agent
  writes.
- **`webviewTag` is affordable only because panels stay in frames.** It is a
  capability of the shell renderer, which runs our code alone; generated code
  executes in a sandboxed frame on another origin and never touches it. The two
  decisions are coupled — if panels ever moved in-tree, this would have to come
  back off, because generated code in the context that can spawn browsers is a
  different app with a different threat model. That coupling is an argument for
  the frame, not against it.

**Reading the page, and what it costs.** A browser panel can hand the agent what
it is showing — `web.page()` for the live DOM, `web.text()` for the visible text.
This required making an action able to *return* a value: an action was
fire-and-forget on the grounds that it mutates the panel and the result is on
screen, which holds for a button and fails for an action whose purpose is to
answer something the agent cannot see. So a call carries an id, the handler's
return travels back along the invocation path, and every call settles — a
timeout included, because a wedged panel would otherwise hang a turn nobody can
cancel. §3 is unchanged by this: the panel still declares the action, and the
manifest is still the grant.

Be clear about what that grant now means, because it is a bigger step than the
mechanism suggests. The surface has a persistent cookie jar, so the page it is
showing may be authenticated — mail, a ticket tracker, a bank. An action that
reads it hands *that* to the agent, and it is qualitatively unlike every other
action, which only ever exposed panel-local state. Reads are logged with origin
and size. **They are not yet gated by anything but the panel's own declaration**,
and since the builder writes that declaration, this is the same unclosed hole as
`browse` itself: the consent prompt that `net` gained applies to neither. Both
should get one.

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
so backend results flow to the agent and along bindings (§14) with no special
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
`row-ids → table` adapter (§17 #9) — each is a panel with outputs and no UI. The
unit of the workspace stops being a rectangle and becomes *a declared thing with
edges*, which is what the contract described all along. They live in the
workspace inspector rather than the layout grid, since there is nothing to
arrange.

**What it costs elsewhere**, so the bill isn't hidden:

- the reload pipeline gains a tier (§13) — a changed server restarts the process,
  keeps the frame, and fails in-flight calls
- the smoke test must exercise the server, and its stderr has to join the
  builder's feedback loop; otherwise the agent writes backend code blind, which
  is precisely the failure §13 exists to prevent
- a bundle (§15) containing any panel server cannot be the static web build, and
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

## 6. Sources: how the builder learns what is out there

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
trades accuracy for reach — the same shape as the reach ladder in §4:

| Source | How the shape is learned | What it costs |
|---|---|---|
| **An MCP server** (§3, `mcp.consumes`) | it describes itself: tools, resources, schemas | nothing invented, nothing probed |
| **A described API** — OpenAPI, GraphQL, JSON Schema | fetch the description | one request, and a description that may be a version behind |
| **Undescribed HTTP, or a web page** | probe it, and infer from what comes back | real requests, inferred types, and a shape only as good as the sample |

The explorer tries them in that order and says which rung it landed on. A
self-describing server is strictly better than an endpoint you have to poke,
which is why `mcp.consumes` was the first form of this and stays the preferred
one: "explore the API" is the fallback, not the goal.

### What exploring leaves behind

A **source** — the external equivalent of a dropped file, and the artefact the
builder actually reads:

```
.layers/sources/
  stripe-charges/
    source.json      # kind, base URL, auth *reference*, probedAt, which rung
    schema.json      # the shape — described or inferred, and labelled which
    sample.json      # one captured response: the closest thing to a dropped file
    notes.md         # what the explorer learned the hard way
```

`notes.md` will feel disproportionately valuable, and it is the part a tidier
design would leave out. Pagination style; the field documented as an integer that
arrives as a string; the endpoint that returns `200` with an error in the body;
the rate limit you discover at request thirty. That is twenty minutes of a
person's poking, and it is precisely what a builder starting cold does not know.
Written down once, the second panel against that source starts where the first
one finished.

**Shared versus local, one level out.** `source.json`, `schema.json` and
`notes.md` are committed: they are knowledge about the source, and they belong
beside the panels built from them. `sample.json` is not — a captured response
holds real data, and real data is this machine's business only. Same axis §9
already draws between panels and conversation, applied to sources.

**Credentials never enter the project.** `source.json` holds a reference —
`"auth": { "kind": "bearer", "secret": "keychain:stripe" }` — and the secret
lives in the OS keychain. The host injects it when it makes the call, which means
it is absent from the repo, absent from the panel frame (§4's rung 2 already
brokers exactly this, and now exists), and absent from a bundle (§15), which asks
for it at first run instead of carrying it.

### Exploring reads; it does not act

Two rules the design has already argued for elsewhere, neither of which survives
being left implicit:

- **A probe may read and must not act.** Description endpoints and idempotent
  reads, and nothing else, without a confirmation. §11's third containment rule
  applies with more force here than anywhere: the caller is an agent poking an
  unfamiliar API, and a `POST` it decided to "explore" is someone's real charge,
  ticket, or message. Non-idempotent exploration is a thing you say yes to, per
  call, with the request in front of you.
- **What comes back is data, never instruction.** A fetched page or an error body
  can carry text aimed at whatever is reading it. This is §11's injection path
  arriving through a new door — at *design* time rather than render time, which
  is worse, because the reader is the agent that is about to write code. Probe
  results are wrapped and framed exactly as an untrusted resource is, and a
  source whose content is scraped rather than described is stamped
  `trust: "untrusted"` so §14 carries the label to everything built on it.

**And a source goes stale.** `probedAt` is recorded because a schema is a
photograph, not a contract. When a live response stops matching the recorded
shape, that is a build request — the §14 move again, where a mismatch is
something the agent adapts rather than something the runtime papers over — and
never a silently empty chart.

### The explorer should be a panel

It is a view over data with a few actions, which is the definition in §3. Making
it a panel rather than a shell surface is worth it for three reasons, in
increasing order of interest: the code already exists, since this is what panels
are; the agent drives it through the workspace MCP server (§11) like anything
else, so "show me what that endpoint returns" needs no new mechanism; and it
puts the contract under load at the exact point it is most likely to be too
narrow. **If §3 cannot express the explorer, §3 is wrong** — and that is much
better learned from a panel we wrote than from one the agent generated.

It also makes the explorer the first **built-in** panel: shipped rather than
generated, and therefore the thing that sets the house style §17 #6 wants a
seeded library to establish. The credentials objection resolves itself — the
explorer references a secret by name and the host injects it, so the panel sees
responses and never keys, exactly as any other rung-2 panel does.

## 7. Per-panel transcripts, and how messages get routed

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
      ├── read the data ──▶ dropped file, or a source (§6) ──▶ real types, real nulls
      │
      ├── search_library ──▶ match? ──▶ fork_template ──▶ adapt to this project
      │                        │
      │                        └──▶ no match ──▶ compose from stdlib (§5)
      │
      └── smoke test ──▶ ready        …and afterwards, optionally propose promotion
```

Both halves of looking matter, and they answer different questions. The library
says *what this kind of panel usually looks like*; the data says *what this
particular panel has to survive*. A builder with only the first writes something
plausible that breaks on your third row.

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
path (§13). Intermediate saves during a build do not remount; the panel stays in
`building` and shows progress, so you never watch it flicker through half-written
states. What reaches the screen is a version that passed its smoke test.

**Versioning.** Every accepted generation snapshots. `versions/` plus the
transcript means "this used to work, what changed?" is always answerable and
always reversible. Generated code regresses — this is the safety net that makes
that tolerable rather than infuriating, and it's nearly free if built in from
the start. Retrofitting it later is painful.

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

**Bounded, and visibly so.** A panel re-rendering in a loop writes gigabytes,
and a log that fills the disk is worse than no log. So it is capped and truncated
from the front — but a truncation is itself an entry, naming how many lines went.
A silently shortened log gets read as a complete one, which is the failure mode
of decoding a binary file as utf8: not an error, just plausible-looking wrong
data, believed. We have paid for that lesson once already.

The cap is also why this needs no new tool. A bounded log is a file, and the
agents already have `Read`; they only need to be told the path, the way they are
now told where panel source lives. A `read_panel_log` tool would exist purely to
tail a file we chose not to let grow.

**Entries carry the panel version**, and the log survives a rebuild rather than
being cleared with it. A revision's most valuable input is what the *previous*
code did, so the boundary has to be crossable — and stamping the version is what
keeps two generations of behavior in one file from reading as one confused
generation.

**Machine-local.** It is runtime detritus, and it quotes project data. Gitignored
with `state.json` and the conversation, for both reasons.

**A log entry is untrusted data, and this is where that stops being theoretical.**
A panel logs what it read, so project content — a CSV cell, a fetched document —
arrives verbatim in an agent's context. That is precisely the injection path §11
describes, and the log is the first thing in the system that actually opens it.
The `trust: "untrusted"` labelling §11 defers must therefore land *with* the log,
not after it: entries are wrapped and framed as data when handed to an agent, and
a line in a log file is never an instruction no matter how it is phrased. Getting
this wrong turns a debugging aid into a control channel that runs from anyone's
spreadsheet into a tool-calling agent.

**Diverse readers, one file.** The builder reads it on revision, the conversation
agent reads it when asked why a panel looks wrong, and it belongs on screen in
the panel's own pane beside the build log — same place, same reason. A human
diagnosing a panel and an agent diagnosing a panel want the identical thing, and
maintaining two views of it would mean one of them going stale.

## 8. Layout and the stability budget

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
refuses it and says the panel is closed (§11) rather than reporting success into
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

## 9. On-disk shape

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
    wiring.json               # the binding graph: output → input, and the
                              # document routing you chose by hand (§14)
    sources/                  # what the explorer found out there (§6)
      stripe-charges/
        source.json           # kind, base URL, auth reference, probedAt
        schema.json           # the shape, described or inferred
        sample.json           # one captured response — machine-local
        notes.md              # pagination, limits, quirks
    conversation/
      thread.jsonl            # the main chat, appended one line per message
      archive/                # threads rotated aside by "new conversation"
    layouts/
      default.json            # arrangement, pins, overrides, and what you closed
    panels/
      revenue-grid/
        manifest.json         # the contract declaration
        panel.js              # generated source
        transcript.jsonl      # this panel's build conversation
        log.jsonl             # what it did while running — capped, machine-local (§7)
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
and each panel's `state.json` and `log.jsonl` are machine-local and gitignored by
default.
`sources/` splits down the middle for the same reason: what was *learned* about a
source is knowledge worth sharing, and the response captured while learning it is
someone's live data, so `sample.json` stays local (§6).

**Ending a conversation is not ending the workspace.** Starting a new thread
rotates the old one into `conversation/archive/` and drops the provider session,
so the next message begins genuinely fresh — while panels, layouts and per-panel
transcripts stay exactly as they were. The conversation is the session; the
panels are the work, and the digest is what carries between them. Deleting a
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

## 10. Agent providers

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

## 11. The workspace MCP server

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
success into the void — the dock (§8) is what turned that from a rare accident
into something worth fixing, by making closing a routine act.

`read_panel_resource` is not built. Panels publish nothing yet, so `state.json`
rides along in `list_panels` instead — enough for "what is it showing", and
short of the resource model §3 describes. The trust labelling below is unbuilt
with it, and must land *with* the first published resource rather than after.

**The per-panel log (§7) is that first resource**, and it arrives sooner than a
published output will. A log quotes project content back to whoever reads it, so
the moment an agent reads one, the path below is open — with no `read_panel_resource`
involved, because a log is a file and the agent already has `Read`. Whatever
labelling the resource model was going to introduce has to exist by then, or the
first thing to walk through the door does so unescorted.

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
boundary, so `AgentProvider` (§10) never grows panel knowledge — it stays session
lifecycle, streaming, and cancellation. Any backend that speaks MCP gets the
whole panel surface for free, which is most of the work of a second provider.

**It also answers panel-to-panel wiring** (§14) without new machinery: the agent
reads one panel's resource and calls another panel's action. Wiring becomes
agent behavior rather than a subsystem — enough for one-offs, and the reason §14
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

## 12. Stack

**Electron + TypeScript + Vite**, with panels as sandboxed frames. Settled.

It fits on the merits: the renderer must be web (panels are web modules, and
"paint anything" means WebGL and canvas), and the agent backends are Node-native
— the Claude Agent SDK runs directly in the main process with no sidecar.

Two implementation details that follow, and shape §13:

- **Panels are served over a custom protocol** (`layers-panel://`), not
  `file://`. Panels live in the *user's project directory*, outside the app
  bundle, so they need a main-process protocol handler that serves them from
  there. This is also what makes a per-panel CSP, real origin isolation, and
  controllable cache-busting possible; `file://` fights all three.
- **Stdlib imports resolve via an import map** in the panel frame. A generated
  panel writes `import { Grid } from '@layers/grid'` and the handler resolves it
  to the app's bundled stdlib (§5) — so panels get vetted, offline primitives
  with no per-panel install step.

## 13. The panel reload pipeline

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
good version from `versions/` (§7) and hands the error to the builder agent.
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

`run_panel_smoke_test` (§10) has teeth only because of this. Without it the
builder agent writes blind and M1 is guesswork; with it, the agent iterates
against real feedback and broken panels are caught before they reach your
screen.

**One property worth protecting:** the file watcher doesn't care who wrote the
file. Agent-written and hand-edited panels take the identical path, so you can
always open `panel.js` in your own editor and fix it yourself — and the next
thing the agent reads is your change. You stay a first-class author of your
tools, not a spectator to them.

## 14. Composition: how panels reach each other

Panels that cannot see each other are several apps sharing a window. But the
moment they can, the isolation of §4 is worth exactly as much as what that reach
permits — so this is a contract question, not plumbing.

**What existed before this section, honestly: three half-mechanisms that didn't
join up.** `outputs` was declared in the manifest and *nothing consumed it* — a
panel could publish into the void. `mcp.resources` published the same values
under a second name, for the agent only. And §11 gave a real path — the agent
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

**Its own file, not the layout.** Open decision §17 #3 leaned toward putting
bindings in `layouts/default.json`; that's wrong on reflection. Layouts are
per-arrangement and there may be several, while the graph is a property of the
*panel set* — duplicating it per layout means two arrangements of one project can
disagree about how the data flows. A workspace you wired comes back wired
however you have it arranged, and `wiring.json` commits alongside `panels/` (§9),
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
  readable — and it's the same argument as §11's "wiring is agent behavior, not a
  subsystem," moved one level up.
- **Cycles are expected, not forbidden.** Selection ↔ highlight is a real
  pattern, not a mistake. Propagation runs in generations; a value structurally
  equal to the one already held does not re-propagate; a generation that exceeds
  its hop budget is cut and surfaced. Convergence by fixpoint, with a bound.
- **Trust travels.** A panel bound to an `untrusted` output is itself rendering
  untrusted content, and its own outputs inherit the label. Without this, §11's
  containment has a laundering hole — pass untrusted content through one hop and
  it arrives clean.
- **High-rate outputs coalesce.** `rate: "high"` tells the host to batch to an
  animation frame. Two panels exchanging per-frame data is usually a sign they
  want to be one panel.

**Binding is itself an action.** `bind` and `unbind` are workspace MCP tools
(§11) and shell affordances, so "wire the selection into the chart" is one agent
call that *persists*, and the shell can draw what's wired rather than leaving you
to infer it from behaviour. Same replayability as every other action (§3).

### Why this is worth building rather than leaving to the agent

Agent-mediated wiring stays for one-offs, but as the only mechanism it fails in
three specific ways: it costs a model round trip per event, it evaporates on
reload, and a bundle (§15) with no agent configured has no wiring at all. A
declared graph is cheaper, persistent, bundlable, and inspectable when it's
wrong. The agent's job moves from *being* the wire to *writing* it — which is the
same inversion panels themselves are.

Lands in **M4** (§16), with the agent-mediated path carrying M3.

### Documents, and the panel that opens one

The root holds what the work is about (§9), and for a long time nothing in the
shell said so. There was a dock for the panels — *what Layers made* — and no
counterpart for the documents. A file you dropped existed afterwards only in the
sentence you typed about it.

So: a **document rail**, and a double-click that opens a document in the panel
with the capabilities for its format.

**The rail is shell chrome, not a panel.** Its job is to open panels, and opening
a panel is a verb this design withholds even from the agent — §11's containment
refuses it, because the remedy for a closed panel is a person reaching for the
dock. A generated panel cannot hold a capability the agent is denied. (§6's "the
explorer should be a panel" is about the *sources* explorer — remote endpoints,
`.layers/sources/`, M5. A document tree is not that object and does not discharge
its load test.)

**It overlays; it does not reserve space.** A rail that occupied layout would
push `reflow` across placements you chose, and §8 says your arrangement is not the
engine's to rearrange. The dock earns its place on the canvas by floating over
it, and the rail is held to the same rule.

**A document routes through `inputs`, not through a field of its own.** §3 already
names this edge. Inventing `opens` alongside it would be `outputs` and
`mcp.resources` all over again — one idea twice — and it would land in
`manifest.json`, which commits, so the renaming would cost a migration in
someone else's repo. What is implemented is one narrow slice of the declared
thing:

```jsonc
"inputs": [{ "name": "document", "type": "file", "accepts": ["*.csv", "*.tsv"] }]
```

One name, one type, bare extension globs. That makes this the first instance of
§17 #2 rather than a detour around it: when the rest of `inputs` lands, a
document is one input among many and nothing has to be unpicked.

**Defaults are scanned; only overrides are stored.** A row per document ever
opened is an index, and §8's dock is crawled rather than accumulated precisely
because an index drifts — it dangles on a rename, and a colleague's clone
inherits routing for files that were never committed. So the format default is
derived from the manifests on demand, and `wiring.json` records only what someone
*chose*:

```jsonc
{ "documents": { "revenue-2024.csv": "revenue-grid" } }
```

Written by "Open with…", never by a double-click. A builder's `*.csv` is a claim
about what its panel can do; it is not a person's decision about where their
documents go, and one must not silently become the other.

**A panel checks the document and refuses rather than renders.** This is the rule
that makes one panel over many documents safe, and it is the one thing here that
cannot be dropped. §6's whole argument is that the brief says what you want and
the file says what is true, which is why the builder reads a real specimen and
hardcodes what it found — the delimiter, the preamble rows, the date order. A
panel rewritten to handle *any* CSV knows none of that, and fails by rendering
wrong numbers rather than by not rendering. So the builder keeps reading the
specimen, and additionally verifies the document it is handed against the shape
it was built for. A mismatch renders a refusal that names what differed, which is
§6's staleness rule for sources applied to documents — never a silently wrong
chart. A refusal is also the natural way into "fork this for the new file".

Resolution, on double-click:

1. An explicit override names a panel that still exists → open it, set the input.
2. A manifest accepts the extension → open it, set the input, write nothing. Two
   claimants: most-recently-used wins, and the rest are under "Open with…".
3. Nothing matches → the composer is *prefilled and left unsent*.

**That third case is a gate, not a nicety.** It ends at a builder that reads the
file and writes code, so a double-click must not be enough to start one — the
same argument §9 makes for staging a dropped file rather than sending it, with
more at stake. Related, and true before this feature existed: the brief escorts
`log.jsonl` as untrusted and says nothing about the project files a builder reads
directly. A double-click is a much shorter path to that reader than typing a
sentence was, so the escort now covers both.

**What this deliberately does not do.** Two documents routed to one panel share
one frame, so the second re-targets the first and there is no side-by-side. That
is the default-app model, and the honest end state is a per-document *fork* —
the machinery already exists (`origin`, §17 #7). Which document a panel is
currently showing lives in `state.json`, machine-local: the file you were reading
is not a team fact and does not belong in a committed layout.

## 15. Bundling: freezing a workspace into an app

The workspace is generative right up until you are happy with it. Then the value
inverts — what you want from a tool you have finished shaping is that it *stops
changing*. **Bundle** is that button: it takes the workspace as it currently
stands and emits a fixed artifact that runs without an agent.

**This is what the rest of the design has been paying for.** Bundling is close to
a copy operation here, and that is not luck:

- Panels are files, not `eval` in a render loop (§1) — there is something to copy.
- Dependencies are pinned at first resolve and bundled to disk (§5) — the supply
  chain is already frozen, offline, and bit-identical.
- Layout persists with your overrides baked in (§8) — the arrangement you earned
  is data, not a runtime negotiation.
- Panel state is externalized by contract (§13) — a starting state can be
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
  wiring.json      # the binding graph (§14) — a bundled workspace comes back wired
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
comes back, with the workspace MCP server (§11) minus anything that creates or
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

## 16. Build order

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
  persistence, and the binding graph (§14) — declared wiring, trust propagation,
  `bind`/`unbind`. Where panel quality stops being luck and a workspace starts
  behaving like one app rather than several.
- **M5 — reaching outward.** Sources and the explorer panel (§6): the keychain,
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
- **M7 — freezing.** The bundler and `layers run` (§15). Deliberately last: you
  cannot freeze an arrangement until layout, persistence, and the package store
  are the things being frozen. Everything it needs already exists by M4 — M7 is
  mostly the honesty check on the runtime/shell split.

The library cannot come earlier: you need the contract settled and generation
working before you know what a good template looks like. But the `origin` stamp
(§9) should be written from **M1**, even while nothing forks yet — lineage is
the one part of this that is genuinely painful to add after the fact, because
panels created without it can never be told where they came from.

**The per-panel log (§7) should also land early — with M2, not with the
resource model it belongs to.** It reads like polish, and it is instead the
cheapest thing that makes every later revision better: the builder stops
re-deriving what its own code does and reads what it did. The build log taught
this the expensive way, by making two failures obvious the moment it existed that
had been invisible for weeks. The one thing that cannot be deferred alongside it
is the trust labelling (§11) — a log is where project content first reaches an
agent, so the escort has to arrive with it.

The honest risk sits at **M0/M1**, not at the end: if the contract is wrong, you
find out by watching generated panels strain against it, and the fix is
cheapest before there are many. Expect to revise the contract during M1 and
budget for it — that revision is the point of sequencing it this way, not a
setback.

## 17. Open decisions

Not blocking, but worth settling before the code hardens around a guess:

1. ~~**Panel language.**~~ **Settled: React (`.jsx`), transformed per file.** The
   earlier worry — that a compile step in the reload path would slow the agent's
   feedback loop — does not survive measurement: a single-file esbuild transform
   is ~1–5ms against an agent round-trip of seconds. See §3.
2. **Data flow.** *Partially settled: reactive, and one slice of it is built.*
   Snapshot-at-spawn is simple but goes stale; reactive declared-dependency is
   right but more machinery. The document input (§14) is the first instance and
   went the reactive way — the host pushes an `input` message, the panel reads it
   through `useInput` and re-reads the file. What that decided cheaply is the
   *shape*; what remains open is the rest of the surface — `request` for pull,
   and whether a panel is told an input changed or handed the new value, which
   only matters once an input is large enough that the difference costs
   something.
3. ~~**Persistent panel-to-panel wiring.**~~ **Settled: a declared binding
   graph, in its own `wiring.json` — not in the layout.** The layout was the
   earlier guess and does not survive scrutiny: layouts are per-arrangement and
   there may be several, while the graph belongs to the panel set. See §14, which
   also folds `mcp.resources` into `outputs` on the way. The agent-mediated path
   (§11) still carries M3.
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

8. **Receiving a bundle.** §15 is one-directional: you bundle out. But the
   person you send it to will want to change something, and a bundle is
   deliberately unable to. Does Layers **adopt** a bundle back into a workable
   project — panels and layout restored, transcripts and lineage gone, a
   `bundle.json` origin stamp standing in for them — or is the answer simply
   "ask for the project"? Adoption is cheap to implement and reuses the fork
   machinery (§9); the risk is that it makes the bundle look like a distribution
   format for *projects*, which it is not. Leaning adopt, with the missing
   history stated plainly rather than papered over.

9. **Adapter panels.** §14 forbids transforms in a binding, so a type mismatch is
   resolved by editing one of the two contracts. The third option is a
   one-in-one-out **adapter panel** — no UI, whose whole job is `row-ids →
   table`. §4 makes this *legal* (a headless panel is just a panel), which
   settles the mechanism and leaves the taste question: it keeps two working
   contracts from being bent toward each other, at the cost of a workspace that
   accumulates invisible plumbing nobody remembers wiring. Leaning allow, never
   as the builder's first move.

10. **Server language.** A panel server is Node because the host is (§12), which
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

12. **Writing to a source.** §6 makes exploring read-only, which is right for
    exploring and leaves Layers a *viewer* of everything it reaches. Eventually a
    panel will want to file the ticket, update the row, post the message — and
    the machinery is all there (a declared action, a brokered request, §11's
    rule that effects outside the panel need confirmation). What is missing is
    the taste: a confirmation per call is safe and unusable at ten rows, a
    blanket grant is neither. Probably a declared, scoped write grant plus a
    reviewable log of what it did, but this is guesswork until something real
    wants it.

13. **Where source knowledge belongs.** A source record is per-project, and yet
    "how to talk to the Stripe API" — the pagination, the quirks, the schema — is
    exactly the kind of thing that should be learned once and reused, which is
    the argument §9 makes for the library. So does `notes.md` promote upstream
    the way a panel does, leaving credentials and base URLs behind? Leaning yes,
    and leaning further that this is *more* valuable than template promotion,
    because a quirk is discovered painfully and a layout is not. Unbuilt, and it
    needs the library first.

14. **How much a panel should log.** §7 settles that panels log and who reads it;
    it does not settle the volume, and both failures are real. Log too little and
    the file answers nothing the code could not — a revision still starts from a
    guess. Log too much and every render writes a page, the cap evicts the entry
    that mattered, and the log becomes a bulk channel for project content into an
    agent's context, which is the injection surface §11 would rather keep narrow.
    The instinct is *decisions, not data*: log that a delimiter was sniffed as
    `;` and that 4 columns were found, not the rows. A shape is almost always
    enough to locate a bug and is far less to quote. Whether the builder can be
    held to that in prose, or whether the runtime has to cap entry size and count
    per mount, is the part only real panels will answer — and it is the same
    calibration problem as item 11, so watch it the same way: a log nobody reads
    is too quiet, a log the agent summarizes before using is too loud.
