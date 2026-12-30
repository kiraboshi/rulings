---
name: rulings
description: Use when a task involves a standing decision, a design/architecture/naming/workflow choice, or a change that must conform to a ledger of rulings. Covers searching the ledger, checking a change with rulings_conform, recording a decision, and the scoped-constitution rule language.
---

# rulings

The ledger is the source of standing decisions. The MCP tools are `rulings_search`, `rulings_show`, `rulings_record`, `rulings_lean`, `rulings_status`, `rulings_conform`, `rulings_audit`.

## Before deciding or changing something

1. Call `rulings_search` with the subject. Results are leads; read each likely match with `rulings_show`.
2. If the change is in a repository you can name, call `rulings_conform` with `repo` and the change range (`base`, `head`). It resolves the scope from the changed paths and evaluates the rules in force.
   - `blocked` (exit 1 in the CLI): a rule failed. Do not proceed; show the finding (rule, ruling id, message) and ask the person.
   - `needs_human_decision`: a ruleless law, an undecidable rule, or a conflict. Ask the person.
   - `conforms_with_obligations`: do the obligations (usually record a ruling).
   - `conforms`: proceed and cite the ruling ids.
3. A failed search, a failed check or an unknown predicate is never a pass. Say it failed.

## Recording

- Use the person's exact words and the exact question; include every option shown and mark the picked one.
- One decision per ruling. Set `session` and `message`; never invent a message id.
- Pick the scope with `rulings_show` / `scope effective`. Laws, amendments and `immutable` items are recorded only by the scope owner.
- `supersedes` replaces an earlier ruling in the same scope; `narrows` tightens a parent's `narrowable` item; `overrides` replaces a parent's `overridable` item. Changing a law is an `amendment` at the law's own scope.
- If the decision states a check that can be formalised (path, import, route, schema field, command), put it in `## Rules` as a `~~~rulings` block; leave judgment calls in prose.
- One-time approvals are not rulings.

## Limits

Scope inference from changed paths is a heuristic; pass `scope` when you know it. The rule language has a closed set of predicates; an unknown predicate is an error. A verdict is about a named revision, not a runtime guarantee.
