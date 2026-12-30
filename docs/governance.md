# Scoped governance: the rulings context framework

This is the operating guide for the scoped-constitution upgrade to rulings. It explains the model, how to set it up, how to record items under it, how to check a change against it, and where the limits are. The design rationale is in [the design document](design/scoped-constitution.md). Command syntax is in [the CLI reference](cli.md); agent-facing usage is in [Agents and tools](agents.md).

**Status:** Prototype (branch `proto/scoped-constitution`). Everything here is implemented and tested against the ledger, the CLI, the MCP server and the CI workflow, but it is not released.

---

## 1. The model in one page

A rulings ledger is a Git repository of Markdown files. In the original model every file is a decision at the same level. The scoped model adds three things.

**Scopes form a tree.** `scopes.yaml` at the ledger root names every scope, its parent and its owner.

```yaml
version: 1
scopes:
  "root":
    owner: "alice"
    parent: null
  "org:acme":
    owner: "alice"
    parent: "root"
  "product:arboretum":
    owner: "alice"
    parent: "org:acme"
  "domain:authorization":
    owner: "bob"
    parent: "product:arboretum"
```

A scope path is written from the root down, for example `org:acme/product:arboretum/domain:authorization`. A scope name has segments separated by `:`; the last segment (`authorization`) is also used to infer the scope from changed file paths.

**Every item has a type and a policy.**

| Type | Meaning | Binding |
|---|---|---|
| `law` | A non-negotiable rule for the scope and everything under it | Yes |
| `ruling` | A decision made under the laws of its scope | Yes |
| `amendment` | A ruling that changes a law, recorded at the law's own scope | Yes |
| `lean` | A preference or open question (`rulings lean`) | Never |

| Policy | Effect below the item's own scope |
|---|---|
| `immutable` | Cannot be changed, overridden or narrowed. Only an amendment at the item's own scope changes it. |
| `narrowable` | A child ruling may tighten it (`--narrows <id>`), not loosen it. |
| `overridable` | A child ruling may replace it for its subtree (`--overrides <id>`). |

**Items carry rules.** An optional `~~~rulings` block in a `## Rules` section states the rule in a small language that can be evaluated against a change. Items without rules are prose; laws without rules always go to a human.

**Resolution.** For a scope path, the effective constitution is computed as follows:

1. Laws come before rulings. A ruling cannot contradict an `immutable` or `narrowable` law in its scope chain unless it is an amendment at the law's own scope.
2. The nearest scope wins. A child item beats an inherited one when the inherited item's policy allows it.
3. Within a scope, a newer item supersedes an older one only through explicit supersession (`--supersedes`). Supersession never crosses scopes.
4. Anything left over is a conflict and is reported, not resolved.

**Conformance.** `rulings conform` takes a change (a Git range or the working tree), resolves the effective constitution for its scope, evaluates the rules and returns a verdict:

| Result | Meaning | Exit code |
|---|---|---|
| `conforms` | Every applicable rule passed | 0 |
| `conforms_with_obligations` | Rules passed but obligations remain to record | 0 |
| `needs_human_decision` | A rule could not be decided, a law has no rules, or items conflict | 0 |
| `blocked` | A rule in force failed | 1 |
| `error` | The scope tree or the change could not be read | 2 |

A rule that cannot be decided, a missing check and a failed search are all **unknown**, and unknown never passes.

---

## 2. Setup

A ledger without `scopes.yaml` works exactly as before: `rulings check` and search behave as in the original model. The scoped commands start working once a scope tree exists.

```sh
# 1. Create or reuse a ledger
mkdir decisions && cd decisions
rulings init --no-model
git add .gitignore && git commit -m "Initialize rulings"

# 2. Add the scope tree
rulings --repo . scope add root --parent null --owner alice
rulings --repo . scope add org:acme --parent root --owner alice
rulings --repo . scope add domain:auth --parent org:acme --owner bob
rulings --repo . scope list
```

`scope add` commits `scopes.yaml` (and pushes when the ledger has an `origin` remote; pass `--no-push` to keep it local). The tree is validated on every write: one `root`, a known parent for every scope, no cycles, a depth limit of 6 (set `maxScopeDepth` in `rulings.config.json` to change it), and an owner for every scope.

Who may record what:

- Any scope can record rulings and leans.
- A `law`, an `amendment` or any `immutable` item must name the scope's owner as `decider`. Another decider is refused.
- A child scope cannot override an `immutable` item, cannot `--overrides` a `narrowable` item, and cannot widen an inherited item.

