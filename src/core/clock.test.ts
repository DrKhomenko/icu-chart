import { afterEach, describe, expect, it, vi } from 'vitest';
import { clockNowMs, clockOffsetMs, onClockChange, resetClockOffsetForTest, syncClockFromHeader } from './clock';

describe('server clock offset', () => {
  afterEach(() => {
    resetClockOffsetForTest(0);
    vi.restoreAllMocks();
  });

  it('игнорирует расхождение меньше 30 секунд', () => {
    const local = Date.parse('2026-12-22T14:00:00.000Z');
    const changed = syncClockFromHeader('Tue, 22 Dec 2026 14:00:15 GMT', local);
    expect(changed).toBe(false);
    expect(clockOffsetMs()).toBe(0);
  });

  it('вычисляет поправку при сдвинутой дате на ПК и уведомляет подписчиков', () => {
    const listener = vi.fn();
    const off = onClockChange(listener);
    const localPast = Date.parse('2024-05-01T10:00:00.000Z');
    const serverNow = 'Tue, 22 Dec 2026 14:00:00 GMT';
    const expectedOffset = Date.parse(serverNow) - localPast;

    expect(syncClockFromHeader(serverNow, localPast)).toBe(true);
    expect(clockOffsetMs()).toBe(expectedOffset);
    expect(listener).toHaveBeenCalledTimes(1);

    vi.spyOn(Date, 'now').mockReturnValue(localPast + 5000);
    expect(clockNowMs()).toBe(Date.parse(serverNow) + 5000);
    off();
  });

  it('сбрасывает поправку в 0, когда часы ПК снова совпадают с сервером', () => {
    const localPast = Date.parse('2025-01-01T00:00:00.000Z');
    const serverNow = 'Tue, 22 Dec 2026 14:00:00 GMT';
    syncClockFromHeader(serverNow, localPast);
    expect(clockOffsetMs()).not.toBe(0);

    expect(syncClockFromHeader(serverNow, Date.parse(serverNow) - 1000)).toBe(true);
    expect(clockOffsetMs()).toBe(0);
  });
});
