import { useState, type FormEvent, type ReactNode } from 'react';
import { errorMessage } from './api';

export function field(data: FormData, name: string) {
  return String(data.get(name) ?? '');
}

export function ActionForm({ children, label, action, className }: {
  children: ReactNode;
  label: string;
  action: (data: FormData) => Promise<void | string>;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [success, setSuccess] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setFailure('');
    setSuccess('');
    try {
      setSuccess((await action(data)) ?? '');
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={className} onSubmit={submit}>
      <fieldset disabled={busy}>
        {children}
        <button type="submit">{label}</button>
      </fieldset>
      {failure && <p className="error" role="alert">{failure}</p>}
      {success && <p className="success" role="status">{success}</p>}
    </form>
  );
}
