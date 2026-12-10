#!/bin/sh
set -e
printf '%s\n' "${VNC_PASSWORD:?}" | vncpasswd -f > /tmp/vncpasswd
Xvnc :0 -geometry 1280x800 -depth 24 -rfbport 5900 -SecurityTypes VncAuth -PasswordFile /tmp/vncpasswd -AlwaysShared &
sleep 2
DISPLAY=:0 xterm -geometry 120x45+0+0 -e /usr/local/bin/screen-loop.sh &
wait
