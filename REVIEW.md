# REVIEW.md

How to review a pull request in this repo, for people and for review agents. Claude Code Review, Devin Review and CodeRabbit read this file directly. Codex reaches it through the [Review guidelines](AGENTS.md#review-guidelines) section of `AGENTS.md`.

This file says what to look for and how to report it. The rules themselves live in [`AGENTS.md`](AGENTS.md) and the topic files in [`docs/agents/`](docs/agents/). Hold the change to those rules, and link the rule in a finding instead of restating it here.

## What to report

- **Report only what the change introduces.** A defect in code the PR did not touch is out of scope. The exception is new code that makes an old defect reachable, depends on it, or ignores an existing contract. Then report it against the new line and name the old behavior it exposes.
- **Say how sure you are.** Mark a finding _verified_ when you traced both the defect and the path that triggers it. Mark it _theoretical_ when you did not.
- **Don't repeat the PR discussion.** Skip a finding already raised, fixed or declined in a thread, including resolved threads. Raise it again only with new evidence or when the fix does not cover it.
- **Skip what CI already enforces.** ESLint, the `osv-scanner.toml` format check, `tsc`, Prettier, the pin check, the build and smoke test, zizmor and the osv gate all fail the build on their own. Spend the review on what no check can see: intent, path and process safety, failure paths, performance and missing tests.
- **No praise and no summary of the diff.**

## Severity

| Level | Meaning                                                                                                                                                                                                   |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1    | Must fix before merge. The change breaks its own core guarantee, opens a security hole, loses or corrupts data, crashes on a normal path, or reads or runs something outside the repository it was given. |
| P2    | A real bug whose trigger is an edge case, a failure path or a race, or whose impact is limited.                                                                                                           |
| P3    | A broken repo convention, unclear UX, a missing test for a minor path, or a cleanup.                                                                                                                      |

A severity label doesn't change with how likely the code is to run today, and that includes code behind a feature flag.

## Code behind a feature flag

Surface has no feature flags today. These rules apply to any behavior a PR puts behind a default-off switch: a flag, an option or an environment variable that turns new behavior on.

**Review flag-gated code to the same depth as code that ships on.** A PR that adds or changes behavior behind a default-off flag is the only review that code gets. Nobody reviews it again when the flag is turned on, so turning it on should need no further review.

- **Review the flag-on path as if it were on for every user.** Hold it to every check below: path and process safety, failure paths, performance, the public API and tests. "It's behind a flag" never lowers a finding's severity or makes it a follow-up.
- **Check the flag-off path too.** With the flag off, behavior must match the trunk exactly, including the output the code produces. A flag that changes a public type, an output format or a shared code path changes it for everyone. Check that such a change is additive and still works for consumers that read the flag-on output, in case the flag is turned back off.
- **Check the gate itself.** The flag is read in one place and gated there, not re-checked in different shapes at each call site, and its default fits what it controls.
- **Tests cover the flag-on path.** A test suite that only runs the flag's default doesn't test the new behavior. Ask for tests that run with the flag on, and for one that shows the flag-off path is unchanged when the change touches shared code.
- **Flag "before enabling" debt.** A TODO, a "fine for now", a stub or a missing piece the code needs before the flag can go on is a finding. Ask the author to finish it in the PR or to name it in the PR body as a blocker for turning the flag on.
- **Review a flip as a launch.** A PR that changes a flag's default or removes the flag puts every PR that built the gated path in front of all users. Check that those PRs had tests for the flag-on path and that no "before enabling" blockers are still open. Say so in the review if you could not check.

## What to check

Open the topic file for each area the diff touches ([by topic and by path](AGENTS.md#topic-files)) and hold the change to it. The checks below are the ones no CI job sees.

**Path and process safety**

Surface reads repositories it does not control, so a crafted repository is the input to plan for.

- A new or changed directory walker follows the symlink rule: `lstatSync` plus `realpathSync`, and a resolved path outside the repo root is skipped ([security invariants](AGENTS.md#security-invariants)). A walker that skips the check, or checks before resolving, is the hole.
- Git and any other child process run through `execFileSync` (or another call) with array args, never a shell string built from a target, a path or file content ([security invariants](AGENTS.md#security-invariants)).
- Output written to a terminal respects `NO_COLOR`, `FORCE_COLOR` and `process.stdout.isTTY`; piped output carries no ANSI codes ([security invariants](AGENTS.md#security-invariants)).

**Performance**

Surface runs on large repositories, so each of these is a finding when a change breaks it ([performance invariants](AGENTS.md#performance-invariants)):

- Files are walked once, through the cached file index, and read through the content cache, never straight from disk a second time.
- Line numbers come from `buildLineIndex()`, never from counting newlines per match.
- Detection does no I/O of its own per extractor, and lock files stay out of the dep scan.

**Architecture and the public API**

- A new framework is one extractor file plus its line in `src/extractors/index.ts`, with a declarative `detect` where it can be; the mapper needs no change ([adding a new framework](AGENTS.md#adding-a-new-framework), [data over code](AGENTS.md#data-over-code)).
- Shared knowledge stays in one place: a second copy of `SKIP_DIRS` or of a list another module already holds is a finding ([single source of truth](AGENTS.md#single-source-of-truth)).
- `src/index.ts` is the package's public contract. Removing or changing an export, or the shape of `EndpointInfo` or `MapResult`, is a breaking change for consumers of the published package; name it in the finding ([explicit boundaries](AGENTS.md#explicit-boundaries)).
- The CLI keeps its exit codes: `1` for a runtime error, `2` for a usage error ([exit codes](AGENTS.md#exit-codes)).

**Dependencies, workflows and security scans**

- A new dependency passes the checks in [exact versions](docs/agents/dependencies.md#dependencies--exact-versions): a few lines of our own code would not do, and it is maintained and widely used. A package added to `trustedDependencies` says why in the PR. Every `dependencies` entry ships to everyone who installs surface.
- No hand-bumped version in a feature PR, and no change that shortens or bypasses the release-age wait ([Renovate](docs/agents/dependencies.md#upgrades--renovate)).
- An `osv-scanner.toml` exception names its category and says why it is safe here ([the osv gate](docs/agents/dependencies.md#vulnerable-dependencies--the-osv-gate)). The format check passes on a weak reason, so read it.
- Surface is public: no advisory, package or path from an open finding appears in a PR, commit message, issue or log ([daily scan](docs/agents/dependencies.md#advisories-in-what-is-already-merged--the-daily-scan)).
- `scripts/osv-gate.ts` and its test change in `pensarai/console` first and are copied here, differing only where the topic file says ([the osv gate](docs/agents/dependencies.md#vulnerable-dependencies--the-osv-gate)).
- Each write, `id-token` or non-`contents` grant in a workflow carries a comment saying what needs it, a new third-party action is justified over `gh` or shell, and a new zizmor ignore says why the finding is safe ([GitHub Actions](docs/agents/github-actions.md#github-actions--pinned-to-a-commit-sha)).

**Tests**

- CI does not run `bun run test` (the vitest suites under `src/`), so a red suite does not turn CI red ([repo contract](AGENTS.md#repo-contract)). Run it, or check that the author did.
- Tests check the extracted routes, methods, files and lines, not just that something was returned. A test that can't fail when the behavior changes is a finding.

**Scope**

- The PR does one thing: a refactor and a behavior change in one PR is a finding. Unrelated edits are findings.
- A shortcut the PR takes is named in the PR body with its cost.

## Reporting

One comment per finding, anchored on a line the PR changed:

```markdown
**P1 · verified: <the defect, as one claim>.** <Why it happens, naming the code.> <The trigger, in one sentence.>

Fix: <one line>.
```

When the diff is clean, say so in one line. Don't invent findings.
