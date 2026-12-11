FROM debian:bookworm-slim
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xrdp xorgxrdp xserver-xorg-core xterm xfonts-base xclip procps ssl-cert \
 && rm -rf /var/lib/apt/lists/*
RUN useradd -m -s /bin/sh voltius \
 && printf 'allowed_users=anybody\nneeds_root_rights=no\n' > /etc/X11/Xwrapper.config
COPY screen-loop.sh xterms.sh clip-echo.sh rdp-start.sh /usr/local/bin/
COPY rdp-session.sh /etc/xrdp/startwm.sh
EXPOSE 3389
CMD ["/usr/local/bin/rdp-start.sh"]
