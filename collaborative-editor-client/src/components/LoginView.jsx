import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import useAuth from '../auth/useAuth';
import BrandEmblem from './BrandEmblem';
import './LoginView.css';

export default function LoginView({ signInOnly = false }) {
  const { login, register, enterGuestMode } = useAuth();
  const navigate = useNavigate();
  const [mode, setMode] = useState('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [guestName, setGuestName] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');
    setIsSubmitting(true);
    try {
      if (mode === 'register') {
        await register(name, email, password);
      } else {
        await login(email, password);
      }
    } catch (requestError) {
      setError(requestError.message || 'Unable to sign in right now.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="login-page">
      <section className="login-brand">
        <BrandEmblem className="login-mark" alt="Collabspace" />
        <p className="login-kicker">One workspace, together</p>
        <h1>Ideas move better when they’re shared.</h1>
        <p className="login-description">
          Bring your files into a calm, collaborative space and work on them with your team in real time.
        </p>
        <div className="login-art" aria-hidden="true">
          <span className="login-art__sheet login-art__sheet--back" />
          <span className="login-art__sheet login-art__sheet--front" />
          <span className="login-art__glow" />
        </div>
      </section>

      <section className="login-panel" aria-labelledby="login-title">
        <div className="login-panel__heading">
          <div className="login-panel__brand">
            <BrandEmblem className="login-panel__emblem" />
            <p className="login-eyebrow">Welcome to Collabspace</p>
          </div>
          <h2 id="login-title">{mode === 'login' ? 'Sign in to your workspace' : 'Create your workspace account'}</h2>
          <p>{signInOnly ? 'Sign in to open this saved document.' : 'Use your account or continue as a guest to explore.'}</p>
        </div>

        <div className="login-tabs" role="tablist" aria-label="Authentication mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={mode === 'login' ? 'is-active' : ''}
            onClick={() => { setMode('login'); setError(''); }}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className={mode === 'register' ? 'is-active' : ''}
            onClick={() => { setMode('register'); setError(''); }}
          >
            Create account
          </button>
        </div>

        <form className="login-form" onSubmit={handleSubmit}>
          {mode === 'register' && (
            <label>
              Your name
              <input
                autoComplete="name"
                required
                maxLength={100}
                value={name}
                onChange={event => setName(event.target.value)}
                placeholder="Alex Morgan"
              />
            </label>
          )}
          <label>
            Email address
            <input
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              value={email}
              onChange={event => setEmail(event.target.value)}
              placeholder="you@example.com"
            />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required
              minLength={mode === 'register' ? 8 : 1}
              maxLength={256}
              value={password}
              onChange={event => setPassword(event.target.value)}
              placeholder={mode === 'register' ? 'At least 8 characters' : 'Enter your password'}
            />
          </label>
          {error && <p className="login-error" role="alert">{error}</p>}
          <button className="login-submit" type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>

        {!signInOnly && (
          <>
            <div className="login-separator"><span>or</span></div>
            <form
              className="guest-form"
              onSubmit={event => {
                event.preventDefault();
                enterGuestMode(guestName);
                navigate('/workspace', { replace: true });
              }}
            >
              <label htmlFor="guest-name">Try a local guest workspace</label>
              <div className="guest-form__row">
                <input
                  id="guest-name"
                  value={guestName}
                  onChange={event => setGuestName(event.target.value)}
                  maxLength={60}
                  placeholder="Choose a display name"
                />
                <button type="submit">Continue as guest</button>
              </div>
              <p>Guest uploads stay in this tab’s memory, are cleared on refresh, and aren’t sent to the server.</p>
            </form>
          </>
        )}
      </section>
    </main>
  );
}
