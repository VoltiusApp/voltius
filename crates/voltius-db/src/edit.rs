use crate::export::string_literal;
use crate::sql::quote_ident;
use crate::{DbError, DbErrorKind, Engine};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditTarget {
    pub schema: String,
    pub table: String,
    pub primary_key: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeKind {
    Insert,
    Update,
    Delete,
}

/// Column name to its value as text, `None` for NULL.
pub type RowValues = BTreeMap<String, Option<String>>;

#[derive(Debug, Clone, Deserialize)]
pub struct RowChange {
    pub kind: ChangeKind,
    #[serde(default)]
    pub key: RowValues,
    #[serde(default)]
    pub values: RowValues,
    #[serde(default)]
    pub original: RowValues,
}

pub(crate) type ColumnTypes = HashMap<String, String>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Render {
    Bind,
    Display,
}

#[derive(Debug, PartialEq)]
pub(crate) struct Built {
    pub sql: String,
    pub params: Vec<Option<String>>,
}

fn is_mysql(engine: Engine) -> bool {
    matches!(engine, Engine::Mysql | Engine::Mariadb)
}

/// Reads the target's column types where a bound text value needs an explicit cast.
pub(crate) fn column_types_sql(engine: Engine) -> Option<&'static str> {
    match engine {
        Engine::Postgres => Some(
            "SELECT a.attname, format_type(a.atttypid, -1) FROM pg_catalog.pg_attribute a \
             JOIN pg_catalog.pg_class c ON c.oid = a.attrelid \
             JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
             WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped",
        ),
        Engine::Mysql | Engine::Mariadb => Some(
            "SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS \
             WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
        ),
        Engine::Mssql | Engine::Sqlite => None,
    }
}

fn invalid(message: String) -> DbError {
    DbError::new(DbErrorKind::Other, message)
}

struct Builder<'a> {
    engine: Engine,
    types: Option<&'a ColumnTypes>,
    render: Render,
    params: Vec<Option<String>>,
}

impl Builder<'_> {
    fn ident(&self, name: &str) -> String {
        quote_ident(self.engine, name)
    }

    fn value(&mut self, column: &str, value: Option<&str>) -> Result<String, DbError> {
        let slot = match self.render {
            Render::Display => {
                value.map_or_else(|| "NULL".to_owned(), |v| string_literal(self.engine, v))
            }
            Render::Bind => {
                self.params.push(value.map(str::to_owned));
                let n = self.params.len();
                match self.engine {
                    Engine::Postgres => format!("${n}"),
                    Engine::Mssql => format!("@P{n}"),
                    Engine::Mysql | Engine::Mariadb | Engine::Sqlite => "?".to_owned(),
                }
            }
        };
        let ty = match self.types {
            Some(types) => Some(
                types
                    .get(column)
                    .ok_or_else(|| invalid(format!("Column {column} is not in the table")))?,
            ),
            None => None,
        };
        Ok(match ty {
            Some(ty) if self.engine == Engine::Postgres => format!("CAST({slot} AS {ty})"),
            Some(ty) if is_mysql(self.engine) && ty.eq_ignore_ascii_case("json") => {
                format!("CAST({slot} AS JSON)")
            }
            _ => slot,
        })
    }

    fn assign(&mut self, column: &str, value: &Option<String>) -> Result<String, DbError> {
        let value = self.value(column, value.as_deref())?;
        Ok(format!("{} = {value}", self.ident(column)))
    }

    // PostgreSQL compares text forms: json, xml and point have no equality operator.
    fn unchanged(&mut self, column: &str, original: &Option<String>) -> Result<String, DbError> {
        let col = self.ident(column);
        let v = self.value(column, original.as_deref())?;
        Ok(match self.engine {
            Engine::Postgres => {
                format!("CAST({col} AS text) IS NOT DISTINCT FROM CAST({v} AS text)")
            }
            Engine::Mysql | Engine::Mariadb => format!("{col} <=> {v}"),
            Engine::Mssql => format!("({col} = {v} OR ({col} IS NULL AND {v} IS NULL))"),
            Engine::Sqlite => format!("{col} IS {v}"),
        })
    }

    fn filter(&mut self, target: &EditTarget, change: &RowChange) -> Result<String, DbError> {
        let mut parts = Vec::new();
        for column in &target.primary_key {
            let key = change.key.get(column);
            let key = key.ok_or_else(|| invalid(format!("Missing key column {column}")))?;
            parts.push(self.assign(column, key)?);
        }
        let checked = change.original.iter();
        for (column, original) in checked.filter(|(c, _)| !target.primary_key.contains(c)) {
            parts.push(self.unchanged(column, original)?);
        }
        Ok(parts.join(" AND "))
    }

    fn statement(&mut self, target: &EditTarget, change: &RowChange) -> Result<String, DbError> {
        let table = format!(
            "{}.{}",
            self.ident(&target.schema),
            self.ident(&target.table)
        );
        let values = &change.values;
        Ok(match change.kind {
            ChangeKind::Insert if values.is_empty() && is_mysql(self.engine) => {
                format!("INSERT INTO {table} () VALUES ()")
            }
            ChangeKind::Insert if values.is_empty() => {
                format!("INSERT INTO {table} DEFAULT VALUES")
            }
            ChangeKind::Insert => {
                let columns: Vec<String> = values.keys().map(|c| self.ident(c)).collect();
                let bound = values.iter().map(|(c, v)| self.value(c, v.as_deref()));
                let bound = bound.collect::<Result<Vec<_>, _>>()?;
                format!(
                    "INSERT INTO {table} ({}) VALUES ({})",
                    columns.join(", "),
                    bound.join(", ")
                )
            }
            ChangeKind::Update if values.is_empty() => {
                return Err(invalid("An update must change a column".to_owned()))
            }
            ChangeKind::Update => {
                let sets = values.iter().map(|(c, v)| self.assign(c, v));
                let sets = sets.collect::<Result<Vec<_>, _>>()?.join(", ");
                let filter = self.filter(target, change)?;
                format!("UPDATE {table} SET {sets} WHERE {filter}")
            }
            ChangeKind::Delete => {
                format!("DELETE FROM {table} WHERE {}", self.filter(target, change)?)
            }
        })
    }
}

