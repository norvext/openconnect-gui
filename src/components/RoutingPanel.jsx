import { ArrowLeft, Globe, Network, Plus, Route, Trash2 } from 'lucide-react';
import { ChameleonOption } from './ProfileEditor';
import { Button } from './ui/button';
import { Label } from './ui/label';
import { Card, CardHeader, CardContent, CardTitle } from './ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';

function RoutingPanel({ value, onChange, name, anyConnect, disabled, showAlert, onBack }) {
  const update = patch => onChange({ ...value, ...patch });
  const selected = value.profiles.find(profile => profile.file === value.selected);

  const importFiles = async () => {
    try {
      const { profiles, error } = await window.electronAPI.importOpenVPN();
      if (error) return showAlert(error, 'error');
      if (!profiles.length) return;
      const files = new Map(value.profiles.map(profile => [profile.file, profile]));
      for (const profile of profiles) files.set(profile.file, profile);
      update({ profiles: Array.from(files.values()), selected: profiles[0].file, enabled: true });
    } catch {
      showAlert('Could not import OpenVPN profiles.', 'error');
    }
  };

  const forget = () => {
    const profiles = value.profiles.filter(profile => profile.file !== value.selected);
    update({ profiles, selected: profiles[0]?.file || '' });
  };

  const locked = disabled || !anyConnect;
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-6">
        <div>
          <h2 className="font-semibold text-xl">Split tunneling</h2>
          <p className="text-sm text-muted-foreground mt-1 [overflow-wrap:anywhere]">
            {name || 'New connection'} · {disabled ? 'Disconnect to edit routing.' :
              anyConnect ? 'Use Save Profile in Connection to keep these settings.' : 'Choose AnyConnect in Connection first.'}
          </p>
        </div>
        <Button variant="outline" onClick={onBack}><ArrowLeft className="w-4 h-4 mr-2" />Connection</Button>
      </div>
      <Card>
        <CardHeader>
          <div className="flex justify-between items-center gap-3">
            <CardTitle className="flex items-center gap-2 text-lg"><Route className="w-5 h-5" />Default route</CardTitle>
            <Label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" className="w-4 h-4 accent-primary" checked={anyConnect && value.enabled}
                disabled={locked} onChange={e => update({ enabled: e.target.checked })} />
              Use Mihomo
            </Label>
          </div>
        </CardHeader>
        <CardContent className="space-y-2">
          <Label htmlFor="ovpn-server">OpenVPN profile for all other traffic</Label>
          <div className="flex gap-2">
            <Select disabled={locked || !value.profiles.length} value={value.selected} onValueChange={file => update({ selected: file })}>
              <SelectTrigger id="ovpn-server" className="flex-1 min-w-0">
                <SelectValue placeholder="Choose a HideMyName server" />
              </SelectTrigger>
              <SelectContent>
                {value.profiles.map(profile => (
                  <SelectItem key={profile.file} value={profile.file}>{profile.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button disabled={locked} onClick={importFiles}><Plus className="h-4 w-4 mr-2" />Import .ovpn</Button>
            <Button variant="outline" size="icon" aria-label="Forget profile" title="Forget profile without deleting the file"
              disabled={locked || !selected} onClick={forget}><Trash2 className="h-4 w-4" /></Button>
          </div>
          <p className="text-xs text-muted-foreground break-all">
            {selected?.file || 'Select one or more .ovpn files with embedded certificates and keys. Keep the files in place.'}
          </p>
          <ChameleonOption profile={selected} disabled={locked} onChange={next => update({
            profiles: value.profiles.map(profile => profile === selected ? next : profile),
          })} />
          {!value.enabled && anyConnect && <p className="text-sm text-muted-foreground">Routing is off. Connect will use the standard AnyConnect settings.</p>}
        </CardContent>
      </Card>
      <div className="grid md:grid-cols-2 gap-5">
        {[
          ['cisco', Network, 'Cisco AnyConnect', 'Domains, IPv4 addresses and subnets', '*.corp.example\n10.20.0.0/16\n172.16.1.25'],
          ['direct', Globe, 'Direct connection', 'Domains that should use Wi-Fi or Ethernet', 'bank.example\n*.news.example']
        ].map(([key, Icon, title, description, sample]) => (
          <Card key={key}>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2"><Icon className="h-5 w-5" />{title}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <Label htmlFor={key}>{description}</Label>
              <textarea id={key} rows={6} spellCheck={false} maxLength={32768} disabled={locked}
                className="block w-full rounded-md border bg-background p-3 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                value={value[key]} onChange={e => update({ [key]: e.target.value })} placeholder={sample} />
            </CardContent>
          </Card>
        ))}
      </div>
      <div className="space-y-1 text-sm text-muted-foreground">
        <p>One rule per line. Use <code>example.org</code> for an exact name or <code>*.example.org</code> to include the domain and all subdomains. Specific names take priority.</p>
        <p>If Mihomo is not bundled, install version 1.19.35 or later with <code>brew install mihomo</code>. Leave its background service off.</p>
        <p>Use system DNS for domain rules. If Mihomo exits, macOS resumes normal routing. There is no system kill switch.</p>
      </div>
    </div>
  );
}

export default RoutingPanel;
