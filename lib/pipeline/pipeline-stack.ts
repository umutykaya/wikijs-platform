import { Stack, StackProps, SecretValue, RemovalPolicy } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { CodePipeline, CodePipelineSource, CodeBuildStep } from 'aws-cdk-lib/pipelines';
import { Repository } from 'aws-cdk-lib/aws-ecr';
import { StringParameter, ParameterTier, } from 'aws-cdk-lib/aws-ssm';
import { PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import * as Config from "../../config.json";

export class PipelineStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    // Define ECR repository
    const ecrRepo = new Repository(this, 'EcrRepo', {
      repositoryName: `${Config.ecs.repoName}`,
      imageScanOnPush: true,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // Store VPC CIDR block in SSM Parameter
    new StringParameter(this, 'VpcCidrBlockParameter', {
      description: 'CIDR block for the created VPC',
      parameterName: `/config/${Config.account.prefix}/${Config.account.keyPrefix}/${Config.ecs.repoName}/ecs/repoName`,
      stringValue: ecrRepo.repositoryName,
      tier: ParameterTier.STANDARD,
    });

    // Define CodePipeline with synthesis step
    const pipeline = new CodePipeline(this, 'Pipeline', {
      pipelineName: `${Config.account.prefix}-${Config.account.keyPrefix}-${Config.ecs.repoName}-pipeline`,
      synth: new CodeBuildStep('Synth', {
        input: CodePipelineSource.gitHub(`${Config.github.repoOwner}/${Config.github.repoName}`, 'master', {
          authentication: SecretValue.secretsManager('GITHUB_TOKEN'),
        }),
        commands: [
          'npm install',
          'npx cdk synth', // Synthesize CDK stack
        ],
      }),
    });

    // Define a role with ECR permissions for the Docker build
    const dockerBuildRole = new Role(this, 'DockerBuildRole', {
      roleName: `${Config.account.prefix}-${Config.account.keyPrefix}-codebuild-role`,
      assumedBy: new ServicePrincipal('codebuild.amazonaws.com'),
    });
    dockerBuildRole.addToPolicy(new PolicyStatement({
      actions: [
        "ecr:*"
      ],
      resources: ["*"],
    }));

    // Define Docker build step with the custom role
    const dockerBuild = new CodeBuildStep('DockerBuild', {
      projectName: `${Config.account.prefix}-${Config.account.keyPrefix}-docker`,
      commands: [
        `export ECR_PASSWORD=$(aws ecr get-login-password --region ${this.region})`,
        `docker login --username AWS --password $ECR_PASSWORD ${ecrRepo.repositoryUri}`,
        `docker build -t ${ecrRepo.repositoryUri}:latest .`,
        `docker push ${ecrRepo.repositoryUri}:latest`,
      ],
      role: dockerBuildRole,  // Assign custom role with ECR permissions
    });

    // Add Docker build as a pre-deployment step
    pipeline.addWave('BuildAndDeployWave', {
      pre: [dockerBuild],
      post: [
        new CodeBuildStep('Deploy', {
          commands: [
            'npm install',
            'npx cdk deploy PipelineStack --require-approval never',
          ],
          rolePolicyStatements: [
            new PolicyStatement({
              actions: ["ssm:GetParameter"],
              resources: [`arn:aws:ssm:${this.region}:${this.account}:parameter/cdk-bootstrap/hnb659fds/version`],
            }),
            new PolicyStatement({  // Allow access to S3 assets bucket for file publishing
              actions: ["s3:GetObject", "s3:PutObject", "s3:ListBucket"],
              resources: [
                `arn:aws:s3:::cdk-hnb659fds-assets-585008043730-eu-west-1`,
                `arn:aws:s3:::cdk-hnb659fds-assets-585008043730-eu-west-1/*`
              ],
            }),
            new PolicyStatement({  // Allow DescribeStacks for CloudFormation
              actions: [
                "cloudformation:*"
              ],
              resources: [`arn:aws:cloudformation:${this.region}:${this.account}:stack/PipelineStack/*`],
            }),
          ],
        }),
      ],
    });
  }
}