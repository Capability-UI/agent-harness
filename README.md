# Grantbound Agent Harness

A capability-governed coding agent and multi-surface studio in the family of Claude Code, Codex, and Pi, built directly off [`@grantbound/core`](https://github.com/Grantbound/grantbound) as its sole permission and operating model.

## Goal

The future of software is a permissions table, because agents, not humans, will control data reads, writes, and delegations. Software has to be built from the ground up around a permission structure that assumes agents are the ones operating the system.

As your product evolves, your background data structures will grow and change on your terms, while the permissions governing that data must expand across every permutation of roles, delegations, business rules, and regulations like HIPAA. Grantbound scopes that permission structure into your software and database in one consistent, expansible way. You focus on the goal of the system, the business rules, the business logic, and the database structures. Then you hand the permission structure to Grantbound so traditional UIs, generative UIs, APIs, MCP servers, and agentic surfaces can all be built off it simply, consistently, and with full control over every surface.

Grantbound Agent Harness proves this model end-to-end: every file read, write, edit, shell execution, memory entry, session log, external MCP tool, subagent delegation, generative UI card, and secret handle runs through Grantbound's deny-by-default policy engine, cryptographically bound confirmations, and durable reversible receipts.

- **Installable CLI (`grantbound` / `gb`)**: Interactive Ink TUI, one-shot headless mode (`-p`), configuration (`login`, `config`, `doctor`), encrypted secret vault (`secret`, `var`), and background daemon (`launchd` / `systemd`).
- **Installable Studio App (PWA + Electron Desktop)**: Local HTTP/SSE/MCP server with per-boot `authToken` (`HttpOnly; SameSite=Strict` cookie / Bearer auth), live `AuthorizedView` & receipt inspector, one-click approval/undo cards, Secrets & Vars vault UI, installable PWA, and native Electron desktop wrapper.
- **Model-agnostic**: Native Anthropic Messages API (`ANTHROPIC_API_KEY`) and any OpenAI-compatible `/chat/completions` endpoint (OpenAI, OpenRouter, Ollama, vLLM).
- **Approval modes purely as policies**: `ask`, `allowlist`, `autonomous`, and `turbo` compile into Grantbound policies below a priority-50 external-input guardrail, never hard-coded `if` checks.
- **Hardened workspace jail & process sandbox**: Symlink-safe canonical writes, shell-free `workspace.exec`, detached process-group timeouts, optional OS sandboxing (`bwrap` / `sandbox-exec`), and 33-pattern ambient env scrubbing.
- **Capability-scoped encrypted secrets**: AES-256-GCM vault stored outside git (`~/.config/grantbound/`, `0600`), per-target `--allow` gating (`workspace.bash`, `mcp:github`), fail-closed `${secret:NAME}` interpolation, and automatic output redaction.
- **Durable SQLite state & cross-restart undo**: Memory, sessions, policies, delegations, receipts, and pre-write file checkpoints persist in `.harness/grantbound.db` via Node's built-in `node:sqlite`.
- **Technical Paper**: Full formal operational semantics, 7 security theorems, 26-case adversarial audit, and microbenchmarks at [grantbound.com/paper](https://grantbound.com/paper/).

---

## Requirements

- **Node.js >= 22.5** (uses built-in `node:sqlite` with zero native database dependencies).
- An API key for an OpenAI-compatible or Anthropic provider (via `grantbound login`, `grantbound secret set OPENAI_API_KEY --global`, env var, or `--api-key`).

---

## Install & Build

### From Source (Monorepo)

```bash
git clone https://github.com/Grantbound/agent-harness.git
cd agent-harness
npm install          # resolves pinned @grantbound/core dependency
npm run build:all    # builds engine -> server -> tui -> gui -> desktop -> root CLI
npm link             # installs `grantbound`, `gb`, and `harness` onto PATH
```

> **Note:** On npm 12+, if installing git dependencies directly, pass `--allow-git=all`. If your environment lacks GitHub SSH access, map SSH to HTTPS via `git config --global url."https://github.com/".insteadOf ssh://git@github.com/`.

### Standalone Distributions

- **One-line installer**: `scripts/install.sh` (installs the bundled CLI + Studio GUI under `~/.local/share/grantbound` and symlinks `grantbound` / `gb` into `~/.local/bin`).
- **Homebrew**: Formula at [packaging/homebrew/grantbound.rb](packaging/homebrew/grantbound.rb).
- **Single-file ESM CLI bundle**: `npm run bundle:cli` emits a standalone `dist/bundle/grantbound.mjs` (~898 KB) plus `dist/bundle/gui/`.
- **Node 22 Single Executable App (SEA)**: `npm run build:sea` compiles a native `dist/sea/grantbound` binary.
- **Native Desktop App (`.dmg` / `.exe` / `.AppImage`)**: See [packages/desktop/README.md](packages/desktop/README.md).

---

## Quickstart

```bash
# 1. Configure your LLM provider (or store the key encrypted in the vault)
grantbound login
# OR: grantbound secret set OPENAI_API_KEY --global --from-env

# 2. Verify environment (Node >= 22.5, node:sqlite, OS sandbox, credentials, GUI bundle)
grantbound doctor

# 3. Launch the interactive Ink TUI in any repository
grantbound

# 4. Run a one-shot headless coding task
grantbound -p "fix the failing unit test and summarize the root cause"

# 5. Launch Grantbound Studio (Web GUI + installable PWA)
grantbound ui
```

---

## Grantbound Studio (PWA & Native Desktop)

1. **Web Studio & Installable PWA**:
   ```bash
   grantbound ui                  # starts localhost server with per-boot authToken & opens Studio
   grantbound daemon install      # installs launchd (macOS) / systemd --user (Linux) service
   ```
   Open Studio in Chrome, Edge, Arc, or Safari and click **Install App** to pin Grantbound Studio to your Dock or Start Menu.
2. **Native Desktop App**:
   ```bash
   npm run build:all
   npm start -w @grantbound/harness-desktop
   ```
   Runs `HarnessSessionController` in-process on `127.0.0.1:0` with a per-boot `authToken`, native folder picker, and OS notifications for pending approvals.

---

## Providers & Configuration

Resolution order (highest priority first): **CLI flags** → **Environment variables** → **`~/.config/grantbound/config.json`** → **Encrypted Secrets Vault (`OPENAI_API_KEY` / `ANTHROPIC_API_KEY`)**.

| Env Var | CLI Flag | Purpose | Default |
|---|---|---|---|
| `OPENAI_API_KEY` | `--api-key` | OpenAI-compatible API key | — |
| `OPENAI_BASE_URL` | `--base-url` | OpenAI-compatible base URL (OpenAI, OpenRouter, Ollama) | `https://api.openai.com/v1` |
| `OPENAI_MODEL` | `--model` | Model ID | `gpt-4.1-mini` |
| `ANTHROPIC_API_KEY` | `--api-key` | Native Anthropic Messages API key | — |
| `ANTHROPIC_BASE_URL` | `--base-url` | Anthropic API root | `https://api.anthropic.com` |
| `ANTHROPIC_MODEL` | `--model` | Anthropic model ID | `claude-sonnet-4-20250514` |

Manage global preferences (`~/.config/grantbound/config.json`, `0600`):

```bash
grantbound login                          # interactive setup
grantbound config show                    # prints redacted config
grantbound config set approvalMode ask    # default approval mode
grantbound config set osSandbox auto      # enable bwrap (Linux) / sandbox-exec (macOS)
```

---

## Secrets & Variables

Grantbound strictly separates **encrypted secrets** from **plain variables** so credentials are never committed to `.harness/` or leaked into LLM context:

- **Encrypted Secrets** (AES-256-GCM under `~/.config/grantbound/`, `0600` permissions, 256-bit key in `~/.config/grantbound/master.key` or `GRANTBOUND_MASTER_KEY`):
  - **Scope**: Workspace (`~/.config/grantbound/workspaces/<sha256(root)>/secrets.enc.json`) or `--global` (`~/.config/grantbound/secrets.enc.json`)—**never** inside the git workspace.
  - **Per-target capability allow-lists**: Specify `--allow` targets such as `workspace.bash`, `workspace.exec`, `mcp:github`, `mcp:*`, or `*`. Secrets without a matching target are never injected.
  - **Grantbound resources & auto-redaction**: Registered as `restricted` resources (`secret:<NAME>`) and scrubbed to `[REDACTED:SECRET:<NAME>]` across sandbox `stdout`/`stderr`, streamed progress chunks, tool observations, and `SessionLog`.
  - **Vault LLM keys**: Storing `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` in the vault automatically authenticates the model provider (`internal:provider`) without keeping plaintext keys in `config.json`.
- **Plain Variables** (`~/.config/grantbound/vars.json` for `--global`, `.harness/vars.json` for workspace): Non-secret environment values injected into sandboxed commands and `.harness/mcp.json` templates.

```bash
# Masked TTY prompt or piped stdin (never echoed to stdout)
grantbound secret set GITHUB_TOKEN --allow mcp:github
printf '%s' "$NPM_TOKEN" | grantbound secret set NPM_TOKEN --allow workspace.bash
grantbound secret set OPENAI_API_KEY --global --from-env
grantbound secret import .env.local --allow workspace.bash
grantbound secret list          # metadata & allow-lists only (never raw values)
grantbound secret unset GITHUB_TOKEN

# Plain variables
grantbound var set NODE_ENV staging
grantbound var list
grantbound var unset NODE_ENV
```

### Interpolating Secrets & Variables in `.harness/mcp.json`

Reference secrets and variables safely in `.harness/mcp.json` without hard-coding credentials. If a `${secret:NAME}` does not explicitly allow `mcp:<namespace>` (or `mcp:*` / `*`), mounting fails closed with `SECRET_NOT_AUTHORIZED`:

```json
{
  "servers": {
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": {
        "Authorization": "Bearer ${secret:GITHUB_TOKEN}",
        "X-Environment": "${var:NODE_ENV}"
      },
      "allow": ["list_issues", "get_pull_request"],
      "defaultConfirmation": "explicit"
    }
  }
}
```

You can also manage secrets and variables in **Grantbound Studio** under the **Secrets & Vars** tab (`/api/secrets` is write-only and never returns plaintext values).

---

## CLI Reference

| Command | Description |
|---|---|
| `grantbound` | Launch interactive Ink TUI (when attached to a TTY) |
| `grantbound -p "<prompt>"` | One-shot headless coding loop as `agent:coder` |
| `grantbound run <prompt>` | Run one-shot coding loop with full options |
| `grantbound ui [options]` | Start Grantbound Studio server (with per-boot auth token) & open browser |
| `grantbound serve [options]` | Start headless HTTP/SSE + `/mcp` + Studio server |
| `grantbound tui [options]` | Launch interactive Ink TUI explicitly |
| `grantbound login [options]` | Configure provider & API key in `~/.config/grantbound/config.json` |
| `grantbound config [show\|path\|set]` | Inspect or update global CLI configuration |
| `grantbound secret <set\|list\|unset\|import>` | Manage AES-256-GCM encrypted, capability-scoped secrets |
| `grantbound var <set\|list\|unset>` | Manage plain global or workspace variables |
| `grantbound doctor [--json]` | Check Node.js, `node:sqlite`, OS sandbox, provider, secrets, and GUI bundle |
| `grantbound daemon <install\|uninstall\|status\|print>` | Install or inspect background Studio daemon (`launchd` / `systemd --user`) |
| `grantbound init` | Initialize `.harness/` layout and `.harness/grantbound.db` |
| `grantbound tools` | Print Grantbound-authorized capabilities for `agent:coder` |
| `grantbound subagent <create\|list\|run>` | Create, list, and run Grantbound-scoped subagents |

Common flags: `--workspace, -C <dir>`, `--mode <ask|allowlist|autonomous|turbo>`, `--port <n>` (default `4110`), `--token <secret>`, `--no-auth`, `--no-open`, `--max-turns <n>`, `--version`, `--help`.

---

## Approval Modes & Security Invariants

Approval modes are compiled purely into Grantbound policies ([`applyApprovalMode`](packages/engine/src/grants.ts)):

| Mode | Behavior | Policy Priority |
|---|---|---:|
| `ask` | Read-only tools run freely; writes, edits, shell, and subagents require HMAC-bound human approval (`preview` / `explicit`) | 20 |
| `allowlist` | Like `ask`, plus per-session or persisted workspace allowlist rules (e.g. command prefix rules) created via *Always Allow* | 20 / 25 |
| `autonomous` | Base agent capabilities run without per-call prompts; external-input guardrails remain enforced | 10 |
| `turbo` | Fast-path execution strictly scoped to `GUARDED_CAPABILITIES` (never `resource: '**'`) | 30 |
| **External-Input Guardrail** | Once any untrusted external resource/MCP tool enters the session, `workspace.bash`, `workspace.exec`, and `harness.subagent.run` escalate to mandatory `human_review` transitively across all subagents | **50** |

---

## Tools (Grantbound Capabilities)

| Capability | Risk | Purpose |
|---|---|---|
| `workspace.read` | low | Read a workspace-confined file |
| `workspace.write` | medium | Symlink-safe create/overwrite with SQLite checkpoint (reversible via `grantbound.reverse()`) |
| `workspace.edit` | medium | Exact unique string replacement (`OLD_STRING_NOT_UNIQUE` on ambiguity) with checkpoint |
| `workspace.revert` | low | Restore a file from a persisted checkpoint via `receiptId` or `requestId` |
| `workspace.glob` | low | Workspace glob search (safely skips broken/escaping symlinks) |
| `workspace.grep` | low | Regex search across workspace files |
| `workspace.bash` | high | Sandboxed shell command with detached process-group timeout, env scrubbing, secret allow-list & redaction |
| `workspace.exec` | high | Shell-free `execve(2)` runner (`node`, `python3`, `bash`) on workspace scripts (immune to `$(...)` injection) |
| `harness.memory.read` | low | Read `AGENTS.md`, progress, skills, and feature state |
| `harness.memory.append_progress` | low | Append durable progress notes to SQLite (`grantbound.db`) |
| `harness.memory.write_json` | medium | Persist structured JSON memory keyed by subject |
| `harness.skill.read` | low | Load a named skill body from `.harness/skills/` |
| `harness.subagent.run` | high | Run a named subagent in-process under attenuated, time-boxed, revocable delegation grants |
| `harness.ui.render` | low | Emit a declarative `GenerativeViewCard` bound to human `AuthorizedView` `actionToken`s in Studio |

---

## Subagents

A subagent is a reusable persona (`agent:sub:<name>`) persisted under `.harness/agents/<name>/` with isolated SQLite memory, strictly attenuated delegation grants (`maxDepth: 0`, revoked immediately on completion), and transitive external-input provenance propagation:

```bash
grantbound subagent create reviewer --prompt ./reviewer-prompt.md \
  --allow workspace.read,workspace.glob,workspace.grep

grantbound subagent list
grantbound subagent run reviewer "audit src/ for missing error handling"
```

---

## HTTP / SSE & MCP Server API

`grantbound serve` / `grantbound ui` exposes:

- `GET /api/health` — Public workspace, mode, and `policyVersion` status
- `GET /api/view[?subject=coder|human]` — Live Grantbound `AuthorizedView` projection with scoped `actionToken`s
- `GET /api/events` & `GET /api/sessions/:id/events` — Real-time SSE stream (`text_delta`, `tool_start`, `tool_progress`, `tool_end`, `approval_required`, `view_emitted`, `view_invalidated`)
- `GET / POST /api/sessions`, `POST /api/sessions/:id/{message,cancel,fork}` — Multi-turn session management
- `GET /api/approvals`, `POST /api/approvals/:requestId` — Resolve pending confirmations (with optional `alwaysAllow: 'session' | 'workspace'`)
- `GET / POST / DELETE /api/policies`, `POST /api/policies/mode` — Live policy inspection, mutation, and mode switching
- `GET /api/receipts`, `POST /api/receipts/:id/reverse` — Audit log and cross-restart file undo
- `GET /api/resources`, `GET / DELETE /api/delegations`, `GET /api/subagents`, `GET /api/views`, `POST /api/actions`
- `GET / POST / DELETE /api/secrets` (write-only, metadata only) & `GET / POST / DELETE /api/vars`
- `POST /mcp` — Standard MCP JSON-RPC endpoint backed by Grantbound

All non-health routes enforce localhost-only CORS origin checks and optional Bearer / `HttpOnly; SameSite=Strict` cookie authentication (`--token` / auto-generated on `grantbound ui`).

---

## Monorepo Layout

| Path | Package / Role |
|---|---|
| `src/bin.ts` | Unified `grantbound` / `gb` / `harness` CLI entry point |
| `packages/engine` | `@grantbound/harness-engine`: Grantbound wiring, tools, jail, sandbox, `SecretManager`, ReAct loop, compaction, checkpoints, SQLite store, providers, subagents, MCP loader, user config/doctor/daemon |
| `packages/server` | `@grantbound/harness-server`: Transport-agnostic `HarnessSessionController` + hardened HTTP/SSE/MCP/static GUI server |
| `packages/tui` | `@grantbound/harness-tui`: Interactive Ink terminal UI |
| `packages/gui` | `@grantbound/harness-gui`: React + Vite Grantbound Studio (PWA with service worker, approval cards, policy/receipt/secret control plane) |
| `packages/desktop` | `@grantbound/harness-desktop`: Native Electron wrapper (`.dmg` / `.exe` / `.AppImage`) |
| `scripts/` | `bundle-cli.mjs` (esbuild single-file CLI), `build-sea.mjs` (Node 22 SEA), `install.sh` |
| `packaging/homebrew/` | Homebrew formula (`grantbound.rb`) |
| `.github/workflows/` | Automated multi-platform release workflow (`release.yml`) |
| `research/` | Karpathy-style autoresearch ratchet loop & benchmark batteries (HumanEval, HumanEval+, MultiPL-E TS) |

---

## Testing & Verification

```bash
npm run build:all   # topological build across all 5 packages + root CLI
npm run check       # strict TypeScript check (tsc --noEmit) across workspaces
npm test            # runs engine (65 tests) and server (4 tests) suites
npm run bundle:cli  # builds standalone dist/bundle/grantbound.mjs + GUI assets
```

### Autoresearch & Benchmarks

```bash
EVAL_BATTERY=humaneval HUMANEVAL_N=10 node research/eval/run.mjs
EVAL_BATTERY=multiplts RESEARCH_ITERATIONS=4 node research/loop.mjs
```

---

## Documentation & Paper

- **Technical Paper (Protocol + Harness)**: [grantbound.com/paper](https://grantbound.com/paper/)
- **Grantbound Core Protocol**: [Grantbound/grantbound](https://github.com/Grantbound/grantbound)
- **Worked example & design docs**: [docs/agent-via-cup.md](docs/agent-via-cup.md) · [docs/subagents.md](docs/subagents.md) · [docs/developer/overview.md](docs/developer/overview.md) · [docs/llm-agent-harness-research.md](docs/llm-agent-harness-research.md)

## License

MIT.
