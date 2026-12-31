// One entry per field of a saved object. The tool schemas, what a read returns and how a
// patch lands on a record all come from it, so a field is added to the app and here, nowhere else.
// Nothing is exposed by default: a new field fails the type check until it is listed.
import { z } from "zod";
import { vaultOf } from "./domains/vaultOf";

/** Not a field of the generic tools, and why. A patch keeps its saved value. */
interface Hidden { hidden: string }
/** Accepts less than the app stores, and why. */
interface Narrowed { schema: z.ZodType; narrowed: string }
type Entry = z.ZodType | Hidden | Narrowed;

export const hidden = (reason: string): Hidden => ({ hidden: reason });
export const narrowed = <S extends z.ZodType>(schema: S, reason: string) => ({ schema, narrowed: reason });

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;

/** Also catches a new sub-field, enum value or union member: the schema must be the app's type exactly. */
type Checked<Form, F> = {
  [K in keyof F]: K extends keyof Form
    ? F[K] extends z.ZodType
      ? Equal<z.output<F[K]>, NonNullable<Form[K]>> extends true ? F[K] : { schemaDiffersFrom: NonNullable<Form[K]> }
      : F[K]
    : never;
};

type SchemaOf<E> = E extends z.ZodType ? E : E extends { schema: infer S extends z.ZodType } ? S : never;
type ExposedKey<F> = { [K in keyof F]: F[K] extends Hidden ? never : K }[keyof F];
export type ExposedSchemas<F> = { [K in ExposedKey<F>]: SchemaOf<F[K]> };

export const objectFields = <Form>() =>
  <const F extends Record<keyof Form, Entry>>(fields: F & Checked<Form, F>): F => fields;

export function exposed<F extends Record<string, Entry>>(fields: F): ExposedSchemas<F> {
  return Object.fromEntries(
    Object.entries(fields).flatMap(([key, entry]) =>
      "hidden" in entry ? [] : [[key, "narrowed" in entry ? entry.schema : entry]]),
  ) as ExposedSchemas<F>;
}

/** `Allowed`, or an error naming what `Actual` holds beyond it: assignability alone lets extra keys through. */
export type NoExtra<Allowed, Actual> =
  [Exclude<keyof Actual, keyof Allowed>] extends [never] ? Allowed : { notListed: Exclude<keyof Actual, keyof Allowed> };

const renameKeys = (rename: (key: string) => string) =>
  <T>(o: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(o).map(([key, value]) => [rename(key), value]));

/** For the tools whose arguments are camelCase. */
export const camelKeys = renameKeys((key) => key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()));
export const snakeKeys = renameKeys((key) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`));

type OptionalKey<T> = { [K in keyof T]-?: undefined extends T[K] ? K : never }[keyof T];
type Placed = { id: string; vault_id?: string; folder_id?: string };
type View<Form, Key> = { id: string; vault_id: string; folder_id: string | null }
  & Pick<Form, Exclude<Extract<Key, keyof Form>, "vault_id" | "folder_id">>;

/** What the tools and the plugin API share for one kind of object. */
export function objectTable<Form extends object>() {
  return <F extends Record<keyof Form, Entry>>({ fields, required, clearable, defaults }: {
    fields: F;
    /** Must be given on create. */
    required: readonly ExposedKey<F>[];
    /** null removes the value. */
    clearable: readonly (ExposedKey<F> & OptionalKey<Form>)[];
    /** For the fields the app always stores. */
    defaults: Omit<Form, OptionalKey<Form>>;
  }) => {
    const schemas = Object.entries(exposed(fields)) as [string, z.ZodType][];
    const has = (keys: readonly unknown[], key: string) => keys.includes(key);
    const patch = Object.fromEntries(schemas.map(([key, schema]) =>
      [key, has(clearable, key) ? schema.nullable().optional() : schema.optional()]));
    const create = Object.fromEntries(schemas.map(([key, schema]) =>
      [key, has(required, key) ? schema : schema.optional()]));
    const fallback = defaults as Record<string, unknown>;

    /** The exposed fields of a record. */
    const read = (record: object) =>
      Object.fromEntries(schemas.map(([key]) => [key, (record as Record<string, unknown>)[key]])) as Partial<Form>;

    return {
      create,
      patch,
      read,
      view: (record: Placed & Omit<Form, keyof Placed>) => ({
        id: record.id,
        ...read(record),
        vault_id: vaultOf(record),
        folder_id: record.folder_id ?? null,
      }) as unknown as View<Form, ExposedKey<F>>,
      /** The full record a store write wants: stores replace, so a partial patch has to ride all of it. */
      merge: (base: object | null, input: object): Form => {
        const from = (base ?? {}) as Record<string, unknown>;
        const given = input as Record<string, unknown>;
        return Object.fromEntries(Object.keys(fields).map((key) => {
          const value = "hidden" in fields[key as keyof Form] ? undefined : given[key];
          if (value === null && has(clearable, key)) return [key, undefined];
          return [key, value ?? from[key] ?? fallback[key]];
        })) as Form;
      },
    };
  };
}
