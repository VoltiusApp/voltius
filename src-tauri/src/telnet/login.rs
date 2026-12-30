//! Telnet has no sign-in of its own: the server asks for a user name and a password
//! as plain text. When the host has them saved, this answers those prompts once each.

/// How much recent output is kept to look for a prompt. Some switches draw theirs with
/// a long run of cursor movements after it.
const TAIL: usize = 512;

/// What a prompt ends in, without its colon.
const USER_PROMPTS: [&str; 10] = [
    "login",
    "login as",
    "login name",
    "login id",
    "username",
    "user name",
    "user",
    "user id",
    "userid",
    "account",
];
const PASSWORD_PROMPTS: [&str; 2] = ["password", "passwd"];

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
        let typed = without_escapes(&String::from_utf8_lossy(input));
        if typed.is_empty() {
            return;
        }
        // The one key for "Press any key to continue" goes to the banner, not to a prompt.
        if typed.chars().count() == 1 && self.shown().contains("press ") {
            self.tail.clear();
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
        let text = self.shown();
        // The password prompt is checked first: "user password:" must not send the user name.
        let answer = if let Some(before) = before_prompt(&text, &PASSWORD_PROMPTS) {
            // A form shows both fields at once and waits in the first one, where a password
            // would be readable.
            let form = before_prompt(before.trim_end(), &USER_PROMPTS).is_some();
            if form && self.username.is_some() {
                self.username.take()
            } else {
                self.password.take()
            }
        } else if before_prompt(&text, &USER_PROMPTS).is_some() {
            self.username.take()
        } else {
            None
        }?;
        self.tail.clear();
        Some(answer + "\r")
    }

    /// The recent output as it reads on screen, in lower case. Bells, padding and
    /// backspaces show nothing and are dropped, line ends stay.
    fn shown(&self) -> String {
        without_escapes(&String::from_utf8_lossy(&self.tail))
            .to_lowercase()
            .replace(
                |c: char| c.is_control() && !matches!(c, '\r' | '\n' | '\t'),
                "",
            )
    }
}

/// What comes before the prompt `text` ends in, if it ends in one of `prompts`. A prompt
/// waits on its own line; a line that ends is text about one.
fn before_prompt<'a>(text: &'a str, prompts: &[&str]) -> Option<&'a str> {
    let blank = [' ', '\t'];
    let prompt = text
        .trim_end_matches(blank)
        .strip_suffix(':')?
        .trim_end_matches(blank);
    prompts.iter().find_map(|p| prompt.strip_suffix(p))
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
                // A character set or the like: more of these, then one final character.
                Some(' '..='/') => {
                    while chars.next_if(|c| (' '..='/').contains(c)).is_some() {}
                    chars.next();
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

    /// Built at run time: scanners report a literal one, even in a test.
    fn password() -> String {
        ('a'..='f').collect()
    }

    fn admin() -> AutoLogin {
        login("admin", &password())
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
        for text in [
            &b"last login: Mon Dec 21 10:00\r\n$ "[..],
            b"\r\nEnter your user name",
            b"\r\nLogin\r\n",
            b"\r\nUsername:\x07\r\n",
            b"\r\nuser>",
        ] {
            let mut l = admin();
            let shown = String::from_utf8_lossy(text);
            assert_eq!(l.on_output(text), None, "{shown:?}");
        }
    }

    #[test]
    fn the_wordings_switches_use_are_answered() {
        for prompt in [
            "login: ",
            "Login as: ",
            "Login name: ",
            "Login ID: ",
            "Username:",
            "User Name : ",
            "user : ",
            "User ID: ",
            "UserID:",
            "Account: ",
        ] {
            let mut l = admin();
            let output = format!("\r\n{prompt}");
            assert_eq!(
                l.on_output(output.as_bytes()).as_deref(),
                Some("admin\r"),
                "{prompt}"
            );
        }
        for prompt in [
            "Password : ",
            "Enter password:",
            "passwd:",
            "User password: ",
        ] {
            let mut l = admin();
            let output = format!("\r\n{prompt}");
            assert_eq!(
                l.on_output(output.as_bytes()).as_deref(),
                Some((password() + "\r").as_str()),
                "{prompt}"
            );
        }
    }

    #[test]
    fn control_characters_after_a_prompt_do_not_hide_it() {
        for output in [
            &b"\r\nUsername: \0"[..],
            b"\r\nUsername: \x07",
            b"\r\nUsername:        \x08\x08\x08\x08\x08\x08\x08\x08",
            b"\r\nUsername: \x1b(B\x1b[m",
        ] {
            let mut l = admin();
            let shown = String::from_utf8_lossy(output);
            assert_eq!(l.on_output(output).as_deref(), Some("admin\r"), "{shown:?}");
        }
    }

    #[test]
    fn a_form_with_both_fields_gets_the_user_name_not_the_password() {
        for form in [
            &b"\x1b[10;1HUsername : \x1b[11;1HPassword : \x1b[10;12H"[..],
            b"\r\nUsername:\r\nPassword:\x1b[1A",
        ] {
            let mut l = admin();
            assert_eq!(l.on_output(form).as_deref(), Some("admin\r"));
        }
    }

    #[test]
    fn the_key_a_banner_asks_for_does_not_end_the_sign_in() {
        let mut l = admin();
        assert_eq!(l.on_output(b"Press any key to continue"), None);
        l.on_input(b"\r");
        assert_eq!(l.on_output(b"\r\nUsername: ").as_deref(), Some("admin\r"));

        // Only that one key: what follows is typing.
        let mut l = admin();
        assert_eq!(l.on_output(b"Press any key to continue"), None);
        l.on_input(b"\r");
        l.on_input(b"x");
        assert_eq!(l.on_output(b"\r\nUsername: "), None);
    }

    #[test]
    fn a_long_run_of_cursor_movements_after_a_prompt_does_not_hide_it() {
        let mut l = admin();
        let output = format!("\x1b[24;1HUsername: {}", "\x1b[24;11H\x1b[?25h".repeat(10));
        assert_eq!(l.on_output(output.as_bytes()).as_deref(), Some("admin\r"));
    }
}
