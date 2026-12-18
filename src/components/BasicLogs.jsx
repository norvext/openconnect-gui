import { Activity, ArrowRight, CheckCircle2, Info, XCircle } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card';
import { Button } from './ui/button';

export default function BasicLogs({ logs, onViewAllLogs }) {
  return (
    <Card className="flex min-h-[206px] flex-col">
      <CardHeader className="flex-row items-center justify-between space-y-0 p-5 pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Activity size={18} className="text-primary" />Recent activity
        </CardTitle>
        <Button variant="link" className="h-auto gap-1 p-0 text-xs" onClick={onViewAllLogs}>
          View logs<ArrowRight size={14} />
        </Button>
      </CardHeader>
      <CardContent className="flex-1 px-5 pb-4">
        {logs.length === 0 ? (
          <p className="pt-10 text-center text-sm text-muted-foreground">No activity yet</p>
        ) : (
          <ol className="max-h-44 divide-y overflow-auto" aria-label="Recent activity, newest first">
            {logs.slice(-10).reverse().map(({ message, type, timestamp }, index) => (
              <li key={index} className="flex items-start gap-2 py-3 text-[13px] leading-5">
                {type === 'error' ? <XCircle size={15} aria-label="Error" className="mt-0.5 shrink-0 text-destructive" /> :
                  type === 'success' ? <CheckCircle2 size={15} aria-label="Success" className="mt-0.5 shrink-0 text-emerald-600" /> :
                  <Info size={15} aria-label="Info" className="mt-0.5 shrink-0 text-muted-foreground" />}
                <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]" title={message}>{message}</span>
                <time className="text-xs leading-5 tabular-nums text-muted-foreground">{timestamp}</time>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
