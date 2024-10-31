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
import { StringParameter, ParameterTier } from 'aws-cdk-lib/aws-ssm';
import * as Config from "../../config.json";

export class DatabaseStack extends Stack {
  public readonly dbCredentialsSecret: Secret;
  //public readonly dbSecurityGroup: SecurityGroup;

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);


    // VPC Lookup
    const vpcId = StringParameter.valueFromLookup(this, 'vpc-id');
    const vpc = Vpc.fromLookup(this, "VPC", { vpcId });
    const myIp = Config.ec2.ipRule.myIp;
    
    const username = `${Config.rds.dbName}`;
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

    dbSecurityGroup.addIngressRule(
      Peer.ipv4(myIp),
      Port.tcp(5432),
      'PostgreSQL access for Local connections'
    );

    // Store dbSecurityGroupId in SSM Parameter Store
    new StringParameter(this, 'DbSecurityGroupIdParameter', {
      parameterName: `/${Config.account.prefix}/${Config.account.keyPrefix}/DB/SG`,
      stringValue: dbSecurityGroup.securityGroupId,
    });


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

    // Store VPC CIDR block in SSM Parameter
    new StringParameter(this, 'DatabaseSecretPass', {
      description: 'CIDR block for the created VPC',
      parameterName: `/${Config.account.prefix}/${Config.account.keyPrefix}/${Config.ecs.repoName}/ecs/dbPass`,
      stringValue: `${this.dbCredentialsSecret.secretValueFromJson('password')}`,
      tier: ParameterTier.STANDARD,
    });


    // Database cluster
    const dbID = `${Config.rds.dbID}`;
    new DatabaseCluster(this, 'DatabaseCluster', {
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

  }
}
