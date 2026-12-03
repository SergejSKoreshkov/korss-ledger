'use client';

import {useEffect, useState} from 'react';
import {connectVault, type ClientVault} from '@/lib/vault-client';
import {generatePrivateKey} from '@/lib/vault-crypto';
import Workspace from './workspace';

export default function Ledger() {
  const [vault, setVault] = useState<ClientVault>();
  const [privateKey, setPrivateKey] = useState('');
  const [registering, setRegistering] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!vault) return;
    const lock = () => vault.lock();
    window.addEventListener('pagehide', lock);
    return () => window.removeEventListener('pagehide', lock);
  }, [vault]);

  if (vault) return <Workspace vault={vault}/>;

  async function beginRegistration() {
    setError('');
    setBusy(true);
    try {
      setPrivateKey(await generatePrivateKey());
      setSaved(false);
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

  return <main className="login">
    <div className="login-art">
      <span className="brand">◈ Korss Ledger</span>
      <h1>Your money.<br/>The whole picture.</h1>
      <p>A private workspace for your investments, everyday spending and Latvian taxes.</p>
      <div className="login-lines"><i/><i/><i/><i/><i/></div>
      <small>Revolut · Crypto.com · VID EDS</small>
    </div>
    <form autoComplete="off" onSubmit={async event => {
      event.preventDefault();
      if (registering && !saved) return;
      setBusy(true);
      setError('');
      try {
        const session = await connectVault(privateKey, registering ? 'register' : 'login', () => setVault(undefined));
        setPrivateKey('');
        setRegistering(false);
        setSaved(false);
        setVault(session);
      } catch (error) {
        setError((error as Error).message);
      } finally {
        setBusy(false);
      }
    }}>
      <h2>{registering ? 'Save your private key' : 'Unlock Korss Ledger'}</h2>
      <p>{registering ? 'Your key signs you in and decrypts your workspace. If you lose it, you lose access to your data permanently.' : 'Enter the private key you saved when you created your account.'}</p>
      {registering ? <>
        <label>Private key<textarea readOnly spellCheck={false} value={privateKey}/></label>
        <button type="button" onClick={downloadKey}>Download private key</button>
        <label className="key-confirmation">
          <input type="checkbox" checked={saved} onChange={event => setSaved(event.target.checked)} required/>
          I saved my key and understand it cannot be recovered.
        </label>
      </> : <label>Private key<input type="password" autoComplete="off" spellCheck={false} required value={privateKey} onChange={event => setPrivateKey(event.target.value)}/></label>}
      {error && <p role="alert" className="error">{error}</p>}
      <button className="primary" disabled={busy || (registering && !saved)}>{busy ? 'Please wait…' : registering ? 'Create account' : 'Sign in'}</button>
      {registering ? <button type="button" disabled={busy} onClick={() => {
        setPrivateKey('');
        setRegistering(false);
        setError('');
      }}>Back to sign in</button> : <button type="button" disabled={busy} onClick={() => void beginRegistration()}>Register</button>}
    </form>
  </main>;
}
