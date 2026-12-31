import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, get, send, type Session } from './api';
import { ActionForm, field } from './forms';

export function SignIn({ onSignedIn, secondaryAction }: { onSignedIn: (session: Session) => void; secondaryAction?: ReactNode }) {
  return (
    <ActionForm label="Sign in" secondaryAction={secondaryAction} action={async (data) => {
      await send('/session', new URLSearchParams({ email: field(data, 'email'), password: field(data, 'password') }));
      onSignedIn(await get<Session>('/session'));
    }}>
      <label>Email<input name="email" type="email" autoComplete="username" maxLength={254} required /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
    </ActionForm>
  );
}

export function RequestReset() {
  return (
    <ActionForm label="Send reset link" action={async (data) => {
      await send('/password-resets', { email: field(data, 'email') });
      return 'If an account uses that email, a reset link will arrive shortly.';
    }}>
      <label>Email<input name="email" type="email" autoComplete="username" maxLength={254} required /></label>
    </ActionForm>
  );
}

export function AcceptInvite({ token, session, onSignedIn, onSwitchAccount, onAccepted }: {
  token: string;
  session: Session | null;
  onSignedIn: (session: Session) => void;
  onSwitchAccount: () => Promise<void>;
  onAccepted: () => void;
}) {
  const [existing, setExisting] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const signInHeading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { if (existing && !session) signInHeading.current?.focus(); }, [existing, session]);
  if (!token || unavailable) {
    return <p className="error" role="alert">{unavailable ? 'This invitation expired, was already used, or is invalid. Ask an administrator for a new invitation.'
      : 'Open the full invitation link you received, or ask an administrator for a new one.'}</p>;
  }
  if (!session && existing) {
    return <>
      <h2 ref={signInHeading} tabIndex={-1}>Sign in to accept this invitation</h2>
      <p>Use the email address the invitation was created for.</p>
      <SignIn onSignedIn={onSignedIn} secondaryAction={
        <button type="button" className="action-control action-secondary" onClick={() => setExisting(false)}>Create an account</button>
      } />
    </>;
  }
  return <>
    <ActionForm label="Accept invitation" secondaryAction={session
      ? <button type="button" className="action-control action-secondary" onClick={() => {
        setExisting(true);
        void onSwitchAccount();
      }}>Switch account</button>
      : <button type="button" className="action-control action-secondary" onClick={() => setExisting(true)}>I already have an account</button>}
      action={async (data) => {
      try {
        await send('/invitations/accept', { token, password: session ? undefined : field(data, 'password') });
        onAccepted();
      } catch (error) {
        if (error instanceof ApiError && error.code === 'INVITED_ACCOUNT_REQUIRED') {
          setExisting(true);
          return;
        }
        if (error instanceof ApiError && error.code === 'LINK_UNAVAILABLE') {
          setUnavailable(true);
          return;
        }
        if (error instanceof ApiError && error.code === 'INVITATION_ACCOUNT_MISMATCH') {
          throw new ApiError(error.status, error.code, 'This invitation is for a different account. Switch accounts to continue.');
        }
        throw error;
      }
    }}>
      {session ? <p>Accepting as {session.email}</p> : <NewPassword />}
    </ActionForm>
  </>;
}

export function ResetPassword({ token, onReset }: { token: string; onReset: () => void }) {
  if (!token) {
    return <p className="error" role="alert">Open the full password reset link from your email, or request a new link.</p>;
  }
  return (
    <ActionForm label="Update password" action={async (data) => {
      await send('/password-resets/confirm', { token, password: field(data, 'password') });
      onReset();
    }}>
      <NewPassword />
    </ActionForm>
  );
}

function NewPassword() {
  return <label>New password
    <input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={72} required />
    <span className="muted">Use at least 12 characters.</span>
  </label>;
}
