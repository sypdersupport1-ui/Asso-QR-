'use client';

import { ApiClient } from '@asso/api-client';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { getStaffApiBaseUrl, isLocalMockMode } from '../../lib/customer-api';
import {
  isSupabaseAuthConfigured,
  sanitizePostLoginRedirect,
  signInWithSupabaseAndExtractToken,
} from '../../lib/supabase-browser-auth';

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = sanitizePostLoginRedirect(searchParams.get('next'));
  const expiredReason = searchParams.get('reason') === 'expired';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const authConfigured = isSupabaseAuthConfigured();
  const mockMode = isLocalMockMode();

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    if (!email.trim() || !password) {
      setError('Please enter your work email and password.');
      return;
    }

    setSubmitting(true);
    let clearLocalClientSession: (() => Promise<void>) | null = null;
    try {
      const result = await signInWithSupabaseAndExtractToken(email, password);
      clearLocalClientSession = result.clearLocalClientSession;

      const apiClient = new ApiClient(getStaffApiBaseUrl());
      await apiClient.createStaffSession(result.accessToken);

      // Immediately clear the ephemeral Supabase in-memory session after cookie exchange
      await result.clearLocalClientSession();
      clearLocalClientSession = null;

      setPassword('');
      router.replace(nextPath);
    } catch (err: unknown) {
      if (clearLocalClientSession) {
        await clearLocalClientSession();
      }
      setError(err instanceof Error ? err.message : 'Unable to sign in. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#0F172A',
        padding: '24px',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '420px',
          backgroundColor: '#FFFFFF',
          borderRadius: '12px',
          padding: '32px',
          boxShadow: '0 20px 40px rgba(0,0,0,0.3)',
        }}
      >
        <div style={{ marginBottom: '24px' }}>
          <div style={{ fontSize: '20px', fontWeight: 700, color: '#0F172A' }}>ASSO QR Order</div>
          <p style={{ margin: '6px 0 0', fontSize: '14px', color: '#475569' }}>
            Sign in to access Staff Operations and Administration.
          </p>
        </div>

        {expiredReason && (
          <div
            role="status"
            style={{
              backgroundColor: '#FEF3C7',
              border: '1px solid #F59E0B',
              color: '#92400E',
              padding: '10px 12px',
              borderRadius: '6px',
              fontSize: '13px',
              marginBottom: '16px',
            }}
          >
            Your session expired or was revoked. Please sign in again.
          </div>
        )}

        {!authConfigured && (
          <div
            role="alert"
            style={{
              backgroundColor: '#EFF6FF',
              border: '1px solid #93C5FD',
              color: '#1E40AF',
              padding: '10px 12px',
              borderRadius: '6px',
              fontSize: '13px',
              marginBottom: '16px',
              lineHeight: 1.45,
            }}
          >
            Dedicated Supabase Auth environment is not configured yet. Configure{' '}
            <code>NEXT_PUBLIC_SUPABASE_URL</code> and <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code>{' '}
            to enable live staff login.
          </div>
        )}

        {mockMode && (
          <div
            style={{
              backgroundColor: '#FEF9C3',
              border: '1px solid #EAB308',
              color: '#854D0E',
              padding: '10px 12px',
              borderRadius: '6px',
              fontSize: '12px',
              marginBottom: '16px',
            }}
          >
            Development-only mock mode is enabled (<code>NEXT_PUBLIC_MOCK_API=true</code>). This is
            disabled in production builds.
          </div>
        )}

        {error && (
          <div
            role="alert"
            style={{
              backgroundColor: '#FEF2F2',
              border: '1px solid #FCA5A5',
              color: '#991B1B',
              padding: '10px 12px',
              borderRadius: '6px',
              fontSize: '13px',
              marginBottom: '16px',
            }}
          >
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} autoComplete="off">
          <div style={{ marginBottom: '16px' }}>
            <label
              htmlFor="staff-email"
              style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#1E293B', marginBottom: '6px' }}
            >
              Work Email
            </label>
            <input
              id="staff-email"
              name="email"
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={submitting || !authConfigured}
              style={{
                width: '100%',
                padding: '10px 12px',
                borderRadius: '6px',
                border: '1px solid #CBD5E1',
                fontSize: '14px',
                boxSizing: 'border-box',
              }}
            />
          </div>

          <div style={{ marginBottom: '20px' }}>
            <label
              htmlFor="staff-password"
              style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#1E293B', marginBottom: '6px' }}
            >
              Password
            </label>
            <input
              id="staff-password"
              name="password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting || !authConfigured}
              style={{
                width: '100%',
                padding: '10px 12px',
                borderRadius: '6px',
                border: '1px solid #CBD5E1',
                fontSize: '14px',
                boxSizing: 'border-box',
              }}
            />
          </div>

          <button
            type="submit"
            disabled={submitting || !authConfigured}
            style={{
              width: '100%',
              padding: '11px 16px',
              borderRadius: '6px',
              border: 'none',
              backgroundColor: submitting || !authConfigured ? '#94A3B8' : '#2563EB',
              color: '#FFFFFF',
              fontSize: '14px',
              fontWeight: 600,
              cursor: submitting || !authConfigured ? 'not-allowed' : 'pointer',
            }}
          >
            {submitting ? 'Signing in...' : 'Sign In'}
          </button>
        </form>

        <p style={{ margin: '18px 0 0', fontSize: '12px', color: '#64748B', lineHeight: 1.45 }}>
          Sessions are stored in an HttpOnly server-verified cookie (1-hour idle timeout, 12-hour
          maximum lifetime). No credentials are stored in browser storage.
        </p>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div style={{ padding: '48px', textAlign: 'center' }}>Loading sign-in...</div>}>
      <LoginForm />
    </Suspense>
  );
}
