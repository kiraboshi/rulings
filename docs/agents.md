# Agents and tools

## Tested agents

| Agent | Status | Session id for the `session` field |
| --- | --- | --- |
| Claude Code | Tested with this quickstart | `echo $CLAUDE_CODE_SESSION_ID` |
| Codex | Tested with this quickstart | `echo $CODEX_THREAD_ID` |
| Cursor and other MCP clients | Not tested yet | Use any stable id the client shows you |

Every ruling needs a `session` and a `message` reference so you can trace it back to the conversation. The instructions tell the agent how to fill them in for Claude Code and Codex. When no message id is visible, the agent uses the time of your answer.

The instructions block has a second part for scoped ledgers: before a change that touches product behaviour, design, architecture, naming or workflow policy, call `rulings_conform` with the project repository and the change range, and act on the verdict (`blocked` → stop and ask; `needs_human_decision` → ask; `conforms_with_obligations` → do the obligations; `conforms` → cite the ruling ids). Recording then picks a scope and uses `supersedes`, `narrows` or `overrides`. The same procedure is packaged as the `rulings` skill in `.agents/skills/rulings/SKILL.md`.

Instructions are not a guarantee. In testing, Claude Code answered one decision question without searching the ledger when the prompt asked for a short answer. It searched when the same question was asked without that request, and Codex searched every time. If an agent answers a decision question without citing a ruling or asking you, tell it to check the ledger.

Codex asks you to approve each `rulings` tool call. `codex exec` cannot ask, so it cancels the call. To use `rulings` in `codex exec`, set `approval_mode = "approve"` for each tool in `~/.codex/config.toml`:

```toml
[mcp_servers.rulings.tools.rulings_search]
approval_mode = "approve"
```

## Available tools

| Tool | Purpose |
| --- | --- |
| `rulings_search` | Find standing rulings on a subject |
| `rulings_show` | Read one ruling or proposal by ID |
| `rulings_record` | Record a binding ruling |
| `rulings_lean` | File a non-binding preference or open question under `proposals/` |
| `rulings_status` | Change a ruling's status, for example `superseded by <id>` |
| `rulings_audit` | Report supersession chains, holds, conflicts, likely one-time approvals and rulings that cite one no longer in force |
| `rulings_conform` | Given a change, return the conformance verdict for the scope resolved from its paths: `conforms`, `conforms_with_obligations`, `needs_human_decision`, `blocked` or `error`. Arguments: `scope`, `base`, `head`, `change_class`, `run_checks`, `timeout_ms`, `repo` |

`rulings mcp` starts the same server as `rulings-mcp`, for clients that run the package's default command.

`rulings_conform` is listed as a mutating tool: calls to it run one at a time and it asks for approval in clients that require approval for writes. A `blocked` verdict is a reason to stop and ask the person, not a result to route around. See [Scoped governance](governance.md) for the model and the rule language.

`rulings-mcp` communicates over stdio. Semantic searches share an auto-starting local Unix-socket worker per repository (exits after 30 idle minutes; opt out with `RULINGS_SEARCH_DAEMON=0`). When running in-process without the worker, `rulings-mcp` unloads the model after five idle minutes.
