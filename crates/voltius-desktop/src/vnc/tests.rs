use super::zrle::tests::compress;
use super::*;
use crate::testing::{parse_frame, recorder, Recorded};
use crate::{CursorImage, Input, Secured, Security, ServerEvent};
use flate2::{Compress, Compression};
use futures_util::future::BoxFuture;
use std::time::Duration;
use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt, DuplexStream};
use tokio::sync::mpsc::UnboundedReceiver;
use tokio::task::JoinHandle;

struct Answer {
    password: Option<&'static str>,
    delay: Duration,
}

impl Prompt for Answer {
    fn password(&self) -> BoxFuture<'_, Result<String, DesktopError>> {
        let answer = self
            .password
            .map(str::to_owned)
            .ok_or(DesktopError::Cancelled);
        let delay = self.delay;
        Box::pin(async move {
            tokio::time::sleep(delay).await;
            answer
        })
    }
}

const NO_ANSWER: Answer = Answer {
    password: None,
    delay: Duration::ZERO,
};
const HANDSHAKE: Duration = Duration::from_secs(2);
const DES_RESPONSE: [u8; 16] = [
    0xb8, 0x66, 0x92, 0x41, 0x25, 0xc8, 0xee, 0xbb, 0x9d, 0xeb, 0xc1, 0xdb, 0x61, 0xc5, 0x38, 0xe2,
];

fn challenge() -> [u8; 16] {
    std::array::from_fn(|i| i as u8)
}

async fn within<F: std::future::Future>(future: F) -> F::Output {
    tokio::time::timeout(Duration::from_secs(5), future)
        .await
        .expect("timed out")
}

async fn expect(server: &mut DuplexStream, bytes: &[u8]) {
    let mut got = vec![0; bytes.len()];
    within(server.read_exact(&mut got)).await.unwrap();
    assert_eq!(got, bytes);
}

async fn write(server: &mut DuplexStream, bytes: &[u8]) {
    server.write_all(bytes).await.unwrap();
}

async fn recv<T>(rx: &mut UnboundedReceiver<T>) -> T {
    within(rx.recv()).await.expect("channel open")
}

fn string(text: &[u8]) -> Vec<u8> {
    [&(text.len() as u32).to_be_bytes()[..], text].concat()
}

fn server_init(width: u16, height: u16, name: &str) -> Vec<u8> {
    let mut out = [width.to_be_bytes(), height.to_be_bytes()].concat();
    out.extend_from_slice(&[32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0]);
    out.extend_from_slice(&string(name.as_bytes()));
    out
}

fn client_setup() -> Vec<u8> {
    let mut out = Vec::new();
    wire::set_pixel_format(&mut out);
    wire::set_encodings(&mut out);
    out
}

fn request(incremental: bool, width: u16, height: u16) -> Vec<u8> {
    let mut out = Vec::new();
    wire::update_request(&mut out, incremental, Rect::new(0, 0, width, height));
    out
}

fn update(count: u16, rects: &[(Rect, i32, &[u8])]) -> Vec<u8> {
    let mut out = vec![0, 0];
    out.extend_from_slice(&count.to_be_bytes());
    for (rect, encoding, body) in rects {
        for value in [rect.x, rect.y, rect.w, rect.h] {
            out.extend_from_slice(&value.to_be_bytes());
        }
        out.extend_from_slice(&encoding.to_be_bytes());
        out.extend_from_slice(body);
    }
    out
}

fn updates(rects: &[(Rect, i32, &[u8])]) -> Vec<u8> {
    update(rects.len() as u16, rects)
}

async fn banner(server: &mut DuplexStream, version: &[u8]) {
    write(server, version).await;
    expect(server, version).await;
}

async fn finish_init(server: &mut DuplexStream, width: u16, height: u16, name: &str) {
    expect(server, &[1]).await;
    write(server, &server_init(width, height, name)).await;
    expect(server, &client_setup()).await;
}

async fn serve_38_none(server: &mut DuplexStream, width: u16, height: u16) {
    banner(server, b"RFB 003.008\n").await;
    write(server, &[1, 1]).await;
    expect(server, &[1]).await;
    write(server, &[0, 0, 0, 0]).await;
    finish_init(server, width, height, "test").await;
}

fn pipe() -> (DuplexStream, DuplexStream) {
    duplex(1 << 20)
}

