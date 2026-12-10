#!/bin/sh
last=""
while :; do
  text=$(xclip -o -selection clipboard 2>/dev/null || true)
  case "$text" in
    ping*)
      if [ "$text" != "$last" ]; then
        last="$text"
        printf 'pong%s' "${text#ping}" | xclip -i -selection clipboard
      fi
      ;;
  esac
  sleep 0.5
done
