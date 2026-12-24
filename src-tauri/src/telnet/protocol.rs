//! The Telnet protocol (RFC 854) as a state machine without I/O: bytes from the
//! server go in, terminal output and the replies to send back come out. State is
//! kept across reads, so a command split over two TCP segments still parses.

pub(crate) const IAC: u8 = 255;
const DONT: u8 = 254;
const DO: u8 = 253;
const WONT: u8 = 252;
const WILL: u8 = 251;
const SB: u8 = 250;
const SE: u8 = 240;

const CR: u8 = b'\r';
const LF: u8 = b'\n';
const NUL: u8 = 0;

const BINARY: u8 = 0;
const ECHO: u8 = 1;
const SGA: u8 = 3;
const TTYPE: u8 = 24;
const NAWS: u8 = 31;

const TTYPE_IS: u8 = 0;
const TTYPE_SEND: u8 = 1;

/// A server sending an endless subnegotiation must not grow this without bound.
const MAX_SUBNEGOTIATION: usize = 1024;

pub(crate) const TERMINAL_TYPE: &str = "XTERM-256COLOR";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    Data,
    /// A CR arrived; in NVT mode a NUL right after it is padding.
    DataCr,
    Iac,
    Negotiate(u8),
    SubOption,
    Sub,
    SubIac,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Received {
    /// What goes to the terminal.
    pub output: Vec<u8>,
    /// What goes back to the server.
    pub reply: Vec<u8>,
}

pub(crate) struct Telnet {
    state: State,
    sub_option: u8,
    sub: Vec<u8>,
    sub_overflow: bool,
    /// Options this side has agreed to perform (our WILL was accepted or we answered DO).
    local: [bool; 256],
    /// Options the server performs (we answered its WILL with DO).
    remote: [bool; 256],
    /// Our own WILL is out and unanswered: the server's DO or DONT settles it, unacknowledged.
    asked_local: [bool; 256],
    /// Our own DO is out and unanswered: the server's WILL or WONT settles it, unacknowledged.
    asked_remote: [bool; 256],
    cols: u16,
    rows: u16,
}

impl Telnet {
    pub(crate) fn new(cols: u16, rows: u16) -> Self {
        Self {
            state: State::Data,
            sub_option: 0,
            sub: Vec::new(),
            sub_overflow: false,
            local: [false; 256],
            remote: [false; 256],
            asked_local: [false; 256],
            asked_remote: [false; 256],
            cols,
            rows,
        }
    }

    /// Whether the server agreed to echo, which is when a password prompt hides input.
    #[cfg(test)]
    pub(crate) fn server_echoes(&self) -> bool {
        self.remote[ECHO as usize]
    }

    /// Opens the negotiation the way BSD telnet does on the Telnet port: ask the server to
    /// echo and suppress go-ahead, offer the terminal type and window size.
    pub(crate) fn start(&mut self) -> Vec<u8> {
        let mut out = Vec::new();
        for option in [SGA, ECHO] {
            self.asked_remote[option as usize] = true;
            out.extend_from_slice(&[IAC, DO, option]);
        }
        for option in [TTYPE, NAWS] {
            self.asked_local[option as usize] = true;
            out.extend_from_slice(&[IAC, WILL, option]);
        }
        out
    }

    /// RFC 854's default: until the server agrees to echo, the client echoes what is typed.
    /// While our request for it is still unanswered, the server is assumed to say yes.
    pub(crate) fn echoes_locally(&self) -> bool {
        let echo = ECHO as usize;
        !self.remote[echo] && !self.asked_remote[echo]
    }

    pub(crate) fn receive(&mut self, bytes: &[u8]) -> Received {
        let mut received = Received::default();
        for &byte in bytes {
            self.state = self.step(byte, &mut received);
        }
        received
    }

