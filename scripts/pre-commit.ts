#!/usr/bin/env bun
/**
 * The pre-commit hook (installed by `scripts/install-git-hooks.sh`): ESLint `--fix`
 * and Prettier on the staged files, so a commit never carries what `bun run lint`
 * would fix. It blocks
 * the commit only on what no fixer can resolve. CI runs the same checks on the
 * whole branch; this only moves them earlier. Skip once with `--no-verify`.
 *
 * Fixes are made to the staged copy and written back to the index, so an edit that
 * lands in the working file while the hook runs is never swept into the commit. The
 * working file gets the fix only if it still matches what was staged.
 *
 * Some files are checked instead of fixed: a file with unstaged edits (or deleted
 * from the working tree), where fixing the staged copy would leave the working file
 * to undo it later, and every file of `git commit <paths>`, which commits through a
 * temporary index that git rebuilds the real index from separately.
 *
 * Prettier resolves its options and ignores from a scratch tree of the staged
 * configuration, so a file is judged by the configuration being committed.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { ESLint } from 'eslint';
import * as prettier from 'prettier';

// The directories `bun run lint:eslint` covers, so the hook never blocks on a file CI ignores.
export const ESLINT_ROOTS = ['src/'];
const ESLINT_EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
// What Prettier reads its options and ignores from, copied staged into the scratch tree.
const PRETTIER_CONFIG = [
  ':(glob)**/.prettierrc*',
  ':(glob)**/prettier.config.*',
  ':(glob)**/.editorconfig',
  ':(glob)**/package.json',
  '.gitignore',
  '.prettierignore',
];
const SYMLINK_MODE = '120000';
// Staged blobs can exceed the 1 MiB default capture limit (the OWASP ruleset is ~2 MiB).
const MAX_BLOB_BYTES = 256 * 1024 * 1024;

const splitNul = (out: string) => out.split('\0').filter(Boolean);

// A pathspec mode inherited from the committer's environment would reinterpret the
// hook's pathspecs, or conflict with `--literal-pathspecs` and fail the commit.
const PATHSPEC_MODES = [
  'GIT_LITERAL_PATHSPECS',
  'GIT_GLOB_PATHSPECS',
  'GIT_NOGLOB_PATHSPECS',
  'GIT_ICASE_PATHSPECS',
];

function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const mode of PATHSPEC_MODES) delete env[mode];
  return env;
}

function git(args: string[], cwd: string, input?: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: gitEnv(),
    input,
    maxBuffer: MAX_BLOB_BYTES,
  });
}

function gitBuffer(args: string[], cwd: string): Buffer {
  return execFileSync('git', args, {
    cwd,
    env: gitEnv(),
    maxBuffer: MAX_BLOB_BYTES,
  });
}

// `git commit <paths>` runs the hook against `next-index-*.lock`; plain, `-a` and
// `-i` commits use the real index or `index.lock`, which becomes it.
export const isTemporaryIndex = (indexFile: string | undefined) =>
  indexFile !== undefined && basename(indexFile).startsWith('next-index-');

export function stagedFiles(
  cwd: string,
  checkOnly = false
): { fix: string[]; check: string[] } {
  const names = splitNul(
    git(
      [
        'diff',
        '--cached',
        '-z',
        '--name-only',
        '--diff-filter=ACMRT',
        '--ignore-submodules=all',
      ],
      cwd
    )
  );
  if (names.length === 0) return { fix: [], check: [] };
  const symlinks = new Set(
    splitNul(
      git(['--literal-pathspecs', 'ls-files', '-s', '-z', '--', ...names], cwd)
    )
      .filter((entry) => entry.startsWith(SYMLINK_MODE))
      // The path follows the first tab, and may contain more.
      .map((entry) => entry.slice(entry.indexOf('\t') + 1))
  );
  const staged = names.filter((file) => !symlinks.has(file));
  if (checkOnly) return { fix: [], check: staged };
  const unstaged = new Set(
    splitNul(git(['diff', '-z', '--name-only', '--ignore-submodules=all'], cwd))
  );
  return {
    fix: staged.filter((file) => !unstaged.has(file)),
    check: staged.filter((file) => unstaged.has(file)),
  };
}

export const eslintTargets = (files: string[]) =>
  files.filter(
    (file) =>
      ESLINT_EXT.test(file) &&
      ESLINT_ROOTS.some((root) => file.startsWith(root))
  );

export function readStagedBlob(file: string, cwd: string): Buffer {
  return gitBuffer(['cat-file', 'blob', `:${file}`], cwd);
}

/** A staged file as the hook read it: the index entry and its content. */
export interface StagedEntry {
  mode: string;
  sha: string;
  content: Buffer;
}

