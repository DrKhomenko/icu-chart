import { describe, it, expect } from 'vitest';
import 'fake-indexeddb/auto';
import type { Rec } from './backup';
import { db, applyReference, refList, seedApprovedReference } from '../db/db';
import { exportReference, parseReference, type Drug } from './reference';
import { APPROVED_FILE } from './approved';
import { buildBackup, parseBackup } from './backup';
import { fromRemote, toRemote } from '../sync/core';
import { INITIALS_REQUIRED, addedByCaption, initialsOk, stampNewDrugs } from './drugAdded';

const parseDrugs = (drugs: unknown[]): Drug[] => {
  const r = parseReference(JSON.stringify({ format: 'icu-reference', formatVersion: 1, drugs }));
  if (!r.ok || !r.data?.drugs) throw new Error(r.errors.join('; '));
  return r.data.drugs;
};

describe('инициалы при добавлении препарата в справочник ОРИТ', () => {
  it('пустые инициалы и одни пробелы не годятся', () => {
    expect(initialsOk('')).toBe(false);
    expect(initialsOk('   ')).toBe(false);
    expect(initialsOk(' АК ')).toBe(true);
    expect(INITIALS_REQUIRED).toMatch(/инициалы/);
  });

  it('новый препарат получает инициалы и время; старые записи не трогаются', () => {
    const prev = [{ name: 'Старый' }];
    const next = parseDrugs([{ name: 'Старый', concentration: '10' }, { name: 'Новый', concentration: '5' }]);
    const at = new Date(Date.UTC(2026, 11, 10, 15, 0) - 3 * 3600000).toISOString();
    const st = stampNewDrugs(next, prev, new Map([['новый', ' АК ']]), at);
    expect(st.missing).toEqual([]);
    const old = st.drugs.find(d => d.name === 'Старый')!;
    const nw = st.drugs.find(d => d.name === 'Новый')!;
    expect('addedBy' in old).toBe(false);
    expect(nw.addedBy).toBe('АК');
    expect(nw.addedAt).toBe(at);
    expect(nw.concentration).toBe('5');
  });

  it('новый препарат без инициалов (или с пробелами) — в списке missing, ничего не помечено', () => {
    const next = parseDrugs([{ name: 'Новый' }]);
    for (const by of ['', '   ']) {
      const st = stampNewDrugs(next, [], new Map([['новый', by]]), new Date().toISOString());
      expect(st.missing).toEqual(['Новый']);
      expect('addedBy' in st.drugs[0]).toBe(false);
    }
  });

  it('импорт файла: новые из файла не помечаются, если их не добавляли в редакторе', () => {
    const next = parseDrugs([{ name: 'Из файла' }]);
    const st = stampNewDrugs(next, [], new Map(), new Date().toISOString());
    expect('addedBy' in st.drugs[0]).toBe(false);
  });

  it('разбор справочника сохраняет addedBy/addedAt, а без них не дописывает', () => {
    const at = new Date(Date.UTC(2026, 11, 10) - 3 * 3600000).toISOString();
    const [a, b] = parseDrugs([{ name: 'А', addedBy: 'ИП', addedAt: at }, { name: 'Б' }]);
    expect(a.addedBy).toBe('ИП'); expect(a.addedAt).toBe(at);
    expect('addedBy' in b).toBe(false); expect('addedAt' in b).toBe(false);
  });

  it('сохранение через редактор: поля лежат в версии списка, экспорт справочника их содержит', async () => {
    await db.refSets.clear();
    const at = new Date(Date.UTC(2026, 11, 10, 15, 0) - 3 * 3600000).toISOString();
    const drugs = stampNewDrugs(parseDrugs([{ name: 'Новый' }]), [], new Map([['новый', 'АК']]), at).drugs;
    await applyReference({ drugs }, 'АК');
    const stored = await refList('drugs');
    expect(stored[0].addedBy).toBe('АК'); expect(stored[0].addedAt).toBe(at);
    // повторное сохранение без изменений (как «Сохранить» в редакторе) — поля на месте
    const again = parseDrugs(JSON.parse(JSON.stringify(stored)));
    await applyReference({ drugs: again }, 'ИП');
    expect((await refList('drugs'))[0].addedBy).toBe('АК');
    const exp = JSON.parse(exportReference({ norms: (await import('./norms')).emptyNorms(), drugs: stored, routes: [], frequencies: [], staff: [], mucosa: [], stool: [], vomit: [], mental: [] }, null, at));
    expect(exp.drugs[0].addedBy).toBe('АК');
  });

  it('резервная копия и синхронизация переносят addedBy/addedAt', async () => {
    await db.refSets.clear();
    const at = new Date(Date.UTC(2026, 11, 10, 15, 0) - 3 * 3600000).toISOString();
    await applyReference({ drugs: stampNewDrugs(parseDrugs([{ name: 'Новый' }]), [], new Map([['новый', 'АК']]), at).drugs }, 'АК');
    const sets = await db.refSets.toArray();
    const bk = parseBackup(JSON.stringify(buildBackup({ refSets: sets as unknown as Rec[] }, { exportedAt: at, deviceId: 'd', includePhotos: false })));
    expect(bk.ok).toBe(true);
    if (bk.ok) expect((bk.file.tables.refSets![0].items as Drug[])[0].addedBy).toBe('АК');
    const remote = JSON.parse(JSON.stringify(toRemote('refSets', sets[0] as never)));
    const back = fromRemote(remote) as unknown as { items: Drug[] };
    expect(back.items[0].addedBy).toBe('АК'); expect(back.items[0].addedAt).toBe(at);
  });

  it('утверждённый справочник: ни одной записи с addedBy', async () => {
    await db.refSets.clear(); await db.normSets.clear();
    await seedApprovedReference();
    const stored = await refList('drugs');
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.some(d => 'addedBy' in d || 'addedAt' in d)).toBe(false);
    expect(APPROVED_FILE).toBeTruthy();
  });

  it('подпись «добавил АБ · 10.12.2026»; у старых записей подписи нет', () => {
    const at = new Date(Date.UTC(2026, 11, 10, 14, 30) - 3 * 3600000).toISOString();
    expect(addedByCaption({ addedBy: 'АБ', addedAt: at })).toBe('добавил АБ · 10.12.2026');
    expect(addedByCaption({})).toBe('');
    expect(addedByCaption({ addedBy: ' ' , addedAt: at })).toBe('');
  });
});
