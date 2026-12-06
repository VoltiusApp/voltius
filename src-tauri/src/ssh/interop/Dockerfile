FROM alpine:3.22
RUN apk add --no-cache openssh-server openssh-keygen dropbear dropbear-convert \
 && adduser -D tester \
 && echo tester:voltius | chpasswd
