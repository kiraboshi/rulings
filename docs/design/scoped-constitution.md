# Design: Scoped constitution, richer rulings, and conformance

**Status:** Prototype — implemented on branch `proto/scoped-constitution` (ledger, CLI, MCP tool `rulings_conform`, and CI workflow `governance.yml`). The operating guide is [docs/governance.md](../governance.md).
**Date:** 2026-12-30
**Target:** rulings 0.6.x (repository state `ce69a67`, release 0.6.1)

This document describes the design of an upgrade to rulings. It adds three things on top of the current ledger: a tree of constitutional scopes, an enriched ruling format, and a conformance check that answers "given this change, does it conform to the governance of its scope?". It also defines the small rule language that makes part of that check computable.

The existing strengths of rulings stay as they are: the user's exact words, one Markdown file per decision, supersession that keeps history, tamper detection against Git history, local-first search, and an MCP surface for agents.

---

## 1. Background and motivation

### 1.1 What rulings does today

- Each decision is a Markdown file in a Git ledger, with `Words`, `The question`, `Options shown` and a `Record` section (session, message, kind).
- A ruling has a `status` header (`in force`, `superseded by <id>`, and so on). `rulings lean` files a preference or open question that never binds.
- `rulings check` compares each ruling with the commit that added it and fails if the words, question, options or source pointers changed.
- Search is local: BM25 plus local embeddings, optionally reranked by a provider. Search results are leads; the agent reads the ruling with `rulings_show`.
- Agents use the ledger through seven MCP tools (including `rulings_conform`) and an instructions block appended to `AGENTS.md`.

### 1.2 What is missing

| Gap | Consequence today |
|---|---|
| One flat ledger, no hierarchy | A personal preference, a team decision and an organisation-level law all sit at the same level. There is no way to say "this holds under these rules" or "this may be changed below". |
| Minimal ruling content | A ruling records what was decided, not where it applies, what it depends on, what it overrides, or how you would tell whether it is being followed. |
| No conformance process | Agents are told to search first and follow or ask. Nothing takes a concrete change and returns a verdict against the governance that applies to it. |
| Contradiction detection is passive | `rulings audit` reports conflicts that are already flagged. A new decision is not checked against the laws it sits under. |
| Rules are prose only | Nothing in a ruling can be evaluated mechanically. |

### 1.3 Design goals and non-goals

**Goals**

1. Support multiple, nested scopes, each with its own laws, rulings and leans.
2. Resolve inheritance and override deterministically, and make conflicts explicit rather than silent.
3. Enrich the ruling format without weakening the immutability of the user's words.
4. Provide a conformance check with a **sound** verdict: it may say "needs a human" when a human might not be needed, but it never says "conforms" when a violation exists.
5. Keep the tool local-first and usable without a hosted service.

**Non-goals**

- A general-purpose logic or policy language.
- Proving that a change behaves correctly at runtime. Conformance is about the change as written, at a named revision, with named evidence.
- Access control. As today, anyone who can push to the ledger can record. Scope ownership (§3.4) is an integrity rule, not authentication.

### 1.4 Relationship to Arboretum's governance model

Arboretum's documentation and governance framework (constitution, documentation authority model, development governance framework, executable gate) is the conceptual reference for this design. The main ideas borrowed are:

- separate properties for durability, authority and evidence;
- change classes and review boundaries;
- artifact obligations per kind of change;
- fail-closed behaviour when the governing search is unavailable;
- "unknown, not healthy": missing evidence is not a pass.

The difference is the source of authority. Arboretum derives it from documents with status headers. This design derives it from what people said, organised by scope, with a machine-checkable layer where a rule can be formalised.

---

## 2. Scoped constitution

### 2.1 The scope tree

Scopes form a **tree**. The ledger holds one file, `scopes.yaml`, describing it:

```yaml
version: 1
scopes:
  root:
    owner: alice
    parent: null
  org:acme:
    owner: alice
    parent: root
  product:arboretum:
    owner: alice
    parent: org:acme
  domain:authorization:
    owner: bob
    parent: product:arboretum
  team:platform:
    owner: carol
    parent: org:acme
```

A scope path is written from the root down, for example `org:acme/product:arboretum/domain:authorization`. A ruling's `scope` header names the scope it was made in.

Rules for the tree:

