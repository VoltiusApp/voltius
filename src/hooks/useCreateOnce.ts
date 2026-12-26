import { useRef } from "react";

type SaveItem<T> = (target: T | null, onCreated: (created: T) => void) => void | Promise<void>;

interface Draft<T> {
  session: string;
  created: T | null;
  creating: Promise<void> | null;
}

/**
 * Autosaves of one new item can overlap: later ones wait for the first create, then update what it made.
 * `session` names the open form; `show` runs only while that form is still the open one.
 */
export function useCreateOnce<T>(session: string, show: (created: T) => void) {
  const open = useRef<Draft<T>>({ session, created: null, creating: null });
  if (open.current.session !== session) open.current = { session, created: null, creating: null };
  const draft = open.current;

  return async (editing: T | null, save: SaveItem<T>): Promise<void> => {
    while (!editing && draft.creating) await draft.creating;
    const target = editing ?? draft.created;
    if (target) return save(target, () => {});

    const create = Promise.resolve(save(null, (created) => {
      draft.created = created;
      if (open.current === draft) show(created);
    }));
    draft.creating = create.catch(() => {}).then(() => { draft.creating = null; });
    return create;
  };
}

/** The `save` of a store whose create and update both take the form's data. */
export const createOrUpdate = <T extends { id: string }, D>(
  data: D,
  create: (data: D) => Promise<T>,
  update: (id: string, data: D) => Promise<unknown>,
) => async (target: { id: string } | null, onCreated: (created: T) => void): Promise<void> => {
  if (target) await update(target.id, data);
  else onCreated(await create(data));
};