---

## 3. Recording under a scope

```sh
rulings --repo . record decision.json \
  --scope org:acme --type law --policy immutable \
  --json --no-push
```

`decision.json` is the same JSON as before, with optional fields for the richer format:

```json
{
  "date": "2026-12-30",
  "decider": "alice",
  "session": "s-123",
  "message": "m-45",
  "kind": "typed",
  "words": "Scopes may attenuate authority. They must never create it.",
  "question": "Can a token scope grant a permission that OpenFGA would deny?",
  "options": [
    { "label": "No — scopes only narrow what FGA allows", "picked": true },
    { "label": "Yes, scopes can grant within their own resource" }
  ],
  "appliesTo": { "surfaces": ["api", "worker"], "paths": ["src/apps/**"] },
  "dependsOn": ["r-20260108-d28d23"],
  "constrainedBy": [{ "id": "r-20261230-aaaaaa", "kind": "law", "policy": "immutable" }],
  "overrides": [{ "id": "r-20261001-bbbbbb", "kind": "parent" }],
  "narrows": [],
  "exceptions": [{ "id": "r-20261101-cccccc", "reason": "named case", "expires": "2027-06-30" }],
  "verification": ["`pnpm check:fga-bypass` passes on the candidate revision"],
  "rules": "rule no_grant:\n  when: changed(api)\n  forbid: imports(\"grant\")\n  message: \"Use the authority builder.\""
}
```

Recorded files are `record-v2`:

```markdown
---
status: in force
scope: org:acme
type: law
policy: immutable
decided: 2026-12-30
decider: alice
authority: typed
rules: 1
---
<!-- Ruling r-20261230-aaaaaa. Everything below the status header is immutable; check refuses any change to it. -->
# Ruling r-20261230-aaaaaa

Ruled 2026-12-30 by alice, in typed words.

## Words

> Scopes may attenuate authority. They must never create it.

## The question

> Can a token scope grant a permission that OpenFGA would deny?

## Options shown

- No — scopes only narrow what FGA allows **(picked)**
- Yes, scopes can grant within their own resource

## Applies to

surfaces: api, worker
paths: src/apps/**

## Constrained by

- r-20261230-aaaaaa (law, policy: immutable)

## Rules

~~~rulings
rule no_grant:
  when: changed(api)
  forbid: imports("grant")
  message: "Use the authority builder."
~~~

## Record

- id: r-20261230-aaaaaa
- format: record-v2
- date: 2026-12-30
- decider: alice
- kind: typed
- aliases: none
- session: s-123
- message: m-45
```

### What is immutable

The **immutable** parts are written once, in the commit that adds the ruling:

- `Words`, `The question`, `Options shown`
- header fields `scope`, `type`, `decided`, `decider`, `authority`

The **maintained** parts may be updated in later commits:

- header fields `status`, `policy` (only to tighten: `overridable` → `narrowable` → `immutable`)
- `Rationale`, `Applies to`, `Depends on`, `Constrained by`, `Supersedes`, `Overrides / Narrows`, `Exceptions`, `Verification`, `Rules`
- `Record` may be appended to, never rewritten

`rulings check` compares each `record-v2` file with the commit that added it and fails if an immutable header field changed, or if `policy` was loosened. Files from before the upgrade (`record-v1`) keep their original checks: everything below the status header is immutable.

### Overriding and narrowing

```sh
rulings record narrow.json --scope domain:auth --narrows r-20261230-aaaaaa
rulings record replace.json --scope domain:auth --overrides r-20261001-bbbbbb
```

- `--overrides` is refused unless the target's policy is `overridable` and the target is in an ancestor scope. The target's status becomes `overridden by <new id>`.
- `--narrows` is accepted for `narrowable` targets in an ancestor scope.
- Same-scope replacement uses `--supersedes`, as before.
- An `amendment` must name the law it amends in `Constrained by`, and must be in the law's own scope.

### The effective set

```sh
rulings --repo . scope effective --scope domain:auth
```

prints the scope chain, every item in force there, what was overridden and any conflicts. `--json` gives the same as JSON.

---

## 4. Checking a change

### CLI

```sh
rulings --repo . conform [--scope <path>] [--base <rev>] [--head <rev>]
                         [--change-class <class>] [--json] [--no-run-checks]
                         [--timeout-ms <n>]
```

