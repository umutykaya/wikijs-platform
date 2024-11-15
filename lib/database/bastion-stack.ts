import { Construct } from 'constructs';
import { CfnOutput, Stack, StackProps, RemovalPolicy } from 'aws-cdk-lib';
import {
  Vpc,
  IVpc,
  Subnet,
  ISubnet,
  Instance,
  InstanceType,
  InstanceClass,
  InstanceSize,
  MachineImage,
  SecurityGroup,
  UserData,
  KeyPair,
  BlockDevice,
  BlockDeviceVolume,
  Peer,
  Port,
} from 'aws-cdk-lib/aws-ec2';
import { ServicePrincipal, Role, ManagedPolicy } from 'aws-cdk-lib/aws-iam';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import * as fs from 'fs';
import * as Config from '../../config.json';

export class BastionStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    const { vpc, publicSubnets } = this.importVpc();
    const securityGroup = this.createSecurityGroup(vpc);
    const role = this.createInstanceRole();
    const userData = this.loadUserDataFromFile('./helper/configuration.sh');
    this.createBastionInstance(vpc, securityGroup, role, userData, publicSubnets);
  }

  private importVpc(): { vpc: IVpc; publicSubnets: ISubnet[] } {
    const vpcId = StringParameter.valueFromLookup(this, 'vpc-id');
    const publicSubnet1Id = StringParameter.valueFromLookup(this, 'public-subnet-1-id');
    const publicSubnet2Id = StringParameter.valueFromLookup(this, 'public-subnet-2-id');
    // const publicSubnetRT1Id = StringParameter.valueFromLookup(this, 'public-subnet-route-table1-id');
    // const publicSubnetRT2Id = StringParameter.valueFromLookup(this, 'public-subnet-route-table2-id');
    const vpc = Vpc.fromVpcAttributes(this, 'VPC', {
      vpcId,
      availabilityZones: [`${Config.account.region}a`, `${Config.account.region}b`],
      publicSubnetIds: [publicSubnet1Id, publicSubnet2Id],
    });

    const publicSubnet1 = Subnet.fromSubnetAttributes(this, 'publicSubnet1', {
      subnetId: publicSubnet1Id,
      availabilityZone: `${Config.account.region}a`,
      // routeTableId: publicSubnetRT1Id,
    });

    const publicSubnet2 = Subnet.fromSubnetAttributes(this, 'publicSubnet2', {
      subnetId: publicSubnet2Id,
      availabilityZone: `${Config.account.region}b`,
      // routeTableId: publicSubnetRT2Id,
    });

    return { vpc, publicSubnets: [publicSubnet1, publicSubnet2] };
  }

  private createSecurityGroup(vpc: IVpc): SecurityGroup {
    const securityGroup = new SecurityGroup(this, 'SecurityGroup', {
      securityGroupName: `${Config.account.prefix}-${Config.account.keyPrefix}-SG`,
      vpc,
      description: 'Allow all inbound and outbound traffic',
      allowAllOutbound: true,
    });
    securityGroup.addIngressRule(Peer.anyIpv4(), Port.tcp(443), 'Allow HTTPS Traffic');
    securityGroup.addIngressRule(Peer.anyIpv4(), Port.tcp(80), 'Allow HTTP Traffic');
    return securityGroup;
  }

  private createInstanceRole(): Role {
    return new Role(this, 'InstanceRole', {
      roleName: `${Config.account.prefix}-${Config.account.keyPrefix}-instance-profile`,
      assumedBy: new ServicePrincipal('ec2.amazonaws.com'),
      managedPolicies: [
        ManagedPolicy.fromAwsManagedPolicyName('AmazonSSMManagedInstanceCore'),
        ManagedPolicy.fromAwsManagedPolicyName('AdministratorAccess'),
      ],
    });
  }

  private loadUserDataFromFile(filePath: string): UserData {
    const script = fs.readFileSync(filePath, 'utf8');
    const userData = UserData.forLinux();
    userData.addCommands(script);
    return userData;
  }

  private createBastionInstance(
    vpc: IVpc,
    securityGroup: SecurityGroup,
    role: Role,
    userData: UserData,
    privateSubnets: ISubnet[],
  ): Instance {
    // Retrieve the latest Amazon Linux 2 ECS-optimized AMI ID from SSM
    const amiParameter = StringParameter.valueForStringParameter(
      this,
      '/aws/service/ecs/optimized-ami/amazon-linux-2/recommended/image_id'
    );
    const keyPair = KeyPair.fromKeyPairName(this, 'KeyPair', Config.ec2.keyName)
    const rootVolume: BlockDevice = {
      deviceName: Config.ec2.device,
      volume: BlockDeviceVolume.ebs(Config.ec2.volumeSize, { encrypted: true }),
    };

    // const machineImage = MachineImage.genericLinux({ [Config.account.region]: Config.ec2.amiId });
    const machineImage = MachineImage.genericLinux({ [Config.account.region]: amiParameter });
    
    const instance = new Instance(this, 'BastionHost', {
      instanceName: `${Config.account.prefix}/${Config.account.keyPrefix}`,
      instanceType: InstanceType.of(InstanceClass.T3, InstanceSize.MEDIUM),
      machineImage,
      blockDevices: [rootVolume],
      vpc,
      vpcSubnets: {
        subnets: privateSubnets,
      },
      securityGroup,
      role,
      keyPair,
      userData,
      ssmSessionPermissions: true,
      userDataCausesReplacement: true,
    });
    instance.applyRemovalPolicy(RemovalPolicy.DESTROY);

    this.createInstanceIdOutput(instance.instanceId);
    instance.applyRemovalPolicy(RemovalPolicy.RETAIN);
    return instance;
  }

  private createInstanceIdOutput(instanceId: string): void {
    new CfnOutput(this, 'InstanceIdOutput', {
      description: 'Instance ID',
      value: instanceId,
    });
  }
}
