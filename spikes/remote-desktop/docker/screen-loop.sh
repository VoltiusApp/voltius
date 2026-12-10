#!/bin/sh
i=0
while :; do
  i=$((i + 1))
  date "+%T.%N tick $i"
  ps -eo pid,pcpu,rss,comm --sort=-pcpu | head -n 4
  sleep 0.1
done