    fn step(&mut self, byte: u8, out: &mut Received) -> State {
        match self.state {
            State::Data | State::DataCr => {
                let after_cr = self.state == State::DataCr;
                if byte == IAC {
                    return State::Iac;
                }
                if after_cr && byte == NUL && !self.remote[BINARY as usize] {
                    return State::Data;
                }
                out.output.push(byte);
                if byte == CR {
                    State::DataCr
                } else {
                    State::Data
                }
            }
            State::Iac => match byte {
                IAC => {
                    out.output.push(IAC);
                    State::Data
                }
                WILL | WONT | DO | DONT => State::Negotiate(byte),
                SB => State::SubOption,
                // NOP, GA, AYT and the other bare commands carry nothing for a terminal.
                _ => State::Data,
            },
            State::Negotiate(command) => {
                self.negotiate(command, byte, &mut out.reply);
                State::Data
            }
            // A broken server: drop the subnegotiation and read the IAC as a command.
            State::SubOption if byte == IAC => State::Iac,
            State::SubOption => {
                self.sub_option = byte;
                self.sub.clear();
                self.sub_overflow = false;
                State::Sub
            }
            State::Sub => {
                if byte == IAC {
                    State::SubIac
                } else {
                    self.push_sub(byte);
                    State::Sub
                }
            }
            State::SubIac => match byte {
                SE => {
                    if !self.sub_overflow {
                        self.subnegotiation(&mut out.reply);
                    }
                    State::Data
                }
                IAC => {
                    self.push_sub(IAC);
                    State::Sub
                }
                // A malformed IAC inside SB: end the subnegotiation and drop it.
                _ => State::Data,
            },
        }
    }

    fn push_sub(&mut self, byte: u8) {
        if self.sub.len() < MAX_SUBNEGOTIATION {
            self.sub.push(byte);
        } else {
            self.sub_overflow = true;
        }
    }

    /// RFC 854's rule against loops: answer only a request that changes an option's state,
    /// and never the answer to a request of our own.
    fn negotiate(&mut self, command: u8, option: u8, reply: &mut Vec<u8>) {
        let index = option as usize;
        let asked_remote = std::mem::take(&mut self.asked_remote[index]);
        let asked_local = std::mem::take(&mut self.asked_local[index]);
        match command {
            WILL if self.remote[index] => {}
            WILL if accepts_remote(option) => {
                self.remote[index] = true;
                if !asked_remote {
                    reply.extend_from_slice(&[IAC, DO, option]);
                }
            }
            WILL => reply.extend_from_slice(&[IAC, DONT, option]),
            WONT if self.remote[index] => {
                self.remote[index] = false;
                reply.extend_from_slice(&[IAC, DONT, option]);
            }
            DO if self.local[index] => {}
            DO if accepts_local(option) => {
                self.local[index] = true;
                if !asked_local {
                    reply.extend_from_slice(&[IAC, WILL, option]);
                }
                if option == NAWS {
                    self.window_size(reply);
                }
            }
            DO => reply.extend_from_slice(&[IAC, WONT, option]),
            DONT if self.local[index] => {
                self.local[index] = false;
                reply.extend_from_slice(&[IAC, WONT, option]);
            }
            _ => {}
        }
        // A request of ours stays open until the server answers that side of the option.
        if !matches!(command, WILL | WONT) {
            self.asked_remote[index] |= asked_remote;
        }
        if !matches!(command, DO | DONT) {
            self.asked_local[index] |= asked_local;
        }
    }

    fn subnegotiation(&mut self, reply: &mut Vec<u8>) {
        if self.sub_option == TTYPE
            && self.local[TTYPE as usize]
            && self.sub.first() == Some(&TTYPE_SEND)
        {
            reply.extend_from_slice(&[IAC, SB, TTYPE, TTYPE_IS]);
            reply.extend_from_slice(TERMINAL_TYPE.as_bytes());
            reply.extend_from_slice(&[IAC, SE]);
        }
    }

