# shellcheck shell=sh
set -eu
mkdir -p /k /home/tester/.ssh
cd /k
ssh-keygen -q -t "$HOST_KEY" -N '' -f host
ssh-keygen -q -t "$USER_KEY" -N '' -C tester -f user
if [ "$AUTH" = certificate ]; then
  ssh-keygen -q -t "$USER_KEY" -N '' -f ca
  ssh-keygen -q -s ca -I voltius -n tester -V -5m:+1h user.pub
  echo 'TrustedUserCAKeys /k/ca.pub' >> sshd_config
else
  cp user.pub /home/tester/.ssh/authorized_keys
fi
chown -R tester:tester /home/tester/.ssh
chmod -R go-rwx /home/tester/.ssh
case "$DAEMON" in
openssh)
  printf 'HostKey /k/host\nLogLevel VERBOSE\n%s\n' "$SSHD_CONFIG" >> sshd_config
  exec /usr/sbin/sshd -D -e -f /k/sshd_config
  ;;
dropbear)
  dropbearconvert openssh dropbear host host.dropbear
  exec dropbear -F -E -p 22 -r /k/host.dropbear
  ;;
esac
echo "unknown DAEMON=$DAEMON" >&2
exit 1
