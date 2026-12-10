use anyhow::Context as _;
use ironrdp_cliprdr::backend::CliprdrBackend;
use ironrdp_cliprdr::pdu::{
    ClipboardFormat, ClipboardGeneralCapabilityFlags, FileContentsRequest, FileContentsResponse, FormatDataRequest,
    FormatDataResponse, LockDataId,
};
use ironrdp_cliprdr::CliprdrClient;
use ironrdp_connector::connection_activation::ConnectionActivationState;
use ironrdp_connector::sspi::generator::NetworkRequest;
use ironrdp_connector::{BitmapConfig, ClientConnector, Config, ConnectorResult, Credentials, DesktopSize};
use ironrdp_core::WriteBuf;
use ironrdp_displaycontrol::client::DisplayControlClient;
use ironrdp_dvc::DrdynvcClient;
use ironrdp_graphics::image_processing::PixelFormat;
use ironrdp_pdu::gcc::{ConnectionType, KeyboardType};
use ironrdp_pdu::rdp::capability_sets::{client_codecs_capabilities, MajorPlatformType, RailSupportLevel};
use ironrdp_pdu::rdp::client_info::{CompressionType, PerformanceFlags, TimezoneInfo};
use ironrdp_session::image::DecodedImage;
use ironrdp_session::{ActiveStageBuilder, ActiveStageOutput};
use ironrdp_tokio::{FramedWrite as _, TokioFramed};
use remote_desktop_spike::{dbg_err, env, run_duration, shared_tls_path, Counted, Stats};
use tokio::net::TcpStream;

#[tokio::main(flavor = "current_thread")]
async fn main() {
    shared_tls_path().await;
    let mut stats = Stats::default();
    let security = env("RDP_SECURITY", "tls");
    let codecs = env("RDP_CODECS", "none");
    let mut extra = Vec::new();
    let result = run(&mut stats, &security, &codecs, &mut extra).await;
    extra.push(("security", security));
    extra.push(("codecs", codecs));
    std::process::exit(stats.finish("rdp", &extra, result));
}

#[derive(Debug)]
struct NoClipboard;

ironrdp_core::impl_as_any!(NoClipboard);

