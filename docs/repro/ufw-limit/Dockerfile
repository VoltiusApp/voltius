FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979

RUN apt-get update && apt-get install -y --no-install-recommends \
      openssh-server iptables && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /run/sshd \
 && useradd -m -s /bin/bash tester \
 && echo 'tester:tester' | chpasswd

COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
