FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      openssl tigervnc-standalone-server tigervnc-tools xterm xfonts-base \
 && rm -rf /var/lib/apt/lists/*
COPY screen-loop.sh xterms.sh vnc-start.sh /usr/local/bin/
EXPOSE 5900
CMD ["/usr/local/bin/vnc-start.sh"]