- `--base` defaults to the merge base with `origin/main`, else `HEAD~1`; `--head` defaults to the working tree.
- `--scope` defaults to the deepest scope whose last name segment matches a changed path segment (for example `domain:auth` matches `auth/…` or `src/auth/…`), else `root`. Files under `rulings/`, `proposals/` and `evidence/` are ignored when inferring.
- `--no-run-checks` treats `check("…")` evidence as unknown (never pass).
- `--json` prints the verdict; the human format is a few lines.

The verdict:

```json
{
  "scope": "org:acme",
  "scope_chain": ["root", "org:acme"],
  "revision": { "base": "HEAD~1", "head": "HEAD", "head_sha": "HEAD" },
  "change_class": null,
  "surfaces": ["code", "api"],
  "changed_files": ["acme/api/handler.ts"],
  "result": "blocked",
  "findings": [
    {
      "item": "r-20261230-aaaaaa",
      "rule": "no_grant",
      "outcome": "violates",
      "message": "Use the authority builder.",
      "predicate": "imports(\"grant\")"
    }
  ],
  "obligations": ["fix the change, or record a ruling that changes r-20261230-aaaaaa (rule no_grant)"],
  "overridden": []
}
```

Finding outcomes are `conforms`, `violates`, `needs_decision` (with a `question`, `reason` or `errors`), or `excepted` (with the exception id).

### MCP

`rulings_conform` exposes the same check to agents. Arguments: `scope`, `base`, `head`, `change_class`, `run_checks` (default true), `timeout_ms` (default 60000), and `repo` (a project repository when the change is not in the ledger itself; the ledger still supplies the governance). The result is the verdict JSON plus a `formatted` summary.

### CI

`.github/workflows/governance.yml` runs on every pull request:

1. `node bin/rulings.mjs check` — immutability, status headers, scope and policy guards.
2. `node bin/rulings.mjs conform --base <base.sha> --head <head.sha> --json` — the verdict.

`blocked` fails the job, and so do evaluation errors. `needs_human_decision`, `conforms_with_obligations` and `conforms` pass with the result in the step summary; `conform.json` is uploaded as an artifact. A repository without a `rulings/` folder skips both checks. The workflow checks out with `fetch-depth: 0` because both commands read earlier commits.

### Recording evidence

```sh
rulings --repo . evidence record --scope org:acme --revision HEAD --subject conformance --verdict conforms
```

writes `evidence/conformance/<date>-<sha>.json`: dated, never binding, never edited, committed to the ledger.

---

## 5. The rule language

A `## Rules` block holds one or more rules:

