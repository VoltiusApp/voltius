//! Telnet has no sign-in of its own: the server asks for a user name and a password
//! as plain text. When the host has them saved, this answers those prompts once each.

/// How much recent output is kept to look for a prompt.
const TAIL: usize = 64;

const USER_PROMPTS: [&str; 4] = ["login:", "username:", "user name:", "user:"];
const PASSWORD_PROMPTS: [&str; 2] = ["password:", "passwd:"];

pub(crate) struct AutoLogin {
    username: Option<String>,
    password: Option<String>,
    tail: Vec<u8>,
}

impl AutoLogin {
    pub(crate) fn new(username: Option<String>, password: Option<String>) -> Self {
        let present = |s: Option<String>| s.filter(|s| !s.is_empty());
        Self {
            username: present(username),
            password: present(password),
            tail: Vec::new(),
        }
    }

    fn done(&self) -> bool {
        self.username.is_none() && self.password.is_none()
    }

    /// Input went to the server. Once the user types, they answer prompts themselves;
    /// the terminal's own replies (device attributes, cursor reports) are only escape
    /// sequences and leave the sign-in running for a device that queries in its banner.
    /// So do Esc, arrows, function keys and Alt chords, which put nothing on a login line.
    pub(crate) fn on_input(&mut self, input: &[u8]) {
        if without_escapes(&String::from_utf8_lossy(input)).is_empty() {
            return;
        }
        self.username = None;
        self.password = None;
        self.tail.clear();
    }

    /// Feeds server output; returns the answer to send when it ends in a prompt.
    pub(crate) fn on_output(&mut self, output: &[u8]) -> Option<String> {
        if self.done() {
            return None;
        }
        self.tail.extend_from_slice(output);
        if self.tail.len() > TAIL {
            self.tail.drain(..self.tail.len() - TAIL);
        }
        let text = without_escapes(&String::from_utf8_lossy(&self.tail)).to_lowercase();
        // Only blanks: a prompt waits on its own line, a line that ends is text about one.
        let prompt = text.trim_end_matches([' ', '\t']);
        let ends_with_any = |prompts: &[&str]| prompts.iter().any(|p| prompt.ends_with(p));
        // The password prompt is checked first: "user password:" must not send the user name.
        let answer = if ends_with_any(&PASSWORD_PROMPTS) {
            self.password.take()
        } else if ends_with_any(&USER_PROMPTS) {
            self.username.take()
        } else {
            None
        }?;
        self.tail.clear();
        Some(answer + "\r")
    }
}

