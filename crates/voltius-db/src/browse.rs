use crate::edit::{
    comparable, invalid, Builder, Built, ColumnTypes, EditTarget, Render, RowValues,
};
use crate::{Column, DbError, Engine, TableRef, Value};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowsRequest {
    pub table: TableRef,
    pub primary_key: Vec<String>,
    pub sort: Option<SortKey>,
    /// The last loaded row's key, as `RowsChunk::after` gave it; `None` pages by `offset`.
    pub after: Option<Vec<Option<String>>>,
    pub offset: u64,
    pub limit: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SortKey {
    pub column: String,
    pub descending: bool,
}

#[derive(Debug, Serialize)]
pub struct RowsChunk {
    pub columns: Vec<Column>,
    pub rows: Vec<Vec<Value>>,
    pub more: bool,
    pub after: Option<Vec<Option<String>>>,
}

/// Pages by key: in primary-key order (or a sort on the only key column), on keys that survive a text round trip.
pub(crate) fn keyset(engine: Engine, req: &RowsRequest, types: &ColumnTypes) -> bool {
    let key = &req.primary_key;
    let ordered = match &req.sort {
        None => true,
        Some(sort) => key.len() == 1 && sort.column == key[0],
    };
    let typed = |column: &String| {
        types.get(column).is_some_and(|ty| {
            let ty = ty.trim().to_ascii_lowercase();
            let untyped = engine == Engine::Sqlite && ty.is_empty();
            // MySQL orders ENUM and SET by their index but compares them to text by spelling.
            let indexed = is_mysql(engine) && matches!(ty.as_str(), "enum" | "set");
            comparable(engine, &ty) && !untyped && !indexed
        })
    };
    !key.is_empty() && ordered && key.iter().all(typed)
}

fn known(types: &ColumnTypes, column: &str) -> Result<(), DbError> {
    if types.contains_key(column) {
        Ok(())
    } else {
        Err(invalid(format!("Column {column} is not in the table")))
    }
}

fn is_mysql(engine: Engine) -> bool {
    matches!(engine, Engine::Mysql | Engine::Mariadb)
}

/// A bound key value compared the way the column sorts: SQL Server's nvarchar parameter would sort
/// varchar keys by Unicode rules, and MySQL compares numbers to text as doubles.
fn key_slot(
    b: &mut Builder<'_>,
    engine: Engine,
    column: &str,
    value: Option<&str>,
) -> Result<String, DbError> {
    let slot = b.value(column, value)?;
    let ty = b.type_of(column)?.trim().to_ascii_lowercase();
    Ok(match engine {
        Engine::Mssql if matches!(ty.as_str(), "char" | "varchar") => {
            format!("CAST({slot} AS varchar(8000))")
        }
        _ if is_mysql(engine) && ty.ends_with("int") => format!("CAST({slot} AS DECIMAL(65,0))"),
        _ if is_mysql(engine) && matches!(ty.as_str(), "decimal" | "numeric") => {
            format!("CAST({slot} AS DECIMAL(65,30))")
        }
        _ => slot,
    })
}

fn after_key(
    b: &mut Builder<'_>,
    engine: Engine,
    key: &[String],
    after: &[Option<String>],
    op: &str,
) -> Result<String, DbError> {
    if after.len() != key.len() {
        return Err(invalid(
            "The key to page after doesn't match the primary key".to_owned(),
        ));
    }
    if engine == Engine::Mssql {
        let mut alternatives = Vec::new();
        for i in 0..key.len() {
            let mut parts = Vec::new();
            for (column, value) in key.iter().zip(after).take(i) {
                let slot = key_slot(b, engine, column, value.as_deref())?;
                parts.push(format!("{} = {slot}", b.ident(column)));
            }
            let slot = key_slot(b, engine, &key[i], after[i].as_deref())?;
            parts.push(format!("{} {op} {slot}", b.ident(&key[i])));
            alternatives.push(match parts.len() {
                1 => parts.remove(0),
                _ => format!("({})", parts.join(" AND ")),
            });
        }
        return Ok(alternatives.join(" OR "));
    }
    let columns: Vec<String> = key.iter().map(|c| b.ident(c)).collect();
    let mut slots = Vec::new();
    for (column, value) in key.iter().zip(after) {
        slots.push(key_slot(b, engine, column, value.as_deref())?);
    }
    Ok(format!(
        "({}) {op} ({})",
        columns.join(", "),
        slots.join(", ")
    ))
}

fn page(engine: Engine, ordered: bool, offset: u64, limit: usize) -> String {
    match engine {
        Engine::Mssql => {
            let order = if ordered {
                ""
            } else {
                " ORDER BY (SELECT NULL)"
            };
            format!("{order} OFFSET {offset} ROWS FETCH NEXT {limit} ROWS ONLY")
        }
        _ if offset == 0 => format!(" LIMIT {limit}"),
        _ => format!(" LIMIT {limit} OFFSET {offset}"),
    }
}

pub(crate) fn rows_sql(
    engine: Engine,
    req: &RowsRequest,
    types: &ColumnTypes,
) -> Result<Built, DbError> {
    let mut b = Builder::new(engine, types, Render::Bind);
    for column in &req.primary_key {
        known(types, column)?;
    }
    if let Some(sort) = &req.sort {
        known(types, &sort.column)?;
    }
    let direction = |descending: bool| if descending { " DESC" } else { "" };
    let by_key = keyset(engine, req, types);
    let mut order: Vec<String> = Vec::new();
    let mut filter = None;
    let mut offset = req.offset;
    if by_key {
        let descending = req.sort.as_ref().is_some_and(|s| s.descending);
        let dir = direction(descending);
        order.extend(
            req.primary_key
                .iter()
                .map(|c| format!("{}{dir}", b.ident(c))),
        );
        if let Some(after) = &req.after {
            let op = if descending { "<" } else { ">" };
            filter = Some(after_key(&mut b, engine, &req.primary_key, after, op)?);
            offset = 0;
        }
    } else {
        if let Some(sort) = &req.sort {
            order.push(format!(
                "{}{}",
                b.ident(&sort.column),
                direction(sort.descending)
            ));
        }
        let tiebreak = req
            .primary_key
            .iter()
            .filter(|c| req.sort.as_ref().is_none_or(|s| &s.column != *c));
        order.extend(tiebreak.map(|c| b.ident(c)));
    }
    let mut sql = format!("SELECT * FROM {}", req.table.quoted(engine));
    if let Some(filter) = filter {
        sql.push_str(&format!(" WHERE {filter}"));
    }
    if !order.is_empty() {
        sql.push_str(&format!(" ORDER BY {}", order.join(", ")));
    }
    sql.push_str(&page(engine, !order.is_empty(), offset, req.limit));
    Ok(Built {
        sql,
        params: b.params,
    })
}

pub(crate) fn estimate_sql(
    engine: Engine,
    table: &TableRef,
) -> Option<(&'static str, Vec<Option<String>>)> {
    let names = || vec![Some(table.schema.clone()), Some(table.table.clone())];
    match engine {
        Engine::Postgres => Some((
            "SELECT c.reltuples::bigint FROM pg_catalog.pg_class c \
             JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
             WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'm', 'p')",
            names(),
        )),
        Engine::Mysql | Engine::Mariadb => Some((
            "SELECT TABLE_ROWS FROM INFORMATION_SCHEMA.TABLES \
             WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND TABLE_TYPE = 'BASE TABLE'",
            names(),
        )),
        Engine::Mssql => {
            let qualified = TableRef {
                qualify: true,
                ..table.clone()
            };
            Some((
                "SELECT SUM(p.rows) FROM sys.partitions p \
                 WHERE p.object_id = OBJECT_ID(@P1) AND p.index_id IN (0, 1)",
                vec![Some(qualified.quoted(engine))],
            ))
        }
        Engine::Sqlite => None,
    }
}