- A parent must exist. The tree is validated on every `record` and `check`; a cycle is an error, not a warning.
- Maximum depth is 6 by default (configurable in `rulings.config.json`). Deeper scopes are refused with a clear message.
- A scope has exactly one `owner`, a person who can create child scopes and amend laws in that scope.
- Scopes are created by `rulings scope add <name> --parent <scope> --owner <person>`. Creating a scope is recorded as a commit and is subject to the same push behaviour as recording a ruling.

### 2.2 Item types and policies

Each item in the ledger has a `type` and, for laws and rulings, a `policy`:

| Type | Meaning | Binding? | Has a `policy`? |
|---|---|---|---|
| `law` | Non-negotiable rule for the scope and everything under it | Yes | Yes |
| `ruling` | A decision made under the laws of its scope | Yes | Yes |
| `lean` | A preference or open question | No | No |
| `amendment` | A ruling that changes a law, at the law's own scope | Yes | n/a |

| Policy | Effect on child scopes |
|---|---|
| `immutable` | The item cannot be changed, overridden or narrowed below its own scope. Only an `amendment` at the item's own scope can change it. |
| `narrowable` | A child ruling may tighten the item for its subtree, but not loosen it. The child ruling must name the item in `narrows`. |
| `overridable` | A child ruling may replace the item for its subtree. The child ruling must name the item in `overrides`, and the item must allow it. |

Laws default to `immutable` or `narrowable`; rulings default to `narrowable`. The policy is chosen when the item is recorded.

### 2.3 Resolution rules

For a given scope path and subject, the **effective constitution** is computed as follows:

1. **Laws before rulings.** A ruling can never contradict a law in force in its scope, unless the ruling is an `amendment` at the law's own scope. `record` refuses a ruling that contradicts an `immutable` or `narrowable` law in its scope unless it is such an amendment.
2. **Nearest scope wins.** A ruling in a child scope beats an inherited ruling on the same subject, provided the inherited item's policy allows it (`narrowable` via `narrows`, `overridable` via `overrides`). An `immutable` item cannot be beaten below its own scope.
3. **Newer wins within a scope**, through explicit supersession (`--supersedes <id>`). Supersession never crosses scopes; a child scope overrides an inherited item rather than superseding it.
4. **Anything left is a conflict.** If two items in the effective set still disagree on the same subject, the result is a conflict. It is reported, not resolved.

Resolution is cached by scope path and invalidated when any ancestor or the scope itself changes. The cache key includes the ledger revision.

### 2.4 Authority creep guards

- Creating a scope or amending a law requires the owner of that scope as `decider`. An agent acting on behalf of a non-owner is refused.
- A child ruling cannot set `policy: immutable` on an item that overrides an inherited `narrowable` item. A child may tighten (`narrowable` to `immutable`) within its subtree only.
- A ruling that loosens a `narrowable` inherited item is refused by `record` with the name of the item and its policy.
- The evaluator treats a policy violation found in history (for example from a hand edit) as a conformance failure, not as an accepted override.

### 2.5 Search and the effective set

`rulings_search` gains an optional `scope` argument. With it, results are grouped as:

- **in force here**: the winning item for each subject in the effective set for that scope path;
- **inherited**: items from ancestor scopes that still apply;
- **superseded or overridden**: history, clearly marked.

Without a `scope`, search behaves as today.

---

## 3. Enriched ruling format

### 3.1 Format

```markdown
---
id: r-20261230-a1b2c3
status: in force            # in force | superseded | overridden | withdrawn
scope: product:arboretum/domain:authorization
type: ruling                # law | ruling | lean | amendment
policy: narrowable          # immutable | narrowable | overridable
decided: 2026-12-30
decider: alice
authority: picked           # typed | picked | delegated
rules: 1
---

## Words

> Scopes may attenuate authority. They must never create it.

## Question

> Can a token scope grant a permission that OpenFGA would deny?

## Options shown

- No — scopes only narrow what FGA allows **(picked)**
- Yes, scopes can grant within their own resource

## Rationale

The agent's wording, not the user's.

## Applies to

surfaces: api, worker, runtime
concepts: authorization, scope, openfga
paths: src/apps/**/src/**, src/packages/**

## Depends on

- r-2026…

## Constrained by

- r-2026… (law, policy: immutable)

## Supersedes

- r-2026…

## Overrides / Narrows

- r-2026… (parent scope, policy: overridable)

## Exceptions

- r-2026…: allowed only for <named case>, reason <…>, expires 2027-06-30

## Verification

- `pnpm check:fga-bypass` passes on the candidate revision

## Rules

~~~rulings
rule no_scope_grant:
  when: changed(api | worker | runtime)
  forbid: changed_symbol in { "grant", "addTuple", "writeTuple" }
          unless owning_file in glossary.authority_builder
  evidence: check("pnpm check:fga-bypass")      # illustrative command
  message: "A scope cannot create authority; use the authority builder."
~~~

## Record

session: …
message: …
kind: typed | picked
```

