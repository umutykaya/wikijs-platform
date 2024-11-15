#!/bin/sh

# Define variables for OS, version, region, and output files
OS_NAME="ECS_OPTIMIZED"  # Options: "Ubuntu", "ECS_OPTIMIZED" or "AmazonLinux"
UBUNTU_VERSION="20.04"
REGION="eu-west-1"
OUTPUT_FILE_LIST="ami_paths.json"
OUTPUT_FILE_LATEST="latest_ami.json"

# Determine SSM parameter path based on OS_NAME
if [ "$OS_NAME" = "Ubuntu" ]; then
    PARAMETER_PATH="/aws/service/canonical/ubuntu"
    PARAMETER_NAME="/aws/service/canonical/ubuntu/server/$UBUNTU_VERSION/stable/current/amd64/hvm/ebs-gp2"
elif [ "$OS_NAME" = "AmazonLinux" ]; then
    PARAMETER_PATH="/aws/service/ami-amazon-linux-latest"
    PARAMETER_NAME="/aws/service/ami-amazon-linux-latest/amzn2-ami-hvm-x86_64-gp2"
elif [ "$OS_NAME" = "ECS_OPTIMIZED" ]; then
    PARAMETER_PATH="/aws/service/ecs/optimized-ami"
    PARAMETER_NAME="/aws/service/ecs/optimized-ami/amazon-linux-2/recommended"
else
    echo "Invalid OS_NAME. Please select 'Ubuntu' or 'AmazonLinux'."
    exit 1
fi

# Debug: print selected paths
echo "Using PARAMETER_PATH: $PARAMETER_PATH"
echo "Using PARAMETER_NAME: $PARAMETER_NAME"

# List all AMI paths available for the selected OS in the specified region and save to OUTPUT_FILE_LIST
aws ssm get-parameters-by-path --path "$PARAMETER_PATH" --region "$REGION" --output json > "$OUTPUT_FILE_LIST"
if [ $? -ne 0 ]; then
    echo "Failed to retrieve AMI paths. Please check permissions and SSM path."
    exit 1
fi

# Check if OUTPUT_FILE_LIST is empty and warn if so
if [ ! -s "$OUTPUT_FILE_LIST" ]; then
    echo "Warning: No AMI paths found for the specified OS and region."
fi

# Fetch the latest AMI ID for the specified OS in the specified region and save to OUTPUT_FILE_LATEST
aws ssm get-parameters --names "$PARAMETER_NAME" --region "$REGION" --query 'Parameters[0]' --output json > "$OUTPUT_FILE_LATEST"
if [ $? -ne 0 ]; then
    echo "Failed to retrieve the latest AMI. Please check permissions and parameter name."
    exit 1
fi

# Check if OUTPUT_FILE_LATEST is empty and warn if so
if [ ! -s "$OUTPUT_FILE_LATEST" ]; then
    echo "Warning: No latest AMI found for the specified OS and version."
fi

echo "Results saved to $OUTPUT_FILE_LIST and $OUTPUT_FILE_LATEST in region $REGION for $OS_NAME"
