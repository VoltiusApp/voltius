use crate::data_diff::cascades;
use crate::diff::catalog_rows;
use crate::export::string_literal;
use crate::sql::is_mysql;
use crate::{DbError, Engine, Session, TableRef, Value};
use serde::Serialize;
use std::sync::atomic::AtomicBool;

/// What writing to a table reaches beyond its own rows.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteEffects {
    /// Tables a DELETE on it also deletes from (ON DELETE CASCADE).
    pub cascades: Vec<String>,
    /// Its MySQL storage engine when that one has no transactions, so a stopped write stays.
    pub no_rollback: Option<String>,
}

const TRANSACTIONAL: [&str; 5] = ["innodb", "ndb", "ndbcluster", "tokudb", "rocksdb"];

fn rolls_back(storage: &str) -> bool {
    TRANSACTIONAL.contains(&storage.to_ascii_lowercase().as_str())
}

fn storage_sql(engine: Engine, table: &TableRef) -> String {
    format!(
        "SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = {} AND TABLE_NAME = {}",
        string_literal(engine, &table.schema),
        string_literal(engine, &table.table)
    )
}

/// Read from the catalog; what it can't read counts as nothing.
pub async fn write_effects(
    session: &mut dyn Session,
    table: &TableRef,
    cancel: &AtomicBool,
) -> Result<WriteEffects, DbError> {
    let cascades = cascades(session, table, cancel).await?;
    let engine = session.engine();
    if !is_mysql(engine) {
        return Ok(WriteEffects {
            cascades,
            no_rollback: None,
        });
    }
    let rows = catalog_rows(session, &storage_sql(engine, table), cancel).await?;
    let storage = rows.into_iter().flatten().next().as_ref().map(Value::text);
    let no_rollback = storage.filter(|s| !s.is_empty() && !rolls_back(s));
    Ok(WriteEffects {
        cascades,
        no_rollback,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::tests::seeded;

    #[test]
    fn only_transactional_storage_engines_roll_back() {
        assert!(rolls_back("InnoDB") && rolls_back("ndbcluster"));
        assert!(!["MyISAM", "Aria", "MEMORY", "CSV", "ARCHIVE"]
            .iter()
            .any(|s| rolls_back(s)));
    }

    #[tokio::test]
    async fn a_table_names_the_tables_its_deletes_cascade_to() {
        let seed = [
            "CREATE TABLE parent (id INTEGER PRIMARY KEY)",
            "CREATE TABLE kid (id INTEGER PRIMARY KEY, \
             parent INTEGER REFERENCES parent (id) ON DELETE CASCADE)",
            "CREATE TABLE note (id INTEGER PRIMARY KEY, \
             parent INTEGER REFERENCES parent (id) ON DELETE SET NULL)",
        ];
        let (_dir, mut session) = seeded(&seed).await;
        let cancel = AtomicBool::new(false);
        let at = |table: &str| TableRef {
            schema: "main".into(),
            table: table.into(),
            qualify: false,
        };
        let parent = write_effects(session.as_mut(), &at("parent"), &cancel).await;
        let expected = WriteEffects {
            cascades: vec!["kid".into()],
            no_rollback: None,
        };
        assert_eq!(parent.unwrap(), expected);
        let kid = write_effects(session.as_mut(), &at("kid"), &cancel).await;
        assert_eq!(kid.unwrap(), WriteEffects::default());
        let json = serde_json::to_value(expected).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"cascades": ["kid"], "noRollback": null})
        );
    }
}
