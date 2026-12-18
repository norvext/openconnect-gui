import { useState } from 'react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card';
import { ChevronDown, ChevronRight, Eye, EyeOff, Info, Power, Route, Save, SlidersHorizontal, Trash2 } from 'lucide-react';
import ConnectionArt from './ConnectionArt';
import RoutingPanel from './RoutingPanel';

const emptyRouting = { enabled: false, profiles: [], selected: '', cisco: '', direct: '' };

const emptyProfile = {
  profileName: '',
  serverUrl: '',
  username: '',
  password: '',
  authgroup: '',
  protocol: 'anyconnect',
  authenticationMethod: 'password',
  serverCert: ''
};

function ConnectionForm({
  routingView,
  onViewChange,
  profiles,
  children,
  status,
  openConnectInstalled,
  showAlert,
  addLog,
  saveProfiles,
  onServerChange,
  onConnect,
  onDisconnect,
  connectionStarting
}) {
  const [formData, setFormData] = useState(emptyProfile);
  const [selectedProfile, setSelectedProfile] = useState('__new__');
  const [showPassword, setShowPassword] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [routing, setRouting] = useState(emptyRouting);
  const [openvpnUser, setOpenvpnUser] = useState('');
  const [openvpnPassword, setOpenvpnPassword] = useState('');

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));

    if (name === 'serverUrl') onServerChange(value);
  };

  const handleProfileSelect = (profileName) => {
    setShowPassword(false);
    setOpenvpnUser('');
    setOpenvpnPassword('');
    const profile = profileName === '__new__' ? null : profiles.find(p => p.name === profileName);
    setSelectedProfile(profile?.name || '__new__');
    setRouting(profile?.routing || emptyRouting);
    setAdvanced(Boolean(profile?.authgroup || profile?.serverCert));
    setFormData(profile ? {
      profileName: profile.name,
      serverUrl: profile.server || '',
      username: profile.username || '',
      password: profile.password || '',
      authgroup: profile.authgroup || '',
      protocol: profile.protocol || 'anyconnect',
      authenticationMethod: profile.authenticationMethod === '2fa' ? '2fa' : 'password',
      serverCert: profile.serverCert || ''
    } : emptyProfile);
    onServerChange(profile?.server || '');
  };

  const locked = status !== 'disconnected';
  const anyConnect = formData.protocol === 'anyconnect';
  const authenticationMethod = anyConnect ? formData.authenticationMethod : undefined;
  const split = anyConnect && routing.enabled;
  const server = routing.profiles.find(item => item.file === routing.selected);

  const handleConnect = () => {
    if (locked || !openConnectInstalled) return;
    if (!formData.serverUrl.trim() || !formData.username.trim() || !formData.password) {
      showAlert('Please fill in all required fields', 'error');
      return;
    }

    if (split && !server) {
      showAlert('Select an OpenVPN profile in Routing.', 'error');
      return;
    }
    if (split && server.needsPassword && (!openvpnUser.trim() || !openvpnPassword)) {
      showAlert('Enter the OpenVPN username and password.', 'error');
      return;
    }
    setShowPassword(false);
    onConnect({
      routing: split ? {
        cisco: routing.cisco, direct: routing.direct, profile: server,
        username: openvpnUser.trim(), password: openvpnPassword
      } : undefined,
      server: formData.serverUrl.trim(),
      username: formData.username.trim(),
      password: authenticationMethod === '2fa' ? formData.password : formData.password.trim(),
      authgroup: formData.authgroup?.trim() || undefined,
      protocol: formData.protocol || 'anyconnect',
      authenticationMethod,
      serverCert: formData.serverCert?.trim() || undefined
    });
    setOpenvpnPassword('');
  };

  const handleSaveProfile = async () => {
    if (!formData.profileName.trim() || formData.profileName === '__new__') {
      showAlert('Please enter a profile name', 'error');
      return;
    }

    if (!formData.serverUrl.trim() || !formData.username.trim()) {
      showAlert('Please fill in server and username', 'error');
      return;
    }

    const profile = {
      name: formData.profileName,
      routing: anyConnect ? routing : undefined,
      server: formData.serverUrl,
      username: formData.username,
      password: formData.password,
      authgroup: formData.authgroup || '',
      protocol: formData.protocol || 'anyconnect',
      authenticationMethod,
      serverCert: formData.serverCert || ''
    };

    const existingIndex = profiles.findIndex(p => p.name === formData.profileName);
    const next = [...profiles];
    if (existingIndex >= 0) next[existingIndex] = profile;
    else next.push(profile);

    if (await saveProfiles(next)) {
      setSelectedProfile(profile.name);
      const message = `Profile "${profile.name}" ${existingIndex >= 0 ? 'updated' : 'saved'}`;
      showAlert(message, 'success');
      addLog(message);
    }
  };

  const handleDeleteProfile = async () => {
    if (!window.confirm(`Delete profile "${selectedProfile}"?`)) return;
    if (await saveProfiles(profiles.filter(p => p.name !== selectedProfile))) {
      handleProfileSelect('__new__');
      const message = `Profile "${selectedProfile}" deleted`;
      showAlert(message, 'success');
      addLog(message);
    }
  };

  if (routingView) {
    return (
      <RoutingPanel
        value={routing}
        onChange={next => {
          if (next.selected !== routing.selected || next.profiles !== routing.profiles) {
            setOpenvpnUser('');
            setOpenvpnPassword('');
          }
          setRouting(next);
        }}
        name={formData.profileName}
        anyConnect={anyConnect}
        disabled={locked}
        showAlert={showAlert}
        onBack={() => onViewChange('connection')}
      />
    );
  }

  return (
    <div className="grid grid-cols-[minmax(0,1.46fr)_minmax(268px,1fr)] items-start gap-4 lg:gap-6">
      <Card className="min-w-0">
        <CardHeader className="flex-row items-center justify-between space-y-0 p-5 xl:p-6">
          <CardTitle className="flex items-center gap-2">
            <SlidersHorizontal size={19} className="text-primary" />VPN settings
          </CardTitle>
          <Button variant="outline" size="sm" onClick={handleSaveProfile} disabled={!profiles}
            title={!profiles ? 'Profiles are unavailable' : undefined}>
            <Save size={15} />Save Profile
          </Button>
        </CardHeader>
        <CardContent className="px-5 xl:px-6">
          {/* A form-bound Radix select can reset the fields when a saved profile is added. */}
          <fieldset disabled={locked} className="mb-5 grid min-w-0 grid-cols-2 gap-4 max-[820px]:grid-cols-[1.25fr_1fr]">
            <div className="min-w-0 space-y-2">
              <Label htmlFor="profileSelect">Saved profile</Label>
              <div className="flex gap-1">
                <Select value={selectedProfile} onValueChange={handleProfileSelect} disabled={locked || !profiles}>
                  <SelectTrigger id="profileSelect" className="min-w-0 flex-1" title={selectedProfile === '__new__' ? 'New connection' : selectedProfile}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__new__">New connection</SelectItem>
                    {profiles?.map(profile => (
                      <SelectItem key={profile.name} value={profile.name}>{profile.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {selectedProfile !== '__new__' && (
                  <Button type="button" variant="ghost" size="icon" title="Delete profile" aria-label="Delete profile"
                    className="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    onClick={handleDeleteProfile}>
                    <Trash2 size={16} />
                  </Button>
                )}
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="profileName">Profile name</Label>
              <Input form="connection" id="profileName" name="profileName" placeholder="Optional" value={formData.profileName} onChange={handleInputChange} />
            </div>
          </fieldset>

          <form id="connection" onSubmit={e => { e.preventDefault(); handleConnect(); }}>
            <fieldset disabled={locked} className="min-w-0 space-y-5">
              <div className="space-y-2 border-t pt-5">
                <Label htmlFor="serverUrl">VPN server</Label>
                <Input id="serverUrl" name="serverUrl" placeholder="vpn.example.com" required
                  spellCheck={false} value={formData.serverUrl} onChange={handleInputChange} />
              </div>

              <div className={anyConnect ? 'grid grid-cols-2 gap-4' : ''}>
                <div className="space-y-2">
                  <Label htmlFor="protocol">Protocol</Label>
                  <Select value={formData.protocol} disabled={locked} onValueChange={protocol => setFormData(prev => ({ ...prev, protocol }))}>
                    <SelectTrigger id="protocol"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="anyconnect">AnyConnect (Cisco)</SelectItem>
                      <SelectItem value="nc">Juniper Network Connect</SelectItem>
                      <SelectItem value="gp">GlobalProtect (Palo Alto)</SelectItem>
                      <SelectItem value="pulse">Pulse Connect Secure</SelectItem>
                      <SelectItem value="f5">F5 Big-IP</SelectItem>
                      <SelectItem value="fortinet">Fortinet</SelectItem>
                      <SelectItem value="array">Array Networks</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {anyConnect && (
                  <div className="space-y-2">
                    <Label htmlFor="authenticationMethod">Authentication</Label>
                    <Select value={formData.authenticationMethod} disabled={locked}
                      onValueChange={authenticationMethod => setFormData(prev => ({ ...prev, authenticationMethod }))}>
                      <SelectTrigger id="authenticationMethod"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="password">Password</SelectItem>
                        <SelectItem value="2fa">2FA</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="username">Username</Label>
                  <Input id="username" name="username" placeholder="Username" required autoComplete="username"
                    value={formData.username} onChange={handleInputChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="password">Password</Label>
                  <div className="relative">
                    <Input type={showPassword ? 'text' : 'password'} id="password" name="password" placeholder="Password"
                      className="pr-10" required autoComplete="current-password" aria-describedby="storage-note"
                      value={formData.password} onChange={handleInputChange} />
                    <Button type="button" size="icon" variant="ghost"
                      className="absolute right-1 top-1 h-8 w-8 text-muted-foreground"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowPassword(!showPassword)}
                      onBlur={() => setShowPassword(false)}>
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </Button>
                  </div>
                </div>
                <p id="storage-note" className="col-span-2 flex items-start gap-2 text-xs leading-5 text-muted-foreground">
                  <Info className="mt-0.5 h-4 w-4 shrink-0" />
                  Saved profiles store passwords in plain text on this Mac. Leave the password blank when saving to keep it out of the profile.
                </p>
              </div>

              <details className="group border-t" open={advanced} onToggle={e => setAdvanced(e.currentTarget.open)}>
                <summary className="flex cursor-pointer list-none items-center justify-between pt-5 text-sm font-medium hover:text-primary">
                  Advanced settings
                  <ChevronDown size={17} className="text-muted-foreground group-open:rotate-180" />
                </summary>
                <div className="mt-4 grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="authgroup">Group / authgroup</Label>
                    <Input id="authgroup" name="authgroup" placeholder="Optional" value={formData.authgroup} onChange={handleInputChange} />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="serverCert">Server certificate</Label>
                    <Input id="serverCert" name="serverCert" placeholder="pin-sha256:…" spellCheck={false}
                      value={formData.serverCert} onChange={handleInputChange} />
                  </div>
                </div>
              </details>
            </fieldset>

            {anyConnect && (
              <div className="mt-5 space-y-3 border-t pt-5">
                <button type="button" className="flex w-full items-center gap-2 text-sm font-medium hover:text-primary" onClick={() => onViewChange('routing')}>
                  <Route size={17} className="text-muted-foreground" />
                  <span className="shrink-0">Split tunneling</span>
                  <span className="ml-auto truncate text-muted-foreground">
                    {split ? server?.name || 'Select a profile' : 'Off'}
                  </span>
                  <ChevronRight size={17} className="shrink-0 text-muted-foreground" />
                </button>
                {split && server?.needsPassword && (
                  <fieldset disabled={locked} className="grid min-w-0 grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="ovpn-user">OpenVPN username</Label>
                      <Input id="ovpn-user" value={openvpnUser} autoComplete="off" onChange={e => setOpenvpnUser(e.target.value)} />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="ovpn-password">OpenVPN password</Label>
                      <Input type="password" id="ovpn-password" autoComplete="off" value={openvpnPassword} onChange={e => setOpenvpnPassword(e.target.value)} />
                    </div>
                  </fieldset>
                )}
              </div>
            )}
          </form>
        </CardContent>
      </Card>

      <div className="sticky top-5 flex min-w-0 flex-col gap-4 lg:gap-6">
        <Card className="overflow-hidden">
          <ConnectionArt status={status} />
          <CardContent className="p-5 text-center xl:p-6">
            <h2 role="status" className="text-[22px] font-semibold capitalize tracking-tight">{status}</h2>
            <p className="mt-1 truncate text-sm text-muted-foreground">
              {formData.serverUrl || 'Select a profile or enter a server'}
            </p>
            {!locked ? (
              <Button type="submit" form="connection" size="lg" className="mt-5 w-full font-semibold"
                disabled={!openConnectInstalled}>
                <Power size={18} />{split ? 'Connect both' : 'Connect'}
              </Button>
            ) : (
              <Button type="button" variant="outline" size="lg" onClick={onDisconnect} disabled={connectionStarting}
                className="mt-5 w-full font-semibold text-destructive hover:bg-destructive/5 hover:text-destructive">
                <Power size={18} />{status === 'connecting' ? 'Cancel' : 'Disconnect'}
              </Button>
            )}
          </CardContent>
        </Card>
        {children}
      </div>
    </div>
  );
}

export default ConnectionForm;
