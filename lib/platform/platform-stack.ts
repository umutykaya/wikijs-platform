import { Stack, StackProps } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import {
  Cluster, FargateTaskDefinition, FargateService, ContainerImage, LogDriver
} from 'aws-cdk-lib/aws-ecs';
import { Vpc, SubnetType, SecurityGroup, Port, Peer } from 'aws-cdk-lib/aws-ec2';
import { ApplicationLoadBalancer } from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import { Role, ServicePrincipal, ManagedPolicy, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import * as Config from "../../config.json";
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';

export class PlatformStack extends Stack {
  constructor(scope: Construct, id: string, dbEndpoint: string, dbSecret: Secret, props?: StackProps) {
    super(scope, id, props);

    // VPC Lookup
    const vpcId = StringParameter.valueFromLookup(this, 'vpc-id');
    const vpc = Vpc.fromLookup(this, "VPC", { vpcId });

    
    // ECS Cluster
    const cluster = new Cluster(this, 'EcsCluster', { 
      clusterName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}`,
      vpc,
      containerInsights: true,
    });
    
    // IAM Role for ECS Task Execution
    const taskExecutionRole = new Role(this, 'WikijsTaskExecutionRole', {
      roleName: 'WikijsTaskExecutionRole',
      assumedBy: new ServicePrincipal('ecs-tasks.amazonaws.com'),
    });
    taskExecutionRole.addManagedPolicy(ManagedPolicy.fromAwsManagedPolicyName('AmazonSSMReadOnlyAccess'));
    taskExecutionRole.addManagedPolicy(ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy'));
    
    taskExecutionRole.addToPolicy(new PolicyStatement({
      actions: [
        "secretsmanager:GetSecretValue",
        "secretsmanager:DescribeSecret",
      ],
      resources: [dbSecret.secretArn],
    }));

    // ECS Task Definition
    const taskDef = new FargateTaskDefinition(this, 'TaskDef', {
      family: `${Config.ecs.repoName}`,
      memoryLimitMiB: Config.ecs.memoryLimitMiB,
      cpu: Config.ecs.cpu,
      executionRole: taskExecutionRole,
    });
    const dbType = ecs.Secret.fromSecretsManager(dbSecret, 'engine')
    const dbname = ecs.Secret.fromSecretsManager(dbSecret, 'dbname')
    const dbUser = ecs.Secret.fromSecretsManager(dbSecret, 'username')
    const dbPass = ecs.Secret.fromSecretsManager(dbSecret, 'password')
    const dbHost = ecs.Secret.fromSecretsManager(dbSecret, 'host')
    const dbPort = ecs.Secret.fromSecretsManager(dbSecret, 'port')
    console.log(dbUser)
    taskDef.addContainer('AppContainer', {
      image: ContainerImage.fromRegistry(Config.ecs.imageName),
      environment: {
        DB_TYPE: `${dbType}`,
        DB_NAME: `${dbname}`,
        DB_USER: `${dbUser}`,
        DB_PASS: `${dbPass}`,
        DB_PORT: `${dbPort}`,
        DB_HOST: `${dbHost}`,
        DB_SSL: 'false',
      },
      secrets: {
        DB_PASS: ecs.Secret.fromSecretsManager(dbSecret, 'password'),
      },
      logging: LogDriver.awsLogs({ streamPrefix: 'WikiLogs' }),
      portMappings: [{ containerPort: Config.ecs.containerPort }],
    });
    
    // Create Security Group for Load Balancer (wikijs-elb)
    const elbSecurityGroup = new SecurityGroup(this, 'ElbSecurityGroup', {
      vpc,
      securityGroupName: 'wikijs-elb',
      description: 'Security group for WikiJS ELB',
      allowAllOutbound: true,
    });
    elbSecurityGroup.addIngressRule(
      Peer.anyIpv4(),
      Port.allTcp(),
      'HTTP to wiki'
    );

    // Load Balancer
    const lb = new ApplicationLoadBalancer(this, 'LB', {
      loadBalancerName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}-LB`,
      vpc,
      securityGroup: elbSecurityGroup,
      internetFacing: true,
      vpcSubnets: { subnetType: SubnetType.PUBLIC },
    });

    const listener = lb.addListener('Listener', { port: Config.ecs.elbPort });
    listener.addTargets('EcsTargets', {
      port: Config.ecs.elbPort,
      targets: [new FargateService(this, 'Service', {
        serviceName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}`,
        cluster,
        taskDefinition: taskDef,
        desiredCount: Config.ecs.desiredCount,
        securityGroups: [elbSecurityGroup],
      })],
      healthCheck: { path: '/' },
    });

    lb.connections.allowFromAnyIpv4(Port.tcp(Config.ecs.elbPort), 'Allow HTTP');
  }
}
