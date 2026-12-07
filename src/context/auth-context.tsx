import * as AppleAuthentication from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

import { useLocale } from '@/context/locale-context';
import { LOCAL_MODE, LOCAL_USER } from '@/lib/config';
import { api, ApiError, setAuthToken, setOnUnauthorized } from '@/lib/api';
import { offerLegacyImport } from '@/lib/legacy-import';
import { clearListCache } from '@/lib/list-cache';
import { clearWriteQueues, writeQueue } from '@/lib/write-queue';
import { clearToken, getToken, setToken } from '@/lib/token-storage';
import { clearCachedUser, readCachedUser, writeCachedUser } from '@/lib/user-cache';

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** `free`: on the server's whitelist, so Pro is unlocked without a subscription. */
type User = { id: string; email: string; free?: boolean };
type AuthResponse = { token: string; user: User };

type AuthContextValue = {
  user: User | null;
  isLoading: boolean;
  register: (email: string, password: string) => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  /** Shows Apple's sign-in sheet, then signs in or creates the account. Throws 'APPLE_CANCELED' if dismissed. */
  loginWithApple: () => Promise<void>;
  logout: () => Promise<void>;
  /**
   * Permanently deletes the account and all its data on the server, then signs out. An Apple account
   * first asks for Apple's sign-in sheet again; throws 'APPLE_CANCELED' if it is dismissed. An email
   * account is confirmed with its `password`: without one this throws 'PASSWORD_REQUIRED' so the
   * caller can ask for it and call again (a wrong one throws an ApiError 'WRONG_PASSWORD').
   */
  deleteAccount: (password?: string) => Promise<void>;
  /** Local mode: data lives on this device, there are no accounts. */
  isLocal: boolean;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

function ServerAuthProvider({ children }: { children: ReactNode }) {
  const { t } = useLocale();
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // `keepQueue`: the session expired rather than the user leaving. Changes not sent yet stay on the
  // device (stored per user) and go out once the same account signs in again.
  const clearSession = useCallback(async ({ keepQueue = false }: { keepQueue?: boolean } = {}) => {
    setAuthToken(null);
    setUser(null);
    await Promise.all([clearToken(), clearListCache(), keepQueue ? null : clearWriteQueues(), clearCachedUser()]);
  }, []);

  useEffect(() => {
    // Any request rejected for an invalid/expired session signs the user out.
    setOnUnauthorized(() => {
      clearSession({ keepQueue: true }).catch(() => {});
    });
    return () => setOnUnauthorized(null);
  }, [clearSession]);

  useEffect(() => {
    (async () => {
      try {
        const token = await getToken();
        if (!token) return;
        setAuthToken(token);
        try {
          const { user: me } = await api<{ user: User }>('/auth/me');
          setUser(me);
          await writeCachedUser(me);
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) {
            // The token is dead: forget it.
            await clearSession({ keepQueue: true });
          } else {
            // Server unreachable (or failing): open with the account this device last signed in
            // to, so the cached lists show offline. A dead token is caught by the first request
            // that reaches the server (onUnauthorized). Without a cached user, fall back to login.
            const cached = await readCachedUser();
            if (cached) setUser(cached);
            else setAuthToken(null);
          }
        }
      } finally {
        setIsLoading(false);
      }
    })();
  }, [clearSession]);

  const startSession = useCallback(
    async ({ token, user: next }: AuthResponse) => {
      await setToken(token);
      setAuthToken(token);
      // Before setUser: the data hooks fetch as soon as the user is set, and
      // must see what the import added (R6.1).
      await offerLegacyImport(t);
      await writeCachedUser(next);
      setUser(next);
    },
    [t],
  );

  const register = useCallback(
    async (rawEmail: string, password: string) => {
      const email = normalizeEmail(rawEmail);
      if (!email || !password) throw new Error('ENTER_EMAIL_PASSWORD');
      if (!EMAIL_PATTERN.test(email)) throw new Error('INVALID_EMAIL');
      if (password.length < MIN_PASSWORD_LENGTH) throw new Error('PASSWORD_TOO_SHORT');
      if (password.length > MAX_PASSWORD_LENGTH) throw new Error('PASSWORD_TOO_LONG');

      await startSession(await api<AuthResponse>('/auth/register', { method: 'POST', body: { email, password } }));
    },
    [startSession],
  );

  const login = useCallback(
    async (rawEmail: string, password: string) => {
      const email = normalizeEmail(rawEmail);
      if (!email || !password) throw new Error('ENTER_EMAIL_PASSWORD');

      await startSession(await api<AuthResponse>('/auth/login', { method: 'POST', body: { email, password } }));
    },
    [startSession],
  );

  const loginWithApple = useCallback(async () => {
    // Apple puts the SHA-256 of this nonce in the token; the server checks it, so a stolen token can't be replayed.
    const rawNonce = Crypto.randomUUID();
    const hashedNonce = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, rawNonce);
    let identityToken: string | null;
    try {
      ({ identityToken } = await AppleAuthentication.signInAsync({
        // Makes Apple's sheet offer "Share My Email" / "Hide My Email"; the choice comes back in the token.
        requestedScopes: [AppleAuthentication.AppleAuthenticationScope.EMAIL],
        nonce: hashedNonce,
      }));
    } catch (e) {
      if ((e as { code?: string }).code === 'ERR_REQUEST_CANCELED') throw new Error('APPLE_CANCELED');
      throw new Error('APPLE_FAILED');
    }
    if (!identityToken) throw new Error('APPLE_FAILED');

    await startSession(await api<AuthResponse>('/auth/apple', { method: 'POST', body: { identityToken, nonce: rawNonce } }));
  }, [startSession]);

  const logout = useCallback(async () => {
    // Last chance to send changes made offline: signing out drops whatever is still waiting.
    if (user) await writeQueue.flush(user.id).catch(() => {});
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      // Server unreachable or session already gone: still sign out locally.
    }
    await clearSession();
  }, [clearSession, user]);

  const deleteAccount = useCallback(async (password?: string) => {
    // Unlike logout, a failure must surface: the account still exists.
    try {
      await api('/auth/account', { method: 'DELETE', body: password === undefined ? undefined : { password } });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'PASSWORD_REQUIRED') throw new Error('PASSWORD_REQUIRED');
      if (!(e instanceof ApiError) || e.code !== 'APPLE_REAUTH_REQUIRED') throw e;
      // An Apple account: Apple must release it too, which takes a fresh sign-in with Apple (guideline 5.1.1(v)).
      let authorizationCode: string | null;
      try {
        ({ authorizationCode } = await AppleAuthentication.signInAsync({}));
      } catch (appleError) {
        if ((appleError as { code?: string }).code === 'ERR_REQUEST_CANCELED') throw new Error('APPLE_CANCELED');
        throw new Error('APPLE_FAILED');
      }
      if (!authorizationCode) throw new Error('APPLE_FAILED');
      await api('/auth/account', { method: 'DELETE', body: { authorizationCode } });
    }
    await clearSession();
  }, [clearSession]);

  return (
    <AuthContext.Provider value={{ user, isLoading, register, login, loginWithApple, logout, deleteAccount, isLocal: false }}>
      {children}
    </AuthContext.Provider>
  );
}

const LOCAL_VALUE: AuthContextValue = {
  user: LOCAL_USER,
  isLoading: false,
  register: async () => {},
  login: async () => {},
  loginWithApple: async () => {},
  logout: async () => {},
  deleteAccount: async () => {},
  isLocal: true,
};

export function AuthProvider({ children }: { children: ReactNode }) {
  // LOCAL_MODE is a build-time constant, so the same provider renders every time.
  if (LOCAL_MODE) return <AuthContext.Provider value={LOCAL_VALUE}>{children}</AuthContext.Provider>;
  return <ServerAuthProvider>{children}</ServerAuthProvider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
}
