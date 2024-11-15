#!/bin/sh

# System Update and Basic Setup
sudo yum update -y
sudo yum install -y jq git

sudo mkdir -p /usr/local/lib/docker/cli-plugins
sudo curl -SL https://github.com/docker/compose/releases/download/v2.29.6/docker-compose-linux-x86_64 -o /usr/local/lib/docker/cli-plugins/docker-compose
sudo chmod +x /usr/local/lib/docker/cli-plugins/docker-compose

cd /home/ec2-user && git clone https://github.com/umutykaya/platform