impl CliprdrBackend for NoClipboard {
    fn temporary_directory(&self) -> &str {
        ""
    }
    fn client_capabilities(&self) -> ClipboardGeneralCapabilityFlags {
        ClipboardGeneralCapabilityFlags::USE_LONG_FORMAT_NAMES
    }
    fn on_ready(&mut self) {}
    fn on_request_format_list(&mut self) {}
    fn on_process_negotiated_capabilities(&mut self, _: ClipboardGeneralCapabilityFlags) {}
    fn on_remote_copy(&mut self, _: &[ClipboardFormat]) {}
    fn on_format_data_request(&mut self, _: FormatDataRequest) {}
    fn on_format_data_response(&mut self, _: FormatDataResponse<'_>) {}
    fn on_file_contents_request(&mut self, _: FileContentsRequest) {}
    fn on_file_contents_response(&mut self, _: FileContentsResponse<'_>) {}
    fn on_lock(&mut self, _: LockDataId) {}
    fn on_unlock(&mut self, _: LockDataId) {}
}

struct NoKerberosNetwork;

impl ironrdp_tokio::NetworkClient for NoKerberosNetwork {
    async fn send(&mut self, _: &NetworkRequest) -> ConnectorResult<Vec<u8>> {
        Err(ironrdp_connector::general_err!("no KDC network client in the spike"))
    }
}

fn config(security: &str, codecs: &str) -> anyhow::Result<Config> {
    let bitmap = match codecs {
        "remotefx" => Some(BitmapConfig {
            lossy_compression: false,
            color_depth: 32,
            codecs: client_codecs_capabilities(&[]).map_err(anyhow::Error::msg)?,
        }),
        _ => None,
    };
    Ok(Config {
        credentials: Credentials::UsernamePassword {
            username: env("RDP_USER", "spike"),
            password: env("RDP_PASSWORD", ""),
        },
        domain: std::env::var("RDP_DOMAIN").ok().filter(|d| !d.is_empty()),
        enable_tls: security == "tls",
        enable_credssp: security == "nla",
        enable_standard_rdp_security: false,
        keyboard_type: KeyboardType::IBM_ENHANCED,
        keyboard_subtype: 0,
        keyboard_layout: 0,
        keyboard_functional_keys_count: 12,
        connection_type: ConnectionType::Lan,
        ime_file_name: String::new(),
        dig_product_id: String::new(),
        desktop_size: DesktopSize { width: 1280, height: 800 },
        monitor_layout: None,
        bitmap,
        client_build: 0,
        client_name: "voltius-spike".to_owned(),
        client_dir: "C:\\Windows\\System32\\mstscax.dll".to_owned(),
        platform: MajorPlatformType::UNIX,
        enable_server_pointer: false,
        request_data: None,
        autologon: true,
        enable_audio_playback: false,
        enable_audio_capture: false,
        compression_type: (env("RDP_COMPRESSION", "on") == "on").then_some(CompressionType::Rdp61),
        pointer_software_rendering: true,
        multitransport_flags: None,
        support_dyn_vc_gfx_protocol: false,
        performance_flags: PerformanceFlags::default(),
        desktop_scale_factor: 0,
        desktop_physical_size: None,
        desktop_orientation: None,
        device_scale_factor: None,
        monitor_extended_layout: None,
        relative_mouse_input: false,
        hardware_id: None,
        license_cache: None,
        timezone_info: TimezoneInfo::default(),
        alternate_shell: String::new(),
        work_dir: String::new(),
        remote_application_mode: false,
        rail_support_level: RailSupportLevel::empty(),
    })
}

fn area(r: &ironrdp_pdu::geometry::InclusiveRectangle) -> (u64, u64) {
    (
        u64::from(r.right.saturating_sub(r.left)) + 1,
        u64::from(r.bottom.saturating_sub(r.top)) + 1,
    )
}

async fn run(
    stats: &mut Stats,
    security: &str,
    codecs: &str,
    extra: &mut Vec<(&'static str, String)>,
) -> anyhow::Result<()> {
    let host = env("RDP_HOST", "127.0.0.1");
    let port: u16 = env("RDP_PORT", "3389").parse()?;
    let tcp = TcpStream::connect((host.as_str(), port)).await?;
    tcp.set_nodelay(true)?;
    let client_addr = tcp.local_addr()?;
    let mut framed: TokioFramed<Counted<TcpStream>> = TokioFramed::new(Counted::new(tcp, stats.rx.clone()));
    let mut connector = ClientConnector::new(config(security, codecs)?, client_addr)
        .with_static_channel(CliprdrClient::new(Box::new(NoClipboard)))
        .with_static_channel(
            DrdynvcClient::new().with_dynamic_channel(DisplayControlClient::new(|_| Ok(Vec::new()))),
        );
    let should_upgrade = ironrdp_tokio::connect_begin(&mut framed, &mut connector)
        .await
        .map_err(dbg_err)
        .context("connect_begin")?;
    let (tls, cert) = ironrdp_tls::upgrade(framed.into_inner_no_leftover(), &host)
        .await
        .context("tls upgrade")?;
    extra.push(("tls", format!("{:?}", ironrdp_tls::negotiated(&tls))));
    let server_public_key = ironrdp_tls::extract_tls_server_public_key(&cert)
        .context("server public key")?
        .to_owned();
    let upgraded = ironrdp_tokio::mark_as_upgraded(should_upgrade, &mut connector);
    let mut framed: TokioFramed<ironrdp_tls::TlsStream<Counted<TcpStream>>> = TokioFramed::new(tls);
    let result = ironrdp_tokio::connect_finalize(
        upgraded,
        connector,
        &mut framed,
        &mut NoKerberosNetwork,
        host.as_str().into(),
        server_public_key,
        None,
    )
    .await
    .and_then(|outcome| outcome.into_connected())
    .map_err(dbg_err)
    .context("connect_finalize")?;
    stats.connected();
    stats.set_size(result.desktop_size.width, result.desktop_size.height);
    extra.push(("compression", format!("{:?}", result.compression_type)));

    let mut image = DecodedImage::new(PixelFormat::RgbA32, result.desktop_size.width, result.desktop_size.height);
    let activation_factory = result.activation_factory;
    let mut stage = ActiveStageBuilder {
        static_channels: result.static_channels,
        user_channel_id: result.user_channel_id,
        io_channel_id: result.io_channel_id,
        message_channel_id: result.message_channel_id,
        share_id: result.share_id,
        compression_type: result.compression_type,
        enable_server_pointer: result.enable_server_pointer,
        pointer_software_rendering: result.pointer_software_rendering,
    }
    .build();

    let (mut reactivations, mut pdus) = (0u64, 0u64);
    let deadline = tokio::time::Instant::now() + run_duration();
    loop {
        let (action, frame) = tokio::select! {
            _ = tokio::time::sleep_until(deadline) => break,
            pdu = framed.read_pdu() => pdu.context("read_pdu")?,
        };
        pdus += 1;
        let outputs = stage
            .process(&mut image, action, &frame, framed.last_read_at())
            .map_err(dbg_err)
            .context("process")?;
        for region in stage.take_damage_regions() {
            let (w, h) = area(&region);
            stats.rect(w, h);
        }
        for out in outputs {
            match out {
                ActiveStageOutput::ResponseFrame(f) if !f.is_empty() => framed.write_all(&f).await?,
                ActiveStageOutput::GraphicsUpdate(r) => {
                    let (w, h) = area(&r);
                    stats.update(w * h);
                }
                ActiveStageOutput::Terminate(reason) => anyhow::bail!("terminated: {reason:?}"),
                ActiveStageOutput::DeactivateAll => {
                    reactivations += 1;
                    let mut seq = activation_factory.create();
                    let mut buf = WriteBuf::new();
                    loop {
                        ironrdp_tokio::single_sequence_step(&mut framed, &mut seq, &mut buf)
                            .await
                            .map_err(dbg_err)
                            .context("reactivation")?;
                        if let ConnectionActivationState::Finalized {
                            desktop_size,
                            share_id,
                            enable_server_pointer,
                            pointer_software_rendering,
                            static_channel_chunk_size,
                            ..
                        } = seq.connection_activation_state()
                        {
                            image = DecodedImage::new(PixelFormat::RgbA32, desktop_size.width, desktop_size.height);
                            stats.set_size(desktop_size.width, desktop_size.height);
                            anyhow::ensure!(
                                stage.reactivate(
                                    seq.io_channel_id(),
                                    seq.user_channel_id(),
                                    share_id,
                                    enable_server_pointer,
                                    pointer_software_rendering,
                                    static_channel_chunk_size,
                                ),
                                "reactivate rejected the channel chunk size"
                            );
                            break;
                        }
                    }
                }
                _ => {}
            }
        }
    }
    extra.push(("pdus", pdus.to_string()));
    extra.push(("reactivations", reactivations.to_string()));
    let checksum: u64 = image.data().iter().step_by(4099).map(|&b| u64::from(b)).sum();
    extra.push(("image_sample_sum", checksum.to_string()));
    Ok(())
}
