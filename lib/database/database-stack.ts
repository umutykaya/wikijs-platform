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
  SubnetGroup,
} from 'aws-cdk-lib/aws-rds';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import * as Config from "../../config.json";

export class DatabaseStack extends Stack {
  public readonly dbCredentialsSecret: Secret;

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    // Retrieve VPC and IP information from config
    const vpcId = StringParameter.valueFromLookup(this, 'vpc-id');
    const vpc = Vpc.fromLookup(this, "VPC", { vpcId });
    const myIp = Config.ec2.ipRule.myIp;

    // Database configuration from config
    const username = Config.rds.dbUser;
    const secretName = `${Config.account.prefix}/${Config.account.keyPrefix}/${Config.rds.dbType}`;

    // Create Secrets Manager VPC Endpoint
    const secretManagerInterfaceEndpoint = vpc.addInterfaceEndpoint('SecretsManagerEndpoint', {
      service: InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
      subnets: { subnetType: SubnetType.PRIVATE_WITH_EGRESS },
    });
    
    secretManagerInterfaceEndpoint.applyRemovalPolicy(RemovalPolicy.DESTROY);
    // Security Group for Database
    const dbSecurityGroup = new SecurityGroup(this, 'DbSecurityGroup', {
      vpc,
      securityGroupName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.rds.dbType}-SG`,
      description: 'Security group for container application database',
      allowAllOutbound: true,
    });

    dbSecurityGroup.addIngressRule(
      Peer.anyIpv4(),
      Port.tcp(5432),
      'Allow public access to PostgreSQL'
    );

    dbSecurityGroup.addIngressRule(
      Peer.ipv4(myIp),
      Port.tcp(5432),
      'PostgreSQL access for local connections'
    );
    
    dbSecurityGroup.applyRemovalPolicy(RemovalPolicy.DESTROY);

    // Store Security Group ID in SSM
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
      removalPolicy: RemovalPolicy.DESTROY,  // Set to RETAIN for safety
    });

    this.dbCredentialsSecret.applyRemovalPolicy(RemovalPolicy.DESTROY);

    // Subnet Group for the Database Cluster
    const dbSubnetGroup = new SubnetGroup(this, 'DBSubnetGroup', {
      vpc,
      description: 'Subnet group for Aurora Serverless cluster',
      vpcSubnets: { subnetType: SubnetType.PRIVATE_WITH_EGRESS },
      subnetGroupName: `${Config.account.prefix}-${Config.account.keyPrefix}-aurora-subnet-group`,
    });

    // Create Aurora Serverless V2 Cluster with failover and scaling settings
    const cluster = new DatabaseCluster(this, 'AuroraClusterV2', {
      engine: DatabaseClusterEngine.auroraPostgres({ version: AuroraPostgresEngineVersion.VER_15_5 }),
      credentials: Credentials.fromSecret(this.dbCredentialsSecret),
      clusterIdentifier: `${Config.account.prefix}-${Config.account.keyPrefix}-cluster`,
      writer: ClusterInstance.serverlessV2('writer', {
        scaleWithWriter: true,           // Ensures the writer scales correctly
        enablePerformanceInsights: true,       // Explicitly enable Performance Insights for the writer
      }),
      // readers: [ClusterInstance.serverlessV2('reader', {
      //   scaleWithWriter: true,           // Enables scaling with the writer for redundancy
      //   enablePerformanceInsights: true,       // Explicitly enable Performance Insights for the reader
      // })],
      serverlessV2MinCapacity: 2,
      serverlessV2MaxCapacity: 10,
      vpc,
      defaultDatabaseName: Config.ecs.repoName,
      enableDataApi: true,
      securityGroups: [dbSecurityGroup],
      subnetGroup: dbSubnetGroup,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    cluster.applyRemovalPolicy(RemovalPolicy.DESTROY);

    // Output the cluster endpoint
    new CfnOutput(this, 'ClusterEndpoint', {
      value: cluster.clusterEndpoint.hostname,
      description: 'The endpoint of the serverless Aurora cluster',
    });
  }
}