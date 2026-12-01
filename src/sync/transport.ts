import { icuClient, icuRefresh, icuSignIn, type Session, type SyncClient } from './client';
import { DEFAULT_ICU_URL } from './core';

/** Связь с сервером клиники. Движок синхронизации (engine) о транспорте ничего не знает: ему нужны только push и pull. */
export interface Transport {
  signIn(url: string, email: string, password: string): Promise<Session>;
  refresh(url: string, refreshToken: string): Promise<Session>;
  client(url: string, accessToken: string): SyncClient;
  defaults: { url: string };
}
export const transport: Transport = {
  signIn: (url, email, pw) => icuSignIn(url, email, pw),
  refresh: (url, rt) => icuRefresh(url, rt),
  client: (url, token) => icuClient(url, token),
  defaults: { url: DEFAULT_ICU_URL },
};