### 3.2 Immutable and maintained sections

The **immutable** sections are written once, in the commit that adds the ruling:

- `Words`, `Question`, `Options shown`
- header fields `id`, `decided`, `decider`, `scope`, `type`, `authority`

The **maintained** sections may be updated in later commits:

- header fields `status`, `policy` (only to tighten, §2.4)
- `Rationale`, `Applies to`, `Depends on`, `Constrained by`, `Supersedes`, `Overrides / Narrows`, `Exceptions`, `Verification`, `Rules`
- `Record` may be appended to, never rewritten

A `Rules` block is itself part of the maintained sections; changing a rule is a new commit and is visible in history. It does not change the decision.

### 3.3 What `rulings check` enforces

`rulings check` keeps its current behaviour and adds:

1. Immutable sections and fields match the commit that added the ruling.
2. An `overrides` or `narrows` entry names an existing item whose policy permits it.
3. A `depends on` item is in the same scope or an ancestor scope.
4. A ruling's scope is at or under the scope of every law it is `constrained by`.
5. `policy` changes only in the tightening direction allowed by §2.4.
6. `scopes.yaml` is a valid tree within the depth limit.
7. An `amendment` is at the same scope as the law it amends.

Each failure names the file, the field and the commit that broke it.

### 3.4 Provenance

The `Record` section stays as today: session id and message id or answer time, with the agent told not to invent an id. `authority` distinguishes words the user typed from an option they picked from a decision they delegated to an agent. A `delegated` ruling must still carry the user's exact words from the delegation.

---

## 4. Conformance

### 4.1 Command and MCP tool

- `rulings conform [--scope <path>] [--base <rev>] [--head <rev>] [--json] [--no-run-checks] [--change-class <class>]`
- MCP: `rulings_conform` with the same inputs; the instructions block tells agents to call it before proposing or making a change that touches product behaviour, design, architecture, naming or workflow policy.

`--base` defaults to the merge base with the default branch; `--head` defaults to the working tree. The command reads the diff and the repository at `--head`.

### 4.2 Process

1. **Classify the change.** Determine surfaces from the diff (paths, imports, schema, routes, workflow definitions) and from `Applies to` path and concept patterns. The caller may pass an explicit `change_class`. Classification is heuristic; the report names what was inferred and from where.
2. **Build the effective constitution** for the scope path (§2.3). If `--scope` is omitted, use the deepest scope whose path prefixes match the changed paths; if none, use `root`.
3. **Select rules** whose `when` matches the change.
4. **Evaluate** each selected rule against the diff, the repository at `--head`, or the evidence (§5). A missing input yields `unknown`.
5. **Emit the verdict** (§4.4).

### 4.3 Outcomes

| Outcome | Meaning | Decided by |
|---|---|---|
| `conforms` | Every applicable rule passed and every applicable law without rules was reviewed | machine, plus recorded review where needed |
| `violates` | At least one rule in force failed, or a structured conflict was found | machine |
| `excepted` | A named, unexpired exception covers the violation | machine |
| `needs_decision` | A rule returned `unknown`; a law has no rules; two items conflict; or a partial match needs judgment | machine detects, human decides |

A law with no rules is never auto-cleared. It is reported as `needs_decision` with the law and the relevant diff shown.

### 4.4 Verdict format

```yaml
conformance:
  scope: product:arboretum/domain:authorization
  revision: { base: 4cbce91, head: 9f3e2c1 }
  change_class: architecture_security_runtime
  result: blocked | conforms_with_obligations | conforms | needs_human_decision
  findings:
    - item: r-2026…   outcome: violates        evidence: <file>:<line>, rule no_scope_grant
    - item: r-2026…   outcome: needs_decision  question: "Does this route bypass the registry?"
    - item: r-2026…   outcome: excepted        exception: <id>, expires 2027-06-30
  obligations:
    - record a ruling superseding r-2026…
    - get a human decision on …
```

