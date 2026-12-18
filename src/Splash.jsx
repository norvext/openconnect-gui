import { useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, Loader2, RefreshCw } from 'lucide-react';
import { Button } from './components/ui/button';
import ConnectionArt from './components/ConnectionArt';
import { version } from '../package.json';

const { ipcRenderer } = window.require('electron');

export default function Splash() {
  const [result, setResult] = useState(null);

  const openApp = () => {
    setResult({});
    ipcRenderer.send('splash-ready');
  };

  const check = async () => {
    setResult(null);
    try {
      const checks = await ipcRenderer.invoke('splash-loaded');
      if (checks.error || checks.warning) setResult(checks);
      else openApp();
    } catch {
      setResult({ error: 'Could not finish the startup checks. Please try again.' });
    }
  };

  useEffect(() => { check(); }, []);

  const message = result?.error || result?.warning;
  return (
    <main className="flex h-screen flex-col bg-white text-center">
      <div className="drag-region">
        <ConnectionArt />
        <h1 className="mt-6 text-2xl font-bold tracking-tight">OpenConnect VPN</h1>
        <p className="mt-1 text-xs text-muted-foreground">Version {version}</p>
      </div>
      {message ? (
        <div className="flex min-h-0 flex-1 flex-col gap-4 px-8 py-5">
          <div role="alert" className="flex min-h-0 flex-1 items-start gap-2 overflow-auto break-words text-left text-sm [overflow-wrap:anywhere]">
            <AlertCircle className={`mt-0.5 h-5 w-5 shrink-0 ${result.error ? 'text-destructive' : 'text-amber-600'}`} />
            {message}
          </div>
          <div className="flex justify-center gap-3">
            <Button onClick={check} variant={result.install || result.warning ? 'outline' : 'default'}>
              <RefreshCw size={16} />Check again
            </Button>
            {result.install && <Button onClick={() => ipcRenderer.send('open-installer')}>Install OpenConnect</Button>}
            {result.warning && <Button onClick={openApp}>Continue<ArrowRight size={16} /></Button>}
          </div>
        </div>
      ) : (
        <div role="status" className="flex flex-1 items-center justify-center gap-2 pb-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 text-primary motion-safe:animate-spin" />
          {result ? 'Opening OpenConnect…' : 'Checking system requirements…'}
        </div>
      )}
    </main>
  );
}
