import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Eye, EyeOff, FileUp, Route, Trash2 } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { protocols } from './ProfileGallery';

const selectClass = 'block h-10 w-full rounded-md border bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring';

export function ChameleonOption({ profile, disabled, onChange }) {
  if (!profile || profile.needsPassword) return null;
  const { chameleon, ...file } = profile;
  return (
    <div className="space-y-1">
      <Label className="cursor-pointer">
        <input type="checkbox" id="chameleon" className="mr-2 h-4 w-4 align-middle accent-primary"
          aria-describedby="chameleon-help" disabled={disabled} checked={chameleon === true}
          onChange={e => onChange(e.target.checked ? { ...file, chameleon: true } : file)} />
        hidemy.name Chameleon
      </Label>
      <p id="chameleon-help" className="text-xs leading-5 text-muted-foreground">
        Use a hidemy.name UDP .ovpn with embedded certificates. Chameleon replaces tls-crypt-v2 and uses
        a separate port from the hidemy.name macOS app’s local server list. That app can stay closed.
      </p>
    </div>
  );
}

export default function ProfileEditor({
  draft, editing, credentials, onChange, onRouting, onCancel, onDelete, onSave, onConnect,
  canConnect, canSave, busy, error, switching, onImport,
}) {
  const dialog = useRef(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    dialog.current.showModal();
  }, []);

  const { protocol, routing } = draft;
  const anyConnect = protocol === 'anyconnect';
  const standalone = protocol === 'openvpn';
  const split = anyConnect && routing.enabled;
  const server = standalone ? draft.openvpn : split && routing.profiles.find(p => p.file === routing.selected);
  const field = key => ({
    id: key, name: key, value: draft[key] || '',
    onChange: event => onChange({ [key]: event.target.value }),
  });

  return (
    <dialog ref={dialog} aria-labelledby="profile-title" onCancel={e => { e.preventDefault(); if (!busy) onCancel(); }}
      className="fixed left-1/2 top-1/2 m-0 max-h-[94vh] w-[456px] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-2xl bg-white p-6 text-foreground shadow-xl backdrop:bg-slate-900/40 backdrop:backdrop-blur-sm">
      <h2 id="profile-title" className="mb-4 break-words text-[22px] font-bold tracking-tight">
        {credentials ? `Connect to ${draft.name || draft.server}` : editing ? 'Edit profile' : 'New profile'}
      </h2>
      <form onSubmit={e => {
        e.preventDefault();
        if (credentials || e.nativeEvent.submitter?.value === 'connect') onConnect();
        else onSave();
      }}>
        <fieldset className="space-y-3 [&_label]:mb-1.5 [&_label]:block [&_label]:text-muted-foreground" disabled={busy}>
          {!credentials && <>
            <div>
              <Label htmlFor="name">Profile name</Label>
              <Input {...field('name')} placeholder="Design team" />
            </div>
            <div className={anyConnect ? 'grid grid-cols-2 gap-3' : ''}>
              <div>
                <Label htmlFor="protocol">Protocol</Label>
                <select id="protocol" value={protocol} className={selectClass}
                  onChange={e => onChange({ protocol: e.target.value, openvpnUser: '', openvpnPassword: '' })}>
                  {Object.entries(protocols).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </div>
              {anyConnect && <div>
                <Label htmlFor="authenticationMethod">Authentication</Label>
                <select {...field('authenticationMethod')} className={selectClass}>
                  <option value="password">Password</option>
                  <option value="2fa">2FA</option>
                </select>
              </div>}
            </div>
          </>}
          {standalone && !credentials && (
            <div className="space-y-2">
              <Button type="button" variant="outline" onClick={onImport}>
                <FileUp size={16} />{server ? 'Replace .ovpn' : 'Import .ovpn'}
              </Button>
              {server && <p className="break-all text-sm">{server.server} · {server.file}</p>}
              <p className="text-xs leading-5 text-muted-foreground">
                Use a file with embedded keys and keep it in place. OpenVPN requires Mihomo 1.19.35 or later.
                {server?.needsPassword && ' Sign-in details are used only for this connection.'}
              </p>
              <ChameleonOption profile={server} onChange={openvpn => onChange({ openvpn })} />
            </div>
          )}
          {!standalone && !credentials && <>
            <div>
              <Label htmlFor="server">VPN server</Label>
              <Input {...field('server')} required spellCheck={false} placeholder="vpn.example.com" />
            </div>
            <div>
              <Label htmlFor="username">Username</Label>
              <Input {...field('username')} required autoComplete="username" placeholder="Username" />
            </div>
          </>}
          {!standalone && (!credentials || !editing?.password) && <div>
            <Label htmlFor="password">Password</Label>
            <div className="relative">
              <Input {...field('password')} required={credentials} type={visible ? 'text' : 'password'} className="pr-10"
                autoComplete="current-password" aria-describedby="storage-note" placeholder={credentials ? 'Password' : 'Ask when connecting'} />
              <Button type="button" size="icon" variant="ghost" className="absolute right-1 top-1 h-8 w-8 text-muted-foreground"
                aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)} onBlur={() => setVisible(false)}>
                {visible ? <EyeOff size={16} /> : <Eye size={16} />}
              </Button>
            </div>
            <p id="storage-note" className="mt-1.5 text-xs text-muted-foreground">
              {credentials ? 'This password will not be saved.' : 'Saved profiles store passwords in plain text on this Mac. Leave blank to enter it each time.'}
            </p>
          </div>}
          {!standalone && !credentials && <>
            <details className="text-sm">
              <summary className="cursor-pointer font-medium text-muted-foreground hover:text-primary">Advanced settings</summary>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="authgroup">Group / authgroup</Label>
                  <Input {...field('authgroup')} placeholder="Optional" />
                </div>
                <div>
                  <Label htmlFor="serverCert">Server certificate</Label>
                  <Input {...field('serverCert')} placeholder="pin-sha256:…" spellCheck={false} />
                </div>
              </div>
            </details>
            {anyConnect && (
              <button type="button" className="flex w-full items-center gap-2 text-sm font-medium hover:text-primary" onClick={onRouting}>
                <Route size={16} />Split tunneling
                <span className="ml-auto truncate text-muted-foreground">{split ? server?.name || 'Select a profile' : 'Off'}</span>
                <ChevronRight size={16} />
              </button>
            )}
          </>}
          {server?.needsPassword && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="openvpnUser">OpenVPN username</Label>
                <Input {...field('openvpnUser')} required={credentials} autoComplete="off" />
              </div>
              <div>
                <Label htmlFor="openvpnPassword">OpenVPN password</Label>
                <Input {...field('openvpnPassword')} required={credentials} type="password" autoComplete="off" />
              </div>
            </div>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            {editing && !credentials && (
              <Button type="button" variant="ghost" size="icon" className="mr-auto text-destructive" aria-label="Delete profile" title="Delete profile" onClick={onDelete}>
                <Trash2 size={16} />
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
            <Button type="submit" value="connect" disabled={!canConnect} variant={credentials ? 'default' : 'outline'}
              title={credentials ? undefined : 'Connect without saving'}>
              {switching ? 'Switch' : split ? 'Connect both' : 'Connect'}
            </Button>
            {!credentials && <Button type="submit" value="save" disabled={!canSave}>Save profile</Button>}
          </div>
        </fieldset>
      </form>
    </dialog>
  );
}
