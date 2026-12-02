// Catalog SQL behind describeTable. Every query takes (schema, table) unless
// noted and returns the canonical row shapes documented in describe.ts.

const PG_FOREIGN_KEYS = (filter: string) => `SELECT con.conname, n.nspname, c.relname, a.attname, rn.nspname, rc.relname, ra.attname, con.confupdtype::text, con.confdeltype::text
FROM pg_catalog.pg_constraint con
JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_class rc ON rc.oid = con.confrelid
JOIN pg_catalog.pg_namespace rn ON rn.oid = rc.relnamespace
CROSS JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS k(attnum, refnum, i)
JOIN pg_catalog.pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
JOIN pg_catalog.pg_attribute ra ON ra.attrelid = con.confrelid AND ra.attnum = k.refnum
WHERE con.contype = 'f' AND ${filter}
ORDER BY n.nspname, c.relname, con.conname, k.i`;

export const PG_QUERIES = {
  indexes: `SELECT i.relname, CASE WHEN ix.indisunique THEN 1 ELSE 0 END, CASE WHEN ix.indisprimary THEN 1 ELSE 0 END, am.amname, pg_catalog.pg_get_indexdef(ix.indexrelid),
  CASE WHEN ix.indkey[k.n - 1] = 0 THEN pg_catalog.pg_get_indexdef(ix.indexrelid, k.n, true) ELSE a.attname END
FROM pg_catalog.pg_index ix
JOIN pg_catalog.pg_class i ON i.oid = ix.indexrelid
JOIN pg_catalog.pg_class c ON c.oid = ix.indrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_am am ON am.oid = i.relam
CROSS JOIN LATERAL generate_series(1, ix.indnkeyatts) AS k(n)
LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = ix.indkey[k.n - 1]
WHERE n.nspname = ? AND c.relname = ?
ORDER BY ix.indisprimary DESC, i.relname, k.n`,
  foreignKeys: PG_FOREIGN_KEYS("n.nspname = ? AND c.relname = ?"),
  // Partition clones of a constraint point at the same parent; keep the root.
  referencedBy: PG_FOREIGN_KEYS("con.conparentid = 0 AND rn.nspname = ? AND rc.relname = ?"),
  constraints: `SELECT con.conname, con.contype::text, pg_catalog.pg_get_constraintdef(con.oid, true)
FROM pg_catalog.pg_constraint con
JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = ? AND c.relname = ? AND con.contype <> 'n'
ORDER BY CASE con.contype WHEN 'p' THEN 0 WHEN 'u' THEN 1 WHEN 'f' THEN 2 WHEN 'c' THEN 3 ELSE 4 END, con.conname`,
  triggers: `SELECT t.tgname, t.tgtype::int, pg_catalog.pg_get_triggerdef(t.oid, true)
FROM pg_catalog.pg_trigger t
JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = ? AND c.relname = ? AND NOT t.tgisinternal
ORDER BY t.tgname`,
};

const MS_FOREIGN_KEYS = (filter: string) => `SELECT fk.name, ps.name, pt.name, pc.name, rs.name, rt.name, rc.name, fk.update_referential_action_desc, fk.delete_referential_action_desc
FROM sys.foreign_keys fk
JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
JOIN sys.objects pt ON pt.object_id = fk.parent_object_id
JOIN sys.schemas ps ON ps.schema_id = pt.schema_id
JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
JOIN sys.objects rt ON rt.object_id = fk.referenced_object_id
JOIN sys.schemas rs ON rs.schema_id = rt.schema_id
JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
WHERE ${filter}
ORDER BY ps.name, pt.name, fk.name, fkc.constraint_column_id`;

export const SQLSERVER_QUERIES = {
  // Extra columns: included, descending, unique constraint. Columnstore columns count as keys.
  indexes: `SELECT i.name, CAST(i.is_unique AS int), CAST(i.is_primary_key AS int), i.type_desc, i.filter_definition, c.name,
  CASE WHEN i.type IN (5, 6) THEN 0 ELSE CAST(ic.is_included_column AS int) END, CAST(ic.is_descending_key AS int), CAST(i.is_unique_constraint AS int)
FROM sys.indexes i
JOIN sys.objects o ON o.object_id = i.object_id
JOIN sys.schemas s ON s.schema_id = o.schema_id
JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
WHERE s.name = ? AND o.name = ? AND i.index_id > 0 AND i.is_hypothetical = 0
ORDER BY i.is_primary_key DESC, i.name, ic.is_included_column, ic.key_ordinal, ic.index_column_id`,
  foreignKeys: MS_FOREIGN_KEYS("ps.name = ? AND pt.name = ?"),
  referencedBy: MS_FOREIGN_KEYS("rs.name = ? AND rt.name = ?"),
  // Takes (schema, table) twice: CHECK constraints, then DEFAULT constraints.
  constraints: `SELECT cc.name, 'check', 'CHECK ' + cc.definition
FROM sys.check_constraints cc JOIN sys.objects o ON o.object_id = cc.parent_object_id JOIN sys.schemas s ON s.schema_id = o.schema_id
WHERE s.name = ? AND o.name = ?
UNION ALL
SELECT dc.name, 'other', 'DEFAULT ' + dc.definition + ' FOR ' + QUOTENAME(c.name)
FROM sys.default_constraints dc
JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id
JOIN sys.objects o ON o.object_id = dc.parent_object_id JOIN sys.schemas s ON s.schema_id = o.schema_id
WHERE s.name = ? AND o.name = ?
ORDER BY 2, 1`,
  triggers: `SELECT tr.name, CASE WHEN tr.is_instead_of_trigger = 1 THEN 'INSTEAD OF' ELSE 'AFTER' END, te.type_desc, OBJECT_DEFINITION(tr.object_id)
FROM sys.triggers tr
JOIN sys.objects o ON o.object_id = tr.parent_id
JOIN sys.schemas s ON s.schema_id = o.schema_id
LEFT JOIN sys.trigger_events te ON te.object_id = tr.object_id
WHERE s.name = ? AND o.name = ?
ORDER BY tr.name, te.type`,
};