fn auth<'a>(password: Option<&str>, prompt: &'a Answer) -> Auth<'a> {
    Auth {
        username: None,
        password: password.map(str::to_owned),
        prompt,
        tls: None,
        require_tls: false,
    }
}

async fn connect_with(
    client: DuplexStream,
    password: Option<&str>,
    prompt: &Answer,
    serve: impl std::future::Future<Output = ()>,
) -> Result<(Vnc, Framebuffer, ConnectInfo), DesktopError> {
    connect_as(client, auth(password, prompt), serve).await
}

async fn connect_as(
    client: DuplexStream,
    auth: Auth<'_>,
    serve: impl std::future::Future<Output = ()>,
) -> Result<(Vnc, Framebuffer, ConnectInfo), DesktopError> {
    let connect = Vnc::connect(Box::new(client), auth, HANDSHAKE);
    let (connected, ()) = tokio::join!(connect, serve);
    connected
}

struct Session {
    server: DuplexStream,
    screen: Screen<Framebuffer>,
    commands: mpsc::Sender<Command>,
    recorded: Recorded,
    task: JoinHandle<Result<(), DesktopError>>,
}

async fn session(width: u16, height: u16) -> Session {
    let (client, mut server) = pipe();
    let serve = serve_38_none(&mut server, width, height);
    let (vnc, framebuffer, _) = connect_with(client, None, &NO_ANSWER, serve).await.unwrap();
    let (sink, recorded) = recorder();
    let screen = Screen::new(framebuffer, sink);
    let (commands, rx) = mpsc::channel(8);
    let task = tokio::spawn(vnc.run(screen.clone(), rx));
    expect(&mut server, &request(false, width, height)).await;
    Session {
        server,
        screen,
        commands,
        recorded,
        task,
    }
}

impl Session {
    async fn assert_no_request(&mut self) {
        let read = tokio::time::timeout(Duration::from_millis(50), self.server.read_u8()).await;
        assert!(read.is_err(), "unexpected client message");
    }

    fn pixels(&self, y: u16, x0: u16, x1: u16) -> Vec<u8> {
        self.screen.with(|fb| fb.rgba_row(y, x0, x1).to_vec())
    }
}

#[tokio::test]
async fn connects_without_auth_on_38() {
    let (client, mut server) = pipe();
    let serve = serve_38_none(&mut server, 640, 480);
    let (_, framebuffer, info) = connect_with(client, None, &NO_ANSWER, serve).await.unwrap();
    assert_eq!(
        info,
        ConnectInfo {
            width: 640,
            height: 480,
            name: "test".to_owned(),
            security: Security::None,
        }
    );
    assert_eq!(framebuffer.size(), (640, 480));
}

#[tokio::test(start_paused = true)]
async fn asks_for_the_password_on_33_vnc_auth() {
    let typing = Answer {
        password: Some("password"),
        delay: HANDSHAKE * 2,
    };
    let (client, mut server) = pipe();
    let (_, _, info) = connect_with(client, None, &typing, async {
        banner(&mut server, b"RFB 003.003\n").await;
        write(&mut server, &[0, 0, 0, 2]).await;
        write(&mut server, &challenge()).await;
        expect(&mut server, &DES_RESPONSE).await;
        write(&mut server, &[0, 0, 0, 0]).await;
        finish_init(&mut server, 8, 6, "desk").await;
    })
    .await
    .unwrap();
    assert_eq!(info.security, Security::VncPassword);
    assert_eq!(info.name, "desk");
}

#[tokio::test(start_paused = true)]
async fn times_out_when_the_server_stays_silent() {
    let (client, _server) = pipe();
    let result = Vnc::connect(Box::new(client), auth(None, &NO_ANSWER), HANDSHAKE).await;
    assert!(matches!(result, Err(DesktopError::TimedOut)));
}

#[tokio::test]
async fn security_none_on_37_skips_the_security_result() {
    let (client, mut server) = pipe();
    let (_, _, info) = connect_with(client, None, &NO_ANSWER, async {
        banner(&mut server, b"RFB 003.007\n").await;
        write(&mut server, &[2, 2, 1]).await;
        expect(&mut server, &[1]).await;
        finish_init(&mut server, 8, 6, "seven").await;
    })
    .await
    .unwrap();
    assert_eq!(info.security, Security::None);
}

