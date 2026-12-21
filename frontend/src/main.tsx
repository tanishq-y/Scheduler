import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiError, errorMessage, get, send, type Session } from './api';
import { Directory } from './directory';
import { AcceptInvite, RequestReset, ResetPassword, SignIn } from './identity';
import { LiveUpdates } from './live-updates';
import { confirmDiscardEdits } from './versioned-edit';
import './styles.css';

const url = new URL(window.location.href);
const token = new URLSearchParams(url.hash.slice(1)).get('token') ?? '';
const linkView = url.searchParams.get('view');

if (url.hash && (linkView === 'invite' || linkView === 'reset')) {
  history.replaceState(null, '', url.pathname + url.search);
}

type Page = 'home' | 'forgot' | 'invite' | 'reset';

function App() {
  const [session, setSession] = useState<Session | null>();
  const [page, setPage] = useState<Page>(linkView === 'invite' || linkView === 'reset' ? linkView : 'home');
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const expireSession = useCallback(() => setSession(null), []);

  useEffect(() => {
    let cancelled = false;
    get<Session>('/session').then((current) => {
      if (!cancelled) setSession(current);
    }).catch((error: unknown) => {
      if (cancelled) return;
      if (!(error instanceof ApiError && error.status === 401)) setFailure(errorMessage(error));
      setSession(null);
    });
    return () => { cancelled = true; };
  }, []);

  function finishLink(message: string) {
    history.replaceState(null, '', url.pathname);
    setNotice(message);
    setPage('home');
  }

  async function signOut() {
    if (!confirmDiscardEdits()) return;
    setFailure('');
    try {
      await send('/session/logout');
      setSession(null);
    } catch (error) {
      setFailure(errorMessage(error));
    }
  }

  return <>
    <header className="topbar">
      <a href="/" className="brand">Scheduler</a>
      {session && <div className="account"><span>{session.email}</span><button className="text-button" onClick={signOut}>Sign out</button></div>}
    </header>
    <main className={session && page === 'home' ? 'workspace-shell' : 'auth-shell'}>
      {notice && <p className="success" role="status">{notice}</p>}
      {failure && <p className="error" role="alert">{failure}</p>}
      {session === undefined ? <p role="status">Checking your session…</p>
        : page === 'invite' ? <><h1>Accept invitation</h1><AcceptInvite token={token} session={session}
            onSignedIn={setSession} onAccepted={() => finishLink('Invitation accepted.')} /></>
        : page === 'reset' ? <><h1>Choose a new password</h1><ResetPassword token={token} onReset={() => {
            setSession(null);
            finishLink('Password updated. Sign in with your new password.');
          }} /><button className="text-button" onClick={() => setPage('forgot')}>Request a new link</button></>
        : page === 'forgot' ? <><h1>Reset your password</h1><RequestReset />
            <button className="text-button" onClick={() => setPage('home')}>Back to sign in</button></>
        : session ? <LiveUpdates onExpired={expireSession}><Directory account={session.email} /></LiveUpdates>
        : <><h1>Sign in</h1><SignIn onSignedIn={setSession} />
            <button className="text-button" onClick={() => setPage('forgot')}>Forgot your password?</button></>}
    </main>
  </>;
}

const root = document.getElementById('root');
if (root === null) throw new Error('The Kanban application root is missing.');

createRoot(root).render(<StrictMode><App /></StrictMode>);
