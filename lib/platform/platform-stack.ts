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
import { PrivateDnsNamespace } from 'aws-cdk-lib/aws-servicediscovery';
import {
  Vpc,
  SubnetType,
  SecurityGroup,
  Port,
  Peer,
  InterfaceVpcEndpointAwsService,
} from 'aws-cdk-lib/aws-ec2';
import {
  ApplicationLoadBalancer,
  ApplicationProtocol,
  ListenerAction,
} from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { Certificate } from 'aws-cdk-lib/aws-certificatemanager';
import { Role, ServicePrincipal, PolicyStatement, ManagedPolicy } from 'aws-cdk-lib/aws-iam';
import * as Config from "../../config.json";
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import { ARecord, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { Repository } from 'aws-cdk-lib/aws-ecr';
import { HostedZone } from 'aws-cdk-lib/aws-route53';
import { Bucket } from 'aws-cdk-lib/aws-s3';
import { LoadBalancerTarget } from 'aws-cdk-lib/aws-route53-targets';

export class PlatformStack extends Stack {
  constructor(scope: Construct, id: string, dbSecret: Secret, props?: StackProps) {
    super(scope, id, props);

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

    const cluster = new Cluster(this, 'EcsCluster', {
      clusterName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}`,
      vpc,
      containerInsights: true,
    });

    // Define Cloud Map namespace (Private DNS)
    const namespace = new PrivateDnsNamespace(this, 'ServiceNamespace', {
      name: Config.ecs.namespace,  // Adjust the namespace name as needed
      vpc,
    });

    const role = new Role(this, 'TaskExecutionRole', {
      roleName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}-TaskExecutionRole`,
      assumedBy: new ServicePrincipal('ecs-tasks.amazonaws.com')
    });

    // This AmazonECSTaskExecutionRolePolicy is only needed for the first deployment in the account
    role.addManagedPolicy(
      ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy')
    );

    role.addToPolicy(new PolicyStatement({
      actions: ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"],
      resources: [dbSecret.secretArn],
    }));

    // Permissions to pull images from Amazon ECR
    role.addToPolicy(new PolicyStatement({
      actions: ["ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage", "ecr:BatchCheckLayerAvailability"],
      resources: [`arn:aws:ecr:${this.region}:${this.account}:repository/${Config.ecs.repoName}`],
    }));

    const taskDef = new FargateTaskDefinition(this, 'TaskDef', {
      family: `${Config.ecs.repoName}`,
      memoryLimitMiB: Config.ecs.memoryLimitMiB,
      cpu: Config.ecs.cpu,
      executionRole: role,
      ephemeralStorageGiB: Config.ecs.ephemeralStoraGiB,
    });

    const ecrRepo = Repository.fromRepositoryAttributes(this, 'ImportedRepo', {
      repositoryArn: `arn:aws:ecr:${this.region}:${this.account}:repository/${Config.ecs.repoName}`,
      repositoryName: Config.ecs.repoName,
    });

    const logDriver = LogDriver.awsLogs({
      streamPrefix: Config.ecs.streamPrefix,
      logGroup: new LogGroup(this, "LogGroup", {
        logGroupName: `/ecs/${Config.ecs.repoName}`,
        retention: RetentionDays.ONE_WEEK,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });

    const environmentParameters = {
      DB_TYPE: Config.rds.dbType,
      DB_NAME: Config.rds.dbName,
      DB_USER: Config.rds.dbUser,
      DB_PORT: Config.rds.dbPort,
      DB_HOST: Config.rds.dbHost,
      DB_SSL: Config.rds.dbSsl,
    };

    taskDef.addContainer('AppContainer', {
      containerName: `${Config.ecs.repoName}`,
      image: ContainerImage.fromEcrRepository(ecrRepo),
      environment: environmentParameters,
      logging: logDriver,
      portMappings: [{ containerPort: Config.ecs.containerPort, protocol: ecs.Protocol.TCP }],
      stopTimeout: Duration.minutes(3),
    });

    const ecsTaskSecurityGroup = new SecurityGroup(this, 'EcsTaskSecurityGroup', {
      vpc,
      description: 'Security group for ECS tasks to access EFS',
      allowAllOutbound: true,
    });

    // Retrieve the dbSecurityGroupId from SSM Parameter Store
    const dbSecurityGroupId = StringParameter.valueForStringParameter(this, `/${Config.account.prefix}/${Config.account.keyPrefix}/DB/SG`);
    const dbSecurityGroup = SecurityGroup.fromSecurityGroupId(this, 'DbSecurityGroup', dbSecurityGroupId);

    dbSecurityGroup.addIngressRule(ecsTaskSecurityGroup, Port.tcp(5432), 'Allow RDSPostgres access from ECS tasks');

    const fargateService = new FargateService(this, 'EcsService', {
      serviceName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}`,
      cluster,
      taskDefinition: taskDef,
      cloudMapOptions: {
        name: Config.ecs.repoName,  // Service name within the namespace
        cloudMapNamespace: namespace,
      },
      healthCheckGracePeriod: Duration.minutes(5),
      desiredCount: Config.ecs.desiredCount,
      securityGroups: [ecsTaskSecurityGroup],
      vpcSubnets: { subnetType: SubnetType.PRIVATE_WITH_EGRESS },
    });

    // Optional: Apply removal policy to other resources
    namespace.applyRemovalPolicy(RemovalPolicy.DESTROY);

    // Configure auto-scaling
    const scalableTarget = fargateService.autoScaleTaskCount({
      minCapacity: Config.ecs.minCapacity,
      maxCapacity: Config.ecs.maxCapacity,
    });

    // Scale based on CPU usage
    scalableTarget.scaleOnCpuUtilization('CpuScaling', {
      targetUtilizationPercent: Config.ecs.scaleOnCpuUtilization,
      scaleInCooldown: Duration.seconds(60),
      scaleOutCooldown: Duration.seconds(60),
    });

    // Scale based on memory usage (optional)
    scalableTarget.scaleOnMemoryUtilization('MemoryScaling', {
      targetUtilizationPercent: Config.ecs.scaleOnMemoryUtilization,
      scaleInCooldown: Duration.seconds(60),
      scaleOutCooldown: Duration.seconds(60),
    });

    const elbSecurityGroup = new SecurityGroup(this, 'ElbSecurityGroup', {
      vpc,
      securityGroupName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}-LB-SG`,
      description: 'Security group for ECS Task to ELB',
      allowAllOutbound: true,
    });
    elbSecurityGroup.addIngressRule(Peer.anyIpv4(), Port.tcp(Config.ecs.elbPort), 'Allow HTTP traffic');
    elbSecurityGroup.addIngressRule(Peer.anyIpv4(), Port.tcp(Config.ecs.sslPort), 'Allow HTTPS traffic');

    const applicationLoadbalancer = new ApplicationLoadBalancer(this, 'LB', {
      loadBalancerName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}-LB`,
      vpc,
      securityGroup: elbSecurityGroup,
      internetFacing: true,
      vpcSubnets: { subnetType: SubnetType.PUBLIC },
    });

    const logBucket = new Bucket(this, 'AccessLogsBucket', {
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    applicationLoadbalancer.logAccessLogs(logBucket);

    applicationLoadbalancer.addListener('HttpListener', {
      port: Config.ecs.elbPort,
      protocol: ApplicationProtocol.HTTP,
      defaultAction: ListenerAction.redirect({ protocol: 'HTTPS', port: `${Config.ecs.sslPort}` }),
    });

    const certificate = Certificate.fromCertificateArn(this, 'Certificate', `arn:aws:acm:${this.region}:${this.account}:certificate/db40706a-1d8f-4112-9f33-62f4ccbe1331`);
    const httpsListener = applicationLoadbalancer.addListener('HttpsListener', {
      port: Config.ecs.sslPort,
      protocol: ApplicationProtocol.HTTPS,
      certificates: [certificate],
    });

    httpsListener.addTargets('EcsTargets', {
      port: Config.ecs.elbPort,
      targets: [fargateService],
      healthCheck: {
        path: '/health',
        healthyHttpCodes: '200-499',
        interval: Duration.seconds(30),
        timeout: Duration.seconds(20),
        healthyThresholdCount: 3,
        unhealthyThresholdCount: 5,
      },
    });

    applicationLoadbalancer.connections.allowFromAnyIpv4(Port.tcp(Config.ecs.elbPort), 'Allow traffic to Load Balancer');

    const hostedZone = HostedZone.fromLookup(this, 'HostedZone', {
      domainName: Config.certificate.domainName,
    });

    new ARecord(this, 'AliasRecord', {
      zone: hostedZone,
      target: RecordTarget.fromAlias(new LoadBalancerTarget(applicationLoadbalancer)),
      recordName: Config.route53.recordName, // Set the subdomain or leave blank for root domain
    });
  }
}