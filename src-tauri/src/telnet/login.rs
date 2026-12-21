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

    /// The user typed into the session: from here on they answer prompts themselves.
    pub(crate) fn stop(&mut self) {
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

/// Drops ANSI CSI sequences, so a prompt drawn in colour or bold still matches.
fn without_escapes(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c != '\x1b' {
            out.push(c);
            continue;
        }
        if chars.next() == Some('[') {
            for c in chars.by_ref() {
                if ('@'..='~').contains(&c) {
                    break;
                }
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
        l.stop();
        assert_eq!(l.on_output(b"login: "), None);
        assert_eq!(l.on_output(b"Password: "), None);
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
