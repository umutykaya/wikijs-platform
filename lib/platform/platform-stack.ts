import { Stack, StackProps } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import {
  Cluster, FargateTaskDefinition, FargateService, ContainerImage, LogDriver
} from 'aws-cdk-lib/aws-ecs';
import { Vpc, SubnetType, SecurityGroup, Port, Peer } from 'aws-cdk-lib/aws-ec2';
import { ApplicationLoadBalancer, ApplicationProtocol, ListenerAction } from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import { Certificate } from 'aws-cdk-lib/aws-certificatemanager';
import { Role, ServicePrincipal, ManagedPolicy, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import * as Config from "../../config.json";
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import { ARecord, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { HostedZone } from 'aws-cdk-lib/aws-route53';
import { LoadBalancerTarget } from 'aws-cdk-lib/aws-route53-targets';
import { FileSystem } from 'aws-cdk-lib/aws-efs';


export class PlatformStack extends Stack {
  constructor(scope: Construct, id: string, dbEndpoint: string, dbSecret: Secret, props?: StackProps) {
    super(scope, id, props);

    // VPC Lookup
    const vpcId = StringParameter.valueFromLookup(this, 'vpc-id');
    const vpc = Vpc.fromLookup(this, "VPC", { vpcId });

    // EFS File System
    const fileSystem = new FileSystem(this, 'WikiFileSystem', {
      vpc,
      encrypted: true,
    });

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

    taskExecutionRole.addToPolicy(new PolicyStatement({
      actions: [
        "elasticfilesystem:ClientMount",
        "elasticfilesystem:ClientWrite",
        "elasticfilesystem:ClientRootAccess"
      ],
      resources: [fileSystem.fileSystemArn],
    }));

    // ECS Task Definition
    const taskDef = new FargateTaskDefinition(this, 'TaskDef', {
      family: `${Config.ecs.repoName}`,
      memoryLimitMiB: Config.ecs.memoryLimitMiB,
      cpu: Config.ecs.cpu,
      executionRole: taskExecutionRole,
    });

    taskDef.addVolume({
      name: 'WikiFileSystemVolume',
      efsVolumeConfiguration: {
        fileSystemId: fileSystem.fileSystemId,
      },
    });

    const dbType = ecs.Secret.fromSecretsManager(dbSecret, 'engine')
    const dbname = ecs.Secret.fromSecretsManager(dbSecret, 'dbname')
    const dbUser = ecs.Secret.fromSecretsManager(dbSecret, 'username')
    const dbHost = ecs.Secret.fromSecretsManager(dbSecret, 'host')
    const dbPort = ecs.Secret.fromSecretsManager(dbSecret, 'port')
    const container = taskDef.addContainer('AppContainer', {
      image: ContainerImage.fromRegistry(Config.ecs.imageName),
      environment: {
        DB_TYPE: `${dbType}`,
        DB_NAME: `${dbname}`,
        DB_USER: `${dbUser}`,
        DB_PORT: `${dbPort}`,
        DB_HOST: `${dbHost}`,
        DB_SSL: 'false',
      },
      secrets: {
        DB_PASS: ecs.Secret.fromSecretsManager(dbSecret, 'password'),
      },
      logging: LogDriver.awsLogs({ streamPrefix: 'WikiLogs' }),
      portMappings: [{ containerPort: Config.ecs.containerPort, protocol: ecs.Protocol.TCP }],
    });
    // Add mount points to the container
    container.addMountPoints({
      sourceVolume: 'WikiFileSystemVolume',
      containerPath: '/var/lib/postgresql/data', // adjust as needed
      readOnly: false,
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

    const certificate = Certificate.fromCertificateArn(this, 'Certificate', `arn:aws:acm:${this.region}:${this.account}:certificate/79e97d61-7ef7-4732-b38a-6faa02d73661`);

    // HTTPS Listener with SSL Termination
    
    // Forward HTTP traffic to HTTPS
    lb.addListener('HttpListener', {
      port: 80,
      protocol: ApplicationProtocol.HTTP,
      defaultAction: ListenerAction.redirect({
        protocol: 'HTTPS',
        port: '443',
      }),
    });

    const httpsListener = lb.addListener('HttpsListener', {
      port: 443,
      protocol: ApplicationProtocol.HTTPS,
      certificates: [certificate],
    });
    
    httpsListener.addTargets('EcsTargets', {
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

    // Assuming you already have a hosted zone
    const hostedZone = HostedZone.fromLookup(this, 'HostedZone', {
      domainName: Config.certificate.domainName,
    });

    new ARecord(this, 'AliasRecord', {
      zone: hostedZone,
      target: RecordTarget.fromAlias(new LoadBalancerTarget(lb)),
      recordName: 'wiki', // Set the subdomain or leave blank for root
    });

  }
}
