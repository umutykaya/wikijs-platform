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
  DatabaseCluster,
  DatabaseClusterEngine,
  ClusterInstance,
  AuroraPostgresEngineVersion,
  Credentials,
  // CfnDBCluster,
  CfnDBSubnetGroup,
  SubnetGroup,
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
      // privateDnsEnabled: false, // Disable private DNS to avoid conflicts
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

    // Create the serverless cluster, provide all values needed to customise the database.
    const cluster = new DatabaseCluster(this, 'ServerlessCluster', {
      clusterIdentifier: `${Config.account.prefix}-${Config.account.keyPrefix}-cluster`,
      engine: DatabaseClusterEngine.auroraPostgres({ version: AuroraPostgresEngineVersion.VER_15_5 }),
      credentials: Credentials.fromSecret(this.dbCredentialsSecret),
      serverlessV2MinCapacity: 2,
      serverlessV2MaxCapacity: 10,
      writer: ClusterInstance.serverlessV2('writer'),
      vpc,
      defaultDatabaseName: Config.ecs.repoName,
      enableDataApi: true,  // has to be set to true to enable Data API as not enable by default
      securityGroups: [dbSecurityGroup],
      deletionProtection: false,
      enablePerformanceInsights: true,
      readers: [
        ClusterInstance.serverlessV2('reader'),
        // ClusterInstance.serverlessV2('reader1', { scaleWithWriter: true }),
      ],
      // enableDataApi: true,  // has to be set to true to enable Data API as not enable by default
      // enableLocalWriteForwarding: true,
    });

    // Output the cluster endpoint
    new CfnOutput(this, 'ClusterEndpoint', {
      value: cluster.clusterEndpoint.socketAddress,
      description: 'The endpoint of the serverless Aurora cluster created from a snapshot',
    });
  }
}