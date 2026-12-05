use crate::describe::{fetch, run_rows, Query};
use crate::session::{mysql_scope, Driver, MSSQL_HIDDEN};
use crate::sql::quote_qualified;
use crate::value::opt_text;
use crate::{
    DbError, DbErrorKind, Engine, RoutineKind, RoutineNode, SchemaNode, SchemaTree, SequenceNode,
    TriggerNode, Value,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ObjectKind {
    Function,
    Procedure,
    Trigger,
    Sequence,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObjectRef {
    pub schema: String,
    pub name: String,
    pub kind: ObjectKind,
    pub arguments: Option<String>,
    pub table: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ObjectList {
    Routines,
    Triggers,
    Sequences,
}

const PG_SCOPE: &str = "n.nspname NOT IN ('pg_catalog', 'information_schema') \
    AND n.nspname NOT LIKE 'pg\\_%' AND has_schema_privilege(n.oid, 'USAGE')";

const PG_TRIGGERS: &str = "SELECT n.nspname, t.tgname, c.relname, \
    CASE WHEN (t.tgtype::int & 2) <> 0 THEN 'BEFORE' \
        WHEN (t.tgtype::int & 64) <> 0 THEN 'INSTEAD OF' ELSE 'AFTER' END \
    || ' ' || concat_ws(' OR ', \
        CASE WHEN (t.tgtype::int & 4) <> 0 THEN 'INSERT' END, \
        CASE WHEN (t.tgtype::int & 16) <> 0 THEN 'UPDATE' END, \
        CASE WHEN (t.tgtype::int & 8) <> 0 THEN 'DELETE' END, \
        CASE WHEN (t.tgtype::int & 32) <> 0 THEN 'TRUNCATE' END) \
    FROM pg_catalog.pg_trigger t \
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid \
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace";

const MSSQL_ROUTINES: &str = "SELECT s.name, o.name, \
    CASE WHEN o.type IN ('P', 'PC') THEN 'procedure' ELSE 'function' END, NULL, NULL \
    FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id \
    WHERE o.type IN ('FN', 'IF', 'TF', 'FS', 'FT', 'P', 'PC') AND o.is_ms_shipped = 0";

// STUFF drops the leading " OR "; CONCAT_WS needs SQL Server 2017.
const MSSQL_TRIGGERS: &str = "SELECT s.name, t.name, o.name, \
    CASE WHEN OBJECTPROPERTY(t.object_id, 'ExecIsInsteadOfTrigger') = 1 THEN 'INSTEAD OF' \
        ELSE 'AFTER' END + ' ' + STUFF( \
        CASE WHEN OBJECTPROPERTY(t.object_id, 'ExecIsInsertTrigger') = 1 \
            THEN ' OR INSERT' ELSE '' END \
        + CASE WHEN OBJECTPROPERTY(t.object_id, 'ExecIsUpdateTrigger') = 1 \
            THEN ' OR UPDATE' ELSE '' END \
        + CASE WHEN OBJECTPROPERTY(t.object_id, 'ExecIsDeleteTrigger') = 1 \
            THEN ' OR DELETE' ELSE '' END, 1, 4, '') \
    FROM sys.triggers t \
    JOIN sys.objects o ON o.object_id = t.parent_id \
    JOIN sys.schemas s ON s.schema_id = o.schema_id \
    WHERE t.parent_class = 1 AND t.is_ms_shipped = 0";

const MSSQL_SEQUENCES: &str = "SELECT s.name, q.name, TYPE_NAME(q.user_type_id) \
    FROM sys.sequences q JOIN sys.schemas s ON s.schema_id = q.schema_id WHERE q.is_ms_shipped = 0";

const SQLITE_TRIGGERS: &str =
    "SELECT 'main', name, tbl_name, NULL FROM sqlite_master WHERE type = 'trigger' ORDER BY name";

fn pg_not_extension(catalog: &str, alias: &str) -> String {
    format!(
        "NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = '{catalog}'::regclass \
         AND d.objid = {alias}.oid AND d.deptype = 'e')"
    )
}

fn postgres() -> Vec<(ObjectList, String)> {
    let routines = format!(
        "SELECT n.nspname, p.proname, \
         CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END, \
         pg_catalog.pg_get_function_identity_arguments(p.oid), \
         CASE WHEN p.prokind = 'f' THEN pg_catalog.pg_get_function_result(p.oid) END \
         FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace \
         WHERE p.prokind IN ('f', 'p') AND {PG_SCOPE} AND {} \
         ORDER BY n.nspname, p.proname, 4",
        pg_not_extension("pg_proc", "p")
    );
    let triggers = format!(
        "{PG_TRIGGERS} WHERE NOT t.tgisinternal AND {PG_SCOPE} ORDER BY n.nspname, t.tgname"
    );
    let sequences = format!(
        "SELECT n.nspname, c.relname, pg_catalog.format_type(q.seqtypid, NULL) \
         FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
         JOIN pg_catalog.pg_sequence q ON q.seqrelid = c.oid \
         WHERE c.relkind = 'S' AND {PG_SCOPE} AND {} \
         ORDER BY n.nspname, c.relname",
        pg_not_extension("pg_class", "c")
    );
    vec![
        (ObjectList::Routines, routines),
        (ObjectList::Triggers, triggers),
        (ObjectList::Sequences, sequences),
    ]
}

fn mysql(engine: Engine) -> Vec<(ObjectList, String)> {
    let routines = format!(
        "SELECT ROUTINE_SCHEMA, ROUTINE_NAME, LOWER(ROUTINE_TYPE), NULL, DTD_IDENTIFIER \
         FROM INFORMATION_SCHEMA.ROUTINES \
         WHERE ROUTINE_TYPE IN ('FUNCTION', 'PROCEDURE') AND {} \
         ORDER BY ROUTINE_SCHEMA, ROUTINE_NAME",
        mysql_scope("ROUTINE_SCHEMA")
    );
    let triggers = format!(
        "SELECT TRIGGER_SCHEMA, TRIGGER_NAME, EVENT_OBJECT_TABLE, \
         CONCAT(ACTION_TIMING, ' ', EVENT_MANIPULATION) \
         FROM INFORMATION_SCHEMA.TRIGGERS WHERE {} \
         ORDER BY TRIGGER_SCHEMA, TRIGGER_NAME",
        mysql_scope("TRIGGER_SCHEMA")
    );
    let mut lists = vec![
        (ObjectList::Routines, routines),
        (ObjectList::Triggers, triggers),
    ];
    if engine == Engine::Mariadb {
        let sequences = format!(
            "SELECT TABLE_SCHEMA, TABLE_NAME, NULL FROM INFORMATION_SCHEMA.TABLES \
             WHERE TABLE_TYPE = 'SEQUENCE' AND {} \
             ORDER BY TABLE_SCHEMA, TABLE_NAME",
            mysql_scope("TABLE_SCHEMA")
        );
        lists.push((ObjectList::Sequences, sequences));
    }
    lists
}

fn mssql() -> Vec<(ObjectList, String)> {
    let scoped = |sql: &str, name: &str| {
        format!("{sql} AND s.name NOT IN ({MSSQL_HIDDEN}) ORDER BY s.name, {name}")
    };
    vec![
        (ObjectList::Routines, scoped(MSSQL_ROUTINES, "o.name")),
        (ObjectList::Triggers, scoped(MSSQL_TRIGGERS, "t.name")),
        (ObjectList::Sequences, scoped(MSSQL_SEQUENCES, "q.name")),
    ]
}

pub(crate) fn list_sql(engine: Engine) -> Vec<(ObjectList, String)> {
    match engine {
        Engine::Postgres => postgres(),
        Engine::Mysql | Engine::Mariadb => mysql(engine),
        Engine::Mssql => mssql(),
        Engine::Sqlite => vec![(ObjectList::Triggers, SQLITE_TRIGGERS.to_owned())],
    }
}

pub(crate) fn skippable(e: &DbError) -> bool {
    matches!(
        e.kind,
        DbErrorKind::Syntax | DbErrorKind::Other | DbErrorKind::Unsupported | DbErrorKind::Timeout
    )
}

fn schema_node(tree: &mut SchemaTree, name: String) -> &mut SchemaNode {
    let at = match tree.schemas.iter().position(|s| s.name == name) {
        Some(at) => at,
        None => {
            let at = tree.schemas.partition_point(|s| s.name < name);
            tree.schemas.insert(at, SchemaNode::named(name));
            at
        }
    };
    &mut tree.schemas[at]
}

pub(crate) fn attach(tree: &mut SchemaTree, list: ObjectList, rows: Vec<Vec<Value>>) {
    for row in rows {
        match list {
            ObjectList::Routines => {
                let Ok([schema, name, kind, arguments, returns]) = <[Value; 5]>::try_from(row)
                else {
                    continue;
                };
                let kind = if kind.text() == "procedure" {
                    RoutineKind::Procedure
                } else {
                    RoutineKind::Function
                };
                schema_node(tree, schema.text()).routines.push(RoutineNode {
                    name: name.text(),
                    kind,
                    arguments: opt_text(&arguments),
                    returns: opt_text(&returns),
                });
            }
            ObjectList::Triggers => {
                let Ok([schema, name, table, timing]) = <[Value; 4]>::try_from(row) else {
                    continue;
                };
                schema_node(tree, schema.text()).triggers.push(TriggerNode {
                    name: name.text(),
                    table: table.text(),
                    timing: timing.text(),
                });
            }
            ObjectList::Sequences => {
                let Ok([schema, name, type_name]) = <[Value; 3]>::try_from(row) else {
                    continue;
                };
                schema_node(tree, schema.text())
                    .sequences
                    .push(SequenceNode {
                        name: name.text(),
                        type_name: opt_text(&type_name),
                    });
            }
        }
    }
}

const PG_ROUTINE: &str = "SELECT pg_catalog.pg_get_functiondef(p.oid) \
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace \
    WHERE n.nspname = $1 AND p.proname = $2 AND p.prokind IN ('f', 'p') \
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) = $3";

const PG_TRIGGER: &str = "SELECT pg_catalog.pg_get_triggerdef(t.oid, true) || ';' \
    FROM pg_catalog.pg_trigger t \
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid \
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
    WHERE n.nspname = $1 AND t.tgname = $2 AND c.relname = $3";

const PG_SEQUENCE: &str = "SELECT format('CREATE SEQUENCE %I.%I AS %s INCREMENT BY %s \
    MINVALUE %s MAXVALUE %s START WITH %s CACHE %s%s;', schemaname, sequencename, data_type, \
    increment_by, min_value, max_value, start_value, cache_size, \
    CASE WHEN cycle THEN ' CYCLE' ELSE '' END) \
    FROM pg_catalog.pg_sequences WHERE schemaname = $1 AND sequencename = $2";

// OBJECT_ID is NULL for a missing name; filtering it keeps "not found" apart from "not visible".
const MSSQL_MODULE: &str = "SELECT OBJECT_DEFINITION(o.id) \
    FROM (SELECT OBJECT_ID(QUOTENAME(@P1) + '.' + QUOTENAME(@P2)) AS id) o WHERE o.id IS NOT NULL";

const MSSQL_SEQUENCE: &str = "SELECT 'CREATE SEQUENCE ' + QUOTENAME(s.name) + '.' \
    + QUOTENAME(q.name) + ' AS ' + TYPE_NAME(q.user_type_id) \
    + ' START WITH ' + CAST(q.start_value AS nvarchar(64)) \
    + ' INCREMENT BY ' + CAST(q.increment AS nvarchar(64)) \
    + ' MINVALUE ' + CAST(q.minimum_value AS nvarchar(64)) \
    + ' MAXVALUE ' + CAST(q.maximum_value AS nvarchar(64)) \
    + CASE WHEN q.is_cycling = 1 THEN ' CYCLE' ELSE '' END \
    FROM sys.sequences q JOIN sys.schemas s ON s.schema_id = q.schema_id \
    WHERE s.name = @P1 AND q.name = @P2";

const SQLITE_TRIGGER: &str =
    "SELECT sql FROM sqlite_master WHERE ?1 = 'main' AND type = 'trigger' AND name = ?2";

fn definition_query(engine: Engine, object: &ObjectRef) -> Result<Query, DbError> {
    use ObjectKind::*;
    let mut params = vec![Some(object.schema.clone()), Some(object.name.clone())];
    let sql = match (engine, object.kind) {
        (Engine::Postgres, Function | Procedure) => {
            params.push(Some(object.arguments.clone().unwrap_or_default()));
            PG_ROUTINE
        }
        (Engine::Postgres, Trigger) => {
            params.push(object.table.clone());
            PG_TRIGGER
        }
        (Engine::Postgres, Sequence) => PG_SEQUENCE,
        (Engine::Mssql, Sequence) => MSSQL_SEQUENCE,
        (Engine::Mssql, _) => MSSQL_MODULE,
        (Engine::Sqlite, Trigger) => SQLITE_TRIGGER,
        _ => {
            let message = format!("{engine:?} has no {:?} definitions", object.kind);
            return Err(DbError::new(DbErrorKind::Unsupported, message));
        }
    };
    Ok(Query { sql, params })
}

fn show_create(engine: Engine, object: &ObjectRef) -> (String, usize) {
    let (word, column) = match object.kind {
        ObjectKind::Function => ("FUNCTION", 2),
        ObjectKind::Procedure => ("PROCEDURE", 2),
        ObjectKind::Trigger => ("TRIGGER", 2),
        ObjectKind::Sequence => ("SEQUENCE", 1),
    };
    let name = quote_qualified(engine, &object.schema, &object.name);
    (format!("SHOW CREATE {word} {name}"), column)
}

fn definition_text(rows: Vec<Vec<Value>>, column: usize) -> Result<String, DbError> {
    let Some(row) = rows.into_iter().next() else {
        return Err(DbError::new(DbErrorKind::Other, "object not found"));
    };
    row.get(column)
        .and_then(opt_text)
        .ok_or_else(|| DbError::new(DbErrorKind::Other, "definition not visible to this login"))
}

pub(crate) async fn definition<D: Driver>(
    driver: &mut D,
    engine: Engine,
    object: &ObjectRef,
) -> Result<String, DbError> {
    if matches!(engine, Engine::Mysql | Engine::Mariadb) {
        let (sql, column) = show_create(engine, object);
        return definition_text(run_rows(driver, &sql).await?, column);
    }
    let query = definition_query(engine, object)?;
    definition_text(fetch(driver, &query).await?, 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(cells: &[Option<&str>]) -> Vec<Value> {
        let cell = |c: &Option<&str>| c.map_or(Value::Null, |t| Value::Text(t.to_owned()));
        cells.iter().map(cell).collect()
    }

    fn tree_with(name: &str) -> SchemaTree {
        SchemaTree {
            schemas: vec![SchemaNode::named(name.to_owned())],
        }
    }

    #[test]
    fn attach_adds_routines_to_existing_and_new_schemas() {
        let mut tree = tree_with("public");
        let rows = vec![
            row(&[
                Some("public"),
                Some("f"),
                Some("function"),
                Some("a integer"),
                Some("integer"),
            ]),
            row(&[Some("audit"), Some("p"), Some("procedure"), None, None]),
        ];
        attach(&mut tree, ObjectList::Routines, rows);
        let names: Vec<&str> = tree.schemas.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["audit", "public"]);
        let public = &tree.schemas[1].routines[0];
        assert_eq!(public.kind, RoutineKind::Function);
        assert_eq!(public.arguments.as_deref(), Some("a integer"));
        assert_eq!(public.returns.as_deref(), Some("integer"));
        let audit = &tree.schemas[0];
        assert!(audit.tables.is_empty());
        assert_eq!(audit.routines[0].kind, RoutineKind::Procedure);
        assert_eq!(audit.routines[0].arguments, None);
    }

    #[test]
    fn attach_reads_trigger_and_sequence_rows() {
        let mut tree = tree_with("public");
        let triggers = vec![
            row(&[
                Some("public"),
                Some("t_audit"),
                Some("users"),
                Some("BEFORE INSERT OR UPDATE"),
            ]),
            row(&[Some("public"), Some("t_plain"), Some("users"), None]),
        ];
        attach(&mut tree, ObjectList::Triggers, triggers);
        let sequences = vec![row(&[Some("public"), Some("s"), None])];
        attach(&mut tree, ObjectList::Sequences, sequences);
        let public = &tree.schemas[0];
        let audit = &public.triggers[0];
        assert_eq!(
            (
                audit.name.as_str(),
                audit.table.as_str(),
                audit.timing.as_str()
            ),
            ("t_audit", "users", "BEFORE INSERT OR UPDATE")
        );
        assert_eq!(public.triggers[1].timing, "");
        assert_eq!(public.sequences[0].name, "s");
        assert_eq!(public.sequences[0].type_name, None);
        assert_eq!(tree.schemas.len(), 1);
    }

    #[test]
    fn list_sql_covers_each_engine() {
        use ObjectList::*;
        let lists = |engine| -> Vec<ObjectList> {
            list_sql(engine).into_iter().map(|(list, _)| list).collect()
        };
        assert_eq!(lists(Engine::Sqlite), [Triggers]);
        assert_eq!(lists(Engine::Mysql), [Routines, Triggers]);
        for engine in [Engine::Mariadb, Engine::Postgres, Engine::Mssql] {
            assert_eq!(lists(engine), [Routines, Triggers, Sequences]);
        }
        let pg = list_sql(Engine::Postgres).remove(0).1;
        assert!(
            pg.contains("deptype = 'e'") && pg.contains("prokind"),
            "{pg}"
        );
        let mssql = list_sql(Engine::Mssql).remove(1).1;
        assert!(mssql.contains("NOT IN ('INFORMATION_SCHEMA', 'sys') ORDER BY s.name, t.name"));
    }

    #[test]
    fn definition_text_maps_missing_and_null() {
        let missing = definition_text(Vec::new(), 0).unwrap_err();
        assert!(missing.message.contains("not found"), "{missing:?}");
        let hidden = definition_text(vec![row(&[Some("f"), None])], 1).unwrap_err();
        assert!(hidden.message.contains("not visible"), "{hidden:?}");
        let text = definition_text(vec![row(&[Some("CREATE TRIGGER t")])], 0);
        assert_eq!(text.unwrap(), "CREATE TRIGGER t");
    }

    #[test]
    fn mysql_show_create_quotes_names() {
        let object = ObjectRef {
            schema: "a`b".into(),
            name: "f".into(),
            kind: ObjectKind::Function,
            arguments: None,
            table: None,
        };
        let (sql, column) = show_create(Engine::Mysql, &object);
        assert_eq!(sql, "SHOW CREATE FUNCTION `a``b`.`f`");
        assert_eq!(column, 2);
    }

    #[test]
    fn skippable_errors() {
        let skips = |kind| skippable(&DbError::new(kind, "x"));
        for kind in [
            DbErrorKind::Syntax,
            DbErrorKind::Other,
            DbErrorKind::Unsupported,
            DbErrorKind::Timeout,
        ] {
            assert!(skips(kind), "{kind:?}");
        }
        for kind in [
            DbErrorKind::Network,
            DbErrorKind::Closed,
            DbErrorKind::Cancelled,
        ] {
            assert!(!skips(kind), "{kind:?}");
        }
    }
}