pub(crate) fn statements(
    engine: Engine,
    target: &EditTarget,
    changes: &[RowChange],
    types: Option<&ColumnTypes>,
    render: Render,
) -> Result<Vec<Built>, DbError> {
    if target.primary_key.is_empty() {
        return Err(invalid("Editing needs the table's primary key".to_owned()));
    }
    let build = |change| {
        let mut builder = Builder {
            engine,
            types,
            render,
            params: Vec::new(),
        };
        let sql = builder.statement(target, change)?;
        Ok(Built {
            sql,
            params: builder.params,
        })
    };
    changes.iter().map(build).collect()
}

/// Names a change's row for a conflict, by its primary key.
pub(crate) fn row_label(target: &EditTarget, change: &RowChange) -> String {
    let values = match change.kind {
        ChangeKind::Insert => &change.values,
        ChangeKind::Update | ChangeKind::Delete => &change.key,
    };
    let parts: Vec<String> = target
        .primary_key
        .iter()
        .filter_map(|c| {
            values
                .get(c)
                .map(|v| format!("{c} = {}", v.as_deref().unwrap_or("NULL")))
        })
        .collect();
    parts.join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use Engine::*;

    fn row(pairs: &[(&str, Option<&str>)]) -> RowValues {
        let owned = pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), v.map(str::to_owned)));
        owned.collect()
    }

    fn target() -> EditTarget {
        EditTarget {
            schema: "app".into(),
            table: "users".into(),
            primary_key: vec!["id".into()],
        }
    }

    fn update() -> RowChange {
        RowChange {
            kind: ChangeKind::Update,
            key: row(&[("id", Some("3"))]),
            values: row(&[("name", Some("O'Brien")), ("note", None)]),
            original: row(&[("name", Some("Ann")), ("note", Some("x"))]),
        }
    }

    fn insert() -> RowChange {
        RowChange {
            kind: ChangeKind::Insert,
            key: RowValues::new(),
            values: row(&[("id", Some("4")), ("name", None)]),
            original: RowValues::new(),
        }
    }

    fn delete() -> RowChange {
        RowChange {
            kind: ChangeKind::Delete,
            key: row(&[("id", Some("3"))]),
            values: RowValues::new(),
            original: RowValues::new(),
        }
    }

    fn pg_types() -> ColumnTypes {
        [("id", "integer"), ("name", "text"), ("note", "jsonb")]
            .into_iter()
            .map(|(c, t)| (c.to_owned(), t.to_owned()))
            .collect()
    }

    fn built(engine: Engine, change: RowChange, types: Option<&ColumnTypes>) -> Built {
        let built = statements(engine, &target(), &[change], types, Render::Bind);
        built.unwrap().remove(0)
    }

    fn shown(engine: Engine, change: RowChange, types: Option<&ColumnTypes>) -> String {
        let built = statements(engine, &target(), &[change], types, Render::Display);
        built.unwrap().remove(0).sql
    }

    #[test]
    fn postgres_casts_bound_text_and_compares_text_forms() {
        let types = pg_types();
        let got = built(Postgres, update(), Some(&types));
        assert_eq!(
            got.sql,
            "UPDATE \"app\".\"users\" SET \"name\" = CAST($1 AS text), \"note\" = CAST($2 AS jsonb) \
             WHERE \"id\" = CAST($3 AS integer) \
             AND CAST(\"name\" AS text) IS NOT DISTINCT FROM CAST(CAST($4 AS text) AS text) \
             AND CAST(\"note\" AS text) IS NOT DISTINCT FROM CAST(CAST($5 AS jsonb) AS text)"
        );
        let expected = [Some("O'Brien"), None, Some("3"), Some("Ann"), Some("x")];
        assert_eq!(got.params, expected.map(|v| v.map(str::to_owned)));
    }

    #[test]
    fn mysql_uses_null_safe_equality_and_casts_json() {
        let types: ColumnTypes = [("id", "int"), ("name", "varchar"), ("note", "json")]
            .into_iter()
            .map(|(c, t)| (c.to_owned(), t.to_owned()))
            .collect();
        let got = built(Mysql, update(), Some(&types));
        assert_eq!(
            got.sql,
            "UPDATE `app`.`users` SET `name` = ?, `note` = CAST(? AS JSON) WHERE `id` = ? \
             AND `name` <=> ? AND `note` <=> CAST(? AS JSON)"
        );
        assert_eq!(got.params.len(), 5);
    }

    #[test]
    fn mssql_names_parameters_and_spells_out_null_equality() {
        let got = built(Mssql, update(), None);
        assert_eq!(
            got.sql,
            "UPDATE [app].[users] SET [name] = @P1, [note] = @P2 WHERE [id] = @P3 \
             AND ([name] = @P4 OR ([name] IS NULL AND @P4 IS NULL)) \
             AND ([note] = @P5 OR ([note] IS NULL AND @P5 IS NULL))"
        );
        assert_eq!(got.params.len(), 5);
    }

    #[test]
    fn sqlite_uses_is() {
        let got = built(Sqlite, update(), None);
        assert_eq!(
            got.sql,
            "UPDATE \"app\".\"users\" SET \"name\" = ?, \"note\" = ? WHERE \"id\" = ? \
             AND \"name\" IS ? AND \"note\" IS ?"
        );
    }

    #[test]
    fn inserts_and_deletes_per_engine() {
        let types = pg_types();
        let pg = built(Postgres, insert(), Some(&types));
        assert_eq!(
            pg.sql,
            "INSERT INTO \"app\".\"users\" (\"id\", \"name\") VALUES (CAST($1 AS integer), CAST($2 AS text))"
        );
        assert_eq!(pg.params, vec![Some("4".to_owned()), None]);
        let ms = built(Mssql, delete(), None);
        assert_eq!(ms.sql, "DELETE FROM [app].[users] WHERE [id] = @P1");
        let empty = RowChange {
            values: RowValues::new(),
            ..insert()
        };
        let my = built(Mariadb, empty.clone(), Some(&types));
        assert_eq!(my.sql, "INSERT INTO `app`.`users` () VALUES ()");
        let lite = built(Sqlite, empty, None);
        assert_eq!(lite.sql, "INSERT INTO \"app\".\"users\" DEFAULT VALUES");
    }

    #[test]
    fn display_renders_escaped_literals_never_bound_slots() {
        assert_eq!(
            shown(Mysql, update(), None),
            "UPDATE `app`.`users` SET `name` = 'O''Brien', `note` = NULL WHERE `id` = '3' \
             AND `name` <=> 'Ann' AND `note` <=> 'x'"
        );
        assert!(shown(Mssql, update(), None).contains("[name] = N'O''Brien'"));
    }

    #[test]
    fn refuses_unknown_columns_missing_keys_and_keyless_targets() {
        let types = pg_types();
        let mut change = update();
        change.values.insert("ghost".into(), None);
        let unknown = statements(Postgres, &target(), &[change], Some(&types), Render::Bind);
        assert!(unknown.is_err());
        let mut keyless = update();
        keyless.key.clear();
        assert!(statements(Sqlite, &target(), &[keyless], None, Render::Bind).is_err());
        let no_pk = EditTarget {
            primary_key: Vec::new(),
            ..target()
        };
        assert!(statements(Sqlite, &no_pk, &[delete()], None, Render::Bind).is_err());
    }

    #[test]
    fn labels_rows_by_primary_key() {
        assert_eq!(row_label(&target(), &update()), "id = 3");
        assert_eq!(row_label(&target(), &insert()), "id = 4");
    }
}
