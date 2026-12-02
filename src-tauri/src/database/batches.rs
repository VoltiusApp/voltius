//! Statement batches for server engines. This is a port of `scriptBatches` in
//! `src/lib/database/script.ts` (kept in two languages because init SQL runs in the
//! backend while editor scripts split in the UI); change both together.

fn is_word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$'
}

fn is_space(byte: u8) -> bool {
    byte.is_ascii_whitespace() || byte == 0x0b
}

fn strip_keyword<'a>(line: &'a str, keyword: &str) -> Option<&'a str> {
    let head = line.get(..keyword.len())?;
    head.eq_ignore_ascii_case(keyword)
        .then(|| &line[keyword.len()..])
}

/// `^GO(?:\s+--.*)?$`
fn is_go(line: &str) -> bool {
    strip_keyword(line, "GO").is_some_and(|rest| {
        rest.is_empty()
            || (rest.starts_with(char::is_whitespace) && rest.trim_start().starts_with("--"))
    })
}

/// `^GO\s+\d+\b`
fn is_go_repeat(line: &str) -> bool {
    strip_keyword(line, "GO").is_some_and(|rest| {
        let digits = rest.trim_start();
        let count = digits.bytes().take_while(u8::is_ascii_digit).count();
        rest.starts_with(char::is_whitespace)
            && count > 0
            && digits
                .as_bytes()
                .get(count)
                .is_none_or(|b| !(b.is_ascii_alphanumeric() || *b == b'_'))
    })
}

/// `Some(Some(delimiter))` for a valid `DELIMITER x` line, `Some(None)` for an invalid one.
fn delimiter_directive(line: &str) -> Option<Option<&str>> {
    let rest = strip_keyword(line, "DELIMITER")?;
    if rest
        .as_bytes()
        .first()
        .is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
    {
        return None;
    }
    let value = rest.trim_start();
    let valid = rest.starts_with(char::is_whitespace)
        && !value.is_empty()
        && value.chars().count() <= 16
        && !value.contains(char::is_whitespace);
    Some(valid.then_some(value))
}

/// Length of a PostgreSQL dollar-quote tag (`$$` or `$name$`) at the start of `bytes`.
fn dollar_tag(bytes: &[u8]) -> Option<usize> {
    let mut end = 1;
    if bytes
        .get(1)
        .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
    {
        end = 2;
        while bytes
            .get(end)
            .is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
        {
            end += 1;
        }
    }
    (bytes.get(end) == Some(&b'$')).then_some(end + 1)
}

struct Batches<'a> {
    sql: &'a str,
    list: Vec<String>,
    start: usize,
    has_code: bool,
}

impl Batches<'_> {
    fn end(&mut self, at: usize) {
        let start = self.start.min(at);
        let text = self.sql[start..at].trim();
        if self.has_code && !text.is_empty() {
            self.list.push(text.to_owned());
        }
        self.has_code = false;
    }
}

fn line_end(sql: &str, from: usize) -> usize {
    sql[from..].find('\n').map_or(sql.len(), |n| from + n)
}

