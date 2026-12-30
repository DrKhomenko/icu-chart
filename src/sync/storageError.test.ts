import { describe, expect, it } from 'vitest';
import Dexie from 'dexie';
import { describeSyncError, explainSyncError, isStorageError, STORAGE_ERROR, SyncStepError } from './core';

describe('ошибки места на диске', () => {
  it('распознаёт квоту и переполненный диск, в том числе вложенные ошибки', () => {
    const quota = new DOMException('Encountered full disk while opening backing store for indexedDB.open', 'QuotaExceededError');
    const closed = new Dexie.DatabaseClosedError(quota as unknown as string);
    const errors: unknown[] = [
      quota,
      { name: 'QuotaExceededError', message: '' },
      closed,
      Object.assign(new Error('closed'), { name: 'DatabaseClosedError', inner: { name: 'QuotaExceededError' } }),
      new SyncStepError('unknown', new Error('outer', { cause: quota })),
      'DatabaseClosedError: QuotaExceededError Encountered full disk while opening backing store for indexedDB.open',
      'Encountered FULL DISK',
      new Error('The quota has been exceeded.'),
    ];
    for (const e of errors) {
      expect(isStorageError(e), String(e)).toBe(true);
      expect(explainSyncError(e, { online: false }).message).toBe(STORAGE_ERROR);
      expect(explainSyncError(e, { online: false }).network).toBe(false);
    }
    expect(STORAGE_ERROR).toBe('На диске компьютера нет места. Данные на этом устройстве целы, но не сохраняются и не отправляются. Освободите место на диске C и перезапустите браузер. Не очищайте данные сайта — пропадут неотправленные записи.');
    const text = describeSyncError(closed);
    expect(text.split(STORAGE_ERROR)).toHaveLength(2);
  });

  it('не считает ошибкой диска другие сбои и зацикленные ошибки', () => {
    const cyclic: { name: string; message: string; cause?: unknown } = { name: 'Error', message: 'boom' };
    cyclic.cause = cyclic;
    for (const e of [null, undefined, new Error('boom'), new TypeError('Failed to fetch'), new Dexie.DatabaseClosedError(), { code: 22 }, cyclic]) {
      expect(isStorageError(e)).toBe(false);
    }
  });
});
