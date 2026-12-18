import { Check, Loader2, Unlock } from 'lucide-react';
import landscape from '../landscape.svg';

export function ShieldMark({ className, children }) {
  return (
    <span aria-hidden="true" className={`relative inline-grid place-items-center shrink-0 ${className}`}>
      <svg viewBox="0 0 80 88" className="absolute inset-0 h-full w-full" fill="currentColor">
        <path d="M40 2Q57 12 76 15V40Q76 71 40 86Q4 71 4 40V15Q23 12 40 2" />
        <path fill="white" opacity=".16" d="M40 2Q23 12 4 15V40Q4 71 40 86Z" />
      </svg>
      {children || (
        <svg viewBox="0 0 32 32" className="relative w-2/3" fill="white">
          <circle cx="16" cy="12" r="6" />
          <path d="M14 15h4l2 11h-8z" />
        </svg>
      )}
    </span>
  );
}

export default function ConnectionArt({ status }) {
  const connected = status === 'connected';
  return (
    <div aria-hidden="true" className="relative grid h-44 shrink-0 place-items-center bg-blue-100">
      <img className="absolute inset-0 h-full w-full" src={landscape} draggable={false} alt="" />
      <div className="relative mb-3 grid h-28 w-28 place-items-center rounded-full border border-white/80 bg-white/25 shadow-[0_0_0_14px_#ffffff33]">
        <ShieldMark className={`h-[82px] w-[76px] drop-shadow-[0_5px_7px_#28479c38] ${connected ? 'text-emerald-600' : 'text-primary'}`}>
          {connected ? <Check className="relative text-white h-9 w-9" strokeWidth={3} /> :
            status === 'disconnected' ? <Unlock className="relative text-white mb-1 h-8 w-8" strokeWidth={2.3} /> :
            status && <Loader2 className="relative text-white h-8 w-8 motion-safe:animate-spin" />}
        </ShieldMark>
      </div>
    </div>
  );
}
