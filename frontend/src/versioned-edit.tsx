import { createContext, useContext, useEffect, useLayoutEffect, useState } from 'react';
import { accessLost, errorMessage, get } from './api';

type Versioned = { version: number | string };
type Value = string | string[];
type Values = Record<string, Value>;

const unsaved = new Map<string, object | string>();
const discardActions = new Map<string, () => void>();
export const RetainedEdits = createContext<Map<string, unknown> | undefined>(undefined);

function beforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = '';
}

function hasUnsavedEdits(editor?: string) {
  return editor === undefined ? unsaved.size > 0 : unsavedEdits(editor).length > 0;
}

export function describeDiscardEdits(confirmation: string, editor?: string) {
  return confirmation + (hasUnsavedEdits(editor) ? '\n\nUnsaved edits in this selection will be discarded.' : '');
}

export function confirmDiscardEdits(editor?: string | string[]) {
  const paths = editor === undefined ? [...unsaved] : (typeof editor === 'string' ? [editor] : editor).flatMap(unsavedEdits);
  if (!paths.length) return true;
  if (!window.confirm('Discard unsaved edits and leave this editor?')) return false;
  for (const [path] of paths) discardActions.get(path)?.();
  return true;
}

export function unsavedEdits(key: string) {
  return [...unsaved].filter(([path]) => path === key || path.startsWith(key + '/'));
}

export function useNavigationGuard(key: string, draft: object | string | undefined, discard?: () => void) {
  useLayoutEffect(() => {
    if (draft === undefined) return;
    if (unsaved.size === 0) window.addEventListener('beforeunload', beforeUnload);
    unsaved.set(key, draft);
    if (discard) discardActions.set(key, discard);
    return () => {
      unsaved.delete(key);
      discardActions.delete(key);
      if (unsaved.size === 0) window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [key, draft, discard]);
}

export function useRetainedInput<T>(key: string, initial: T, enabled = true) {
  const edits = useContext(RetainedEdits);
  const [value, setValue] = useState<T>(() => enabled && edits?.has(key) ? edits.get(key) as T : initial);
  useLayoutEffect(() => {
    if (!enabled || !edits) return;
    if (value === initial || value === undefined) edits.delete(key);
    else edits.set(key, value);
  }, [edits, enabled, initial, key, value]);
  function reset() {
    if (enabled) edits?.delete(key);
    setValue(initial);
  }
  return [value, setValue, reset] as const;
}

export function useEditableRecord<T extends { version: number }>(path: string | null, revision: number) {
  const [result, setResult] = useState<{ path: string; data?: T; error?: string; failure?: unknown }>();

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    get<T>(path, controller.signal).then((data) => {
      if (!controller.signal.aborted) setResult((previous) => previous?.path === path && previous.data && previous.data.version > data.version
        ? previous : { path, data });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setResult((previous) => ({
        path,
        data: !accessLost(error) && previous?.path === path ? previous.data : undefined,
        error: errorMessage(error),
        failure: error,
      }));
    });
    return () => controller.abort();
  }, [path, revision]);

  function acceptSaved(data: T) {
    setResult((previous) => previous && previous.path === path && previous.data && previous.data.version <= data.version
      ? { path: previous.path, data } : previous);
  }

  return { ...(result?.path === path ? result : undefined), acceptSaved };
}

function same(left: Value, right: Value) {
  if (typeof left === 'string' || typeof right === 'string') return left === right;
  return left.length === right.length && left.every((value) => right.includes(value));
}

export function useVersionedEdit<T extends Versioned, V extends Values>(key: string, saved: T, fields: (record: T) => V,
  retain = false) {
  const [edit, setEdit, reset] = useRetainedInput<{ base: T; values: V } | undefined>(key, undefined, retain);
  const base = edit?.base ?? saved;
  const original = fields(base);
  const latest = fields(saved);
  const values = edit?.values ?? latest;
  const keys = Object.keys(latest) as (keyof V)[];
  const dirty = edit !== undefined;
  const conflict = dirty && base.version !== saved.version;
  useNavigationGuard(key, edit, retain ? reset : undefined);

  function change<K extends keyof V>(field: K, value: V[K]) {
    setEdit((previous) => {
      const base = previous?.base ?? saved;
      const original = fields(base);
      const values = { ...(previous?.values ?? original), [field]: value };
      return keys.some((key) => !same(values[key], original[key])) ? { base, values } : undefined;
    });
  }

  function reapply() {
    const rebased = { ...latest };
    for (const field of keys) {
      if (!same(values[field], original[field])) rebased[field] = values[field];
    }
    setEdit(keys.some((field) => !same(rebased[field], latest[field])) ? { base: saved, values: rebased } : undefined);
  }

  function differences(labels: Record<keyof V, string>, format?: (field: keyof V, value: V[keyof V]) => string) {
    function display(field: keyof V, value: V[keyof V]) {
      const formatted: Value = format ? format(field, value) : value;
      return (typeof formatted === 'string' ? formatted : formatted.join(', ')) || 'Empty';
    }
    return keys.filter((field) => !same(latest[field], original[field]) || !same(values[field], original[field]))
      .map((field) => ({ label: labels[field], saved: display(field, latest[field]), draft: display(field, values[field]) }));
  }

  return { base, values, dirty, conflict, change, differences, reapply, discard: reset };
}

export function EditConflict({ rows, reapply }: {
  rows: { label: string; saved: string; draft: string }[]; reapply?: () => void;
}) {
  return <section className="edit-conflict">
    <p role="status">Updated by a teammate. Review the saved values before saving your edits.</p>
    <details>
      <summary>Compare with saved values</summary>
      <dl>
        {rows.map((row) => <div key={row.label}>
          <dt>{row.label}</dt>
          <dd><strong>Saved</strong><p>{row.saved}</p></dd>
          <dd><strong>Your draft</strong><p>{row.draft}</p></dd>
        </div>)}
      </dl>
      {reapply && <>
        <p>Reapplying keeps your changed fields and takes the saved values for the other fields.</p>
        <button type="button" className="text-button" onClick={reapply}>Reapply my edits</button>
      </>}
    </details>
  </section>;
}