#[tokio::test]
async fn reports_the_38_failure_reason() {
    let (client, mut server) = pipe();
    let result = connect_with(client, Some("password"), &NO_ANSWER, async {
        banner(&mut server, b"RFB 003.008\n").await;
        write(&mut server, &[1, 2]).await;
        expect(&mut server, &[2]).await;
        write(&mut server, &[0; 16]).await;
        let mut response = [0; 16];
        server.read_exact(&mut response).await.unwrap();
        write(&mut server, &[0, 0, 0, 1]).await;
        write(&mut server, &string(b"bad password")).await;
    })
    .await;
    assert!(matches!(result, Err(DesktopError::AuthFailed(reason)) if reason == "bad password"));
}

#[tokio::test]
async fn reports_a_refused_connection() {
    let (client, mut server) = pipe();
    let result = connect_with(client, None, &NO_ANSWER, async {
        banner(&mut server, b"RFB 003.008\n").await;
        write(&mut server, &[0]).await;
        write(&mut server, &string(b"too many clients")).await;
    })
    .await;
    assert!(matches!(result, Err(DesktopError::Protocol(m)) if m.contains("too many clients")));
}

#[tokio::test]
async fn rejects_unsupported_security_types() {
    let (client, mut server) = pipe();
    let result = connect_with(client, None, &NO_ANSWER, async {
        banner(&mut server, b"RFB 003.008\n").await;
        write(&mut server, &[2, 19, 18]).await;
    })
    .await;
    assert!(matches!(result, Err(DesktopError::Unsupported(m)) if m.contains("19, 18")));
}

#[tokio::test]
async fn a_cancelled_prompt_cancels_the_connection() {
    let (client, mut server) = pipe();
    let result = connect_with(client, Some(""), &NO_ANSWER, async {
        banner(&mut server, b"RFB 003.008\n").await;
        write(&mut server, &[1, 2]).await;
        expect(&mut server, &[2]).await;
        write(&mut server, &[0; 16]).await;
    })
    .await;
    assert!(matches!(result, Err(DesktopError::Cancelled)));
}

struct FakeTls;

impl TlsUpgrade for FakeTls {
    fn upgrade(
        &self,
        mut stream: Box<dyn AsyncStream>,
    ) -> BoxFuture<'_, Result<Secured, DesktopError>> {
        Box::pin(async move {
            stream.write_all(b"hello").await?;
            let mut reply = [0; 5];
            stream.read_exact(&mut reply).await?;
            assert_eq!(&reply, b"tls!!");
            Ok(Secured {
                stream,
                certificate: Vec::new(),
            })
        })
    }
}

fn over_tls<'a>(username: Option<&str>, password: &str) -> Auth<'a> {
    Auth {
        username: username.map(str::to_owned),
        tls: Some(&FakeTls),
        ..auth(Some(password), &NO_ANSWER)
    }
}

async fn offer_vencrypt(server: &mut DuplexStream, types: &[u8], subtypes: &[u32]) {
    banner(server, b"RFB 003.008\n").await;
    write(server, &[&[types.len() as u8][..], types].concat()).await;
    expect(server, &[19]).await;
    write(server, &[0, 2]).await;
    expect(server, &[0, 2]).await;
    write(server, &[0, subtypes.len() as u8]).await;
    for subtype in subtypes {
        write(server, &subtype.to_be_bytes()).await;
    }
}

async fn start_tls(server: &mut DuplexStream, subtype: u32) {
    expect(server, &subtype.to_be_bytes()).await;
    write(server, &[1]).await;
    expect(server, b"hello").await;
    write(server, b"tls!!").await;
}

#[tokio::test]
async fn vencrypt_x509_vnc_upgrades_to_tls_before_the_challenge() {
    let (client, mut server) = pipe();
    let (_, _, info) = connect_as(client, over_tls(None, "password"), async {
        offer_vencrypt(&mut server, &[19, 2], &[258, 260, 261, 2]).await;
        start_tls(&mut server, 261).await;
        write(&mut server, &challenge()).await;
        expect(&mut server, &DES_RESPONSE).await;
        write(&mut server, &[0, 0, 0, 0]).await;
        finish_init(&mut server, 8, 6, "tls").await;
    })
    .await
    .unwrap();
    assert_eq!(info.security, Security::VencryptX509);
}

