# Surface

White-box endpoint discovery for source code. Scans repositories to extract HTTP routes, API endpoints, and entrypoints across 16 web frameworks.

This is the instruction file for every coding agent working in this repo. `CLAUDE.md` is a symlink to it, so Claude Code, Codex and any other agent that looks for either name load the same rules. Rules for one area or one kind of change live in `docs/agents/`, listed under [Topic files](#topic-files). Add a rule once, in the file for its topic; never copy it into a second file.

## Repo contract

| Key        | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trunk      | `main`, the default branch                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Bootstrap  | `bun install`. Needs [Bun](https://bun.sh); the `scripts/*.mjs` checks and the smoke test run under Node (`engines`: `>=18`, CI uses 20), the `scripts/*.ts` security scans under Bun.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Validation | `bun run lint`, `bun run tsc`, `bun run format:check`, `bun run check:dependency-pins`, `bun run build` then `bun run test:smoke`, and `bun run test` (vitest). `bun run lint` includes `check:osv-config`. CI's `build-and-test` job runs all of these except `bun run test`, plus `node --test scripts/check-dependency-pins.test.mjs` and `bunx vitest run scripts/` (the osv gate's and the daily scan's tests). CI also runs `zizmor`, `shell-and-workflow-lint` ([`github-actions.md`](docs/agents/github-actions.md)) and the osv gate ([`dependencies.md`](docs/agents/dependencies.md#vulnerable-dependencies--the-osv-gate)); the daily scan runs on a schedule ([`dependencies.md`](docs/agents/dependencies.md#advisories-in-what-is-already-merged--the-daily-scan)). |
| Format     | `bun run format` (Prettier on the whole repo)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Issues     | GitHub issues in `pensarai/surface`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Review     | [`REVIEW.md`](REVIEW.md): what reviewers and review agents check and how they report it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

A pre-commit hook runs ESLint `--fix` and Prettier on the staged files and re-stages them, so a commit never carries what lint would fix. It blocks only on errors no fixer resolves; fix them rather than committing with `--no-verify`. It is a head start, not a substitute for the validation commands above. `bun install` installs it (`scripts/install-git-hooks.sh`, run from the `prepare` script) as a fixed shim in the repository's shared hooks dir, which runs the checked-out tree's `scripts/pre-commit.ts` at commit time. Git never runs a hook file that a branch carries, so checking out a branch runs none of its code. Committing on a branch runs that branch's `scripts/pre-commit.ts`, the same trust as running `bun install` on it. The installer leaves alone a `core.hooksPath` you set and a `pre-commit` hook it did not write; run `scripts/pre-commit.ts` from your own hook to run both.

## Non-negotiables

The rules that keep getting re-decided, and where the detail lives. Read the linked section before working in that area.

|                                                                                                                              |                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **Actions pinned to a SHA, images to a digest, jobs least-privilege**; `zizmor` enforces it                                  | [GitHub Actions](docs/agents/github-actions.md#github-actions--pinned-to-a-commit-sha)         |
| **Dependencies are declared at an exact version**; `check:dependency-pins` enforces it                                       | [Dependencies](docs/agents/dependencies.md#dependencies--exact-versions)                       |
| **Upgrades come from Renovate**: no hand bumps in feature PRs, no bypassing the 7/14-day wait, a human merges every bot PR   | [Upgrades — Renovate](docs/agents/dependencies.md#upgrades--renovate)                          |
| **No PR adds a critical, high or malware advisory**; exceptions need a reason                                                | [Vulnerable dependencies](docs/agents/dependencies.md#vulnerable-dependencies--the-osv-gate)   |
| **An advisory in merged code fails the daily scan's run**, which shows only counts; findings never go in issues, PRs or logs | [Daily scan](docs/agents/dependencies.md#advisories-in-what-is-already-merged--the-daily-scan) |
| **Directory walkers stay inside the repo root; git runs with array args**, never a shell string                              | [Security Invariants](#security-invariants)                                                    |

## Topic files

Rules that apply to one area or one kind of change live in `docs/agents/<topic>.md`, one file per topic, and each file opens with a line saying when it applies. **Before you change an area, open its topic file and follow it.** Nothing loads these files for you: agent tools read instruction files differently and there is no standard, so this index is how you find them. The non-negotiables above stay in this file so they are always loaded; the topic file holds the detail. Look a change up by topic or by the paths it touches, and open every file that matches.

**By topic**

| Topic                                            | File                                                 |
| ------------------------------------------------ | ---------------------------------------------------- |
| GitHub Actions                                   | [`github-actions.md`](docs/agents/github-actions.md) |
| Dependencies, Renovate upgrades and the osv gate | [`dependencies.md`](docs/agents/dependencies.md)     |

**By path**

| Changing                                                                                                                                                                                                                                            | Open                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `.github/`, `scripts/shellcheck.sh`                                                                                                                                                                                                                 | [`github-actions.md`](docs/agents/github-actions.md) |
| `package.json`, `bun.lock`, `bunfig.toml`, `osv-scanner.toml`, `.github/renovate.json5`, `scripts/osv-gate.ts`, `scripts/osv.ts`, `scripts/security-findings.ts`, `scripts/check-dependency-pins.mjs`, a `# renovate:` comment or a pinned download | [`dependencies.md`](docs/agents/dependencies.md)     |

## Review guidelines

When you review a pull request in this repo, or are asked to, follow [`REVIEW.md`](REVIEW.md): what to report, the P1–P3 severities, how to review code behind a feature flag, and the comment format. It applies to every reviewer, Codex included.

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
