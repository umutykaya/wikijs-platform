# Pull the image locally
docker pull amazon/amazon-ecs-sample:latest

# Tag the image with your ECR repository URL
docker tag amazon/amazon-ecs-sample:latest 585008043730.dkr.ecr.eu-west-1.amazonaws.com/wikijs:latest

# Push to ECR
aws ecr get-login-password --region eu-west-1 | docker login --username AWS --password-stdin 585008043730.dkr.ecr.eu-west-1.amazonaws.com
docker push 585008043730.dkr.ecr.eu-west-1.amazonaws.com/wikijs:latest