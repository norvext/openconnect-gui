import { Activity, Layers, PlugZap, Route, ScrollText } from 'lucide-react';
import { Badge } from './ui/badge';
import { ShieldMark } from './ConnectionArt';
import { version } from '../../package.json';

export const views = {
  connection: { label: 'Connection', icon: PlugZap },
  routing: { label: 'Routing', icon: Route },
  logs: { label: 'Logs', icon: ScrollText },
  diagnostics: { label: 'Diagnostics', icon: Activity },
  processes: { label: 'Processes', icon: Layers },
};

export default function Navigation({ currentView, onViewChange, problematicRoutesCount, runningProcessesCount }) {
  const counts = { diagnostics: problematicRoutesCount, processes: runningProcessesCount };
  return (
    <aside className="flex w-[76px] shrink-0 select-none flex-col border-r bg-white px-3 lg:w-52 lg:px-4">
      <div className="drag-region flex h-24 shrink-0 items-center justify-center gap-2 pt-4 lg:justify-start lg:pl-2">
        <ShieldMark className="h-9 w-8 text-primary" />
        <span className="hidden text-[19px] font-bold tracking-tight lg:block">OpenConnect</span>
      </div>
      <nav className="space-y-1 overflow-y-auto pb-2" aria-label="Main">
        {Object.entries(views).map(([id, { label, icon: Icon }]) => (
          <div key={id}>
            {id === 'logs' && (
              <div className="mx-3 mb-2 mt-6 border-t pt-5 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
                <span className="hidden lg:block">Tools</span>
              </div>
            )}
            <button
              onClick={() => onViewChange(id)}
              aria-label={label}
              aria-current={currentView === id ? 'page' : undefined}
              title={label}
              className="relative flex h-11 w-full items-center justify-center gap-3 rounded-md px-3 text-sm font-medium text-slate-600 transition-colors hover:bg-muted focus-visible:outline-offset-[-2px] aria-[current=page]:bg-accent aria-[current=page]:font-semibold aria-[current=page]:text-accent-foreground lg:justify-start"
            >
              <Icon size={19} />
              <span className="hidden lg:block">{label}</span>
              {counts[id] > 0 && (
                <Badge variant={id === 'diagnostics' ? 'destructive' : 'default'} className="absolute right-0 top-0 h-5 px-1.5 lg:static lg:ml-auto">
                  {counts[id]}
                </Badge>
              )}
            </button>
          </div>
        ))}
      </nav>
      <div className="drag-region flex flex-1 items-end justify-center pb-6 text-xs text-muted-foreground lg:justify-start lg:pl-3">
        v{version}
      </div>
    </aside>
  );
}
