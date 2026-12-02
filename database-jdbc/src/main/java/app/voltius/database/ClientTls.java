package app.voltius.database;

import app.voltius.database.JdbcWorker.ProfileError;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Socket;
import java.net.URL;
import java.net.URLConnection;
import java.net.URLStreamHandler;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.cert.Certificate;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.Base64;
import javax.net.ssl.KeyManager;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLEngine;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509ExtendedTrustManager;

/** Client certificate material and TLS contexts for the worker's single connection. */
final class ClientTls {
  private ClientTls() {}

  /** Certificate chain and private key in an in-memory PKCS12 store with a one-time password. */
  record Identity(KeyStore store, char[] password) {}

  /** Returns null when neither a client certificate nor a key was supplied. */
  static Identity identity(String certificatePem, String keyPem) throws Exception {
    if (certificatePem.isBlank() && keyPem.isBlank())
      return null;
    if (certificatePem.isBlank() || keyPem.isBlank())
      throw new ProfileError("Select both the client certificate and its private key.");
    if (certificatePem.length() > 131072 || certificatePem.contains("PRIVATE KEY"))
      throw new ProfileError("Select a public PEM client certificate.");
    var certificates = CertificateFactory.getInstance("X.509").generateCertificates(
        new ByteArrayInputStream(certificatePem.getBytes(StandardCharsets.US_ASCII)));
    if (certificates.isEmpty())
      throw new ProfileError("No certificate was found in the client certificate file.");
    PrivateKey key = privateKey(keyPem);
    byte[] random = new byte[24];
    new SecureRandom().nextBytes(random);
    char[] password = Base64.getEncoder().encodeToString(random).toCharArray();
    KeyStore store = KeyStore.getInstance("PKCS12");
    store.load(null, null);
    store.setKeyEntry("client", key, password, certificates.toArray(new Certificate[0]));
    return new Identity(store, password);
  }

  static PrivateKey privateKey(String pem) throws Exception {
    if (pem.contains("ENCRYPTED PRIVATE KEY"))
      throw new ProfileError("The client key is encrypted. Select an unencrypted PKCS#8 key.");
    if (pem.contains("RSA PRIVATE KEY") || pem.contains("EC PRIVATE KEY"))
      throw new ProfileError(
          "Convert the client key to PKCS#8, e.g. openssl pkcs8 -topk8 -nocrypt -in key.pem.");
    String begin = "-----BEGIN PRIVATE KEY-----", end = "-----END PRIVATE KEY-----";
    int from = pem.indexOf(begin), to = pem.indexOf(end);
    if (from < 0 || to < from)
      throw new ProfileError("Select a PKCS#8 PEM private key.");
    PKCS8EncodedKeySpec spec;
    try {
      spec = new PKCS8EncodedKeySpec(
          Base64.getMimeDecoder().decode(pem.substring(from + begin.length(), to)));
    } catch (IllegalArgumentException e) {
      throw new ProfileError("The client key is not valid PEM.");
    }
    for (String algorithm : new String[] {"RSA", "EC", "EdDSA", "RSASSA-PSS", "DSA"}) {
      try {
        return KeyFactory.getInstance(algorithm).generatePrivate(spec);
      } catch (GeneralSecurityException wrongAlgorithm) {
        // PKCS#8 names its algorithm by OID; try the next key type this runtime supports.
      }
    }
    throw new ProfileError("The client key uses an unsupported algorithm.");
  }

  private static final String MEMORY_SCHEME = "voltius-key";
  private static volatile byte[] memoryKeyStore;
  private static boolean memoryUrls;

  /**
   * URL of the identity serialized in memory, for drivers that load a key store by URL
   * (MariaDB keyStore). The private key never touches the disk.
   */
  static synchronized String memoryUrl(Identity identity) throws Exception {
    var bytes = new ByteArrayOutputStream();
    identity.store().store(bytes, identity.password());
    memoryKeyStore = bytes.toByteArray();
    if (!memoryUrls) {
      URL.setURLStreamHandlerFactory(
          protocol -> MEMORY_SCHEME.equals(protocol) ? new MemoryHandler() : null);
      memoryUrls = true;
    }
    return MEMORY_SCHEME + ":client.p12";
  }

  private static final class MemoryHandler extends URLStreamHandler {
    @Override
    protected URLConnection openConnection(URL url) {
      return new URLConnection(url) {
        @Override
        public void connect() {}

        @Override
        public InputStream getInputStream() throws IOException {
          byte[] bytes = memoryKeyStore;
          if (bytes == null)
            throw new IOException("The client key store is unavailable");
          return new ByteArrayInputStream(bytes);
        }
      };
    }
  }

  /**
   * TLS context for pgjdbc. Verified mode trusts `anchors`, or the JVM trust store when null;
   * pgjdbc checks the host name itself for verify-full.
   */
  static SSLContext context(Identity identity, KeyStore anchors, boolean verify)
      throws Exception {
    KeyManager[] keys = null;
    if (identity != null) {
      var factory = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
      factory.init(identity.store(), identity.password());
      keys = factory.getKeyManagers();
    }
    TrustManager[] trust;
    if (verify) {
      var factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
      factory.init(anchors);
      trust = factory.getTrustManagers();
    } else {
      trust = new TrustManager[] {new TrustAll()};
    }
    SSLContext context = SSLContext.getInstance("TLS");
    context.init(keys, trust, null);
    return context;
  }

  /** TLS mode "require": encrypted, but the server certificate is not checked. */
  static final class TrustAll extends X509ExtendedTrustManager {
    @Override
    public void checkClientTrusted(X509Certificate[] chain, String authType) {}

    @Override
    public void checkServerTrusted(X509Certificate[] chain, String authType) {}

    @Override
    public void checkClientTrusted(X509Certificate[] chain, String authType, Socket socket) {}

    @Override
    public void checkServerTrusted(X509Certificate[] chain, String authType, Socket socket) {}

    @Override
    public void checkClientTrusted(X509Certificate[] chain, String authType, SSLEngine engine) {}

    @Override
    public void checkServerTrusted(X509Certificate[] chain, String authType, SSLEngine engine) {}

    @Override
    public X509Certificate[] getAcceptedIssuers() {
      return new X509Certificate[0];
    }
  }
}
