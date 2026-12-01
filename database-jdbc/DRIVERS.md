# Database driver distribution

The desktop database package ships the worker and separate upstream JARs in `database/drivers`. Each JAR retains its upstream notices. Release builds use the versions in `database-jdbc/pom.xml`.

| Component | Source |
| --- | --- |
| PostgreSQL JDBC | https://github.com/pgjdbc/pgjdbc |
| Microsoft JDBC Driver for SQL Server | https://github.com/microsoft/mssql-jdbc |
| MariaDB Connector/J for MariaDB and MySQL | https://github.com/mariadb-corporation/mariadb-connector-j |
| Gson | https://github.com/google/gson |

The corresponding MariaDB Connector/J source archive is in `database/sources`. The Java runtime includes its module notices under `database/runtime/legal`. The runtime's `release` file identifies the JDK used by the build. CI builds use Eclipse Temurin, whose JDK 21 source and build scripts are available from https://github.com/adoptium/jdk21u and https://github.com/adoptium/temurin-build.
