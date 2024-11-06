import { 
    Stack, 
    StackProps, 
    RemovalPolicy, 
    CfnOutput, 
    Duration 
} from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { Bucket, BucketEncryption } from "aws-cdk-lib/aws-s3";
// import { Function, Runtime, Code } from 'aws-cdk-lib/aws-lambda';
// import { PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
// import { Rule, Schedule } from 'aws-cdk-lib/aws-events';
// import { LambdaFunction } from 'aws-cdk-lib/aws-events-targets';
// import * as path from 'path';
import * as Config from '../../config.json';

export class DatabaseBackupStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    // Define the S3 bucket
    const myBucket = new Bucket(this, 'S3Bucket', {
        bucketName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}-snapshot`,
        versioned: true, // Enable versioning
        encryption: BucketEncryption.S3_MANAGED, // S3 managed encryption
        removalPolicy: RemovalPolicy.DESTROY, // Destroy bucket on stack deletion (use with caution!)
        autoDeleteObjects: true, // Automatically delete objects in the bucket upon stack deletion (requires removal policy DESTROY)
        lifecycleRules: [
            {
              expiration: Duration.days(7), // Automatically delete objects older than 7 days
            },
          ],
        });
    
        // Optionally output the bucket name
        new CfnOutput(this, 'BucketName', {
        value: myBucket.bucketName,
        description: 'The name of the bucket created by this stack',
        });


    // // Define the Lambda role with permissions for RDS
    // const lambdaRole = new Role(this, 'LambdaSnapshotRole', {
    //   assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
    // });
    
    // lambdaRole.addToPolicy(new PolicyStatement({
    //   actions: [
    //     'rds:CreateDBClusterSnapshot',
    //     'rds:DescribeDBClusters'
    //   ],
    //   resources: [`arn:aws:rds:${this.region}:${this.account}:cluster:${Config.rds.dbID}`],
    // }));

    // // Lambda function to create a snapshot of the Aurora cluster
    // const snapshotFunction = new Function(this, 'SnapshotFunction', {
    //   runtime: Runtime.NODEJS_18_X,
    //   handler: 'snapshot.handler',
    //   code: Code.fromAsset(path.join(__dirname, 'lambda')),
    //   timeout: Duration.minutes(1),
    //   role: lambdaRole,
    //   environment: {
    //     CLUSTER_IDENTIFIER: Config.rds.dbID,
    //   },
    // });

    // // EventBridge rule to trigger the Lambda function periodically
    // new Rule(this, 'SnapshotScheduleRule', {
    //   schedule: Schedule.rate(Duration.days(1)), // Adjust the frequency as needed
    //   targets: [new LambdaFunction(snapshotFunction)],
    // });
  }
}