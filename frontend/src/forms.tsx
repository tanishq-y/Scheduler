import { useState, type FormEvent, type ReactNode } from 'react';
import { errorMessage } from './api';

export function field(data: FormData, name: string) {
  return String(data.get(name) ?? '');
}

export function ActionForm({ children, label, action, className, resetOnSuccess }: {
  children?: ReactNode;
  label: string;
  action: (data: FormData) => Promise<void | string>;
  className?: string;
  resetOnSuccess?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [success, setSuccess] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setFailure('');
    setSuccess('');
    try {
      setSuccess((await action(data)) ?? '');
      if (resetOnSuccess) form.reset();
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
