#!/bin/sh
/usr/local/bin/clip-echo.sh &
exec xterm -geometry 120x45+0+0 -e /usr/local/bin/screen-loop.sh
