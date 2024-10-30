import { Stack, StackProps, SecretValue, RemovalPolicy } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { CodePipeline, CodePipelineSource, CodeBuildStep } from 'aws-cdk-lib/pipelines';
import { Repository } from 'aws-cdk-lib/aws-ecr';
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

    // Define CodePipeline with synthesis step
    const pipeline = new CodePipeline(this, 'Pipeline', {
      pipelineName: `${Config.account.prefix}-${Config.account.keyPrefix}-pipeline`,
      synth: new CodeBuildStep('Synth', {
        input: CodePipelineSource.gitHub(`${Config.github.repoOwner}/${Config.github.repoName}`, 'master', {
          authentication: SecretValue.secretsManager('GITHUB_TOKEN'),
        }),
        commands: [
          'npm install',
          'npm install aws-cdk-lib @types/node ts-node typescript --save-dev',  // Install critical packages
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
        "ecr:GetAuthorizationToken",
        "ecr:BatchCheckLayerAvailability",
        "ecr:PutImage",
        "ecr:CompleteLayerUpload",
        "ecr:ListImages"
      ],
      resources: [`${ecrRepo.repositoryArn}`, `${ecrRepo.repositoryArn}/*`],
    }));

    // Define Docker build step with the custom role
    const dockerBuild = new CodeBuildStep('DockerBuild', {
      projectName: `${Config.account.prefix}-${Config.account.keyPrefix}-docker`,
      commands: [
        `$(aws ecr get-login-password --region ${this.region}) | docker login --username AWS --password-stdin ${ecrRepo.repositoryUri}`,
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
            'npm install aws-cdk-lib @types/node ts-node typescript --save-dev',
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
                "cloudformation:DescribeStacks",
                "cloudformation:CreateStack",
                "cloudformation:UpdateStack",
                "cloudformation:DeleteStack"
              ],
              resources: [`arn:aws:cloudformation:${this.region}:${this.account}:stack/PipelineStack/*`],
            }),
          ],
        }),
      ],
    });
  }
}