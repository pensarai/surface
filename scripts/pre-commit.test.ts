import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ESLINT_ROOTS,
  Hook,
  eslintTargets,
  isFormatted,
  isTemporaryIndex,
  readStagedBlob,
  stagedFiles,
} from './pre-commit';

const REPO_ROOT = join(__dirname, '..');

const INSTALLER = join(__dirname, 'install-git-hooks.sh');

let repo: string;
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const write = (path: string, body: string) =>
  writeFileSync(join(repo, path), body);

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'pre-commit-'));
  git('init', '-q', '-b', 'staging');
  git('config', 'user.email', 'test@acme.example');
  git('config', 'user.name', 'test');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', '/dev/null');
  write('kept.ts', 'export const a = 1;\n');
  write('partial.ts', 'export const b = 1;\n');
  write('removed.ts', 'export {}\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('stagedFiles', () => {
  it('fixes fully staged files, only checks partly staged ones, and skips deletions and unstaged work', () => {
    write('added.ts', 'export const c = 1;\n');
    write('partial.ts', 'export const b = 2;\n');
    git('add', 'added.ts', 'partial.ts');
    write('partial.ts', 'export const b = 3;\n');
    git('rm', '-q', 'removed.ts');
    write('kept.ts', 'export const a = 2;\n');
    write('untracked.ts', 'export const d = 1;\n');

    expect(stagedFiles(repo)).toEqual({
      fix: ['added.ts'],
      check: ['partial.ts'],
    });
  });

  it('checks a staged file deleted from the working tree, and skips staged symlinks', () => {
    write('gone.ts', 'export const e = 1;\n');
    symlinkSync('kept.ts', join(repo, 'link.ts'));
    git('add', 'gone.ts', 'link.ts');
    unlinkSync(join(repo, 'gone.ts'));

    expect(stagedFiles(repo)).toEqual({ fix: [], check: ['gone.ts'] });
  });

  it('only checks every staged file when the commit runs through a temporary index', () => {
    write('added.ts', 'export const c = 1;\n');
    git('add', 'added.ts');

    expect(stagedFiles(repo, true)).toEqual({ fix: [], check: ['added.ts'] });
  });

  it('returns nothing when nothing is staged', () => {
    write('kept.ts', 'export const a = 2;\n');
    expect(stagedFiles(repo)).toEqual({ fix: [], check: [] });
  });
});

describe('eslintTargets', () => {
  it('keeps the TypeScript and JavaScript under the directories lint covers', () => {
    expect(
      eslintTargets([
        'src/cli.ts',
        'src/extractors/express.ts',
        'src/loader.mjs',
        'scripts/pre-commit.ts',
        'README.md',
      ])
    ).toEqual(['src/cli.ts', 'src/extractors/express.ts', 'src/loader.mjs']);
  });

  it('matches the directories `bun run lint:eslint` lints', () => {
    const pkg = JSON.parse(
      readFileSync(join(__dirname, '..', 'package.json'), 'utf8')
    );
    expect(pkg.scripts['lint:eslint']).toBe(`eslint ${ESLINT_ROOTS.join(' ')}`);
  });
});

describe('isTemporaryIndex', () => {
  it('is true only for the index `git commit <paths>` uses', () => {
    expect(isTemporaryIndex('/repo/.git/next-index-1783104.lock')).toBe(true);
    expect(isTemporaryIndex('.git/index')).toBe(false);
    expect(isTemporaryIndex('/repo/.git/index.lock')).toBe(false);
    expect(isTemporaryIndex(undefined)).toBe(false);
  });
});

describe('install-git-hooks.sh', () => {
  const install = () => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_CONFIG_GLOBAL: join(repo, 'global.gitconfig'),
    };
    delete env.CI;
    const result = spawnSync('bash', [INSTALLER], {
      cwd: repo,
      env,
      encoding: 'utf8',
    });
    const hooksPath = spawnSync(
      'git',
      ['config', '--local', '--get', 'core.hooksPath'],
      { cwd: repo, encoding: 'utf8' }
    ).stdout.trim();
    return { status: result.status, stderr: result.stderr, hooksPath };
  };
  const hooksDir = () => {
    const hooks = join(repo, '.git', 'hooks');
    mkdirSync(hooks, { recursive: true });
    return hooks;
  };

  beforeEach(() => git('config', '--local', '--unset', 'core.hooksPath'));

  it('points the repository at .githooks and says how to opt out', () => {
    const { status, stderr, hooksPath } = install();
    expect(status).toBe(0);
    expect(hooksPath).toBe('.githooks');
    expect(stderr).toContain('core.hooksPath .git/hooks');
  });

  it('leaves a global core.hooksPath in charge', () => {
    writeFileSync(
      join(repo, 'global.gitconfig'),
      '[core]\n\thooksPath = /home/dev/hooks\n'
    );
    expect(install().hooksPath).toBe('');
  });

  it('leaves an opted-out repository alone on later installs', () => {
    git('config', '--local', 'core.hooksPath', '.git/hooks');
    expect(install().hooksPath).toBe('.git/hooks');
  });

  it('leaves active hooks in the default hooks directory in place', () => {
    writeFileSync(join(hooksDir(), 'commit-msg'), '#!/bin/sh\n');
    chmodSync(join(hooksDir(), 'commit-msg'), 0o755);
    expect(install().hooksPath).toBe('');
  });

  it('counts a symlinked hook as active', () => {
    const target = join(repo, 'my-pre-commit');
    writeFileSync(target, '#!/bin/sh\n');
    chmodSync(target, 0o755);
    symlinkSync(target, join(hooksDir(), 'pre-commit'));
    expect(install().hooksPath).toBe('');
  });

  it('warns instead of failing when the config cannot be written', () => {
    const gitDir = join(repo, '.git');
    chmodSync(gitDir, 0o555);
    try {
      const { status, stderr, hooksPath } = install();
      expect(status).toBe(0);
      expect(stderr).toContain('could not set core.hooksPath');
      expect(hooksPath).toBe('');
    } finally {
      chmodSync(gitDir, 0o755);
    }
  });
});

