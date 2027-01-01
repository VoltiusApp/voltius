mod clipboard;
mod files;
mod gateway;
mod graphics;
mod input;
#[cfg(not(any(windows, target_os = "macos", target_os = "ios", target_os = "android")))]
mod kdc_dns;
mod kerberos;
#[cfg(test)]
mod tests;

use crate::{
    bounded, password, AsyncStream, Command, ConnectInfo, CursorImage, DesktopError, Input, Prompt,
    Protocol, Rect, Screen, Security, ServerEvent, Surface, TlsUpgrade,
};
use clipboard::Clipboard;
pub use files::{remove_unfinished, selected};
use futures_util::future::BoxFuture;
pub use gateway::{tunnel, Gateway, GatewayError, TrustCertificate};
use input::Inputs;
use ironrdp_cliprdr::CliprdrClient;
use ironrdp_connector::connection_activation::{
    ConnectionActivationFactory, ConnectionActivationState,
};
use ironrdp_connector::sspi;
use ironrdp_connector::{
    AudioPlaybackMode, BitmapConfig, ClientConnector, ClientConnectorState, Config,
    ConnectionOutcome, ConnectorError, ConnectorErrorKind, ConnectorResult, Credentials,
    DesktopSize, Sequence, ServerName,
};
use ironrdp_core::WriteBuf;
use ironrdp_displaycontrol::client::DisplayControlClient;
use ironrdp_displaycontrol::pdu::MonitorLayoutEntry;
use ironrdp_dvc::DrdynvcClient;
use ironrdp_graphics::image_processing::PixelFormat;
use ironrdp_pdu::gcc::{ConnectionType, KeyboardType, RdpVersion};
use ironrdp_pdu::geometry::InclusiveRectangle;
use ironrdp_pdu::input::{InputEvent, InputEventPdu};
use ironrdp_pdu::nego::{FailureCode, SecurityProtocol};
use ironrdp_pdu::rdp::capability_sets::{
    client_codecs_capabilities, MajorPlatformType, RailSupportLevel,
};
use ironrdp_pdu::rdp::client_info::{CompressionType, PerformanceFlags, TimezoneInfo};
use ironrdp_pdu::rdp::headers::ShareDataPdu;
use ironrdp_pdu::rdp::suppress_output::SuppressOutputPdu;
use ironrdp_pdu::Action;
use ironrdp_session::image::DecodedImage;
use ironrdp_session::{
    ActiveStage, ActiveStageBuilder, ActiveStageOutput, GracefulDisconnectReason, SessionError,
};
use ironrdp_tokio::bytes::BytesMut;
use ironrdp_tokio::{FramedWrite as _, MovableTokioFramed};
pub use kerberos::{Kerberos, Route};
use std::fmt::Display;
use std::mem;
use std::net::{Ipv4Addr, SocketAddr};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::time::Instant;
use x509_cert::der::Decode as _;

// xrdp 0.9 drops the connection when a resize swaps xorgxrdp's buffer while the first paints are in flight.
const RESIZE_SETTLE: Duration = Duration::from_millis(1500);
const TIMEOUT_TICK: Duration = Duration::from_secs(5);
const STANDARD_SECURITY_ONLY: &str = "This RDP server only offers Standard RDP Security, whose RC4 encryption Voltius does not support. Enable TLS or Network Level Authentication (NLA) on the server.";
const NEEDS_USERNAME: &str = "The server requires Network Level Authentication (NLA), which needs a username. Set the host's Username.";

type Framed = MovableTokioFramed<Box<dyn AsyncStream>>;

pub struct Image(DecodedImage);

impl Image {
    fn new(width: u16, height: u16) -> Self {
        Self(DecodedImage::new(PixelFormat::RgbA32, width, height))
    }
}

impl Surface for Image {
    fn size(&self) -> (u16, u16) {
        (self.0.width(), self.0.height())
    }

    fn rgba_row(&self, y: u16, x0: u16, x1: u16) -> &[u8] {
        let row = usize::from(y) * self.0.stride();
        &self.0.data()[row + usize::from(x0) * 4..row + usize::from(x1) * 4]
    }
}

pub struct Login<'a> {
    pub username: Option<String>,
    pub password: Option<String>,
    pub domain: Option<String>,
    pub prompt: &'a dyn Prompt,
    pub tls: &'a dyn TlsUpgrade,
    pub kerberos: Option<Kerberos<'a>>,
}

