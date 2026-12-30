import { App, Stack, CfnOutput } from 'aws-cdk-lib';

// Bootstrap must work before application build assets exist.
const app = new App();
// CDK's CLI requires at least one stack when it selects the app assembly.
// This context stack is synthesized only; bootstrap deploys the toolkit stack.
const context = new Stack(app, 'BootstrapContext', {
  analyticsReporting: false,
});
new CfnOutput(context, 'Purpose', { value: 'CDK bootstrap context only' });
app.synth();
