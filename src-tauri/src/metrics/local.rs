use super::{DiskInfo, MetricsSnapshot};
use crate::clock::now_ms;
use crate::sysinfo_support::unless_unsupported;
use sysinfo::{Disks, Networks, System};

pub struct LocalMetrics {
    sys: System,
    networks: Option<Networks>,
    disks: Option<Disks>,
    disk_tick: u32,
    last_disks: Vec<DiskInfo>,
}

impl LocalMetrics {
    pub fn new() -> Result<Self, sysinfo::Error> {
        let mut sys = System::new()?;
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        let networks = unless_unsupported(Networks::new_with_refreshed_list())?;
        let disks = unless_unsupported(Disks::new_with_refreshed_list())?;
        let last_disks = collect_disks(disks.as_ref());
        Ok(Self {
            sys,
            networks,
            disks,
            disk_tick: 9,
            last_disks,
        })
    }

    pub fn snapshot(&mut self) -> MetricsSnapshot {
        self.sys.refresh_cpu_usage();
        self.sys.refresh_memory();
        if let Some(networks) = &mut self.networks {
            networks.refresh(false);
        }

        let cpu_percent = self.sys.global_cpu_usage();
        let mem_used_kb = self.sys.used_memory() / 1024;
        let mem_total_kb = self.sys.total_memory() / 1024;

        let (net_rx, net_tx) = self
            .networks
            .iter()
            .flat_map(|networks| networks.iter())
            .fold((0u64, 0u64), |(rx, tx), (_, n)| {
                (rx + n.received(), tx + n.transmitted())
            });

        self.disk_tick += 1;
        let disks = if self.disk_tick >= 10 {
            self.disk_tick = 0;
            if let Some(disks) = &mut self.disks {
                disks.refresh(true);
            }
            self.last_disks = collect_disks(self.disks.as_ref());
            Some(self.last_disks.clone())
        } else {
            None
        };

        MetricsSnapshot {
            ts: now_ms(),
            cpu_percent,
            mem_used_kb,
            mem_total_kb,
            net_rx_bytes_per_sec: net_rx,
            net_tx_bytes_per_sec: net_tx,
            disks,
        }
    }
}

fn collect_disks(disks: Option<&Disks>) -> Vec<DiskInfo> {
    disks
        .into_iter()
        .flat_map(|disks| disks.iter())
        .filter(|d| d.total_space() > 0)
        .map(|d| DiskInfo {
            mount: d.mount_point().to_string_lossy().to_string(),
            used_kb: (d.total_space() - d.available_space()) / 1024,
            total_kb: d.total_space() / 1024,
        })
        .collect()
}