- `blocked` when any finding is `violates` or a conflict exists.
- `needs_human_decision` when only `unknown` and ruleless laws remain.
- `conforms_with_obligations` when rules pass but obligations remain to be recorded.
- `conforms` when nothing is outstanding.

The verdict is evidence for a change (attached to a PR or commit), not a new authority. The decisions it prompts become new rulings in the right scope, which is how the constitution grows.

### 4.5 Fail-closed

As with rulings' search today, a failed search or evaluation has not shown that nothing applies. `conform` must report the failure and return `needs_decision` or an error, never `conforms`.

---

## 5. Rule language

### 5.1 Constraints

- Rulings stay readable first; rules are a machine-readable restatement, not the ruling.
- Only decidable shapes: prohibitions, requirements and invariants over the repo, the diff and named evidence.
- Three-valued evaluation: `pass`, `fail`, `unknown`. `unknown` blocks like `fail`.
- Closed vocabulary: a term not in the glossary or the built-in fact set is a parse error.
- Versioned: `rules: 1` in the header. An evaluator refuses a version it does not understand.

### 5.2 Shape

A `Rules` block contains one or more named rules. Each rule has up to four parts:

| Part | Meaning |
|---|---|
| `when` | Optional condition; the rule applies only if it holds |
| predicate | `forbid:` or `require:` (on the change) or `invariant:` (on the whole repo) |
| `evidence` | What proves compliance: `check("…")` or `review("…")` |
| `message` | What to tell the reader when the rule fails or cannot be decided |

### 5.3 Predicates

| Predicate | True when | Input |
|---|---|---|
| `changed(api \| worker \| runtime)` | the diff touches those surfaces | diff |
| `path(glob)` | a changed file matches | diff |
| `imports(symbol)` | a changed file imports or calls the symbol | AST |
| `symbol_defined(name)` | a changed file defines the symbol | AST |
| `symbol_in(name, glossary.term)` | the symbol is listed under that glossary term | glossary |
| `route_registered(path)` | a new public route appears in the route registry | diff, registry |
| `field_present(schema.field)` | a schema change includes the field | schema |
| `test_exists(pattern)` | a test matching the pattern exists and changed or still passes | repo, test run |
| `has_owner(path)` | the path has an owner in the code owners file | owners |
| `in_scope(scope)` | the change is inside the ruling's scope subtree | scopes |
| `changed_symbol in { … }` | a changed file adds or modifies a call to one of the named symbols | AST |
| `owning_file in glossary.term` | the file containing the change is listed under that glossary term | glossary |
| `policy_change(from -> to)` | a ruling's `policy` header changes from `from` to `to` in this diff | diff |

Predicates can be negated with `not` and combined with `and`, `or`, `unless`. There are no variables, functions, or quantifiers over unbounded sets. A rule that needs more belongs in prose plus a human decision.

### 5.4 Evaluation

- A predicate whose input is missing (an unknown glossary term, a check that could not run) yields `unknown`, not `pass`.
- `evidence: check("…")` runs the command on the candidate revision in isolation, with a timeout; a non-zero exit is `fail`, a timeout or missing tool is `unknown`.
- `evidence: review("…")` is `pass` only if a recorded review with that subject exists for the revision; otherwise `unknown`.
- A `fail` on any rule in force is a definite violation. An `unknown` is "needs decision".

### 5.5 Examples

```rulings
# A requirement with an obligation
rule public_route_registry:
  when: changed(api)
  require: route_registered(/v1/**)
  evidence: check("pnpm test:api-registry")
  message: "Every /v1 route must be in the shared operation registry."

# An invariant over the whole repo, not just the diff
rule no_db_role_authority:
  invariant: not imports("checkDbRole") in path("src/apps/**")
  message: "DB role slugs are not an authority path."

# A narrowing-only rule, inherited by child scopes
rule child_may_not_widen:
  when: in_scope(any descendant)
  forbid: policy_change(narrowable -> overridable)
```

### 5.6 What the language deliberately cannot say

- "This is a new primitive" or "this creates a second vocabulary": no predicate, so the ruling stays prose.
- "This fallback changes semantics": needs meaning, not text.
- "This is consistent with the architecture": a reviewer's judgment, recorded as `evidence: review(...)`.
- Anything about runtime behaviour beyond what a named check proves.

These remain in `Words` and `Rationale`; the evaluator reports them as `unknown` with the ruling ID.

