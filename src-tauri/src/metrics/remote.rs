use tokio::time::{Duration, Instant};

use super::{DiskInfo, MetricsSnapshot};
use crate::clock::now_ms;
use crate::ssh::exec::sh_c;
use crate::ssh::session::Machine;

const SAMPLE_SCRIPT: &str = include_str!("sample.sh");

pub struct RemoteMetricsState {
    prev_cpu_idle: u64,
    prev_cpu_total: u64,
    prev_net_rx: u64,
    prev_net_tx: u64,
    prev_at: Option<Instant>,
}

impl RemoteMetricsState {
    pub fn new() -> Self {
        Self {
            prev_cpu_idle: 0,
            prev_cpu_total: 0,
            prev_net_rx: 0,
            prev_net_tx: 0,
            prev_at: None,
        }
    }

    pub async fn snapshot(&mut self, machine: &Machine) -> Result<MetricsSnapshot, String> {
        let text = machine
            .stdout(&sh_c(SAMPLE_SCRIPT, &[]), Duration::from_secs(3))
            .await?;
        let now = Instant::now();
        let elapsed = self
            .prev_at
            .replace(now)
            .map_or(Duration::from_secs(1), |at| now - at);
        self.parse(&text, elapsed)
    }

    fn parse(&mut self, text: &str, elapsed: Duration) -> Result<MetricsSnapshot, String> {
        let elapsed_ms = elapsed.as_millis().max(1) as u64;
        let per_sec = |delta: u64| delta.saturating_mul(1000) / elapsed_ms;
        let mut cpu_percent = 0.0f32;
        let mut mem_total_kb = 0u64;
        let mut mem_avail_kb = 0u64;
        let mut net_rx_per_sec = 0u64;
        let mut net_tx_per_sec = 0u64;

        for line in text.lines() {
            let line = line.trim();

            if line.starts_with("cpu") && line.chars().nth(3) == Some(' ') {
                let parts: Vec<u64> = line
                    .split_whitespace()
                    .skip(1)
                    .filter_map(|s| s.parse().ok())
                    .collect();
                if parts.len() >= 5 {
                    let idle = parts[3].saturating_add(*parts.get(4).unwrap_or(&0));
                    let total: u64 = parts.iter().sum();
                    let dt = total.saturating_sub(self.prev_cpu_total);
                    let di = idle.saturating_sub(self.prev_cpu_idle);
                    if dt > 0 {
                        cpu_percent = ((dt - di) as f32 / dt as f32 * 100.0).clamp(0.0, 100.0);
                    }
                    self.prev_cpu_total = total;
                    self.prev_cpu_idle = idle;
                }
            } else if line.starts_with("MemTotal:") {
                mem_total_kb = line
                    .split_whitespace()
                    .nth(1)
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(0);
            } else if line.starts_with("MemAvailable:") {
                mem_avail_kb = line
                    .split_whitespace()
                    .nth(1)
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(0);
            } else if line.starts_with("NET ") {
                let parts: Vec<u64> = line
                    .split_whitespace()
                    .skip(1)
                    .filter_map(|s| s.parse().ok())
                    .collect();
                if parts.len() >= 2 {
                    net_rx_per_sec = per_sec(parts[0].saturating_sub(self.prev_net_rx));
                    net_tx_per_sec = per_sec(parts[1].saturating_sub(self.prev_net_tx));
                    self.prev_net_rx = parts[0];
                    self.prev_net_tx = parts[1];
                }
            }
        }

        let mem_used_kb = mem_total_kb.saturating_sub(mem_avail_kb);

        let disks: Vec<DiskInfo> = text
            .lines()
            .filter_map(|line| {
                let mut parts = line.trim().strip_prefix("DISK ")?.splitn(3, ' ');
                Some(DiskInfo {
                    total_kb: parts.next()?.parse().ok()?,
                    used_kb: parts.next()?.parse().ok()?,
                    mount: parts.next()?.to_string(),
                })
            })
            .collect();

        Ok(MetricsSnapshot {
            ts: now_ms(),
            cpu_percent,
            mem_used_kb,
            mem_total_kb,
            net_rx_bytes_per_sec: net_rx_per_sec,
            net_tx_bytes_per_sec: net_tx_per_sec,
            disks: Some(disks),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_sample_carries_the_root_disk() {
        let mut state = RemoteMetricsState::new();
        let text = "cpu  10 0 10 80 0 0 0 0\nNET 100 200\nDISK 1000 250 /\n";
        for _ in 0..2 {
            let disks = state
                .parse(text, Duration::from_secs(1))
                .unwrap()
                .disks
                .unwrap();
            assert_eq!(disks.len(), 1);
            assert_eq!(
                (disks[0].mount.as_str(), disks[0].used_kb, disks[0].total_kb),
                ("/", 250, 1000)
            );
        }
    }

    #[test]
    fn a_large_pool_and_a_mount_with_spaces_are_kept_whole() {
        let text = "DISK 1000 250 /\nDISK 31138512896 21474836480 /tank\nDISK 500 5 /mnt/my disk\n";
        let disks: Vec<_> = RemoteMetricsState::new()
            .parse(text, Duration::from_secs(1))
            .unwrap()
            .disks
            .unwrap()
            .into_iter()
            .map(|d| (d.mount, d.used_kb, d.total_kb))
            .collect();
        assert_eq!(
            disks,
            [
                ("/".to_string(), 250, 1000),
                ("/tank".to_string(), 21474836480, 31138512896),
                ("/mnt/my disk".to_string(), 5, 500),
            ]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_boot_pool_is_left_out_like_any_other_boot_disk() {
        let pools = "bpool\\t1024\\t1024\\t/boot\\ntank\\t2048\\t2048\\t/tank\\nbackup\\t0\\t1024\\tnone\\n";
        let script = format!("zfs() {{ printf '{pools}'; }}\n{SAMPLE_SCRIPT}");
        let out = std::process::Command::new("sh")
            .args(["-c", &script])
            .output()
            .unwrap();
        let text = String::from_utf8(out.stdout).unwrap();
        let disks: Vec<_> = text.lines().filter(|l| l.starts_with("DISK ")).collect();
        assert!(disks.contains(&"DISK 4 2 /tank"), "{disks:?}");
        assert!(disks.contains(&"DISK 1 0 backup"), "{disks:?}");
        assert!(disks.iter().any(|l| l.ends_with(" /")), "{disks:?}");
        assert!(!disks.contains(&"DISK 2 1 /boot"), "{disks:?}");
    }

    #[test]
    fn net_rates_scale_to_the_time_between_samples() {
        let mut state = RemoteMetricsState::new();
        state
            .parse("NET 1000 2000\n", Duration::from_secs(1))
            .unwrap();
        let snap = state
            .parse("NET 1100 2400\n", Duration::from_millis(250))
            .unwrap();
        assert_eq!(
            (snap.net_rx_bytes_per_sec, snap.net_tx_bytes_per_sec),
            (400, 1600)
        );
    }
}
