#!/bin/sh
set -e
printf '%s\n' "${VNC_PASSWORD:?}" | vncpasswd -f > /tmp/vncpasswd
security="${VNC_SECURITY:-VncAuth}"
set -- -SecurityTypes "$security"
case "$security" in
  *X509*)
    openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=127.0.0.1 \
      -addext subjectAltName=IP:127.0.0.1 -keyout /tmp/vnc-key.pem -out /tmp/vnc-cert.pem 2>/dev/null
    openssl x509 -in /tmp/vnc-cert.pem -outform der -out /tmp/vnc-cert.der
    set -- "$@" -X509Cert /tmp/vnc-cert.pem -X509Key /tmp/vnc-key.pem
    ;;
esac
Xvnc :0 -geometry 1280x800 -depth 24 -rfbport 5900 "$@" -PasswordFile /tmp/vncpasswd -AlwaysShared &
sleep 2
DISPLAY=:0 xterm -geometry 120x45+0+0 -e /usr/local/bin/screen-loop.sh &
wait