pub struct Rdp {
    framed: Framed,
    stage: ActiveStage,
    activation: ConnectionActivationFactory,
    clipboard: Clipboard,
    inputs: Inputs,
    refresh_rect: bool,
    suppress_output: bool,
}

const CLIENT_NAME: &str = "Voltius";

enum Failed {
    Kerberos(DesktopError),
    Other(DesktopError),
}

impl From<DesktopError> for Failed {
    fn from(e: DesktopError) -> Self {
        Self::Other(e)
    }
}

impl From<Failed> for DesktopError {
    fn from(failed: Failed) -> Self {
        match failed {
            Failed::Kerberos(e) | Failed::Other(e) => e,
        }
    }
}

impl Rdp {
    pub async fn connect(
        stream: Box<dyn AsyncStream>,
        server: &str,
        login: Login<'_>,
        size: (u16, u16),
        timeout: Duration,
    ) -> Result<(Self, Image, ConnectInfo), DesktopError> {
        let mut known = login.password.clone();
        let failed =
            match Self::attempt(stream, server, &login, &mut known, true, size, timeout).await {
                Err(Failed::Kerberos(e)) => e,
                done => return done.map_err(DesktopError::from),
            };
        let Some(kerberos) = &login.kerberos else {
            return Err(failed);
        };
        // Like mstsc: a Kerberos failure (unknown SPN, clock skew, ...) falls back to NTLM.
        let stream = kerberos.route.again().await?;
        Self::attempt(stream, server, &login, &mut known, false, size, timeout)
            .await
            .map_err(DesktopError::from)
    }