#[tokio::test]
async fn vencrypt_x509_plain_sends_the_username_and_password_over_tls() {
    let (client, mut server) = pipe();
    let (_, _, info) = connect_as(client, over_tls(Some("bob"), "pw"), async {
        offer_vencrypt(&mut server, &[19, 2], &[262, 260]).await;
        start_tls(&mut server, 262).await;
        expect(&mut server, b"\0\0\0\x03\0\0\0\x02bobpw").await;
        write(&mut server, &[0, 0, 0, 0]).await;
        finish_init(&mut server, 8, 6, "plain").await;
    })
    .await
    .unwrap();
    assert_eq!(info.security, Security::VencryptX509);
}

#[tokio::test]
async fn vencrypt_x509_none_still_reads_the_security_result() {
    let (client, mut server) = pipe();
    let (_, _, info) = connect_as(client, over_tls(None, ""), async {
        offer_vencrypt(&mut server, &[19, 2], &[262, 260]).await;
        start_tls(&mut server, 260).await;
        write(&mut server, &[0, 0, 0, 0]).await;
        finish_init(&mut server, 8, 6, "none").await;
    })
    .await
    .unwrap();
    assert_eq!(info.security, Security::VencryptX509);
}

#[tokio::test]
async fn vencrypt_without_x509_falls_back_to_plain_vnc_auth_inside_it() {
    let (client, mut server) = pipe();
    let (_, _, info) = connect_as(client, over_tls(None, "password"), async {
        offer_vencrypt(&mut server, &[19, 2], &[258, 2]).await;
        expect(&mut server, &2u32.to_be_bytes()).await;
        write(&mut server, &challenge()).await;
        expect(&mut server, &DES_RESPONSE).await;
        write(&mut server, &[0, 0, 0, 0]).await;
        finish_init(&mut server, 8, 6, "fallback").await;
    })
    .await
    .unwrap();
    assert_eq!(info.security, Security::VncPassword);
}

#[tokio::test]
async fn vencrypt_with_only_anonymous_tls_says_whether_another_type_is_left() {
    for (types, other) in [(&[19, 2][..], true), (&[19][..], false)] {
        let (client, mut server) = pipe();
        let result = connect_as(client, over_tls(Some("bob"), "pw"), async {
            offer_vencrypt(&mut server, types, &[257, 258, 259]).await;
        })
        .await;
        assert!(matches!(
            result,
            Err(DesktopError::VencryptUnusable { fallback, reason })
                if fallback == other && reason.contains("anonymous TLS (257, 258, 259)")
        ));
    }
}

#[tokio::test]
async fn a_host_with_a_trusted_certificate_never_signs_in_without_tls() {
    for (types, subtypes) in [(&[2][..], &[][..]), (&[19, 2][..], &[258u32, 2][..])] {
        let (client, mut server) = pipe();
        let login = Auth {
            require_tls: true,
            ..over_tls(None, "pw")
        };
        let result = connect_as(client, login, async {
            if subtypes.is_empty() {
                banner(&mut server, b"RFB 003.008\n").await;
                write(&mut server, &[1, 2]).await;
            } else {
                offer_vencrypt(&mut server, types, subtypes).await;
            }
        })
        .await;
        let reason = match result {
            Err(DesktopError::Unsupported(reason)) => reason,
            Err(DesktopError::VencryptUnusable {
                fallback: false,
                reason,
            }) => reason,
            other => panic!("expected a refusal, got {:?}", other.map(|_| ())),
        };
        assert!(reason.contains("certificate is trusted"));
    }
}

#[tokio::test]
async fn vencrypt_needs_version_0_2() {
    let (client, mut server) = pipe();
    let result = connect_as(client, over_tls(None, "pw"), async {
        banner(&mut server, b"RFB 003.008\n").await;
        write(&mut server, &[1, 19]).await;
        expect(&mut server, &[19]).await;
        write(&mut server, &[0, 1]).await;
    })
    .await;
    assert!(matches!(
        result,
        Err(DesktopError::VencryptUnusable { fallback: false, reason }) if reason.contains("VeNCrypt 0.1")
    ));
}

