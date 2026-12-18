'use client';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, setAccessToken, tryRefresh } from './api';

export type Role = 'TRAVELER' | 'PROPERTY_MANAGER' | 'SUPPORT_AGENT' | 'ADMIN';
export type User = { id: string; email: string; fullName: string; phone: string | null; role: Role };
type Ctx = {
  user: User | null;
  ready: boolean;
  login: (email: string, password: string) => Promise<User>;
  register: (body: { email: string; password: string; fullName: string }) => Promise<User>;
  logout: () => Promise<void>;
  setUser: (u: User) => void;
};
const AuthCtx = createContext<Ctx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const qc = useQueryClient();

  useEffect(() => {
    tryRefresh()
      .then(async (ok) => ok && setUser(await api<User>('/api/auth/me')))
      .finally(() => setReady(true));
  }, []);

  const start = useCallback(
    (s: { accessToken: string; user: User }) => {
      setAccessToken(s.accessToken);
      setUser(s.user);
      qc.clear();
      return s.user;
    },
    [qc],
  );

  const value: Ctx = {
    user,
    ready,
    setUser,
    login: async (email, password) => start(await api('/api/auth/login', { body: { email, password } })),
    register: async (body) => start(await api('/api/auth/register', { body })),
    logout: async () => {
      await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
      setAccessToken(null);
      setUser(null);
      qc.clear();
    },
  };
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth() {
  const c = useContext(AuthCtx);
  if (!c) throw new Error('useAuth outside AuthProvider');
  return c;
}
