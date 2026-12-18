import { useState } from 'react';
import { Copy, Download, RefreshCw, Terminal } from 'lucide-react';
import { Button } from './components/ui/button';
import { Card } from './components/ui/card';

const { ipcRenderer } = window.require('electron');
const commands = [
  ['If you need Homebrew, install it first', '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'],
  ['Install OpenConnect with Homebrew', 'brew install openconnect']
];

export default function Installer() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const copyCode = async command => {
    try {
      await navigator.clipboard.writeText(command);
      setError('');
      setMessage('Command copied. Paste it into Terminal and press Return.');
    } catch {
      setError('Could not copy the command. Select the text and copy it manually.');
    }
  };

  const run = async action => {
    setBusy(true);
    setError('');
    setMessage(action === 'check-openconnect' ? 'Checking for OpenConnect…' : 'Opening Terminal…');
    try {
      const result = await ipcRenderer.invoke(action);
      if (action === 'check-openconnect') {
        if (result.installed) ipcRenderer.send('openconnect-installed');
        else setError('OpenConnect was not found. Wait for the installation to finish, then check again.');
      } else if (result.success) {
        setMessage('Follow the instructions in Terminal. When the installation finishes, click Check again.');
      } else {
        setError(result.error || 'Could not start the installer. Use the manual steps below.');
      }
    } catch {
      setError('Could not complete the request. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen bg-muted px-8 pb-6">
      <h1 className="drag-region pb-2 pt-12 text-2xl font-bold tracking-tight">Install OpenConnect</h1>
      <p className="text-sm text-muted-foreground">
        The VPN client requires OpenConnect on this Mac. The installer runs in Terminal and uses Homebrew.
      </p>
      <div className="my-5 flex gap-3">
        <Button disabled={busy} onClick={() => run('install-openconnect')}><Download size={16} />Start installer</Button>
        <Button variant="outline" disabled={busy} onClick={() => run('check-openconnect')}>
          <RefreshCw size={16} />Check again
        </Button>
      </div>
      <p className={`mb-5 text-sm [overflow-wrap:anywhere] ${error ? 'text-destructive' : 'text-muted-foreground'}`} role={error ? 'alert' : 'status'}>
        {error || message || 'When the installation finishes, click Check again to continue.'}
      </p>
      <Card className="space-y-5 p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Manual installation</h2>
          <Button size="sm" variant="outline" onClick={() => ipcRenderer.send('open-terminal')}>
            <Terminal size={16} />Open Terminal
          </Button>
        </div>
        {commands.map(([label, command]) => (
          <div key={label} className="space-y-2">
            <p className="text-sm font-medium">{label}</p>
            <div className="flex items-center gap-3 rounded-md bg-muted p-3">
              <code className="min-w-0 flex-1 break-all text-xs leading-5">{command}</code>
              <Button variant="outline" size="sm" onClick={() => copyCode(command)}><Copy size={14} />Copy</Button>
            </div>
          </div>
        ))}
      </Card>
    </main>
  );
}