#[tokio::test]
async fn ard_is_chosen_over_vnc_auth_when_the_host_has_a_username() {
    let (client, mut server) = pipe();
    let login = Auth {
        username: Some("alice".to_owned()),
        ..auth(Some("pw"), &NO_ANSWER)
    };
    let (_, _, info) = connect_as(client, login, async {
        write(&mut server, b"RFB 003.889\n").await;
        expect(&mut server, b"RFB 003.008\n").await;
        write(&mut server, &[2, 2, 30]).await;
        expect(&mut server, &[30]).await;
        write(&mut server, &[0, 3, 0, 16, 0x7f]).await;
        write(&mut server, &[0xff; 15]).await;
        write(&mut server, &[0; 15]).await;
        write(&mut server, &[243]).await;
        let mut reply = [0; 128 + 16];
        within(server.read_exact(&mut reply)).await.unwrap();
        write(&mut server, &[0, 0, 0, 0]).await;
        finish_init(&mut server, 8, 6, "mac").await;
    })
    .await
    .unwrap();
    assert_eq!(info.security, Security::Ard);
}

#[tokio::test]
async fn raw_update_paints_and_the_next_request_waits_for_the_ack() {
    let mut s = session(4, 2).await;
    let pixels = [10, 20, 30, 0, 40, 50, 60, 7];
    write(
        &mut s.server,
        &updates(&[(Rect::new(1, 1, 2, 1), wire::RAW, &pixels)]),
    )
    .await;
    let frame = recv(&mut s.recorded.frames).await;
    assert_eq!(
        parse_frame(&frame),
        [(
            Rect::new(1, 1, 2, 1),
            vec![10, 20, 30, 255, 40, 50, 60, 255]
        )]
    );
    s.assert_no_request().await;
    s.screen.ack();
    expect(&mut s.server, &request(true, 4, 2)).await;
}

#[tokio::test]
async fn copy_rect_moves_pixels() {
    let mut s = session(3, 1).await;
    let pixel = [1, 2, 3, 0];
    write(
        &mut s.server,
        &updates(&[
            (Rect::new(0, 0, 1, 1), wire::RAW, &pixel),
            (Rect::new(2, 0, 1, 1), wire::COPY_RECT, &[0, 0, 0, 0]),
        ]),
    )
    .await;
    let frame = recv(&mut s.recorded.frames).await;
    let rects: Vec<Rect> = parse_frame(&frame).into_iter().map(|(r, _)| r).collect();
    assert_eq!(rects, [Rect::new(0, 0, 1, 1), Rect::new(2, 0, 1, 1)]);
    assert_eq!(
        s.pixels(0, 0, 3),
        [1, 2, 3, 255, 0, 0, 0, 255, 1, 2, 3, 255]
    );
}

#[tokio::test]
async fn zrle_keeps_one_inflate_stream_across_updates() {
    let mut s = session(2, 1).await;
    let mut stream = Compress::new(Compression::default(), true);
    for color in [[1, 2, 3], [4, 5, 6]] {
        let mut tile = vec![1];
        tile.extend_from_slice(&color);
        let body = string(&compress(&mut stream, &tile));
        write(
            &mut s.server,
            &updates(&[(Rect::new(0, 0, 2, 1), wire::ZRLE, &body)]),
        )
        .await;
        recv(&mut s.recorded.frames).await;
        let [r, g, b] = color;
        assert_eq!(s.pixels(0, 0, 2), [r, g, b, 255, r, g, b, 255]);
        s.screen.ack();
        expect(&mut s.server, &request(true, 2, 1)).await;
    }
}

#[tokio::test]
async fn forwards_bell_and_latin1_clipboard_and_skips_colour_maps() {
    let mut s = session(2, 2).await;
    let mut messages = vec![1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 2, 3, 0, 0, 0];
    messages.extend_from_slice(&string(&[b'c', b'a', b'f', 0xe9]));
    write(&mut s.server, &messages).await;
    assert_eq!(recv(&mut s.recorded.events).await, ServerEvent::Bell);
    assert_eq!(
        recv(&mut s.recorded.events).await,
        ServerEvent::Clipboard("café".to_owned())
    );
}

