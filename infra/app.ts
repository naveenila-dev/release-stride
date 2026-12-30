import * as cdk from 'aws-cdk-lib';
import {
  DEFAULT_INSTALLATION,
  getEnvironment,
} from '../deployment/environments.mjs';
import { ReleaseStrideStack } from './stack.js';

const app = new cdk.App();
const selectedEnvironment = app.node.tryGetContext('environment');
// The default installation uses the product's branded stack and configuration.
if (selectedEnvironment === undefined) {
  new ReleaseStrideStack(app, DEFAULT_INSTALLATION.stackName, {
    env: {
      account: process.env.CDK_DEFAULT_ACCOUNT,
      region: process.env.CDK_DEFAULT_REGION || 'us-east-1',
    },
    description: 'ReleaseStride self-hosted release management',
  });
} else {
  const environment = getEnvironment(selectedEnvironment);
  new ReleaseStrideStack(app, environment.stackName, {
    stackName: environment.stackName,
    deploymentConfig: environment,
    synthesizer: new cdk.DefaultStackSynthesizer({
      qualifier: environment.bootstrapQualifier,
    }),
    env: {
      account: process.env.CDK_DEFAULT_ACCOUNT,
      region: process.env.CDK_DEFAULT_REGION || environment.region,
    },
    description: `ReleaseStride ${environment.githubEnvironment} (${environment.branch})`,
  });
}