    async fn attempt(
        stream: Box<dyn AsyncStream>,
        server: &str,
        login: &Login<'_>,
        known: &mut Option<String>,
        try_kerberos: bool,
        size: (u16, u16),
        timeout: Duration,
    ) -> Result<(Self, Image, ConnectInfo), Failed> {
        let (clipboard, backend) = Clipboard::new();
        let display = DisplayControlClient::new(|_| Ok(Vec::new()));
        let mut connector = ClientConnector::new(
            config(login, size)?,
            SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0)),
        )
        .with_static_channel(CliprdrClient::new(Box::new(backend)))
        .with_static_channel(
            DrdynvcClient::new()
                .with_dynamic_channel(display)
                .with_dynamic_channel(graphics::pipeline()),
        );
        let mut framed = Framed::new(stream);
        let begun = bounded(timeout, async {
            let begin: BoxFuture<'_, _> =
                Box::pin(ironrdp_tokio::connect_begin(&mut framed, &mut connector));
            begin
                .await
                .map_err(|e| hung_up(&e).unwrap_or_else(|| refused(e)))
        })
        .await?;
        let nla = matches!(
            connector.state,
            ClientConnectorState::EnhancedSecurityUpgrade { selected_protocol }
                if selected_protocol.intersects(SecurityProtocol::HYBRID | SecurityProtocol::HYBRID_EX)
        );
        let (stream, leftover) = framed.into_inner();
        if !leftover.is_empty() {
            return Err(protocol("the server sent data before the TLS handshake").into());
        }
        let secured = login.tls.upgrade(stream).await?;
        let mut kerberos_config = None;
        let username = login.username.clone().filter(|u| !u.is_empty());
        if nla && username.is_none() {
            return Err(DesktopError::Unsupported(NEEDS_USERNAME.to_owned()).into());
        }
        // Without NLA a username and a password asked here still sign in; with no username the server shows its own screen.
        if let Some(username) = username {
            let password = match known.take() {
                Some(typed) if !try_kerberos => typed,
                given => password(given, login.prompt).await?,
            };
            *known = Some(password.clone());
            if let Some(k) = login.kerberos.as_ref().filter(|_| nla && try_kerberos) {
                let realm = kerberos::realm(&username, login.domain.as_deref());
                kerberos_config = kerberos::locate(k, server, realm).await?;
            }
            connector.config.credentials = Credentials::UsernamePassword { username, password };
            connector.config.autologon = true;
        }
        let public_key = server_public_key(&secured.certificate)?;
        let upgraded = ironrdp_tokio::mark_as_upgraded(begun, &mut connector);
        let mut framed = Framed::new(secured.stream);
        let mut kdc = kerberos::Client(login.kerberos.as_ref().map(|k| k.route));
        let kerberos_used = kerberos_config.is_some();
        let mut unusable = false;
        let finalized = bounded(timeout, async {
            let finalize: BoxFuture<'_, _> = Box::pin(ironrdp_tokio::connect_finalize(
                upgraded,
                connector,
                &mut framed,
                &mut kdc,
                ServerName::new(server),
                public_key,
                kerberos_config,
            ));
            finalize
                .await
                .and_then(ConnectionOutcome::into_connected)
                .map_err(|e| {
                    unusable = kerberos_used && kerberos_unusable(&e);
                    refused(e)
                })
        })
        .await;
        let connected = finalized.map_err(|e| match unusable {
            true => Failed::Kerberos(e),
            false => Failed::Other(e),
        })?;
        let stage = ActiveStageBuilder {
            static_channels: connected.static_channels,
            user_channel_id: connected.user_channel_id,
            io_channel_id: connected.io_channel_id,
            message_channel_id: connected.message_channel_id,
            share_id: connected.share_id,
            compression_type: connected.compression_type,
            enable_server_pointer: connected.enable_server_pointer,
            pointer_software_rendering: connected.pointer_software_rendering,
        }
        .build();
        let DesktopSize { width, height } = connected.desktop_size;
        let info = ConnectInfo {
            width,
            height,
            name: server.to_owned(),
            security: if nla {
                Security::RdpNla
            } else {
                Security::RdpTls
            },
        };
        let rdp = Self {
            framed,
            stage,
            activation: connected.activation_factory,
            clipboard,
            inputs: Inputs::default(),
            refresh_rect: connected.refresh_rect_support,
            suppress_output: connected.suppress_output_support,
        };
        Ok((rdp, Image::new(width, height), info))
    }

    async fn received(
        &mut self,
        screen: &Screen<Image>,
        action: Action,
        frame: &[u8],
        out: &mut Vec<u8>,
    ) -> Result<(), DesktopError> {
        let at = self.framed.last_read_at();
        let (outputs, before, after) = screen.with(|image| {
            let before = image.size();
            let outputs = self.stage.process(&mut image.0, action, frame, at);
            (outputs, before, image.size())
        });
        let outputs = outputs.map_err(session)?;
        if before != after {
            screen.event(ServerEvent::Resized {
                width: after.0,
                height: after.1,
            });
        }
        for region in self.stage.take_damage_regions() {
            screen.damage(rect(&region));
        }
        if self.stage.take_bitmap_recovery_request() {
            let (width, height) = screen.with(|image| image.size());
            let redraw = self
                .stage
                .request_full_redraw(width, height, self.refresh_rect, self.suppress_output)
                .map_err(session)?;
            out.extend(redraw.into_iter().flatten());
        }
        for output in outputs {
            match output {
                ActiveStageOutput::ResponseFrame(bytes) => out.extend_from_slice(&bytes),
                ActiveStageOutput::PointerBitmap(pointer) => {
                    screen.event(ServerEvent::Cursor(CursorImage {
                        width: pointer.width,
                        height: pointer.height,
                        hot_x: pointer.hotspot_x,
                        hot_y: pointer.hotspot_y,
                        rgba: pointer.bitmap_data.clone(),
                    }))
                }
                ActiveStageOutput::PointerHidden => {
                    screen.event(ServerEvent::Cursor(CursorImage::default()))
                }
                ActiveStageOutput::PointerDefault => screen.event(ServerEvent::CursorDefault),
                ActiveStageOutput::Terminate(reason) => return Err(ended(reason)),
                ActiveStageOutput::ServerRedirection(_) => {
                    return Err(DesktopError::Unsupported(
                        "The RDP server redirected the connection to another server, which Voltius does not support yet.".to_owned(),
                    ))
                }
                ActiveStageOutput::DeactivateAll => {
                    send(&mut self.framed, &mem::take(out)).await?;
                    self.reactivate(screen).await?;
                }
                _ => {}
            }
        }
        screen.flush();
        self.drain_clipboard(screen, out)
    }

    fn drain_clipboard(
        &mut self,
        screen: &Screen<Image>,
        out: &mut Vec<u8>,
    ) -> Result<(), DesktopError> {
        let emit = |event| screen.event(event);
        self.clipboard.drain(&mut self.stage, emit, out)?;
        let paste = self.clipboard.take_paste();
        let events = self.inputs.encode_injected(&paste);
        self.send_input(events, out)
    }

    fn input(&mut self, events: &[Input], out: &mut Vec<u8>) -> Result<(), DesktopError> {
        let events = self.inputs.encode(events);
        self.send_input(events, out)
    }

    fn send_input(
        &mut self,
        events: Vec<InputEvent>,
        out: &mut Vec<u8>,
    ) -> Result<(), DesktopError> {
        if events.is_empty() {
            return Ok(());
        }
        self.share(ShareDataPdu::Input(InputEventPdu(events)), out)
    }

    async fn reactivate(&mut self, screen: &Screen<Image>) -> Result<(), DesktopError> {
        let mut sequence = self.activation.create();
        let mut buf = WriteBuf::new();
        loop {
            step(&mut self.framed, &mut sequence, &mut buf)
                .await
                .map_err(refused)?;
            let ConnectionActivationState::Finalized {
                desktop_size: DesktopSize { width, height },
                share_id,
                static_channel_chunk_size,
                enable_server_pointer,
                pointer_software_rendering,
                refresh_rect_support,
                suppress_output_support,
                ..
            } = sequence.connection_activation_state()
            else {
                continue;
            };
            let reactivated = self.stage.reactivate(
                sequence.io_channel_id(),
                sequence.user_channel_id(),
                share_id,
                enable_server_pointer,
                pointer_software_rendering,
                static_channel_chunk_size,
            );
            if !reactivated {
                return Err(protocol("the server sent an invalid channel chunk size"));
            }
            (self.refresh_rect, self.suppress_output) =
                (refresh_rect_support, suppress_output_support);
            screen.with(|image| *image = Image::new(width, height));
            screen.event(ServerEvent::Resized { width, height });
            return Ok(());
        }
    }

    fn share(&self, pdu: ShareDataPdu, out: &mut Vec<u8>) -> Result<(), DesktopError> {
        let mut buf = WriteBuf::new();
        self.stage.encode_static(&mut buf, pdu).map_err(session)?;
        out.extend_from_slice(buf.filled());
        Ok(())
    }

    fn resize(
        &mut self,
        screen: &Screen<Image>,
        width: u16,
        height: u16,
        scale: u16,
        out: &mut Vec<u8>,
    ) {
        let (width, height) =
            MonitorLayoutEntry::adjust_display_size(u32::from(width), u32::from(height));
        match self
            .stage
            .encode_resize(width, height, Some(u32::from(scale)), None)
        {
            Some(Ok(bytes)) => out.extend_from_slice(&bytes),
            Some(Err(_)) => screen.event(ServerEvent::ResizeRejected),
            None => {}
        }
    }

    fn show(
        &self,
        screen: &Screen<Image>,
        visible: bool,
        out: &mut Vec<u8>,
    ) -> Result<(), DesktopError> {
        if !self.suppress_output {
            return Ok(());
        }
        let (width, height) = screen.with(|image| image.size());
        let desktop_rect = visible.then(|| InclusiveRectangle {
            left: 0,
            top: 0,
            right: width.saturating_sub(1),
            bottom: height.saturating_sub(1),
        });
        self.share(
            ShareDataPdu::SuppressOutput(SuppressOutputPdu { desktop_rect }),
            out,
        )
    }
}

