import { Stack, StackProps, RemovalPolicy } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { 
  Vpc, 
  SubnetType, 
  Peer, 
  Port, 
  SecurityGroup, 
  InterfaceVpcEndpointAwsService } from 'aws-cdk-lib/aws-ec2';
import {
  AuroraPostgresEngineVersion,
  DatabaseCluster,
  ClusterInstance,
  DBClusterStorageType,
  DatabaseClusterEngine,
  Credentials,
} from 'aws-cdk-lib/aws-rds';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import * as Config from "../../config.json";

export class DatabaseStack extends Stack {
  public readonly clusterEndpoint: string;
  public readonly dbCredentialsSecret: Secret;
  // public readonly vpc: Vpc;

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);


    // VPC Lookup
    const vpcId = StringParameter.valueFromLookup(this, 'vpc-id');
    const vpc = Vpc.fromLookup(this, "VPC", { vpcId });
    
    const username = `${Config.rds.username}`;
    const secretName = `${Config.account.prefix}/${Config.account.keyPrefix}/dbSecret`;

    // VPC Endpoint for Secrets Manager
    vpc.addInterfaceEndpoint('SecretsManagerEndpoint', {
      service: InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
      subnets: {
        subnetType: SubnetType.PRIVATE_WITH_EGRESS, 
      },
    });

    // Create Security Group for Database (wikijs-database)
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

    // Secret for database credentials
    this.dbCredentialsSecret = new Secret(this, 'DatabaseSecret', {
      secretName,
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ username }),
        generateStringKey: 'password',
        excludePunctuation: true,
      },
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // Database cluster
    const dbID = `${Config.rds.dbID}`;
    const cluster = new DatabaseCluster(this, 'DatabaseCluster', {
      clusterIdentifier: `${Config.account.prefix}-db-cluster`,
      defaultDatabaseName: dbID,
      engine: DatabaseClusterEngine.auroraPostgres({
        version: AuroraPostgresEngineVersion.VER_15_2,
      }),
      credentials: Credentials.fromSecret(this.dbCredentialsSecret),
      writer: ClusterInstance.provisioned('writer', { publiclyAccessible: false }),
      readers: [ClusterInstance.provisioned('reader')],
      storageType: DBClusterStorageType.AURORA_IOPT1,
      vpc,
      vpcSubnets: { subnetType: SubnetType.PRIVATE_WITH_EGRESS },
      removalPolicy: RemovalPolicy.DESTROY,
      securityGroups: [dbSecurityGroup],
    });

    this.clusterEndpoint = cluster.clusterEndpoint.hostname;
  }
}
