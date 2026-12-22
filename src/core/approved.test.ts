import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import approved from '../reference/approved-2026-12-22-v2.json';
import previousApproved from '../reference/approved-2026-11-26-b.json';
import { APPROVED_BY, APPROVED_LOG, APPROVED_ON, APPROVED_VERSION, parseApproved, approvedText } from './approved';
import { parseReference, previewImport } from './reference';
import { applyApprovedReference, applyReference, currentReference, db, isReferenceStoreEmpty, saveNorms, seedApprovedReference, setApprovedRefFlag, setApprovedRefFlagRaw } from '../db/db';
import { emptyNorms } from './norms';
import { comparePatients } from './severity';
import { DEFAULT_FREQS, freqSlots, tapHour } from './freq';
import { HOURS } from './day';

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

beforeEach(async () => {
  setApprovedRefFlag('');
  await db.normSets.clear();
  await db.refSets.clear();
  await db.edits.clear();
});

describe('утверждённый справочник', () => {
  it('встроенный файл побайтно совпадает с исходным утверждённым, парсер принимает без ошибок и предупреждений', async () => {
    // SHA-256 исходного файла /workspace/icu-ref/approved-2026-11-26-format-b.json; встроенная копия и approvedText() должны совпасть с ним побайтно.
    expect(await sha256(approvedText())).toBe('e071af79da6fc6433e34bc9d3c483c8d33d1663f5f5bd3259d9c1afc6fde573b');
    const r = parseReference(approvedText());
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(approved.norms.dog.approvedOn).toBe('2026-11-26');
    expect(approved.norms.cat.approvedOn).toBe('2026-11-26');
    expect(approved.norms.dog.limits.temp).toEqual({ min: '37.5', max: '39.2' });
    expect(approved.norms.cat.limits.temp).toEqual({ min: '38.1', max: '39.2' });
    expect(approved.norms.cat.limits.pulse).toEqual({ min: '150', max: '220' });
    expect(approved.drugs).toHaveLength(137);
    expect(approved.routes).toHaveLength(13);
    expect(approved.frequencies).toHaveLength(15);
    expect(approved.mucosa).toHaveLength(5);
    expect('staff' in approved).toBe(false);
    expect('stool' in approved).toBe(false);
    expect(approved.title).toContain('2026-12-22');
    const data = parseApproved();
    expect(data.drugs!.map(d => d.name)).toEqual(approved.drugs.map(d => d.name));
    expect(data.routes).toEqual(approved.routes);
    const prop = data.drugs!.find(d => d.name === 'Пропофол')!;
    const alfax = data.drugs!.find(d => d.name === 'Алфаксалон')!;
    expect(prop.bolusDogMin).toBe('1'); expect(prop.bolusDogMax).toBe('2');
    expect(prop.bolusCatMin).toBe('1'); expect(prop.bolusCatMax).toBe('2');
    expect(alfax.bolusDogMin).toBe('1'); expect(alfax.bolusDogMax).toBe('2');
    expect(alfax.bolusCatMin).toBe('1'); expect(alfax.bolusCatMax).toBe('2');
    // предыдущий файл на месте, для истории
    expect(previousApproved.drugs).toHaveLength(57);
    expect(previousApproved.title).toContain('2026-11-26');
  });

  it('на пустом устройстве записывается сразу, журнал содержит строку импорта, значения совпадают с файлом', async () => {
    expect(await isReferenceStoreEmpty()).toBe(true);
    expect(await seedApprovedReference()).toBe('seeded');
    expect(await isReferenceStoreEmpty()).toBe(false);
    const cur = await (await import('../db/db')).currentReference();
    const data = parseApproved();
    expect(cur.drugs.map(d => d.name)).toEqual(data.drugs!.map(d => d.name));
    expect(cur.routes).toEqual(data.routes);
    expect(cur.frequencies.map(f => f.label)).toEqual(data.frequencies!.map(f => f.label));
    expect(cur.mucosa.map(m => m.name)).toEqual(data.mucosa!.map(m => m.name));
    expect(cur.norms.dog.limits).toEqual(data.norms!.dog!.limits);
    expect(cur.norms.cat.limits.temp).toEqual({ min: '38.1', max: '39.2' });
    expect(cur.norms.dog.approvedOn).toBe('2026-11-26');
    expect(cur.staff).toEqual([]);
    expect(cur.stool).toEqual([]);
    const log = await db.edits.toArray();
    expect(log.some(l => l.newValue === APPROVED_LOG && l.authorInitials === APPROVED_BY)).toBe(true);
    expect(log.filter(l => l.entity === 'нормы').length).toBeGreaterThan(0);
    expect(await seedApprovedReference()).toBe('done'); // уже применён, повторно не пишем
    expect(await db.normSets.count()).toBe(1);
  });

  it('если справочники уже есть, ничего не затирает, пока не подтвердят', async () => {
    await saveNorms({ ...emptyNorms(), dog: { source: 'мои', approvedOn: '', limits: { temp: { min: '1', max: '2' }, pulse: { min: '', max: '' }, rr: { min: '', max: '' }, sys: { min: '', max: '' }, dia: { min: '', max: '' }, map: { min: '', max: '' } } } } as never, 'ИП');
    await applyReference({ staff: [{ fullName: 'Иванов', initials: 'ИИ', role: 'врач' }], stool: ['оформленный'] }, 'ИП');
    const before = await (await import('../db/db')).currentReference();
    expect(await seedApprovedReference()).toBe('offered');
    const after = await (await import('../db/db')).currentReference();
    expect(after.norms.dog.source).toBe('мои');
    expect(after.norms.dog.limits.temp).toEqual({ min: '1', max: '2' });
    expect(after.staff).toEqual([{ fullName: 'Иванов', initials: 'ИИ', role: 'врач' }]);
    expect(after.stool).toEqual(['оформленный']);
    expect(after.drugs).toEqual(before.drugs);

    const res = await applyApprovedReference();
    expect(res.changes).toBeGreaterThan(0);
    const cur = await (await import('../db/db')).currentReference();
    expect(cur.norms.cat.limits.pulse).toEqual({ min: '150', max: '220' });
    expect(cur.drugs).toHaveLength(137);
    expect(cur.staff).toEqual([{ fullName: 'Иванов', initials: 'ИИ', role: 'врач' }]); // файл сотрудников не содержит — не трогаем
    expect(cur.stool).toEqual(['оформленный']);
    expect(await seedApprovedReference()).toBe('done');
  });

  it('на устройстве с предыдущим утверждённым справочником предлагает обновление с предпросмотром изменённых препаратов, ничего не затирая до подтверждения', async () => {
    const prev = parseReference(JSON.stringify(previousApproved));
    expect(prev.ok).toBe(true);
    await applyReference(prev.data!, APPROVED_BY, 'предыдущий утверждённый');
    setApprovedRefFlagRaw('2026-11-26-b:applied'); // флаг прошлой версии
    const before = await currentReference();
    expect(before.drugs).toHaveLength(57);
    expect(await seedApprovedReference()).toBe('offered');
    const after = await currentReference();
    expect(after.drugs.map(d => [d.name, d.bolusDogMin ?? '', d.note ?? ''])).toEqual(before.drugs.map(d => [d.name, d.bolusDogMin ?? '', d.note ?? '']));
    const preview = previewImport(after, parseApproved());
    expect(preview.total).toBeGreaterThan(0);
    expect(preview.drugs).toBeTruthy();
    expect(preview.drugs!.changed.length).toBeGreaterThan(0);
    expect(preview.drugs!.added.length).toBeGreaterThan(70);
    // до подтверждения флаг новой версии не ставится
    expect(await seedApprovedReference()).toBe('offered');
    const res = await applyApprovedReference();
    expect(res.changes).toBeGreaterThan(0);
    const cur = await currentReference();
    expect(cur.drugs.find(d => d.name === 'Пропофол')?.bolusDogMin).toBe('1');
    expect(cur.drugs.find(d => d.name === 'Алфаксалон')?.bolusCatMax).toBe('2');
    expect(await seedApprovedReference()).toBe('done');
  });

  it('если справочник уже совпадает с v2 (пришёл по синхронизации), окно не всплывает и флаг ставится сам', async () => {
    await applyReference(parseApproved(), APPROVED_BY, 'синхронизировано с другого устройства');
    setApprovedRefFlag('');
    expect(await seedApprovedReference()).toBe('done');
  });

});

