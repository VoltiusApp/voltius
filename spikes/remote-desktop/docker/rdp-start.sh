#!/bin/sh
set -e
echo "spike:${RDP_PASSWORD:?}" | chpasswd
mkdir -p /var/run/xrdp
rm -f /var/run/xrdp/*.pid
xrdp-sesman
exec xrdp --nodaemon
