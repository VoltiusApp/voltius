#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
docker build -q -t voltius-vnc -f vnc.Dockerfile .
docker build -q -t voltius-rdp -f rdp.Dockerfile .
VNC_PASSWORD=$(openssl rand -hex 4)
RDP_PASSWORD=$(openssl rand -hex 12)
echo "::add-mask::$VNC_PASSWORD"
echo "::add-mask::$RDP_PASSWORD"
echo "VOLTIUS_VNC_TEST_PASSWORD=$VNC_PASSWORD" >> "$GITHUB_ENV"
echo "VOLTIUS_RDP_TEST_PASSWORD=$RDP_PASSWORD" >> "$GITHUB_ENV"
docker run -d --name vnc -e VNC_PASSWORD="$VNC_PASSWORD" -p 5900:5900 voltius-vnc
docker run -d --name vnc-tls -e VNC_PASSWORD="$VNC_PASSWORD" -e VNC_SECURITY=X509Vnc -p 5901:5900 voltius-vnc
docker run -d --name rdp -e RDP_PASSWORD="$RDP_PASSWORD" -p 3389:3389 --shm-size=256m voltius-rdp
for port in 5900 5901 3389; do
  for _ in $(seq 1 60); do (exec 3<>/dev/tcp/127.0.0.1/$port) 2>/dev/null && break; sleep 1; done
done
sleep 3
docker cp vnc-tls:/tmp/vnc-cert.der "$RUNNER_TEMP/vnc-cert.der"
