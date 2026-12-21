import { useState, useEffect, useRef } from 'react';
import ConnectionForm from './components/ConnectionForm';
import LogsPanel from './components/LogsPanel';
import DiagnosticsPanel from './components/DiagnosticsPanel';
import ProcessMonitor from './components/ProcessMonitor';
import BasicLogs from './components/BasicLogs';
import Navigation, { views } from './components/Navigation';
import Alert from './components/Alert';
import VpnAuthenticationDialog from './components/VpnAuthenticationDialog';
import { Button } from './components/ui/button';
import { Globe2, RefreshCw } from 'lucide-react';

const initialCodeRequest = { kind: 'initial' };

// Expand the old nested exits in memory. Write the new format only on an explicit save.
function migrateProfiles(profiles) {
  const exits = [];
  const names = new Set(profiles.map(p => p.name.toLowerCase()));
  const result = profiles.map(profile => {
    const old = profile.routing;
    if (!Array.isArray(old?.profiles)) return profile;
    for (const openvpn of old.profiles) {
      if ([...profiles, ...exits].some(p => p.openvpn?.file === openvpn.file && p.openvpn.hash === openvpn.hash &&
          !!p.openvpn.chameleon === !!openvpn.chameleon)) continue;
      let name = openvpn.name;
      for (let i = 2; names.has(name.toLowerCase()); i++) name = openvpn.name + ' ' + i;
      names.add(name.toLowerCase());
      exits.push({ name, protocol: 'openvpn', server: openvpn.server, openvpn });
    }
    return { ...profile, routing: { mode: old.enabled ? 'selected' : 'full',
      addresses: old.cisco || '', direct: old.direct || undefined } };
  });
  return result.concat(exits);
}

