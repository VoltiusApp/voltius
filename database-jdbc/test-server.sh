#!/usr/bin/env bash
# Each invocation owns one throwaway container. The only published port is loopback.
set -euo pipefail
engine=${1:?expected a database engine}
work=$(mktemp -d "$HOME/voltius-test.XXXXXXXX")
container="voltius-db-test-$(basename "$work" | tr '[:upper:]' '[:lower:]')"
cleanup() {
  if [[ -n ${plain_container:-} ]]; then docker rm -f "$plain_container" >/dev/null 2>&1 || true; fi
  if [[ -f "$work/sshd.pid" ]]; then sudo kill "$(cat "$work/sshd.pid")" 2>/dev/null || true; fi
  if [[ -n ${ssh_client_pid:-} ]]; then kill "$ssh_client_pid" 2>/dev/null || true; fi
  docker rm -f "$container" >/dev/null 2>&1 || true
  # This is the private directory allocated by mktemp above.
  rm -rf -- "$work"
}
trap cleanup EXIT
export DB_PASSWORD="T3st_$(openssl rand -hex 16)"
openssl req -x509 -nodes -newkey rsa:2048 -days 1 -subj '/CN=Voltius test CA' -keyout "$work/ca.key" -out "$work/ca.crt" >/dev/null 2>&1
openssl req -nodes -newkey rsa:2048 -subj '/CN=localhost' -keyout "$work/server.key" -out "$work/server.csr" >/dev/null 2>&1
printf 'subjectAltName=DNS:localhost,DNS:db.voltius.test\nextendedKeyUsage=serverAuth\n' > "$work/extensions"
openssl x509 -req -days 1 -in "$work/server.csr" -CA "$work/ca.crt" -CAkey "$work/ca.key" -CAcreateserial -out "$work/server.crt" -extfile "$work/extensions" >/dev/null 2>&1
keytool -importcert -noprompt -storepass changeit -alias fixture -file "$work/ca.crt" -keystore "$work/trust.p12"
mkdir "$work/tls"; cp "$work"/{ca.crt,server.crt,server.key} "$work/tls/"
export DB_NAME=voltius
case "$engine" in
  postgresql)
    export DB_USER=postgres; port=5432
    image=postgres:17; owner=$(docker run --rm "$image" id -u postgres)
    args=(-e "POSTGRES_PASSWORD=$DB_PASSWORD" -e "POSTGRES_DB=$DB_NAME")
    start=(-c ssl=on -c ssl_cert_file=/tls/server.crt -c ssl_key_file=/tls/server.key);;
  mariadb|mysql)
    export DB_USER=voltius; port=3306
    if [[ $engine == mariadb ]]; then image=mariadb:11.4; else image=mysql:8.4; fi
    owner=$(docker run --rm "$image" id -u mysql)
    args=(-e "MYSQL_ROOT_PASSWORD=$DB_PASSWORD" -e "MYSQL_USER=$DB_USER" -e "MYSQL_PASSWORD=$DB_PASSWORD" -e "MYSQL_DATABASE=$DB_NAME")
    start=(--ssl-ca=/tls/ca.crt --ssl-cert=/tls/server.crt --ssl-key=/tls/server.key --require_secure_transport=OFF);;
  sqlserver)
    export DB_USER=sa DB_NAME=master; port=1433; image=mcr.microsoft.com/mssql/server:2022-latest; owner=10001
    printf '[network]\ntlscert=/tls/server.crt\ntlskey=/tls/server.key\nforceencryption=0\n' > "$work/mssql.conf"
    args=(-e ACCEPT_EULA=Y -e MSSQL_PID=Developer -e "MSSQL_SA_PASSWORD=$DB_PASSWORD" -v "$work/mssql.conf:/var/opt/mssql/mssql.conf:ro"); start=();;
  *) exit 2;;
