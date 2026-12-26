use std::time::Duration;

use serialport::{FlowControl, SerialPort};

use super::connect::{
    generation_is_current, send_break, set_line, with_session, write_all_retrying, SerialLine,
    SerialLines, SerialSessionManager,
};

const LINES: SerialLines = SerialLines {
    dtr: true,
    rts: true,
};

fn open_port() -> Box<dyn serialport::SerialPort> {
    let (port, _peer) = serialport::TTYPort::pair().expect("pty pair");
    Box::new(port)
}

// Reopening a port leaves the previous read thread alive on its cloned fd. It
// has to notice a newer generation owns the id and stop, or two threads split
// the device's output between them (#192 made this reachable from a button).
#[test]
fn reopening_a_session_supersedes_the_previous_generation() {
    let manager = SerialSessionManager::new();

    let first = manager.insert("s1", open_port(), LINES);
    assert!(generation_is_current(&manager.sessions, "s1", first));

    let second = manager.insert("s1", open_port(), LINES);
    assert!(!generation_is_current(&manager.sessions, "s1", first));
    assert!(generation_is_current(&manager.sessions, "s1", second));
}

#[test]
fn a_removed_session_is_no_longer_current() {
    let manager = SerialSessionManager::new();
    let generation = manager.insert("s1", open_port(), LINES);

    manager.remove("s1");

    assert!(!generation_is_current(&manager.sessions, "s1", generation));
}

// Process exit closes fds without TIOCNXCL, and a pty keeps that flag while its master lives.
#[test]
fn releasing_every_session_lets_the_device_be_opened_again() {
    let (_master, slave) = serialport::TTYPort::pair().expect("pty pair");
    let path = slave.name().expect("slave path");
    let open = || serialport::new(&path, 115_200).open();
    let manager = SerialSessionManager::new();
    manager.insert("s1", open().expect("first open"), LINES);
    assert!(
        open().is_err(),
        "an exclusive port must refuse a second open"
    );

    manager.release_all();

    assert!(open().is_ok());
}

#[test]
fn a_posix_open_reports_both_lines_raised_whatever_the_flow_control() {
    for flow in [
        FlowControl::None,
        FlowControl::Software,
        FlowControl::Hardware,
    ] {
        assert_eq!(SerialLines::on_open(false, flow), LINES);
    }
}

#[test]
fn a_windows_open_reports_dtr_low_and_rts_only_for_hardware_flow() {
    let lowered = SerialLines {
        dtr: false,
        rts: false,
    };
    assert_eq!(SerialLines::on_open(true, FlowControl::None), lowered);
    assert_eq!(SerialLines::on_open(true, FlowControl::Software), lowered);
    assert_eq!(
        SerialLines::on_open(true, FlowControl::Hardware),
        SerialLines {
            dtr: false,
            rts: true
        }
    );
}

// A pty has no modem lines and refuses TIOCMBIS; the UI must not show a flip that never happened.
#[test]
fn a_line_write_the_device_rejects_keeps_the_recorded_state() {
    let manager = SerialSessionManager::new();
    manager.insert("s1", open_port(), LINES);

    assert!(set_line(&manager.sessions, "s1", SerialLine::Dtr, false).is_err());
    let recorded = with_session(&manager.sessions, "s1", |s| Ok(s.lines)).unwrap();
    assert_eq!(recorded, LINES);
}

#[test]
fn line_control_on_an_unknown_session_is_an_error() {
    let manager = SerialSessionManager::new();

    assert!(set_line(&manager.sessions, "nope", SerialLine::Dtr, false).is_err());
    assert!(send_break(&manager.sessions, "nope", Duration::ZERO).is_err());
}

struct Throttled {
    stalls: usize,
    sink: Vec<u8>,
}

impl std::io::Write for Throttled {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if self.stalls > 0 {
            self.stalls -= 1;
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        let n = buf.len().min(4096);
        self.sink.extend_from_slice(&buf[..n]);
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[test]
fn a_paste_larger_than_the_tx_buffer_is_written_whole_across_timeouts() {
    let data = vec![7u8; 9000];
    let mut port = Throttled {
        stalls: 3,
        sink: Vec::new(),
    };

    write_all_retrying(&mut port, &data, || true).expect("write");

    assert_eq!(port.sink, data);
}

#[test]
fn a_retrying_write_stops_once_the_session_is_gone() {
    let mut port = Throttled {
        stalls: usize::MAX,
        sink: Vec::new(),
    };

    let result = write_all_retrying(&mut port, b"abc", || false);

    assert!(result.is_err());
}
