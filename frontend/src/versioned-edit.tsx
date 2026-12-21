import { useEffect, useLayoutEffect, useState } from 'react';
import { accessLost, errorMessage, get } from './api';

type Versioned = { version: number };
type Value = string | string[];
type Values = Record<string, Value>;

const unsaved = new Set<string>();

function beforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = '';
}

export function confirmDiscardEdits(editor?: string) {
  const dirty = editor === undefined ? unsaved.size > 0 : unsaved.has(editor);
  return !dirty || window.confirm('Discard unsaved edits and leave this editor?');
}

function useNavigationGuard(key: string, dirty: boolean) {
  useLayoutEffect(() => {
    if (!dirty) return;
    if (unsaved.size === 0) window.addEventListener('beforeunload', beforeUnload);
    unsaved.add(key);
    return () => {
      unsaved.delete(key);
      if (unsaved.size === 0) window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [key, dirty]);
}

export function useEditableRecord<T extends Versioned>(path: string | null, revision: number) {
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();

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

export function useVersionedEdit<T extends Versioned, V extends Values>(key: string, saved: T, fields: (record: T) => V) {
  const [edit, setEdit] = useState<{ base: T; values: V }>();
  const base = edit?.base ?? saved;
  const original = fields(base);
  const latest = fields(saved);
  const values = edit?.values ?? latest;
  const keys = Object.keys(latest) as (keyof V)[];
  const dirty = edit !== undefined;
  const conflict = dirty && base.version !== saved.version;
  useNavigationGuard(key, dirty);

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

  return { base, values, dirty, conflict, change, differences, reapply, discard: () => setEdit(undefined) };
}

export function EditConflict({ rows, reapply }: {
  rows: { label: string; saved: string; draft: string }[]; reapply: () => void;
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
      <p>Reapplying keeps your changed fields and takes the saved values for the other fields.</p>
      <button type="button" className="text-button" onClick={reapply}>Reapply my edits</button>
    </details>
  </section>;
}
