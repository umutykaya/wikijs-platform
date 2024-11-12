# Makefile for CDK Project

# Variables
CDK = cdk
ENV = dev                     # Environment (can be dev, staging, prod)
OUTPUT_DIR = cdk.out          # Output directory for synthesized templates
CONFIG_FILE=config.json
KEY_NAME=$(shell jq -r '.ec2.keyName' $(CONFIG_FILE))
REGION=$(shell jq -r '.account.region' $(CONFIG_FILE))
DOMAIN_NAME=$(shell jq -r '.certificate.domainName' $(CONFIG_FILE))
CERTIFICATE_ARN_FILE=certificate_arn.txt

KEY_FILE=$(KEY_NAME).pem
SSH_DIR=~/.ssh

.PHONY: all install build synth deploy destroy clean create-key delete-key create-certificate delete-certificate

# Default target: runs install, build, and deploy
all: install build deploy

# Install dependencies
install:
	@echo "Installing dependencies..."
	npm install
	@echo "Installing @types/node as a dev dependency..."
	npm install --save-dev @types/node

# Build the CDK app (assuming TypeScript)
build:
	@echo "Building the CDK project..."
	npm run build

# Synth the CloudFormation templates
synth: build
	@echo "Synthesizing CloudFormation templates with no approval required..."
	$(CDK) synth --require-approval never --all --output $(OUTPUT_DIR)

# Deploy all stacks with no approval required
deploy: synth
	@echo "Deploying all stacks with no approval required..."
	$(CDK) deploy --require-approval never --all

# Destroy all stacks with no approval required (use with caution)
destroy:
	@echo "Destroying all stacks with no approval required..."
	$(CDK) destroy --force --all

# Clean cache and dependency files
clean:
	@echo "Cleaning up cache and dependency files..."
	rm -rf $(OUTPUT_DIR) node_modules package-lock.json cdk.context.json
	@echo "Cleanup complete."

create-key:
	@echo "Using Key Name: $(KEY_NAME) and Region: $(REGION)"
	@if [ "$(KEY_NAME)" = "null" ] || [ "$(REGION)" = "null" ]; then \
		echo "Error: Key Name or Region is missing in config.json."; \
		exit 1; \
	fi
	@echo "Creating EC2 key pair..."
	aws ec2 create-key-pair --key-name $(KEY_NAME) --region $(REGION) --query 'KeyMaterial' --output text > $(KEY_FILE)
	@chmod 400 $(KEY_FILE)
	@echo "Moving key to $(SSH_DIR) directory..."
	@mkdir -p $(SSH_DIR) && mv $(KEY_FILE) $(SSH_DIR)/
	@echo "Key pair $(KEY_NAME) created and moved to $(SSH_DIR)/$(KEY_FILE)"

delete-key:
	@echo "Deleting EC2 key pair..."
	aws ec2 delete-key-pair --key-name $(KEY_NAME) --region $(REGION)
	@rm -f $(SSH_DIR)/$(KEY_FILE)
	@echo "Key pair $(KEY_NAME) deleted and local file removed from $(SSH_DIR)"

create-certificate:
	@echo "Requesting a wildcard certificate for *.$(DOMAIN_NAME) in region $(REGION)"
	@if [ "$(DOMAIN_NAME)" = "null" ] || [ "$(REGION)" = "null" ]; then \
		echo "Error: Domain Name or Region is missing in config.json."; \
		exit 1; \
	fi
	aws acm request-certificate \
		--domain-name "*.$(DOMAIN_NAME)" \
		--validation-method DNS \
		--region $(REGION) \
		--query 'CertificateArn' \
		--output text > $(CERTIFICATE_ARN_FILE)
	@echo "Wildcard certificate requested with ARN stored in $(CERTIFICATE_ARN_FILE)"

delete-certificate:
	@echo "Deleting wildcard certificate..."
	@if [ ! -f $(CERTIFICATE_ARN_FILE) ]; then \
		echo "Error: Certificate ARN file not found."; \
		exit 1; \
	fi
	aws acm delete-certificate --certificate-arn $$(cat $(CERTIFICATE_ARN_FILE)) --region $(REGION)
	@rm -f $(CERTIFICATE_ARN_FILE)
	@echo "Wildcard certificate deleted and ARN file removed."