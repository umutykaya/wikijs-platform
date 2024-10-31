import { RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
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
  // Subnet,
} from 'aws-cdk-lib/aws-ec2';
import {
  ApplicationLoadBalancer,
  ApplicationProtocol,
  ListenerAction,
} from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import { Certificate } from 'aws-cdk-lib/aws-certificatemanager';
import { Role, ServicePrincipal, ManagedPolicy, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import * as Config from "../../config.json";
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import { ARecord, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { Repository } from 'aws-cdk-lib/aws-ecr';
import { HostedZone } from 'aws-cdk-lib/aws-route53';
import { LoadBalancerTarget } from 'aws-cdk-lib/aws-route53-targets';
import { FileSystem } from 'aws-cdk-lib/aws-efs';

export class PlatformStack extends Stack {
  constructor(scope: Construct, id: string, dbSecret: Secret, props?: StackProps) {
    super(scope, id, props);

    const vpc = this.createVpcWithEcrEndpoints();
    const fileSystem = this.createEfs(vpc);
    const cluster = this.createEcsCluster(vpc);
    const taskExecutionRole = this.createTaskExecutionRole(fileSystem, dbSecret);
    const taskDef = this.createEcsTaskDefinition(taskExecutionRole, fileSystem, dbSecret);
    const { lb, elbSecurityGroup } = this.createLoadBalancer(vpc);
    this.setupListeners(lb, taskDef, cluster, elbSecurityGroup);
    this.createRoute53Record(lb);
  }



  private createVpcWithEcrEndpoints(): IVpc {
    const vpcId = StringParameter.valueFromLookup(this, 'vpc-id');
    // Look up the VPC
    const vpc = Vpc.fromLookup(this, "VPC", { vpcId });
    // const vpcCidrBlock = StringParameter.valueFromLookup(this, 'vpc-cidr-block'); // Ensure CIDR block parameter exists
    // const privateSubnet1Id = StringParameter.valueFromLookup(this, 'private-subnet-1-id');
    // const privateSubnet2Id = StringParameter.valueFromLookup(this, 'private-subnet-2-id');
    // const privateSubnetRT1Id = StringParameter.valueFromLookup(this, 'private-subnet-route-table1-id');
    // const privateSubnetRT2Id = StringParameter.valueFromLookup(this, 'private-subnet-route-table2-id');

    // const vpc = Vpc.fromVpcAttributes(this, 'VPC', {
    //   vpcId,
    //   vpcCidrBlock,  // Add vpcCidrBlock to ensure it's provided
    //   availabilityZones: ['eu-west-1a', 'eu-west-1b'],
    //   privateSubnetIds: [privateSubnet1Id, privateSubnet2Id],
    // });

    // const privateSubnet1 = Subnet.fromSubnetAttributes(this, 'PrivateSubnet1', {
    //   subnetId: privateSubnet1Id,
    //   availabilityZone: 'eu-west-1a',
    //   routeTableId: privateSubnetRT1Id,
    // });

    // const privateSubnet2 = Subnet.fromSubnetAttributes(this, 'PrivateSubnet2', {
    //   subnetId: privateSubnet2Id,
    //   availabilityZone: 'eu-west-1b',
    //   routeTableId: privateSubnetRT2Id,
    // });

    // Add VPC Endpoints for Amazon ECR API and Docker to allow private ECR access
    vpc.addInterfaceEndpoint('EcrApiEndpoint', { 
      service: InterfaceVpcEndpointAwsService.ECR,
      subnets: { subnetType: SubnetType.PRIVATE_WITH_EGRESS },
      privateDnsEnabled: false,
    });
    vpc.addInterfaceEndpoint('EcrDockerEndpoint', { 
      service: InterfaceVpcEndpointAwsService.ECR_DOCKER,
      subnets: { subnetType: SubnetType.PRIVATE_WITH_EGRESS },
      privateDnsEnabled: false,
    });

    return vpc;
  }

  private createEfs(vpc: IVpc): FileSystem {
    return new FileSystem(this, 'WikiFileSystem', {
      fileSystemName: `${Config.account.prefix}-${Config.account.keyPrefix}`,
      vpc,
      encrypted: true,
      vpcSubnets: { subnetType: SubnetType.PRIVATE_WITH_EGRESS },
      removalPolicy: RemovalPolicy.DESTROY,
    });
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

    fileSystem.grantRead(role);
    return role;
  }

  private createEcsTaskDefinition(role: Role, fileSystem: FileSystem, dbSecret: Secret): FargateTaskDefinition {
    const taskDef = new FargateTaskDefinition(this, 'TaskDef', {
      family: `${Config.ecs.repoName}`,
      memoryLimitMiB: Config.ecs.memoryLimitMiB,
      cpu: Config.ecs.cpu,
      executionRole: role,
    });

    taskDef.addVolume({
      name: 'WikiFileSystemVolume',
      efsVolumeConfiguration: { fileSystemId: fileSystem.fileSystemId },
    });

    const ecrRepo = Repository.fromRepositoryAttributes(this, 'ImportedRepo', {
      repositoryArn: `arn:aws:ecr:${this.region}:${this.account}:repository/${Config.ecs.repoName}`,
      repositoryName: Config.ecs.repoName,
    });

    const container = taskDef.addContainer('AppContainer', {
      image: ContainerImage.fromEcrRepository(ecrRepo),
      environment: this.createDbEnvironment(dbSecret),
      secrets: { DB_PASS: ecs.Secret.fromSecretsManager(dbSecret, 'password') },
      logging: LogDriver.awsLogs({ streamPrefix: 'WikiLogs' }),
      portMappings: [{ containerPort: Config.ecs.containerPort, protocol: ecs.Protocol.TCP }],
    });

    container.addMountPoints({
      sourceVolume: 'WikiFileSystemVolume',
      containerPath: '/var/lib/postgresql/data',
      readOnly: false,
    });

    return taskDef;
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

  private createLoadBalancer(vpc: IVpc) {
    const elbSecurityGroup = new SecurityGroup(this, 'ElbSecurityGroup', {
      vpc,
      securityGroupName: 'wikijs-elb',
      description: 'Security group for WikiJS ELB',
      allowAllOutbound: true,
    });
    elbSecurityGroup.addIngressRule(Peer.anyIpv4(), Port.tcp(80), 'Allow HTTP traffic');
    elbSecurityGroup.addIngressRule(Peer.anyIpv4(), Port.tcp(443), 'Allow HTTPS traffic');

    const lb = new ApplicationLoadBalancer(this, 'LB', {
      loadBalancerName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}-LB`,
      vpc,
      securityGroup: elbSecurityGroup,
      internetFacing: true,
      vpcSubnets: { subnetType: SubnetType.PUBLIC },
    });

    return { lb, elbSecurityGroup };
  }

  private setupListeners(lb: ApplicationLoadBalancer, taskDef: FargateTaskDefinition, cluster: Cluster, elbSecurityGroup: SecurityGroup) {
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
      targets: [new FargateService(this, 'Service', {
        serviceName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}`,
        cluster,
        taskDefinition: taskDef,
        desiredCount: Config.ecs.desiredCount,
        securityGroups: [elbSecurityGroup],
      })],
      healthCheck: { path: '/' },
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