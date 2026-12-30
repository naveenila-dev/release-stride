import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import {
  ENVIRONMENT_NAMES,
  getEnvironment,
} from '../deployment/environments.mjs';
import { ReleaseStrideStack } from '../infra/stack.js';

const temporaryDirectory = mkdtempSync(join(tmpdir(), 'release-stride-infra-'));
for (const directory of ['api', 'worker', 'web']) {
  mkdirSync(join(temporaryDirectory, directory));
  writeFileSync(
    join(temporaryDirectory, directory, 'index.txt'),
    'synthesis fixture',
  );
}
afterAll(() => rmSync(temporaryDirectory, { recursive: true, force: true }));

function createStack(app: cdk.App, name?: string) {
  const environment = name ? getEnvironment(name) : undefined;
  return new ReleaseStrideStack(
    app,
    environment?.stackName ?? 'ReleaseStride',
    {
      deploymentConfig: environment,
      buildDirectory: temporaryDirectory,
      synthesizer: new cdk.DefaultStackSynthesizer({
        qualifier: environment?.bootstrapQualifier,
      }),
      env: {
        account: '111111111111',
        region: environment?.region ?? 'us-east-1',
      },
    },
  );
}

describe('AWS deployment environments', () => {
  it('rejects misspelled environments instead of targeting the standard installation', () => {
    expect(() => getEnvironment('production')).toThrow('Unknown environment');
    expect(() => getEnvironment('__proto__')).toThrow('Unknown environment');
  });

  it('isolates app resources, secrets and bootstrap assets for each branch', () => {
    const app = new cdk.App({
      outdir: join(temporaryDirectory, 'environments'),
    });
    const stacks = ENVIRONMENT_NAMES.map((name) => ({
      environment: getEnvironment(name),
      stack: createStack(app, name),
    }));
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
        Properties: Match.objectLike({
          Tags: Match.arrayWith([
            { Key: 'Environment', Value: environment.name },
          ]),
        }),
      });
      template.hasOutput('ConfigSecretName', { Value: environment.secretName });
      template.hasOutput('Environment', { Value: environment.name });
      template.hasOutput('SourceBranch', { Value: environment.branch });
      const serialized = JSON.stringify(template.toJSON());
      expect(serialized).toContain(environment.secretName);
      expect(serialized).toContain(
        `cdk-${environment.bootstrapQualifier}-assets-111111111111-${environment.region}`,
      );
      expect(serialized).not.toContain('release-stride/config');
      expect(serialized).not.toContain('git-pipeline/config');
      expect(serialized).not.toContain('Fn::ImportValue');
      for (const other of ENVIRONMENT_NAMES.filter(
        (name) => name !== environment.name,
      )) {
        expect(serialized).not.toContain(getEnvironment(other).secretName);
        expect(serialized).not.toContain(
          getEnvironment(other).bootstrapQualifier,
        );
      }
    }
    expect(new Set(stacks.map(({ stack }) => stack.stackName)).size).toBe(4);
    expect(stacks.map(({ environment }) => environment.branch)).toEqual([
      'dev',
      'qa',
      'stage',
      'main',
    ]);
  });

  it('supports a standard single installation with retained data and default bootstrap settings', () => {
    const app = new cdk.App({ outdir: join(temporaryDirectory, 'standard') });
    const stack = createStack(app);
    expect(stack.stackName).toBe('ReleaseStride');
    const template = Template.fromStack(stack);
    template.hasOutput('ConfigSecretName', { Value: 'release-stride/config' });
    template.resourceCountIs('AWS::SecretsManager::Secret', 0);
    // Keep these logical IDs stable across updates to an installation.
    expect(Object.keys(template.findResources('AWS::DynamoDB::Table'))).toEqual(
      ['Data666C94C7'],
    );
    expect(Object.keys(template.findResources('AWS::S3::Bucket'))).toEqual([
      'Web3C8945DB',
    ]);
    for (const type of ['AWS::DynamoDB::Table', 'AWS::S3::Bucket']) {
      template.hasResource(type, {
        DeletionPolicy: 'Retain',
        UpdateReplacePolicy: 'Retain',
      });
    }
    template.hasParameter('BootstrapVersion', {
      Default: '/cdk-bootstrap/hnb659fds/version',
    });
    const definition = template.toJSON();
    const serialized = JSON.stringify(definition);
    expect(serialized).toContain('cdk-hnb659fds-assets-111111111111-us-east-1');
    expect(serialized).not.toContain('GitPipeline');
    expect(serialized).not.toContain('git-pipeline');
    for (const name of ENVIRONMENT_NAMES) {
      expect(serialized).not.toContain(getEnvironment(name).secretName);
    }
    expect(definition.Outputs).not.toHaveProperty('Environment');
    expect(definition.Outputs).not.toHaveProperty('SourceBranch');
    const tagKeys = Object.values(definition.Resources).flatMap(
      (resource: any) =>
        (resource.Properties?.Tags ?? []).map(
          (tag: { Key: string }) => tag.Key,
        ),
    );
    expect(tagKeys).not.toContain('Environment');
    expect(tagKeys).not.toContain('SourceBranch');
  });

  it('queues webhooks in FIFO order with bounded retries, retained dead letters and a scoped processor', () => {
    const app = new cdk.App({ outdir: join(temporaryDirectory, 'webhooks') });
    const template = Template.fromStack(createStack(app));
    template.resourceCountIs('AWS::SQS::Queue', 2);
    template.hasResourceProperties('AWS::SQS::Queue', {
      FifoQueue: true,
      SqsManagedSseEnabled: true,
      VisibilityTimeout: 720,
      MessageRetentionPeriod: 1209600,
      RedrivePolicy: {
        deadLetterTargetArn: Match.anyValue(),
        maxReceiveCount: 5,
      },
    });
    template.hasResource('AWS::SQS::Queue', {
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
    });
    template.hasResourceProperties('AWS::Lambda::Function', {
      Handler: 'webhook-consumer.handler',
      Runtime: 'nodejs26.x',
      Timeout: 120,
      ReservedConcurrentExecutions: Match.absent(),
      Environment: {
        Variables: Match.objectLike({
          WEBHOOK_QUEUE_ARN: Match.anyValue(),
          TABLE_NAME: Match.anyValue(),
          CONFIG_SECRET_ARN: Match.anyValue(),
        }),
      },
    });
    template.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      BatchSize: 1,
      FunctionResponseTypes: ['ReportBatchItemFailures'],
      ScalingConfig: { MaximumConcurrency: 2 },
    });
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
    });
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Threshold: 300,
      EvaluationPeriods: 1,
      TreatMissingData: 'notBreaching',
      MetricName: 'ApproximateAgeOfOldestMessage',
    });
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Threshold: 1,
      MetricName: 'ApproximateNumberOfMessagesVisible',
    });
    const policies = Object.entries(template.findResources('AWS::IAM::Policy'));
    const processor = policies.find(([id]) =>
      id.startsWith('WebhookProcessor'),
    )![1];
    const processorActions =
      processor.Properties.PolicyDocument.Statement.flatMap(
        (statement: any) => statement.Action,
      );
    expect(processorActions).toContain('sqs:ReceiveMessage');
    expect(processorActions).not.toContain('sqs:SendMessage');
    expect(processorActions).not.toContain('codebuild:StartBuild');
    const apiPolicy = policies.find(([id]) =>
      id.startsWith('ApiServiceRole'),
    )![1];
    const apiActions = apiPolicy.Properties.PolicyDocument.Statement.flatMap(
      (statement: any) => statement.Action,
    );
    expect(apiActions).toContain('sqs:SendMessage');
    expect(apiActions).not.toContain('sqs:ReceiveMessage');
    template.hasOutput('WebhookQueueUrl', { Value: Match.anyValue() });
    template.hasOutput('WebhookDeadLetterQueueUrl', {
      Value: Match.anyValue(),
    });
  });
});
