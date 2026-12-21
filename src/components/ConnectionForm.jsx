import { useState } from 'react';
import ProfileGallery from './ProfileGallery';
import ProfileEditor from './ProfileEditor';
import RoutingPanel, { fullTunnel } from './RoutingPanel';

function draftFor(profile) {
  return {
    ...profile,
    name: profile?.name || '',
    server: profile?.server || '',
    username: profile?.username || '',
    password: profile?.password || '',
    routing: profile?.routing || fullTunnel,
    protocol: profile?.protocol || 'anyconnect',
    authenticationMethod: profile?.authenticationMethod === '2fa' ? '2fa' : 'password',
  };
}

function ConnectionForm({
  currentView, onViewChange, profiles, children, status, tunnels, openConnectInstalled,
  showAlert, addLog, saveProfiles, onConnect, onDisconnect, connectionStarting,
}) {
  const [draft, setDraft] = useState(null);
  const [editing, setEditing] = useState(null);
  const [credentials, setCredentials] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [split, setSplit] = useState(false);
  const [routeDraft, setRouteDraft] = useState(null);

  const open = (profile, prompt = false, add = false) => {
    setSplit(add);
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
  const connect = (data, profile, add = false) => {
    const { routing, protocol, password, openvpnUser, openvpnPassword } = data;
    const standalone = protocol === 'openvpn';
    const server = standalone ? data.openvpn?.server : data.server.trim();
    const username = data.username.trim();
    const authenticationMethod = protocol === 'anyconnect' ? data.authenticationMethod : undefined;
    const route = standalone && data.openvpn;
    if (add && tunnels[0]?.mode === 'full' && routing.mode !== 'selected') {
      if (!draft) {
        open(profile, false, true);
        change({ routing: { ...routing, mode: 'selected' } });
      }
      return setError('A full tunnel is already connected. Enter specific addresses for this profile.');
    }
    if (routing.mode === 'selected' && !routing.addresses?.trim()) {
      if (!draft) open(profile, false, add);
      return setError('Enter at least one address for this tunnel.');
    }
    if (standalone && !server) {
      if (!draft) open(profile);
      return setError('Import an OpenVPN configuration first.');
    }
    if (!standalone && (!server || !username)) {
      if (!draft) open(profile);
      setError('Please fill in server and username.');
      return;
    }
    if ((!standalone && !password) || (route?.needsPassword && (!openvpnUser?.trim() || !openvpnPassword))) {
      if (!draft) open(profile, true, add);
      else setError('Enter the required passwords and usernames to connect.');
      return;
    }
    if (switching && !add && !window.confirm(`Disconnect all tunnels and switch to "${data.name || server}"?`)) return;
    close();
    const vpn = { username: openvpnUser?.trim() || '', password: openvpnPassword || '' };
    const common = { name: data.name.trim() || server, protocol, server, routing, split: add };
    onConnect(standalone ? { ...common, openvpn: route, ...vpn } : {
      ...common, username, password: authenticationMethod === '2fa' ? password : password.trim(),
      authgroup: data.authgroup?.trim() || undefined,
      authenticationMethod,
      serverCert: data.serverCert?.trim() || undefined,
    });
  };

  const persist = async (next, message) => {
    setSaving(true);
    const failure = await saveProfiles(next);
    setSaving(false);
    if (failure) return setError(failure);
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
    };
    if (draft.routing.mode === 'selected' && !draft.routing.addresses?.trim()) return setError('Enter at least one address for this tunnel.');
    if (draft.routing !== fullTunnel) profile.routing = draft.routing;
    const next = editing ? profiles.map(p => p === editing ? profile : p) : [...profiles, profile];
    persist(next, `Profile "${name}" ${editing ? 'updated' : 'saved'}`);
  };

  const remove = () => {
    if (window.confirm(`Delete profile "${editing.name}"?`)) {
      persist(profiles.filter(p => p !== editing), `Profile "${editing.name}" deleted`);
    }
  };

  if (currentView === 'routing') {
    const selected = profiles?.find(p => p.name === routeDraft?.name) || profiles?.[0];
    const routing = routeDraft && routeDraft.name === selected?.name ? routeDraft.routing : selected?.routing || fullTunnel;
    const back = () => { setRouteDraft(null); setError(''); onViewChange('connection'); };
    return (
      <RoutingPanel profiles={profiles} selected={selected} routing={routing}
        onSelect={p => { setRouteDraft({ name: p.name, routing: p.routing || fullTunnel }); setError(''); }}
        onChange={routing => { setRouteDraft({ name: selected.name, routing }); setError(''); }}
        disabled={tunnels.some(t => t.name === selected?.name)} busy={saving} error={error}
        onSave={async () => {
          if (routing.mode === 'selected' && !routing.addresses?.trim()) return setError('Enter at least one address for this tunnel.');
          setSaving(true);
          const failure = await saveProfiles(profiles.map(p => p === selected ? { ...p, routing } : p));
          setSaving(false);
          if (failure) return setError(failure);
          back();
          showAlert('Routing saved', 'success');
        }}
        onBack={back} />
    );
  }

  return (
    <div className="space-y-5">
      <ProfileGallery profiles={profiles} status={status} tunnels={tunnels} installed={openConnectInstalled}
        busy={connectionStarting} onEdit={open} onConnect={(profile, add) => connect(draftFor(profile), profile, add)} onDisconnect={onDisconnect} />
      {draft && currentView === 'connection' && (
        <ProfileEditor draft={draft} editing={editing} credentials={credentials} onChange={change}
          split={split} onCancel={close} onDelete={remove} onSave={save}
          onConnect={() => connect(draft, editing, split)}
          onImport={importOpenVPN}
          canConnect={(draft.protocol === 'openvpn' || openConnectInstalled) && !connectionStarting && status !== 'connecting'}
          canSave={!!profiles} busy={saving} error={error} switching={switching} />
      )}
      {children}
    </div>
  );
}

export default ConnectionForm;