esac
sudo chown "$owner" "$work/tls/server.key"; sudo chmod 600 "$work/tls/server.key"
docker run -d --name "$container" -p "127.0.0.1::$port" -v "$work/tls:/tls:ro" "${args[@]}" "$image" "${start[@]}" >/dev/null
DB_PORT=$(docker port "$container" "$port/tcp" | awk -F: 'NR==1 {print $NF}'); export DB_PORT
class=app.voltius.database.DriverCheck
classpath="database-jdbc/target/test-classes:database-jdbc/target/classes:database-jdbc/target/drivers/*"
java_test=(java "-Djavax.net.ssl.trustStore=$work/trust.p12" -Djavax.net.ssl.trustStorePassword=changeit -cp "$classpath" "$class")
for attempt in $(seq 1 36); do
  if "${java_test[@]}" "$engine" >"$work/check.log" 2>&1; then break; fi
  if [[ $attempt == 36 ]]; then cat "$work/check.log"; exit 1; fi
  sleep 3
done
cat "$work/check.log"
java -cp "$classpath" "$class" "$engine" reject
java -cp "$classpath" "$class" "$engine" messages
# TLS mode "require" encrypts without trusting the certificate (no test CA in this JVM).
java -cp "$classpath" "$class" "$engine" require
"${java_test[@]}" "$engine" readonly
DB_TEST_CA="$work/ca.crt" node database-jdbc/check-workbench.mjs "$engine"
# Exercise the forwarded route through a per-job SSH daemon with a pinned host key.
if [[ ! -x /usr/sbin/sshd ]]; then sudo apt-get -qq update && sudo apt-get -qq install openssh-server; fi
free_port() { python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()'; }
ssh_port=$(free_port)
ssh-keygen -q -t ed25519 -N '' -f "$work/host_key"
ssh-keygen -q -t ed25519 -N '' -f "$work/client_key"
cat > "$work/sshd.conf" <<EOF
ListenAddress 127.0.0.1
Port $ssh_port
HostKey $work/host_key
PidFile $work/sshd.pid
AuthorizedKeysFile $work/client_key.pub
AllowUsers $(id -un)
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM yes
AllowTcpForwarding local
PermitOpen 127.0.0.1:$DB_PORT
PermitTTY no
EOF
sudo install -d -m 755 /run/sshd
sudo /usr/sbin/sshd -E "$work/sshd.log" -f "$work/sshd.conf"
forward_port=$(free_port)
printf '[127.0.0.1]:%s %s\n' "$ssh_port" "$(cat "$work/host_key.pub")" > "$work/known_hosts"
ssh -F /dev/null -N -o BatchMode=yes -o ExitOnForwardFailure=yes -o IdentitiesOnly=yes \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$work/known_hosts" -i "$work/client_key" \
  -p "$ssh_port" -L "127.0.0.1:$forward_port:127.0.0.1:$DB_PORT" 127.0.0.1 &
ssh_client_pid=$!
for _ in $(seq 1 50); do
  if ! kill -0 "$ssh_client_pid" 2>/dev/null; then sudo cat "$work/sshd.log"; exit 1; fi
  if (echo >/dev/tcp/127.0.0.1/"$forward_port") 2>/dev/null; then break; fi
  sleep .1
done
DB_PORT=$forward_port "${java_test[@]}" "$engine" ok db.voltius.test
DB_PORT=$forward_port "${java_test[@]}" "$engine" reject wrong.voltius.test
DB_PORT=$forward_port "${java_test[@]}" "$engine" ok 127.0.0.1 db.voltius.test
DB_PORT=$forward_port "${java_test[@]}" "$engine" reject 127.0.0.1 wrong.voltius.test
# Check the driver's explicit plaintext mode on both routes, including the actual
# encryption status reported for the session by the database server.
java -cp "$classpath" "$class" "$engine" plain
DB_PORT=$forward_port java -cp "$classpath" "$class" "$engine" plain 127.0.0.1
if [[ $engine == postgresql ]]; then
  plain_container="${container}-plain"
  docker run -d --name "$plain_container" -p "127.0.0.1::5432" "${args[@]}" "$image" -c ssl=off >/dev/null
  DB_PORT=$(docker port "$plain_container" 5432/tcp | awk -F: 'NR==1 {print $NF}')
  for attempt in $(seq 1 36); do
    if java -cp "$classpath" "$class" "$engine" plain >"$work/plain.log" 2>&1; then break; fi
    if [[ $attempt == 36 ]]; then cat "$work/plain.log"; exit 1; fi
    sleep 2
  done
  "${java_test[@]}" "$engine" reject
fi
