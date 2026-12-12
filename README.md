# agent-harness

A coding-agent CLI in the same family as Claude Code, Codex, Pi, and Prime Agent.
The [Grantbound](../Capability-UI) is the kernel for tool
definitions, authorization, and receipts; **this** repo owns the agent loop,
context assembly, session log, and the workspace jail.

- **Model-agnostic**: any OpenAI-compatible chat-completions endpoint (OpenAI, OpenRouter, local servers).
- **Capability-governed tools**: every tool call goes through Grantbound's deny-by-default policy and produces a receipt.
- **Jailed workspace**: all file and shell operations are confined to a single workspace root.
- **SQLite-backed state**: agent memory, sessions, and Grantbound receipts persist in a per-workspace SQLite database at `.harness/grantbound.db`, with an ownership-based access model.
- **Reusable subagents**: define a named subagent with its own saved system prompt, subject identity, subagent-specific memory, and a Grantbound-scoped capability set, then launch it as a session (`harness subagent run`).
- **Built-in autoresearch**: a Karpathy-style git-ratchet loop plus real benchmarks (HumanEval, HumanEval+, MultiPL-E TS) for improving the harness itself.

---

## Requirements

- Node.js **>= 20** (developed on Node 22).
- For `harness run`: an API key for an OpenAI-compatible endpoint.

