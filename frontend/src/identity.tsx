import { useState } from 'react';
import { ApiError, get, send, type Session } from './api';
import { ActionForm, field } from './forms';

export function SignIn({ onSignedIn }: { onSignedIn: (session: Session) => void }) {
  return (
    <ActionForm label="Sign in" action={async (data) => {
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

export function AcceptInvite({ token, session, onSignedIn, onAccepted }: {
  token: string;
  session: Session | null;
  onSignedIn: (session: Session) => void;
  onAccepted: () => void;
}) {
  const [existing, setExisting] = useState(false);
  if (!token) {
    return <p className="error" role="alert">Open the full invitation link from your email, or ask an admin to send a new one.</p>;
  }
  if (!session && existing) {
    return <>
      <p>Sign in using the email that received the invitation.</p>
      <SignIn onSignedIn={onSignedIn} />
      <button className="text-button" onClick={() => setExisting(false)}>Create an account</button>
    </>;
  }
  return <>
    <ActionForm label="Accept invitation" action={async (data) => {
      try {
        await send('/invitations/accept', { token, password: session ? undefined : field(data, 'password') });
        onAccepted();
      } catch (error) {
        if (error instanceof ApiError && error.code === 'INVITED_ACCOUNT_REQUIRED') {
          setExisting(true);
          return;
        }
        throw error;
      }
    }}>
      {session ? <p>Accepting as {session.email}</p> : <NewPassword />}
    </ActionForm>
    {!session && <button className="text-button" onClick={() => setExisting(true)}>I already have an account</button>}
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
