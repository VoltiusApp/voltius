use crate::diff::default_sql;
use crate::export::string_literal as engine_literal;
use crate::restore::search_path;
use crate::session::{bound_rows, Driver, Out};
use crate::sql::{quote_ident, quote_qualified};
use crate::value::opt_text;
use crate::{Collected, DbError, DbErrorKind, Engine, ExecOptions, TableRef, Value};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

#[derive(Debug, Clone, Default, Serialize)]
pub struct TableDetails {
    pub columns: Vec<ColumnDetail>,
    pub indexes: Vec<IndexDetail>,
    pub constraints: Vec<ConstraintDetail>,
    pub comment: Option<String>,
    pub ddl: String,
    #[serde(skip)]
    pub(crate) kind: ObjectKind,
    /// What a dump creates before the data when it differs from `ddl`: built DDL without its
    /// foreign keys, SQLite's without its triggers. `after_data` holds what follows the data.
    #[serde(skip)]
    pub(crate) ddl_before_data: Option<String>,
    #[serde(skip)]
    pub(crate) after_data: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum ObjectKind {
    #[default]
    Table,
    View,
    MaterializedView,
    ForeignTable,
}

impl ObjectKind {
    fn of(kind: &str, object: &str) -> Self {
        match kind.trim().to_ascii_lowercase().as_str() {
            "v" | "view" | "system view" => Self::View,
            "m" => Self::MaterializedView,
            _ if object == "FOREIGN TABLE" => Self::ForeignTable,
            _ => Self::Table,
        }
    }

