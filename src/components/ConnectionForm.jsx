import { useState } from 'react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card';
import { Trash2, Settings } from 'lucide-react';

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
  profiles,
  setProfiles,
  currentStatus,
  openConnectInstalled,
  showAlert,
  addLog,
  saveProfiles,
  onServerChange,
  onConnect,
  onDisconnect,
  connectionStarting,
  twoFactorAttempt
}) {
  const [formData, setFormData] = useState(emptyProfile);
  const [selectedProfile, setSelectedProfile] = useState('__new__');

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));

    // Notify parent when server URL changes
    if (name === 'serverUrl' && onServerChange) {
      onServerChange(value);
    }
  };

  const handleProfileSelect = (profileName) => {
    setSelectedProfile(profileName);

    if (!profileName || profileName === '__new__') {
      // Clear form
      setFormData(emptyProfile);
      setSelectedProfile('__new__');
      if (onServerChange) {
        onServerChange('');
      }
      return;
    }

    const profile = profiles.find(p => p.name === profileName);
    if (profile) {
      setFormData({
        profileName: profile.name,
        serverUrl: profile.server,
        username: profile.username,
        password: profile.password,
        authgroup: profile.authgroup || '',
        protocol: profile.protocol || 'anyconnect',
        authenticationMethod: profile.authenticationMethod === '2fa' ? '2fa' : 'password',
        serverCert: profile.serverCert || ''
      });
      if (onServerChange) {
        onServerChange(profile.server);
      }
    }
  };

  const anyConnect = formData.protocol === 'anyconnect';
  const authenticationMethod = anyConnect ? formData.authenticationMethod : undefined;

  const handleConnect = () => {
    if (!formData.serverUrl || !formData.username || !formData.password) {
      showAlert('Please fill in all required fields', 'error');
      return;
    }

    onConnect({
      server: formData.serverUrl.trim(),
      username: formData.username.trim(),
      password: authenticationMethod === '2fa' ? formData.password : formData.password.trim(),
      authgroup: formData.authgroup?.trim() || undefined,
      protocol: formData.protocol || 'anyconnect',
      authenticationMethod,
      serverCert: formData.serverCert?.trim() || undefined
    });
  };

  const handleSaveProfile = async () => {
    if (!formData.profileName) {
      showAlert('Please enter a profile name', 'error');
      return;
    }

    if (!formData.serverUrl || !formData.username) {
      showAlert('Please fill in server and username', 'error');
      return;
    }

    const profile = {
      name: formData.profileName,
      server: formData.serverUrl,
      username: formData.username,
      password: formData.password,
      authgroup: formData.authgroup || '',
      protocol: formData.protocol || 'anyconnect',
      authenticationMethod,
      serverCert: formData.serverCert || ''
    };

    const existingIndex = profiles.findIndex(p => p.name === formData.profileName);
    let newProfiles;

    if (existingIndex >= 0) {
      // Update existing
      newProfiles = [...profiles];
      newProfiles[existingIndex] = profile;
      showAlert(`Profile "${formData.profileName}" updated`, 'success');
    } else {
      // Add new
      newProfiles = [...profiles, profile];
      showAlert(`Profile "${formData.profileName}" saved`, 'success');
    }

    setProfiles(newProfiles);
    await saveProfiles(newProfiles);
    addLog(`Profile "${formData.profileName}" saved`, 'info');
  };

  const handleDeleteProfile = async () => {
    if (!selectedProfile) return;

    if (window.confirm(`Delete profile "${selectedProfile}"?`)) {
      const newProfiles = profiles.filter(p => p.name !== selectedProfile);
      setProfiles(newProfiles);
      await saveProfiles(newProfiles);

      // Clear form and selection
      setSelectedProfile('__new__');
      setFormData(emptyProfile);

      showAlert(`Profile "${selectedProfile}" deleted`, 'success');
      addLog(`Profile "${selectedProfile}" deleted`, 'info');
    }
  };

  const isDisconnected = currentStatus === 'disconnected';
  const canCancel = twoFactorAttempt && currentStatus === 'connecting';

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Settings className="h-5 w-5" />
          <CardTitle>Connection Settings</CardTitle>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Profile Selection */}
        <div className="space-y-2">
          <Label htmlFor="profileSelect">Saved Profiles</Label>
          <div className="flex gap-2">
            <Select value={selectedProfile} onValueChange={handleProfileSelect}>
              <SelectTrigger className="flex-1">
                <SelectValue placeholder="-- New Connection --" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__new__">-- New Connection --</SelectItem>
                {profiles.map(profile => (
                  <SelectItem key={profile.name} value={profile.name}>
                    {profile.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="icon"
              title="Delete Profile"
              disabled={!selectedProfile || selectedProfile === '__new__'}
              onClick={handleDeleteProfile}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Connection Form */}
        <form onSubmit={(e) => e.preventDefault()} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="profileName">Profile Name (optional)</Label>
            <Input
              type="text"
              id="profileName"
              name="profileName"
              placeholder="My VPN Connection"
              value={formData.profileName}
              onChange={handleInputChange}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="serverUrl">VPN Server URL *</Label>
            <Input
              type="text"
              id="serverUrl"
              name="serverUrl"
              placeholder="vpn.example.com"
              required
              value={formData.serverUrl}
              onChange={handleInputChange}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="username">Username *</Label>
            <Input
              type="text"
              id="username"
              name="username"
              placeholder="username"
              required
              value={formData.username}
              onChange={handleInputChange}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="password">Password *</Label>
            <Input
              type="password"
              id="password"
              name="password"
              placeholder="password"
              required
              value={formData.password}
              onChange={handleInputChange}
            />
            <p className="text-xs text-muted-foreground">⚠️ Warning: Password is stored in plaintext locally</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="authgroup">Group/Authgroup (optional)</Label>
            <Input
              type="text"
              id="authgroup"
              name="authgroup"
              placeholder="group-name"
              value={formData.authgroup}
              onChange={handleInputChange}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="protocol">Protocol</Label>
            <Select value={formData.protocol} onValueChange={(value) => setFormData(prev => ({ ...prev, protocol: value }))}>
              <SelectTrigger id="protocol">
                <SelectValue />
              </SelectTrigger>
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
            <p className="text-xs text-muted-foreground">Select the VPN protocol your server uses</p>
          </div>

          {anyConnect && (
            <div className="space-y-2">
              <Label htmlFor="authenticationMethod">Authentication Method</Label>
              <Select
                value={formData.authenticationMethod}
                onValueChange={(value) => setFormData(prev => ({ ...prev, authenticationMethod: value }))}
              >
                <SelectTrigger id="authenticationMethod">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="password">Password</SelectItem>
                  <SelectItem value="2fa">2FA</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="serverCert">Server Certificate (optional)</Label>
            <Input
              type="text"
              id="serverCert"
              name="serverCert"
              placeholder="pin-sha256:xxxxx..."
              value={formData.serverCert}
              onChange={handleInputChange}
            />
            <p className="text-xs text-muted-foreground">Example: pin-sha256:AAAA1111BBB2222CCC3333DDD4444EEE5555FFF6666=</p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={!openConnectInstalled || !isDisconnected || connectionStarting}
              onClick={handleConnect}
            >
              Connect
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={isDisconnected}
              onClick={onDisconnect}
            >
              {canCancel ? 'Cancel' : 'Disconnect'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={handleSaveProfile}
            >
              Save Profile
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

export default ConnectionForm;
