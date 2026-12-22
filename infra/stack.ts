import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as path from 'node:path';
import { DEFAULT_INSTALLATION, type DeploymentEnvironment } from '../deployment/environments.mjs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as deployment from 'aws-cdk-lib/aws-s3-deployment';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as secrets from 'aws-cdk-lib/aws-secretsmanager';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as codebuild from 'aws-cdk-lib/aws-codebuild';
import * as assets from 'aws-cdk-lib/aws-s3-assets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as apigateway from 'aws-cdk-lib/aws-apigatewayv2';
import * as integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
export interface ReleaseStrideStackProps extends cdk.StackProps {
  deploymentConfig?: DeploymentEnvironment;
  buildDirectory?: string;
}

export class ReleaseStrideStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: ReleaseStrideStackProps) {
    super(scope, id, props);
    const buildDirectory = props.buildDirectory ?? 'dist';
    const environment = props.deploymentConfig;
    if (environment) {
      cdk.Tags.of(this).add('Application', 'ReleaseStride');
      cdk.Tags.of(this).add('Environment', environment.name);
      cdk.Tags.of(this).add('SourceBranch', environment.branch);
    }
    const data = new dynamodb.Table(this, 'Data', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING }, sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST, encryption: dynamodb.TableEncryption.AWS_MANAGED,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true }, removalPolicy: cdk.RemovalPolicy.RETAIN
    });
    const config = secrets.Secret.fromSecretNameV2(this, 'Config', environment?.secretName ?? DEFAULT_INSTALLATION.secretName);
    const workerSource = new assets.Asset(this, 'WorkerSource', { path: path.join(buildDirectory, 'worker') });
    const workerLogs = new logs.LogGroup(this, 'WorkerLogs', { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: cdk.RemovalPolicy.DESTROY });
    const worker = new codebuild.Project(this, 'Worker', {
      source: codebuild.Source.s3({ bucket: workerSource.bucket, path: workerSource.s3ObjectKey }),
      buildSpec: codebuild.BuildSpec.fromSourceFilename('buildspec.yml'),
      environment: { buildImage: codebuild.LinuxBuildImage.STANDARD_7_0, computeType: codebuild.ComputeType.SMALL, privileged: false },
      timeout: cdk.Duration.minutes(15), queuedTimeout: cdk.Duration.minutes(30), concurrentBuildLimit: 1,
      environmentVariables: { TABLE_NAME: { value: data.tableName }, CONFIG_SECRET_ARN: { value: config.secretArn } },
      logging: { cloudWatch: { logGroup: workerLogs } }
    });
    workerSource.grantRead(worker); data.grantReadWriteData(worker); config.grantRead(worker);
    const apiLogs = new logs.LogGroup(this, 'ApiLogs', { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: cdk.RemovalPolicy.DESTROY });
    const api = new lambda.Function(this, 'Api', {
      runtime: lambda.Runtime.NODEJS_26_X, architecture: lambda.Architecture.ARM_64, handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(buildDirectory, 'api')), memorySize: 512, timeout: cdk.Duration.seconds(29), logGroup: apiLogs,
      environment: { TABLE_NAME: data.tableName, CONFIG_SECRET_ARN: config.secretArn, WORKER_PROJECT: worker.projectName, NODE_OPTIONS: '--enable-source-maps' }
    });
    data.grantReadWriteData(api); config.grantRead(api);
    api.addToRolePolicy(new iam.PolicyStatement({ actions: ['codebuild:StartBuild', 'codebuild:BatchGetBuilds'], resources: [worker.projectArn, this.formatArn({ service: 'codebuild', resource: 'build', resourceName: `${worker.projectName}:*`, arnFormat: cdk.ArnFormat.SLASH_RESOURCE_NAME })] }));
    const http = new apigateway.HttpApi(this, 'HttpApi', { defaultIntegration: new integrations.HttpLambdaIntegration('ApiIntegration', api), createDefaultStage: true });
    const bucket = new s3.Bucket(this, 'Web', { blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true, encryption: s3.BucketEncryption.S3_MANAGED, removalPolicy: cdk.RemovalPolicy.RETAIN });
    const headers = new cloudfront.ResponseHeadersPolicy(this, 'Headers', {
      securityHeadersBehavior: {
        contentTypeOptions: { override: true }, frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
        strictTransportSecurity: { accessControlMaxAge: cdk.Duration.days(365), includeSubdomains: true, override: true }
      }
    });
    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultRootObject: 'index.html',
      defaultBehavior: { origin: origins.S3BucketOrigin.withOriginAccessControl(bucket), viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS, responseHeadersPolicy: headers, compress: true },
      additionalBehaviors: { '/api/*': {
        origin: new origins.HttpOrigin(cdk.Fn.select(2, cdk.Fn.split('/', http.apiEndpoint))),
        allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL, cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY, responseHeadersPolicy: headers
      } }
    });
    new deployment.BucketDeployment(this, 'DeployWeb', { sources: [deployment.Source.asset(path.join(buildDirectory, 'web'))], destinationBucket: bucket, distribution, distributionPaths: ['/*'], memoryLimit: 256 });
    new cdk.CfnOutput(this, 'AppUrl', { value: `https://${distribution.distributionDomainName}` });
    new cdk.CfnOutput(this, 'TableName', { value: data.tableName });
    new cdk.CfnOutput(this, 'WorkerProject', { value: worker.projectName });
    new cdk.CfnOutput(this, 'WebBucket', { value: bucket.bucketName });
    new cdk.CfnOutput(this, 'ApiFunction', { value: api.functionName });
    new cdk.CfnOutput(this, 'ConfigSecretName', { value: config.secretName });
    if (environment) {
      new cdk.CfnOutput(this, 'Environment', { value: environment.name });
      new cdk.CfnOutput(this, 'SourceBranch', { value: environment.branch });
    }
  }
}
