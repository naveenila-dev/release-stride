export type EnvironmentName = 'dev' | 'qa' | 'stage' | 'prod';
export const DEFAULT_INSTALLATION: Readonly<{
  stackName: string;
  secretName: string;
}>;
export interface DeploymentEnvironment {
  readonly name: EnvironmentName;
  readonly branch: string;
  readonly githubEnvironment: string;
  readonly stackName: string;
  readonly secretName: string;
  readonly bootstrapQualifier: string;
  readonly region: string;
}
export const ENVIRONMENT_NAMES: readonly EnvironmentName[];
export const ENVIRONMENTS: Readonly<
  Record<EnvironmentName, DeploymentEnvironment>
>;
export function getEnvironment(name: unknown): DeploymentEnvironment;
