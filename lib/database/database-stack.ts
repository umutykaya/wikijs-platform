import { Stack, StackProps, RemovalPolicy } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { 
  Vpc, 
  SubnetType, 
  Peer, 
  Port, 
  SecurityGroup, 
  InterfaceVpcEndpointAwsService,
  InstanceType,
  InstanceClass,
  InstanceSize
} from 'aws-cdk-lib/aws-ec2';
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

    const dbID = `${Config.rds.dbID}`;
    new DatabaseCluster(this, 'DatabaseCluster', {
      clusterIdentifier: `${Config.account.prefix}-db-cluster`,
      defaultDatabaseName: dbID,
      engine: DatabaseClusterEngine.auroraPostgres({
        version: AuroraPostgresEngineVersion.VER_15_2,
      }),
      credentials: Credentials.fromSecret(this.dbCredentialsSecret),
      writer: ClusterInstance.provisioned('writer', { 
        instanceType: InstanceType.of(InstanceClass.T4G, InstanceSize.SMALL),
        publiclyAccessible: false 
      }),
      readers: [ClusterInstance.provisioned('reader', { 
        instanceType: InstanceType.of(InstanceClass.T4G, InstanceSize.SMALL),
      })],
      storageType: DBClusterStorageType.AURORA_IOPT1,
      vpc,
      vpcSubnets: { subnetType: SubnetType.PRIVATE_WITH_EGRESS },
      removalPolicy: RemovalPolicy.DESTROY,
      securityGroups: [dbSecurityGroup],
    });
  }
}