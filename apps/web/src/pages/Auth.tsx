import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api.js';
import { Button } from '../ui/button.js';
import { Card } from '../ui/card.js';
import { Field } from '../ui/field.js';
import { Notice } from '../ui/notice.js';

type Mode = 'login' | 'register' | 'forgot' | 'reset';
type Feedback = { text: string; error: boolean; unverified?: boolean };
const message = (error: unknown) => error instanceof Error ? error.message : 'Request failed.';

export function Auth({ onLogin }: { onLogin: () => void }) {
  const [mode, setMode] = useState<Mode>(new URLSearchParams(location.search).has('token') ? 'reset' : 'login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  function switchMode(next: Mode) {
    setMode(next);
    setFeedback(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFeedback(null);
    try {
      if (mode === 'login') {
        await api.auth('sign-in/email', { email, password });
        setPassword('');
        onLogin();
      } else if (mode === 'register') {
        await api.auth('sign-up/email', { name, email, password });
        setPassword('');
        setFeedback({ text: 'Check your email to verify your account before signing in.', error: false });
      } else if (mode === 'forgot') {
        await api.auth('request-password-reset', { email, redirectTo: `${location.origin}/reset` });
        setFeedback({ text: 'If the account exists, a reset email will be sent.', error: false });
      } else {
        await api.auth('reset-password', { token: new URLSearchParams(location.search).get('token'), newPassword: password });
        setPassword('');
        history.replaceState(null, '', '/');
        setMode('login');
        setFeedback({ text: 'Password reset. Sign in again.', error: false });
        onLogin();
      }
    } catch (error) {
      const unverified = mode === 'login' && error instanceof ApiError && error.status === 403 && error.code === 'EMAIL_NOT_VERIFIED';
      setFeedback({ text: unverified ? 'Verify your email before signing in.' : message(error), error: true, unverified });
    }
  }

  async function google() {
    try {
      const result = await api.auth<{ url: string }>('sign-in/social', { provider: 'google', callbackURL: location.origin });
      location.assign(result.url);
    } catch (error) {
      setFeedback({ text: message(error), error: true });
    }
  }

  async function resend() {
    if (!email) {
      setFeedback({ text: 'Enter your email first.', error: true });
      return;
    }
    try {
      await api.auth('send-verification-email', { email, callbackURL: location.origin });
      setFeedback({ text: 'If the account needs verification, an email will be sent.', error: false });
    } catch (error) {
      setFeedback({ text: message(error), error: true });
    }
  }

  const heading = mode === 'login' ? 'Sign in' : mode === 'register' ? 'Create account' : mode === 'forgot' ? 'Reset password' : 'Choose a new password';
  const description = mode === 'login' ? 'Sign in to manage your credits, keys and API usage.' : mode === 'register' ? 'Create an account to start using the API.' : 'Recover access to your account.';

  return (
    <main className="grid min-h-dvh place-items-center bg-background p-4">
      <Card className="w-full max-w-md space-y-4 p-6">
        <p className="text-sm font-bold">Kips AI</p>
        <div>
          <h1 className="text-xl font-bold">{heading}</h1>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        <form onSubmit={submit} className="space-y-3">
          {mode === 'register' && <Field label="Name" required value={name} onChange={event => setName(event.target.value)} autoComplete="name" />}
          {mode !== 'reset' && <Field label="Email" required type="email" value={email} onChange={event => setEmail(event.target.value)} autoComplete="email" />}
          {mode !== 'forgot' && <Field label="Password" required type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />}
          <Button type="submit" className="w-full">{mode === 'login' ? 'Sign in' : mode === 'register' ? 'Create account' : 'Reset password'}</Button>
        </form>
        {mode === 'login' && <Button type="button" variant="outline" className="w-full" onClick={google}>Sign in with Google</Button>}
        {feedback && (
          <Notice variant={feedback.error ? 'error' : 'info'} className="text-sm">
            {feedback.text}
            {feedback.unverified && <Button type="button" variant="link" className="h-auto p-0 text-inherit" onClick={resend}>Resend verification email</Button>}
          </Notice>
        )}
        <nav aria-label="Account options" className="flex flex-wrap gap-x-3 border-t pt-3">
          {mode !== 'login' && <Button type="button" variant="link" className="h-auto p-0 text-foreground" onClick={() => switchMode('login')}>Sign in</Button>}
          {mode !== 'register' && <Button type="button" variant="link" className="h-auto p-0 text-foreground" onClick={() => switchMode('register')}>Create account</Button>}
          {mode !== 'forgot' && <Button type="button" variant="link" className="h-auto p-0 text-foreground" onClick={() => switchMode('forgot')}>Forgot password</Button>}
        </nav>
      </Card>
    </main>
  );
}
