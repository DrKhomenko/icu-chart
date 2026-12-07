// Встроенное распознавание речи браузера (Safari: webkitSpeechRecognition). Никаких внешних сервисов от нас.
/* eslint-disable @typescript-eslint/no-explicit-any */
export function speechAvailable(): boolean {
  const w = window as any; return !!(w.SpeechRecognition || w.webkitSpeechRecognition);
}
export interface SpeechHandle { stop: () => void }
export interface SpeechCallbacks { onText: (finalText: string, interim: string) => void; onEnd: () => void; onError: (msg: string) => void }
const ERR: Record<string, string> = {
  'not-allowed': 'Нет доступа к микрофону или диктовке. Разрешите микрофон для сайта (Настройки → Safari) и включите «Диктовку» в настройках клавиатуры.',
  'service-not-allowed': 'Диктовка выключена. Включите «Диктовку» в настройках клавиатуры iPad или диктуйте в поле текста.',
  'no-speech': 'Речь не слышно. Поднесите планшет ближе и повторите.',
  'audio-capture': 'Микрофон недоступен.',
  network: 'Распознаванию нужна связь. Можно диктовать в поле текста клавиатурой.',
  aborted: '',
};
export function startSpeech(cb: SpeechCallbacks): SpeechHandle | null {
  const w = window as any; const SR = w.SpeechRecognition || w.webkitSpeechRecognition; if (!SR) return null;
  const r = new SR(); r.lang = 'ru-RU'; r.interimResults = true; r.continuous = true; r.maxAlternatives = 1;
  r.onresult = (e: any) => {
    let fin = '', interim = '';
    for (let i = 0; i < e.results.length; i++) { const res = e.results[i]; const tx = res[0]?.transcript ?? ''; if (res.isFinal) fin += tx + ' '; else interim += tx; }
    cb.onText(fin.trim(), interim.trim());
  };
  r.onerror = (e: any) => { const m = ERR[e?.error as string]; cb.onError(m === undefined ? `Ошибка распознавания (${e?.error ?? '?'}).` : m); };
  r.onend = () => cb.onEnd();
  try { r.start(); } catch { cb.onError('Не удалось запустить распознавание. Диктуйте в поле текста.'); return null; }
  return { stop: () => { try { r.stop(); } catch { /* уже остановлено */ } } };
}
