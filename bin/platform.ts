import { App, DefaultStackSynthesizer } from 'aws-cdk-lib';
// import { BastionStack } from '../lib/database/bastion-stack'; // Enable this if you require a bastion in public network
import { DatabaseStack } from '../lib/database/database-stack';
import { DatabaseBackupStack } from '../lib/database/database-backup-stack';
import { PlatformStack } from '../lib/platform/platform-stack';
import { PipelineStack } from '../lib/pipeline/pipeline-stack';


const app = new App();

// new BastionStack(app, 'BastionStack', {
//     env: {
//         account: process.env.CDK_DEFAULT_ACCOUNT,
//         region: process.env.CDK_DEFAULT_REGION
//     },
//     synthesizer: new DefaultStackSynthesizer({
//         generateBootstrapVersionRule: true, // Change to false if not needed 
//     }),
// });

const databaseBackupStack = new DatabaseBackupStack(app, 'DatabaseBackupStack', {
    env: {
        account: process.env.CDK_DEFAULT_ACCOUNT,
        region: process.env.CDK_DEFAULT_REGION
    },
    synthesizer: new DefaultStackSynthesizer({
        generateBootstrapVersionRule: true, // Change to false if not needed 
    }),
});

const databaseStack = new DatabaseStack(app, 'DatabaseStack', {
    env: {
        account: process.env.CDK_DEFAULT_ACCOUNT,
        region: process.env.CDK_DEFAULT_REGION
    },
    synthesizer: new DefaultStackSynthesizer({
        generateBootstrapVersionRule: true, // Change to false if not needed 
    }),
});

new PlatformStack(app, 'PlatformStack', databaseStack.dbCredentialsSecret, {
    env: {
        account: process.env.CDK_DEFAULT_ACCOUNT,
        region: process.env.CDK_DEFAULT_REGION
    },
    synthesizer: new DefaultStackSynthesizer({
        generateBootstrapVersionRule: true, // Change to false if not needed 
    }),
});

new PipelineStack(app, 'PipelineStack', {
    env: {
        account: process.env.CDK_DEFAULT_ACCOUNT,
        region: process.env.CDK_DEFAULT_REGION
    },
    synthesizer: new DefaultStackSynthesizer({
        generateBootstrapVersionRule: true, // Change to false if not needed 
    }),
});

app.synth();