const MYSQL_FOREIGN_KEYS = (filter: string) => `SELECT k.constraint_name, k.table_schema, k.table_name, k.column_name, k.referenced_table_schema, k.referenced_table_name, k.referenced_column_name, r.update_rule, r.delete_rule
FROM information_schema.key_column_usage k
JOIN information_schema.referential_constraints r ON r.constraint_schema = k.constraint_schema AND r.constraint_name = k.constraint_name AND r.table_name = k.table_name
WHERE k.referenced_table_name IS NOT NULL AND ${filter}
ORDER BY k.table_schema, k.table_name, k.constraint_name, k.ordinal_position`;

const MYSQL_CONSTRAINT_ORDER =
  " ORDER BY CASE tc.constraint_type WHEN 'PRIMARY KEY' THEN 0 WHEN 'UNIQUE' THEN 1 WHEN 'FOREIGN KEY' THEN 2 ELSE 3 END, tc.constraint_name";

export const MYSQL_QUERIES = {
  indexes: `SELECT index_name, CASE WHEN non_unique = 0 THEN 1 ELSE 0 END, CASE WHEN index_name = 'PRIMARY' THEN 1 ELSE 0 END, index_type, NULL, column_name
FROM information_schema.statistics
WHERE table_schema = ? AND table_name = ?
ORDER BY CASE WHEN index_name = 'PRIMARY' THEN 0 ELSE 1 END, index_name, seq_in_index`,
  foreignKeys: MYSQL_FOREIGN_KEYS("k.table_schema = ? AND k.table_name = ?"),
  referencedBy: MYSQL_FOREIGN_KEYS("k.referenced_table_schema = ? AND k.referenced_table_name = ?"),
  /** MariaDB scopes CHECK names per table, MySQL per schema. */
  constraints: (mariadb: boolean) =>
    "SELECT tc.constraint_name, tc.constraint_type, cc.check_clause FROM information_schema.table_constraints tc LEFT JOIN information_schema.check_constraints cc ON cc.constraint_schema = tc.constraint_schema AND cc.constraint_name = tc.constraint_name" +
    (mariadb ? " AND cc.table_name = tc.table_name" : "") +
    " WHERE tc.table_schema = ? AND tc.table_name = ?" +
    MYSQL_CONSTRAINT_ORDER,
  constraintsWithoutChecks:
    "SELECT tc.constraint_name, tc.constraint_type, NULL FROM information_schema.table_constraints tc WHERE tc.table_schema = ? AND tc.table_name = ?" +
    MYSQL_CONSTRAINT_ORDER,
  triggers: `SELECT trigger_name, action_timing, event_manipulation, action_statement
FROM information_schema.triggers
WHERE event_object_schema = ? AND event_object_table = ?
ORDER BY action_timing, event_manipulation, action_order`,
};

/** `from` is the quoted `<schema>.sqlite_schema`. */
export const SQLITE_QUERIES = {
  // (table, schema, schema)
  indexes: (from: string) => `SELECT il.name, il."unique", CASE WHEN il.origin = 'pk' THEN 1 ELSE 0 END, NULL, m.sql, ii.name
FROM pragma_index_list(?, ?) il
JOIN pragma_index_info(il.name, ?) ii
LEFT JOIN ${from} m ON m.type = 'index' AND m.name = il.name
ORDER BY il.origin = 'pk' DESC, il.name, ii.seqno`,
  // (table, schema)
  foreignKeys: `SELECT id, seq, "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list(?, ?) ORDER BY id, seq`,
  // (schema, table)
  referencedBy: (from: string) => `SELECT m.name, f.id, f.seq, f."table", f."from", f."to", f.on_update, f.on_delete, m.sql
FROM ${from} m JOIN pragma_foreign_key_list(m.name, ?) f
WHERE m.type = 'table' AND f."table" = ? COLLATE NOCASE
ORDER BY m.name, f.id, f.seq`,
  // (table)
  triggers: (from: string) => `SELECT name, sql FROM ${from} WHERE type = 'trigger' AND tbl_name = ? ORDER BY name`,
  // (table, schema)
  primaryKey: `SELECT name FROM pragma_table_info(?, ?) WHERE pk > 0 ORDER BY pk`,
};
