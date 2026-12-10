use remote_desktop_spike::{env, tls_fetch, Stats};

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let mut stats = Stats::default();
    let result = tls_fetch(&env("BASELINE_HOST", "github.com"), stats.rx.clone()).await;
    stats.connected();
    std::process::exit(stats.finish("baseline", &[], result));
}
