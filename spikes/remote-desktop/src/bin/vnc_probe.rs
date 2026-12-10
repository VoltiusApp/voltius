use std::time::Duration;

use remote_desktop_spike::{dbg_err, env, run_duration, shared_tls_path, Counted, Stats};
use tokio::net::TcpStream;
use vnc::{PixelFormat, Rect, VncConnector, VncEncoding, VncEvent, X11Event};

#[tokio::main(flavor = "current_thread")]
async fn main() {
    shared_tls_path().await;
    let mut stats = Stats::default();
    let encoding = env("VNC_ENCODING", "tight");
    let mut extra = Vec::new();
    let result = run(&mut stats, &encoding, &mut extra).await;
    extra.push(("encoding", encoding));
    std::process::exit(stats.finish("vnc", &extra, result));
}

#[derive(Default)]
struct Framebuffer {
    width: usize,
    data: Vec<u8>,
}

impl Framebuffer {
    fn resize(&mut self, width: u16, height: u16) {
        self.width = width.into();
        self.data = vec![0; self.width * usize::from(height) * 4];
    }

    fn blit(&mut self, r: &Rect, src: &[u8]) {
        let row_len = usize::from(r.width) * 4;
        for row in 0..usize::from(r.height) {
            let d = ((usize::from(r.y) + row) * self.width + usize::from(r.x)) * 4;
            let s = row * row_len;
            if d + row_len <= self.data.len() && s + row_len <= src.len() {
                self.data[d..d + row_len].copy_from_slice(&src[s..s + row_len]);
            }
        }
    }

    fn copy(&mut self, dst: &Rect, src: &Rect) {
        let row_len = usize::from(src.width) * 4;
        let mut tmp = Vec::with_capacity(row_len * usize::from(src.height));
        for row in 0..usize::from(src.height) {
            let s = ((usize::from(src.y) + row) * self.width + usize::from(src.x)) * 4;
            if s + row_len <= self.data.len() {
                tmp.extend_from_slice(&self.data[s..s + row_len]);
            }
        }
        self.blit(dst, &tmp);
    }
}

async fn run(stats: &mut Stats, encoding: &str, extra: &mut Vec<(&'static str, String)>) -> anyhow::Result<()> {
    let preferred = match encoding {
        "zrle" => VncEncoding::Zrle,
        "trle" => VncEncoding::Trle,
        "raw" => VncEncoding::Raw,
        _ => VncEncoding::Tight,
    };
    let tcp = TcpStream::connect(env("VNC_ADDR", "127.0.0.1:5900")).await?;
    tcp.set_nodelay(true)?;
    let mut connector = VncConnector::new(Counted::new(tcp, stats.rx.clone()))
        .set_auth_method(std::future::ready(Ok::<_, vnc::VncError>(env("VNC_PASSWORD", ""))))
        .allow_shared(true)
        .set_pixel_format(PixelFormat::rgba())
        .add_encoding(preferred);
    for e in [
        VncEncoding::CopyRect,
        VncEncoding::Zrle,
        VncEncoding::Raw,
        VncEncoding::CursorPseudo,
        VncEncoding::DesktopSizePseudo,
        VncEncoding::ExtendedDesktopSizePseudo,
        VncEncoding::LastRectPseudo,
    ] {
        if e != preferred {
            connector = connector.add_encoding(e);
        }
    }
    let vnc = connector
        .build()
        .map_err(dbg_err)?
        .try_start()
        .await
        .map_err(dbg_err)?
        .finish()
        .map_err(dbg_err)?;
    stats.connected();

    let mut fb = Framebuffer::default();
    let (mut jpeg, mut cursor, mut copies) = (0u64, 0u64, 0u64);
    let deadline = tokio::time::Instant::now() + run_duration();
    let mut tick = tokio::time::interval(Duration::from_millis(33));
    let outcome = loop {
        tokio::select! {
            _ = tokio::time::sleep_until(deadline) => break Ok(()),
            _ = tick.tick() => {
                if let Err(e) = vnc.input(X11Event::Refresh).await {
                    break Err(dbg_err(e));
                }
            }
            ev = vnc.recv_event() => match ev {
                Ok(VncEvent::SetResolution(s)) => {
                    fb.resize(s.width, s.height);
                    stats.set_size(s.width, s.height);
                }
                Ok(VncEvent::DesktopUpdate(u)) => {
                    if let Some(l) = u.layout {
                        fb.resize(l.width, l.height);
                        stats.set_size(l.width, l.height);
                    }
                }
                Ok(VncEvent::RawImage(r, data)) => {
                    fb.blit(&r, &data);
                    let px = u64::from(r.width) * u64::from(r.height);
                    stats.rect(r.width.into(), r.height.into());
                    stats.update(px);
                }
                Ok(VncEvent::Copy(dst, src)) => {
                    fb.copy(&dst, &src);
                    copies += 1;
                    let px = u64::from(dst.width) * u64::from(dst.height);
                    stats.rect(dst.width.into(), dst.height.into());
                    stats.update(px);
                }
                Ok(VncEvent::JpegImage(r, _)) => {
                    jpeg += 1;
                    stats.rect(r.width.into(), r.height.into());
                    stats.update(u64::from(r.width) * u64::from(r.height));
                }
                Ok(VncEvent::SetCursor(..)) => cursor += 1,
                Ok(VncEvent::Error(e)) => break Err(anyhow::anyhow!(e)),
                Ok(_) => {}
                Err(e) => break Err(dbg_err(e)),
            }
        }
    };
    let _ = vnc.close().await;
    extra.push(("copyrect_events", copies.to_string()));
    extra.push(("jpeg_events", jpeg.to_string()));
    extra.push(("cursor_events", cursor.to_string()));
    extra.push(("server_name", vnc.server_name().to_owned()));
    outcome
}
