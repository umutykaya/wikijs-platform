import { RemovalPolicy, Stack, StackProps, CfnResource, Duration } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import {
  Cluster,
  FargateTaskDefinition,
  FargateService,
  ContainerImage,
  LogDriver,
} from 'aws-cdk-lib/aws-ecs';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import {
  Vpc,
  IVpc,
  SubnetType,
  SecurityGroup,
  Port,
  Peer,
  InterfaceVpcEndpointAwsService,
  GatewayVpcEndpointAwsService,
  // Subnet,
} from 'aws-cdk-lib/aws-ec2';
import {
  ApplicationLoadBalancer,
  ApplicationProtocol,
  ListenerAction,
} from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { Certificate } from 'aws-cdk-lib/aws-certificatemanager';
import { Role, ServicePrincipal, ManagedPolicy, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import * as Config from "../../config.json";
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import { ARecord, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { Repository } from 'aws-cdk-lib/aws-ecr';
import { HostedZone } from 'aws-cdk-lib/aws-route53';
import { Bucket } from 'aws-cdk-lib/aws-s3';
import { LoadBalancerTarget } from 'aws-cdk-lib/aws-route53-targets';
import { FileSystem } from 'aws-cdk-lib/aws-efs';
import { LoadBalancer } from 'aws-cdk-lib/aws-elasticloadbalancing';

export class PlatformStack extends Stack {
  constructor(scope: Construct, id: string, dbSecret: Secret, props?: StackProps) {
    super(scope, id, props);

    const vpc = this.createVpcWithEcrEndpoints();
    // const fileSystem = this.createEfs(vpc);
    const cluster = this.createEcsCluster(vpc);
    const { fileSystem, efsSecurityGroup } = this.createEfs(vpc);
    const taskExecutionRole = this.createTaskExecutionRole(fileSystem, dbSecret);
    const taskDef = this.createEcsTaskDefinition(taskExecutionRole, fileSystem, dbSecret);
    const fargateService = this.createEcsService(vpc, taskDef, efsSecurityGroup, cluster);
    const loadbalancer = this.createLoadBalancer(vpc);
    this.createLogBucket(loadbalancer);
    this.setupListeners(loadbalancer, fargateService);
    this.createRoute53Record(loadbalancer);
  }

  private createVpcWithEcrEndpoints(): IVpc {
    const vpcId = StringParameter.valueFromLookup(this, 'vpc-id');
    // Look up the VPC
    const vpc = Vpc.fromLookup(this, "VPC", { vpcId });

    // Add VPC Endpoints for Amazon ECR API and Docker to allow private ECR access
    const ecrApiEndpoint = vpc.addInterfaceEndpoint('EcrApiEndpoint', {
      service: InterfaceVpcEndpointAwsService.ECR,
      subnets: { subnetType: SubnetType.PRIVATE_WITH_EGRESS },
      privateDnsEnabled: false,
    });
    const ecrDockerEndpoint = vpc.addInterfaceEndpoint('EcrDockerEndpoint', {
      service: InterfaceVpcEndpointAwsService.ECR_DOCKER,
      subnets: { subnetType: SubnetType.PRIVATE_WITH_EGRESS },
      privateDnsEnabled: false,
    });

    (ecrApiEndpoint.node.defaultChild as CfnResource).applyRemovalPolicy(RemovalPolicy.DESTROY);
    (ecrDockerEndpoint.node.defaultChild as CfnResource).applyRemovalPolicy(RemovalPolicy.DESTROY);
    return vpc;
  }

  private createEcsCluster(vpc: IVpc): Cluster {
    return new Cluster(this, 'EcsCluster', {
      clusterName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}`,
      vpc,
      containerInsights: true,
    });
  }

  private createTaskExecutionRole(fileSystem: FileSystem, dbSecret: Secret): Role {
    const role = new Role(this, 'WikijsTaskExecutionRole', {
      roleName: 'WikijsTaskExecutionRole',
      assumedBy: new ServicePrincipal('ecs-tasks.amazonaws.com'),
    });

    // This AmazonECSTaskExecutionRolePolicy is only needed for the first deployment in the account
    // role.addManagedPolicy(ManagedPolicy.fromAwsManagedPolicyName('AmazonECSTaskExecutionRolePolicy'));

    role.addToPolicy(new PolicyStatement({
      actions: ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"],
      resources: [dbSecret.secretArn],
    }));

    role.addToPolicy(new PolicyStatement({
      actions: ["elasticfilesystem:ClientMount", "elasticfilesystem:ClientWrite", "elasticfilesystem:ClientRootAccess"],
      resources: [fileSystem.fileSystemArn],
    }));

    // Permissions to pull images from Amazon ECR
    role.addToPolicy(new PolicyStatement({
      actions: ["ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage", "ecr:BatchCheckLayerAvailability"],
      resources: [`arn:aws:ecr:${this.region}:${this.account}:repository/${Config.ecs.repoName}`],
    }));

    fileSystem.grantRead(role);
    return role;
  }

  private createEcsTaskDefinition(role: Role, fileSystem: FileSystem, dbSecret: Secret): FargateTaskDefinition {
    // const repoName = StringParameter.valueFromLookup(this, `/config/${Config.account.prefix}/${Config.account.keyPrefix}/ecs/repoName`);

    const taskDef = new FargateTaskDefinition(this, 'TaskDef', {
      family: `${Config.ecs.repoName}`,
      memoryLimitMiB: Config.ecs.memoryLimitMiB,
      cpu: Config.ecs.cpu,
      executionRole: role,
    });

    taskDef.addVolume({
      name: 'WikiFileSystemVolume',
      efsVolumeConfiguration: {
        fileSystemId: fileSystem.fileSystemId,
      },
    });

    const ecrRepo = Repository.fromRepositoryAttributes(this, 'ImportedRepo', {
      repositoryArn: `arn:aws:ecr:${this.region}:${this.account}:repository/${Config.ecs.repoName}`,
      repositoryName: Config.ecs.repoName,
    });

    const logDriver = ecs.LogDriver.awsLogs({
      streamPrefix: "WikiLogs",
      logGroup: new LogGroup(this, "LogGroup", {
        logGroupName: `/ecs/${Config.ecs.repoName}`,
        retention: RetentionDays.ONE_WEEK,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });

    const container = taskDef.addContainer('AppContainer', {
      containerName: `${Config.ecs.repoName}`,
      image: ContainerImage.fromEcrRepository(ecrRepo),
      environment: this.createDbEnvironment(dbSecret),
      // secrets: { DB_PASS: ecs.Secret.fromSecretsManager(dbSecret, 'password') },
      logging: logDriver,
      portMappings: [{ containerPort: Config.ecs.containerPort, protocol: ecs.Protocol.TCP }],
      stopTimeout: Duration.minutes(2), // increase as needed
    });

    container.addMountPoints({
      sourceVolume: 'WikiFileSystemVolume',
      containerPath: '/var/lib/postgresql/data',
      readOnly: false,
    });

    return taskDef;
  }

  private createEcsService(vpc: IVpc, taskDef: FargateTaskDefinition, efsSecurityGroup: SecurityGroup, cluster: Cluster): FargateService {
    const ecsTaskSecurityGroup = new SecurityGroup(this, 'EcsTaskSecurityGroup', {
      vpc,
      description: 'Security group for ECS tasks to access EFS',
      allowAllOutbound: true,
    });

    efsSecurityGroup.addIngressRule(ecsTaskSecurityGroup, Port.tcp(2049), 'Allow NFS access from ECS tasks');

    return new FargateService(this, 'EcsService', {
      serviceName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}`,
      cluster,
      taskDefinition: taskDef,
      healthCheckGracePeriod: Duration.minutes(5), // increase as needed
      desiredCount: Config.ecs.desiredCount,
      securityGroups: [ecsTaskSecurityGroup],
    });
  }

  private createEfs(vpc: IVpc) {
    // Security group for EFS
    const efsSecurityGroup = new SecurityGroup(this, 'EfsSecurityGroup', {
      vpc,
      description: 'Security group for EFS to allow NFS access from ECS tasks',
      allowAllOutbound: true,
    });

    // Allow inbound NFS access from ECS tasks
    efsSecurityGroup.addIngressRule(Peer.anyIpv4(), Port.tcp(2049), 'Allow NFS access from ECS tasks');
    // Ensure only the ECS tasks security group has access to EFS, enhancing security

    // Create the EFS file system with the security group attached
    const fileSystem = new FileSystem(this, 'WikiFileSystem', {
      fileSystemName: `${Config.account.prefix}-${Config.account.keyPrefix}`,
      vpc,
      encrypted: true,
      vpcSubnets: { subnetType: SubnetType.PRIVATE_WITH_EGRESS },
      removalPolicy: RemovalPolicy.DESTROY,
      securityGroup: efsSecurityGroup,
    });

    return { fileSystem, efsSecurityGroup };
  }

  private createDbEnvironment(dbSecret: Secret) {
    return {
      DB_TYPE: ecs.Secret.fromSecretsManager(dbSecret, 'engine').toString(),
      DB_NAME: ecs.Secret.fromSecretsManager(dbSecret, 'dbname').toString(),
      DB_USER: ecs.Secret.fromSecretsManager(dbSecret, 'username').toString(),
      DB_PORT: ecs.Secret.fromSecretsManager(dbSecret, 'port').toString(),
      DB_HOST: ecs.Secret.fromSecretsManager(dbSecret, 'host').toString(),
      DB_SSL: 'false',
    };
  }

  private createLoadBalancer(vpc: IVpc): ApplicationLoadBalancer {
    const elbSecurityGroup = new SecurityGroup(this, 'ElbSecurityGroup', {
      vpc,
      securityGroupName: 'wikijs-elb',
      description: 'Security group for WikiJS ELB',
      allowAllOutbound: true,
    });
    elbSecurityGroup.addIngressRule(Peer.anyIpv4(), Port.tcp(80), 'Allow HTTP traffic');
    elbSecurityGroup.addIngressRule(Peer.anyIpv4(), Port.tcp(443), 'Allow HTTPS traffic');

    return new ApplicationLoadBalancer(this, 'LB', {
      loadBalancerName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}-LB`,
      vpc,
      securityGroup: elbSecurityGroup,
      internetFacing: true,
      vpcSubnets: { subnetType: SubnetType.PUBLIC },
    });
  }

  private createLogBucket(loadbalancer: ApplicationLoadBalancer): Bucket {
    const logBucket = new Bucket(this, 'AccessLogsBucket', {
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    loadbalancer.logAccessLogs(logBucket);
    return logBucket;
  }

  private setupListeners(lb: ApplicationLoadBalancer, fargateService: FargateService) {
    lb.addListener('HttpListener', {
      port: 80,
      protocol: ApplicationProtocol.HTTP,
      defaultAction: ListenerAction.redirect({ protocol: 'HTTPS', port: '443' }),
    });

    const certificate = Certificate.fromCertificateArn(this, 'Certificate', `arn:aws:acm:${this.region}:${this.account}:certificate/db40706a-1d8f-4112-9f33-62f4ccbe1331`);
    const httpsListener = lb.addListener('HttpsListener', {
      port: 443,
      protocol: ApplicationProtocol.HTTPS,
      certificates: [certificate],
    });

    httpsListener.addTargets('EcsTargets', {
      port: Config.ecs.elbPort,
      targets: [fargateService],
      healthCheck: {
        path: '/health',
        interval: Duration.seconds(30),
        timeout: Duration.seconds(20),
        healthyThresholdCount: 3,
        unhealthyThresholdCount: 5,
      },
    });

    lb.connections.allowFromAnyIpv4(Port.tcp(Config.ecs.elbPort), 'Allow traffic to Load Balancer');
  }

  private createRoute53Record(lb: ApplicationLoadBalancer) {
    const hostedZone = HostedZone.fromLookup(this, 'HostedZone', {
      domainName: Config.certificate.domainName,
    });

    new ARecord(this, 'AliasRecord', {
      zone: hostedZone,
      target: RecordTarget.fromAlias(new LoadBalancerTarget(lb)),
      recordName: 'wiki', // Set the subdomain or leave blank for root domain
    });
  }
}