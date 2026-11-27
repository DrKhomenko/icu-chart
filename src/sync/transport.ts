import { httpClient, icuClient, icuRefresh, icuSignIn, refreshSession, signIn, type Session, type SyncClient } from './client';
import { DEFAULT_ANON_KEY, DEFAULT_ICU_URL, DEFAULT_SUPABASE_URL, type Provider } from './core';

/** Способ связи с сервером. Движок синхронизации (engine) о нём ничего не знает: ему нужны только push и pull. */
export interface Transport {
  signIn(url: string, anonKey: string, email: string, password: string): Promise<Session>;
  refresh(url: string, anonKey: string, refreshToken: string): Promise<Session>;
  client(url: string, anonKey: string, accessToken: string): SyncClient;
  defaults: { url: string; anonKey: string };
}
export const transports: Record<Provider, Transport> = {
  icu: {
    signIn: (url, _k, email, pw) => icuSignIn(url, email, pw),
    refresh: (url, _k, rt) => icuRefresh(url, rt),
    client: (url, _k, token) => icuClient(url, token),
    defaults: { url: DEFAULT_ICU_URL, anonKey: '' },
  },
  supabase: {
    signIn: (url, key, email, pw) => signIn(url, key, email, pw),
    refresh: (url, key, rt) => refreshSession(url, key, rt),
    client: (url, key, token) => httpClient(url, key, token),
    defaults: { url: DEFAULT_SUPABASE_URL, anonKey: DEFAULT_ANON_KEY },
  },
};
