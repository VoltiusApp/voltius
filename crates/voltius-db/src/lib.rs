mod browse;
mod copy;
mod data_diff;
mod describe;
mod design;
mod diff;
mod dump;
mod edit;
mod effects;
mod error;
mod export;
mod html;
mod import;
mod monitor;
mod mssql;
mod mysql;
mod net;
mod objects;
mod postgres;
mod principals;
mod references;
mod restore;
mod session;
mod sql;
mod sqlite;
mod tls;
mod value;
mod xlsx;

use serde::{Deserialize, Serialize};
use std::env;
use std::future::Future;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

pub use browse::{Condition, FilterOp, RowFilter, RowsChunk, RowsRequest, SortKey};
pub use copy::{
    copy_into, copy_source, copy_target, map_type, plan_copy, CopyColumn, CopyMode, CopyNote,
    CopyPhase, CopyPlan, CopyProgress, CopyRefusal, CopyRequest, CopyRows, CopySpool, CopySummary,
    CopyTarget,
};
pub use data_diff::{
    data_diff, data_diff_merge, data_diff_source, data_diff_target, DataDiffProgress,
    DataDiffRequest, DataDiffSummary, DiffTarget, RowDiffKind, RowDifference, SpooledSource,
};
pub use describe::{
    ColumnDetail, ConstraintDetail, ConstraintKind, ConstraintTarget, IndexDetail, TableDetails,
};
pub use design::{
    alter_plan, apply as design_apply, create_plan, plan as design_plan, Dependents, DesignColumn,
    DesignConstraint, DesignIndex, DesignOutcome, DesignPlan, Rename, RenameKind, TableDesign,
};
pub use diff::{
    compare, default_schema, no_sql_reason, normalise_type, snapshot, Change, ConstraintChange,
    DiffEntry, DiffKind, NoSqlReason, Note, Phase, SchemaDiff, SchemaSnapshot, SnapshotObject,
    SnapshotProgress, Statement,
};
pub use dump::{dump, DumpObject, DumpProgress, DumpRequest, DumpSummary};
pub use edit::{ChangeKind, EditTarget, RowChange, RowValues, ValueKind};
pub use effects::{write_effects, WriteEffects};
pub use error::{DbError, DbErrorKind};
pub use export::{
    export_table, export_values, sql_literal, ExportDone, ExportFormat, ExportWriter, TableRef,
};
pub use import::{
    import_table, inspect, CsvFormat, CsvPreview, CsvRows, Delimiter, ImportColumn, ImportProgress,
    ImportRequest, ImportSummary, NullMarker,
};
pub use monitor::{
    ActivityNote, EndMode, EndOutcome, EndTarget, ServerActivity, ServerLock, ServerSession,
    SessionState,
};
pub use objects::{ObjectKind, ObjectRef};
pub use principals::{
    check_change, Grant, GrantObject, GrantObjectKind, GrantState, Principal, PrincipalChange,
    PrincipalFlag, PrincipalId, PrincipalKind, PrivilegeSet, UsersNote, UsersOverview,
};
pub use references::{incoming_keys, IncomingKey};
pub use restore::{
    inspect_script, RestoreError, RestoreOptions, RestorePreview, RestoreProgress, RestoreScript,
    RestoreSummary,
};
pub use session::{Canceller, Session};
pub use sql::{
    is_read_only_statement, quote_ident, split_statements, split_with_risks, EditSource, Risk,
};
pub use value::{Collected, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Engine {
    Postgres,
    Mysql,
    Mariadb,
    Mssql,
    Sqlite,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TlsMode {
    #[default]
    Verify,
    NoVerify,
    Disable,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct TlsOptions {
    pub mode: TlsMode,
    pub ca_pem: Option<String>,
    pub client_cert_pem: Option<String>,
    pub client_key_pem: Option<String>,
}

impl std::fmt::Debug for TlsOptions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let key = self.client_key_pem.as_ref().map(|_| "<redacted>");
        f.debug_struct("TlsOptions")
            .field("mode", &self.mode)
            .field("ca_pem", &self.ca_pem)
            .field("client_cert_pem", &self.client_cert_pem)
            .field("client_key_pem", &key)
            .finish()
    }
}

impl TlsOptions {
    fn client_identity(&self) -> Result<Option<(&str, &str)>, DbError> {
        match (&self.client_cert_pem, &self.client_key_pem) {
            (Some(cert), Some(key)) => Ok(Some((cert, key))),
            (None, None) => Ok(None),
            _ => Err(DbError::new(
                DbErrorKind::Tls,
                "client cert and key must both be set",
            )),
        }
    }
}

pub trait AsyncStream: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin> AsyncStream for T {}
pub type BoxedStream = Box<dyn AsyncStream>;

pub enum Transport {
    Tcp,
    Stream(BoxedStream),
}

#[derive(Clone)]
pub struct ConnectOptions {
    pub engine: Engine,
    pub host: String,
    pub port: u16,
    pub database: Option<String>,
    pub username: String,
    pub password: Option<String>,
    pub tls: TlsOptions,
    pub read_only: bool,
    pub sqlite_path: Option<PathBuf>,
    pub connect_timeout: Duration,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Column {
    pub name: String,
    pub type_name: String,
}

pub trait ResultSink: Send {
    fn begin_result(&mut self, columns: Vec<Column>);
    fn rows(&mut self, rows: Vec<Vec<Value>>);
}

#[derive(Debug, Clone, Copy)]
pub struct ExecOptions {
    pub row_limit: usize,
    pub batch_rows: usize,
    /// Runs as on a read-only connection whatever the connection's own setting.
    pub read_only: bool,
    pub whole_values: bool,
    /// Text longer than this many bytes arrives as a `Value::TextPreview`.
    pub text_preview: Option<usize>,
    pub origin: Origin,
    /// Shows the statement's plan instead of running it.
    pub explain: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Origin {
    #[default]
    Generated,
    User {
        manual: bool,
    },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct TxState {
    pub open: bool,
    pub statements: u32,
    pub failed: bool,
}

impl ExecOptions {
    pub const fn rows(row_limit: usize, batch_rows: usize) -> Self {
        Self {
            row_limit,
            batch_rows,
            read_only: false,
            whole_values: false,
            text_preview: None,
            origin: Origin::Generated,
            explain: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ExecSummary {
    pub rows_affected: Option<u64>,
    pub truncated: bool,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct SchemaTree {
    pub schemas: Vec<SchemaNode>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct DatabaseList {
    pub current: Option<String>,
    pub names: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct SchemaNode {
    pub name: String,
    pub tables: Vec<TableNode>,
    pub routines: Vec<RoutineNode>,
    pub triggers: Vec<TriggerNode>,
    pub sequences: Vec<SequenceNode>,
}

impl SchemaNode {
    fn named(name: String) -> Self {
        Self {
            name,
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct RoutineNode {
    pub name: String,
    pub kind: RoutineKind,
    pub arguments: Option<String>,
    pub returns: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RoutineKind {
    Function,
    Procedure,
}

#[derive(Debug, Clone, Serialize)]
pub struct TriggerNode {
    pub name: String,
    pub table: String,
    pub timing: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SequenceNode {
    pub name: String,
    pub type_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TableNode {
    pub name: String,
    pub kind: TableKind,
    pub columns: Vec<ColumnNode>,
    pub rows: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TableKind {
    Table,
    View,
}

#[derive(Debug, Clone, Serialize)]
pub struct ColumnNode {
    pub name: String,
    pub type_name: String,
    pub nullable: bool,
    pub primary_key: bool,
    /// Computed, identity or row-version: the database writes it.
    pub generated: bool,
    /// A conflict check can match its value as text.
    pub comparable: bool,
}

static SCRATCH_DIR: OnceLock<PathBuf> = OnceLock::new();
/// The scratch subdirectory data comparisons spool to; anything left there at startup is stale.
pub const SCRATCH_AREA: &str = "voltius-data-diff";

// Android's std temp dir is not app-writable; the app passes its cache dir here.
pub fn set_scratch_dir(dir: PathBuf) {
    let _ = SCRATCH_DIR.set(dir);
}

fn scratch_dir() -> PathBuf {
    SCRATCH_DIR.get().cloned().unwrap_or_else(env::temp_dir)
}

pub async fn connect(
    opts: ConnectOptions,
    transport: Transport,
) -> Result<Box<dyn Session>, DbError> {
    use Engine::*;
    let gate = session::Gate::default();
    let g = gate.clone();
    match opts.engine {
        Postgres => open(&opts, gate, postgres::connect(&opts, transport, g)).await,
        Mysql | Mariadb => open(&opts, gate, mysql::connect(&opts, transport, g)).await,
        Mssql => open(&opts, gate, mssql::connect(&opts, transport, g)).await,
        Sqlite => open(&opts, gate, sqlite::connect(&opts, g)).await,
    }
}

async fn open<D: session::Driver>(
    opts: &ConnectOptions,
    gate: session::Gate,
    connecting: impl Future<Output = Result<(D, Canceller), DbError>>,
) -> Result<Box<dyn Session>, DbError> {
    let identified = async {
        let (mut driver, canceller) = connecting.await?;
        let id = monitor::backend_id(&mut driver, opts.engine).await?;
        Ok::<_, DbError>((driver, canceller, id))
    };
    match net::with_timeout(opts.connect_timeout, identified).await {
        Ok((driver, canceller, id)) => {
            let conn = session::Conn::new(opts, driver, gate, canceller).with_backend_id(id);
            Ok(Box::new(conn))
        }
        Err(e) => {
            gate.close();
            Err(e)
        }
    }
}

#[cfg(test)]
mod send_bounds {
    use super::*;

    fn is_send<T: Send>(_: &T) {}

    #[allow(dead_code)]
    fn connect_is_send(opts: ConnectOptions, transport: Transport) {
        is_send(&connect(opts, transport));
    }

    #[allow(dead_code)]
    fn import_is_send(
        session: &mut dyn Session,
        req: &ImportRequest,
        path: &std::path::Path,
        format: &CsvFormat,
        cancel: &std::sync::atomic::AtomicBool,
    ) {
        is_send(&import_table(session, req, path, format, cancel, |_| {}));
    }

    #[allow(dead_code)]
    fn dump_is_send(
        session: &mut dyn Session,
        req: &DumpRequest,
        cancel: &std::sync::atomic::AtomicBool,
    ) {
        is_send(&dump(session, req, Vec::new(), cancel, |_| {}));
    }

    #[allow(dead_code)]
    fn data_diff_is_send(
        source: &mut dyn Session,
        target: &mut dyn Session,
        req: &DataDiffRequest,
        cancel: &std::sync::atomic::AtomicBool,
    ) {
        is_send(&data_diff(
            source,
            target,
            req,
            Some(Vec::<u8>::new()),
            cancel,
            |_| {},
        ));
    }

    #[allow(dead_code)]
    fn copy_is_send(
        source: &mut dyn Session,
        target: &mut dyn Session,
        spool: CopySpool,
        plan: &CopyPlan,
        req: &CopyRequest,
        cancel: &std::sync::atomic::AtomicBool,
    ) {
        is_send(&copy_target(target, &req.target, cancel));
        is_send(&write_effects(target, &req.target, cancel));
        is_send(&copy_source(source, plan, req, cancel, |_| {}));
        is_send(&copy_into(target, spool, plan, req, cancel, |_| {}));
    }

    #[allow(dead_code)]
    fn snapshot_is_send(session: &mut dyn Session, cancel: &std::sync::atomic::AtomicBool) {
        is_send(&snapshot(session, Some("public"), cancel, |_| {}));
    }

    #[allow(dead_code)]
    fn design_plan_is_send(
        session: &mut dyn Session,
        design: &TableDesign,
        cancel: &std::sync::atomic::AtomicBool,
    ) {
        is_send(&design_plan(session, design, cancel));
        is_send(&design_apply(session, design, &[], cancel));
    }
}
