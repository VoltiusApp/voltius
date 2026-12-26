#!/bin/sh
docker logs vnc 2>&1 | tail -n 40
docker logs vnc-tls 2>&1 | tail -n 40
docker logs rdp 2>&1 | tail -n 40
docker exec rdp sh -c 'tail -n 60 /var/log/xrdp.log /var/log/xrdp-sesman.log' || true
