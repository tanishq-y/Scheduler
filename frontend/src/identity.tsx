import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, get, send, type Session } from './api';
import { ActionForm, field } from './forms';

async function startSession(login: string, password: string) {
  await send('/session', new URLSearchParams({ email: login, password }));
  return get<Session>('/session');
}

export function SignIn({ onSignedIn, secondaryAction, defaultLogin }: {
  onSignedIn: (session: Session) => void; secondaryAction?: ReactNode; defaultLogin?: string;
}) {
  return (
    <ActionForm label="Sign in" secondaryAction={secondaryAction} action={async (data) => {
      onSignedIn(await startSession(field(data, 'email'), field(data, 'password')));
    }}>
      <label>Email or username<input name="email" autoComplete="username" autoCapitalize="none" spellCheck={false}
        defaultValue={defaultLogin} maxLength={254} required /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
    </ActionForm>
  );
}

export function CreateAccount({ onCreated }: { onCreated: (username: string, session?: Session, code?: string) => void }) {
  return <ActionForm label="Create account" action={async (data) => {
    const username = field(data, 'username').trim().toLowerCase();
    const password = field(data, 'password');
    const recovery = await send<{ code: string }>('/registrations', { username, password, workspaceName: field(data, 'workspaceName').trim(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' });
    const session = await startSession(username, password).catch(() => undefined);
    onCreated(username, session, recovery?.code);
  }}>
    <label>Username<input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required
      minLength={3} maxLength={32} pattern={'[A-Za-z][A-Za-z0-9_\\-]{2,31}'} aria-describedby="username-format" />
      <span className="muted" id="username-format">Use 3–32 letters, numbers, underscores or hyphens. Start with a letter.</span>
    </label>
    <label>Workspace name<input name="workspaceName" maxLength={120} required /></label>
    <NewPassword />
  </ActionForm>;
}

export function ManageRecoveryCode({ onCode }: { onCode: (code: string) => void }) {
  return <ActionForm label="Generate recovery code" action={async (data) => {
    const recovery = await send<{ code: string }>('/account/recovery-code', { currentPassword: field(data, 'password') });
    onCode(recovery.code);
  }}>
    <p className="muted">Confirm your password to generate a recovery code. This replaces any previous code.</p>
    <label>Current password<input name="password" type="password" autoComplete="current-password" maxLength={72} required /></label>
  </ActionForm>;
}

export function RecoverUsername({ onRecovered }: { onRecovered: (username: string, code: string) => void }) {
  return <ActionForm label="Reset password" action={async (data) => {
    const username = field(data, 'username').trim().toLowerCase();
    const recovery = await send<{ code: string }>('/account/recover', {
      username, code: field(data, 'code').trim(), password: field(data, 'password'),
    });
    onRecovered(username, recovery.code);
  }}>
    <label>Username<input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={32} required /></label>
    <label>Recovery code<input name="code" autoCapitalize="none" autoComplete="off" spellCheck={false} required /></label>
    <NewPassword />
  </ActionForm>;
}

export function SavedRecoveryCode({ code }: { code: string }) {
  const [notice, setNotice] = useState('');
  const input = useRef<HTMLInputElement>(null);
  return <div className="saved-recovery-code">
    <p>Save this code somewhere safe. It can reset your password once, and this is the only time it is shown.</p>
    <label>Recovery code<input ref={input} value={code} readOnly spellCheck={false} onFocus={(event) => event.target.select()} /></label>
    <button type="button" className="action-control action-secondary" onClick={async () => {
      try {
        await navigator.clipboard.writeText(code);
        setNotice('Recovery code copied.');
      } catch {
        input.current?.focus();
        input.current?.select();
        setNotice('The code is selected. Copy it using your device controls.');
      }
    }}>Copy recovery code</button>
    {notice && <p role="status">{notice}</p>}
  </div>;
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
      <p>Use the email address or username the invitation was created for.</p>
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
