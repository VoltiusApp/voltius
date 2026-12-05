use crate::describe::{
    constraints, mssql_foreign_key_rows, mysql_constraint_rows, pg_constraint_rows,
    ConstraintDetail,
};
use crate::diff::catalog_rows;
use crate::export::string_literal;
use crate::{DbError, Engine, Session, TableRef, Value};
use serde::Serialize;
use std::sync::atomic::AtomicBool;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IncomingKey {
    pub schema: String,
    pub table: String,
    pub key: ConstraintDetail,
}

fn incoming_sql(engine: Engine, table: &TableRef) -> String {
    let literal = |text: &str| string_literal(engine, text);
    match engine {
        Engine::Postgres => format!(
            concat!(
                "SELECT n.nspname, c.relname, ",
                pg_constraint_rows!(),
                " WHERE con.contype = 'f' AND con.confrelid = to_regclass({}) \
                ORDER BY n.nspname, c.relname, con.conname, k.i"
            ),
            literal(&table.quoted(engine))
        ),
        Engine::Mysql | Engine::Mariadb => format!(
            concat!(
                "SELECT TC.TABLE_SCHEMA, TC.TABLE_NAME, ",
                mysql_constraint_rows!(),
                " WHERE K.REFERENCED_TABLE_SCHEMA = {} AND K.REFERENCED_TABLE_NAME = {} \
                ORDER BY TC.TABLE_SCHEMA, TC.TABLE_NAME, TC.CONSTRAINT_NAME, K.ORDINAL_POSITION"
            ),
            literal(&table.schema),
            literal(&table.table)
        ),
        Engine::Mssql => format!(
            concat!(
                "SELECT s.name, o.name, ",
                mssql_foreign_key_rows!(),
                " WHERE fk.referenced_object_id = OBJECT_ID({}) \
                ORDER BY s.name, o.name, fk.name, fkc.constraint_column_id"
            ),
            literal(&table.quoted(engine))
        ),
        Engine::Sqlite => format!(
            "SELECT 'main', m.name, 'fk' || f.id, NULL, 'f', f.\"from\", 'main', f.\"table\", \
             f.\"to\", f.on_update, f.on_delete, NULL, NULL \
             FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f \
             WHERE m.type = 'table' AND f.\"table\" = {} COLLATE NOCASE \
             ORDER BY m.name, f.id, f.seq",
            literal(&table.table)
        ),
    }
}

fn incoming(engine: Engine, rows: Vec<Vec<Value>>) -> Vec<IncomingKey> {
    let mut sources: Vec<(String, String, Vec<Vec<Value>>)> = Vec::new();
    for mut row in rows.into_iter().filter(|r| r.len() > 2) {
        let rest = row.split_off(2);
        let (schema, table) = (row[0].text(), row[1].text());
        if sources
            .last()
            .is_none_or(|(s, t, _)| *s != schema || *t != table)
        {
            sources.push((schema, table, Vec::new()));
        }
        if let Some((_, _, found)) = sources.last_mut() {
            found.push(rest);
        }
    }
    let mut keys: Vec<IncomingKey> = sources
        .into_iter()
        .flat_map(|(schema, table, rows)| {
            let keys = constraints(engine, rows).into_iter();
            keys.map(move |key| IncomingKey {
                schema: schema.clone(),
                table: table.clone(),
                key,
            })
        })
        .collect();
    keys.sort_by(|a, b| {
        (&a.schema, &a.table, &a.key.name).cmp(&(&b.schema, &b.table, &b.key.name))
    });
    keys
}

pub async fn incoming_keys(
    session: &mut dyn Session,
    table: &TableRef,
    cancel: &AtomicBool,
) -> Result<Vec<IncomingKey>, DbError> {
    let engine = session.engine();
    let rows = catalog_rows(session, &incoming_sql(engine, table), cancel).await?;
    Ok(incoming(engine, rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(cells: [Option<&str>; 13]) -> Vec<Value> {
        let cell = |c: &Option<&str>| c.map_or(Value::Null, |s| Value::Text(s.to_owned()));
        cells.iter().map(cell).collect()
    }

    fn fk(source: &str, column: &str, referenced: Option<&str>, rules: [&str; 2]) -> Vec<Value> {
        let key = Some("fk");
        row([
            Some("public"),
            Some(source),
            key,
            key,
            Some("f"),
            Some(column),
            Some("public"),
            Some("customers"),
            referenced,
            Some(rules[0]),
            Some(rules[1]),
            None,
            None,
        ])
    }

    fn names(names: &[&str]) -> Vec<String> {
        names.iter().map(|n| (*n).to_owned()).collect()
    }

    #[test]
    fn incoming_rows_group_per_source_table() {
        let plain = ["NO ACTION", "NO ACTION"];
        let rows = vec![
            fk("orders", "customer_id", Some("id"), plain),
            fk("invoices", "a", Some("x"), plain),
            fk("invoices", "b", Some("y"), plain),
        ];
        let keys = incoming(Engine::Postgres, rows);
        assert_eq!(keys.len(), 2, "{keys:?}");
        assert_eq!(
            (keys[0].schema.as_str(), keys[0].table.as_str()),
            ("public", "invoices")
        );
        assert_eq!(keys[0].key.columns, names(&["a", "b"]));
        let target = keys[0].key.references.clone().unwrap_or_default();
        assert_eq!(target.table, "customers");
        assert_eq!(target.columns, names(&["x", "y"]));
        assert_eq!(keys[1].table, "orders");
        assert_eq!(keys[1].key.columns, names(&["customer_id"]));
    }

    #[test]
    fn rules_are_normalised() {
        let rows = vec![fk(
            "orders",
            "customer_id",
            Some("id"),
            ["RESTRICT", "CASCADE"],
        )];
        let keys = incoming(Engine::Mysql, rows);
        let target = keys[0].key.references.clone().unwrap_or_default();
        assert_eq!(target.on_update, None);
        assert_eq!(target.on_delete.as_deref(), Some("CASCADE"));
    }

    #[test]
    fn sqlite_implicit_target_has_no_columns() {
        let rows = vec![fk(
            "orders",
            "customer_id",
            None,
            ["NO ACTION", "NO ACTION"],
        )];
        let keys = incoming(Engine::Sqlite, rows);
        let target = keys[0].key.references.clone().unwrap_or_default();
        assert_eq!(target.table, "customers");
        assert!(target.columns.is_empty(), "{target:?}");
        assert_eq!(keys[0].key.columns, names(&["customer_id"]));
    }
}
