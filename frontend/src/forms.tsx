import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { errorMessage } from './api';

export function field(data: FormData, name: string) {
  return String(data.get(name) ?? '');
}

export function ActionForm({ children, label, accessibleLabel, action, className, emphasis = 'primary', secondaryAction,
  resetOnSuccess, disabled, submitDisabled, confirmSubmit, describeConfirmation }: {
  children?: ReactNode;
  label: string;
  accessibleLabel?: string;
  action: (data: FormData, form: HTMLFormElement) => Promise<void | string>;
  className?: string;
  emphasis?: 'primary' | 'secondary' | 'danger';
  secondaryAction?: ReactNode;
  resetOnSuccess?: boolean;
  disabled?: boolean;
  submitDisabled?: boolean;
  confirmSubmit?: (data: FormData) => boolean;
  describeConfirmation?: (data: FormData) => string | undefined;
}) {
  const submitting = useRef(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const confirmationText = useRef<HTMLParagraphElement>(null);
  const restoreAfterCancel = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [success, setSuccess] = useState('');
  const [confirmation, setConfirmation] = useState<{ data: FormData; text: string }>();

  useLayoutEffect(() => {
    if (confirmation) confirmationText.current?.focus();
    else if (restoreAfterCancel.current) {
      restoreAfterCancel.current = false;
      if (submitButton.current?.matches(':disabled')) feedback.current?.focus();
      else submitButton.current?.focus();
    }
  }, [confirmation]);

  useLayoutEffect(() => {
    if (busy) return;
    const target = returnFocus.current;
    returnFocus.current = null;
    if (!target?.isConnected || document.activeElement !== document.body) return;
    if (target.matches(':disabled')) feedback.current?.focus();
    else target.focus();
  }, [busy, failure, success]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || submitDisabled || submitting.current || confirmation) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    if (describeConfirmation) {
      const text = describeConfirmation(data);
      if (text) {
        setFailure('');
        setSuccess('');
        setConfirmation({ data, text });
      }
      return;
    }
    if (confirmSubmit?.(data) === false) return;
    const focus = document.activeElement;
    void runAction(data, form, focus instanceof HTMLElement && form.contains(focus) ? focus : null);
  }

  function closeConfirmation() {
    restoreAfterCancel.current = true;
    setConfirmation(undefined);
  }

  async function runAction(data: FormData, form: HTMLFormElement, focus: HTMLElement | null) {
    returnFocus.current = focus;
    submitting.current = true;
    setBusy(true);
    setFailure('');
    setSuccess('');
    try {
      setSuccess((await action(data, form)) ?? '');
      if (resetOnSuccess) form.reset();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const button = <button type="submit" ref={submitButton} aria-label={accessibleLabel} disabled={submitDisabled}
    className={'action-control action-' + emphasis}>{label}</button>;

  return (
    <form className={className} onSubmit={submit}>
      <fieldset disabled={busy || disabled || !!confirmation}>
        {children}
        {secondaryAction !== undefined ? <div className="action-row">{button}{secondaryAction}</div> : button}
      </fieldset>
      {confirmation && <div className="form-confirmation" role="group" aria-label={'Confirm ' + label.toLowerCase()}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          closeConfirmation();
        }}>
        <p ref={confirmationText} tabIndex={-1}>{confirmation.text}</p>
        <div className="form-confirmation-actions">
          <button type="button" className="action-control action-secondary" onClick={closeConfirmation}>Cancel</button>
          <button type="button" className={'action-control ' + (emphasis === 'danger' ? 'action-danger-confirm' : 'action-primary')} onClick={() => {
            const form = submitButton.current?.form;
            if (!form || disabled || submitDisabled || describeConfirmation?.(confirmation.data) !== confirmation.text) {
              setFailure('This selection changed. Review the available choices and try again.');
              closeConfirmation();
              return;
            }
            setConfirmation(undefined);
            void runAction(confirmation.data, form, submitButton.current);
          }}>Confirm {label.toLowerCase()}</button>
        </div>
      </div>}
      <p ref={success ? feedback : undefined} tabIndex={success ? -1 : undefined} role="status"
        className={success ? 'success' : busy ? 'muted' : 'visually-hidden'}>{busy ? 'Working…' : success}</p>
      {failure && <p ref={feedback} tabIndex={-1} className="error" role="alert">{failure}</p>}
    </form>
  );
}
