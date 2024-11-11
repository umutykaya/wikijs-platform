import { Stack, StackProps, RemovalPolicy, CfnOutput } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import {
  Vpc,
  SubnetType,
  Peer,
  Port,
  SecurityGroup,
  InterfaceVpcEndpointAwsService,
} from 'aws-cdk-lib/aws-ec2';
import {
  CfnDBCluster,
  CfnDBSubnetGroup,
} from 'aws-cdk-lib/aws-rds';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import * as Config from "../../config.json";

export class DatabaseStack extends Stack {
  public readonly dbCredentialsSecret: Secret;

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    const vpcId = StringParameter.valueFromLookup(this, 'vpc-id');
    const vpc = Vpc.fromLookup(this, "VPC", { vpcId });
    const myIp = Config.ec2.ipRule.myIp;

    const username = Config.rds.dbName;
    const secretName = `${Config.account.prefix}/${Config.account.keyPrefix}/dbSecret`;

    vpc.addInterfaceEndpoint('SecretsManagerEndpoint', {
      service: InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
      subnets: {
        subnetType: SubnetType.PRIVATE_WITH_EGRESS,
      },
    });

    const dbSecurityGroup = new SecurityGroup(this, 'DbSecurityGroup', {
      vpc,
      securityGroupName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.rds.dbType}-SG`,
      description: 'Security group for container application database',
      allowAllOutbound: true,
    });

    dbSecurityGroup.addIngressRule(
      Peer.ipv4(vpc.vpcCidrBlock),
      Port.tcp(5432),
      'PostgreSQL access for container application'
    );

    dbSecurityGroup.addIngressRule(
      Peer.ipv4(myIp),
      Port.tcp(5432),
      'PostgreSQL access for Local connections'
    );

    new StringParameter(this, 'DbSecurityGroupIdParameter', {
      parameterName: `/${Config.account.prefix}/${Config.account.keyPrefix}/DB/SG`,
      stringValue: dbSecurityGroup.securityGroupId,
    });

    this.dbCredentialsSecret = new Secret(this, 'DatabaseSecret', {
      secretName,
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ username }),
        generateStringKey: 'password',
        excludePunctuation: true,
      },
      removalPolicy: RemovalPolicy.DESTROY,
    });


    // Create a DB Subnet Group
    const dbSubnetGroup = new CfnDBSubnetGroup(this, 'DBSubnetGroup', {
      dbSubnetGroupDescription: 'Subnet group for Aurora Serverless cluster',
      subnetIds: vpc.selectSubnets({
        subnetType: SubnetType.PRIVATE_WITH_EGRESS,
      }).subnetIds,
      dbSubnetGroupName: 'aurora-serverless-subnet-group', // Provide a name or leave it empty to auto-generate
    });

    // Aurora Serverless v2 configuration
    const cluster = new CfnDBCluster(this, 'ServerlessCluster', {
      engine: 'aurora-postgresql',
      engineVersion: '15.4', // Update to match the snapshot's version
      dbClusterIdentifier: `${Config.account.prefix}-${Config.account.keyPrefix}-cluster`,
      databaseName: Config.rds.dbID,
      snapshotIdentifier: Config.rds.snapshotIdentifier,
      serverlessV2ScalingConfiguration: {
        minCapacity: 0.5,  // Minimum ACUs
        maxCapacity: 8,    // Maximum ACUs
      },
      vpcSecurityGroupIds: [dbSecurityGroup.securityGroupId],
      dbSubnetGroupName: dbSubnetGroup.dbSubnetGroupName,
      deletionProtection: false,
      backupRetentionPeriod: 7,
      performanceInsightsEnabled: true,
    });

    // Output the cluster endpoint
    new CfnOutput(this, 'ClusterEndpoint', {
      value: cluster.attrEndpointAddress,
      description: 'The endpoint of the serverless Aurora cluster created from a snapshot',
    });
  }
}