#[tokio::test]
async fn oversized_cut_text_is_skipped_and_the_session_reads_on() {
    let mut s = session(2, 2).await;
    let len = crate::MAX_CLIPBOARD_BYTES + 1;
    let mut messages = vec![3, 0, 0, 0];
    messages.extend_from_slice(&string(&vec![b'a'; len]));
    messages.push(2);
    write(&mut s.server, &messages).await;
    assert_eq!(
        recv(&mut s.recorded.events).await,
        ServerEvent::ClipboardTooLarge { bytes: len }
    );
    assert_eq!(recv(&mut s.recorded.events).await, ServerEvent::Bell);
    assert!(!s.task.is_finished());
}

#[tokio::test]
async fn local_clipboard_over_the_cap_is_not_sent() {
    let mut s = session(2, 2).await;
    let len = crate::MAX_CLIPBOARD_BYTES + 1;
    s.commands
        .send(Command::Clipboard("a".repeat(len)))
        .await
        .unwrap();
    s.commands
        .send(Command::Clipboard("x".to_owned()))
        .await
        .unwrap();
    expect(&mut s.server, &[6, 0, 0, 0, 0, 0, 0, 1, b'x']).await;
    assert_eq!(
        recv(&mut s.recorded.events).await,
        ServerEvent::ClipboardTooLarge { bytes: len }
    );
}

#[tokio::test]
async fn cursor_shape_becomes_rgba_with_mask_alpha() {
    let mut s = session(4, 4).await;
    let mut body: Vec<u8> = (1..=16).collect();
    body.extend_from_slice(&[0b1000_0000, 0b0100_0000]);
    write(
        &mut s.server,
        &updates(&[(Rect::new(1, 0, 2, 2), wire::CURSOR, &body)]),
    )
    .await;
    assert_eq!(
        recv(&mut s.recorded.events).await,
        ServerEvent::Cursor(CursorImage {
            width: 2,
            height: 2,
            hot_x: 1,
            hot_y: 0,
            rgba: vec![1, 2, 3, 255, 5, 6, 7, 0, 9, 10, 11, 0, 13, 14, 15, 255],
        })
    );
    expect(&mut s.server, &request(true, 4, 4)).await;
    assert!(s.recorded.frames.try_recv().is_err());
}

#[tokio::test]
async fn desktop_size_resizes_and_requests_the_full_screen() {
    let mut s = session(4, 2).await;
    write(
        &mut s.server,
        &update(
            u16::MAX,
            &[
                (Rect::new(0, 0, 3, 5), wire::DESKTOP_SIZE, &[]),
                (Rect::default(), wire::LAST_RECT, &[]),
            ],
        ),
    )
    .await;
    assert_eq!(
        recv(&mut s.recorded.events).await,
        ServerEvent::Resized {
            width: 3,
            height: 5
        }
    );
    let frame = recv(&mut s.recorded.frames).await;
    assert_eq!(
        parse_frame(&frame),
        [(Rect::new(0, 0, 3, 5), [0, 0, 0, 255].repeat(15))]
    );
    s.screen.ack();
    expect(&mut s.server, &request(false, 3, 5)).await;
}

#[tokio::test]
async fn sends_inputs_and_clipboard() {
    let mut s = session(10, 10).await;
    let key = |key: &str, down| Input::Key {
        code: "KeyA".to_owned(),
        key: key.to_owned(),
        down,
    };
    s.commands
        .send(Command::Input(vec![
            key("a", true),
            key("A", false),
            Input::Pointer {
                x: 5,
                y: 6,
                buttons: 1,
            },
        ]))
        .await
        .unwrap();
    s.commands
        .send(Command::Clipboard("hé€".to_owned()))
        .await
        .unwrap();
    expect(
        &mut s.server,
        &[
            4, 1, 0, 0, 0, 0, 0, 0x61, 4, 0, 0, 0, 0, 0, 0, 0x61, 5, 1, 0, 5, 0, 6, 6, 0, 0, 0, 0,
            0, 0, 2, b'h', 0xe9,
        ],
    )
    .await;
}

#[tokio::test]
async fn hidden_screen_stops_requesting_updates() {
    let mut s = session(2, 2).await;
    s.screen.set_visible(false);
    write(&mut s.server, &updates(&[])).await;
    s.assert_no_request().await;
    assert!(s.recorded.frames.try_recv().is_err());
    s.screen.set_visible(true);
    expect(&mut s.server, &request(true, 2, 2)).await;
}

