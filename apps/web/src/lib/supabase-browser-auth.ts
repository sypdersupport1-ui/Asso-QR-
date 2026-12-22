/**
 * apps/web/src/lib/supabase-browser-auth.ts
 *
 * Browser-only Supabase Auth client (P0-03 Option A).
 *
 * SECURITY INVARIANTS:
 * - Used STRICTLY for credential sign-in (`signInWithPassword`) followed by immediate
 *   exchange with Fastify (`POST /staff/v1/auth/session`).
 * - `persistSession: false`, `autoRefreshToken: false`, `detectSessionInUrl: false`
 *   so zero auth tokens are written to localStorage, sessionStorage, or IndexedDB.
 * - Immediately calls `signOut({ scope: 'local' })` after token exchange so the SDK
 *   retains no long-lived in-memory session (never global signOut, which would revoke
 *   the server-tracked provider session).
 * - Never performs database table or RPC calls (AGENTS.md §2.1).
 * - Never uses service-role credentials.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export function isSupabaseAuthConfigured(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  return Boolean(url && anonKey && !url.includes('CHANGE_ME') && !anonKey.includes('CHANGE_ME'));
}

export function createEphemeralSupabaseAuthClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!url || !anonKey || url.includes('CHANGE_ME') || anonKey.includes('CHANGE_ME')) {
    throw new Error(
      'Supabase Auth is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY for a dedicated development Auth project.',
    );
  }

  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * Signs in via Supabase Auth, returns the short-lived access token strictly for immediate
 * Fastify session-cookie exchange, and clears the SDK's in-memory session immediately.
 */
export async function signInWithSupabaseAndExtractToken(
  email: string,
  password: string,
): Promise<{ accessToken: string; clearLocalClientSession: () => Promise<void> }> {
  const client = createEphemeralSupabaseAuthClient();
  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim(),
    password,
  });

  if (error || !data.session?.access_token) {
    throw new Error(error?.message || 'Invalid email or password.');
  }

  const accessToken = data.session.access_token;

  return {
    accessToken,
    clearLocalClientSession: async () => {
      try {
        await client.auth.signOut({ scope: 'local' });
      } catch {
        // Best-effort local memory clear only; never invoke global sign-out here.
      }
    },
  };
}

/**
 * Prevents open redirects by allowing only relative /staff or /admin paths.
 */
export function sanitizePostLoginRedirect(nextPath: string | null | undefined): string {
  if (!nextPath || typeof nextPath !== 'string') return '/staff/orders';
  const trimmed = nextPath.trim();
  if (!trimmed.startsWith('/')) return '/staff/orders';
  if (trimmed.startsWith('//')) return '/staff/orders';
  if (trimmed.startsWith('/staff') || trimmed.startsWith('/admin')) {
    return trimmed;
  }
  return '/staff/orders';
}
