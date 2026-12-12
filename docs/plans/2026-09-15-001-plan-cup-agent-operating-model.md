# Plan: Grantbound as the operating model for the whole agent framework

**Status:** proposal · **Date:** 2026-09-15

Make the [Grantbound](https://github.com/Capability-UI/Capability-UI)
the single data model, permission set, and audit trail for the entire harness:

1. **Everything the agent creates becomes a Grantbound resource** with strict, deny-by-default policies.
2. **Subagents become first-class, reusable principals** — saved system prompt, subagent-specific memory, and a Grantbound-scoped capability/resource set — spawnable now and re-launchable in later sessions.
3. **Grantbound is the operating model** for granting subagents capabilities (via policy + least-privilege delegation) and for governing every action (via receipts).

---

## Implementation status

**Landed on `main` (tested):**
- **SQLite persistence in Grantbound core** — `GRANTBOUND_SQLITE_SCHEMA`, `openNodeSqlite` (over Node's built-in `node:sqlite`, zero deps), and `SqliteGrantboundPersistence` implementing `GrantboundPersistence`. *(Capability-UI)*
- **`.harness/grantbound.db`** — agent **memory** and **sessions** moved into SQLite keyed by subject, plus a persisted **receipt sink**; the read **access model** is enforced (`src/grantbound-store.ts`).
- **Reusable subagents** — `harness subagent create | list | run`, saved prompt + subject-keyed memory, and **Grantbound-scoped capabilities** (`src/subagent.ts`, `allowCapabilitiesFor`). See [docs/subagents.md](../subagents.md).

**Planned (not yet implemented):**
- Artifact **resource registry** + strict per-artifact policies (Part A.1–A.2).
- **Governed execution** / sandbox `workspace.exec` (Part A.3).
- **In-loop spawn** `harness.subagent.spawn` + least-privilege **delegation** (Part B.3).
- Optional **global `~/.harness` scope** (shared subagents/memory).

---

## 1. How the workspace and execution work today

- **Writing.** `workspace.write` / `workspace.edit` go through `Workspace` (`src/workspace.ts`), which confines every path to the workspace root (`assertInside` rejects `..` and absolute escapes). So file *reads/writes/globs/greps* are jailed.
- **Executing saved code.** Yes — the agent can run whatever it writes. It writes e.g. `solve.py`, then calls `workspace.bash {command: "python3 solve.py"}`. `runBash` (`src/fs-tools.ts`) spawns **`bash -lc <command>` with `cwd = workspace.root`, the full inherited `process.env`, and a 30s timeout** (`BASH_TIMEOUT_MS`). This is the harness's Turing-complete escape hatch: build, run tests, execute generated programs.
- **Important gap.** `workspace.bash` is **not** sandboxed the way the file tools are: it is a real login shell, so a command can read outside the workspace (`cat /etc/passwd`), and it **inherits the full environment, including secrets** like `OPENAI_API_KEY`. Only the *file* capabilities enforce the jail; execution does not. Locking this down is a core motivation for this plan.

### How Grantbound is used by the agent protocol today

```mermaid
flowchart LR
  Host["host.ts: denyByDefault()"] -->|"register + policy.allow<br/>(discover/inspect/execute)"| Grantbound["Grantbound engine"]
  AL["loop.ts"] -->|"grantbound.project(agent:coder)"| Grantbound
  Grantbound -->|"AuthorizedView: tool set"| AL
  AL -->|"grantbound.execute(name, args)"| Grantbound
  Grantbound -->|"authorize + validate schema + run handler"| H["capability handler (tools.ts)"]
  Grantbound -->|"Receipt (succeeded/denied)"| AL
```

- `host.ts` builds a **deny-by-default** Grantbound, `register`s each coding capability, and `policy.allow`s `agent:coder` to `discover`/`inspect`/`execute` them.
- `loop.ts` calls `grantbound.project()` to get the authorized tool set, then routes every tool call through `grantbound.execute()` — which authorizes, validates input against the capability's `inputSchema`, runs the handler, and emits a **receipt**.
- **What Grantbound governs today:** only *capabilities* (tools). **What it does not:** the files/memory/skills/sessions the agent produces are plain workspace state with no resource identity, no per-artifact policy, and no receipts. This plan closes that gap.

### Where is the database today? (there isn't one)

There is **no database** in the current system. Two layers of state, both non-DB:

- **Grantbound runtime** is purely **in-memory**: `host.ts` calls `denyByDefault()`, whose engine keeps resources, policies, action tokens, delegations, and receipts (`MemoryReceiptSink`) in RAM. All of it is lost when the process exits.
- **Harness state** is **flat files** under `.harness/` (`prompt.md`, `progress.md`, `memory.json`, `feature_list.json`, `sessions/*.jsonl`, `skills/`, `agents/`).

Grantbound core *does* define a persistence seam — the `GrantboundPersistence` and `SqlClient` interfaces in `persistence.ts` — but the only concrete implementation shipped is **Postgres** (`PostgresPersistence` + `GRANTBOUND_POSTGRES_SCHEMA`, mirrored by `sql/001_cup_initial.sql`), and **nothing in the harness uses it**. So resources, policies, and receipts have nowhere durable to live.

**Decision: use SQLite, not Postgres.** This plan introduces a single **SQLite** database at `.harness/grantbound.db` as the durable store for the Grantbound model (resources, policies, delegations, receipts, subagent specs). SQLite fits a per-workspace, single-process agent far better than Postgres: no server, one file, trivial backup/versioning, and Node's built-in `node:sqlite` (`DatabaseSync`) means **zero new dependencies**. The `SqlClient`/`GrantboundPersistence` interfaces are DB-agnostic, so this is an additive backend, not a rewrite.

---

## Install & run model — one tool, many workspaces

The **`harness` CLI is installed once and lives outside any project** (build it, then
`npm link` / `npx` / global install). You point it at a project with `--workspace`
(or by `cd`-ing into it). **Each workspace gets its own `.harness/`** — the *tool* is
shared, but the per-project state (prompt, memory, sessions, and the planned
`grantbound.db`) is **not** shared across workspaces. Exactly like one `git` binary managing
many repos, each with its own `.git/`.

```mermaid
flowchart TB
  CLI["harness CLI<br/>installed once — outside any project"]
  CLI -->|"--workspace ~/project-a"| A["project-a/ (workspace root)"]
  CLI -->|"--workspace ~/project-b"| B["project-b/ (workspace root)"]
  CLI -->|"--workspace ~/project-c"| C["project-c/ (workspace root)"]
  A --> HA[".harness/<br/>project-a state + grantbound.db"]
  B --> HB[".harness/<br/>project-b state + grantbound.db"]
  C --> HC[".harness/<br/>project-c state + grantbound.db"]
```

> One `harness` binary, N workspaces; **each workspace has its own `.harness/`**
> (its own memory, sessions, and `grantbound.db`). The `.harness/` is per-project, never shared.

---

## Storage layout — where everything lives

**First, the two things people confuse — workspace root vs `.harness/`:**

- **Workspace root** — the folder you point the agent at with `--workspace <dir>`. This is **your project**: the code the agent reads, writes, and runs. Every file tool (`workspace.read/write/edit/glob/grep`) is jailed to this folder. *You* own it.
- **`.harness/`** — a **hidden folder the harness creates *inside* the workspace root** to keep **its own** operational state: the system prompt, the agent's memory/progress, session logs, skills, subagent definitions, spilled outputs, and (planned) the `grantbound.db` database. *The harness* owns it.

Think of it exactly like **`.git/` inside a repository**: your files sit in the project folder, and a single hidden control directory (`.git/` for Git, `.harness/` for the agent) lives inside it holding the tool's own bookkeeping.

> **workspace root = your project · `.harness/` = the agent's brain/notebook, nested inside it.**

In the tree below, indentation shows this nesting: `.harness/` is a child of the workspace root.

Legend: **[now]** exists today · **[plan]** introduced by this plan.

```text
<workspace root>/                      # [now] YOUR PROJECT (jail for file tools)
├── AGENTS.md                          # [now] injected into the system prompt
├── skills/                            # [now] repo-level skills (SKILL.md), optional
├── <project files…>                   # [now] what the agent reads / writes / executes
└── .harness/                          # [now] THE AGENT'S OWN STATE (like .git/ — tool-owned)
    ├── prompt.md                      # [now] base system prompt (config)
    ├── feature_list.json              # [now] feature pass/fail
    ├── skills/                        # [now] harness-scoped skills (SKILL.md)
    ├── artifacts/<label>.txt          # [now] spilled tool outputs (>32 KB)
    ├── progress.md · memory.json      # [now] → [plan] MOVE INTO grantbound.db (agent memory)
    ├── sessions/<runId>.jsonl         # [now] → [plan] MOVE INTO grantbound.db (agent sessions)
    ├── agents/                        # subagents
    │   └── <name>/
    │       ├── SKILL.md               # [now] read-only spec surfaced in the prompt
    │       ├── spec.json              # [plan] id, grants, resource scopes, model
    │       ├── prompt.md              # [plan] saved subagent system prompt (reused)
    │       └── workspace/             # [plan, optional] jailed subdir for FS isolation
    │                                  #   NB: this subagent's memory + sessions live in
    │                                  #   grantbound.db, owned by agent:sub:<name> — not on disk
    └── grantbound.db                         # [plan] SQLite: Grantbound model + memory + sessions (per subject)
```

```mermaid
flowchart TB
  WS["Workspace root<br/>= YOUR PROJECT (file-tool jail)"]
  WS --> AGM["AGENTS.md"]
  WS --> RSK["skills/ (repo skills)"]
  WS --> PROJ["project files<br/>agent reads / writes / executes"]
  WS --> H[".harness/<br/>= agent's own state (like .git/)"]
  H --> CFG["prompt.md · feature_list.json<br/>skills/ · artifacts/"]
  H --> AGENTS["agents/&lt;name&gt;/<br/>spec.json · prompt.md (config)"]
  H --> DB[("grantbound.db (SQLite)")]
  DB --> CORE["subjects · resources · policies<br/>delegations · receipts"]
  DB --> MEM["memory (per subject)<br/>main + each subagent"]
  DB --> SES["sessions (per subject)<br/>main + each subagent"]
```

### What lives where

| Thing | Where it lives | Status | Governed by |
| --- | --- | --- | --- |
| Project files the agent creates/edits | Workspace root (on disk) | now | jailed file tools; **[plan]** each also a Grantbound `artifact:file:<path>` resource |
| Base prompt / features (config) | `.harness/prompt.md`, `feature_list.json` | now | harness config → system prompt |
| Skills | `skills/` (repo) and `.harness/skills/` | now | listed in prompt; loaded via `harness.skill.read` |
| **Agent memory** (main + each subagent) | today `.harness/{progress.md,memory.json}` → **`grantbound.db`** `memory:<subject>` | now → plan | Grantbound resource, `owner = subject`; policies below |
| **Agent sessions** (main + each subagent) | today `.harness/sessions/<runId>.jsonl` → **`grantbound.db`** `session:<subject>:<runId>` | now → plan | Grantbound resource, `owner = subject`; policies below |
| Spilled large outputs | `.harness/artifacts/<label>.txt` | now | referenced from observations |
| Grantbound runtime (resources, policies, receipts, delegations, action tokens) | **in-memory (RAM)** | now | ephemeral; lost on exit |
| **Durable Grantbound model** (subjects, resources, policies, delegations, receipts, prepared actions) | **`.harness/grantbound.db` (SQLite)** | plan | `SqliteGrantboundPersistence`; rehydrated into the engine on boot |
| Subagent definition | `.harness/agents/<name>/spec.json` + `prompt.md` | plan | resource `subagent:<name>`; subject `agent:sub:<name>` |

### Access model for memory & sessions (Grantbound-governed)

Memory and sessions are **Grantbound resources in `grantbound.db`**, one owner per subject, addressed
so that ownership is explicit:

- `memory:<subjectId>` (e.g. `memory:agent:coder`, `memory:agent:sub:reviewer`)
- `session:<subjectId>:<runId>`

Each resource carries `owner = <subjectId>` and metadata `{ agentKind: "main" | "subagent", subagentName? }`, so a reader always knows **whose** memory/session it is.

Policies (deny-by-default; everything not allowed is denied):

- **Main agent (`agent:coder`)** — `allow read` on **all** `memory:*` and `session:*`.
  It can read any subagent's memory and sessions, and reads return the `owner` +
  `agentKind`, so it always distinguishes **main vs subagent** state.
- **Each subagent (`agent:sub:<name>`)** — `allow read` on **only** its own
  `memory:agent:sub:<name>` and `session:agent:sub:<name>:*`. It cannot read the
  main agent's or sibling subagents' memory/sessions.
- **Writes** — every subject may `create/update` only its **own** memory and session
  resources.

```mermaid
flowchart TB
  subgraph DB["grantbound.db"]
    MM["memory:agent:coder"]
    MS["session:agent:coder:*"]
    RM["memory:agent:sub:reviewer"]
    RS["session:agent:sub:reviewer:*"]
  end
  Main["agent:coder (main)"] -->|"read all (labeled by owner)"| MM
  Main --> MS
  Main --> RM
  Main --> RS
  Sub["agent:sub:reviewer"] -->|"read own only"| RM
  Sub --> RS
  Sub -. "denied" .-> MM
  Sub -. "denied" .-> MS
```

### Two clarifications

- **A governed artifact is split:** its **bytes stay on disk** in the workspace, while its **identity, owner, provenance, sensitivity, policy, and receipts live in `grantbound.db`**. The DB never duplicates file contents — it points at the path (plus a content hash for lineage) and the `read` handler streams the bytes through the jail.
- **A subagent shares the project workspace by default**, but its **memory and sessions are its own Grantbound resources in `grantbound.db`** (`memory:agent:sub:<name>`, `session:agent:sub:<name>:*`), and it runs with a **restricted Grantbound view** (only the capabilities/resources it was granted or delegated). Per the access model above, the main agent can read a subagent's memory/sessions (labeled by owner) but the subagent cannot read anyone else's. For stronger filesystem isolation, a subagent can optionally be pinned to a jailed `workspace/` subdirectory under its home instead of the shared root.

---

## Scope — workspace-specific by default, shareable by design

**Default: everything is workspace-specific.** Subagents, memory, and sessions all
live in the per-workspace `.harness/grantbound.db`, so a subagent defined in `project-a`
and its memories/sessions do **not** leak into `project-b`. That isolation is the
safe default.

**Optional shared/global scope (opt-in).** Because these are Grantbound *resources* with a
`scope` attribute, sharing is just a storage-location + policy choice, not a rewrite.
Add a user-level home `~/.harness/` (overridable via `$HARNESS_HOME`) with its own
`grantbound.db` ("global store"). On boot, Grantbound loads **global + workspace** resources into
one engine; the access model still applies, and **workspace resources win on id
conflicts** (project overrides global).

| Thing | Default scope | Optional shared scope |
| --- | --- | --- |
| Subagent **definition** (prompt + capability set) | workspace | **global** (`~/.harness`) → reuse the same persona in every project |
| Subagent **memory** | workspace (fresh per project) | **global** → the subagent accumulates cross-project knowledge |
| Main-agent **memory** | workspace | optional **global tier** for cross-project prefs (e.g. coding conventions), merged read-side |
| **Sessions** | workspace (a run targets one project) | optional **global audit index**; content stays workspace-owned |

So a "reviewer" subagent can be defined once at global scope and reused everywhere,
and you separately choose whether it carries **global memory** (learns across
projects) or **workspace memory** (same persona, isolated memory per project).

```mermaid
flowchart TB
  subgraph Global["~/.harness (global store — optional)"]
    GSub["subagent:reviewer (global)<br/>+ optional global memory"]
    GMem["memory@global (cross-project prefs)"]
  end
  subgraph WA["project-a/.harness/grantbound.db"]
    AMem["memory + sessions (workspace)"]
  end
  subgraph WB["project-b/.harness/grantbound.db"]
    BMem["memory + sessions (workspace)"]
  end
  GSub -. "reused in" .-> WA
  GSub -. "reused in" .-> WB
  GMem -. "merged read" .-> WA
  GMem -. "merged read" .-> WB
```

> Rule of thumb: **sessions are inherently per-workspace; memory and subagents are
> per-workspace by default but can be promoted to a shared `~/.harness` global store.**

---

## 2. Target model: Grantbound everywhere

Model every first-class entity as a Grantbound **subject** or **resource**, governed by **policies**, audited by **receipts**, persisted across sessions.

```mermaid
flowchart TB
  subgraph Subjects["Subjects (principals)"]
    U["user:*"]
    C["agent:coder"]
    S["agent:sub:&lt;name&gt;"]
  end
  subgraph Resources["Resources"]
    Cap["capability:* (tools)"]
    Art["artifact:file / memory / skill"]
    Sub["subagent:&lt;name&gt; (spec + prompt)"]
    Sess["session:&lt;id&gt;"]
  end
  Pol["Policy store (deny-by-default)<br/>allow / deny / delegate + obligations"]
  Rec[("Receipts (durable audit)")]
  Store[(".harness/grantbound.db (SQLite)")]

  Subjects -->|"operations: discover/inspect/read/create/update/delete/execute/share/delegate"| Pol
  Pol --> Resources
  Resources --> Rec
  Pol --> Rec
  Store -. "rehydrate on boot" .-> Pol
  Store -. "rehydrate" .-> Resources
```

**Concept → Grantbound construct mapping:**

| Harness concept | Grantbound construct |
| --- | --- |
| Tools | `Capability` resources + `execute` policies (today) |
| Files / dirs the agent creates | `data` resources (`artifact:file:<path>`) with `read` handlers |
| Agent memory (main + subagents) | `grantbound.db` `memory:<subject>` resources — owner-scoped (main reads all; subagent reads own) |
| Sessions (main + subagents) | `grantbound.db` `session:<subject>:<runId>` resources — owner-scoped (same policy) |
| Skills / features | `data` resources (`skill:*`, `feature:*`) |
| Subagents | subject `agent:sub:<name>` **and** resource `subagent:<name>` (its spec/prompt) |
| "who may do what" | Policies (`allow`/`deny`, priorities, scope, obligations) |
| Parent → child least-privilege | `delegate()` grants (purpose, operations, scope, expiry, revoke) |
| Audit / provenance | Receipts (persisted `ReceiptSink`) |
| Sensitive-field handling | Obligations: `redact`, `require_confirmation`, `human_review`, `write_receipt` |
| Durable persistence | **SQLite** `.harness/grantbound.db` via `GrantboundPersistence` (subjects, resources, policies, delegations, receipts) |

---

## 3. Part A — Every artifact the agent creates is a Grantbound resource

### A.1 Resource registry
Add a `ResourceRegistry` (new `src/resources.ts`) that the write-path capabilities call after a successful mutation. For each created/updated artifact it `register`s (or version-bumps) a Grantbound `Resource`:

- **id:** `artifact:file:<relpath>` (path-addressed) — optionally also a content hash in metadata for lineage.
- **type:** `data`; **version:** bumped on each update; **sensitivity:** classified (default `confidential`; raise to `restricted` when a secret-scan flags the content).
- **owner:** the acting subject id (`agent:coder` or `agent:sub:<name>`).
- **description / schema:** file kind + metadata schema.
- **metadata (provenance):** `{ createdByReceiptId, capabilityId, sessionId, path, bytes, contentHash, createdAt, updatedAt }`.
- **read handler:** returns the artifact content through the jailed `Workspace` (so reads are policy-checked *and* path-safe).

### A.2 Strict default policy on creation
On registration, install least-privilege policies:

- `allow(owner, [read, update, delete], resource)` — the creator manages its own artifact.
- **No** grant for anyone else → deny-by-default keeps artifacts private until explicitly `share`d/`delegate`d.
- Sensitivity-driven **obligations**: `restricted` artifacts attach `require_confirmation` (or `human_review`) before `read`/`execute`; secret-bearing artifacts attach `redact` on `read`.
- Every create/update/delete emits a **receipt**, so "everything the agent made" has complete lineage.

```mermaid
flowchart LR
  W["workspace.write / edit"] --> OK{"write succeeded?"}
  OK -- "yes" --> Reg["ResourceRegistry.register/update"]
  Reg --> R["Grantbound resource artifact:file:&lt;path&gt;<br/>owner + provenance + sensitivity"]
  Reg --> P["Install strict policy<br/>owner-only read/update/delete"]
  Reg --> Rec[("Receipt: created/updated")]
  R -. "later access" .-> Gate{"grantbound.authorize(read/execute)?"}
  Gate -- "deny" --> D["blocked + receipt"]
  Gate -- "allow (+obligations)" --> Use["read via handler / governed exec"]
```

### A.3 Governed execution (bring `bash` under Grantbound)
Introduce `workspace.exec { resourceId, args? }` that runs a **registered code artifact** under policy instead of an arbitrary string:

- Authorizes `execute` on the artifact resource (deny-by-default; must be granted + marked executable).
- Runs it in a **constrained sandbox**: dedicated cwd, **scrubbed env** (drop `OPENAI_*` and other secrets), no network unless a `net:*` resource is granted, CPU/mem/time limits, output capped like today.
- Emits a receipt tying the run to the code resource.

Keep raw `workspace.bash` only behind a high-risk capability with a `human_review`/`require_confirmation` obligation (or disable it entirely in "strict mode"). This directly answers "can it execute saved code?" — **yes, but as a governed Grantbound action with a sandbox**, not an unaudited shell inheriting secrets.

---

## 4. Part B — Reusable, spawnable subagents

### B.1 Persisted subagent definition
Stored under `.harness/agents/<name>/`:

- `spec.json` — `{ id: "agent:sub:<name>", displayName, model?, grants: [{capability, operations}], resourceScopes: [...], memoryNamespace, sensitivityCeiling, spawnableBy: [subjectIds], createdAt, updatedAt }`.
- `prompt.md` — the subagent's **saved system prompt**, reused verbatim on every launch.
- **Memory and sessions are not files here** — they live in `grantbound.db` as `memory:agent:sub:<name>` and `session:agent:sub:<name>:*`, owned by the subagent subject, so they are subagent-specific, accumulate across sessions, and are governed by the access model above (main reads all labeled by owner; the subagent reads only its own).

### B.2 Each subagent is a Grantbound subject with its own capability set
- Register the subagent as subject `agent:sub:<name>` and as resource `subagent:<name>`.
- Its capability set is **pure Grantbound policy**: `policy.allow(agent:sub:<name>, execute, <capability>)` for **only** the granted tools; deny-by-default gives it nothing else. → *Grantbound is the operating model for what a subagent can do.*
- Its resource access is likewise policy: `allow(agent:sub:<name>, [discover,inspect,read], <resource/scope>)` for only the artifacts/paths it may touch.

### B.3 Spawning as a governed, least-privilege operation
New capability `harness.subagent.spawn { name, goal, delegate? }`:

1. Authorize the **parent** to `execute` the `subagent:<name>` resource (so not every agent can spawn every subagent).
2. Optionally **delegate** a scoped subset of the parent's own authority to the child: `grantbound.delegate({ from: parent, to: child, capability, operations, scope, purpose, expiresInMs })` — time-boxed, purpose-bound, and revocable via `revokeGrant`. This is least-privilege handoff.
3. Launch a nested `runAgentLoop` with `subject = agent:sub:<name>`, `prompt = <saved subagent prompt>`, memory loaded from the subagent's `grantbound.db` resource (`memory:agent:sub:<name>`), and a Grantbound view restricted to the child's grants (+ delegated grants).
4. The child's tool calls run through the same `grantbound.execute`, producing receipts **under the child subject**. The result returns to the parent as an observation + receipt; the delegation is revoked on completion/expiry.

```mermaid
sequenceDiagram
  actor Parent as agent:coder
  participant Grantbound
  participant Child as agent:sub:reviewer
  participant Tool as capability handler

  Parent->>Grantbound: execute(harness.subagent.spawn, {name:"reviewer", goal})
  Grantbound->>Grantbound: authorize execute on subagent:reviewer (allow)
  Grantbound->>Grantbound: delegate(parent→child, {read src/**}, purpose, TTL)
  Grantbound-->>Parent: receipt(spawn accepted)
  Note over Child: runAgentLoop(subject=child, saved prompt, child memory)
  Child->>Grantbound: execute(workspace.read, {path})
  Grantbound->>Grantbound: authorize via child grants + delegation (allow)
  Grantbound->>Tool: handler
  Tool-->>Grantbound: result
  Grantbound-->>Child: receipt(succeeded)
  Child-->>Parent: summary (observation)
  Parent->>Grantbound: revokeGrant(delegation)
```

### B.4 Reuse across sessions
Because spec + prompt + memory persist, a later top-level session re-launches the **same** subagent identity with its accumulated memory:

- CLI: `harness subagent create <name> --prompt <file> [--allow cap1,cap2]`, `harness subagent run <name> "<goal>"`.
- Programmatic: the parent agent calls `harness.subagent.spawn`.

Isolation guarantees: the child's memory and sessions are its own `grantbound.db` resources; it **cannot** read the parent's or sibling subagents' memory/sessions or any ungranted artifact (deny-by-default), while the main agent **can** read the child's (labeled by owner). Its capability set is its own, and every action is receipted under its subject.

---

## 5. Part C — Grantbound as the operating model for capabilities

Parts A/B make Grantbound the substrate for authority everywhere:

- **Granting a subagent capabilities** = adding `execute` policies for its subject (or delegating from a parent). Revoking = removing the policy / `revokeGrant`.
- **Resource availability** = `read`/`inspect` policies + delegation scope; nothing is visible or usable without an explicit allow.
- **Every action** (tool call, artifact read, code execution, spawn) = a `grantbound.execute`/`authorize` with a receipt.
- **Obligations** enforce guardrails uniformly: confirmation/human-review for destructive or `restricted` operations, redaction for sensitive reads, receipts always.

---

## 6. Cross-cutting concerns

- **Persistence (SQLite).** Grantbound is in-memory today (`denyByDefault()`), so resources/policies/receipts vanish between runs. Introduce a single **SQLite** database at `.harness/grantbound.db` as the durable store:
  - Implement a SQLite `SqlClient` over Node's built-in **`node:sqlite`** (`DatabaseSync`, zero deps; `better-sqlite3` is a drop-in alternative if a compiled driver is preferred), and a **`SqliteGrantboundPersistence`** implementing the existing `GrantboundPersistence` interface, plus a **`GRANTBOUND_SQLITE_SCHEMA`** (SQLite DDL: `TEXT`/`INTEGER`, JSON stored as `TEXT`, ISO-8601 timestamps — no `jsonb`/`timestamptz`/`pgcrypto`). These land in Grantbound core alongside the Postgres versions; Postgres stays available for multi-host deployments.
  - Back the `Grantbound` `ReceiptSink` with the same DB so every receipt is appended to `.harness/grantbound.db`.
  - The schema also holds the **memory and session** content: `cup_memory` (per-subject memory blob/entries) and `cup_sessions` (append-only per-subject session events), each linked to its `memory:<subject>` / `session:<subject>:<runId>` **resource** row so Grantbound policies gate every read/write (see the access model). Reads always return the `owner` + `agentKind` so the main agent can tell main from subagent state.
  - On boot, load subjects/resources/policies/delegations from SQLite into the in-memory engine (SQLite is the durable store; the in-memory engine remains the hot path). Use WAL mode and treat the single agent process as the sole writer; migrations are versioned SQL files applied at open.
- **Backward compatibility.** Ship behind flags (`CUP_STRICT=1`, `CUP_GOVERNED_EXEC=1`). Phase 1 is audit-only (register resources + receipts without blocking) so nothing breaks; enforcement turns on later.
- **Security hardening.** Sandbox governed exec (env scrub, fs/network limits, rlimits); classify sensitivity (secret scan) to drive obligations; keep action-token TTLs.
- **Testing.** Unit: registry create/version, deny-by-default artifact privacy, owner-only access, delegation grant/scope/expiry/revoke, subagent isolation (child cannot reach ungranted resources), sandboxed exec (secrets absent, path escape blocked). Integration: end-to-end spawn of a subagent; reuse across two sessions with growing subagent memory; a receipt-lineage assertion for a created-then-executed artifact.

## 7. Phases

1. **Audit foundation (SQLite)** — add `SqliteGrantboundPersistence` + `GRANTBOUND_SQLITE_SCHEMA` and a SQLite-backed `ReceiptSink` writing to `.harness/grantbound.db`; add the `ResourceRegistry` and register artifacts on write (non-enforcing).
2. **Strict artifact policies** — owner-only defaults, sensitivity classification, obligations; enforce reads through resource `read` handlers.
3. **Governed execution** — `workspace.exec` over registered code resources + sandbox; gate/disable raw `bash`.
4. **Subagent persistence & subjects** — spec/prompt/memory layout; register subjects + capability policies; `harness subagent create|run`.
5. **Spawn + delegation** — `harness.subagent.spawn`; least-privilege delegation with revoke; per-subagent memory across sessions.
6. **Grantbound-everywhere** — model skills/sessions/features as resources in `.harness/grantbound.db`; consolidate all durable state in SQLite (Postgres remains an optional backend for multi-host).

## 8. Open questions / risks

- **Resource identity:** path-addressed (`artifact:file:<path>`) vs content-addressed (`artifact:<sha>`) — path is stable/editable, content gives lineage; likely both (id by path, hash in metadata).
- **Registration overhead:** many small writes → many resources; batch and cap, and consider directory-level resources.
- **Sensitivity classification:** how aggressively to auto-flag secrets; false positives vs leak risk.
- **Sandbox implementation:** env-scrub + cwd + rlimits first; `bubblewrap`/`nsjail` for stronger isolation later.
- **Delegation UX:** default scope a spawn hands down; explicit vs inferred from the child's grants.
- **Migration:** existing workspaces have unregistered artifacts — lazily register on first access.
- **SQLite driver:** `node:sqlite` is built-in but currently emits an experimental warning; `better-sqlite3` avoids that at the cost of a native build. Pick one behind the `SqlClient` seam so it can be swapped.
- **Concurrency:** SQLite is single-writer. Fine for one agent process; if subagents run in separate processes, funnel writes through one owner or enable WAL + short-lived transactions and accept serialized writes.