describe('Hook.fix', () => {
  const stagedText = (file: string) => git('cat-file', 'blob', `:${file}`);

  it('writes the fixed staged copy to the index and to an unchanged working file', async () => {
    write('notes.md', '# Title\n\n\n\ntext\n');
    git('add', 'notes.md');

    expect(await new Hook(repo).fix('notes.md')).toBe(true);
    expect(stagedText('notes.md')).toBe('# Title\n\ntext');
    expect(readFileSync(join(repo, 'notes.md'), 'utf8')).toBe(
      '# Title\n\ntext\n'
    );
  });

  it('keeps a working copy with converted line endings in step with the fix', async () => {
    git('config', 'core.autocrlf', 'true');
    write('notes.md', '# Title\r\n\r\n\r\n\r\ntext\r\n');
    git('add', 'notes.md');

    expect(await new Hook(repo).fix('notes.md')).toBe(true);
    expect(stagedText('notes.md')).toBe('# Title\n\ntext');
    expect(readFileSync(join(repo, 'notes.md'), 'utf8')).toBe(
      '# Title\r\n\r\ntext\r\n'
    );
    expect(git('diff', '--name-only')).toBe('');
  });

  it('replaces the working file, leaving hard links to it unchanged', async () => {
    write('notes.md', '# Title\n\n\n\ntext\n');
    // 0o666 includes group and other write, which a typical umask masks.
    chmodSync(join(repo, 'notes.md'), 0o666);
    linkSync(join(repo, 'notes.md'), join(repo, 'snapshot.md'));
    git('add', 'notes.md');

    expect(await new Hook(repo).fix('notes.md')).toBe(true);
    expect(readFileSync(join(repo, 'notes.md'), 'utf8')).toBe(
      '# Title\n\ntext\n'
    );
    expect(statSync(join(repo, 'notes.md')).mode & 0o777).toBe(0o666);
    expect(readFileSync(join(repo, 'snapshot.md'), 'utf8')).toBe(
      '# Title\n\n\n\ntext\n'
    );
    expect(git('status', '--porcelain', '--', 'notes.md')).toBe('A  notes.md');
  });

  it('leaves an edited assume-unchanged working file alone', async () => {
    write('notes.md', '# Title\n\n\n\ntext\n');
    git('add', 'notes.md');
    git('update-index', '--assume-unchanged', 'notes.md');
    write('notes.md', 'local edit\n');

    expect(await new Hook(repo).fix('notes.md')).toBe(true);
    expect(stagedText('notes.md')).toBe('# Title\n\ntext');
    expect(readFileSync(join(repo, 'notes.md'), 'utf8')).toBe('local edit\n');
  });

  it('leaves a working file edited during the run alone and stages only the fixed copy', async () => {
    write('notes.md', '# Title\n\n\n\ntext\n');
    git('add', 'notes.md');
    write('notes.md', 'edited meanwhile\n');

    expect(await new Hook(repo).fix('notes.md')).toBe(true);
    expect(stagedText('notes.md')).toBe('# Title\n\ntext');
    expect(readFileSync(join(repo, 'notes.md'), 'utf8')).toBe(
      'edited meanwhile\n'
    );
  });
});

describe('isFormatted', () => {
  it('skips files Prettier has no parser for, or ignores', async () => {
    expect(
      await isFormatted(
        'scripts/install-git-hooks.sh',
        'echo   hi\n',
        REPO_ROOT
      )
    ).toBe(true);
    expect(await isFormatted('dist/x.js', 'const   a=1', REPO_ROOT)).toBe(true);
    expect(
      await isFormatted('scripts/fixtures/x.ts', 'const   a=1', REPO_ROOT)
    ).toBe(true);
  });

  it('flags unformatted source and passes formatted source, with the repo config', async () => {
    expect(await isFormatted('src/x.ts', 'const   a=1\n', REPO_ROOT)).toBe(
      false
    );
    expect(await isFormatted('src/x.ts', 'const a = "b";\n', REPO_ROOT)).toBe(
      true
    );
  });
});

describe('isFormatted with .editorconfig', () => {
  it('applies .editorconfig the way the Prettier CLI does', async () => {
    write('.editorconfig', 'root = true\n\n[*.json]\nindent_style = tab\n');
    expect(await isFormatted('data.json', '{\n\t"a": 1\n}\n', repo)).toBe(true);
  });
});

describe('readStagedBlob', () => {
  it('reads staged files larger than the default 1 MiB capture limit', () => {
    const big = `export const data = '${'x'.repeat(2 * 1024 * 1024)}';\n`;
    write('big.ts', big);
    git('add', 'big.ts');
    write('big.ts', 'export {};\n');

    expect(readStagedBlob('big.ts', repo).toString('utf8')).toBe(big);
  });
});
