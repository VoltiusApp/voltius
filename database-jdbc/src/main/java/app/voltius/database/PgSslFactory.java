package app.voltius.database;

import java.security.GeneralSecurityException;
import java.util.Properties;
import javax.net.ssl.SSLContext;
import org.postgresql.ssl.WrappedFactory;

/**
 * pgjdbc socket factory backed by the context JdbcWorker prepared for this process's only
 * connection. The client key stays in memory instead of a file named by sslkey.
 */
public final class PgSslFactory extends WrappedFactory {
  static volatile SSLContext context;

  public PgSslFactory(Properties info) throws GeneralSecurityException {
    SSLContext prepared = context;
    if (prepared == null)
      throw new GeneralSecurityException("The TLS context was not prepared");
    factory = prepared.getSocketFactory();
  }
}
