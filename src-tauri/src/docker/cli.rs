//! Backend-agnostic parsing of the Docker CLI's `--format '{{json .}}'` rows.
//!
//! Both the local (WSL/CLI exec) and remote (SSH exec) backends run the same
//! `docker ps/images/volume ls/network ls` commands and get back the same JSON
//! row shapes. Only the *transport* differs; the parsing lives here once so the
//! two backends can't drift. Podman's rows (`Id`, list `Names`/`Ports`, numeric
//! `Size`, lowercase network keys) read into the same types.

use super::types::{DockerContainer, DockerImage, DockerNetwork, DockerVolume, PortMapping};
use serde::{Deserialize, Deserializer};

/// The `--format` template that yields one JSON object per row.
pub const JSON_LINE_FORMAT: &str = "{{json .}}";

/// Go writes an empty slice as `null`; `#[serde(default)]` only covers a missing key.
pub(crate) fn null_as_default<'de, D, T>(d: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de> + Default,
{
    Ok(Option::<T>::deserialize(d)?.unwrap_or_default())
}

/// Docker writes a comma-separated string, Podman a list.
#[derive(Deserialize)]
#[serde(untagged)]
enum TextOrList {
    Text(String),
    List(Vec<String>),
}

impl Default for TextOrList {
    fn default() -> Self {
        Self::Text(String::new())
    }
}

impl TextOrList {
    fn items(self) -> Vec<String> {
        match self {
            Self::Text(text) => text
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect(),
            Self::List(list) => list,
        }
    }
}

/// One of Podman's port bindings in `ps --format json`.
#[derive(Deserialize)]
struct PodmanPort {
    #[serde(default)]
    host_port: Option<u16>,
    container_port: u16,
    #[serde(default)]
    range: Option<u16>,
    #[serde(default, deserialize_with = "null_as_default")]
    protocol: String,
}

/// Docker's `0.0.0.0:8080->80/tcp, …` text, or Podman's binding objects.
#[derive(Deserialize)]
#[serde(untagged)]
enum CliPorts {
    Text(String),
    Podman(Vec<PodmanPort>),
}

impl Default for CliPorts {
    fn default() -> Self {
        Self::Text(String::new())
    }
}

impl CliPorts {
    fn mappings(self) -> Vec<PortMapping> {
        match self {
            Self::Text(text) => parse_ports(&text),
            Self::Podman(ports) => ports
                .into_iter()
                .flat_map(|p| {
                    let protocol = if p.protocol.is_empty() {
                        "tcp".to_string()
                    } else {
                        p.protocol
                    };
                    (0..p.range.unwrap_or(1).max(1)).map(move |i| PortMapping {
                        host_ip: None,
                        host_port: p.host_port.filter(|&h| h != 0).map(|h| h.saturating_add(i)),
                        container_port: p.container_port.saturating_add(i),
                        protocol: protocol.clone(),
                    })
                })
                .collect(),
        }
    }
}

#[derive(Deserialize)]
pub struct CliContainer {
    #[serde(
        rename = "ID",
        alias = "Id",
        default,
        deserialize_with = "null_as_default"
    )]
    id: String,
    #[serde(rename = "Names", default, deserialize_with = "null_as_default")]
    names: TextOrList,
    #[serde(rename = "Image", default, deserialize_with = "null_as_default")]
    image: String,
    #[serde(rename = "Status", default, deserialize_with = "null_as_default")]
    status: String,
    #[serde(rename = "State", default, deserialize_with = "null_as_default")]
    state: String,
    #[serde(rename = "Ports", default, deserialize_with = "null_as_default")]
    ports: CliPorts,
}

pub trait CliRow: serde::de::DeserializeOwned {
    type Domain;
    fn into_domain(self) -> Self::Domain;
}

/// One `--format '{{json .}}'` row per line; a row that does not parse is skipped.
pub fn parse_lines<T: CliRow>(output: &str) -> Vec<T::Domain> {
    output
        .lines()
        .filter_map(|line| serde_json::from_str::<T>(line.trim()).ok())
        .map(T::into_domain)
        .collect()
}

