import { StrictMode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiError, errorMessage, get, send, type Session } from './api';
import { Directory } from './directory';
import { AcceptInvite, CreateAccount, ManageRecoveryCode, RecoverUsername, RequestReset, ResetPassword, SavedRecoveryCode, SignIn } from './identity';
import { LiveUpdates } from './live-updates';
import { confirmDiscardEdits, RetainedEdits } from './versioned-edit';
import './styles.css';
import relayHero from './assets/relay-hero.webp';
import relayMark from './assets/scheduler-mark.svg';

const url = new URL(window.location.href);
const token = new URLSearchParams(url.hash.slice(1)).get('token') ?? '';
const linkView = url.searchParams.get('view');

if (url.hash && (linkView === 'invite' || linkView === 'reset')) {
  history.replaceState(null, '', url.pathname + url.search);
}

type Page = 'home' | 'register' | 'forgot' | 'invite' | 'reset' | 'manage-recovery' | 'recover' | 'save-recovery';

function App() {
  const [session, setSession] = useState<Session | null>();
  const [page, setPage] = useState<Page>(linkView === 'invite' || linkView === 'reset' ? linkView : 'home');
  const [signInName, setSignInName] = useState<string>();
  const [recoveryCode, setRecoveryCode] = useState('');
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [expired, setExpired] = useState(false);
  const authHeading = useRef<HTMLHeadingElement>(null);
  const edits = useRef<{ userId: string; values: Map<string, unknown> } | undefined>(undefined);
  const expireSession = useCallback(() => { setExpired(true); setSession(null); }, []);

  const acceptSession = useCallback((current: Session) => {
    if (edits.current?.userId !== current.userId) {
      edits.current = { userId: current.userId, values: new Map() };
    }
    setExpired(false);
    setSession(current);
  }, []);

  useEffect(() => {
    let cancelled = false;
    get<Session>('/session').then((current) => {
      if (!cancelled) acceptSession(current);
    }).catch((error: unknown) => {
      if (cancelled) return;
      if (!(error instanceof ApiError && error.status === 401)) setFailure(errorMessage(error));
      setSession(null);
    });
    return () => { cancelled = true; };
  }, [acceptSession]);

  useLayoutEffect(() => { authHeading.current?.focus(); }, [page, session?.userId, session === undefined]);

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
      edits.current = undefined;
      setRecoveryCode('');
      setSession(null);
      if (page === 'manage-recovery' || page === 'save-recovery') setPage('home');
    } catch (error) {
      setFailure(errorMessage(error));
    }
  }

  const workspace = !!session && page === 'home';
  function showRecoveryCode(code: string) {
    setRecoveryCode(code);
    setPage('save-recovery');
  }

  return <>
    <header className="topbar">
      <a href="/" className="brand"><img src={relayMark} alt="" width="32" height="32" />Scheduler</a>
      {session && <div className="account"><span>{session.email}</span>
        {workspace && !session.email.includes('@') && <button className="text-button" onClick={() => {
          if (confirmDiscardEdits()) setPage('manage-recovery');
        }}>Manage recovery code</button>}
        <button className="text-button" onClick={signOut}>Sign out</button></div>}
    </header>
    <main className={workspace ? 'workspace-shell' : 'auth-shell'}>
      <div className={workspace ? 'workspace-main' : 'auth-form'}>
      {notice && <p className="success" role="status">{notice}</p>}
      {failure && <p className="error" role="alert">{failure}</p>}
      {expired && <p role="alert">Your session expired. Sign in again to recover unsent handoff text in this tab.</p>}
      {session === undefined ? <p role="status">Checking your session…</p>
        : page === 'invite' ? <><h1 ref={authHeading} tabIndex={-1}>Accept invitation</h1><AcceptInvite token={token} session={session}
            onSignedIn={acceptSession} onSwitchAccount={signOut} onAccepted={() => finishLink('Invitation accepted.')} /></>
        : page === 'reset' ? <><h1 ref={authHeading} tabIndex={-1}>Choose a new password</h1><ResetPassword token={token} onReset={() => {
            setSession(null);
            finishLink('Password updated. Sign in with your new password.');
          }} /><button className="text-button" onClick={() => setPage('forgot')}>Request a new link</button></>
        : page === 'forgot' ? <><h1 ref={authHeading} tabIndex={-1}>Reset your password</h1><RequestReset />
            <div className="auth-actions"><button className="action-control action-secondary" onClick={() => setPage('recover')}>Use a recovery code</button>
              <button className="text-button" onClick={() => setPage('home')}>Back to sign in</button></div></>
        : page === 'recover' ? <><h1 ref={authHeading} tabIndex={-1}>Recover a username account</h1>
            <RecoverUsername onRecovered={(username, code) => {
              setSession(null);
              setExpired(false);
              setSignInName(username);
              setNotice('Password updated. Your previous sessions were signed out.');
              showRecoveryCode(code);
            }} />
            <button className="text-button" onClick={() => setPage('forgot')}>Back to password reset</button></>
        : page === 'manage-recovery' && session ? <><h1 ref={authHeading} tabIndex={-1}>Manage recovery code</h1>
            <ManageRecoveryCode onCode={showRecoveryCode} />
            <button className="text-button" onClick={() => setPage('home')}>Back to workspace</button></>
        : page === 'save-recovery' ? <><h1 ref={authHeading} tabIndex={-1}>Save your recovery code</h1>
            <SavedRecoveryCode code={recoveryCode} />
            <button className="action-control action-primary" onClick={() => {
              setRecoveryCode('');
              setPage('home');
            }}>{session ? 'Continue to workspace' : 'Back to sign in'}</button></>
        : page === 'register' ? <><h1 ref={authHeading} tabIndex={-1}>Create your account</h1>
            <p className="auth-intro">Choose a username and name your first workspace.</p>
            <CreateAccount onCreated={(username, current, code) => {
              setSignInName(username);
              if (current) acceptSession(current);
              else setNotice('Account created. Sign in with your username.');
              if (code) showRecoveryCode(code);
              else setPage('home');
            }} />
            <button className="text-button" onClick={() => setPage('home')}>Back to sign in</button></>
        : session ? <RetainedEdits.Provider value={edits.current?.values}><LiveUpdates onExpired={expireSession}><Directory account={session.email} /></LiveUpdates></RetainedEdits.Provider>
        : <><p className="eyebrow">YOUR PRIVATE WORKSPACE</p><h1 ref={authHeading} tabIndex={-1}>Keep work moving, with clarity.</h1><p className="auth-intro">Sign in to see your boards, handoffs and evidence reviews.</p><SignIn onSignedIn={acceptSession} defaultLogin={signInName} />
            <div className="auth-actions"><button className="action-control action-secondary" onClick={() => {
              setNotice('');
              setPage('register');
            }}>Create account</button><button className="text-button" onClick={() => setPage('forgot')}>Forgot your password?</button></div></>}
      </div>
      {!workspace && <aside className="auth-art" aria-label="About Scheduler">
        <img src={relayHero} alt="" aria-hidden="true" />
        <div className="art-caption"><p className="art-kicker">IRIS RELAY</p><h2>One clear path from work to approval.</h2><p>Plan together. Review the right revision. Move forward when the requirements are met.</p></div>
      </aside>}
    </main>
  </>;
}

const root = document.getElementById('root');
if (root === null) throw new Error('The Kanban application root is missing.');

createRoot(root).render(<StrictMode><App /></StrictMode>);