/// Splits a script into the batches a server engine runs one by one.
pub(super) fn split(engine: &str, sql: &str) -> Result<Vec<String>, String> {
    let mysql = matches!(engine, "mysql" | "mariadb");
    let tsql = engine == "sqlserver";
    let postgres = engine == "postgresql";
    let bytes = sql.as_bytes();
    let mut out = Batches {
        sql,
        list: Vec::new(),
        start: 0,
        has_code: false,
    };
    let mut delimiter = b";".to_vec();
    let (mut quote, mut escaped, mut depth) = (0u8, false, 0u32);
    let mut dollar: Vec<u8> = Vec::new();
    let (mut i, mut line_start) = (0usize, 0usize);
    while i < bytes.len() {
        let c = bytes[i];
        let next = bytes.get(i + 1).copied().unwrap_or(0);
        if c == b'\n' {
            line_start = i + 1;
        }
        if !dollar.is_empty() {
            if bytes[i..].starts_with(&dollar) {
                i += dollar.len();
                dollar.clear();
            } else {
                i += 1;
            }
            continue;
        }
        if quote != 0 {
            if (escaped && c == b'\\') || (c == quote && next == quote) {
                i += 2;
            } else {
                if c == quote {
                    quote = 0;
                }
                i += 1;
            }
            continue;
        }
        if depth > 0 {
            if c == b'*' && next == b'/' {
                depth -= 1;
                i += 2;
            } else if !mysql && c == b'/' && next == b'*' {
                depth += 1;
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }
        if i == line_start && (tsql || mysql) {
            let stop = line_end(sql, i);
            let line = sql[i..stop].trim();
            if tsql && is_go(line) {
                out.end(i);
                i = stop + 1;
                out.start = i;
                line_start = i;
                continue;
            }
            if tsql && is_go_repeat(line) {
                return Err("GO repeat counts are unsupported".into());
            }
            if mysql {
                if let Some(directive) = delimiter_directive(line) {
                    let custom = directive
                        .filter(|_| !out.has_code)
                        .ok_or("Invalid DELIMITER directive")?;
                    delimiter = custom.as_bytes().to_vec();
                    i = stop + 1;
                    out.start = i;
                    line_start = i;
                    continue;
                }
            }
        }
        if !tsql && bytes[i..].starts_with(&delimiter) {
            out.end(i);
            i += delimiter.len();
            out.start = i;
            continue;
        }
        if (c == b'-' && next == b'-' && (!mysql || bytes.get(i + 2).is_none_or(|b| is_space(*b))))
            || (mysql && c == b'#')
        {
            i = line_end(sql, i);
            continue;
        }
        if c == b'/' && next == b'*' {
            // MySQL executable comments can stand alone as statements.
            if mysql && bytes.get(i + 2) == Some(&b'!') {
                out.has_code = true;
            }
            depth = 1;
            i += 2;
            continue;
        }
        if c == b'\'' || c == b'"' || (mysql && c == b'`') || (tsql && c == b'[') {
            quote = if c == b'[' { b']' } else { c };
            escaped = mysql
                || (postgres
                    && c == b'\''
                    && i >= 1
                    && matches!(bytes[i - 1], b'E' | b'e')
                    && !(i >= 2 && is_word(bytes[i - 2])));
        } else if postgres && c == b'$' && !(i >= 1 && is_word(bytes[i - 1])) {
            if let Some(len) = dollar_tag(&bytes[i..]) {
                dollar = bytes[i..i + len].to_vec();
                i += len;
                out.has_code = true;
                continue;
            }
        }
        if !is_space(c) {
            out.has_code = true;
        }
        i += 1;
    }
    if quote != 0 || !dollar.is_empty() || depth > 0 {
        return Err("Unterminated quoted value or comment in SQL script".into());
    }
    out.end(sql.len());
    Ok(out.list)
}

#[cfg(test)]
mod tests {
    use super::split;

    #[test]
    fn postgresql_preserves_function_bodies_escape_strings_and_nested_comments() {
        let statements = [
            "CREATE FUNCTION f() RETURNS void AS $body$ BEGIN PERFORM ';'; END; $body$ LANGUAGE plpgsql",
            "SELECT E'a\\';b'",
            "/* outer /* nested */ ; */ SELECT 4",
        ];
        let script = statements.join(";\n") + ";\n-- done";
        assert_eq!(split("postgresql", &script).unwrap(), statements);
    }

    #[test]
    fn tsql_only_splits_go_on_a_separate_line_outside_quoted_text() {
        let first = "SELECT 'abc\nGO\nxyz';\nSELECT [GO]]col] FROM t;";
        assert_eq!(
            split("sqlserver", &format!("{first}\n GO -- split\r\nSELECT 3;")).unwrap(),
            [first, "SELECT 3;"]
        );
        assert!(split("sqlserver", "SELECT 1\nGO 3")
            .unwrap_err()
            .contains("repeat counts"));
    }

    #[test]
    fn mariadb_custom_delimiters_preserve_internal_semicolons_and_comments() {
        let body = "CREATE PROCEDURE p() BEGIN SELECT ';'; END";
        let script = format!("DELIMITER //\n{body}//\nDELIMITER ;\n/*!40000 SELECT 4 */;");
        assert_eq!(
            split("mysql", &script).unwrap(),
            [body, "/*!40000 SELECT 4 */"]
        );
        assert!(split("mariadb", "SELECT 1; SELECT 'incomplete")
            .unwrap_err()
            .contains("Unterminated"));
        assert!(split("mariadb", "SELECT 1\nDELIMITER").is_err());
    }

    #[test]
    fn init_sql_statements_split_with_unicode_text() {
        assert_eq!(
            split(
                "postgresql",
                "SET search_path = 'ä;ö'; -- x\nSET TIME ZONE 'UTC';  "
            )
            .unwrap(),
            // Like the editor, a batch keeps the comments that precede its statement.
            ["SET search_path = 'ä;ö'", "-- x\nSET TIME ZONE 'UTC'"]
        );
        assert!(split("postgresql", " -- only a comment\n")
            .unwrap()
            .is_empty());
    }
}