    fn window_size(&self, reply: &mut Vec<u8>) {
        reply.extend_from_slice(&[IAC, SB, NAWS]);
        for half in [self.cols, self.rows] {
            for byte in half.to_be_bytes() {
                reply.push(byte);
                if byte == IAC {
                    reply.push(IAC);
                }
            }
        }
        reply.extend_from_slice(&[IAC, SE]);
    }

    /// Records the terminal's size and returns the NAWS update, if the server asked for one.
    pub(crate) fn resize(&mut self, cols: u16, rows: u16) -> Vec<u8> {
        let mut reply = Vec::new();
        if (cols, rows) == (self.cols, self.rows) {
            return reply;
        }
        self.cols = cols;
        self.rows = rows;
        if self.local[NAWS as usize] {
            self.window_size(&mut reply);
        }
        reply
    }

    /// Encodes what the user typed: IAC doubled, and outside binary mode a bare CR
    /// followed by NUL, as RFC 854 requires of the network virtual terminal.
    pub(crate) fn encode_input(&mut self, input: &[u8]) -> Vec<u8> {
        let binary = self.local[BINARY as usize];
        let mut encoded = Vec::with_capacity(input.len() + 1);
        for (i, &byte) in input.iter().enumerate() {
            if byte == IAC {
                encoded.extend_from_slice(&[IAC, IAC]);
                continue;
            }
            encoded.push(byte);
            if byte == CR && !binary && input.get(i + 1) != Some(&LF) {
                encoded.push(NUL);
            }
        }
        encoded
    }
}

/// What the terminal shows for typed input while the client echoes: a CR starts a new
/// line, a backspace or DEL rubs out the last character, other control bytes stay unseen.
pub(crate) fn local_echo(input: &[u8]) -> Vec<u8> {
    let mut shown = Vec::with_capacity(input.len());
    for &byte in input {
        match byte {
            CR => shown.extend_from_slice(b"\r\n"),
            0x08 | 0x7f => shown.extend_from_slice(b"\x08 \x08"),
            LF | NUL => {}
            0x20.. => shown.push(byte),
            _ => {}
        }
    }
    shown
}

/// The server may echo, suppress go-ahead and send binary; it may do nothing else.
fn accepts_remote(option: u8) -> bool {
    matches!(option, BINARY | ECHO | SGA)
}