impl Protocol for Rdp {
    type Surface = Image;

    async fn run(
        mut self,
        screen: Screen<Image>,
        commands: mpsc::Receiver<Command>,
    ) -> Result<(), DesktopError> {
        let ended = self.serve(&screen, commands).await;
        let emit = |event| screen.event(event);
        let ended_by = crate::TransferError::SessionEnded;
        self.clipboard.end_transfers(ended_by, emit);
        ended
    }
}

impl Rdp {
    async fn serve(
        &mut self,
        screen: &Screen<Image>,
        mut commands: mpsc::Receiver<Command>,
    ) -> Result<(), DesktopError> {
        let mut visible = screen.visibility();
        let mut resizable = false;
        let mut settled = Instant::now() + RESIZE_SETTLE;
        let mut pending = None;
        let mut ticks = tokio::time::interval(TIMEOUT_TICK);
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            let mut out = Vec::new();
            tokio::select! {
                _ = ticks.tick() => {
                    self.clipboard.tick(&mut self.stage, &mut out)?;
                    self.drain_clipboard(screen, &mut out)?;
                }
                work = self.clipboard.work() => {
                    let emit = |event| screen.event(event);
                    self.clipboard.finish(&mut self.stage, work, emit, &mut out)?;
                }
                pdu = read_pdu(&mut self.framed) => {
                    let (action, frame) = pdu?;
                    self.received(screen, action, &frame, &mut out).await?;
                    if !resizable && self.stage.display_control_ready() == Some(true) {
                        resizable = true;
                        settled = Instant::now() + RESIZE_SETTLE;
                        screen.event(ServerEvent::ResizeSupported);
                    }
                }
                () = tokio::time::sleep_until(settled), if pending.is_some() => {
                    if let Some((width, height, scale)) = pending.take() {
                        self.resize(screen, width, height, scale, &mut out);
                    }
                }
                command = commands.recv() => match command {
                    None => return Ok(()),
                    Some(Command::Input(events)) => self.input(&events, &mut out)?,
                    Some(Command::Clipboard(text)) => {
                        if let Some(text) = crate::outgoing_clipboard(screen, text) {
                            let emit = |event| screen.event(event);
                            self.clipboard.copy(&mut self.stage, text, emit, &mut out)?;
                        }
                    }
                    Some(Command::Resize { width, height, scale }) if Instant::now() < settled => {
                        pending = Some((width, height, scale));
                    }
                    Some(Command::Resize { width, height, scale }) => {
                        self.resize(screen, width, height, scale, &mut out);
                    }
                    Some(Command::FetchFiles { transfer_id: id, list_id, indices, dest }) => {
                        let emit = |event| screen.event(event);
                        self.clipboard.fetch(id, list_id, &indices, &dest, emit);
                        self.drain_clipboard(screen, &mut out)?;
                    }
                    Some(Command::OfferFiles { transfer_id: id, paths, paste_at }) => {
                        self.clipboard.offer(id, paths, paste_at, |event| screen.event(event));
                    }
                    Some(Command::CancelTransfer { transfer_id: id }) => {
                        self.clipboard.cancel(&id, |event| screen.event(event));
                    }
                },
                Ok(()) = visible.changed() => {
                    let shown = *visible.borrow_and_update();
                    self.show(screen, shown, &mut out)?;
                }
            }
            send(&mut self.framed, &out).await?;
        }
    }
}