### 5.7 Growth discipline

A predicate is added only when a real ruling needs it and it is decidable. Anything else goes to review. The rule language version is bumped when the meaning of an existing predicate changes.

---

## 6. Limits

- **Formalised rules are a minority at first.** Most rulings will have no rules block. The conformance check reports them as human-judged.
- **Undecidability.** Whether a program satisfies a specification is not computable in general. The machine output for such rules is a set of obligations, not a proof.
- **Open-textured concepts** have no boundary; they stay judgment calls by design.
- **The change is not fully known.** A diff plus tests does not establish runtime behaviour. A verdict is about the change as written, at a named revision, with named evidence.
- **Glossary and owner lists need upkeep.** Stale entries must be errors, not silent misses.
- **Running checks has cost and side effects.** They run only on the candidate revision, in isolation, with a timeout; a timeout is `unknown`.

---

## 7. Compatibility and migration

- **Existing rulings remain valid.** Files without `scope`, `type` or `policy` are read as `scope: root`, `type: ruling`, `policy: narrowable`. `rules: 0` means no rules block.
- **New header fields are optional on read, required on write.** `rulings record` writes them; `rulings check` accepts old files unchanged.
- **`rulings check` on old ledgers** keeps its current checks only until the ledger has a `scopes.yaml`.
- **Search without `scope`** behaves as today.
- **Existing MCP tools** keep their signatures; `scope` is an added optional argument; `rulings_conform` is new.
- **Bootstrap** (`rulings bootstrap`) drafts rulings in `root` by default; the agent may propose a scope, but the user confirms it like any other field.

---

## 8. Decisions and open questions

The following were chosen for the prototype:

1. **One ledger.** One ledger holds the scope tree. Separate ledgers per scope would need cross-repo search and cross-repo integrity, which rulings does not do today. A future link between ledgers can be added without changing this.
2. **Scope ownership: one owner plus optional approvers.** One owner per scope creates child scopes and amends laws. An optional `approvers` list is available for review of `immutable` items. This is a review rule checked by `record` and `check`, not authentication.
3. **Glossary and owners: start minimal.** Phases 1–3 use only facts that need no upkeep: path globs, imports, symbol names, routes, schema fields, tests, and `CODEOWNERS`. `symbol_in` and `owning_file` come later, only when a ruling needs them, and a missing glossary term is an error, not a silent pass.
4. **Verdicts live in both places.** The PR comment is the working surface, attached to the head SHA. A dated record in the ledger (`evidence/conformance/<date>-<sha>.json`) is the durable evidence: never binding, never edited, and reportable by `rulings audit`.
5. **Inherited rules apply as written.** A parent rule is evaluated unchanged in child scopes. Glossary terms resolve where the rule was written, so a child cannot weaken an inherited rule by redefining a term. Changing a parent rule is an amendment at the parent's scope.

Still open: how far structured concepts (a glossary) should go.

**CI (prototype).** `.github/workflows/governance.yml` runs on every pull request: `rulings check`, then `rulings conform --base <base.sha> --head <head.sha> --json`. `blocked` (exit 1) and evaluation errors (exit 2) fail the job; `needs_human_decision`, `conforms_with_obligations` and `conforms` pass with the result in the step summary and the verdict uploaded as an artifact. The verdict is not posted as a PR comment yet.

**MCP.** `rulings_conform` exposes the same check to agents (scope, base, head, change_class, run_checks, timeout_ms, and an optional `repo` for a change in another repository). A blocked verdict tells the agent not to proceed without a human decision.

## 9. Phased delivery

| Phase | Content | Depends on |
|---|---|---|
| 1 | `scopes.yaml`, scope validation, `scope`/`type`/`policy` headers, `check` rules 1–7, effective-set search | — |
| 2 | Enriched maintained sections, `overrides`/`narrows`/`depends on` validation, policy guards | 1 |
| 3 | Rule parser and three-valued evaluator for the predicates in §5.3, `check` and `review` evidence | 2 |
| 4 | `rulings conform` CLI and `rulings_conform` MCP tool, verdict format, fail-closed behaviour | 3 |
| 5 | CI step and PR attachment for verdicts; instructions block update | 4 |

---

## 10. What was verified

This document is a design proposal. It was written against the rulings repository at `ce69a67` (0.6.1) and its README and `docs/` files; no code was written and no tests were run. The scope tree, ruling format, rule language and evaluator are proposed, not implemented.