/// This side reports its terminal type and window size, suppresses go-ahead and
/// sends binary; it never echoes.
fn accepts_local(option: u8) -> bool {
    matches!(option, BINARY | SGA | TTYPE | NAWS)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn telnet() -> Telnet {
        Telnet::new(80, 24)
    }

    #[test]
    fn opening_the_negotiation_asks_once_and_does_not_acknowledge_the_answers() {
        let mut t = Telnet::new(80, 24);
        assert_eq!(
            t.start(),
            [IAC, DO, SGA, IAC, DO, ECHO, IAC, WILL, TTYPE, IAC, WILL, NAWS]
        );
        let got = t.receive(&[IAC, WILL, SGA, IAC, WILL, ECHO, IAC, DO, TTYPE]);
        assert!(
            got.reply.is_empty(),
            "answers to our own requests: {:?}",
            got.reply
        );
        assert!(t.server_echoes());
        assert_eq!(
            t.receive(&[IAC, DO, NAWS]).reply,
            [IAC, SB, NAWS, 0, 80, 0, 24, IAC, SE],
            "the size follows, without a second WILL"
        );
    }

    #[test]
    fn a_refused_request_is_settled_without_a_reply_and_the_client_echoes() {
        let mut t = telnet();
        t.start();
        assert!(!t.echoes_locally(), "waiting for the server's answer");
        assert!(t
            .receive(&[IAC, WONT, ECHO, IAC, DONT, NAWS])
            .reply
            .is_empty());
        assert!(t.echoes_locally());
        assert_eq!(
            t.receive(&[IAC, WILL, ECHO]).reply,
            [IAC, DO, ECHO],
            "a later offer is a new request"
        );
        assert!(!t.echoes_locally());
    }

    #[test]
    fn without_negotiation_the_client_echoes() {
        assert!(telnet().echoes_locally());
    }

    #[test]
    fn local_echo_shows_text_new_lines_and_rub_outs() {
        assert_eq!(local_echo(b"ab\rc"), b"ab\r\nc");
        assert_eq!(local_echo(&[b'x', 0x7f, 0x03, 0x1b]), b"x\x08 \x08");
    }

    #[test]
    fn an_iac_right_after_sb_is_read_as_a_command() {
        let got = telnet().receive(&[IAC, SB, IAC, WILL, ECHO, b'k']);
        assert_eq!(got.reply, [IAC, DO, ECHO]);
        assert_eq!(got.output, b"k");
    }

    #[test]
    fn plain_text_passes_through() {
        let got = telnet().receive(b"login: ");
        assert_eq!(got.output, b"login: ");
        assert!(got.reply.is_empty());
    }

    #[test]
    fn an_escaped_iac_is_one_data_byte() {
        let got = telnet().receive(&[b'a', IAC, IAC, b'b']);
        assert_eq!(got.output, [b'a', IAC, b'b']);
    }

    #[test]
    fn accepts_echo_and_suppress_go_ahead_from_the_server() {
        let mut t = telnet();
        let got = t.receive(&[IAC, WILL, ECHO, IAC, WILL, SGA]);
        assert_eq!(got.reply, [IAC, DO, ECHO, IAC, DO, SGA]);
        assert!(got.output.is_empty());
        assert!(t.server_echoes());
    }

    #[test]
    fn refuses_options_it_does_not_know() {
        let got = telnet().receive(&[IAC, WILL, 39, IAC, DO, 39, IAC, DO, ECHO]);
        assert_eq!(got.reply, [IAC, DONT, 39, IAC, WONT, 39, IAC, WONT, ECHO]);
    }

    #[test]
    fn does_not_answer_a_request_for_the_state_it_is_already_in() {
        let mut t = telnet();
        t.receive(&[IAC, WILL, ECHO]);
        assert!(t.receive(&[IAC, WILL, ECHO]).reply.is_empty());
        assert!(t.receive(&[IAC, WONT, SGA]).reply.is_empty());
        assert!(t.receive(&[IAC, DONT, NAWS]).reply.is_empty());
    }

    #[test]
    fn wont_turns_a_remote_option_off_and_is_acknowledged() {
        let mut t = telnet();
        t.receive(&[IAC, WILL, ECHO]);
        assert_eq!(t.receive(&[IAC, WONT, ECHO]).reply, [IAC, DONT, ECHO]);
        assert!(!t.server_echoes());
    }

    #[test]
    fn a_command_split_across_reads_still_parses() {
        let mut t = telnet();
        let first = t.receive(&[b'x', IAC]);
        let second = t.receive(&[WILL]);
        let third = t.receive(&[ECHO, b'y']);
        assert_eq!(first.output, b"x");
        assert!(first.reply.is_empty() && second.reply.is_empty());
        assert_eq!(third.reply, [IAC, DO, ECHO]);
        assert_eq!(third.output, b"y");
    }

    #[test]
    fn sends_the_window_size_when_asked_and_on_resize() {
        let mut t = Telnet::new(132, 43);
        assert_eq!(
            t.receive(&[IAC, DO, NAWS]).reply,
            [IAC, WILL, NAWS, IAC, SB, NAWS, 0, 132, 0, 43, IAC, SE]
        );
        assert_eq!(t.resize(100, 30), [IAC, SB, NAWS, 0, 100, 0, 30, IAC, SE]);
        assert!(
            t.resize(100, 30).is_empty(),
            "same size again sends nothing"
        );
    }

    #[test]
    fn resize_before_naws_was_agreed_sends_nothing_but_is_remembered() {
        let mut t = telnet();
        assert!(t.resize(120, 40).is_empty());
        assert_eq!(
            t.receive(&[IAC, DO, NAWS]).reply,
            [IAC, WILL, NAWS, IAC, SB, NAWS, 0, 120, 0, 40, IAC, SE]
        );
    }

    #[test]
    fn a_window_dimension_of_255_is_escaped() {
        let mut t = Telnet::new(255, 24);
        assert_eq!(
            t.receive(&[IAC, DO, NAWS]).reply,
            [IAC, WILL, NAWS, IAC, SB, NAWS, 0, IAC, IAC, 0, 24, IAC, SE]
        );
    }

    #[test]
    fn answers_the_terminal_type_question_split_across_reads() {
        let mut t = telnet();
        assert_eq!(t.receive(&[IAC, DO, TTYPE]).reply, [IAC, WILL, TTYPE]);
        assert!(t.receive(&[IAC, SB, TTYPE]).reply.is_empty());
        let got = t.receive(&[TTYPE_SEND, IAC, SE, b'$']);
        let mut expected = vec![IAC, SB, TTYPE, TTYPE_IS];
        expected.extend_from_slice(TERMINAL_TYPE.as_bytes());
        expected.extend_from_slice(&[IAC, SE]);
        assert_eq!(got.reply, expected);
        assert_eq!(got.output, b"$");
    }

    #[test]
    fn ignores_the_terminal_type_question_before_agreeing_to_it() {
        let got = telnet().receive(&[IAC, SB, TTYPE, TTYPE_SEND, IAC, SE]);
        assert!(got.reply.is_empty());
        assert!(got.output.is_empty());
    }

    #[test]
    fn an_oversized_subnegotiation_is_dropped_without_leaking_into_output() {
        let mut t = telnet();
        t.receive(&[IAC, DO, TTYPE]);
        let mut bytes = vec![IAC, SB, TTYPE, TTYPE_SEND];
        bytes.extend(std::iter::repeat_n(b'z', MAX_SUBNEGOTIATION * 2));
        bytes.extend_from_slice(&[IAC, SE, b'k']);
        let got = t.receive(&bytes);
        assert!(got.reply.is_empty());
        assert_eq!(got.output, b"k");
    }

    #[test]
    fn bare_commands_are_swallowed() {
        let got = telnet().receive(&[b'a', IAC, 241, IAC, 249, b'b']);
        assert_eq!(got.output, b"ab");
    }

    #[test]
    fn the_nul_after_a_cr_is_padding_even_across_reads() {
        let mut t = telnet();
        assert_eq!(t.receive(b"a\r").output, b"a\r");
        assert_eq!(t.receive(&[NUL, b'b']).output, b"b");
        assert_eq!(t.receive(&[b'c', NUL]).output, [b'c', NUL]);
    }

    #[test]
    fn in_binary_mode_the_nul_after_a_cr_is_data() {
        let mut t = telnet();
        t.receive(&[IAC, WILL, BINARY]);
        assert_eq!(t.receive(&[CR, NUL]).output, [CR, NUL]);
    }

    #[test]
    fn input_doubles_iac_and_pads_a_bare_cr() {
        let mut t = telnet();
        assert_eq!(t.encode_input(&[b'a', IAC, b'b']), [b'a', IAC, IAC, b'b']);
        assert_eq!(t.encode_input(b"ls\r"), b"ls\r\0");
        assert_eq!(t.encode_input(b"x\r\ny"), b"x\r\ny");
    }

    #[test]
    fn a_cr_at_the_end_of_an_input_is_padded_and_a_lone_lf_is_sent_as_is() {
        let mut t = telnet();
        assert_eq!(t.encode_input(b"a\r"), b"a\r\0");
        assert_eq!(t.encode_input(b"\nb"), b"\nb");
    }

    #[test]
    fn in_binary_mode_input_is_sent_raw_apart_from_iac() {
        let mut t = telnet();
        t.receive(&[IAC, DO, BINARY]);
        assert_eq!(t.encode_input(&[CR, IAC]), [CR, IAC, IAC]);
    }
}