#[tokio::test]
async fn ends_cleanly_when_the_server_closes() {
    let s = session(2, 2).await;
    drop(s.server);
    assert!(within(s.task).await.unwrap().is_ok());
}

#[tokio::test]
async fn ends_cleanly_when_the_commands_close() {
    let s = session(2, 2).await;
    drop(s.commands);
    assert!(within(s.task).await.unwrap().is_ok());
}

#[tokio::test]
async fn a_truncated_update_is_an_error() {
    let mut s = session(2, 2).await;
    write(&mut s.server, &[0, 0, 0, 1, 0]).await;
    drop(s.server);
    assert!(matches!(
        within(s.task).await.unwrap(),
        Err(DesktopError::Io(_))
    ));
}

fn extended_desktop_size(reason: u16, status: u16, width: u16, height: u16) -> Vec<u8> {
    let mut screen = vec![1, 0, 0, 0, 0, 0, 0, 7, 0, 0, 0, 0];
    screen.extend_from_slice(&width.to_be_bytes());
    screen.extend_from_slice(&height.to_be_bytes());
    screen.extend_from_slice(&[0, 0, 0, 3]);
    let rect = Rect::new(reason, status, width, height);
    updates(&[(rect, wire::EXTENDED_DESKTOP_SIZE, &screen)])
}

#[tokio::test]
async fn set_desktop_size_waits_for_support_and_handles_the_reply() {
    let mut s = session(4, 2).await;
    s.commands
        .send(Command::Resize {
            width: 6,
            height: 3,
            scale: 100,
        })
        .await
        .unwrap();
    s.commands
        .send(Command::Clipboard("x".to_owned()))
        .await
        .unwrap();
    expect(&mut s.server, &[6, 0, 0, 0, 0, 0, 0, 1, b'x']).await;

    write(&mut s.server, &extended_desktop_size(0, 0, 4, 2)).await;
    assert_eq!(
        recv(&mut s.recorded.events).await,
        ServerEvent::ResizeSupported
    );
    expect(&mut s.server, &request(true, 4, 2)).await;

    s.commands
        .send(Command::Resize {
            width: 6,
            height: 3,
            scale: 100,
        })
        .await
        .unwrap();
    let mut set = Vec::new();
    wire::set_desktop_size(&mut set, 6, 3, wire::Layout { id: 7, flags: 3 });
    expect(&mut s.server, &set).await;

    write(&mut s.server, &extended_desktop_size(1, 1, 4, 2)).await;
    assert_eq!(
        recv(&mut s.recorded.events).await,
        ServerEvent::ResizeRejected
    );
    expect(&mut s.server, &request(true, 4, 2)).await;
    assert_eq!(s.screen.with(|fb| fb.size()), (4, 2));

    write(&mut s.server, &extended_desktop_size(1, 0, 6, 3)).await;
    assert_eq!(
        recv(&mut s.recorded.events).await,
        ServerEvent::Resized {
            width: 6,
            height: 3
        }
    );
    recv(&mut s.recorded.frames).await;
    s.screen.ack();
    expect(&mut s.server, &request(false, 6, 3)).await;
    assert!(s.recorded.events.try_recv().is_err());
}

#[tokio::test]
async fn keys_carry_scancodes_once_the_server_acks_qemu_key_events() {
    let mut s = session(2, 2).await;
    let press = || {
        Command::Input(vec![Input::Key {
            code: "KeyA".to_owned(),
            key: "a".to_owned(),
            down: true,
        }])
    };
    s.commands.send(press()).await.unwrap();
    expect(&mut s.server, &[4, 1, 0, 0, 0, 0, 0, 0x61]).await;
    write(
        &mut s.server,
        &updates(&[(Rect::default(), wire::QEMU_KEYS, &[])]),
    )
    .await;
    expect(&mut s.server, &request(true, 2, 2)).await;
    s.commands.send(press()).await.unwrap();
    expect(&mut s.server, &[255, 0, 0, 1, 0, 0, 0, 0x61, 0, 0, 0, 0x1e]).await;
}

struct Live {
    info: ConnectInfo,
    screen: Screen<Framebuffer>,
    commands: mpsc::Sender<Command>,
    recorded: Recorded,
    task: JoinHandle<Result<(), DesktopError>>,
}