// File names are literal paths here, never patterns: `[A]b.md` must not match `Ab.md`.
function indexEntry(file: string, cwd: string): { mode: string; sha: string } {
  const [meta] = git(
    ['--literal-pathspecs', 'ls-files', '-s', '-z', '--', file],
    cwd
  ).split('\t');
  const [mode, sha] = meta.split(' ');
  return { mode, sha };
}

// Copies the staged Prettier configuration into a scratch tree, hands its root to
// `use`, then removes it. The `.git` directory marks the tree's root for Prettier's
// `.editorconfig` search.
async function withStagedConfig<T>(
  cwd: string,
  use: (root: string) => Promise<T>
): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'pre-commit-config-'));
  try {
    mkdirSync(join(root, '.git'));
    const configs = splitNul(
      git(['ls-files', '-z', '--', ...PRETTIER_CONFIG], cwd)
    );
    for (const file of configs) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), readStagedBlob(file, cwd));
    }
    return await use(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Prettier's options for a file, or null when the CLI would skip it (ignored, or no
// parser). In-process, with the CLI's ignore files and `.editorconfig` handling.
async function prettierOptions(
  file: string,
  root: string
): Promise<prettier.Options | null> {
  const path = join(root, file);
  const info = await prettier.getFileInfo(path, {
    ignorePath: [join(root, '.gitignore'), join(root, '.prettierignore')],
    resolveConfig: true,
  });
  if (info.ignored || info.inferredParser === null) return null;
  const options = await prettier.resolveConfig(path, { editorconfig: true });
  return { ...options, filepath: path };
}

/** Whether Prettier, configured as in the tree at `root`, accepts `source` as `file`. */
export async function isFormatted(
  file: string,
  source: string,
  root: string
): Promise<boolean> {
  const options = await prettierOptions(file, root);
  return options === null || prettier.check(source, options);
}

export class Hook {
  private readonly fixer: ESLint;
  private readonly checker: ESLint;

  constructor(private readonly cwd: string) {
    this.fixer = new ESLint({ cwd, fix: true });
    this.checker = new ESLint({ cwd });
  }

  /** The staged text files with their index entries; a blob with a NUL byte is binary and left alone. */
  snapshot(files: string[]): Map<string, StagedEntry> {
    const entries = new Map<string, StagedEntry>();
    for (const file of files) {
      const { mode, sha } = indexEntry(file, this.cwd);
      const content = gitBuffer(['cat-file', 'blob', sha], this.cwd);
      if (!content.includes(0)) entries.set(file, { mode, sha, content });
    }
    return entries;
  }

  private async lint(
    eslint: ESLint,
    file: string,
    source: string
  ): Promise<{ output: string; ok: boolean }> {
    const path = join(this.cwd, file);
    if (!eslintTargets([file]).length || (await eslint.isPathIgnored(path)))
      return { output: source, ok: true };
    const results = await eslint.lintText(source, {
      filePath: path,
      warnIgnored: false,
    });
    const ok = results.every((result) => result.errorCount === 0);
    if (!ok) {
      const formatter = await eslint.loadFormatter('stylish');
      process.stderr.write(await formatter.format(results));
    }
    return { output: results[0]?.output ?? source, ok };
  }

  private unformatted(file: string, detail: string): false {
    process.stderr.write(`[warn] ${file}: ${detail}\n`);
    return false;
  }

  // Hashes the working file itself, so neither stat data nor assume-unchanged
  // can hide an edit.
  private workingBlob(file: string): string | null {
    const result = spawnSync(
      'git',
      ['hash-object', '--path', file, '--', file],
      {
        cwd: this.cwd,
        encoding: 'utf8',
        env: gitEnv(),
      }
    );
    return result.status === 0 ? result.stdout.trim() : null;
  }

  // Replaces the path rather than writing into it, as git's checkout does, so a
  // hard link to the file elsewhere keeps its content.
  private replaceWorkingFile(
    file: string,
    original: string,
    content: Buffer
  ): boolean {
    const path = join(this.cwd, file);
    const temporary = join(
      dirname(path),
      `.${basename(path)}.pre-commit-${process.pid}`
    );
    try {
      // Private until the rename; the original mode is set explicitly because
      // the create mode is filtered by the umask.
      writeFileSync(temporary, content, { flag: 'wx', mode: 0o600 });
      chmodSync(temporary, statSync(path).mode);
      if (this.workingBlob(file) !== original) return false;
      renameSync(temporary, path);
      return true;
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  // True if the file's index entry is still the one the hook read; otherwise the
  // file was staged again while the hook ran, and what is staged went unchecked.
  private stillStaged(file: string, mode: string, sha: string): boolean {
    const current = indexEntry(file, this.cwd);
    if (current.sha === sha && current.mode === mode) return true;
    process.stderr.write(
      `pre-commit: ${file} was staged again while the hook ran, so the staged copy was not checked; commit again.\n`
    );
    return false;
  }

  // Writes the fix to the index, and to the working file if it is unchanged. Both
  // are left alone when the file was staged again while the hook ran. Returns the
  // blob now staged, or null for a file staged again.
  private stage(
    file: string,
    entry: StagedEntry,
    fixed: string
  ): string | null {
    if (!this.stillStaged(file, entry.mode, entry.sha)) return null;
    // The fix is already in the index form, so no filter (line endings,
    // working-tree-encoding) may convert it again.
    const sha = git(
      ['hash-object', '-w', '--stdin', '--no-filters'],
      this.cwd,
      fixed
    ).trim();
    git(
      ['update-index', '--cacheinfo', `${entry.mode},${sha},${file}`],
      this.cwd
    );
    // The checkout form (line endings, filters) of the fix, written only if the
    // working file, cleaned the same way, is still the original staged blob.
    const checkoutForm = gitBuffer(
      ['cat-file', '--filters', `--path=${file}`, sha],
      this.cwd
    );
    if (!this.replaceWorkingFile(file, entry.sha, checkoutForm))
      process.stderr.write(
        `pre-commit: ${file} changed while the hook ran; the fix is staged, your working copy is left as is.\n`
      );
    return sha;
  }

  /** Fixes the staged copies, writes them to the index, and to each working file that is unchanged. */
  fix(files: string[]): Promise<boolean> {
    return this.fixSnapshot(this.snapshot(files));
  }

  /** Fixes staged copies read earlier by {@link snapshot}. */
  fixSnapshot(staged: Map<string, StagedEntry>): Promise<boolean> {
    return withStagedConfig(this.cwd, async (root) => {
      let ok = true;
      const expected = new Map(
        [...staged].map(([file, { mode, sha }]) => [file, { mode, sha }])
      );
      for (const [file, entry] of staged) {
        const source = entry.content.toString('utf8');
        const linted = await this.lint(this.fixer, file, source);
        if (!linted.ok) ok = false;
        let fixed = linted.output;
        const options = await prettierOptions(file, root);
        if (options !== null) {
          try {
            fixed = await prettier.format(fixed, options);
          } catch (error) {
            ok = this.unformatted(
              file,
              `Prettier could not format it: ${error}`
            );
            continue;
          }
        }
        if (fixed === source) continue;
        const sha = this.stage(file, entry, fixed);
        if (sha === null) {
          ok = false;
          expected.delete(file);
        } else expected.set(file, { mode: entry.mode, sha });
      }
      // A file staged again after `stage` ran, or with nothing to fix, went unchecked.
      for (const [file, { mode, sha }] of expected)
        if (!this.stillStaged(file, mode, sha)) ok = false;
      return ok;
    });
  }

  /** Lints and checks the formatting of the staged copies without changing anything. */
  check(files: string[]): Promise<boolean> {
    return this.checkSnapshot(this.snapshot(files));
  }

  /** Checks staged copies read earlier by {@link snapshot}. */
  checkSnapshot(staged: Map<string, StagedEntry>): Promise<boolean> {
    return withStagedConfig(this.cwd, async (root) => {
      let ok = true;
      for (const [file, entry] of staged) {
        const source = entry.content.toString('utf8');
        if (!(await this.lint(this.checker, file, source)).ok) ok = false;
        if (!(await isFormatted(file, source, root)))
          ok = this.unformatted(file, 'staged copy is not formatted');
      }
      for (const [file, entry] of staged)
        if (!this.stillStaged(file, entry.mode, entry.sha)) ok = false;
      return ok;
    });
  }
}

if (import.meta.main) {
  const cwd = git(['rev-parse', '--show-toplevel'], process.cwd()).trim();
  const temporaryIndex = isTemporaryIndex(process.env.GIT_INDEX_FILE);
  const { fix, check } = stagedFiles(cwd, temporaryIndex);
  const hook = new Hook(cwd);
  const fixed = await hook.fix(fix);
  const checked = await hook.check(check);

  if (!checked) {
    process.stderr.write(
      temporaryIndex
        ? '\npre-commit: `git commit <paths>` is checked, not auto-fixed. Fix with `bunx --no-install prettier --write <file>` / `bunx --no-install eslint --fix <file>`, or stage the files and run `git commit` without paths.\n'
        : '\npre-commit: files with unstaged edits are checked from their staged copy, not auto-fixed. Stage the whole file, or fix it with `bunx --no-install prettier --write <file>` / `bunx --no-install eslint --fix <file>`.\n'
    );
  }
  if (!(fixed && checked)) {
    process.stderr.write(
      '\npre-commit: fix the errors above, or commit with --no-verify to skip the hook.\n'
    );
    process.exit(1);
  }
}