describe('сортировка пациентов и сетка часов', () => {
  it('критические первыми, затем нестабильные, стабильные, без тяжести; при равенстве — по просрочкам и имени', () => {
    const row = (name: string, severity: 'red' | 'yellow' | 'green' | '', overdue: number) => ({ name, severity, overdue });
    const list = [row('Честер', '', 0), row('Бакс', 'green', 0), row('Мурка', 'yellow', 2), row('Рекс', 'red', 0), row('Альфа', 'red', 3)].sort(comparePatients);
    expect(list.map(x => x.name)).toEqual(['Альфа', 'Рекс', 'Мурка', 'Бакс', 'Честер']);
  });
  it('первое касание расставляет кратность, лишние кружки сверх кратности не накапливаются', () => {
    const bid = DEFAULT_FREQS.find(x => x.label === 'BID')!;
    const first = tapHour([], bid, 8);
    expect(first.slots).toEqual(freqSlots(bid, 8));
    expect(first.slots.map(i => HOURS[i]).sort((a, b) => a - b)).toEqual([8, 20]);
    const rm = tapHour(first.slots, bid, 8);
    expect(rm.slots.map(i => HOURS[i]).sort((a, b) => a - b)).toEqual([20]);
    const add = tapHour(rm.slots, bid, 14);
    expect(add.slots.map(i => HOURS[i]).sort((a, b) => a - b)).toEqual([14, 20]);
  });
});