async fn live(encoding: Option<i32>) -> Live {
    let addr = std::env::var("VOLTIUS_VNC_TEST_ADDR").expect("VOLTIUS_VNC_TEST_ADDR");
    let password = std::env::var("VOLTIUS_VNC_TEST_PASSWORD").ok();
    let tcp = tokio::net::TcpStream::connect(&addr).await.unwrap();
    tcp.set_nodelay(true).unwrap();
    let login = auth(password.as_deref(), &NO_ANSWER);
    let connect = Vnc::connect(Box::new(tcp), login, Duration::from_secs(10));
    let (mut vnc, framebuffer, info) = connect.await.unwrap();
    assert!(info.width > 0 && info.height > 0);
    if let Some(encoding) = encoding {
        let mut only = Vec::new();
        wire::force_encoding(&mut only, encoding);
        wire::send(&mut vnc.io, &only).await.unwrap();
    }
    let (sink, recorded) = recorder();
    let screen = Screen::new(framebuffer, sink);
    let (commands, rx) = mpsc::channel(8);
    let task = tokio::spawn(vnc.run(screen.clone(), rx));
    Live {
        info,
        screen,
        commands,
        recorded,
        task,
    }
}

impl Live {
    async fn first_frame(&mut self) {
        let rects = parse_frame(&recv(&mut self.recorded.frames).await);
        let bounds = rects.iter().fold(rects[0].0, |all, (r, _)| all.union(r));
        assert_eq!(bounds, Rect::new(0, 0, self.info.width, self.info.height));
        assert!(rects
            .iter()
            .any(|(_, rgba)| rgba.chunks_exact(4).any(|p| p[..3] != [0, 0, 0])));
        self.screen.ack();
    }

    async fn next_frame(&mut self) {
        recv(&mut self.recorded.frames).await;
        self.screen.ack();
    }

    async fn event(&mut self, wanted: impl Fn(&ServerEvent) -> bool) {
        within(async {
            loop {
                tokio::select! {
                    Some(event) = self.recorded.events.recv() => if wanted(&event) { return },
                    Some(_) = self.recorded.frames.recv() => self.screen.ack(),
                }
            }
        })
        .await;
    }

    async fn close(self) {
        drop(self.commands);
        within(self.task).await.unwrap().unwrap();
    }
}

#[tokio::test]
#[ignore = "needs a VNC server: set VOLTIUS_VNC_TEST_ADDR and VOLTIUS_VNC_TEST_PASSWORD"]
async fn live_vnc_server() {
    let mut live = live(None).await;
    live.first_frame().await;

    let key = |down| Input::Key {
        code: "KeyA".to_owned(),
        key: "a".to_owned(),
        down,
    };
    let pointer = |buttons| Input::Pointer {
        x: 20,
        y: 20,
        buttons,
    };
    live.commands
        .send(Command::Input(vec![
            key(true),
            key(false),
            pointer(0),
            pointer(1),
            pointer(0),
            Input::Wheel { dx: 0, dy: 1 },
        ]))
        .await
        .unwrap();
    live.commands
        .send(Command::Clipboard("voltius".to_owned()))
        .await
        .unwrap();
    live.next_frame().await;
    live.close().await;
}

#[tokio::test]
#[ignore = "needs a VNC server: set VOLTIUS_VNC_TEST_ADDR and VOLTIUS_VNC_TEST_PASSWORD"]
async fn live_vnc_server_in_each_encoding() {
    for encoding in [wire::TIGHT, wire::HEXTILE, wire::RRE] {
        let mut live = live(Some(encoding)).await;
        live.first_frame().await;
        live.next_frame().await;
        live.close().await;
    }
}

#[tokio::test]
#[ignore = "needs a VNC server: set VOLTIUS_VNC_TEST_ADDR and VOLTIUS_VNC_TEST_PASSWORD"]
async fn live_vnc_server_resizes_on_request() {
    let mut live = live(None).await;
    live.event(|e| *e == ServerEvent::ResizeSupported).await;
    let (width, height) = (live.info.width, live.info.height);
    for (width, height) in [(1024, 768), (width, height)] {
        live.commands
            .send(Command::Resize {
                width,
                height,
                scale: 100,
            })
            .await
            .unwrap();
        live.event(move |e| *e == ServerEvent::Resized { width, height })
            .await;
    }
    live.close().await;
}
