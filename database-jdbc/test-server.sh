#!/usr/bin/env bash
# Each invocation owns one throwaway container. The only published port is loopback.
set -euo pipefail
engine=${1:?expected a database engine}
work=$(mktemp -d)
container="voltius-db-test-$(basename "$work" | tr '[:upper:]' '[:lower:]')"
cleanup() {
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
    start=(--ssl-ca=/tls/ca.crt --ssl-cert=/tls/server.crt --ssl-key=/tls/server.key --require_secure_transport=ON);;
  sqlserver)
    export DB_USER=sa DB_NAME=master; port=1433; image=mcr.microsoft.com/mssql/server:2022-latest; owner=10001
    printf '[network]\ntlscert=/tls/server.crt\ntlskey=/tls/server.key\nforceencryption=1\n' > "$work/mssql.conf"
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
# Validate both the forwarded DNS name and rejection of the wrong certificate name.
"${java_test[@]}" "$engine" ok db.voltius.test
"${java_test[@]}" "$engine" reject wrong.voltius.test
java -cp "$classpath" "$class" "$engine" reject
DB_TEST_TRUST="$work/trust.p12" node database-jdbc/check-workbench.mjs "$engine"