pub(crate) fn count_sql(engine: Engine, table: &TableRef) -> String {
    let count = if engine == Engine::Mssql {
        "COUNT_BIG(*)"
    } else {
        "COUNT(*)"
    };
    format!("SELECT {count} FROM {}", table.quoted(engine))
}

pub(crate) fn values_sql(
    engine: Engine,
    target: &EditTarget,
    column: &str,
    keys: &[RowValues],
    types: &ColumnTypes,
) -> Result<Built, DbError> {
    let mut b = Builder::new(engine, types, Render::Bind);
    known(types, column)?;
    if target.primary_key.is_empty() {
        return Err(invalid(
            "Looking up a value needs the table's primary key".to_owned(),
        ));
    }
    let mut matches = Vec::new();
    for key in keys {
        let mut parts = Vec::new();
        for pk in &target.primary_key {
            let value = key
                .get(pk)
                .ok_or_else(|| invalid(format!("Missing key column {pk}")))?;
            parts.push(b.assign(pk, value)?);
        }
        matches.push(format!("({})", parts.join(" AND ")));
    }
    let mut selected: Vec<String> = target.primary_key.iter().map(|c| b.ident(c)).collect();
    selected.push(b.ident(column));
    let sql = format!(
        "SELECT {} FROM {} WHERE {}",
        selected.join(", "),
        b.table(target),
        matches.join(" OR ")
    );
    Ok(Built {
        sql,
        params: b.params,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use Engine::*;

    fn types(pairs: &[(&str, &str)]) -> ColumnTypes {
        pairs
            .iter()
            .map(|(c, t)| ((*c).to_owned(), (*t).to_owned()))
            .collect()
    }

    fn table(schema: &str, name: &str) -> TableRef {
        TableRef {
            schema: schema.into(),
            table: name.into(),
            qualify: true,
        }
    }

    fn request(engine_table: TableRef, key: &[&str]) -> RowsRequest {
        RowsRequest {
            table: engine_table,
            primary_key: key.iter().map(|c| (*c).to_owned()).collect(),
            sort: None,
            after: None,
            offset: 0,
            limit: 500,
        }
    }

    fn sort(column: &str, descending: bool) -> Option<SortKey> {
        Some(SortKey {
            column: column.into(),
            descending,
        })
    }

    fn after(values: &[&str]) -> Option<Vec<Option<String>>> {
        Some(values.iter().map(|v| Some((*v).to_owned())).collect())
    }

    fn sql(engine: Engine, req: &RowsRequest, types: &ColumnTypes) -> Built {
        rows_sql(engine, req, types).unwrap()
    }

    #[test]
    fn postgres_keyset_casts_and_compares_rows() {
        let ty = types(&[
            ("id", "integer"),
            ("at", "timestamp without time zone"),
            ("name", "text"),
        ]);
        let mut req = request(table("public", "t"), &["id", "at"]);
        assert_eq!(
            sql(Postgres, &req, &ty).sql,
            "SELECT * FROM \"public\".\"t\" ORDER BY \"id\", \"at\" LIMIT 500"
        );
        req.after = after(&["7", "2026-01-01T00:00:00"]);
        req.offset = 500;
        let built = sql(Postgres, &req, &ty);
        assert_eq!(
            built.sql,
            "SELECT * FROM \"public\".\"t\" WHERE (\"id\", \"at\") > (CAST($1 AS integer), \
             CAST($2 AS timestamp without time zone)) ORDER BY \"id\", \"at\" LIMIT 500"
        );
        assert_eq!(built.params, after(&["7", "2026-01-01T00:00:00"]).unwrap());
    }

    #[test]
    fn mysql_and_sqlite_compare_rows() {
        let ty = types(&[("a", "int"), ("b", "varchar")]);
        let mut req = request(table("shop", "t"), &["a", "b"]);
        req.after = after(&["1", "x"]);
        assert_eq!(
            sql(Mysql, &req, &ty).sql,
            "SELECT * FROM `shop`.`t` WHERE (`a`, `b`) > (CAST(? AS DECIMAL(65,0)), ?) ORDER BY `a`, `b` LIMIT 500"
        );
        let lite = types(&[("a", "INTEGER"), ("b", "TEXT")]);
        let req = RowsRequest {
            table: TableRef {
                qualify: false,
                ..table("main", "t")
            },
            ..req
        };
        assert_eq!(
            sql(Sqlite, &req, &lite).sql,
            "SELECT * FROM \"t\" WHERE (\"a\", \"b\") > (?, ?) ORDER BY \"a\", \"b\" LIMIT 500"
        );
    }

    #[test]
    fn key_values_compare_the_way_their_columns_sort() {
        let ms = types(&[("a", "varchar"), ("b", "nvarchar")]);
        let mut req = request(table("dbo", "t"), &["a", "b"]);
        req.after = after(&["a-c", "x"]);
        assert_eq!(
            sql(Mssql, &req, &ms).sql,
            "SELECT * FROM [dbo].[t] WHERE [a] > CAST(@P1 AS varchar(8000)) OR \
             ([a] = CAST(@P2 AS varchar(8000)) AND [b] > @P3) ORDER BY [a], [b] OFFSET 0 ROWS FETCH NEXT 500 ROWS ONLY"
        );
        let my = types(&[("big", "bigint"), ("price", "decimal")]);
        let mut req = request(table("shop", "t"), &["big", "price"]);
        req.after = after(&["9007199254740993", "1.50"]);
        assert_eq!(
            sql(Mysql, &req, &my).sql,
            "SELECT * FROM `shop`.`t` WHERE (`big`, `price`) > (CAST(? AS DECIMAL(65,0)), CAST(? AS DECIMAL(65,30))) \
             ORDER BY `big`, `price` LIMIT 500"
        );
    }

    #[test]
    fn mysql_enum_and_set_keys_page_by_offset() {
        let req = request(table("shop", "t"), &["state"]);
        assert!(!keyset(Mariadb, &req, &types(&[("state", "enum")])));
        assert!(!keyset(Mysql, &req, &types(&[("state", "set")])));
        assert!(keyset(Mysql, &req, &types(&[("state", "varchar")])));
    }

    #[test]
    fn mssql_keyset_expands_the_comparison() {
        let ty = types(&[("a", "int"), ("b", "nvarchar")]);
        let mut req = request(table("dbo", "t"), &["a", "b"]);
        req.after = after(&["1", "x"]);
        let built = sql(Mssql, &req, &ty);
        assert_eq!(
            built.sql,
            "SELECT * FROM [dbo].[t] WHERE [a] > @P1 OR ([a] = @P2 AND [b] > @P3) \
             ORDER BY [a], [b] OFFSET 0 ROWS FETCH NEXT 500 ROWS ONLY"
        );
        assert_eq!(built.params, after(&["1", "1", "x"]).unwrap());
    }

    #[test]
    fn single_key_sort_descending_stays_keyset() {
        let ty = types(&[("id", "bigint")]);
        let mut req = request(table("public", "t"), &["id"]);
        req.sort = sort("id", true);
        req.after = after(&["900"]);
        req.offset = 500;
        assert!(keyset(Postgres, &req, &ty));
        assert_eq!(
            sql(Postgres, &req, &ty).sql,
            "SELECT * FROM \"public\".\"t\" WHERE (\"id\") < (CAST($1 AS bigint)) ORDER BY \"id\" DESC LIMIT 500"
        );
    }

    #[test]
    fn other_sort_pages_by_offset_with_key_tiebreak() {
        let ty = types(&[("id", "integer"), ("name", "text")]);
        let mut req = request(table("public", "t"), &["id"]);
        req.sort = sort("name", true);
        req.offset = 1000;
        assert!(!keyset(Postgres, &req, &ty));
        let built = sql(Postgres, &req, &ty);
        assert_eq!(
            built.sql,
            "SELECT * FROM \"public\".\"t\" ORDER BY \"name\" DESC, \"id\" LIMIT 500 OFFSET 1000"
        );
        assert!(built.params.is_empty());
    }

    #[test]
    fn keys_that_lose_precision_or_have_no_type_page_by_offset() {
        let mut req = request(table("public", "t"), &["f"]);
        assert!(!keyset(
            Postgres,
            &req,
            &types(&[("f", "double precision")])
        ));
        req.table.schema = "main".into();
        assert!(!keyset(Sqlite, &req, &types(&[("f", "")])));
        req.after = after(&["1.5"]);
        req.offset = 500;
        assert_eq!(
            sql(Sqlite, &req, &types(&[("f", "")])).sql,
            "SELECT * FROM \"main\".\"t\" ORDER BY \"f\" LIMIT 500 OFFSET 500"
        );
    }

    #[test]
    fn keyless_tables_page_by_offset() {
        let ty = types(&[("a", "int")]);
        let mut req = request(table("dbo", "t"), &[]);
        req.offset = 500;
        assert_eq!(
            sql(Mssql, &req, &ty).sql,
            "SELECT * FROM [dbo].[t] ORDER BY (SELECT NULL) OFFSET 500 ROWS FETCH NEXT 500 ROWS ONLY"
        );
        assert_eq!(
            sql(Mysql, &req, &ty).sql,
            "SELECT * FROM `dbo`.`t` LIMIT 500 OFFSET 500"
        );
        req.sort = sort("a", false);
        assert_eq!(
            sql(Mssql, &req, &ty).sql,
            "SELECT * FROM [dbo].[t] ORDER BY [a] OFFSET 500 ROWS FETCH NEXT 500 ROWS ONLY"
        );
    }

    #[test]
    fn quotes_odd_names() {
        let mut req = request(table("public", "Order Lines"), &["Order Id"]);
        req.after = after(&["3"]);
        let ty = types(&[("Order Id", "integer")]);
        assert!(sql(Postgres, &req, &ty)
            .sql
            .starts_with("SELECT * FROM \"public\".\"Order Lines\" WHERE (\"Order Id\") > "));
        let mut my = request(table("shop", "my`tbl"), &["k`ey"]);
        my.after = after(&["3"]);
        let my_ty = types(&[("k`ey", "int")]);
        assert!(sql(Mysql, &my, &my_ty)
            .sql
            .starts_with("SELECT * FROM `shop`.`my``tbl` WHERE (`k``ey`) > "));
        let ms = request(table("dbo", "x]y"), &[]);
        assert!(sql(Mssql, &ms, &ty)
            .sql
            .starts_with("SELECT * FROM [dbo].[x]]y] "));
    }

    #[test]
    fn refuses_unknown_columns() {
        let ty = types(&[("id", "integer")]);
        let mut req = request(table("public", "t"), &["id"]);
        req.sort = sort("nope", false);
        assert!(rows_sql(Postgres, &req, &ty).is_err());
        let keyed = request(table("public", "t"), &["missing"]);
        assert!(rows_sql(Postgres, &keyed, &ty).is_err());
        let mut short = request(table("public", "t"), &["id"]);
        short.after = Some(Vec::new());
        assert!(rows_sql(Postgres, &short, &ty).is_err());
    }

    #[test]
    fn counts_and_estimates_per_engine() {
        let t = table("dbo", "t");
        assert_eq!(count_sql(Mssql, &t), "SELECT COUNT_BIG(*) FROM [dbo].[t]");
        assert_eq!(
            count_sql(Postgres, &t),
            "SELECT COUNT(*) FROM \"dbo\".\"t\""
        );
        let (_, params) = estimate_sql(
            Mssql,
            &TableRef {
                qualify: false,
                ..t.clone()
            },
        )
        .unwrap();
        assert_eq!(params, vec![Some("[dbo].[t]".to_owned())]);
        let (_, params) = estimate_sql(Postgres, &t).unwrap();
        assert_eq!(params, vec![Some("dbo".to_owned()), Some("t".to_owned())]);
        assert!(estimate_sql(Sqlite, &t).is_none());
    }

    #[test]
    fn values_sql_matches_each_key() {
        let ty = types(&[("id", "integer"), ("line", "text"), ("note", "text")]);
        let target = EditTarget {
            schema: "public".into(),
            table: "t".into(),
            primary_key: vec!["id".into(), "line".into()],
        };
        let key = |id: &str, line: &str| {
            RowValues::from([
                ("id".to_owned(), Some(id.to_owned())),
                ("line".to_owned(), Some(line.to_owned())),
            ])
        };
        let built = values_sql(
            Postgres,
            &target,
            "note",
            &[key("1", "a"), key("2", "b")],
            &ty,
        )
        .unwrap();
        assert_eq!(
            built.sql,
            "SELECT \"id\", \"line\", \"note\" FROM \"public\".\"t\" WHERE \
             (\"id\" = CAST($1 AS integer) AND \"line\" = CAST($2 AS text)) OR \
             (\"id\" = CAST($3 AS integer) AND \"line\" = CAST($4 AS text))"
        );
        assert_eq!(built.params.len(), 4);
        assert!(values_sql(Postgres, &target, "nope", &[key("1", "a")], &ty).is_err());
    }
}