function App() {
  const [profiles, setProfiles] = useState(null);
  const [currentStatus, setCurrentStatus] = useState('disconnected');
  const [logs, setLogs] = useState([]);
  const [alert, setAlert] = useState({ show: false, message: '', type: 'info' });
  const [openConnectInstalled, setOpenConnectInstalled] = useState(false);
  const [ipAddress, setIpAddress] = useState(null);
  const ipRequest = useRef(null);
  const alertTimer = useRef(null);
  const content = useRef(null);
  const [currentServerUrl, setCurrentServerUrl] = useState('');
  const [currentView, setCurrentView] = useState('connection');
  const [problematicRoutesCount, setProblematicRoutesCount] = useState(0);
  const [runningProcessesCount, setRunningProcessesCount] = useState(0);
  const [initialAuthConfig, setInitialAuthConfig] = useState(null);
  const [vpnAuthentication, setVpnAuthentication] = useState(null);
  const [tunnels, setTunnels] = useState([]);
  const [stopping, setStopping] = useState(false);
  const [pending, setPending] = useState(null);
  const [connectionStarting, setConnectionStarting] = useState(false);

  useEffect(() => {
    // Initialize the app
    const init = async () => {
      // Check if OpenConnect is installed
      const { installed } = await window.electronAPI.checkOpenConnect();
      setOpenConnectInstalled(installed);

      if (installed) {
        addLog('OpenConnect is available', 'success');
      } else {
        addLog('OpenConnect is unavailable. OpenVPN profiles use Mihomo.');
      }

      // Load saved profiles
      await loadProfiles();

      // Get initial status
      applyStatus(await window.electronAPI.getStatus());
    };

    init();

    // Setup IPC listeners
    function applyStatus({ status, tunnels }) {
      setCurrentStatus(status);
      setTunnels(tunnels);
      if (!tunnels.some(t => t.status === 'connecting')) setVpnAuthentication(null);
    }
    window.electronAPI.onStatusChanged(applyStatus);

    window.electronAPI.onLogMessage((log) => {
      addLog(log.message, log.type);
    });

    window.electronAPI.onConnectionError((error) => {
      showAlert(error, 'error');
      addLog(`Error: ${error}`, 'error');
    });

    return window.electronAPI.onVpnAuthentication(setVpnAuthentication);
  }, []);

  const loadProfiles = async () => {
    const result = await window.electronAPI.loadProfiles();
    if (result.success && Array.isArray(result.profiles)) {
      setProfiles(migrateProfiles(result.profiles));
    } else {
      showAlert(`Failed to load profiles: ${result.error || 'Invalid profile file'}`, 'error');
    }
  };

  const saveProfiles = async (newProfiles) => {
    try {
      const result = await window.electronAPI.saveProfiles(newProfiles);
      if (!result.success) throw new Error(result.error);
      setProfiles(newProfiles);
      return null;
    } catch (error) {
      return `Failed to save profiles: ${error.message}`;
    }
  };

  const addLog = (message, type = 'info') => {
    const timestamp = new Date().toLocaleTimeString([], { hourCycle: 'h23' });
    setLogs((prevLogs) => {
      const newLogs = [...prevLogs, { message, type, timestamp }];
      // Limit to 500 entries
      return newLogs.slice(-500);
    });
  };

  const clearLogs = () => {
    setLogs([]);
    addLog('Logs cleared', 'info');
  };

  const showAlert = (message, type = 'info') => {
    setAlert({ show: true, message, type });
    clearTimeout(alertTimer.current);
    alertTimer.current = setTimeout(hideAlert, 5000);
  };

  const hideAlert = () => {
    setAlert((prev) => ({ ...prev, show: false }));
  };

  const startConnection = config => {
    const reportFailure = (message) => {
      showAlert(message, 'error');
      addLog(message, 'error');
    };

    setConnectionStarting(true);
    addLog('Attempting to connect...', 'info');
    window.electronAPI.connectVPN(config)
      .then((result) => {
        if (result.success) {
          setCurrentServerUrl(config.server);
          addLog('Connection initiated...', 'info');
        } else {
          reportFailure(`Connection failed: ${result.error}`);
        }
      })
      .catch(() => reportFailure('Could not start the VPN connection.'))
      .finally(() => setConnectionStarting(false));
  };

  const handleConnect = config => {
    if (config.authenticationMethod === '2fa') setInitialAuthConfig(config);
    else connectOrSwitch(config);
  };

  const connectOrSwitch = config => {
    if (!config.split && tunnels.length) handleDisconnect(config);
    else startConnection(config);
  };

  const replyToInitialRequest = (action, value) => {
    setInitialAuthConfig(null);
    if (action === 'code') {
      connectOrSwitch({ ...initialAuthConfig, code: value });
    }
    return { success: true };
  };

  const replyToVpnAuthentication = (action, value) => {
    const { attemptId, requestId } = vpnAuthentication;
    return window.electronAPI.respondVpnAuthentication({ attemptId, requestId, action, value });
  };

  const handleDisconnect = async (next = null, id) => {
    setStopping(true);
    const canceling = tunnels.some(t => (!id || t.id === id) && t.status === 'connecting');
    addLog(canceling ? 'Canceling sign-in...' : 'Disconnecting...', 'info');
    try {
      const result = await window.electronAPI.disconnectVPN(id);
      if (result.success) {
        setPending({ next, id });
      } else {
        setStopping(false);
        showAlert(`${canceling ? 'Cancellation' : 'Disconnect'} failed: ${result.error}`, 'error');
      }
    } catch {
      setStopping(false);
      showAlert('Could not stop the VPN connection.', 'error');
    }
  };

  // A successful disconnect request only signals the process. Wait for its exit.
  useEffect(() => {
    if (!pending) return;
    if (pending.id ? !tunnels.some(t => t.id === pending.id) : !tunnels.length) {
      setPending(null);
      setStopping(false);
      if (pending.next) startConnection(pending.next);
      return;
    }
    const timer = setTimeout(() => {
      setPending(null);
      setStopping(false);
      showAlert('Timed out waiting for the VPN to disconnect.', 'error');
    }, 15000);
    return () => clearTimeout(timer);
  }, [pending, tunnels]);

  const fetchIpAddress = async () => {
    ipRequest.current?.abort();
    const request = new AbortController();
    ipRequest.current = request;
    setIpAddress(null);
    const timeout = setTimeout(() => request.abort('timeout'), 5000);
    try {
      const response = await fetch('https://api.ipify.org?format=json', { signal: request.signal });
      const { ip } = await response.json();
      if (!response.ok || typeof ip !== 'string' || !ip) throw new Error();
      setIpAddress(ip);
      addLog(`Current IP: ${ip}`);
    } catch {
      if (!request.signal.aborted || request.signal.reason === 'timeout') {
        setIpAddress('Unavailable');
        addLog('Failed to fetch IP address', 'error');
      }
    } finally {
      clearTimeout(timeout);
    }
  };

  useEffect(() => {
    if (currentStatus !== 'connected' && currentStatus !== 'disconnected') return;
    // Allow route changes to settle after a status transition.
    const timer = setTimeout(fetchIpAddress, ipRequest.current ? 2000 : 0);
    setIpAddress(null);
    return () => {
      clearTimeout(timer);
      ipRequest.current?.abort();
    };
  }, [currentStatus, tunnels.length]);

  useEffect(() => {
    content.current.scrollTop = 0;
  }, [currentView]);

  const status = connectionStarting && currentStatus === 'disconnected' ? 'connecting' : currentStatus;

  return (
    <div className="flex h-screen overflow-hidden bg-[#f6f8fc]">
      <Navigation
        currentView={currentView}
        onViewChange={setCurrentView}
        problematicRoutesCount={problematicRoutesCount}
        runningProcessesCount={runningProcessesCount}
      />

      <main ref={content} className="min-w-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-[1160px] px-5 pb-7 lg:px-7 xl:px-10">
          <header className="drag-region mb-5 flex h-16 items-center justify-between gap-4 border-b">
            {currentView === 'connection' ? (
              <div role="status" className="flex min-w-0 items-center gap-2 text-[13px] font-medium">
                <span className={`h-2 w-2 shrink-0 rounded-full ring-4 ${status === 'connected' ? 'bg-emerald-500 ring-emerald-100' : 'bg-slate-400 ring-slate-200'}`} />
                <span className="capitalize">{stopping ? 'Disconnecting' : status}</span>
              </div>
            ) : <h1 className="text-[28px] font-bold tracking-tight">{views[currentView].label}</h1>}
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              {currentView !== 'connection' && (
                <span role="status" className="mr-2 border-r pr-4 font-medium capitalize">{status}</span>
              )}
              <Globe2 size={16} />
              Public IP
              <span className="max-w-[180px] truncate font-mono text-[13px] font-medium text-foreground [-webkit-app-region:no-drag]" title={ipAddress}>
                {ipAddress || 'Checking…'}
              </span>
              <Button variant="ghost" size="icon" className="h-8 w-8" title="Refresh public IP"
                aria-label="Refresh public IP" onClick={fetchIpAddress} disabled={!ipAddress}>
                <RefreshCw size={15} className={!ipAddress ? 'motion-safe:animate-spin' : ''} />
              </Button>
            </div>
          </header>
          <div hidden={!['connection', 'routing'].includes(currentView)}>
            <ConnectionForm
              currentView={currentView}
              tunnels={tunnels}
              onViewChange={setCurrentView}
              profiles={profiles}
              status={status}
              openConnectInstalled={openConnectInstalled}
              showAlert={showAlert}
              addLog={addLog}
              saveProfiles={saveProfiles}
              onConnect={handleConnect}
              onDisconnect={id => handleDisconnect(null, id)}
              connectionStarting={connectionStarting || stopping}
            >
              <BasicLogs logs={logs} onViewAllLogs={() => setCurrentView('logs')} />
            </ConnectionForm>
          </div>
          {currentView === 'logs' && <LogsPanel logs={logs} clearLogs={clearLogs} showAlert={showAlert} />}
          {currentView === 'diagnostics' && (
            <DiagnosticsPanel
              showAlert={showAlert}
              addLog={addLog}
              serverUrl={currentServerUrl}
              onProblematicRoutesChange={setProblematicRoutesCount}
              isActive
            />
          )}
          {currentView === 'processes' && <ProcessMonitor onProcessCountChange={setRunningProcessesCount} />}
        </div>
      </main>

      <Alert alert={alert} hideAlert={hideAlert} />

      {initialAuthConfig && (
        <VpnAuthenticationDialog request={initialCodeRequest} onReply={replyToInitialRequest} />
      )}
      {vpnAuthentication && (
        <VpnAuthenticationDialog
          key={`${vpnAuthentication.attemptId}:${vpnAuthentication.requestId}`}
          request={vpnAuthentication}
          onReply={replyToVpnAuthentication}
        />
      )}
    </div>
  );
}

export default App;
