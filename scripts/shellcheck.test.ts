import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = join(__dirname, 'shellcheck.sh');

let repo: string;
let bin: string;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'shellcheck-'));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  // A stand-in shellcheck that prints the files it was given, one per line.
  bin = join(repo, '.bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'shellcheck'),
    '#!/usr/bin/env bash\nwhile [ "$1" != -- ]; do shift; done; shift; printf "%s\\n" "$@"\n'
  );
  chmodSync(join(bin, 'shellcheck'), 0o755);
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

const linted = (files: Record<string, string>) => {
  for (const [name, body] of Object.entries(files))
    writeFileSync(join(repo, name), body);
  execFileSync('git', ['add', '--', ...Object.keys(files)], { cwd: repo });
  const result = spawnSync('bash', [SCRIPT], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  expect(result.stderr).toBe('');
  return result.stdout.split('\n').filter(Boolean).sort();
};

describe('shellcheck.sh', () => {
  it('lints every shebang form shellcheck accepts', () => {
    expect(
      linted({
        'script.sh': 'echo hi\n',
        plain: '#!/bin/sh\n',
        usr: '#!/usr/bin/bash\n',
        spaced: '#! /bin/bash\n',
        env: '#!/usr/bin/env bash\n',
        'env-tab': '#!/usr/bin/env\tdash -e\n',
        local: '#!/usr/local/bin/bash\n',
        homebrew: '#!/opt/homebrew/bin/ksh\n',
      })
    ).toEqual(
      [
        'env',
        'env-tab',
        'homebrew',
        'local',
        'plain',
        'script.sh',
        'spaced',
        'usr',
      ].sort()
    );
  });

  it('skips files that other interpreters run', () => {
    expect(
      linted({
        'run.sh': 'echo hi\n',
        zsh: '#!/bin/zsh\n',
        node: '#!/usr/bin/env node\n',
        fish: '#!/usr/local/bin/fish\n',
        shell: '#!/bin/shell\n',
        notes: 'sh is a shell\n',
      })
    ).toEqual(['run.sh']);
  });
});
