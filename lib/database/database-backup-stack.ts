import {
  Stack,
  StackProps,
  RemovalPolicy,
  CfnOutput,
  Duration
} from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { Bucket, BucketEncryption } from "aws-cdk-lib/aws-s3";
import { Function, Runtime, Code } from 'aws-cdk-lib/aws-lambda';
import { PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { Rule, Schedule } from 'aws-cdk-lib/aws-events';
import { LambdaFunction } from 'aws-cdk-lib/aws-events-targets';
import * as path from 'path';
import * as Config from '../../config.json';

export class DatabaseBackupStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    // Define the S3 bucket
    const myBucket = new Bucket(this, 'S3Bucket', {
      bucketName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}-backup`,
      versioned: true,
      encryption: BucketEncryption.S3_MANAGED,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      lifecycleRules: [
        {
          expiration: Duration.days(7), // Automatically delete objects older than 7 days
        },
      ],
    });

    // Output the bucket name
    new CfnOutput(this, 'BucketName', {
      value: myBucket.bucketName,
      description: 'The name of the bucket created by this stack',
    });

    // Define the Lambda role with permissions for RDS and S3 access
    const lambdaRole = new Role(this, 'LambdaSnapshotRole', {
      assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
    });

    lambdaRole.addToPolicy(new PolicyStatement({
      actions: [
        'rds:CreateDBClusterSnapshot',
        'rds:DescribeDBClusters',
        's3:PutObject'
      ],
      resources: [
        `arn:aws:rds:${this.region}:${this.account}:cluster:${Config.account.prefix}-${Config.account.keyPrefix}-cluster`,       // Access to the specific RDS cluster
        `arn:aws:rds:${this.region}:${this.account}:cluster-snapshot:${Config.account.prefix}-${Config.account.keyPrefix}-cluster*`,  // Access to snapshots of this cluster
        `${myBucket.bucketArn}/*` // Grant access to upload objects to the S3 bucket
      ],
    }));

    // Add CloudWatch Logs permissions
    lambdaRole.addToPolicy(new PolicyStatement({
      actions: [
        'logs:CreateLogGroup',
        'logs:CreateLogStream',
        'logs:PutLogEvents'
      ],
      resources: [`arn:aws:logs:${this.region}:${this.account}:log-group:/aws/lambda/*`],
    }));

    // Lambda function to create a snapshot of the Aurora cluster
    const snapshotFunction = new Function(this, 'SnapshotFunction', {
      functionName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}-snapshot`,
      runtime: Runtime.NODEJS_18_X,
      handler: 'index.handler',
      code: Code.fromAsset(path.join(__dirname, '../../', 'lambda')),
      timeout: Duration.minutes(1),
      role: lambdaRole,
      environment: {
        CLUSTER_IDENTIFIER: `${Config.account.prefix}-${Config.account.keyPrefix}-cluster`,
        BUCKET_NAME: myBucket.bucketName,
      },
    });

    // EventBridge rule to trigger the Lambda function periodically
    new Rule(this, 'SnapshotScheduleRule', {
      schedule: Schedule.rate(Duration.days(1)), // Adjust the frequency as needed
      targets: [new LambdaFunction(snapshotFunction)],
    });
  }
}