    fn word(self) -> &'static str {
        match self {
            Self::Table => "TABLE",
            Self::View => "VIEW",
            Self::MaterializedView => "MATERIALIZED VIEW",
            Self::ForeignTable => "FOREIGN TABLE",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnDetail {
    pub name: String,
    pub type_name: String,
    pub nullable: bool,
    pub default: Option<String>,
    pub primary_key: bool,
    /// Identity, auto-increment or computed clause, as the engine spells it.
    pub extra: Option<String>,
    pub comment: Option<String>,
    /// MySQL and MariaDB only: its `CHARACTER SET … COLLATE …` clause, when not its table's default.
    pub collation: Option<String>,
    /// `default` as SQL, which MySQL's catalog does not keep.
    #[serde(default)]
    pub default_expression: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexDetail {
    pub name: String,
    pub columns: Vec<String>,
    pub unique: bool,
    pub primary: bool,
    pub method: Option<String>,
    pub definition: Option<String>,
    pub included: Vec<String>,
    pub filter: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConstraintKind {
    PrimaryKey,
    Unique,
    ForeignKey,
    Check,
    Exclusion,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConstraintDetail {
    pub name: Option<String>,
    pub kind: ConstraintKind,
    pub columns: Vec<String>,
    pub definition: String,
    pub references: Option<ConstraintTarget>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConstraintTarget {
    pub schema: String,
    pub table: String,
    pub columns: Vec<String>,
    pub on_delete: Option<String>,
    pub on_update: Option<String>,
}

pub(crate) struct Query {
    pub(crate) sql: &'static str,
    pub(crate) params: Vec<Option<String>>,
}

struct Catalog {
    /// One row: kind, view definition (views only), table comment, CREATE object word, suffix.
    source: Query,
    /// name, type, nullable, default, primary key, extra, comment, collation.
    columns: Query,
    /// name, unique, primary, method, definition, column, included, filter.
    indexes: Query,
    /// key, name, kind (p/u/f/c/x), column, ref schema, ref table, ref column, on update, on delete,
    /// definition, method.
    constraints: Vec<Query>,
}

const PG_SOURCE: &str = "SELECT c.relkind::text, \
    CASE WHEN c.relkind IN ('v', 'm') THEN pg_catalog.pg_get_viewdef(c.oid, true) END, \
    pg_catalog.obj_description(c.oid, 'pg_class'), \
    CASE WHEN c.relkind = 'f' THEN 'FOREIGN TABLE' WHEN c.relpersistence = 'u' THEN 'UNLOGGED TABLE' \
        ELSE 'TABLE' END, \
    CASE WHEN c.relkind = 'p' THEN ' PARTITION BY ' || pg_catalog.pg_get_partkeydef(c.oid) \
        WHEN c.relkind = 'f' THEN (SELECT ' SERVER ' || pg_catalog.quote_ident(fs.srvname) \
            || COALESCE(' OPTIONS (' || (SELECT string_agg(pg_catalog.quote_ident(o.option_name) \
                || ' ' || pg_catalog.quote_literal(o.option_value), ', ') \
                FROM pg_catalog.pg_options_to_table(ft.ftoptions) o) || ')', '') \
            FROM pg_catalog.pg_foreign_table ft \
            JOIN pg_catalog.pg_foreign_server fs ON fs.oid = ft.ftserver WHERE ft.ftrelid = c.oid) END \
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
    WHERE n.nspname = $1 AND c.relname = $2";

const PG_COLUMNS: &str = "SELECT a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod), \
    NOT a.attnotnull, \
    CASE WHEN a.attgenerated = '' THEN pg_catalog.pg_get_expr(d.adbin, d.adrelid) END, \
    EXISTS (SELECT 1 FROM pg_catalog.pg_index i WHERE i.indrelid = c.oid AND i.indisprimary \
        AND a.attnum = ANY (i.indkey)), \
    CASE WHEN a.attidentity = 'a' THEN 'GENERATED ALWAYS AS IDENTITY' \
        WHEN a.attidentity = 'd' THEN 'GENERATED BY DEFAULT AS IDENTITY' \
        WHEN a.attgenerated <> '' THEN 'GENERATED ALWAYS AS (' \
            || pg_catalog.pg_get_expr(d.adbin, d.adrelid) || ')' \
            || CASE WHEN a.attgenerated = 's' THEN ' STORED' ELSE '' END END, \
    pg_catalog.col_description(c.oid, a.attnum), NULL \
    FROM pg_catalog.pg_attribute a \
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid \
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
    LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum \
    WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped \
    ORDER BY a.attnum";

const PG_INDEXES: &str = "SELECT i.relname, ix.indisunique, ix.indisprimary, am.amname, \
    pg_catalog.pg_get_indexdef(ix.indexrelid), pg_catalog.pg_get_indexdef(ix.indexrelid, k.n, true), \
    0, NULL \
    FROM pg_catalog.pg_index ix \
    JOIN pg_catalog.pg_class i ON i.oid = ix.indexrelid \
    JOIN pg_catalog.pg_class c ON c.oid = ix.indrelid \
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
    JOIN pg_catalog.pg_am am ON am.oid = i.relam \
    CROSS JOIN LATERAL generate_series(1, ix.indnkeyatts) AS k(n) \
    WHERE n.nspname = $1 AND c.relname = $2 \
    ORDER BY ix.indisprimary DESC, i.relname, k.n";

macro_rules! pg_constraint_rows {
    () => {
        "con.conname, con.conname, con.contype::text, a.attname, rn.nspname, rc.relname, \
    ra.attname, con.confupdtype::text, con.confdeltype::text, \
    pg_catalog.pg_get_constraintdef(con.oid, true), NULL \
    FROM pg_catalog.pg_constraint con \
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid \
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
    LEFT JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS k(attnum, refnum, i) ON true \
    LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum \
    LEFT JOIN pg_catalog.pg_class rc ON rc.oid = con.confrelid \
    LEFT JOIN pg_catalog.pg_namespace rn ON rn.oid = rc.relnamespace \
    LEFT JOIN pg_catalog.pg_attribute ra ON ra.attrelid = con.confrelid AND ra.attnum = k.refnum"
    };
}
pub(crate) use pg_constraint_rows;

const PG_CONSTRAINTS: &str = concat!(
    "SELECT ",
    pg_constraint_rows!(),
    " WHERE n.nspname = $1 AND c.relname = $2 AND con.contype IN ('p', 'u', 'f', 'c', 'x') \
    ORDER BY con.conname, k.i"
);

const MYSQL_SOURCE: &str = "SELECT TABLE_TYPE, NULL, NULLIF(TABLE_COMMENT, ''), 'TABLE', NULL \
    FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?";

// A column on its table's default collation reads none, so servers with other defaults still match.
const MYSQL_COLUMNS: &str = "SELECT c.COLUMN_NAME, c.COLUMN_TYPE, c.IS_NULLABLE, c.COLUMN_DEFAULT, \
    CASE WHEN c.COLUMN_KEY = 'PRI' THEN 1 ELSE 0 END, NULLIF(c.EXTRA, ''), \
    NULLIF(c.COLUMN_COMMENT, ''), \
    CASE WHEN c.COLLATION_NAME IS NOT NULL AND c.COLLATION_NAME <> t.TABLE_COLLATION \
        THEN CONCAT('CHARACTER SET ', c.CHARACTER_SET_NAME, ' COLLATE ', c.COLLATION_NAME) END \
    FROM INFORMATION_SCHEMA.COLUMNS c \
    JOIN INFORMATION_SCHEMA.TABLES t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME \
    WHERE c.TABLE_SCHEMA = ? AND c.TABLE_NAME = ? \
    ORDER BY c.ORDINAL_POSITION";

const MYSQL_INDEXES: &str = "SELECT INDEX_NAME, CASE WHEN NON_UNIQUE = 0 THEN 1 ELSE 0 END, \
    CASE WHEN INDEX_NAME = 'PRIMARY' THEN 1 ELSE 0 END, INDEX_TYPE, NULL, COLUMN_NAME, 0, NULL \
    FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? \
    ORDER BY CASE WHEN INDEX_NAME = 'PRIMARY' THEN 0 ELSE 1 END, INDEX_NAME, SEQ_IN_INDEX";

macro_rules! mysql_constraint_rows {
    () => {
        "TC.CONSTRAINT_NAME, TC.CONSTRAINT_NAME, \
    CASE TC.CONSTRAINT_TYPE WHEN 'PRIMARY KEY' THEN 'p' WHEN 'UNIQUE' THEN 'u' \
        WHEN 'FOREIGN KEY' THEN 'f' ELSE 'c' END, \
    K.COLUMN_NAME, K.REFERENCED_TABLE_SCHEMA, K.REFERENCED_TABLE_NAME, K.REFERENCED_COLUMN_NAME, \
    R.UPDATE_RULE, R.DELETE_RULE, NULL, NULL \
    FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS TC \
    LEFT JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE K ON K.CONSTRAINT_SCHEMA = TC.CONSTRAINT_SCHEMA \
        AND K.CONSTRAINT_NAME = TC.CONSTRAINT_NAME AND K.TABLE_NAME = TC.TABLE_NAME \
    LEFT JOIN INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS R \
        ON R.CONSTRAINT_SCHEMA = TC.CONSTRAINT_SCHEMA AND R.CONSTRAINT_NAME = TC.CONSTRAINT_NAME \
        AND R.TABLE_NAME = TC.TABLE_NAME"
    };
}
pub(crate) use mysql_constraint_rows;

const MYSQL_CONSTRAINTS: &str = concat!(
    "SELECT ",
    mysql_constraint_rows!(),
    " WHERE TC.TABLE_SCHEMA = ? AND TC.TABLE_NAME = ? \
    ORDER BY TC.CONSTRAINT_NAME, K.ORDINAL_POSITION"
);

const MYSQL_CHECKS: &str = "SELECT CONSTRAINT_NAME, CHECK_CLAUSE \
    FROM INFORMATION_SCHEMA.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ?";

const MARIADB_CHECKS: &str = "SELECT CONSTRAINT_NAME, CHECK_CLAUSE \
    FROM INFORMATION_SCHEMA.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = ?";

const MSSQL_SOURCE: &str =
    "SELECT o.type, CASE WHEN o.type = 'V' THEN OBJECT_DEFINITION(o.object_id) END, \
    CAST(ep.value AS nvarchar(4000)), 'TABLE', NULL \
    FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id \
    LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = o.object_id \
        AND ep.minor_id = 0 AND ep.name = 'MS_Description' \
    WHERE s.name = @P1 AND o.name = @P2 AND o.type IN ('U', 'V')";

const MSSQL_COLUMNS: &str = "SELECT c.name, \
    CASE WHEN t.is_user_defined = 1 THEN QUOTENAME(SCHEMA_NAME(t.schema_id)) + '.' + QUOTENAME(t.name) \
        WHEN t.name IN ('varchar', 'char', 'varbinary', 'binary') \
            THEN t.name + '(' + CASE WHEN c.max_length = -1 THEN 'max' \
                ELSE CAST(c.max_length AS varchar(10)) END + ')' \
        WHEN t.name IN ('nvarchar', 'nchar') \
            THEN t.name + '(' + CASE WHEN c.max_length = -1 THEN 'max' \
                ELSE CAST(c.max_length / 2 AS varchar(10)) END + ')' \
        WHEN t.name IN ('decimal', 'numeric') THEN t.name + '(' + CAST(c.precision AS varchar(10)) \
            + ',' + CAST(c.scale AS varchar(10)) + ')' \
        WHEN t.name IN ('datetime2', 'time', 'datetimeoffset') \
            THEN t.name + '(' + CAST(c.scale AS varchar(10)) + ')' \
        ELSE t.name END, \
    CAST(c.is_nullable AS int), dc.definition, \
    CASE WHEN EXISTS (SELECT 1 FROM sys.indexes i JOIN sys.index_columns ic \
        ON ic.object_id = i.object_id AND ic.index_id = i.index_id \
        WHERE i.object_id = c.object_id AND i.is_primary_key = 1 AND ic.column_id = c.column_id) \
        THEN 1 ELSE 0 END, \
    CASE WHEN c.is_identity = 1 THEN 'IDENTITY(' + CAST(idc.seed_value AS nvarchar(40)) + ',' \
            + CAST(idc.increment_value AS nvarchar(40)) + ')' \
        WHEN cc.definition IS NOT NULL THEN 'AS ' + cc.definition \
            + CASE WHEN cc.is_persisted = 1 THEN ' PERSISTED' ELSE '' END END, \
    CAST(ep.value AS nvarchar(4000)), NULL \
    FROM sys.columns c \
    JOIN sys.objects o ON o.object_id = c.object_id \
    JOIN sys.schemas s ON s.schema_id = o.schema_id \
    JOIN sys.types t ON t.user_type_id = c.user_type_id \
    LEFT JOIN sys.default_constraints dc ON dc.parent_object_id = c.object_id \
        AND dc.parent_column_id = c.column_id \
    LEFT JOIN sys.identity_columns idc ON idc.object_id = c.object_id AND idc.column_id = c.column_id \
    LEFT JOIN sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id \
    LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = c.object_id \
        AND ep.minor_id = c.column_id AND ep.name = 'MS_Description' \
    WHERE s.name = @P1 AND o.name = @P2 \
    ORDER BY c.column_id";

const MSSQL_INDEXES: &str =
    "SELECT i.name, CAST(i.is_unique AS int), CAST(i.is_primary_key AS int), \
    i.type_desc, NULL, col.name, CAST(ic.is_included_column AS int), i.filter_definition \
    FROM sys.indexes i \
    JOIN sys.objects o ON o.object_id = i.object_id \
    JOIN sys.schemas s ON s.schema_id = o.schema_id \
    JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id \
    JOIN sys.columns col ON col.object_id = ic.object_id AND col.column_id = ic.column_id \
    WHERE s.name = @P1 AND o.name = @P2 AND i.index_id > 0 AND i.is_hypothetical = 0 \
    ORDER BY i.is_primary_key DESC, i.name, ic.is_included_column, ic.key_ordinal, ic.index_column_id";

const MSSQL_KEYS: &str = "SELECT kc.name, kc.name, CASE kc.type WHEN 'PK' THEN 'p' ELSE 'u' END, \
    col.name, NULL, NULL, NULL, NULL, NULL, NULL, i.type_desc \
    FROM sys.key_constraints kc \
    JOIN sys.indexes i ON i.object_id = kc.parent_object_id AND i.index_id = kc.unique_index_id \
    JOIN sys.objects o ON o.object_id = kc.parent_object_id \
    JOIN sys.schemas s ON s.schema_id = o.schema_id \
    JOIN sys.index_columns ic ON ic.object_id = kc.parent_object_id AND ic.index_id = kc.unique_index_id \
    JOIN sys.columns col ON col.object_id = ic.object_id AND col.column_id = ic.column_id \
    WHERE s.name = @P1 AND o.name = @P2 AND ic.is_included_column = 0 \
    ORDER BY kc.name, ic.key_ordinal";

macro_rules! mssql_foreign_key_rows {
    () => {
        "fk.name, fk.name, 'f', pc.name, rs.name, rt.name, rc.name, \
    REPLACE(fk.update_referential_action_desc, '_', ' '), \
    REPLACE(fk.delete_referential_action_desc, '_', ' '), NULL, NULL \
    FROM sys.foreign_keys fk \
    JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id \
    JOIN sys.objects o ON o.object_id = fk.parent_object_id \
    JOIN sys.schemas s ON s.schema_id = o.schema_id \
    JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id \
    JOIN sys.objects rt ON rt.object_id = fk.referenced_object_id \
    JOIN sys.schemas rs ON rs.schema_id = rt.schema_id \
    JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id \
        AND rc.column_id = fkc.referenced_column_id"
    };
}
pub(crate) use mssql_foreign_key_rows;

const MSSQL_FOREIGN_KEYS: &str = concat!(
    "SELECT ",
    mssql_foreign_key_rows!(),
    " WHERE s.name = @P1 AND o.name = @P2 ORDER BY fk.name, fkc.constraint_column_id"
);

const MSSQL_CHECKS: &str = "SELECT cc.name, cc.name, 'c', col.name, NULL, NULL, NULL, NULL, NULL, \
    'CHECK ' + cc.definition, NULL \
    FROM sys.check_constraints cc \
    JOIN sys.objects o ON o.object_id = cc.parent_object_id \
    JOIN sys.schemas s ON s.schema_id = o.schema_id \
    LEFT JOIN sys.columns col ON col.object_id = cc.parent_object_id \
        AND col.column_id = cc.parent_column_id \
    WHERE s.name = @P1 AND o.name = @P2 \
    ORDER BY cc.name";

const SQLITE_SOURCE: &str = "SELECT type, NULL, NULL, 'TABLE', NULL FROM sqlite_master \
    WHERE ?1 = 'main' AND name = ?2 AND type IN ('table', 'view')";

const SQLITE_COLUMNS: &str = "SELECT name, type, \"notnull\" = 0, dflt_value, pk > 0, \
    CASE hidden WHEN 2 THEN 'GENERATED ALWAYS (VIRTUAL)' WHEN 3 THEN 'GENERATED ALWAYS (STORED)' END, \
    NULL, NULL \
    FROM pragma_table_xinfo(?2, ?1) WHERE hidden <> 1 ORDER BY cid";

const SQLITE_INDEXES: &str =
    "SELECT il.name, il.\"unique\", il.origin = 'pk', NULL, m.sql, ii.name, 0, NULL \
    FROM pragma_index_list(?2, ?1) il \
    JOIN pragma_index_info(il.name, ?1) ii \
    LEFT JOIN sqlite_master m ON m.type = 'index' AND m.name = il.name \
    ORDER BY il.origin = 'pk' DESC, il.name, ii.seqno";

const SQLITE_PRIMARY_KEY: &str =
    "SELECT 'pk', NULL, 'p', name, NULL, NULL, NULL, NULL, NULL, NULL, NULL \
    FROM pragma_table_info(?2, ?1) WHERE pk > 0 ORDER BY pk";

const SQLITE_FOREIGN_KEYS: &str = "SELECT 'fk' || id, NULL, 'f', \"from\", ?1, \"table\", \"to\", \
    on_update, on_delete, NULL, NULL \
    FROM pragma_foreign_key_list(?2, ?1) ORDER BY id, seq";

const SQLITE_DDL: &str = "SELECT sql, type = 'trigger' FROM sqlite_master \
    WHERE ?1 = 'main' AND tbl_name = ?2 AND sql IS NOT NULL \
    ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name";

fn catalog(engine: Engine, table: &TableRef) -> Catalog {
    let params = vec![Some(table.schema.clone()), Some(table.table.clone())];
    let query = |sql| Query {
        sql,
        params: params.clone(),
    };
    match engine {
        Engine::Postgres => Catalog {
            source: query(PG_SOURCE),
            columns: query(PG_COLUMNS),
            indexes: query(PG_INDEXES),
            constraints: vec![query(PG_CONSTRAINTS)],
        },
        Engine::Mysql | Engine::Mariadb => Catalog {
            source: query(MYSQL_SOURCE),
            columns: query(MYSQL_COLUMNS),
            indexes: query(MYSQL_INDEXES),
            constraints: vec![query(MYSQL_CONSTRAINTS)],
        },
        Engine::Mssql => Catalog {
            source: query(MSSQL_SOURCE),
            columns: query(MSSQL_COLUMNS),
            indexes: query(MSSQL_INDEXES),
            constraints: [MSSQL_KEYS, MSSQL_FOREIGN_KEYS, MSSQL_CHECKS]
                .into_iter()
                .map(query)
                .collect(),
        },
        Engine::Sqlite => Catalog {
            source: query(SQLITE_SOURCE),
            columns: query(SQLITE_COLUMNS),
            indexes: query(SQLITE_INDEXES),
            constraints: vec![query(SQLITE_PRIMARY_KEY), query(SQLITE_FOREIGN_KEYS)],
        },
    }
}

pub(crate) async fn fetch<D: Driver>(
    driver: &mut D,
    query: &Query,
) -> Result<Vec<Vec<Value>>, DbError> {
    Ok(bound_rows(driver, query.sql, &query.params).await?.0)
}

pub(crate) async fn run_rows<D: Driver>(
    driver: &mut D,
    sql: &str,
) -> Result<Vec<Vec<Value>>, DbError> {
    let mut collected = Collected::default();
    let mut out = Out::new(&mut collected, ExecOptions::rows(usize::MAX, 4096));
    driver.run(sql, &mut out).await?;
    out.finish(Instant::now());
    Ok(collected.into_first_rows())
}

fn columns(engine: Engine, rows: Vec<Vec<Value>>) -> Vec<ColumnDetail> {
    rows.into_iter()
        .filter_map(|row| <[Value; 8]>::try_from(row).ok())
        .map(|[name, ty, null, default, pk, extra, comment, collation]| {
            let column = ColumnDetail {
                name: name.text(),
                type_name: ty.text(),
                nullable: null.truthy(),
                default: opt_text(&default),
                primary_key: pk.truthy(),
                extra: opt_text(&extra),
                comment: opt_text(&comment),
                collation: opt_text(&collation),
                default_expression: None,
            };
            ColumnDetail {
                default_expression: default_sql(engine, &column),
                ..column
            }
        })
        .collect()
}

fn indexes(rows: Vec<Vec<Value>>) -> Vec<IndexDetail> {
    let mut out: Vec<IndexDetail> = Vec::new();
    for row in rows {
        let Ok([name, unique, primary, method, definition, column, included, filter]) =
            <[Value; 8]>::try_from(row)
        else {
            continue;
        };
        let name = name.text();
        if out.last().is_none_or(|i| i.name != name) {
            out.push(IndexDetail {
                name,
                columns: Vec::new(),
                unique: unique.truthy(),
                primary: primary.truthy(),
                method: opt_text(&method),
                definition: opt_text(&definition),
                included: Vec::new(),
                filter: opt_text(&filter),
            });
        }
        if let (Some(index), Some(column)) = (out.last_mut(), opt_text(&column)) {
            if included.truthy() {
                index.included.push(column);
            } else {
                index.columns.push(column);
            }
        }
    }
    out
}

struct ConstraintRow {
    key: String,
    detail: ConstraintDetail,
    method: Option<String>,
}

fn constraint_kind(code: &str) -> ConstraintKind {
    match code {
        "p" => ConstraintKind::PrimaryKey,
        "u" => ConstraintKind::Unique,
        "f" => ConstraintKind::ForeignKey,
        "x" => ConstraintKind::Exclusion,
        _ => ConstraintKind::Check,
    }
}

fn rank(kind: ConstraintKind) -> u8 {
    match kind {
        ConstraintKind::PrimaryKey => 0,
        ConstraintKind::Unique => 1,
        ConstraintKind::ForeignKey => 2,
        ConstraintKind::Check => 3,
        ConstraintKind::Exclusion => 4,
    }
}

pub(crate) fn quoted_list(engine: Engine, names: &[String]) -> String {
    let quoted: Vec<String> = names.iter().map(|n| quote_ident(engine, n)).collect();
    quoted.join(", ")
}

fn spelled(engine: Engine, action: &str) -> &str {
    match (engine, action) {
        (Engine::Postgres, "a") => "NO ACTION",
        (Engine::Postgres, "r") => "RESTRICT",
        (Engine::Postgres, "c") => "CASCADE",
        (Engine::Postgres, "n") => "SET NULL",
        (Engine::Postgres, "d") => "SET DEFAULT",
        _ => action,
    }
}

// InnoDB treats RESTRICT as NO ACTION, and MariaDB reports either for the same key.
fn referential(engine: Engine, action: Option<&str>) -> Option<&str> {
    let innodb = matches!(engine, Engine::Mysql | Engine::Mariadb);
    let default = |a: &&str| {
        a.eq_ignore_ascii_case("NO ACTION") || (innodb && a.eq_ignore_ascii_case("RESTRICT"))
    };
    action.map(|a| spelled(engine, a)).filter(|a| !default(a))
}

pub(crate) fn rule(engine: Engine, action: Option<&str>) -> Option<String> {
    referential(engine, action).map(str::to_ascii_uppercase)
}

pub(crate) fn foreign_key_sql(
    engine: Engine,
    columns: &str,
    reference: &ConstraintTarget,
) -> String {
    let target = if engine == Engine::Sqlite {
        quote_ident(engine, &reference.table)
    } else {
        quote_qualified(engine, &reference.schema, &reference.table)
    };
    let mut sql = format!("FOREIGN KEY ({columns}) REFERENCES {target}");
    if !reference.columns.is_empty() {
        sql += &format!(" ({})", quoted_list(engine, &reference.columns));
    }
    if let Some(action) = &reference.on_delete {
        sql += &format!(" ON DELETE {action}");
    }
    if let Some(action) = &reference.on_update {
        sql += &format!(" ON UPDATE {action}");
    }
    sql
}

fn built_definition(engine: Engine, row: &ConstraintRow) -> String {
    let columns = quoted_list(engine, &row.detail.columns);
    let method = row
        .method
        .as_deref()
        .filter(|m| matches!(*m, "CLUSTERED" | "NONCLUSTERED"))
        .map(|m| format!("{m} "))
        .unwrap_or_default();
    match row.detail.kind {
        ConstraintKind::PrimaryKey => format!("PRIMARY KEY {method}({columns})"),
        ConstraintKind::Unique => format!("UNIQUE {method}({columns})"),
        ConstraintKind::Check => "CHECK".to_owned(),
        ConstraintKind::Exclusion => "EXCLUDE".to_owned(),
        ConstraintKind::ForeignKey => {
            let reference = row.detail.references.clone().unwrap_or_default();
            foreign_key_sql(engine, &columns, &reference)
        }
    }
}

pub(crate) fn constraints(engine: Engine, rows: Vec<Vec<Value>>) -> Vec<ConstraintDetail> {
    let mut grouped: Vec<ConstraintRow> = Vec::new();
    let mut given: Vec<Option<String>> = Vec::new();
    for row in rows {
        let Ok(
            [key, name, kind, column, ref_schema, ref_table, ref_column, on_update, on_delete, definition, method],
        ) = <[Value; 11]>::try_from(row)
        else {
            continue;
        };
        let key = key.text();
        if grouped.last().is_none_or(|c| c.key != key) {
            let kind = constraint_kind(&kind.text());
            let action = |value: &Value| rule(engine, opt_text(value).as_deref());
            let references = opt_text(&ref_table)
                .filter(|_| kind == ConstraintKind::ForeignKey)
                .map(|table| ConstraintTarget {
                    schema: ref_schema.text(),
                    table,
                    columns: Vec::new(),
                    on_delete: action(&on_delete),
                    on_update: action(&on_update),
                });
            grouped.push(ConstraintRow {
                key,
                detail: ConstraintDetail {
                    name: opt_text(&name),
                    kind,
                    columns: Vec::new(),
                    definition: String::new(),
                    references,
                },
                method: opt_text(&method),
            });
            given.push(opt_text(&definition));
        }
        let Some(current) = grouped.last_mut() else {
            continue;
        };
        if let Some(column) = opt_text(&column) {
            current.detail.columns.push(column);
        }
        if let (Some(target), Some(column)) =
            (current.detail.references.as_mut(), opt_text(&ref_column))
        {
            target.columns.push(column);
        }
    }
    let mut out: Vec<ConstraintDetail> = grouped
        .into_iter()
        .zip(given)
        .map(|(row, given)| {
            let definition = given.unwrap_or_else(|| built_definition(engine, &row));
            ConstraintDetail {
                definition,
                ..row.detail
            }
        })
        .collect();
    out.sort_by_key(|c| rank(c.kind));
    out
}

fn check_clauses(engine: Engine, table: &TableRef, found: &[ConstraintDetail]) -> Option<Query> {
    if !found.iter().any(|c| c.kind == ConstraintKind::Check) {
        return None;
    }
    let schema = Some(table.schema.clone());
    match engine {
        Engine::Mysql => Some(Query {
            sql: MYSQL_CHECKS,
            params: vec![schema],
        }),
        Engine::Mariadb => Some(Query {
            sql: MARIADB_CHECKS,
            params: vec![schema, Some(table.table.clone())],
        }),
        _ => None,
    }
}

fn fill_checks(found: &mut [ConstraintDetail], rows: Vec<Vec<Value>>) {
    for [name, clause] in rows
        .into_iter()
        .filter_map(|r| <[Value; 2]>::try_from(r).ok())
    {
        let name = name.text();
        let check = found
            .iter_mut()
            .find(|c| c.kind == ConstraintKind::Check && c.name.as_deref() == Some(name.as_str()));
        if let Some(check) = check {
            check.definition = format!("CHECK ({})", clause.text());
        }
    }
}

fn not_found(table: &TableRef) -> DbError {
    let message = format!("Table {}.{} not found", table.schema, table.table);
    DbError::new(DbErrorKind::NotFound, message)
}

fn qualified(engine: Engine, table: &TableRef) -> String {
    quote_qualified(engine, &table.schema, &table.table)
}

pub(crate) fn script(engine: Engine, statements: Vec<String>) -> String {
    let clean: Vec<String> = statements
        .into_iter()
        .map(|s| s.trim().trim_end_matches(';').trim_end().to_owned())
        .filter(|s| !s.is_empty())
        .collect();
    if clean.is_empty() {
        return String::new();
    }
    if engine == Engine::Mssql {
        return format!("{}\nGO\n", clean.join("\nGO\n\n"));
    }
    let parts: Vec<String> = clean.into_iter().map(|s| format!("{s};")).collect();
    format!("{}\n", parts.join("\n\n"))
}

/// How a script names the table: as its DDL does, so a restore lands in the session's database.
pub(crate) fn ddl_name(engine: Engine, table: &TableRef) -> String {
    match engine {
        Engine::Postgres | Engine::Mssql => qualified(engine, table),
        Engine::Mysql | Engine::Mariadb | Engine::Sqlite => quote_ident(engine, &table.table),
    }
}

pub(crate) fn drop_statement(engine: Engine, table: &TableRef, kind: ObjectKind) -> String {
    format!("DROP {} IF EXISTS {}", kind.word(), ddl_name(engine, table))
}

fn foreign_keys(details: &TableDetails) -> impl Iterator<Item = &ConstraintDetail> {
    let found = details.constraints.iter();
    found.filter(|c| c.kind == ConstraintKind::ForeignKey)
}

fn add_foreign_keys(engine: Engine, table: &TableRef, details: &TableDetails) -> Vec<String> {
    let name = ddl_name(engine, table);
    let add =
        |c: &ConstraintDetail| format!("ALTER TABLE {name} ADD {}", constraint_sql(engine, c));
    foreign_keys(details).map(add).collect()
}

pub(crate) fn drop_foreign_keys(
    engine: Engine,
    table: &TableRef,
    details: &TableDetails,
) -> Vec<String> {
    if !matches!(engine, Engine::Postgres | Engine::Mssql) {
        return Vec::new();
    }
    let name = ddl_name(engine, table);
    let alter = match engine {
        Engine::Mssql => format!(
            "IF OBJECT_ID({}, N'U') IS NOT NULL ALTER TABLE {name}",
            engine_literal(engine, &name)
        ),
        _ => format!("ALTER TABLE IF EXISTS {name}"),
    };
    let named = foreign_keys(details).filter_map(|c| c.name.as_deref());
    let dropped = |n: &str| {
        let constraint = quote_ident(engine, n);
        format!("{alter} DROP CONSTRAINT IF EXISTS {constraint}")
    };
    named.map(dropped).collect()
}

fn string_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

pub(crate) fn column_sql(engine: Engine, column: &ColumnDetail) -> String {
    let name = quote_ident(engine, &column.name);
    if engine == Engine::Mssql {
        if let Some(computed) = column.extra.as_deref().filter(|e| e.starts_with("AS ")) {
            return format!("{name} {computed}");
        }
    }
    let mut parts = vec![name, column.type_name.clone()];
    let mysql = matches!(engine, Engine::Mysql | Engine::Mariadb);
    if let Some(collation) = column.collation.as_ref().filter(|_| mysql) {
        parts.push(collation.clone());
    }
    let generated = column
        .extra
        .as_deref()
        .filter(|e| e.starts_with("GENERATED ALWAYS AS ("));
    if let Some(identity) = column
        .extra
        .as_deref()
        .filter(|e| generated.is_none() && !e.is_empty())
    {
        parts.push(identity.to_owned());
    }
    if !column.nullable {
        parts.push("NOT NULL".into());
    } else if engine == Engine::Mssql {
        parts.push("NULL".into());
    }
    if let Some(default) = &column.default {
        parts.push(format!("DEFAULT {default}"));
    }
    if let Some(generated) = generated {
        parts.push(generated.to_owned());
    }
    if let Some(comment) = column.comment.as_deref().filter(|_| mysql) {
        parts.push(format!("COMMENT {}", engine_literal(engine, comment)));
    }
    parts.join(" ")
}

pub(crate) fn rebuilt_method(method: &str) -> bool {
    matches!(
        method,
        "" | "CLUSTERED"
            | "NONCLUSTERED"
            | "CLUSTERED COLUMNSTORE"
            | "NONCLUSTERED COLUMNSTORE"
            | "FULLTEXT"
    )
}

pub(crate) fn index_sql(engine: Engine, table: &str, index: &IndexDetail) -> String {
    if let Some(definition) = &index.definition {
        return definition.clone();
    }
    let method = index.method.as_deref().unwrap_or_default();
    let target = format!("{} ON {table}", quote_ident(engine, &index.name));
    if method == "CLUSTERED COLUMNSTORE" {
        return format!("CREATE CLUSTERED COLUMNSTORE INDEX {target}");
    }
    if !rebuilt_method(method) {
        return format!("-- {method} index {} is not rebuilt here", index.name);
    }
    let (keys, included) = if method.contains("COLUMNSTORE") {
        (
            [&index.columns[..], &index.included[..]].concat(),
            Vec::new(),
        )
    } else {
        (index.columns.clone(), index.included.clone())
    };
    let unique = if index.unique { "UNIQUE " } else { "" };
    let kind = if method.is_empty() {
        String::new()
    } else {
        format!("{method} ")
    };
    let mut sql = format!(
        "CREATE {unique}{kind}INDEX {target} ({})",
        quoted_list(engine, &keys)
    );
    if !included.is_empty() {
        sql += &format!(" INCLUDE ({})", quoted_list(engine, &included));
    }
    if let Some(filter) = &index.filter {
        sql += &format!(" WHERE {filter}");
    }
    sql
}

/// Indexes created on their own, not by the table's keys and constraints.
pub(crate) fn own_indexes(details: &TableDetails) -> impl Iterator<Item = &IndexDetail> {
    let constraint_names: Vec<&str> = details
        .constraints
        .iter()
        .filter_map(|c| c.name.as_deref())
        .collect();
    let own = move |i: &&IndexDetail| !i.primary && !constraint_names.contains(&i.name.as_str());
    details.indexes.iter().filter(own)
}

fn index_statements(engine: Engine, table: &str, details: &TableDetails) -> Vec<String> {
    let built = own_indexes(details).map(|i| index_sql(engine, table, i));
    built.collect()
}

pub(crate) fn comment_on(
    object: &str,
    name: &str,
    column: Option<&str>,
    comment: Option<&str>,
) -> String {
    let value = comment.map_or_else(|| "NULL".to_owned(), string_literal);
    match column {
        Some(column) => {
            let column = quote_ident(Engine::Postgres, column);
            format!("COMMENT ON COLUMN {name}.{column} IS {value}")
        }
        None => format!("COMMENT ON {object} {name} IS {value}"),
    }
}

fn comment_statements(
    engine: Engine,
    object: &str,
    name: &str,
    details: &TableDetails,
) -> Vec<String> {
    if engine != Engine::Postgres {
        return Vec::new();
    }
    let table = details.comment.as_deref();
    let table = table.map(|c| comment_on(object, name, None, Some(c)));
    let columns = details.columns.iter().filter_map(|column| {
        let comment = column.comment.as_deref()?;
        Some(comment_on(object, name, Some(&column.name), Some(comment)))
    });
    table.into_iter().chain(columns).collect()
}

pub(crate) fn constraint_sql(engine: Engine, constraint: &ConstraintDetail) -> String {
    match &constraint.name {
        Some(n) => format!(
            "CONSTRAINT {} {}",
            quote_ident(engine, n),
            constraint.definition
        ),
        None => constraint.definition.clone(),
    }
}

/// PostgreSQL and SQL Server keep no CREATE TABLE text, so it is rebuilt from the catalog.
pub(crate) fn built_ddl(
    engine: Engine,
    table: &TableRef,
    details: &TableDetails,
    object: &str,
    suffix: &str,
) -> String {
    script(
        engine,
        built_statements(engine, table, details, object, suffix),
    )
}

pub(crate) fn built_statements(
    engine: Engine,
    table: &TableRef,
    details: &TableDetails,
    object: &str,
    suffix: &str,
) -> Vec<String> {
    let name = qualified(engine, table);
    let mut statements = create_statements(engine, table, details, object, suffix);
    let comment_object = if object == "FOREIGN TABLE" {
        "FOREIGN TABLE"
    } else {
        "TABLE"
    };
    statements.extend(comment_statements(engine, comment_object, &name, details));
    statements
}

pub(crate) fn create_statements(
    engine: Engine,
    table: &TableRef,
    details: &TableDetails,
    object: &str,
    suffix: &str,
) -> Vec<String> {
    let name = qualified(engine, table);
    let items: Vec<String> = details
        .columns
        .iter()
        .map(|c| column_sql(engine, c))
        .chain(
            details
                .constraints
                .iter()
                .map(|c| constraint_sql(engine, c)),
        )
        .collect();
    let mut statements = vec![format!(
        "CREATE {object} {name} (\n  {}\n){suffix}",
        items.join(",\n  ")
    )];
    statements.extend(index_statements(engine, &name, details));
    statements
}

fn view_ddl(
    engine: Engine,
    table: &TableRef,
    definition: &str,
    materialized: bool,
    details: &TableDetails,
) -> String {
    if engine != Engine::Postgres {
        return script(engine, vec![definition.to_owned()]);
    }
    let name = qualified(engine, table);
    let head = if materialized {
        "CREATE MATERIALIZED VIEW"
    } else {
        "CREATE OR REPLACE VIEW"
    };
    let object = if materialized {
        "MATERIALIZED VIEW"
    } else {
        "VIEW"
    };
    let mut statements = vec![format!("{head} {name} AS\n{}", definition.trim())];
    statements.extend(index_statements(engine, &name, details));
    statements.extend(comment_statements(engine, object, &name, details));
    script(engine, statements)
}

pub(crate) async fn describe_table<D: Driver>(
    driver: &mut D,
    engine: Engine,
    table: &TableRef,
) -> Result<TableDetails, DbError> {
    let catalog = catalog(engine, table);
    let source = fetch(driver, &catalog.source).await?;
    let Some([kind, view_definition, comment, object, suffix]) = source
        .into_iter()
        .next()
        .and_then(|row| <[Value; 5]>::try_from(row).ok())
    else {
        return Err(not_found(table));
    };
    let mut details = TableDetails {
        columns: columns(engine, fetch(driver, &catalog.columns).await?),
        indexes: indexes(fetch(driver, &catalog.indexes).await?),
        comment: opt_text(&comment),
        kind: ObjectKind::of(&kind.text(), &object.text()),
        ..TableDetails::default()
    };
    let mut constraint_rows = Vec::new();
    for query in &catalog.constraints {
        constraint_rows.extend(fetch(driver, query).await?);
    }
    details.constraints = constraints(engine, constraint_rows);
    if let Some(query) = check_clauses(engine, table, &details.constraints) {
        // CHECK_CONSTRAINTS is missing before MySQL 8.0.16; the DDL still carries the clause.
        if let Ok(rows) = fetch(driver, &query).await {
            fill_checks(&mut details.constraints, rows);
        }
    }
    let (mut before_data, mut after_data) = (None, Vec::new());
    details.ddl = match engine {
        Engine::Mysql | Engine::Mariadb => {
            let sql = format!("SHOW CREATE TABLE {}", qualified(engine, table));
            let rows = run_rows(driver, &sql).await?;
            let text = rows.first().and_then(|r| r.get(1)).map(Value::text);
            script(engine, vec![text.unwrap_or_default()])
        }
        Engine::Sqlite => {
            let ddl = Query {
                sql: SQLITE_DDL,
                params: catalog.source.params.clone(),
            };
            let rows = fetch(driver, &ddl).await?;
            let mut objects = Vec::new();
            for row in &rows {
                let Some(sql) = row.first().map(Value::text) else {
                    continue;
                };
                if row.get(1).is_some_and(Value::truthy) {
                    after_data.push(sql);
                } else {
                    objects.push(sql);
                }
            }
            let all = script(engine, objects.iter().chain(&after_data).cloned().collect());
            if !after_data.is_empty() {
                before_data = Some(script(engine, objects));
            }
            all
        }
        Engine::Postgres | Engine::Mssql => match opt_text(&view_definition) {
            Some(definition) => {
                let materialized = details.kind == ObjectKind::MaterializedView;
                view_ddl(engine, table, &definition, materialized, &details)
            }
            None if matches!(
                details.kind,
                ObjectKind::View | ObjectKind::MaterializedView
            ) =>
            {
                format!(
                    "-- {} has no visible definition\n",
                    qualified(engine, table)
                )
            }
            None => {
                let (object, suffix) = (object.text(), suffix.text());
                let mut bare = details.clone();
                bare.constraints
                    .retain(|c| c.kind != ConstraintKind::ForeignKey);
                before_data = Some(built_ddl(engine, table, &bare, &object, &suffix));
                after_data = add_foreign_keys(engine, table, &details);
                built_ddl(engine, table, &details, &object, &suffix)
            }
        },
    };
    details.ddl_before_data = before_data;
    details.after_data = after_data;
    Ok(details)
}

fn schema_exists(engine: Engine, schema: &str) -> Query {
    let sql = match engine {
        Engine::Postgres => "SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1",
        Engine::Mysql | Engine::Mariadb => {
            "SELECT 1 FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = ?"
        }
        Engine::Mssql => "SELECT 1 FROM sys.schemas WHERE name = @P1",
        Engine::Sqlite => "SELECT 1 FROM pragma_database_list WHERE name = ?1",
    };
    Query {
        sql,
        params: vec![Some(schema.to_owned())],
    }
}

async fn describe_each<D: Driver>(
    driver: &mut D,
    engine: Engine,
    tables: &[TableRef],
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(usize) + Send),
) -> Result<Vec<TableDetails>, DbError> {
    let mut all = Vec::with_capacity(tables.len());
    for (i, table) in tables.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            return Err(DbError::cancelled());
        }
        progress(i);
        all.push(describe_table(driver, engine, table).await?);
    }
    progress(tables.len());
    Ok(all)
}

// PostgreSQL leaves names on the search path unqualified, so it is pinned to pg_catalog meanwhile.
pub(crate) async fn describe_schema<D: Driver>(
    driver: &mut D,
    engine: Engine,
    schema: &str,
    tables: &[TableRef],
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(usize) + Send),
) -> Result<Vec<TableDetails>, DbError> {
    if fetch(driver, &schema_exists(engine, schema))
        .await?
        .is_empty()
    {
        let message = format!("Schema {schema} not found");
        return Err(DbError::new(DbErrorKind::Other, message));
    }
    if engine != Engine::Postgres {
        return describe_each(driver, engine, tables, cancel, progress).await;
    }
    let path = driver.scalar("SHOW search_path").await?.text();
    driver.batch(&search_path(engine, "pg_catalog")).await?;
    let described = describe_each(driver, engine, tables, cancel, progress).await;
    let restore = search_path(engine, &path);
    // A cancel can land on the first attempt; a connection left on pg_catalog must not be reused.
    if driver.batch(&restore).await.is_err() {
        if let Err(e) = driver.batch(&restore).await {
            let message = format!("The search path could not be put back: {}", e.message);
            return Err(DbError::new(DbErrorKind::Network, message));
        }
    }
    described
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(s: &str) -> Value {
        Value::Text(s.to_owned())
    }

    fn cells<const N: usize>(cells: [Option<&str>; N]) -> Vec<Value> {
        cells.iter().map(|c| c.map_or(Value::Null, text)).collect()
    }

    fn key_row(name: &str, kind: &str, column: &str, method: Option<&str>) -> Vec<Value> {
        let n = Some(name);
        cells([
            n,
            n,
            Some(kind),
            Some(column),
            None,
            None,
            None,
            None,
            None,
            None,
            method,
        ])
    }

    fn fk_row(column: &str, referenced: &str) -> Vec<Value> {
        let n = Some("fk_o");
        cells([
            n,
            n,
            Some("f"),
            Some(column),
            Some("s"),
            Some("t"),
            Some(referenced),
            Some("CASCADE"),
            Some("NO ACTION"),
            None,
            None,
        ])
    }

    #[test]
    fn constraints_group_columns_and_rank_by_kind() {
        let rows = vec![
            fk_row("a", "x"),
            fk_row("b", "y"),
            key_row("pk", "p", "id", None),
        ];
        let out = constraints(Engine::Mysql, rows);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].kind, ConstraintKind::PrimaryKey);
        assert_eq!(out[0].definition, "PRIMARY KEY (`id`)");
        assert_eq!(out[1].columns, vec!["a", "b"]);
        assert_eq!(
            out[1].definition,
            "FOREIGN KEY (`a`, `b`) REFERENCES `s`.`t` (`x`, `y`) ON UPDATE CASCADE"
        );
    }

