import { Globe2, ListFilter, Route } from 'lucide-react';
import { Button } from './ui/button';
import { Label } from './ui/label';

export const fullTunnel = { mode: 'full' };

export function RoutingFields({ value, onChange, disabled }) {
  const selected = value.mode === 'selected';
  return (
    <fieldset disabled={disabled} className="space-y-3">
      <legend className="mb-2 text-sm font-medium">Traffic through this tunnel</legend>
      <div className="grid grid-cols-2 gap-2">
        {[[false, Globe2, 'Full tunnel'], [true, ListFilter, 'Specific addresses']].map(([limited, Icon, label]) => (
          <label key={label} className={`!mb-0 !flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-[13px] font-medium has-[:focus-visible]:ring-2 has-[:disabled]:cursor-default ${selected === limited ? 'border-primary bg-accent !text-primary' : ''}`}>
            <input className="sr-only" type="radio" name="coverage" checked={selected === limited}
              onChange={() => onChange({ ...value, mode: limited ? 'selected' : 'full' })} />
            <Icon size={16} />{label}
          </label>
        ))}
      </div>
      {selected ? <>
        <div>
          <Label htmlFor="addresses">Domains, IPv4 addresses or subnets</Label>
          <textarea id="addresses" rows={4} spellCheck={false} maxLength={32768}
            className="mt-1 block w-full rounded-lg border p-3 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            value={value.addresses || ''} onChange={e => onChange({ ...value, addresses: e.target.value })}
            placeholder={'*.corp.example\n10.20.0.0/16\n172.16.1.25'} />
        </div>
        {value.direct != null && <div>
          <Label htmlFor="direct">Direct exceptions</Label>
          <textarea id="direct" rows={2} maxLength={32768} className="mt-1 block w-full rounded-lg border p-3 font-mono text-sm"
            value={value.direct} onChange={e => onChange({ ...value, direct: e.target.value })} />
        </div>}
        <p className="text-xs leading-5 text-muted-foreground">One address per line. Other traffic uses the full tunnel, or your regular connection if there is none.</p>
      </> : <p className="text-xs leading-5 text-muted-foreground">All traffic uses this tunnel except addresses assigned to another connected profile.</p>}
    </fieldset>
  );
}

export default function RoutingPanel({ profiles, selected, onSelect, routing, onChange, onSave, disabled, busy, onBack, error }) {
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div className="rounded-2xl border bg-white p-6 shadow-sm">
        <h2 className="mb-5 flex items-center gap-2 text-lg font-semibold"><Route size={19} />Profile routing</h2>
        {selected ? <div className="space-y-5">
          <div>
            <Label htmlFor="routing-profile">VPN profile</Label>
            <select id="routing-profile" className="mt-1.5 block h-10 w-full rounded-md border bg-white px-3 text-sm"
              value={selected.name} onChange={e => onSelect(profiles.find(p => p.name === e.target.value))} disabled={busy}>
              {profiles.map(p => <option key={p.name}>{p.name}</option>)}
            </select>
          </div>
          <RoutingFields value={routing} onChange={onChange} disabled={disabled || busy} />
          {disabled && <p className="text-sm text-muted-foreground">Disconnect this profile to edit its routes.</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={onBack}>Connection</Button>
            <Button disabled={busy || disabled} onClick={onSave}>Save routing</Button>
          </div>
        </div> : <Button onClick={onBack}>Create a profile in Connection</Button>}
      </div>
      <p className="px-1 text-sm leading-6 text-muted-foreground">To use two profiles, choose specific addresses for at least one of them. Connect the first profile, then click Split Connect on the other. Split routing requires Mihomo 1.19.35 or later.</p>
    </div>
  );
}
