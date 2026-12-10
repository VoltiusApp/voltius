FROM debian:bookworm-slim
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xrdp xorgxrdp xserver-xorg-core xterm xfonts-base procps ssl-cert \
 && rm -rf /var/lib/apt/lists/*
RUN useradd -m -s /bin/sh spike \
 && printf 'allowed_users=anybody\nneeds_root_rights=no\n' > /etc/X11/Xwrapper.config
COPY screen-loop.sh rdp-start.sh /usr/local/bin/
RUN printf '#!/bin/sh\nexec xterm -geometry 120x45+0+0 -e /usr/local/bin/screen-loop.sh\n' > /etc/xrdp/startwm.sh \
 && chmod +x /etc/xrdp/startwm.sh
EXPOSE 3389
CMD ["/usr/local/bin/rdp-start.sh"]
