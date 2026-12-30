import { readFileSync } from 'node:fs';

export const DEFAULT_INSTALLATION = Object.freeze({
  stackName: 'ReleaseStride',
  secretName: 'release-stride/config',
});
export const ENVIRONMENT_NAMES = Object.freeze(['dev', 'qa', 'stage', 'prod']);
const configuration = JSON.parse(
  readFileSync(new URL('./environments.json', import.meta.url), 'utf8'),
);
const uniqueFields = [
  'branch',
  'githubEnvironment',
  'stackName',
  'secretName',
  'bootstrapQualifier',
];

for (const name of ENVIRONMENT_NAMES) {
  const environment = configuration[name];
  if (
    !environment ||
    [...uniqueFields, 'region'].some(
      (field) =>
        typeof environment[field] !== 'string' || !environment[field].trim(),
    )
  ) {
    throw new Error(`Invalid deployment configuration for ${name}.`);
  }
  for (const field of uniqueFields) {
    if (
      ENVIRONMENT_NAMES.some(
        (other) =>
          other !== name &&
          configuration[other]?.[field] === environment[field],
      )
    ) {
      throw new Error(
        `Deployment environments must have distinct ${field} values (${name}).`,
      );
    }
  }
}

export const ENVIRONMENTS = Object.freeze(
  Object.fromEntries(
    ENVIRONMENT_NAMES.map((name) => [
      name,
      Object.freeze({ ...configuration[name], name }),
    ]),
  ),
);

export function getEnvironment(name) {
  if (typeof name !== 'string' || !Object.hasOwn(ENVIRONMENTS, name)) {
    throw new Error(
      `Unknown environment ${JSON.stringify(name)}. Choose ${ENVIRONMENT_NAMES.join(', ')}.`,
    );
  }
  return ENVIRONMENTS[name];
}
