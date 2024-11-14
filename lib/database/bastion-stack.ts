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

    const { vpc, privateSubnets } = this.importVpc();
    const securityGroup = this.createSecurityGroup(vpc);
    const role = this.createInstanceRole();
    const userData = this.loadUserDataFromFile('./helper/configuration.sh');
    this.createBastionInstance(vpc, securityGroup, role, userData, privateSubnets);
  }

  private importVpc(): { vpc: IVpc; privateSubnets: ISubnet[] } {
    const vpcId = StringParameter.valueFromLookup(this, 'vpc-id');
    const privateSubnet1Id = StringParameter.valueFromLookup(this, 'private-subnet-1-id');
    const privateSubnet2Id = StringParameter.valueFromLookup(this, 'private-subnet-2-id');
    // const privateSubnetRT1Id = StringParameter.valueFromLookup(this, 'private-subnet-route-table1-id');
    // const privateSubnetRT2Id = StringParameter.valueFromLookup(this, 'private-subnet-route-table2-id');
    const vpc = Vpc.fromVpcAttributes(this, 'VPC', {
      vpcId,
      availabilityZones: [`${Config.account.region}a`, `${Config.account.region}b`],
      privateSubnetIds: [privateSubnet1Id, privateSubnet2Id],
    });

    const privateSubnet1 = Subnet.fromSubnetAttributes(this, 'privateSubnet1', {
      subnetId: privateSubnet1Id,
      availabilityZone: `${Config.account.region}a`,
      // routeTableId: privateSubnetRT1Id,
    });

    const privateSubnet2 = Subnet.fromSubnetAttributes(this, 'privateSubnet2', {
      subnetId: privateSubnet2Id,
      availabilityZone: `${Config.account.region}b`,
      // routeTableId: privateSubnetRT2Id,
    });

    return { vpc, privateSubnets: [privateSubnet1, privateSubnet2] };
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