#[allow(deprecated)]
fn config(login: &Login<'_>, (width, height): (u16, u16)) -> Result<Config, DesktopError> {
    let password = login.password.clone().unwrap_or_default();
    let codecs = client_codecs_capabilities(&[]).map_err(protocol)?;
    Ok(Config {
        autologon: !password.is_empty(),
        credentials: Credentials::UsernamePassword {
            username: login.username.clone().unwrap_or_default(),
            password,
        },
        domain: login
            .domain
            .as_deref()
            .map(str::trim)
            .filter(|d| !d.is_empty())
            .map(str::to_owned),
        enable_tls: true,
        enable_credssp: true,
        enable_standard_rdp_security: false,
        keyboard_type: KeyboardType::IBM_ENHANCED,
        keyboard_subtype: 0,
        keyboard_layout: 0,
        keyboard_functional_keys_count: 12,
        connection_type: ConnectionType::Lan,
        ime_file_name: String::new(),
        dig_product_id: String::new(),
        desktop_size: DesktopSize { width, height },
        monitor_layout: None,
        bitmap: Some(BitmapConfig {
            lossy_compression: false,
            color_depth: 32,
            codecs,
            drawing_orders: false,
        }),
        client_build: 0,
        client_name: CLIENT_NAME.to_owned(),
        client_dir: "C:\\Windows\\System32\\mstscax.dll".to_owned(),
        platform: MajorPlatformType::UNSPECIFIED,
        enable_server_pointer: true,
        request_data: None,
        enable_audio_playback: false,
        audio_playback_mode: Some(AudioPlaybackMode::Disabled),
        enable_audio_capture: false,
        redirect_multiple_audio_devices: false,
        compression_type: Some(CompressionType::Rdp61),
        pointer_software_rendering: false,
        multitransport_flags: None,
        support_dyn_vc_gfx_protocol: true,
        performance_flags: PerformanceFlags::default(),
        desktop_scale_factor: 0,
        desktop_physical_size: None,
        desktop_orientation: None,
        device_scale_factor: None,
        monitor_extended_layout: None,
        relative_mouse_input: false,
        rdp_version: RdpVersion::V5_PLUS,
        hardware_id: None,
        license_cache: None,
        timezone_info: TimezoneInfo::default(),
        dynamic_time_zone: None,
        alternate_shell: String::new(),
        work_dir: String::new(),
        remote_application_mode: false,
        rail_support_level: RailSupportLevel::empty(),
    })
}

