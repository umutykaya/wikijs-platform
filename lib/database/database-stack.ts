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

    // Secrets Manager VPC Endpoint for internal secret access
    vpc.addInterfaceEndpoint('SecretsManagerEndpoint', {
      service: InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
      subnets: {
        subnetType: SubnetType.PRIVATE_WITH_EGRESS,
      },
    });

    // Security Group configuration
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

    // Database credentials stored in Secrets Manager
    this.dbCredentialsSecret = new Secret(this, 'DatabaseSecret', {
      secretName,
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ username }),
        generateStringKey: 'password',
        excludePunctuation: true,
      },
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // Subnet Group for DB
    const dbSubnetGroup = new CfnDBSubnetGroup(this, 'DBSubnetGroup', {
      dbSubnetGroupDescription: 'Subnet group for Aurora Serverless cluster',
      subnetIds: vpc.selectSubnets({
        subnetType: SubnetType.PRIVATE_WITH_EGRESS,
      }).subnetIds,
      dbSubnetGroupName: 'aurora-serverless-subnet-group',
    });

    // Aurora Serverless v2 cluster configuration
    const cluster = new CfnDBCluster(this, 'ServerlessCluster', {
      engine: 'aurora-postgresql',
      engineVersion: '15.4',
      dbClusterIdentifier: `${Config.account.prefix}-${Config.account.keyPrefix}-cluster`,
      databaseName: Config.rds.dbID,
      // Temporarily remove snapshot for initial setup
      // snapshotIdentifier: Config.rds.snapshotIdentifier,
      serverlessV2ScalingConfiguration: {
        minCapacity: 0.5,
        maxCapacity: 8,
      },
      vpcSecurityGroupIds: [dbSecurityGroup.securityGroupId],
      dbSubnetGroupName: dbSubnetGroup.dbSubnetGroupName,
      deletionProtection: false,
      backupRetentionPeriod: 7,
      performanceInsightsEnabled: true,
    });

    // Adding dependency to avoid creation delays
    cluster.addDependency(dbSubnetGroup);

    // Output the cluster endpoint
    new CfnOutput(this, 'ClusterEndpoint', {
      value: cluster.attrEndpointAddress,
      description: 'The endpoint of the serverless Aurora cluster created from a snapshot',
    });
  }
}