import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';

export default function VpnAuthenticationDialog({ request, onReply }) {
  const dialog = useRef(null);
  const field = useRef(null);
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [enterCode, setEnterCode] = useState(false);
  const [error, setError] = useState('');
  const initial = request.kind === 'initial';
  const ambiguous = request.kind === 'response';
  const needsCode = initial || request.kind === 'code' || enterCode;

  useEffect(() => {
    dialog.current.showModal();
  }, []);

  useEffect(() => {
    field.current.focus();
  }, [enterCode]);

  const reply = async (action, value = '') => {
    if (submitting.current) return;

    submitting.current = true;
    setBusy(true);
    setError('');
    field.current.value = '';
    try {
      const result = await onReply(action, value);
      if (result?.success) return;
      setError(result?.error || 'Could not respond to the VPN gateway.');
    } catch {
      setError('Could not respond to the VPN gateway.');
    }
    submitting.current = false;
    setBusy(false);
  };

  const submit = (event) => {
    event.preventDefault();
    const value = field.current.value;
    if (!value.trim()) {
      setError(needsCode ? 'Enter a 2FA code.' : 'Enter a response.');
      return;
    }
    reply(needsCode ? 'code' : 'response', value);
  };

  const title = needsCode
    ? (initial ? 'Enter a 2FA code' : 'Enter a new 2FA code')
    : 'VPN verification request';

  return (
    <dialog
      ref={dialog}
      aria-labelledby="vpn-authentication-title"
      aria-describedby={request.message ? 'vpn-authentication-message' : undefined}
      onCancel={(event) => {
        event.preventDefault();
        reply('cancel');
      }}
      className="fixed inset-0 m-auto max-h-[90vh] w-11/12 max-w-md overflow-auto rounded-lg border bg-background p-6 text-foreground shadow-lg backdrop:bg-black/50"
    >
      <h2 id="vpn-authentication-title" className="pr-8 text-lg font-semibold">{title}</h2>
      {request.message && (
        <p id="vpn-authentication-message" className="mt-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">
          {request.message}
        </p>
      )}

      <form onSubmit={submit} className="mt-4 space-y-4">
        <div className="space-y-2">
          <Label htmlFor="vpn-authentication-answer">
            {needsCode ? '2FA code' : 'Verification response'}
          </Label>
          <Input
            ref={field}
            id="vpn-authentication-answer"
            type={needsCode ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            required
          />
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => reply('cancel')}>
            Cancel
          </Button>
          {ambiguous && request.hasCode && (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => reply('code')}>
              Send 2FA code
            </Button>
          )}
          {ambiguous && !request.hasCode && (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => {
              field.current.value = '';
              setError('');
              setEnterCode(!enterCode);
            }}>
              {enterCode ? 'Answer separately' : 'Enter a new 2FA code'}
            </Button>
          )}
          <Button type="submit" disabled={busy}>
            {initial ? 'Connect' : (needsCode ? 'Send 2FA code' : 'Send response')}
          </Button>
        </div>
      </form>

      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Close"
        className="absolute right-3 top-3"
        disabled={busy}
        onClick={() => reply('cancel')}
      >
        <X aria-hidden="true" className="h-4 w-4" />
      </Button>
    </dialog>
  );
}
