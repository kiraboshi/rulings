## Decisions

Standing decisions live in the rulings ledger. Use the `rulings_*` tools.

Search the ledger whenever a message is about adopting, adding, replacing or changing a technology, a design or a policy. Do this even when I ask for your opinion and even when you think you know the answer.

Before you ask me to decide something, and before you recommend or make a choice about product behavior, design, architecture, naming or workflow policy yourself:

1. Call `rulings_search` with the subject of the question or choice.
2. If the search reports a failure, it has not shown that nothing is on record. Do not ask me because of it. Search again, and if it still fails, tell me the search failed.
3. Read each likely match with `rulings_show`. Search results are leads, not the ruling.
4. Skip the question only when a ruling in force, as shown, clearly answers the same question in the same circumstances and no other ruling conflicts with it or narrows it. Follow it and tell me which ruling id you used, so I can overrule it.
5. In every other case, ask. This includes doubt about whether a ruling applies, a ruling that only partly applies, and rulings that conflict. Show me the ids in your question.

After I answer, if the answer should hold in future sessions (product behavior, design, architecture, naming, workflow policy):

1. If I hedged or answered with a question, call `rulings_lean` and ask me again. Do not record it.
2. Record one decision per ruling. When an answer covers several decisions, put in each ruling only the part of my words, or the option I picked, that carries that decision. Leave out parts that are one-time approvals.
3. Use my exact words and the exact question you asked. If I picked an option, include every option you showed and mark the one I picked.
4. Set `session` to this conversation's id. In Claude Code, run `echo $CLAUDE_CODE_SESSION_ID`. In Codex, run `echo $CODEX_THREAD_ID`.
5. Set `message` to the id of my answer if you can see one. Otherwise use the time of my answer. Do not make up an id.
6. If the answer replaces an earlier ruling, pass that ruling's id in `supersedes`.
7. Call `rulings_record`.

Do not record:

- One-time approvals: merge this PR, delete this branch, deploy now, close this issue.
- Choices that only matter inside the current task: refactor order, a variable name, wording you will revise in the same change.

## Scoped governance and conformance

When the ledger has a `scopes.yaml`, decisions sit in a scope tree. A law is binding for its scope and every scope below it; a ruling is a decision under those laws.

Before you propose or make a change that touches product behaviour, design, architecture, naming or workflow policy, and the change is in a repository you can name:

1. Call `rulings_conform` with `repo` set to that repository and the range you are about to change (or `head` for the working tree). It returns a verdict for the scope resolved from the changed paths.
2. If the verdict is `blocked`, do not proceed. Show the findings (rule, ruling id, message) to the person and ask for a decision or an amendment.
3. If the verdict is `needs_human_decision`, show the findings to the person before deciding. A law with no rules, a rule that could not be decided, or a conflict between items is a question for the person, not a licence to proceed.
4. If the verdict is `conforms_with_obligations`, do what the obligations say (usually: record the ruling that the change needs).
5. If it is `conforms`, say so and cite the ruling ids the verdict shows.

When you record an answer, choose the scope with `rulings_show` or `scope effective`:

- Record laws, amendments and `immutable` items only as the scope's owner.
- Use `supersedes` to replace an earlier ruling in the same scope; use `narrows` to tighten a parent scope's `narrowable` item; use `overrides` to replace a parent scope's `overridable` item.
- If the ruling states a check you can formalise (a path, import, route, schema field or command), put it in `## Rules` in the `~~~rulings` block. Leave judgment calls in prose.
- If the answer changes a law, record an `amendment` at the law's own scope, not below it.

A verdict is evidence about a named revision, not a guarantee. If `rulings_conform` fails to run (an error result), say so; do not treat it as a pass.