fn server_public_key(certificate: &[u8]) -> Result<Vec<u8>, DesktopError> {
    let cert = x509_cert::Certificate::from_der(certificate)
        .map_err(|e| protocol(format!("the server certificate is unreadable: {e}")))?;
    let key = cert
        .tbs_certificate
        .subject_public_key_info
        .subject_public_key;
    Ok(key.raw_bytes().to_vec())
}

// Boxed: rustc cannot prove the GAT-based IronRDP futures Send inside `Protocol::run`.
fn read_pdu(framed: &mut Framed) -> BoxFuture<'_, std::io::Result<(Action, BytesMut)>> {
    Box::pin(framed.read_pdu())
}

fn step<'a>(
    framed: &'a mut Framed,
    sequence: &'a mut dyn Sequence,
    buf: &'a mut WriteBuf,
) -> BoxFuture<'a, ConnectorResult<()>> {
    Box::pin(ironrdp_tokio::single_sequence_step(framed, sequence, buf))
}

fn send<'a>(framed: &'a mut Framed, out: &'a [u8]) -> BoxFuture<'a, Result<(), DesktopError>> {
    Box::pin(async move {
        if !out.is_empty() {
            framed.write_all(out).await?;
        }
        Ok(())
    })
}

fn rect(region: &InclusiveRectangle) -> Rect {
    let span = |from: u16, to: u16| to.saturating_sub(from).saturating_add(1);
    Rect::new(
        region.left,
        region.top,
        span(region.left, region.right),
        span(region.top, region.bottom),
    )
}

fn ended(reason: GracefulDisconnectReason) -> DesktopError {
    DesktopError::Ended(match reason {
        GracefulDisconnectReason::Other(description) => description,
        _ => "the server closed the session".to_owned(),
    })
}

const KDC_WRONG_PASSWORD: &str = "pre-authentication information was invalid";

/// Where sspi itself would fall back to NTLM, plus KDC network failures; never a wrong password.
fn kerberos_unusable(e: &ConnectorError) -> bool {
    use sspi::ErrorKind::*;
    match e.kind() {
        ConnectorErrorKind::Custom => true,
        ConnectorErrorKind::Credssp(e) => matches!(
            e.error_type,
            TimeSkew | NoAuthenticatingAuthority | CertificateUnknown | UnknownCredentials
        ),
        _ => false,
    }
}

fn refused(e: ConnectorError) -> DesktopError {
    match e.kind() {
        ConnectorErrorKind::Negotiation(failure)
            if failure.code() == FailureCode::SSL_NOT_ALLOWED_BY_SERVER =>
        {
            DesktopError::Unsupported(STANDARD_SECURITY_ONLY.to_owned())
        }
        ConnectorErrorKind::Credssp(e)
            if e.error_type == sspi::ErrorKind::LogonDenied
                || e.description.contains(KDC_WRONG_PASSWORD) =>
        {
            DesktopError::AuthFailed("the username or password is incorrect".to_owned())
        }
        ConnectorErrorKind::Credssp(e) => DesktopError::AuthFailed(e.description.clone()),
        ConnectorErrorKind::AccessDenied => {
            DesktopError::AuthFailed("the server denied this user remote access".to_owned())
        }
        _ => protocol(e.report()),
    }
}

/// The server hung up before negotiating, as an RD Gateway does when sent plain RDP.
fn hung_up(e: &ConnectorError) -> Option<DesktopError> {
    use std::io::ErrorKind::{ConnectionAborted, ConnectionReset, UnexpectedEof};
    let mut cause = std::error::Error::source(e);
    while let Some(source) = cause {
        if let Some(io) = source.downcast_ref::<std::io::Error>() {
            let closed = matches!(
                io.kind(),
                ConnectionReset | ConnectionAborted | UnexpectedEof
            );
            return closed.then_some(DesktopError::Io(io.kind().into()));
        }
        cause = source.source();
    }
    None
}

fn session(e: SessionError) -> DesktopError {
    protocol(e.report())
}

fn protocol(e: impl Display) -> DesktopError {
    DesktopError::Protocol(e.to_string())
}