~~~rulings
rule public_route_registry:
  when: changed(api)
  require: route_registered(/v1/**)
  evidence: check("pnpm test:api-registry")
  message: "Every /v1 route must be in the shared operation registry."
~~~

Each rule has:

| Part | Meaning |
|---|---|
| `when` | Optional condition. The rule applies only if it holds; if it cannot be decided the finding is `needs_decision`. |
| `forbid:` / `require:` / `invariant:` | Exactly one. A predicate over the change (`forbid` and `require` are the same predicate with opposite meaning) or over the whole repository. |
| `evidence` | Optional `check("command")` or `review("subject")`. When the predicate passes, the evidence must also pass. |
| `message` | What to show when the rule fails. |

Predicates can be combined with `not`, `and`, `or` and `unless`. A missing input (an unknown glossary term, a check that cannot run, a timeout) is `unknown`, never pass. The rule language version is the `rules:` header; an evaluator refuses a version it does not understand. An unknown predicate is an error.

| Predicate | True when |
|---|---|
| `changed(api \| worker \| runtime \| …)` | the change touches that surface |
| `path(glob)` | a changed file matches the glob |
| `imports("sym")` | a changed file's diff imports or calls the symbol |
| `symbol_defined("name")` | a changed file defines the symbol |
| `symbol_in("name", term)` | the symbol is listed under a glossary term (unknown without a glossary) |
| `owning_file(term)` | a changed file matches the term's glossary paths (unknown without a glossary) |
| `route_registered(/v1/**)` | a new route appears in a registry or route file |
| `field_present(schema.field)` | a schema change includes the field |
| `test_exists(glob)` | a test matching the glob exists in the repository |
| `has_owner(glob)` | the path has an owner in `CODEOWNERS` (false when no CODEOWNERS exists) |
| `in_scope(descendant)` | the change is inside the ruling's scope subtree |
| `changed_symbol in { "grant", "addTuple" }` | a changed file adds a call to one of the symbols |
| `policy_change(from -> to)` | a ruling's `policy` header changes from `from` to `to` in this diff |
| `check("cmd")` / `review("subject")` | a named check passes / a recorded review exists for the revision |

Surfaces come from path patterns (`api` → `src/apps/api-server/`, `worker`, `runtime`, `frontend`, `infra`, `docs`, `schema`, `config`), overridable in `rulings.config.json`:

```json
{
  "surfaces": { "api": ["^src/apps/api-server/"], "acme": ["^src/apps/acme/"] },
  "glossary": { "authority_builder": { "symbols": ["writeTuple"], "paths": ["src/packages/auth/**"] } },
  "reviews": [{ "subject": "architecture-review", "revision": "<sha>" }],
  "maxScopeDepth": 6
}
```

Any path segment that equals a surface name (or its plural, such as `apps`) also counts as that surface.

### What the language cannot say

"This is a new primitive", "this fallback changes semantics", "this is consistent with the architecture": these stay in the ruling's prose. The evaluator reports a ruleless law as `needs_decision`, and a rule that cannot be decided as `unknown`. That is the intended answer: a person looks.

---

## 6. Rules for agents (the context framework)

The point of the framework is that an agent working in a repository can find the governance that applies to its change, follow it, and record what it decided. `rulings instructions` prints the block for `AGENTS.md`; it now includes the scope and conformance steps. The short version:

1. Before proposing or making a change that touches product behaviour, design, architecture, naming or workflow policy, call `rulings_conform` with the repository (`repo`) and the change range. If it returns `blocked`, do not proceed without a human decision. If it returns `needs_human_decision`, show the findings to the person. If it returns `conforms_with_obligations`, record the obligations.
2. When the person answers, record the ruling in the right scope, with the exact words, the exact question and the options shown. Use `rulings_show` or `scope effective` to find the scope.
3. When the answer replaces an earlier ruling, pass `supersedes`. When it tightens or replaces a parent scope's item, pass `narrows` or `overrides`.
4. When a ruling has a rule you can formalise (a path, import, route, schema field or check), add it to `## Rules`. Leave judgment calls in prose.
5. A one-time approval is never a ruling. A failed search or check is never a pass.

The `rulings` skill in `.agents/skills/rulings/SKILL.md` packages the same procedure for agent harnesses that load skills.

---

## 7. Migration and compatibility

- Ledgers without `scopes.yaml` are unchanged: `check`, search, `record` (which writes `record-v1` unless a scope or type is given) and the MCP tools all behave as before.
- Once `scopes.yaml` exists, new records default to `scope: root`, `type: ruling`, `policy: narrowable`, and are written as `record-v2`.
- Existing files without a scope are read as `root` / `ruling` / `narrowable`.
- `rulings search` without a scope behaves as before.
- `record-v1` files keep the original immutability rule (everything below the status header is frozen).

---

## 8. Limits and known gaps

- **Scope inference is a heuristic.** It matches the last segment of a scope name against changed path segments. Pass `--scope` when you know it.
- **Rules are a minority at first.** Most rulings have no rules block; a law without rules is reported as `needs_human_decision`, and a ruling without rules is not evaluated.
- **The glossary and owners need upkeep.** A missing glossary term is unknown; a missing `CODEOWNERS` makes `has_owner` false.
- **Check commands run in the repository.** They are run with a timeout, and a timeout or missing command is unknown.
- **No access control.** Anyone who can push the ledger can record; ownership is an integrity rule checked by `record` and `check`, not authentication.
- **MCP and CI.** `rulings_conform` is a tool on the MCP server; `rulings_search` has no `scope` argument yet. CI reports the verdict in the step summary and as an artifact; it does not post a PR comment yet.
- **One ledger.** The scope tree lives in one ledger; separate ledgers would need cross-repo search.

---

## 9. Where to read next

- [Design: scoped constitution, richer rulings, conformance](design/scoped-constitution.md) — rationale, alternatives, open questions, phased delivery.
- [CLI reference](cli.md) — every command and flag.
- [Agents and tools](agents.md) — the MCP tools, including `rulings_conform`.
- [Teams and integrity](teams.md) — sharing a ledger and the CI check.
- `src/lib/scopes.mjs`, `src/lib/conform.mjs`, `src/lib/scoped-check.mjs` — the implementation.
