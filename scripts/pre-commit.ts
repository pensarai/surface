#!/usr/bin/env bun
/**
 * The pre-commit hook (`.githooks/pre-commit`): ESLint `--fix` and Prettier on the
 * staged files, so a commit never carries what `bun run lint` would fix. It blocks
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
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { ESLint } from 'eslint';
import * as prettier from 'prettier';

// The directories `bun run lint:eslint` covers, so the hook never blocks on a file CI ignores.
export const ESLINT_ROOTS = ['src/'];
const ESLINT_EXT = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const SYMLINK_MODE = '120000';
// Staged blobs can exceed the 1 MiB default capture limit.
const MAX_BLOB_BYTES = 256 * 1024 * 1024;

const splitNul = (out: string) => out.split('\0').filter(Boolean);

function git(args: string[], cwd: string, input?: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    input,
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
        '--diff-filter=ACMR',
        '--ignore-submodules=all',
      ],
      cwd
    )
  );
  if (names.length === 0) return { fix: [], check: [] };
  const symlinks = new Set(
    splitNul(git(['ls-files', '-s', '-z', '--', ...names], cwd))
      .map((entry) => entry.split('\t'))
      .filter(([meta]) => meta.startsWith(SYMLINK_MODE))
      .map(([, path]) => path)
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
  return execFileSync('git', ['cat-file', 'blob', `:${file}`], {
    cwd,
    maxBuffer: MAX_BLOB_BYTES,
  });
}

// Prettier's options for a file, or null when the CLI would skip it (ignored, or no
// parser). In-process, with the CLI's ignore files and `.editorconfig` handling.
async function prettierOptions(
  file: string,
  cwd: string
): Promise<prettier.Options | null> {
  const path = join(cwd, file);
  const info = await prettier.getFileInfo(path, {
    ignorePath: [join(cwd, '.gitignore'), join(cwd, '.prettierignore')],
    resolveConfig: true,
  });
  if (info.ignored || info.inferredParser === null) return null;
  const options = await prettier.resolveConfig(path, { editorconfig: true });
  return { ...options, filepath: path };
}

export async function isFormatted(
  file: string,
  source: string,
  cwd: string
): Promise<boolean> {
  const options = await prettierOptions(file, cwd);
  return options === null || prettier.check(source, options);
}

export class Hook {
  private readonly fixer: ESLint;
  private readonly checker: ESLint;

  constructor(private readonly cwd: string) {
    this.fixer = new ESLint({ cwd, fix: true });
    this.checker = new ESLint({ cwd });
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

  /** Fixes the staged copy, writes it to the index, and to the working file if it is unchanged. */
  async fix(file: string): Promise<boolean> {
    const staged = readStagedBlob(file, this.cwd);
    if (staged.includes(0)) return true;
    const source = staged.toString('utf8');
    const linted = await this.lint(this.fixer, file, source);
    let fixed = linted.output;
    const options = await prettierOptions(file, this.cwd);
    if (options !== null) {
      try {
        fixed = await prettier.format(fixed, options);
      } catch (error) {
        return this.unformatted(file, `Prettier could not format it: ${error}`);
      }
    }
    if (fixed === source) return linted.ok;

    const original = git(['rev-parse', `:${file}`], this.cwd).trim();
    const [mode] = git(['ls-files', '-s', '--', file], this.cwd).split(' ');
    const sha = git(
      ['hash-object', '-w', '--stdin', '--path', file],
      this.cwd,
      fixed
    ).trim();
    git(['update-index', '--cacheinfo', `${mode},${sha},${file}`], this.cwd);
    // The checkout form (line endings, filters) of the fix, written only if the
    // working file, cleaned the same way, is still the original staged blob.
    const checkoutForm = execFileSync(
      'git',
      ['cat-file', '--filters', `--path=${file}`, sha],
      { cwd: this.cwd, maxBuffer: MAX_BLOB_BYTES }
    );
    if (!this.replaceWorkingFile(file, original, checkoutForm))
      process.stderr.write(
        `pre-commit: ${file} changed while the hook ran; the fix is staged, your working copy is left as is.\n`
      );
    return linted.ok;
  }

  /** Lints and checks the formatting of the staged copy without changing anything. */
  async check(file: string): Promise<boolean> {
    const staged = readStagedBlob(file, this.cwd);
    if (staged.includes(0)) return true;
    const source = staged.toString('utf8');
    const { ok } = await this.lint(this.checker, file, source);
    if (await isFormatted(file, source, this.cwd)) return ok;
    return this.unformatted(file, 'staged copy is not formatted');
  }
}

if (import.meta.main) {
  const cwd = git(['rev-parse', '--show-toplevel'], process.cwd()).trim();
  const temporaryIndex = isTemporaryIndex(process.env.GIT_INDEX_FILE);
  const { fix, check } = stagedFiles(cwd, temporaryIndex);
  const hook = new Hook(cwd);
  let fixed = true;
  for (const file of fix) if (!(await hook.fix(file))) fixed = false;
  let checked = true;
  for (const file of check) if (!(await hook.check(file))) checked = false;

  if (!checked) {
    process.stderr.write(
      temporaryIndex
        ? '\npre-commit: `git commit <paths>` is checked, not auto-fixed. Fix with `bunx prettier --write <file>` / `bunx eslint --fix <file>`, or stage the files and run `git commit` without paths.\n'
        : '\npre-commit: files with unstaged edits are checked from their staged copy, not auto-fixed. Stage the whole file, or fix it with `bunx prettier --write <file>` / `bunx eslint --fix <file>`.\n'
    );
  }
  if (!(fixed && checked)) {
    process.stderr.write(
      '\npre-commit: fix the errors above, or commit with --no-verify to skip the hook.\n'
    );
    process.exit(1);
  }
}
