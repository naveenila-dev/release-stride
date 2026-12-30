import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));

export function validateRelease(tag, root = repositoryRoot) {
  if (
    typeof tag !== 'string' ||
    !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)
  ) {
    throw new Error(
      'Use a stable release tag in the form vMAJOR.MINOR.PATCH (no leading zeroes).',
    );
  }
  const version = tag.slice(1);
  const readJson = (name) =>
    JSON.parse(readFileSync(resolve(root, name), 'utf8'));
  const pkg = readJson('package.json'),
    lock = readJson('package-lock.json');
  if (
    pkg.version !== version ||
    lock.version !== version ||
    lock.packages?.['']?.version !== version
  ) {
    throw new Error(
      'Release tag must match package.json and both root versions in package-lock.json.',
    );
  }
  const notesPath = `docs/releases/${tag}.md`;
  let notes;
  try {
    notes = readFileSync(resolve(root, notesPath), 'utf8');
  } catch {
    throw new Error(`Add release notes at ${notesPath} before tagging.`);
  }
  if (notes.split(/\r?\n/)[0] !== `# ReleaseStride ${tag}`)
    throw new Error(`Release notes must start with # ReleaseStride ${tag}.`);
  for (const section of [
    'Changes',
    'Compatibility',
    'Upgrade',
    'Recovery',
    'Verification',
  ]) {
    const content = notes
      .match(
        new RegExp(
          `^## ${section}\\r?\\n([\\s\\S]*?)(?=^#{1,2} |$(?![\\s\\S]))`,
          'm',
        ),
      )?.[1]
      ?.trim();
    if (!content)
      throw new Error(`Release notes need a nonempty ${section} section.`);
  }
  return { tag, version, notesPath };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    if (process.argv.length !== 3)
      throw new Error('Usage: npm run release:check -- vMAJOR.MINOR.PATCH');
    const result = validateRelease(process.argv[2]);
    console.log(
      `Release metadata valid: ${result.tag} (${result.notesPath}). This does not verify live installation or publication readiness.`,
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
