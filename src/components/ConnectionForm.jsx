import { useState } from 'react';
import ProfileGallery from './ProfileGallery';
import ProfileEditor from './ProfileEditor';
import RoutingPanel from './RoutingPanel';

const emptyRouting = { enabled: false, profiles: [], selected: '', cisco: '', direct: '' };

function draftFor(profile) {
  return {
    ...profile,
    name: profile?.name || '',
    server: profile?.server || '',
    username: profile?.username || '',
    password: profile?.password || '',
    routing: profile?.routing || emptyRouting,
    protocol: profile?.protocol || 'anyconnect',
    authenticationMethod: profile?.authenticationMethod === '2fa' ? '2fa' : 'password',
  };
}

function ConnectionForm({
  currentView, onViewChange, profiles, children, status, activeProfile, openConnectInstalled,
  showAlert, addLog, saveProfiles, onConnect, onDisconnect, connectionStarting,
}) {
  const [draft, setDraft] = useState(null);
  const [editing, setEditing] = useState(null);
  const [credentials, setCredentials] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const open = (profile, prompt = false) => {
    setEditing(profile);
    setDraft(draftFor(profile));
    setCredentials(prompt);
    setError('');
  };

  const close = () => {
    setDraft(null);
    setEditing(null);
    setError('');
    setCredentials(false);
  };

  const change = patch => {
    setDraft(prev => ({ ...(prev || draftFor(null)), ...patch }));
    setError('');
  };

  const importOpenVPN = async () => {
    try {
      const { profiles: files, error } = await window.electronAPI.importOpenVPN(false);
      if (error) return setError(error);
      const [openvpn] = files;
      if (openvpn) change({ openvpn, name: draft.name || openvpn.name, openvpnUser: '', openvpnPassword: '' });
    } catch {
      setError('Could not import the OpenVPN file.');
    }
  };

  const switching = status === 'connected' || status === 'reconnecting';
  const connect = (data, profile) => {
    const { routing, protocol, password, openvpnUser, openvpnPassword } = data;
    const standalone = protocol === 'openvpn';
    const server = standalone ? data.openvpn?.server : data.server.trim();
    const username = data.username.trim();
    const authenticationMethod = protocol === 'anyconnect' ? data.authenticationMethod : undefined;
    const split = protocol === 'anyconnect' && routing.enabled;
    const route = standalone ? data.openvpn : split && routing.profiles.find(item => item.file === routing.selected);
    if (standalone && !server) {
      if (!draft) open(profile);
      return setError('Import an OpenVPN configuration first.');
    }
    if (!standalone && (!server || !username || (split && !route))) {
      if (!draft) open(profile);
      setError(!server || !username ? 'Please fill in server and username.' : 'Select an OpenVPN profile in Routing.');
      return;
    }
    if ((!standalone && !password) || (route?.needsPassword && (!openvpnUser?.trim() || !openvpnPassword))) {
      if (!draft) open(profile, true);
      else setError('Enter the required passwords and usernames to connect.');
      return;
    }
    if (switching && !window.confirm(`Disconnect the current VPN and switch to "${profile?.name || server}"?`)) return;
    close();
    const vpn = { username: openvpnUser?.trim() || '', password: openvpnPassword || '' };
    onConnect(standalone ? { protocol, server, openvpn: route, ...vpn } : {
      server, username, password: authenticationMethod === '2fa' ? password : password.trim(),
      authgroup: data.authgroup?.trim() || undefined,
      protocol, authenticationMethod,
      serverCert: data.serverCert?.trim() || undefined,
      routing: split ? { cisco: routing.cisco, direct: routing.direct, profile: route, ...vpn } : undefined,
    }, profile);
  };

  const persist = async (next, message) => {
    setSaving(true);
    const saved = await saveProfiles(next);
    setSaving(false);
    if (!saved) return setError('Could not save profiles. Check file permissions and try again.');
    close();
    showAlert(message, 'success');
    addLog(message);
  };

  const save = () => {
    if (!profiles || saving) return;
    const name = draft.name.trim();
    if (!name || name === '__new__') return setError('Please enter a profile name.');
    const standalone = draft.protocol === 'openvpn';
    if (standalone && !draft.openvpn?.server) return setError('Import an OpenVPN configuration first.');
    if (!standalone && (!draft.server.trim() || !draft.username.trim())) return setError('Please fill in server and username.');
    if (profiles.some(p => p !== editing && p.name.trim().toLowerCase() === name.toLowerCase())) {
      return setError('A profile with this name already exists.');
    }
    const anyConnect = draft.protocol === 'anyconnect';
    const profile = standalone ? {
      name, server: draft.openvpn.server, protocol: draft.protocol, openvpn: draft.openvpn,
    } : {
      name, server: draft.server.trim(), username: draft.username.trim(), password: draft.password,
      authgroup: draft.authgroup || '', protocol: draft.protocol, serverCert: draft.serverCert || '',
      authenticationMethod: anyConnect ? draft.authenticationMethod : undefined,
      routing: anyConnect ? draft.routing : undefined,
    };
    const next = editing ? profiles.map(p => p === editing ? profile : p) : [...profiles, profile];
    persist(next, `Profile "${name}" ${editing ? 'updated' : 'saved'}`);
  };

  const remove = () => {
    if (window.confirm(`Delete profile "${editing.name}"?`)) {
      persist(profiles.filter(p => p !== editing), `Profile "${editing.name}" deleted`);
    }
  };

  if (currentView === 'routing') {
    const target = draft || draftFor(activeProfile);
    return (
      <RoutingPanel
        value={target.routing}
        onChange={routing => {
          const reset = routing.selected !== target.routing.selected || routing.profiles !== target.routing.profiles;
          change(reset ? { routing, openvpnUser: '', openvpnPassword: '' } : { routing });
        }}
        name={target.name}
        anyConnect={target.protocol === 'anyconnect'}
        disabled={!draft && status !== 'disconnected'}
        showAlert={showAlert}
        onBack={() => onViewChange('connection')}
      />
    );
  }

  return (
    <div className="space-y-5">
      <ProfileGallery profiles={profiles} status={status} activeProfile={activeProfile} installed={openConnectInstalled}
        busy={connectionStarting} onEdit={open} onConnect={profile => connect(draftFor(profile), profile)} onDisconnect={onDisconnect} />
      {draft && currentView === 'connection' && (
        <ProfileEditor draft={draft} editing={editing} credentials={credentials} onChange={change}
          onRouting={() => onViewChange('routing')} onCancel={close} onDelete={remove} onSave={save}
          onConnect={() => connect(draft, credentials ? editing : null)}
          onImport={importOpenVPN}
          canConnect={(draft.protocol === 'openvpn' || openConnectInstalled) && !connectionStarting && status !== 'connecting'}
          canSave={!!profiles} busy={saving} error={error} switching={switching} />
      )}
      {children}
    </div>
  );
}

export default ConnectionForm;
