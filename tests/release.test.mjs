import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { validateRelease } from '../scripts/check-release.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const currentVersion = JSON.parse(
  readFileSync(join(root, 'package.json'), 'utf8'),
).version;
const currentTag = `v${currentVersion}`;
const notes =
  '# ReleaseStride v1.2.3\n\n' +
  ['Changes', 'Compatibility', 'Upgrade', 'Recovery', 'Verification']
    .map(
      (section) =>
        `## ${section}\n\nRecorded ${section.toLowerCase()} details.\n\n`,
    )
    .join('');
function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'release-stride-release-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, 'docs/releases'), { recursive: true });
  writeFileSync(
    join(directory, 'package.json'),
    JSON.stringify({ version: '1.2.3' }),
  );
  writeFileSync(
    join(directory, 'package-lock.json'),
    JSON.stringify({
      version: '1.2.3',
      packages: { '': { version: '1.2.3' } },
    }),
  );
  writeFileSync(join(directory, 'docs/releases/v1.2.3.md'), notes);
  return directory;
}

test('validates release metadata without requiring installed dependencies or credentials', (t) => {
  assert.deepEqual(validateRelease('v1.2.3', fixture(t)), {
    tag: 'v1.2.3',
    version: '1.2.3',
    notesPath: 'docs/releases/v1.2.3.md',
  });
});

for (const tag of [
  undefined,
  '',
  '1.2.3',
  'v01.2.3',
  'v1.02.3',
  'v1.2.03',
  'v1.2',
  'v1.2.3-rc.1',
  'v1.2.3+build',
  'v1.2.3\n',
  '../v1.2.3',
  'v1.2.3;echo unsafe',
]) {
  test(`rejects unsupported or unsafe release tag ${JSON.stringify(tag)} before reading files`, () => {
    assert.throws(
      () => validateRelease(tag, '/nonexistent-release-root'),
      /stable release tag/,
    );
  });
}

for (const field of ['package', 'lock', 'lock-package']) {
  test(`rejects a mismatched ${field} version`, (t) => {
    const directory = fixture(t);
    if (field === 'package')
      writeFileSync(join(directory, 'package.json'), '{"version":"1.2.4"}');
    else
      writeFileSync(
        join(directory, 'package-lock.json'),
        JSON.stringify({
          version: field === 'lock' ? '1.2.4' : '1.2.3',
          packages: {
            '': { version: field === 'lock-package' ? '1.2.4' : '1.2.3' },
          },
        }),
      );
    assert.throws(() => validateRelease('v1.2.3', directory), /must match/);
  });
}

test('requires release-specific notes and a matching title', (t) => {
  const directory = fixture(t),
    path = join(directory, 'docs/releases/v1.2.3.md');
  rmSync(path);
  assert.throws(
    () => validateRelease('v1.2.3', directory),
    /Add release notes/,
  );
  writeFileSync(
    path,
    notes.replace('ReleaseStride v1.2.3', 'ReleaseStride v1.2.2'),
  );
  assert.throws(() => validateRelease('v1.2.3', directory), /must start with/);
});

for (const section of [
  'Changes',
  'Compatibility',
  'Upgrade',
  'Recovery',
  'Verification',
]) {
  test(`rejects missing or empty ${section} notes`, (t) => {
    const directory = fixture(t),
      path = join(directory, 'docs/releases/v1.2.3.md');
    writeFileSync(path, notes.replace(`## ${section}`, `## Other ${section}`));
    assert.throws(
      () => validateRelease('v1.2.3', directory),
      new RegExp(`nonempty ${section}`),
    );
    writeFileSync(
      path,
      notes.replace(`Recorded ${section.toLowerCase()} details.`, '   '),
    );
    assert.throws(
      () => validateRelease('v1.2.3', directory),
      new RegExp(`nonempty ${section}`),
    );
  });
}

test('accepts CRLF notes and a final section without a trailing newline', (t) => {
  const directory = fixture(t);
  writeFileSync(
    join(directory, 'docs/releases/v1.2.3.md'),
    notes.trimEnd().replaceAll('\n', '\r\n'),
  );
  assert.equal(validateRelease('v1.2.3', directory).version, '1.2.3');
});

test('release CLI requires one explicit tag and validates the repository candidate', () => {
  for (const args of [[], [currentTag, 'extra'], [`${currentTag}-rc.1`]]) {
    const result = spawnSync(
      process.execPath,
      ['scripts/check-release.mjs', ...args],
      { cwd: root, encoding: 'utf8' },
    );
    assert.equal(result.status, 1);
  }
  assert.equal(validateRelease(currentTag).version, currentVersion);
});

// Exercise the actual draft step shell with a fake GitHub CLI. Never contact GitHub.
const workflow = readFileSync(
  join(root, '.github/workflows/release.yml'),
  'utf8',
);
const draftShell = workflow
  .match(/        run: \|\n([\s\S]*)$/)[1]
  .replace(/^          /gm, '');
for (const scenario of [
  'success',
  'moved-tag',
  'api-failure',
  'existing-release',
  'invalid-tag',
]) {
  test(`draft workflow: ${scenario}`, (t) => {
    const directory = fixture(t),
      callsFile = join(directory, 'calls.jsonl');
    writeFileSync(
      join(directory, 'gh'),
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.GH_CALLS, JSON.stringify(args) + '\\n');
if (args[0] === 'api') {
  if (process.env.SCENARIO === 'api-failure') process.exit(1);
  console.log(process.env.SCENARIO === 'moved-tag' ? 'different-commit' : 'checked-commit');
} else if (process.env.SCENARIO === 'existing-release') process.exit(1);
`,
      { mode: 0o755 },
    );
    const result = spawnSync('bash', ['-c', draftShell], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${directory}:${process.env.PATH}`,
        GH_CALLS: callsFile,
        SCENARIO: scenario,
        GITHUB_REPOSITORY: 'example/release-stride',
        RELEASE_TAG: scenario === 'invalid-tag' ? '../unsafe' : currentTag,
        CHECKED_COMMIT: 'checked-commit',
        GH_TOKEN: 'fake-test-token',
      },
    });
    const calls = (() => {
      try {
        return readFileSync(callsFile, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line));
      } catch {
        return [];
      }
    })();
    assert.equal(result.status === 0, scenario === 'success', result.stderr);
    if (scenario === 'invalid-tag') assert.deepEqual(calls, []);
    else {
      assert.deepEqual(calls[0], [
        'api',
        `repos/example/release-stride/commits/${currentTag}`,
        '--jq',
        '.sha',
      ]);
      if (scenario === 'success' || scenario === 'existing-release')
        assert.deepEqual(calls[1], [
          'release',
          'create',
          currentTag,
          '--repo',
          'example/release-stride',
          '--verify-tag',
          '--draft',
          '--title',
          `ReleaseStride ${currentTag}`,
          '--notes-file',
          `docs/releases/${currentTag}.md`,
        ]);
      else assert.equal(calls.length, 1);
    }
  });
}
