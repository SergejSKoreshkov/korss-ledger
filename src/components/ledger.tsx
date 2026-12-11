'use client';

import {useEffect, useState} from 'react';
import type {ClientVault} from '@/lib/vault-client';
import dynamic from 'next/dynamic';
import {generatePrivateKey} from '@/lib/vault-crypto';
const Workspace=dynamic(()=>import('./workspace'),{loading:()=> <p role="status">Opening workspace…</p>});

export default function Ledger() {
  const [vault, setVault] = useState<ClientVault>();
  const [privateKey, setPrivateKey] = useState('');
  const [registering, setRegistering] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [copied, setCopied] = useState(false);
  const [inviteRequired, setInviteRequired] = useState(false);
  const [invite, setInvite] = useState('');
  const confirmed = confirmation.trim() === privateKey;

  useEffect(() => {
    if (!vault) return;
    const lock = () => vault.lock();
    const idleMs=15*60_000;
    let lastInput=Date.now();
    const expire=()=>{if(Date.now()-lastInput>=idleMs){void vault.signOut().catch(lock);return true;}return false;};
    let lastSent=lastInput;
    const controller=new AbortController();
    const activity=(event:Event)=>{
      if(!event.isTrusted||expire())return;
      lastInput=Date.now();
      if(lastInput-lastSent<30000)return;
      lastSent=lastInput;
      void fetch('/api/auth/activity',{method:'POST',headers:{'X-Ledger-Account':vault.accountId()},signal:controller.signal})
        .then(response=>{if(response.status===401&&!controller.signal.aborted)lock();}).catch(()=>{});
    };
    const interval=setInterval(expire,5_000);
    const inputs=['pointerdown','keydown','wheel','touchstart'];
    for(const input of inputs)window.addEventListener(input,activity,{passive:true});
    document.addEventListener('visibilitychange',expire);
    window.addEventListener('pagehide',lock);
    return ()=>{
      controller.abort();
      clearInterval(interval);
      for(const input of inputs)window.removeEventListener(input,activity);
      document.removeEventListener('visibilitychange',expire);
      window.removeEventListener('pagehide',lock);
    };
  }, [vault]);

  if (vault) return <Workspace vault={vault}/>;

  async function beginRegistration() {
    setError('');
    setBusy(true);
    try {
      const config: {inviteRequired?: boolean} = await fetch('/api/auth/config', {cache: 'no-store'}).then(response => response.ok ? response.json() : {}).catch(() => ({}));
      setInviteRequired(config?.inviteRequired === true);
      setPrivateKey(await generatePrivateKey());
      setSaved(false);
      setConfirmation('');
      setCopied(false);
      setRegistering(true);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function downloadKey() {
    const url = URL.createObjectURL(new Blob([privateKey + '\n'], {type: 'text/plain'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'korss-ledger-private-key.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(privateKey);
      setCopied(true);
    } catch {
      setError('Copy failed. Select the key and copy it manually.');
    }
  }

  return <main className="login">
    <div className="login-art">
      <span className="brand"><span className="brand-mark" aria-hidden="true"/>Korss Ledger</span>
      <h1>Track spending, investments and Latvian taxes.</h1>
      <p>A private workspace for your money.</p>
      <div className="login-lines"><i/><i/><i/><i/><i/></div>
    </div>
    <form onSubmit={async event => {
      event.preventDefault();
      if (registering && (!saved || !confirmed)) return;
      setBusy(true);
      setError('');
      try {
        const {connectVault}=await import('@/lib/vault-client');
        const session = await connectVault(privateKey, registering ? 'register' : 'login', () => setVault(undefined), registering && inviteRequired ? invite : undefined);
        setPrivateKey('');
        setRegistering(false);
        setSaved(false);
        setConfirmation('');
        setInvite('');
        setVault(session);
      } catch (error) {
        setError((error as Error).message);
      } finally {
        setBusy(false);
      }
    }}>
      <span className="brand login-mobile-brand"><span className="brand-mark" aria-hidden="true"/>Korss Ledger</span>
      <h2>{registering ? 'Save your private key' : 'Unlock Korss Ledger'}</h2>
      <p>{registering ? 'Your key signs you in and decrypts your workspace. If you lose it, you lose access to your data permanently.' : 'Use the private key you saved to sign in and unlock your workspace.'}</p>
      {/* A fixed username lets password managers store the private key as this site's password. */}
      <input className="visually-hidden" type="text" name="username" autoComplete="username" value="Korss Ledger" readOnly tabIndex={-1} aria-hidden="true"/>
      {registering ? <>
        <label>Private key<textarea className="private-key" readOnly spellCheck={false} value={privateKey} rows={3}/></label>
        <input className="visually-hidden" type="password" name="new-password" autoComplete="new-password" value={privateKey} readOnly tabIndex={-1} aria-hidden="true"/>
        <div className="key-actions">
          <button type="button" onClick={() => void copyKey()}>{copied ? 'Copied' : 'Copy key'}</button>
          <button type="button" onClick={downloadKey}>Download key</button>
        </div>
        <p className="footnote">Your password manager can also save it when you finish.</p>
        <label>Paste your key to confirm you saved it<input type="password" autoComplete="off" spellCheck={false} required value={confirmation}
          aria-invalid={!!confirmation && !confirmed} onChange={event => setConfirmation(event.target.value)}/></label>
        {inviteRequired && <label>Invite code<input autoComplete="off" spellCheck={false} required value={invite} onChange={event => setInvite(event.target.value)}/></label>}
        <label className="key-confirmation">
          <input type="checkbox" checked={saved} onChange={event => setSaved(event.target.checked)} required/>
          I saved my key and understand it cannot be recovered.
        </label>
      </> : <label>Private key<input type="password" name="password" autoComplete="current-password" spellCheck={false} required value={privateKey} onChange={event => setPrivateKey(event.target.value)}/></label>}
      {error && <p role="alert" className="error">{error}</p>}
      <button className="primary" disabled={busy || (registering && (!saved || !confirmed))}>{busy ? 'Please wait…' : registering ? 'Finish creating workspace' : 'Sign in'}</button>
      {registering ? <button type="button" disabled={busy} onClick={() => {
        setPrivateKey('');
        setRegistering(false);
        setError('');
      }}>Back to sign in</button> : <button type="button" disabled={busy} onClick={() => void beginRegistration()}>Create workspace</button>}
    </form>
  </main>;
}