impl CliRow for CliContainer {
    type Domain = DockerContainer;

    fn into_domain(self) -> DockerContainer {
        let status = if self.status.is_empty() {
            self.state.clone()
        } else {
            self.status
        };
        DockerContainer {
            id: self.id,
            names: self.names.items(),
            image: self.image,
            status,
            state: self.state,
            ports: self.ports.mappings(),
            created: 0,
        }
    }
}

/// Docker writes `142MB`, Podman a byte count.
#[derive(Deserialize)]
#[serde(untagged)]
enum CliSize {
    Text(String),
    Bytes(i64),
}

impl Default for CliSize {
    fn default() -> Self {
        Self::Bytes(0)
    }
}

#[derive(Deserialize)]
pub struct CliImage {
    #[serde(
        rename = "ID",
        alias = "Id",
        default,
        deserialize_with = "null_as_default"
    )]
    id: String,
    #[serde(
        rename = "Repository",
        alias = "repository",
        default,
        deserialize_with = "null_as_default"
    )]
    repository: String,
    #[serde(
        rename = "Tag",
        alias = "tag",
        default,
        deserialize_with = "null_as_default"
    )]
    tag: String,
    #[serde(rename = "Size", default, deserialize_with = "null_as_default")]
    size: CliSize,
}

impl CliRow for CliImage {
    type Domain = DockerImage;

    fn into_domain(self) -> DockerImage {
        let repo_tag = if self.tag.is_empty() || self.tag == "<none>" {
            self.repository.clone()
        } else {
            format!("{}:{}", self.repository, self.tag)
        };
        DockerImage {
            id: self.id,
            repo_tags: vec![repo_tag],
            size: match self.size {
                CliSize::Text(text) => parse_size(&text),
                CliSize::Bytes(bytes) => bytes,
            },
            created: 0,
        }
    }
}

#[derive(Deserialize)]
pub struct CliVolume {
    #[serde(rename = "Name", default, deserialize_with = "null_as_default")]
    name: String,
    #[serde(rename = "Driver", default, deserialize_with = "null_as_default")]
    driver: String,
}

impl CliRow for CliVolume {
    type Domain = DockerVolume;

    fn into_domain(self) -> DockerVolume {
        DockerVolume {
            name: self.name,
            driver: self.driver,
        }
    }
}

#[derive(Deserialize)]
pub struct CliNetwork {
    #[serde(
        rename = "ID",
        alias = "id",
        default,
        deserialize_with = "null_as_default"
    )]
    id: String,
    #[serde(
        rename = "Name",
        alias = "name",
        default,
        deserialize_with = "null_as_default"
    )]
    name: String,
    #[serde(
        rename = "Driver",
        alias = "driver",
        default,
        deserialize_with = "null_as_default"
    )]
    driver: String,
}

impl CliRow for CliNetwork {
    type Domain = DockerNetwork;

    fn into_domain(self) -> DockerNetwork {
        DockerNetwork {
            id: self.id,
            name: self.name,
            driver: self.driver,
        }
    }
}

/// Parse the `Ports` column of `docker ps --format '{{json .}}'`. The host IP of
/// published bindings is intentionally not retained.
pub fn parse_ports(ports_str: &str) -> Vec<PortMapping> {
    ports_str
        .split(", ")
        .filter_map(|part| {
            let part = part.trim();
            if part.is_empty() {
                return None;
            }

            if let Some((host_part, container_part)) = part.split_once("->") {
                let (container_port, protocol) = split_port_proto(container_part)?;
                let (_, host_port_str) = host_part.rsplit_once(':').unwrap_or(("", host_part));
                return Some(PortMapping {
                    host_ip: None,
                    host_port: host_port_str.parse().ok(),
                    container_port,
                    protocol,
                });
            }

            let (container_port, protocol) = split_port_proto(part)?;
            Some(PortMapping {
                host_ip: None,
                host_port: None,
                container_port,
                protocol,
            })
        })
        .collect()
}