/// Drops escape sequences, so a prompt drawn in colour or bold still matches: CSI,
/// OSC and DCS strings, and the two-character forms such as SS3.
fn without_escapes(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\x1b' {
            out.push(c);
            continue;
        }
        // A stray ESC inside a string cancels it and starts the next sequence, as in a terminal.
        let mut escape = true;
        while escape {
            escape = false;
            match chars.next() {
                Some('[') => {
                    for c in chars.by_ref() {
                        if ('@'..='~').contains(&c) {
                            break;
                        }
                    }
                }
                // A string ends at BEL or at ESC \ (ST).
                Some(']' | 'P' | '_' | '^') => {
                    while let Some(c) = chars.next() {
                        if c == '\x07' {
                            break;
                        }
                        if c == '\x1b' {
                            escape = chars.next_if_eq(&'\\').is_none();
                            break;
                        }
                    }
                }
                // SS3 and the like carry one more character.
                Some('O') => {
                    chars.next();
                }
                _ => {}
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn login(user: &str, password: &str) -> AutoLogin {
        AutoLogin::new(Some(user.into()), Some(password.into()))
    }

    #[test]
    fn answers_the_user_name_then_the_password_prompt_once_each() {
        let mut l = login("admin", "s3cret");
        assert_eq!(l.on_output(b"\r\nUser Access Verification\r\n\r\n"), None);
        assert_eq!(l.on_output(b"Username: ").as_deref(), Some("admin\r"));
        assert_eq!(l.on_output(b"admin\r\n"), None);
        assert_eq!(l.on_output(b"Password: ").as_deref(), Some("s3cret\r"));
        assert_eq!(l.on_output(b"\r\n% Login invalid\r\n\r\nUsername: "), None);
        assert_eq!(l.on_output(b"Password: "), None);
    }

    #[test]
    fn finds_a_prompt_split_across_reads() {
        let mut l = login("root", "pw");
        assert_eq!(l.on_output(b"OLT lo"), None);
        assert_eq!(l.on_output(b"gin:").as_deref(), Some("root\r"));
    }

    #[test]
    fn without_a_user_name_only_the_password_prompt_is_answered() {
        let mut l = AutoLogin::new(None, Some("enable".into()));
        assert_eq!(l.on_output(b"login: "), None);
        assert_eq!(l.on_output(b"\r\nPassword:").as_deref(), Some("enable\r"));
    }

    #[test]
    fn a_device_that_asks_only_for_a_password_gets_it() {
        let mut l = login("admin", "pw");
        assert_eq!(l.on_output(b"\r\nPassword: ").as_deref(), Some("pw\r"));
        assert_eq!(l.on_output(b"Router>"), None);
    }

    #[test]
    fn stops_once_the_user_types() {
        let mut l = login("admin", "pw");
        l.on_input(b"x");
        assert_eq!(l.on_output(b"login: "), None);
        assert_eq!(l.on_output(b"Password: "), None);
    }

    #[test]
    fn the_terminal_answering_a_query_in_the_banner_is_not_typing() {
        let mut l = login("admin", "pw");
        // Device attributes, a cursor position report and a colour reply (OSC ended by ST).
        l.on_input(b"\x1b[?1;2c");
        l.on_input(b"\x1b[24;80R");
        l.on_input(b"\x1b]11;rgb:0000/0000/0000\x1b\\");
        // An arrow key in application mode (SS3) and a DCS reply.
        l.on_input(b"\x1bOA");
        l.on_input(b"\x1bP1$r0m\x1b\\");
        assert_eq!(l.on_output(b"login: ").as_deref(), Some("admin\r"));
    }

    #[test]
    fn a_key_typed_after_an_escape_reply_still_counts() {
        let mut l = login("admin", "pw");
        l.on_input(b"\x1b[?1;2ca");
        assert_eq!(l.on_output(b"login: "), None);
    }

    #[test]
    fn a_title_cut_short_by_a_new_sequence_does_not_hide_the_prompt() {
        let mut l = login("admin", "pw");
        // The cut-off string's ESC starts the cursor report, which is not typing either.
        l.on_input(b"\x1b]11;rgb:0\x1b[24;80R");
        assert_eq!(
            l.on_output(b"\x1b]0;OLT-1\x1b[0mlogin: ").as_deref(),
            Some("admin\r")
        );
    }

    #[test]
    fn a_title_set_in_the_banner_does_not_hide_the_prompt() {
        // A title ends at BEL or at ST; either way the prompt after it still counts.
        for banner in [
            &b"\x1b]0;OLT-1\x07login: "[..],
            b"\x1b]0;OLT-1\x1b\\login: ",
        ] {
            let mut l = login("admin", "pw");
            assert_eq!(l.on_output(banner).as_deref(), Some("admin\r"));
        }
    }

    #[test]
    fn empty_credentials_answer_nothing() {
        let mut l = AutoLogin::new(Some(String::new()), Some(String::new()));
        assert_eq!(l.on_output(b"login: "), None);
        assert_eq!(l.on_output(b"Password: "), None);
    }

    #[test]
    fn a_banner_line_that_ends_in_a_prompt_word_is_not_answered() {
        let mut l = login("admin", "pw");
        assert_eq!(l.on_output(b"Please enter your password:\r\n"), None);
        assert_eq!(l.on_output(b"Username: ").as_deref(), Some("admin\r"));
    }

    #[test]
    fn a_prompt_drawn_in_colour_is_answered() {
        let mut l = login("admin", "pw");
        assert_eq!(
            l.on_output(b"\x1b[1;32mlogin:\x1b[0m ").as_deref(),
            Some("admin\r")
        );
    }

    #[test]
    fn text_that_only_mentions_a_prompt_is_not_answered() {
        let mut l = login("admin", "pw");
        assert_eq!(l.on_output(b"last login: Mon Dec 21 10:00\r\n$ "), None);
    }
}
