import { useState } from 'react';
import { Lock, Pencil, Plus, Power, Search } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';

export const protocols = {
  anyconnect: 'AnyConnect', nc: 'Juniper Network Connect', gp: 'GlobalProtect',
  pulse: 'Pulse Connect Secure', f5: 'F5 Big-IP', fortinet: 'Fortinet', array: 'Array Networks',
  openvpn: 'OpenVPN',
};

const palettes = [
  'a6d6ff 6ba1f2 3863bd 183c80', 'b5eee2 58b4b1 258189 0c525e', 'ffd6a4 f4a36f d46555 913c49',
  'd1c2ff a38fe8 755bb6 483985', 'ffd2e2 ee91ae b95679 732c58', 'c4e3ef 83b3c9 487895 254668',
];

function Landscape({ index }) {
  const [sky, hills, middle, front] = palettes[index % palettes.length].split(' ').map(hex => '#' + hex);
  const scene = index % 3;
  return (
    <svg aria-hidden="true" className="h-[86px] w-full" viewBox="0 0 400 120" preserveAspectRatio="xMidYMid slice">
      <rect width="400" height="120" fill={sky} />
      <circle cx="267" cy="43" r="25" fill="#fff7dc" />
      <path fill={hills} d="M0 55L60 37 134 64 200 35 284 73 360 21 400 40V120H0Z" />
      {scene === 0 && <>
        <path fill={middle} d="M0 74L76 30 112 68 150 45 226 96 295 53 327 64 400 23V120H0Z" />
        <path fill="#fff" opacity=".75" d="M51 45l25-15 19 20-17-9-4 5-4-7zM130 57l20-12 24 16-23-8-7 5 1-6z" />
      </>}
      {scene === 1 && <path fill={middle} d="M0 51Q100 110 196 78T400 52V120H0Z" />}
      {scene === 2 && Array.from({ length: 23 }, (_, i) => {
        const height = 22 + i * 37 % 43;
        return <g key={i} transform={`translate(${i * 18} 120)`}>
          <rect fill={middle} y={-height} width="15" height={height} />
          <path stroke={sky} opacity=".5" strokeWidth="4" strokeDasharray="2 5" d={`M5 -4V${6 - height}`} />
        </g>;
      })}
      <path fill={front} d="M0 78Q70 64 162 95T400 68V120H0Z" />
      {scene === 1 && Array.from({ length: 36 }, (_, i) => (
        <path key={i} transform={`translate(${i * 12} 125) scale(${0.5 + (i * 23 % 19) / 19})`}
          fill={front} d="M-10 0l6-17h-3l5-15h-2l4-14 5 14h-2l5 15h-3L11 0Z" />
      ))}
      <path fill="none" stroke={front} strokeWidth="1.6" d="M165 23q5 0 8 4 3-4 8-4m6-9q4 0 6 3 2-3 6-3" />
    </svg>
  );
}

export default function ProfileGallery({ profiles, status, activeProfile, busy, installed, onEdit, onConnect, onDisconnect }) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const connected = status === 'connected' || status === 'reconnecting';
  const matches = profiles?.filter(p => [p.name, p.server, protocols[p.protocol || 'anyconnect']]
    .some(value => value?.toLowerCase().includes(query)));
  const showStop = status !== 'disconnected' && !matches?.includes(activeProfile);

  return (
    <>
      <div className="flex items-center gap-2">
        <h1 className="mr-auto text-[28px] font-bold tracking-tight">VPN profiles</h1>
        <div className="relative w-44">
          <Search size={16} className="pointer-events-none absolute left-3 top-3 text-muted-foreground" />
          <Input type="search" className="pl-9" aria-label="Search profiles" placeholder="Search profiles"
            value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <Button onClick={() => { setSearch(''); onEdit(null); }} disabled={busy}><Plus size={18} />New profile</Button>
      </div>
      {showStop && (
        <div className="flex items-center justify-between rounded-xl border bg-white p-3">
          <span className="truncate">{activeProfile?.name || 'Current connection'}</span>
          <Button variant="outline" disabled={busy} onClick={onDisconnect}>{connected ? 'Disconnect' : 'Cancel'}</Button>
        </div>
      )}
      {!matches?.length && (
        <p className="rounded-2xl border bg-white p-10 text-center text-sm text-muted-foreground">
          {!profiles ? 'Profiles unavailable. You can still connect without saving.' :
            query ? 'No matching profiles.' : 'Create a new profile to connect to your VPN.'}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3.5 min-[870px]:grid-cols-3">
        {profiles?.map((profile, index) => {
          if (!matches.includes(profile)) return null;
          const active = status !== 'disconnected' && activeProfile === profile;
          const protocol = profile.protocol || 'anyconnect';
          const method = protocol === 'openvpn' ? 'Mihomo' :
            protocol === 'anyconnect' && profile.authenticationMethod === '2fa' ? '2FA' : 'Password';
          const exit = protocol === 'openvpn' ? profile.openvpn : protocol === 'anyconnect' && profile.routing?.enabled &&
            profile.routing.profiles.find(item => item.file === profile.routing.selected);
          const action = active ? (connected ? 'Disconnect' : 'Cancel') : (connected ? 'Switch' : 'Connect');
          return (
            <article key={index} className={`relative overflow-hidden rounded-2xl border bg-white shadow-sm ${active ? 'border-emerald-400' : ''}`}>
              <Landscape index={index} />
              {active && <span className="absolute left-3 top-3 flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-xs font-medium capitalize text-emerald-800">
                <span className="h-2 w-2 rounded-full bg-emerald-500 ring-4 ring-emerald-50" />{status}
              </span>}
              <div className="p-3.5">
                <h2 className="truncate text-lg font-bold tracking-tight" title={profile.name}>{profile.name}</h2>
                <p className="truncate text-[13px] text-muted-foreground" title={profile.server}>{profile.server?.replace(/^https?:\/\//i, '')}</p>
                <div className="my-3 flex items-center gap-2 text-xs text-muted-foreground">
                  <Lock size={14} className="shrink-0" />
                  <span className="truncate">{protocols[protocol] || protocol} · {method}{exit?.chameleon && ' · Chameleon'}</span>
                </div>
                <div className="flex gap-2">
                  <Button variant="secondary" disabled={busy || (!active && ((!installed && protocol !== 'openvpn') || status === 'connecting'))}
                    className={`flex-1 ${active ? 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100' : 'bg-accent text-primary shadow-sm hover:bg-blue-100'}`}
                    onClick={() => active ? onDisconnect() : onConnect(profile)}>
                    <Power size={17} />{action}
                  </Button>
                  <Button variant="outline" size="icon" aria-label={`Edit ${profile.name}`} disabled={busy || active}
                    title={active ? 'Disconnect to edit' : 'Edit profile'} onClick={() => onEdit(profile)}><Pencil size={16} /></Button>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </>
  );
}