fn split_port_proto(value: &str) -> Option<(u16, String)> {
    let (port, proto) = value.split_once('/').unwrap_or((value, "tcp"));
    Some((port.parse().ok()?, proto.to_string()))
}

/// Parse a human-readable size string (e.g. `142MB`, `1.5GB`) into bytes.
pub fn parse_size(s: &str) -> i64 {
    let s = s.trim();
    if let Some(val) = s.strip_suffix("GB") {
        return (val.trim().parse::<f64>().unwrap_or(0.0) * 1024.0 * 1024.0 * 1024.0) as i64;
    }
    if let Some(val) = s.strip_suffix("MB") {
        return (val.trim().parse::<f64>().unwrap_or(0.0) * 1024.0 * 1024.0) as i64;
    }
    if let Some(val) = s.strip_suffix("kB") {
        return (val.trim().parse::<f64>().unwrap_or(0.0) * 1024.0) as i64;
    }
    if let Some(val) = s.strip_suffix('B') {
        return val.trim().parse::<f64>().unwrap_or(0.0) as i64;
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_line_is_one_row_and_a_bad_line_is_skipped() {
        let out = "{\"Name\":\"data\",\"Driver\":\"local\"}\n\nWARNING: not json\n  {\"Name\":\"logs\",\"Driver\":\"nfs\"}  \n";
        let volumes = parse_lines::<CliVolume>(out);
        let names: Vec<_> = volumes.iter().map(|v| v.name.as_str()).collect();
        assert_eq!(names, ["data", "logs"]);
        assert!(parse_lines::<CliContainer>("").is_empty());
    }

    #[test]
    fn podman_rows_read_like_docker_rows() {
        let c: CliContainer = serde_json::from_str(
            r#"{"Id":"0123abc","Names":["web"],"Image":"docker.io/library/nginx:latest","State":"running","Status":"Up 2 minutes","Ports":[{"host_ip":"","container_port":80,"host_port":8080,"range":2,"protocol":"tcp"},{"container_port":53,"protocol":"udp"}]}"#,
        )
        .unwrap();
        let c = c.into_domain();
        assert_eq!(c.id, "0123abc");
        assert_eq!(c.names, ["web"]);
        assert_eq!(c.status, "Up 2 minutes");
        let ports: Vec<_> = c
            .ports
            .iter()
            .map(|p| (p.host_port, p.container_port, p.protocol.as_str()))
            .collect();
        assert_eq!(
            ports,
            [
                (Some(8080), 80, "tcp"),
                (Some(8081), 81, "tcp"),
                (None, 53, "udp")
            ]
        );

        let i: CliImage = serde_json::from_str(
            r#"{"Id":"f9c14fe76d50","RepoTags":["docker.io/library/nginx:latest"],"Size":191000000,"repository":"docker.io/library/nginx","tag":"latest"}"#,
        )
        .unwrap();
        let i = i.into_domain();
        assert_eq!(i.id, "f9c14fe76d50");
        assert_eq!(i.repo_tags, ["docker.io/library/nginx:latest"]);
        assert_eq!(i.size, 191_000_000);

        let n: CliNetwork =
            serde_json::from_str(r#"{"name":"podman","id":"2f259bab93aa","driver":"bridge"}"#)
                .unwrap();
        let n = n.into_domain();
        assert_eq!(
            (n.id.as_str(), n.name.as_str(), n.driver.as_str()),
            ("2f259bab93aa", "podman", "bridge")
        );
    }

    #[test]
    fn a_podman_container_without_published_ports_is_kept() {
        let c: CliContainer = serde_json::from_str(
            r#"{"Id":"a","Names":["web"],"State":"running","Status":"Up","Ports":null}"#,
        )
        .unwrap();
        let c = c.into_domain();
        assert_eq!(c.names, ["web"]);
        assert!(c.ports.is_empty());

        let c: CliContainer =
            serde_json::from_str(r#"{"Id":"b","Names":null,"Ports":null}"#).unwrap();
        assert!(c.into_domain().names.is_empty());
    }

    #[test]
    fn a_podman_container_without_status_shows_its_state() {
        let c: CliContainer =
            serde_json::from_str(r#"{"Id":"a","Names":["x"],"State":"exited","Status":""}"#)
                .unwrap();
        assert_eq!(c.into_domain().status, "exited");
    }

    // `host_ip` is always `None` — the local backend's long-standing behavior,
    // which the remote backend now adopts too.

    #[test]
    fn parse_ports_published_drops_host_ip() {
        let ports = parse_ports("0.0.0.0:8080->80/tcp");
        assert_eq!(ports.len(), 1);
        assert_eq!(ports[0].host_ip, None);
        assert_eq!(ports[0].host_port, Some(8080));
        assert_eq!(ports[0].container_port, 80);
        assert_eq!(ports[0].protocol, "tcp");
    }

    #[test]
    fn parse_ports_exposed_only_and_multi() {
        let ports = parse_ports("80/tcp, 0.0.0.0:5432->5432/tcp");
        assert_eq!(ports.len(), 2);
        assert_eq!(ports[0].host_ip, None);
        assert_eq!(ports[0].host_port, None);
        assert_eq!(ports[0].container_port, 80);
        assert_eq!(ports[0].protocol, "tcp");
        assert_eq!(ports[1].host_ip, None);
        assert_eq!(ports[1].host_port, Some(5432));
        assert_eq!(ports[1].container_port, 5432);
    }

    #[test]
    fn parse_ports_empty_is_empty() {
        assert!(parse_ports("").is_empty());
    }

    #[test]
    fn parse_size_units() {
        assert_eq!(parse_size("1.5GB"), 1_610_612_736);
        assert_eq!(parse_size("100MB"), 104_857_600);
        assert_eq!(parse_size("512kB"), 524_288);
        assert_eq!(parse_size("42B"), 42);
        assert_eq!(parse_size("garbage"), 0);
    }

    #[test]
    fn container_row_into_domain() {
        let line = r#"{"ID":"abc","Names":"web,web2","Image":"nginx","Status":"Up","State":"running","Ports":"0.0.0.0:8080->80/tcp"}"#;
        let c = serde_json::from_str::<CliContainer>(line)
            .unwrap()
            .into_domain();
        assert_eq!(c.id, "abc");
        assert_eq!(c.names, vec!["web", "web2"]);
        assert_eq!(c.image, "nginx");
        assert_eq!(c.status, "Up");
        assert_eq!(c.state, "running");
        assert_eq!(c.ports.len(), 1);
        assert_eq!(c.ports[0].container_port, 80);
    }

    #[test]
    fn image_row_into_domain() {
        let tagged = serde_json::from_str::<CliImage>(
            r#"{"ID":"img1","Repository":"nginx","Tag":"latest","Size":"142MB"}"#,
        )
        .unwrap()
        .into_domain();
        assert_eq!(tagged.repo_tags, vec!["nginx:latest"]);
        assert_eq!(tagged.size, 142 * 1024 * 1024);

        let untagged = serde_json::from_str::<CliImage>(
            r#"{"ID":"img2","Repository":"nginx","Tag":"<none>","Size":"0B"}"#,
        )
        .unwrap()
        .into_domain();
        assert_eq!(untagged.repo_tags, vec!["nginx"]);
    }

    #[test]
    fn volume_and_network_rows_into_domain() {
        let v = serde_json::from_str::<CliVolume>(r#"{"Name":"data","Driver":"local"}"#)
            .unwrap()
            .into_domain();
        assert_eq!(v.name, "data");
        assert_eq!(v.driver, "local");
        let n = serde_json::from_str::<CliNetwork>(
            r#"{"ID":"net1","Name":"bridge","Driver":"bridge"}"#,
        )
        .unwrap()
        .into_domain();
        assert_eq!(n.id, "net1");
        assert_eq!(n.name, "bridge");
        assert_eq!(n.driver, "bridge");
    }
}