    #[test]
    fn innodb_restrict_reads_as_the_default_but_sqlite_keeps_it() {
        let row = |engine: Engine| {
            let n = Some("fk");
            let cells = cells([
                n,
                n,
                Some("f"),
                Some("a"),
                Some("s"),
                Some("t"),
                Some("id"),
                Some("RESTRICT"),
                Some("RESTRICT"),
                None,
                None,
            ]);
            constraints(engine, vec![cells]).remove(0).definition
        };
        let plain = "FOREIGN KEY (`a`) REFERENCES `s`.`t` (`id`)";
        assert_eq!(row(Engine::Mariadb), plain);
        assert_eq!(row(Engine::Mysql), plain);
        assert_eq!(
            row(Engine::Sqlite),
            "FOREIGN KEY (\"a\") REFERENCES \"t\" (\"id\") ON DELETE RESTRICT ON UPDATE RESTRICT"
        );
    }

    #[test]
    fn mssql_keys_keep_clustering_and_exclusion_sorts_last() {
        let rows = vec![
            key_row("ex", "x", "during", None),
            key_row("pk", "p", "id", Some("NONCLUSTERED")),
        ];
        let out = constraints(Engine::Mssql, rows);
        assert_eq!(out[0].definition, "PRIMARY KEY NONCLUSTERED ([id])");
        assert_eq!(out[1].kind, ConstraintKind::Exclusion);
    }