No sibling checkout is required. The Grantbound kernel (`@grantbound/core`) is consumed
directly from the public [`Capability-UI`](https://github.com/Capability-UI/Capability-UI)
repository as a **pinned git dependency** (`git+https://github.com/Capability-UI/Capability-UI.git#<commit>`).
On install, npm clones that commit and runs Grantbound's `prepare` script to build it, so
`npm install` resolves the package with no sibling and no registry auth.

## Install & build

The harness builds standalone — no `../Capability-UI` needed:

```bash
cd agent-harness
npm install        # clones + builds the pinned @grantbound/core commit
npm run build
```

The CLI binary is `dist/src/bin.js` (exposed as `harness`). Re-run `npm run build`
after a clean install or any source change. For a no-build dev loop use
`npm run harness -- <args>` (runs `src/cli.ts` through `tsx`).

### Updating the pinned Grantbound version

Bump the commit SHA in the `@grantbound/core` dependency in `package.json`, then
`rm -rf node_modules package-lock.json && npm install` to re-pin.

> **Note:** npm records the lockfile `resolved` URL for GitHub git dependencies in
> `git+ssh://` form. If your environment lacks GitHub SSH access, force HTTPS with:
> `git config --global url."https://github.com/".insteadOf ssh://git@github.com/`

## Quickstart

```bash
# scaffold .harness/ state in a target workspace
npx harness init --workspace .

# list the Grantbound-authorized tools available to the coder agent
npx harness tools --workspace .

# run the agent against a goal (requires an API key)
OPENAI_API_KEY=... npx harness run "fix the failing test" --workspace .
```

## Providers & configuration

The harness talks to any OpenAI-compatible `/chat/completions` endpoint. Configure
it with environment variables or CLI flags (**flags override env**):

| Env var | Flag | Purpose | Default |
| --- | --- | --- | --- |
| `OPENAI_API_KEY` | `--api-key` | API key (required for `run`) | — |
| `OPENAI_BASE_URL` | `--base-url` | API root, e.g. an OpenRouter or local URL | `https://api.openai.com/v1` |
| `OPENAI_MODEL` | `--model` | Model id | `gpt-4.1-mini` |

Example against OpenRouter (or any compatible gateway):

```bash
export OPENAI_API_KEY="$OPENROUTER_API_KEY"
export OPENAI_BASE_URL="$YOUR_OPENAI_COMPATIBLE_BASE_URL"   # e.g. OpenRouter's /api/v1 root
export OPENAI_MODEL="anthropic/claude-sonnet-4"
npx harness run "make the tests pass" --workspace .
```

The provider layer (`src/provider.ts`) also handles real-world endpoint quirks:
it sanitizes Grantbound tool ids (which contain dots) into the OpenAI function-name
grammar and maps them back, retries transient/5xx errors with backoff, flattens
array-form message content, and strips reasoning-model `<think>` chain-of-thought
from the final answer.

## CLI reference

```
harness <run|init|tools|subagent> [prompt] [options]
```

| Command | Description |
| --- | --- |
| `run <prompt>` | Run the agent loop toward a goal as `agent:coder` (needs an API key). First-token verbs other than `run`, `init`, `tools`, and `subagent` are unknown commands (usage + exit 1), not a run prompt. |
| `init` | Create the `.harness/` layout in the workspace. |
| `tools` | List the Grantbound-authorized tools for `agent:coder`. |
| `subagent create <name> --prompt <file> [--allow a,b,c]` | Save a reusable, Grantbound-scoped subagent (own subject + memory). |
| `subagent list` | List saved subagents and their allowed capabilities. |
| `subagent run <name> <goal>` | Run a saved subagent as its own subject (needs an API key). |

| Option | Description | Default |
| --- | --- | --- |
| `--workspace <dir>`, `-C` | Workspace root (the jail) | cwd |
| `--max-turns <n>` | Turn budget for the loop | 40 |
| `--api-key <key>` | Override `OPENAI_API_KEY` | — |
| `--base-url <url>` | Override `OPENAI_BASE_URL` | — |
| `--model <id>` | Override `OPENAI_MODEL` | — |
| `--prompt <file>` | System-prompt file for `subagent create` | — |
| `--allow a,b,c` | Capability ids a subagent may use (`subagent create`) | read-mostly set |
| `--help`, `-h` | Show usage | — |

## Tools (Grantbound capabilities)

Tools are registered as Grantbound capabilities and authorized for the `agent:coder`
subject. Each carries a risk tier, side-effect metadata, and an argument schema
that is surfaced to the model as a function description.

| Capability | Risk | What it does |
| --- | --- | --- |
| `workspace.read` | low | Read a text file from the workspace. |
| `workspace.write` | medium | Create/overwrite a file. |
| `workspace.edit` | medium | Replace one exact, unique occurrence of a string. |
| `workspace.glob` | low | List files matching a glob. `*.md` is workspace-root only; `**/*.md` matches any depth including root. |
| `workspace.grep` | low | Search file contents by JavaScript regex. |
| `workspace.bash` | high | Run a shell command from the workspace root. |
| `harness.memory.read` | low | Read AGENTS.md, progress, skills, and features. |
| `harness.memory.append_progress` | low | Append a durable progress note. |
| `harness.memory.write_json` | medium | Persist a structured JSON memory value. |
| `harness.skill.read` | low | Load a named skill body from the catalog. |
| `harness.subagent.run` | high | Run a saved named subagent in-process (coder only). Prefer this over nesting `harness subagent run` in `workspace.bash`. |

## How the loop works

`src/loop.ts` implements a ReAct-style loop:

1. Project a Grantbound **authorized view** for `agent:coder` to get the tool set.
2. Build the system prompt from harness state (`src/context.ts`).
3. Ask the model for the next assistant turn (text + tool calls).
4. Dispatch each tool call through `grantbound.execute` — Grantbound authorizes it, runs the
   handler, and returns a **receipt**; the observation is fed back to the model.
5. Stop when the model emits no tool calls (`model_halt`) or the turn budget is hit (`max_turns`).

To keep context bounded, only the last `KEEP_LAST_FULL_OBSERVATIONS` (5) tool
outputs are kept verbatim; older ones are masked. Large observations are capped at
`OBSERVATION_CHAR_CAP` (32 KB) and spilled to a workspace artifact path. Shell
commands time out after `BASH_TIMEOUT_MS` (30 s). A timeout returns
`timedOut=true`, `reason=BASH_TIMEOUT`, and `exitCode` 124 (not a thrown
error). Nested `harness subagent run` inside `workspace.bash` is still bounded
by that timer. Prefer `harness.subagent.run` for in-process child sessions.
See `src/constants.ts` and the
[complex-suite improvement plan](docs/plans/complex-suite-improvement-plan.md).

## Harness state (`.harness/`)

State is split between **files** (config the agent reads) and a **SQLite database**
(`grantbound.db`, the durable Grantbound model + memory + sessions + receipts). `harness init`
writes the file tree **and** creates `.harness/grantbound.db`. `harness tools` still
uses in-memory Grantbound and does not require the DB. Init still scaffolds leftover
`memory.json`, `progress.md`, and `sessions/`; those files are **not**
authoritative once SQLite exists:

| Path | Role | Storage |
| --- | --- | --- |
| `prompt.md` | Base system prompt (config) | file |
| `feature_list.json` | Feature pass/fail tracking | file |
| `skills/` | Skill bodies loaded via `harness.skill.read` | files |
| `agents/<name>/` | Subagent definitions (`spec.json` + `prompt.md`) | files |
| `artifacts/*.txt` | Spilled large tool outputs (>32 KB) | files |
| **Agent memory** (progress + JSON) | keyed by subject | **`grantbound.db`** (`harness_memory`) |
| **Sessions** (per-run event log) | keyed by subject | **`grantbound.db`** (`harness_sessions`) |
| **Receipts** (authorization audit) | every `grantbound.execute` | **`grantbound.db`** (via `SqliteGrantboundPersistence`) |

Memory and sessions are keyed by **subject** and read-guarded: a subject reads its
own, and the main `agent:coder` may read any subject's (so it can inspect a
subagent's memory), enforced in `src/grantbound-store.ts` (`openGrantboundStore`). The SQLite
backend is Grantbound's `SqliteGrantboundPersistence` over Node's built-in `node:sqlite`.

## Subagents

A **subagent** is a reusable, Grantbound-scoped agent persona: a saved system prompt, its
own subject `agent:sub:<name>`, its own memory/sessions in `grantbound.db`, and a
capability set granted by Grantbound policy (deny-by-default gives it nothing else).

```bash
# define a reviewer that may only read/search (no write/edit/bash)
harness subagent create reviewer --prompt ./reviewer-prompt.md \
  --allow workspace.read,workspace.glob,workspace.grep

harness subagent list

# launch it as its own session (uses its saved prompt + its own memory)
OPENAI_API_KEY=... harness subagent run reviewer "review src/ for missing error handling"
```

- **Reusable across sessions:** the spec + prompt persist under
  `.harness/agents/<name>/`, and the subagent's memory accumulates in `grantbound.db`
  keyed by `agent:sub:<name>`, so each `subagent run` resumes the same persona.
- **Grantbound-scoped capabilities:** `--allow` (default: a read-mostly set) becomes the
  subagent's grant; Grantbound `project` lists only those execute-allowed tools. The
  harness also surfaces other workspace tools as **not granted** so a call is
  `denied` with a Grantbound receipt (the file is not written). The coder can launch a
  saved subagent in-process with `harness.subagent.run`.
- **Memory isolation:** a subagent reads only its own memory/sessions; the main
  agent can read a subagent's (labeled by owner). See the design in
  [docs/subagents.md](docs/subagents.md).

## Grantbound integration

`src/host.ts` builds a deny-by-default Grantbound instance and registers the coding
capabilities from `src/tools.ts`, granting `agent:coder` `discover`/`inspect`/
`execute` on each. Because authorization is explicit, the agent cannot invent
tools it was not granted, and every execution yields an auditable receipt. Tool
descriptions authored here flow through Grantbound's `AuthorizedCapability.description`
into the function specs the model sees.

## Autoresearch & benchmarks

`research/` contains a self-improvement harness modeled on Karpathy's autoresearch
ratchet: propose one change → build → run unit tests → run a fixed evaluator →
keep the change only if it strictly improves `(passes, -totalTurns)`, otherwise
`git checkout` reverts it.

```bash
# score the harness on a benchmark (uses OPENAI_* env for the solver model)
EVAL_BATTERY=humaneval HUMANEVAL_N=10 node research/eval/run.mjs

# run the ratchet loop (researcher + solver = OPENAI_MODEL)
EVAL_BATTERY=multiplts RESEARCH_ITERATIONS=4 node research/loop.mjs
```

Batteries (select with `EVAL_BATTERY`):

| Battery | Source | Grader | Notes |
| --- | --- | --- | --- |
| `battery` | synthetic | `node` | quick smoke tasks (default) |
| `hard` | synthetic | `node` | tight-budget tasks: edit-uniqueness, large-file, multi-file refactors, masking recall |
| `humaneval` | `openai/openai_humaneval` | `python3` | real HumanEval, official hidden tests |
| `humanevalplus` | `evalplus/humanevalplus` | `python3` + numpy | HumanEval with stricter EvalPlus tests |
| `multiplts` | `nuprl/MultiPL-E` (`humaneval-ts`) | `tsx` | HumanEval translated to TypeScript (native) |

Real benchmark data is fetched from the HuggingFace datasets-server and cached
under `research/eval/data/` for reproducibility (`research/eval/fetch-benchmark.mjs`,
`fetch-humaneval.mjs`). See `research/program.md` for the research brief and
`research/results*.tsv` for recorded ratchet runs.

## Project layout

| Path | Role |
| --- | --- |
| `src/cli.ts` | Argument parsing and command dispatch. |
| `src/bin.ts` | CLI entry: re-exec with sqlite ExperimentalWarning disabled. |
| `src/host.ts` | Deny-by-default Grantbound, `agent:coder` subject. |
| `src/tools.ts` | Coding capabilities (the ACI tool set). |
| `src/loop.ts` | ReAct loop over `grantbound.execute`. |
| `src/context.ts` | System prompt, skill index, observation masking. |
| `src/provider.ts` | OpenAI-compatible client (tool-name codec, retries, normalization). |
| `src/fs-tools.ts` | glob / grep / bash primitives. |
| `src/workspace.ts` | Workspace jail (path confinement). |
| `src/harness-state.ts` | `.harness/` layout and state loading (memory from `grantbound.db`). |
| `src/grantbound-store.ts` | SQLite store: `.harness/grantbound.db` memory/sessions + persisted receipt sink + access model. |
| `src/subagent.ts` | Subagent specs (`agent:sub:<name>`), create/load/list, Grantbound scoping. |
| `src/session.ts` | Session logging into `grantbound.db` (per subject). |
| `src/observations.ts` | Observation capping / artifact spill. |
| `research/` | Autoresearch loop, evaluators, and benchmark batteries. |

## Testing

```bash
npm run build   # emit dist/
npm test        # build + node --test dist/test/*.test.js
npm run check   # type-check only (tsc --noEmit)
```

## Docs

- Worked example (how the agent works & evolves, with diagrams): [docs/agent-via-grantbound.md](docs/agent-via-grantbound.md)
- Subagents (design, memory model, Grantbound scoping, with diagrams): [docs/subagents.md](docs/subagents.md)
- Developer overview: [docs/developer/overview.md](docs/developer/overview.md)
- Research synthesis: [docs/llm-agent-harness-research.md](docs/llm-agent-harness-research.md)
- Plans: [complex-suite improvement plan](docs/plans/complex-suite-improvement-plan.md) · [Grantbound as the operating model](docs/plans/2026-09-15-001-plan-grantbound-agent-operating-model.md) · [initial harness plan](docs/plans/2026-09-07-001-plan-grantbound-harness.md)
- Box eval notes (2026-09-18): [docs/eval/box-complex-suite-2026-09-18.md](docs/eval/box-complex-suite-2026-09-18.md)

## License

MIT.
