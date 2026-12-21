import { useState } from 'react';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { Label } from './components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './components/ui/card';
import { ShieldAlert } from 'lucide-react';

function PasswordPrompt() {
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);

  const handleSubmit = (e) => {
    e.preventDefault();
    window.submitAdministratorPassword(password, remember);
    setPassword('');
  };

  const handleCancel = () => window.submitAdministratorPassword(null, false);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-3">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border-2 border-foreground">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <CardTitle className="text-center">Administrator password</CardTitle>
          <CardDescription className="text-center">
            Enter your Mac login password to set up VPN routing.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input
                type="password"
                id="password"
                placeholder="Enter your password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="off"
                required
                onKeyDown={e => { if (e.key === 'Escape') handleCancel(); }}
                autoFocus
              />
            </div>
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                checked={remember} onChange={e => setRemember(e.target.checked)} />
              <span>
                Remember for this session
                <span className="mt-1 block text-xs leading-4 text-muted-foreground">
                  For VPN connections only. Cleared when you lock your Mac, put it to sleep or quit the app.
                </span>
              </span>
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={handleCancel}>
                Cancel
              </Button>
              <Button type="submit">
                OK
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

export default PasswordPrompt;
