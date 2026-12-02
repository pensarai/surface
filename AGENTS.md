# Surface

White-box endpoint discovery for source code. Scans repositories to extract HTTP routes, API endpoints, and entrypoints across 16 web frameworks.

This is the instruction file for every coding agent working in this repo. `CLAUDE.md` is a symlink to it, so Claude Code, Codex and any other agent that looks for either name load the same rules.

## Repo contract

| Key        | Value                                                                                                                                                                                                                                                                                                                                         |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trunk      | `main`, the default branch                                                                                                                                                                                                                                                                                                                    |
| Bootstrap  | `bun install`. Needs [Bun](https://bun.sh); the `scripts/*.mjs` checks and the smoke test run under Node (`engines`: `>=18`, CI uses 20).                                                                                                                                                                                                     |
| Validation | `bun run lint`, `bun run tsc`, `bun run format:check`, `bun run check:dependency-pins`, `bun run build` then `bun run test:smoke`, and `bun run test` (vitest). CI's `build-and-test` job runs all of these except `bun run test`, plus `node --test scripts/check-dependency-pins.test.mjs`. CI also runs `zizmor` and the osv gate (below). |
| Format     | `bun run format` (Prettier on the whole repo)                                                                                                                                                                                                                                                                                                 |
| Issues     | GitHub issues in `pensarai/surface`                                                                                                                                                                                                                                                                                                           |

## Commands

```bash
# Run CLI
bun run src/cli.ts map <target>
bun run src/cli.ts map <target> --json
bun run src/cli.ts map <target> --ndjson
bun run src/cli.ts map <target> --markdown
bun run src/cli.ts map <target> --framework express
bun run src/cli.ts map <target> --include-internal
bun run src/cli.ts map <target> -o endpoints.json --json

# Programmatic API
import { map, EndpointIndex } from "./src/index.ts";

# Tests
bun run test

# Type check, lint, format
bun run tsc
bun run lint
bun run format:check
```

## Architecture

```
src/
├── index.ts              Public API — stable contract for consumers
├── cli.ts                CLI entry point, arg parsing, exit codes
├── types.ts              Core types: EndpointInfo, MapResult, Extractor, ScanContext
├── endpoint-index.ts     Lazy multi-index over endpoints (by framework, file, method)
├── mapper.ts             Framework detection dispatch + extraction orchestration
├── scan-context.ts       File system walker with content cache + file index
├── utils.ts              Path normalization, auth detection, line index, endpoint factory
├── format.ts             Output formatters (table, JSON, NDJSON, markdown)
└── extractors/
    ├── index.ts           Extractor registry
    └── <framework>.ts     One file per framework (14 files + go.ts exports 4)
```

## Design Principles

These were applied throughout the codebase and should guide all future changes.

### Parse, don't validate

Push validation to the boundary. `EndpointInfo` has typed `file: string` + `line: number` fields, not a `location: string` that consumers parse. The CLI validates args at the boundary; internal code operates on correct-by-construction objects.

### Data over code

Framework detection is declarative. Each extractor declares a `detect` property (dep keywords + marker files), not imperative detection logic. The mapper dispatches generically. Adding a framework is a single file — no mapper changes needed.

### Single source of truth

`SKIP_DIRS` is defined once in scan-context.ts and imported everywhere. The file index is built once and cached. Dep content is lowercased once. There is exactly one place where each piece of knowledge lives.

### Lazy computation, cache everything

- File index: built on first `iterFiles()` call, cached for all subsequent calls
- Content cache: read-through, every file read from disk at most once
- EndpointIndex: lazy indexes by framework, file, method — built on first access, reused across all formatters
- Line index: `buildLineIndex()` precomputes line offsets once per file for O(log n) lookups

### Thin glue

The mapper is ~60 lines of orchestration. Extractors are self-contained. Formatters are pure functions over `MapResult`. The CLI is just arg parsing → `map()` → formatter → stdout. No layer knows about another's internals.

### Explicit boundaries

`src/index.ts` is the public API. Internal modules (extractors, scan-context, utils) are implementation details. Consumers import from the entry point, not from internal files.

## Performance Invariants

- **File walks**: O(n) where n = files in repo. Done once, cached in the file index.
- **File reads**: Each file read from disk at most once. Content cache is a `Map<path, string>`.
- **Line lookups**: O(log n) via binary search over precomputed line offsets. Never O(n) per match.
- **Endpoint indexing**: Framework/file/method indexes built in one pass on first access, then O(1) lookups.
- **Detection**: Dep files read once, lowercased once. Child dirs listed once. No per-extractor I/O.
- **No lock files**: `package-lock.json` excluded from dep scanning — can be 10MB+.

## Security Invariants

- **Symlink traversal**: All directory walkers (scan-context, nextjs, server-actions) use `lstatSync` + `realpathSync` to detect symlinks and verify resolved paths stay within the repo root.
- **No shell injection**: Git clone uses `execFileSync` with array args, not string interpolation.
- **NO_COLOR/TTY**: Output respects `NO_COLOR`, `FORCE_COLOR`, and `process.stdout.isTTY`. No ANSI codes in piped output.

## Exit Codes

- `0` — Success
- `1` — Runtime error (clone failure, scan error, path not found)
- `2` — Usage error (unknown command, missing target)

## Adding a New Framework

Single-file operation:

1. Create `src/extractors/<framework>.ts`
2. Export an `Extractor` object with `id`, `detect`, and `extract`
3. Register it in `src/extractors/index.ts`

The `detect` property can be declarative (dep keywords + markers) or a custom function. The mapper handles dispatch automatically — no detection code needed in mapper.ts.

```typescript
export const myFramework: Extractor = {
  id: "my_framework",
  detect: { depKeywords: ["my-framework"], markers: [], scope: "root" },
  extract(ctx) {
    // ...
  },
};
```

## Supported Frameworks

Flask, FastAPI, Django, Express, NestJS, Next.js (App Router + Pages Router),
Gin, Echo, Fiber, Go net/http, Spring Boot, Rails, Laravel, SST, Server Actions, OpenAPI specs.

## GitHub Actions — pinned to a commit SHA

A tag such as `@v4` can be repointed by whoever controls the action's repository, and the next run then executes their code with this repository's npm publish credentials. So nothing a workflow runs is referenced by a movable name. The `zizmor` job in `.github/workflows/ci.yml` enforces this on every PR (config: `.github/zizmor.yml`).

- **Actions are pinned to a full commit SHA with the full version in a comment**: `uses: owner/repo@<40-character SHA> # v4.2.2`. This includes GitHub's own `actions/*`. The comment must be the release the SHA belongs to (`# v4` is rejected); upgrade tooling and the advisory check read the version from it.
- **Container images** (`container:`, `services.*.image`, `docker://`) carry a digest: `name:tag@sha256:<digest>`.
- **Find the SHA from the release tag**: `gh api repos/<owner>/<repo>/git/ref/tags/<tag> --jq .object`. When `.type` is `tag`, follow it with `gh api repos/<owner>/<repo>/git/tags/<sha> --jq .object.sha`. Pin a release that has been out for at least 7 days.
- **Reach for `gh` or a few lines of shell before adding a third-party action.** Every action is code that runs with the job's token.
- **Check locally** with `zizmor --pedantic .` (`brew install zizmor`). Set `GH_TOKEN` to include the checks that need the GitHub API.
- **Permissions start empty.** Every workflow sets `permissions: {}`, and each job lists only what it uses. Each write, `id-token` or non-`contents` grant carries a comment saying what needs it: `contents: write # creates the release and its tag`.
- **Expressions never go inside a script.** Pass `${{ … }}` values to `run:` steps through `env:` and quote them (`"$VERSION"`). Default variables like `$GITHUB_EVENT_NAME` and `$GITHUB_SHA` are already in the environment.
- **Checkouts set `persist-credentials: false`** unless a later step runs git against the remote. Prefer `gh api` or `gh release` for tags and releases, which need no saved credential.
- **CI workflows set a `concurrency` group** that cancels superseded PR runs. A workflow where every event must run (a release, a publish, an event handler) uses a shared group with `queue: max`, so runs go one at a time and up to 100 can wait without being dropped (GitHub cancels any beyond that). Without `queue: max` a group keeps only one pending run and cancels the older one, so `cancel-in-progress: false` alone is not a queue.
- **Never disable an audit or add an ignore to get a check green.** Each ignore in `.github/zizmor.yml` or inline `# zizmor: ignore[...]` comment says why the finding is safe. A new one needs the same, and a review. Otherwise fix the finding, or ask.

## Dependencies — exact versions

`bun.lock` pins what CI installs. `package.json` pins what we ask for: every version is exact, so a version only changes when a diff says so. A range such as `^1.2.3` lets `bun add <pkg>`, `bun update` or a regenerated lockfile pull a release nobody chose, and a compromised release arrives the same way. `node scripts/check-dependency-pins.mjs` enforces this in CI.

- **Versions are exact**: `"left-pad": "1.3.0"`, never `^`, `~`, `*`, `latest` or a tag. This covers `dependencies`, `devDependencies`, `optionalDependencies` and `overrides`. `bun add <pkg>` writes an exact version because `bunfig.toml` sets `exact = true`; do not remove that setting.
- **The one exception is a package in this repository's own workspace**, which is referenced with `workspace:*`. The check rejects an exact version there. There are no workspace packages today.
- **`peerDependencies` stay ranges.** They describe what a consumer may bring, not what we install.
- **This package is published.** Everyone who installs it gets its `dependencies` at exactly these versions, so keep them few, and ship a release when one of them needs a security fix.
- **To change a version**, edit it (or `bun add <pkg>@<version>`), run `bun install`, and read the `bun.lock` diff: it should show that package and what it pulled in, nothing else.
- **Do not work around the release-age gate.** `bunfig.toml` refuses packages published too recently (`minimumReleaseAge`). If an install fails on it, pick an older version; do not lower the setting or add an exclusion without asking.
- **Before adding a dependency**, check that a few lines of our own code would not do, that the package is maintained and widely used, and whether it runs an install script. Bun runs install scripts only for trusted packages. With no `trustedDependencies` in `package.json`, as here today, those are the packages on Bun's built-in default list (`bun pm default-trusted`). Defining `trustedDependencies` replaces that list, so the first time one is added, also list every default-trusted package we still need. A trusted package runs code on every machine that installs, so say why in the PR.
- **Run tools from the lockfile**: after `bun install`, `bunx <tool>` runs the installed, pinned version of a package we depend on. If the package is not installed, `bunx` downloads whatever version is current, so install first or name the version (`bunx <tool>@<version>`). Do not `bunx` or `npx` a package that is not in `bun.lock`.

## Upgrades — Renovate

The Renovate bot opens a PR for every pin it can update: npm packages and `bun.lock` (including `overrides`), action SHAs, the bun and Node versions in the workflows, and the `# renovate:`-commented tool versions and hashes. Its config is in two places, each with the reason for every rule beside it:

- **The shared preset, [`pensarai/renovate-config`](https://github.com/pensarai/renovate-config) (`default.json5`), is the policy for every Pensar repo**: the release-age wait, no auto-merge, exact pins and digests, security fixes, lockfile maintenance, the dependency dashboard, the shared groups, and the managers for `# renovate:` comments. This repo extends it as `github>pensarai/renovate-config:default.json5`. Change policy there, in a PR to that repo: a change there changes upgrades in every repo as soon as it merges.
- **[`.github/renovate.json5`](.github/renovate.json5) is surface's own** and adds only what is specific to this repo: the test fixtures it ignores and the Node-major PR note. A rule another repo would need goes in the preset, not here.

An upgrade is a reviewed change of its own, so a stale pin is fixed through the bot, not alongside unrelated work.

- **Do not hand-bump a version inside a feature PR.** If a feature needs a newer release, land the upgrade first in its own PR (Renovate's, or a hand-written one held to the same release-age wait), then build on it.
- **The release-age wait**: no branch or PR exists until a release is 7 days old, 14 for a major. Security fixes (`vulnerabilityAlerts`) skip the wait and open at once; bun's own 7-day `minimumReleaseAge` in `bunfig.toml` still applies to the lockfile, so such a PR can fail to install until the release is old enough. Do not shorten or bypass either wait (`minimumReleaseAge`, `internalChecksFilter`, a package rule, or ticking a pending update on the dependency dashboard issue), and do not add to `minimumReleaseAgeExcludes` without asking.
- **Nothing auto-merges.** A human reviews and merges every bot PR, security fixes included. Do not set `automerge`, and do not merge a bot PR yourself.
- **Grouped PRs** move related packages together (bun, Node, lint tooling, and the other groups the preset names). A grouped PR is reviewed and merged whole; to hold one package back, say so on the PR or the dashboard rather than editing the bot's branch.
- **Reviewing a bot PR**: read the release notes it links for breaking changes, and the `bun.lock` diff (only the named packages and what they pull in). Check that CI, including `vulnerable-dependencies`, is green. Every merged upgrade of a `dependencies` entry ships to users in the next release. A Node major carries a PR note naming what to change by hand in the same PR; do it.
- **`peerDependencies` stay ranges.** The preset widens a peer range (`^5` to `^5 || ^6`) instead of pinning it. Merge that only once surface works with the new major.
- **`engines` is a floor, not a pin**, and Renovate leaves it alone. Change it by hand, in its own PR, when surface drops support for an old Node.
- **The test fixtures are not managed.** `__fixtures__/` and `scripts/fixtures/` hold manifests the extractors and the smoke test read as test input; their versions change only with the test that uses them.

**Adding a pinned version or download** that no built-in manager reads, put a `# renovate:` comment directly above it in a shape a manager in the preset matches, or Renovate never sees it:

- A tool in a workflow: the comment, then `<TOOL>_VERSION:` and, for a download, `<TOOL>_SHA256:` on the next line, so the version and hash move together: `# renovate: datasource=github-release-attachments depName=<owner>/<repo>`. The version is the exact release tag, `v` included, and the download URL uses it as is. Not `github-releases` for a download, whose digest is a commit, not the file's SHA-256.
- An action's `version:` input: `# renovate: datasource=github-releases depName=<owner>/<repo>`, with `extractVersion=^v(?<version>.+)$` when the tag has a `v` and the input does not.
- **No comment on a version an action pins for you.** `zizmor-action` installs only the zizmor versions its commit bundles a hash lock for, so its `version:` is `latest`, which resolves to that bundled lock, and zizmor moves with the action SHA. A `# renovate:` comment there would propose a zizmor release the pinned action cannot install.
- `bun-version` and `node-version` in `setup-bun` and `setup-node` are read without a comment, as long as they are versions, not `latest`.

Keep each comment true: when you move, rename or reformat a pinned line, move its comment with it and keep the `depName` and datasource matching what is downloaded. A pin that fits none of these shapes is bumped by hand: change its version and hash in one commit, take the hash from the vendor's published checksum where there is one, and confirm it by hashing the file yourself. Better, give it a shape a manager reads.

After changing `.github/renovate.json5`, run `docker run --rm -v "$PWD:/w:ro" -w /w --entrypoint renovate-config-validator renovate/renovate:<version> --strict --no-global .github/renovate.json5` (without `--no-global` it checks the file as self-hosted global config), and check that a lookup dry run (`RENOVATE_PLATFORM=local`, `RENOVATE_DRY_RUN=lookup`, in a scratch copy) finds the pin you added.

## Vulnerable dependencies — the osv gate

The `vulnerable-dependencies` CI job runs `scripts/osv-gate.mjs` on every PR. It scans `bun.lock` and the merge base's copy together in one offline `osv-scanner` run, so both use the same exceptions and advisory database, and fails when the PR introduces a critical or high advisory (CVSS 7.0 and up) or any malware advisory, dev dependencies included. GitHub's dependency graph reads only `package.json`, so a clean Dependabot page does not mean a clean lockfile; this gate reads every locked package. Run it locally with `bun run check:osv-gate` (needs `osv-scanner` on your `PATH`).

- **Introduced means new to that package.** An advisory already on that package version at the base does not block, and neither does an affected version that replaces one the PR removed, so upgrading to a less vulnerable version passes. Adding a second affected version beside one already there blocks. Advisories already in the lockfile and the licenses of added packages appear in the job summary only. An introduced advisory with no score is a warning, unless it is malware, which always blocks.
- **The gate checks that `osv-scanner` read every package.** It reads the lockfile itself and fails when a registry package in the PR's copy is missing from the scanner's result, because a package the scanner never read is never checked for advisories. It counts each name and version once, and does not count workspace, link, file or Git entries, or Bun tarballs. A package that osv-scanner reports a `[[PackageOverrides]]` entry with `ignore = true` left out is excepted, so the scanner's own matching decides (a `group` filter matches nothing in a `bun.lock`, which has no dependency groups). A shortfall in the merge base's copy is a warning in the job summary only. A lockfile entry the gate cannot read also fails it: regenerate the lockfile with `bun install` instead of editing it by hand.
- **A new lockfile is gated by adding it to the job.** `bun.lock` is the only one today; the test fixtures hold `package.json` files but no lockfiles. Pass each lockfile with `--lockfile` in `.github/workflows/ci.yml` and `package.json` (the default is `bun.lock` alone). The gate reads `bun.lock` and `package-lock.json` only and fails on any other lockfile, so another format needs a parser in `lockedPackages` first. A lockfile the PR adds has no base, so every advisory in it counts as introduced.
- **Fix the dependency first**: upgrade, choose another package, or pin a patched transitive in `overrides`. A blocking advisory with no fixed version still blocks.
- **An exception is an `[[IgnoredVulns]]` entry in `osv-scanner.toml`** with the advisory `id` and a `reason` that says why it is safe here (not reachable, dev-only path, no fix and accepted). The gate fails on an entry without a reason, and on a `[[PackageOverrides]]` entry that sets `ignore` or `vulnerability.ignore` without one. `ignoreUntil` is optional. Write the file as those two tables with one-line `key = value` entries: the gate rejects top-level keys, inline tables, other tables, multi-line values and a key set twice in one entry (in any case) rather than guess what `osv-scanner` makes of them. Never add one just to get the check green; it is reviewed like any other change.