    #[test]
    fn a_given_definition_wins_and_sqlite_references_stay_unqualified() {
        let c = Some("c");
        let given = cells([
            c,
            c,
            c,
            None,
            None,
            None,
            None,
            None,
            None,
            Some("CHECK (n > 0)"),
            None,
        ]);
        assert_eq!(
            constraints(Engine::Postgres, vec![given])[0].definition,
            "CHECK (n > 0)"
        );
        let fk = cells([
            Some("fk0"),
            None,
            Some("f"),
            Some("a"),
            Some("main"),
            Some("t"),
            Some("id"),
            Some("NO ACTION"),
            Some("SET NULL"),
            None,
            None,
        ]);
        let out = constraints(Engine::Sqlite, vec![fk]);
        assert_eq!(out[0].name, None);
        assert_eq!(
            out[0].definition,
            "FOREIGN KEY (\"a\") REFERENCES \"t\" (\"id\") ON DELETE SET NULL"
        );
    }

    #[test]
    fn foreign_keys_carry_their_target() {
        let fk = cells([
            Some("fk"),
            Some("fk"),
            Some("f"),
            Some("user_id"),
            Some("public"),
            Some("users"),
            Some("id"),
            Some("a"),
            Some("c"),
            None,
            None,
        ]);
        let c = Some("c");
        let check = cells([
            c,
            c,
            c,
            None,
            None,
            None,
            None,
            None,
            None,
            Some("CHECK (n > 0)"),
            None,
        ]);
        let out = constraints(Engine::Postgres, vec![fk, check]);
        let target = ConstraintTarget {
            schema: "public".into(),
            table: "users".into(),
            columns: vec!["id".into()],
            on_delete: Some("CASCADE".into()),
            on_update: None,
        };
        assert_eq!(out[0].references, Some(target));
        assert_eq!(out[1].kind, ConstraintKind::Check);
        assert_eq!(out[1].references, None);
    }

