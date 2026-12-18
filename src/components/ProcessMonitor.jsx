import { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { ListChecks, RefreshCw, AlertCircle, XCircle } from 'lucide-react';
import KillProcessModal from './KillProcessModal';

function ProcessMonitor({ onProcessCountChange }) {
  const [processes, setProcesses] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [processToKill, setProcessToKill] = useState(null);

  useEffect(() => {
    checkProcesses();
  }, []);

  const checkProcesses = async () => {
    setLoading(true);
    setError(null);

    try {
      const result = await window.electronAPI.checkRunningProcesses();

      if (result.success) {
        // Command arguments can include credentials. Keep only the ps columns used below.
        setProcesses(result.processes.map(line => {
          const fields = line.trim().split(/\s+/, 11);
          const [user, pid, cpu, memory] = fields;
          const name = fields[10]?.split('/').pop() || 'Unknown';
          return { user, pid, cpu, memory, name };
        }));
        if (onProcessCountChange) {
          onProcessCountChange(result.count || 0);
        }
      } else {
        setError(result.error);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const confirmKillProcess = async (password) => {
    if (!processToKill) return null;

    const result = await window.electronAPI.killProcess(processToKill.pid, password);

    if (result.success) {
      // Success - refresh process list and close modal
      checkProcesses();
      setProcessToKill(null);
      return { success: true };
    } else if (result.incorrectPassword) {
      return { success: false, error: 'Incorrect password. Please try again.' };
    } else {
      setProcessToKill(null);
      setError(result.error);
      return { success: false, error: result.error };
    }
  };

  const cancelKillProcess = () => {
    setProcessToKill(null);
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ListChecks className="h-5 w-5" />
            <CardTitle>OpenConnect processes</CardTitle>
            {processes.length > 0 && (
              <Badge variant="default" className="ml-2">
                {processes.length} Active
              </Badge>
            )}
          </div>
          <Button variant="outline" size="sm" onClick={checkProcesses} disabled={loading}>
            <RefreshCw className={`h-4 w-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Includes connections started in Terminal and other apps. Stopping a process can interrupt an active VPN session.
        </p>

        {error && (
          <div className="flex items-center gap-2 text-destructive text-sm bg-destructive/10 p-3 rounded">
            <AlertCircle className="h-4 w-4 flex-shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {!error && !loading && processes.length === 0 && (
          <div className="text-center py-8 text-muted-foreground">
            <ListChecks className="h-12 w-12 mx-auto mb-3 opacity-50" />
            <p className="text-sm">No running OpenConnect processes found</p>
            <p className="text-xs mt-1">Active VPN connections will appear here</p>
          </div>
        )}

        {processes.length > 0 && (
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                {['Process', 'PID', 'User', 'CPU', 'Memory', ''].map(title => (
                  <th key={title} className="pb-3 font-medium">{title}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {processes.map(process => (
                <tr key={process.pid} className="border-t tabular-nums">
                  <td className="max-w-36 truncate font-medium">{process.name}</td>
                  <td>{process.pid}</td>
                  <td className="max-w-28 truncate">{process.user}</td>
                  <td>{process.cpu}%</td>
                  <td>{process.memory}%</td>
                  <td className="py-3 text-right">
                    <Button variant="outline" size="sm" onClick={() => setProcessToKill(process)}
                      className="text-destructive hover:bg-destructive/5 hover:text-destructive">
                      <XCircle size={15} />Kill
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
      <KillProcessModal
        process={processToKill && `${processToKill.name} · PID ${processToKill.pid} · ${processToKill.user}`}
        onConfirm={confirmKillProcess}
        onCancel={cancelKillProcess}
      />
    </Card>
  );
}

export default ProcessMonitor;
