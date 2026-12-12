# Subagents

A **subagent** is a reusable, Grantbound-scoped agent persona. It has:

- a **saved system prompt** (reused verbatim on every launch),
- its own **subject identity** `agent:sub:<name>`,
- its own **memory and sessions** in `.harness/grantbound.db`, keyed by that subject,
- a **capability set** granted by Grantbound policy — deny-by-default gives it nothing else.

You define one once and launch it as many sessions as you like; each run resumes
the same persona with its accumulated, isolated memory.

> Implemented today: `subagent create | list | run` (top-level launch), in-loop
> `harness.subagent.run`, Grantbound-scoped capabilities, subject-keyed memory/sessions,
> and the read access model. Planned follow-ups: least-privilege `delegate()`.
> See the
> [Grantbound operating-model plan](plans/2026-09-15-001-plan-grantbound-agent-operating-model.md)
> and [complex-suite findings](plans/complex-suite-improvement-plan.md).

---

## CLI

```bash
# define a reviewer that may only read/search (no write/edit/bash)
harness subagent create reviewer --prompt ./reviewer-prompt.md \
  --allow workspace.read,workspace.glob,workspace.grep

# list saved subagents and their allowed capabilities
harness subagent list

# launch it as its own session (its saved prompt + its own memory)
OPENAI_API_KEY=... harness subagent run reviewer "review src/ for missing error handling"
```

`--allow` defaults to a read-mostly set (`workspace.read/glob/grep`,
`harness.memory.read/append_progress`, `harness.skill.read`,
`harness.features.read`) when omitted.

## Anatomy

```mermaid
flowchart TB
  subgraph Home[".harness/agents/&lt;name&gt;/ (files)"]
    SPEC["spec.json<br/>id agent:sub:&lt;name&gt; · allow[] · model?"]
    PROMPT["prompt.md<br/>saved system prompt"]
  end
  subgraph DB[".harness/grantbound.db (SQLite)"]
    MEM["memory: agent:sub:&lt;name&gt;<br/>progress + memory_json"]
    SES["sessions: agent:sub:&lt;name&gt;<br/>per-run events"]
  end
  subgraph Grantbound["Grantbound (deny-by-default)"]
    SUBJ["subject agent:sub:&lt;name&gt;"]
    POL["allow: only the granted capability ids"]
  end
  SPEC --> SUBJ
  SPEC --> POL
  PROMPT --> SUBJ
  SUBJ --> MEM
  SUBJ --> SES
```

- **Definition** (`spec.json` + `prompt.md`) lives in files under `.harness/agents/<name>/`.
- **Memory & sessions** live in `grantbound.db`, owned by `agent:sub:<name>` (see [the store](../src/grantbound-store.ts)).
- **Authority** is Grantbound policy: `allowCapabilitiesFor(grantbound, 'agent:sub:<name>', spec.allow)`.

## How `subagent run` works

```mermaid
sequenceDiagram
  actor User
  participant CLI
  participant Grantbound
  participant AL as Agent loop
  participant DB as grantbound.db

  User->>CLI: harness subagent run reviewer "<goal>"
  CLI->>CLI: loadSubagent(reviewer) -> spec + prompt
  CLI->>Grantbound: createHarnessCup(...) then allowCapabilitiesFor(agent:sub:reviewer, spec.allow)
  CLI->>DB: loadHarnessState(store, agent:sub:reviewer)  (its memory)
  Note over CLI: state.prompt := reviewer's saved prompt.md
  CLI->>AL: runAgentLoop(subject = agent:sub:reviewer, state, goal)
  AL->>Grantbound: project(agent:sub:reviewer)
  Grantbound-->>AL: view = ONLY granted capabilities
  AL->>Grantbound: execute(tool)  (ungranted ids are omitted from the view)
  Grantbound->>DB: receipts + session events (owner = agent:sub:reviewer)
  AL-->>CLI: result
  CLI-->>User: summary
```

The subagent runs as its **own subject**, so its authorized tool view contains only
its granted capabilities, and its memory/sessions/receipts are all owned by
`agent:sub:<name>`.

## Capability scoping & memory access

```mermaid
flowchart TB
  Main["agent:coder (main)"] -->|"read all (labeled by owner)"| M1["memory/sessions: agent:coder"]
  Main -->|"read"| M2["memory/sessions: agent:sub:reviewer"]
  Rev["agent:sub:reviewer<br/>allow: read/glob/grep"] -->|"read own only"| M2
  Rev -. "denied" .-> M1
  Rev -. "execute workspace.bash -> denied" .-> X["(not granted)"]
```

- **Capabilities:** the subagent's Grantbound execute view = exactly its `allow[]`.
  The harness also offers ungranted workspace tools as "NOT GRANTED" so an
  attempted `workspace.write` / `workspace.bash` is denied and receipted.
  See [complex-suite plan P1.5](plans/complex-suite-improvement-plan.md).
- **Memory:** a subagent reads only its own memory/sessions; the main agent may read
  any subject's (labeled by owner). Enforced by `assertCanRead(requester, owner)` in
  `src/grantbound-store.ts` (allow iff `requester === owner` or `requester === 'agent:coder'`).

## Files & APIs

| Path | Role |
| --- | --- |
| `src/subagent.ts` | `SubagentSpec`, `subagentSubject`, `createSubagent`, `loadSubagent`, `listSubagents`, `DEFAULT_SUBAGENT_ALLOW` |
| `src/host.ts` | `allowCapabilitiesFor(grantbound, subjectId, capabilityIds)` — grants a subject exactly those capabilities |
| `src/grantbound-store.ts` | subject-keyed memory/sessions + access model in `.harness/grantbound.db` |
| `.harness/agents/<name>/` | `spec.json` + `prompt.md` |

## Roadmap (from the plan)

- **In-loop spawn:** `harness.subagent.run { name, goal, maxTurns? }` is implemented
  so a running coder can launch a child without `workspace.bash`.
- **Least-privilege delegation:** the parent hands the child a scoped, time-boxed,
  revocable subset of its authority via Grantbound `delegate()` / `revokeGrant()`.
- **Optional global scope:** promote a subagent (definition and/or memory) to a shared
  `~/.harness` store so the same persona is reusable across projects.

See [Grantbound as the operating model](plans/2026-09-15-001-plan-grantbound-agent-operating-model.md).
