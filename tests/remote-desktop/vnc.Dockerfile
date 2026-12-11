FROM debian:bookworm-slim
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      openssl tigervnc-standalone-server tigervnc-tools xterm xfonts-base \
 && rm -rf /var/lib/apt/lists/*
COPY screen-loop.sh xterms.sh vnc-start.sh /usr/local/bin/
EXPOSE 5900
CMD ["/usr/local/bin/vnc-start.sh"]
