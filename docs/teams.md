# Teams and integrity

## Share decisions with your team

Give your agents access to the same Git repository.

If the repository has an `origin` remote, `rulings record` commits and pushes the current branch. If another writer has pushed first, it fetches their changes, rebases and retries. If the push fails, the local commit remains.

With no `origin` remote, `rulings record` commits locally. Use `--no-push` to skip the push when a remote exists.

Team use has no access control yet. The `decider` field is whatever the recording agent writes. Anyone who can push can record a ruling. Search and `rulings audit` show rulings that are already flagged as conflicting. They do not detect a new contradiction on their own. In a scoped ledger, `scopes.yaml` adds an owner per scope; `record` and `check` enforce that only the owner records laws, amendments and `immutable` items. That is an integrity rule, not authentication.

## Check for rewritten decisions

Run `rulings check` to compare each ruling with the commit that first added it. The check fails if someone changes the original words, question, options or source references.

You can change a ruling's status without rewriting the decision itself. In a scoped ledger, `check` also verifies the scope tree and the policy rules, fails if an immutable header field of a `record-v2` file changed (`scope`, `type`, `decided`, `decider`, `authority`), and fails if a policy was loosened (`overridable` → `narrowable` → `immutable` is the only allowed direction).

To run the check in GitHub Actions, include these steps in your workflow.

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0   # check compares each ruling with the commit that added it
- run: npx rulings check
```

The check needs the repository's history to find the original commits.

## Scoped governance in CI

The prototype adds `.github/workflows/governance.yml`, which runs on every pull request and does two things:

```yaml
- run: node bin/rulings.mjs check
- run: node bin/rulings.mjs conform --base "${{ github.event.pull_request.base.sha }}" --head "${{ github.event.pull_request.head.sha }}" --json
```

`check` is the immutability check described above. `conform` evaluates the rules in force for the scope resolved from the changed paths: a `blocked` verdict fails the job, and so does an evaluation error. `needs_human_decision` and `conforms_with_obligations` pass and are shown in the step summary. The verdict is uploaded as the `rulings-conform` artifact. A repository with no `rulings/` folder skips both checks. The checkout uses `fetch-depth: 0` because both commands read earlier commits.

Scope ownership (`scopes.yaml`) is an integrity rule checked by `record` and `check`. It is not authentication: anyone who can push to the ledger can still record.
