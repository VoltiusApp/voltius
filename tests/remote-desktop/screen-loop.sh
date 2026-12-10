#!/bin/sh
i=0
while :; do
  i=$((i + 1))
  date "+%T.%N tick $i"
  sleep 0.1
done
