CONFIG_FILE=config.json
KEY_NAME=$(shell jq -r '.ec2.keyName' $(CONFIG_FILE))
REGION=$(shell jq -r '.account.region' $(CONFIG_FILE))

KEY_FILE=$(KEY_NAME).pem
SSH_DIR=~/.ssh

.PHONY: create-key delete-key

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
