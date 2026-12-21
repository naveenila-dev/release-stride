import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { ENVIRONMENT_NAMES, getEnvironment } from '../deployment/environments.mjs';
import { ReleaseStrideStack } from '../infra/stack.js';

const temporaryDirectory = mkdtempSync(join(tmpdir(), 'release-stride-infra-'));
for (const directory of ['api', 'worker', 'web']) {
  mkdirSync(join(temporaryDirectory, directory));
  writeFileSync(join(temporaryDirectory, directory, 'index.txt'), 'synthesis fixture');
}
afterAll(() => rmSync(temporaryDirectory, { recursive: true, force: true }));

function createStack(app: cdk.App, name?: string) {
  const environment = name ? getEnvironment(name) : undefined;
  return new ReleaseStrideStack(app, environment?.stackName ?? 'GitPipeline', {
    deploymentConfig: environment,
    buildDirectory: temporaryDirectory,
    synthesizer: new cdk.DefaultStackSynthesizer({ qualifier: environment?.bootstrapQualifier }),
    env: { account: '111111111111', region: environment?.region ?? 'us-east-1' }
  });
}

describe('AWS deployment environments', () => {
  it('rejects misspelled environments instead of targeting the legacy stack', () => {
    expect(() => getEnvironment('production')).toThrow('Unknown environment');
    expect(() => getEnvironment('__proto__')).toThrow('Unknown environment');
  });

  it('isolates app resources, secrets and bootstrap assets for each branch', () => {
    const app = new cdk.App({ outdir: join(temporaryDirectory, 'environments') });
    const stacks = ENVIRONMENT_NAMES.map(name => ({ environment: getEnvironment(name), stack: createStack(app, name) }));
    for (const { environment, stack } of stacks) {
      const template = Template.fromStack(stack);
      template.resourceCountIs('AWS::DynamoDB::Table', 1);
      template.resourceCountIs('AWS::S3::Bucket', 1);
      template.resourceCountIs('AWS::CloudFront::Distribution', 1);
      template.resourceCountIs('AWS::CodeBuild::Project', 1);
      template.resourceCountIs('AWS::ApiGatewayV2::Api', 1);
      // Credentials are provisioned separately; the app imports only its own secret.
      template.resourceCountIs('AWS::SecretsManager::Secret', 0);
      template.hasResource('AWS::DynamoDB::Table', {
        DeletionPolicy: 'Retain',
        Properties: Match.objectLike({ Tags: Match.arrayWith([{ Key: 'Environment', Value: environment.name }]) })
      });
      template.hasOutput('ConfigSecretName', { Value: environment.secretName });
      template.hasOutput('Environment', { Value: environment.name });
      template.hasOutput('SourceBranch', { Value: environment.branch });
      const serialized = JSON.stringify(template.toJSON());
      expect(serialized).toContain(environment.secretName);
      expect(serialized).toContain(`cdk-${environment.bootstrapQualifier}-assets-111111111111-${environment.region}`);
      expect(serialized).not.toContain('git-pipeline/config');
      expect(serialized).not.toContain('Fn::ImportValue');
      for (const other of ENVIRONMENT_NAMES.filter(name => name !== environment.name)) {
        expect(serialized).not.toContain(getEnvironment(other).secretName);
        expect(serialized).not.toContain(getEnvironment(other).bootstrapQualifier);
      }
    }
    expect(new Set(stacks.map(({ stack }) => stack.stackName)).size).toBe(4);
    expect(stacks.map(({ environment }) => environment.branch)).toEqual(['dev', 'qa', 'stage', 'main']);
  });

  it('keeps existing deployments on GitPipeline and their existing secret', () => {
    const app = new cdk.App({ outdir: join(temporaryDirectory, 'legacy') });
    const stack = createStack(app);
    expect(stack.stackName).toBe('GitPipeline');
    const template = Template.fromStack(stack);
    template.hasOutput('ConfigSecretName', { Value: 'git-pipeline/config' });
    expect(JSON.stringify(template.toJSON())).not.toContain('release-stride/dev/config');
  });
});
