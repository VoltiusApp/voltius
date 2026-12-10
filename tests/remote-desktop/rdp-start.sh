#!/bin/sh
set -e
echo "voltius:${RDP_PASSWORD:?}" | chpasswd
mkdir -p /var/run/xrdp
rm -f /var/run/xrdp/*.pid
xrdp-sesman
exec xrdp --nodaemon
