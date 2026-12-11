#!/bin/sh
xterm -geometry 60x45+620+0 -e sh -c 'read _; while :; do ls -lR /usr; done' &
exec xterm -geometry 100x45+0+0 -e /usr/local/bin/screen-loop.sh
