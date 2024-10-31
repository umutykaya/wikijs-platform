#!/bin/sh
sudo mkdir -p /mnt/efs
sudo mount -t nfs4 -o nfsvers=4.1 fs-0eabe37d8cfa9cc08.efs.eu-west-1.amazonaws.com:/ /mnt/efs
