use super::sqlite::{Cell, MAX_VALUE_BYTES};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::Connection;
use std::io::Write;

fn csv_text(value: &str) -> String {
    let unsafe_prefix = value.starts_with(['\t', '\r', '\n'])
        || value.trim_start().starts_with(['=', '+', '-', '@']);
    format!(
        "\"{}{}\"",
        if unsafe_prefix { "'" } else { "" },
        value.replace('"', "\"\"")
    )
}

pub fn sqlite(
    db: &Connection,
    file: &mut impl Write,
    schema: &str,
    table: &str,
    format: &str,
) -> Result<u64, String> {
    let q = |v: &str| format!("\"{}\"", v.replace('"', "\"\""));
    let mut stmt = db
        .prepare(&format!("SELECT * FROM {}.{}", q(schema), q(table)))
        .map_err(|e| e.to_string())?;
    let columns: Vec<_> = stmt.column_names().into_iter().map(str::to_owned).collect();
    let io = |e: std::io::Error| e.to_string();
    if format == "csv" {
        write!(
            file,
            "{}\r\n",
            columns
                .iter()
                .map(|s| csv_text(s))
                .collect::<Vec<_>>()
                .join(",")
        )
        .map_err(io)?;
    } else {
        writeln!(file, "{}", serde_json::json!({"columns":columns})).map_err(io)?;
    }
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    let mut count = 0;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let mut budget = MAX_VALUE_BYTES;
        let cells = (0..columns.len())
            .map(|i| Cell::read(row.get_ref(i).map_err(|e| e.to_string())?, &mut budget))
            .collect::<Result<Vec<_>, String>>()?;
        if format == "csv" {
            let fields = cells
                .iter()
                .map(|value| {
                    Ok(match value {
                        Cell::Null => String::new(),
                        Cell::Integer(n) | Cell::Real(n) => n.clone(),
                        Cell::Text(s) => csv_text(s),
                        Cell::Blob(s) => csv_text(
                            &STANDARD
                                .decode(s)
                                .map_err(|e| e.to_string())?
                                .iter()
                                .map(|b| format!("{b:02x}"))
                                .collect::<String>(),
                        ),
                    })
                })
                .collect::<Result<Vec<_>, String>>()?;
            write!(file, "{}\r\n", fields.join(",")).map_err(io)?;
        } else {
            serde_json::to_writer(&mut *file, &cells).map_err(|e| e.to_string())?;
            writeln!(file).map_err(io)?;
        }
        count += 1;
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn streams_past_grid_limit_and_preserves_binary_null_and_integer() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE t(n,s,b,v); WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<600) INSERT INTO t SELECT i,'=sum(1)',x'ff',NULL FROM seq;").unwrap();
        let mut out = Vec::new();
        assert_eq!(sqlite(&db, &mut out, "main", "t", "csv").unwrap(), 600);
        assert!(String::from_utf8(out)
            .unwrap()
            .ends_with("600,\"'=sum(1)\",\"ff\",\r\n"));
        let mut json = Vec::new();
        sqlite(&db, &mut json, "main", "t", "ndjson").unwrap();
        let text = String::from_utf8(json).unwrap();
        assert_eq!(text.lines().count(), 601);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(text.lines().last().unwrap()).unwrap()[2]
                ["value"],
            "/w=="
        );
    }
}