    #[test]
    fn indexes_group_consecutive_columns_and_split_included_ones() {
        let row = |name: &str, col: &str, included: i64| {
            vec![
                text(name),
                Value::Int(1),
                Value::Int(0),
                Value::Null,
                Value::Null,
                text(col),
                Value::Int(included),
                Value::Null,
            ]
        };
        let out = indexes(vec![
            row("i", "a", 0),
            row("i", "b", 0),
            row("i", "c", 1),
            row("j", "d", 0),
        ]);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].columns, vec!["a", "b"]);
        assert_eq!(out[0].included, vec!["c"]);
        assert!(out[0].unique && !out[0].primary);
    }

    fn column(
        name: &str,
        ty: &str,
        nullable: bool,
        default: Option<&str>,
        extra: Option<&str>,
    ) -> ColumnDetail {
        ColumnDetail {
            name: name.into(),
            type_name: ty.into(),
            nullable,
            default: default.map(Into::into),
            primary_key: false,
            extra: extra.map(Into::into),
            comment: None,
            collation: None,
            default_expression: None,
        }
    }

    fn index(name: &str, columns: &[&str], definition: Option<&str>) -> IndexDetail {
        IndexDetail {
            name: name.into(),
            columns: columns.iter().map(|c| (*c).to_owned()).collect(),
            unique: false,
            primary: false,
            method: None,
            definition: definition.map(Into::into),
            included: Vec::new(),
            filter: None,
        }
    }

    fn table(schema: &str, name: &str) -> TableRef {
        TableRef {
            schema: schema.into(),
            table: name.into(),
            qualify: true,
        }
    }

    fn round_trip<T: Serialize + for<'de> Deserialize<'de>>(value: &T) {
        let json = serde_json::to_value(value).unwrap();
        let back: T = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(serde_json::to_value(&back).unwrap(), json);
    }

    #[test]
    fn details_round_trip_through_json() {
        let mut id = column(
            "id",
            "integer",
            false,
            None,
            Some("GENERATED ALWAYS AS IDENTITY"),
        );
        id.primary_key = true;
        id.comment = Some("key".into());
        round_trip(&id);
        let mut idx = index("t_name_idx", &["name"], Some("CREATE INDEX x"));
        idx.included = vec!["id".into()];
        idx.filter = Some("name IS NOT NULL".into());
        round_trip(&idx);
        let fk = ConstraintDetail {
            name: Some("t_fk".into()),
            kind: ConstraintKind::ForeignKey,
            columns: vec!["a".into()],
            definition: String::new(),
            references: Some(ConstraintTarget {
                schema: "s".into(),
                table: "u".into(),
                columns: vec!["id".into()],
                on_delete: Some("CASCADE".into()),
                on_update: None,
            }),
        };
        let json = serde_json::to_value(&fk).unwrap();
        assert_eq!(json["kind"], "foreign_key");
        assert_eq!(
            serde_json::from_value::<ConstraintDetail>(json).unwrap(),
            fk
        );
    }

    #[test]
    fn postgres_ddl_is_rebuilt_with_constraints_indexes_and_comments() {
        let mut name = column("name", "text", true, Some("'x'::text"), None);
        name.comment = Some("it's".into());
        let primary = IndexDetail {
            unique: true,
            primary: true,
            ..index(
                "users_pkey",
                &["id"],
                Some("CREATE UNIQUE INDEX users_pkey ON public.users USING btree (id)"),
            )
        };
        let details = TableDetails {
            columns: vec![
                column(
                    "id",
                    "integer",
                    false,
                    None,
                    Some("GENERATED ALWAYS AS IDENTITY"),
                ),
                name,
                column(
                    "twice",
                    "integer",
                    true,
                    None,
                    Some("GENERATED ALWAYS AS ((id * 2)) STORED"),
                ),
            ],
            indexes: vec![
                primary,
                index(
                    "users_name",
                    &["name"],
                    Some("CREATE INDEX users_name ON public.users USING btree (name)"),
                ),
            ],
            constraints: vec![ConstraintDetail {
                name: Some("users_pkey".into()),
                kind: ConstraintKind::PrimaryKey,
                columns: vec!["id".into()],
                definition: "PRIMARY KEY (id)".into(),
                references: None,
            }],
            comment: None,
            ..TableDetails::default()
        };
        let ddl = built_ddl(
            Engine::Postgres,
            &table("public", "users"),
            &details,
            "TABLE",
            "",
        );
        assert_eq!(
            ddl,
            "CREATE TABLE \"public\".\"users\" (\n  \"id\" integer GENERATED ALWAYS AS IDENTITY NOT NULL,\n  \
             \"name\" text DEFAULT 'x'::text,\n  \"twice\" integer GENERATED ALWAYS AS ((id * 2)) STORED,\n  \
             CONSTRAINT \"users_pkey\" PRIMARY KEY (id)\n);\n\n\
             CREATE INDEX users_name ON public.users USING btree (name);\n\n\
             COMMENT ON COLUMN \"public\".\"users\".\"name\" IS 'it''s';\n"
        );
    }

    #[test]
    fn postgres_keeps_partitioning_and_materialized_views() {
        let details = TableDetails {
            columns: vec![column("at", "date", false, None, None)],
            ..TableDetails::default()
        };
        let partitioned = built_ddl(
            Engine::Postgres,
            &table("public", "events"),
            &details,
            "TABLE",
            " PARTITION BY RANGE (at)",
        );
        assert!(partitioned.starts_with("CREATE TABLE \"public\".\"events\" (\n  \"at\" date NOT NULL\n) PARTITION BY RANGE (at);"));
        let with_index = TableDetails {
            indexes: vec![index(
                "mv_at",
                &["at"],
                Some("CREATE INDEX mv_at ON public.mv USING btree (at)"),
            )],
            ..details
        };
        let view = view_ddl(
            Engine::Postgres,
            &table("public", "mv"),
            " SELECT 1 AS at;",
            true,
            &with_index,
        );
        assert_eq!(
            view,
            "CREATE MATERIALIZED VIEW \"public\".\"mv\" AS\nSELECT 1 AS at;\n\n\
             CREATE INDEX mv_at ON public.mv USING btree (at);\n"
        );
    }

    #[test]
    fn object_kinds_come_from_each_catalog() {
        let kinds = [
            ObjectKind::of("V ", "TABLE"),
            ObjectKind::of("view", "TABLE"),
            ObjectKind::of("m", "TABLE"),
            ObjectKind::of("f", "FOREIGN TABLE"),
            ObjectKind::of("BASE TABLE", "TABLE"),
        ];
        use ObjectKind::*;
        assert_eq!(kinds, [View, View, MaterializedView, ForeignTable, Table]);
    }

    #[test]
    fn dump_names_follow_the_ddl_and_foreign_keys_go_by_name() {
        let fk = ConstraintDetail {
            name: Some("fk".into()),
            kind: ConstraintKind::ForeignKey,
            columns: vec!["a".into()],
            definition: "FOREIGN KEY ([a]) REFERENCES [dbo].[p] ([id])".into(),
            references: None,
        };
        let details = TableDetails {
            constraints: vec![fk],
            ..TableDetails::default()
        };
        let t = table("dbo", "c");
        assert_eq!(
            add_foreign_keys(Engine::Mssql, &t, &details),
            ["ALTER TABLE [dbo].[c] ADD CONSTRAINT [fk] FOREIGN KEY ([a]) REFERENCES [dbo].[p] ([id])"]
        );
        assert_eq!(
            drop_foreign_keys(Engine::Mssql, &t, &details),
            ["IF OBJECT_ID(N'[dbo].[c]', N'U') IS NOT NULL ALTER TABLE [dbo].[c] DROP CONSTRAINT IF EXISTS [fk]"]
        );
        assert_eq!(
            drop_foreign_keys(Engine::Postgres, &t, &details),
            ["ALTER TABLE IF EXISTS \"dbo\".\"c\" DROP CONSTRAINT IF EXISTS \"fk\""]
        );
        assert_eq!(ddl_name(Engine::Mariadb, &t), "`c`");
        assert_eq!(
            drop_statement(Engine::Postgres, &t, ObjectKind::MaterializedView),
            "DROP MATERIALIZED VIEW IF EXISTS \"dbo\".\"c\""
        );
        assert_eq!(
            drop_statement(Engine::Sqlite, &t, ObjectKind::Table),
            "DROP TABLE IF EXISTS \"c\""
        );
    }

    #[test]
    fn mssql_ddl_uses_go_batches_and_builds_indexes() {
        let filtered = IndexDetail {
            unique: true,
            method: Some("NONCLUSTERED".into()),
            included: vec!["total".into()],
            filter: Some("([deleted] IS NULL)".into()),
            ..index("ix", &["id"], None)
        };
        let columnstore = IndexDetail {
            method: Some("CLUSTERED COLUMNSTORE".into()),
            ..index("cci", &[], None)
        };
        let details = TableDetails {
            columns: vec![
                column("id", "int", false, None, Some("IDENTITY(1,1)")),
                column("total", "int", true, None, Some("AS ([id]*(2)) PERSISTED")),
            ],
            indexes: vec![filtered, columnstore],
            ..TableDetails::default()
        };
        assert_eq!(
            built_ddl(Engine::Mssql, &table("dbo", "t"), &details, "TABLE", ""),
            "CREATE TABLE [dbo].[t] (\n  [id] int IDENTITY(1,1) NOT NULL,\n  [total] AS ([id]*(2)) PERSISTED\n)\nGO\n\n\
             CREATE UNIQUE NONCLUSTERED INDEX [ix] ON [dbo].[t] ([id]) INCLUDE ([total]) WHERE ([deleted] IS NULL)\nGO\n\n\
             CREATE CLUSTERED COLUMNSTORE INDEX [cci] ON [dbo].[t]\nGO\n"
        );
    }
}
