import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { errorMessage } from './api';

export function field(data: FormData, name: string) {
  return String(data.get(name) ?? '');
}

export function ActionForm({ children, label, action, className, resetOnSuccess, disabled, submitDisabled, confirmSubmit }: {
  children?: ReactNode;
  label: string;
  action: (data: FormData) => Promise<void | string>;
  className?: string;
  resetOnSuccess?: boolean;
  disabled?: boolean;
  submitDisabled?: boolean;
  confirmSubmit?: () => boolean;
}) {
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [success, setSuccess] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || submitDisabled || submitting.current || confirmSubmit?.() === false) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    submitting.current = true;
    setBusy(true);
    setFailure('');
    setSuccess('');
    try {
      setSuccess((await action(data)) ?? '');
      if (resetOnSuccess) form.reset();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <form className={className} onSubmit={submit}>
      <fieldset disabled={busy || disabled}>
        {children}
        <button type="submit" disabled={submitDisabled}>{label}</button>
      </fieldset>
      {failure && <p className="error" role="alert">{failure}</p>}
      {success && <p className="success" role="status">{success}</p>}
    </form>
  );
}
