import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { checkLimit, defaultGroup, diffNorms, emptyNorms, flagsFor, groupOf, validateNorms } from './norms';
import { applyReference, createPatientDay, addEvent, currentReference, db, saveNorms, latestNorms } from '../db/db';
import { emptyTemplate, exportReference, mergeNorms, parseReference, previewImport } from './reference';
import { severityOf } from './severity';
import { overdueText, plural } from './compute';

const withLimit = (group: 'dog' | 'cat' | 'puppy' | 'kitten', key: string, min: string, max: string) => { const n = emptyNorms(); n[group].limits[key] = { min, max }; return n; };

describe('нормы: подсветка', () => {
  it('нет границы — нет флага; пустой справочник ничего не подсвечивает', () => {
    expect(checkLimit(999, undefined)).toBeNull();
    expect(checkLimit(999, { min: '', max: '' })).toBeNull();
    expect(flagsFor('pulse', '999', emptyNorms(), 'dog')).toEqual({});
    expect(flagsFor('pulse', '999', undefined, 'dog')).toEqual({});
    expect(flagsFor('pulse', '999', withLimit('dog', 'pulse', '', '200'), '')).toEqual({});
  });
  it('ниже / выше / на границе / одна граница', () => {
    const lim = { min: '60', max: '100' };
    expect(checkLimit(59, lim)).toBe('down');
    expect(checkLimit(101, lim)).toBe('up');
    expect(checkLimit(60, lim)).toBeNull();
    expect(checkLimit(100, lim)).toBeNull();
    expect(checkLimit(5, { min: '', max: '10' })).toBeNull();
    expect(checkLimit(50, { min: '', max: '10' })).toBe('up');
    expect(checkLimit(null, lim)).toBeNull();
  });
  it('по виду и группе: собака и кошка — разные границы', () => {
    const n = withLimit('dog', 'pulse', '1', '10'); n.cat.limits.pulse = { min: '100', max: '200' };
    expect(flagsFor('pulse', '150', n, 'dog')).toEqual({ pulse: 'up' });
    expect(flagsFor('pulse', '150', n, 'cat')).toEqual({});
    expect(flagsFor('pulse', '150', n, 'kitten')).toEqual({});
  });
  it('группа по умолчанию — по виду, щенок/котёнок выбираются в шапке', () => {
    expect(defaultGroup('собака')).toBe('dog'); expect(defaultGroup('кошка')).toBe('cat'); expect(defaultGroup('другое')).toBe('');
    expect(groupOf({}, 'кошка')).toBe('cat');
    expect(groupOf({ normGroup: 'kitten' }, 'кошка')).toBe('kitten');
    expect(groupOf({ normGroup: 'puppy' }, 'собака')).toBe('puppy');
    expect(groupOf({ normGroup: '' }, 'собака')).toBe('dog');
  });
  it('давление: САД/ДАД/МАД проверяются по отдельности', () => {
    const n = emptyNorms(); n.dog.limits.sys = { min: '90', max: '140' }; n.dog.limits.map = { min: '70', max: '' };
    expect(flagsFor('bp', { sys: '150', dia: '80', map: '60', mapManual: false }, n, 'dog')).toEqual({ sys: 'up', map: 'down' });
  });
  it('проверка границ: не число и «от» > «до»', () => {
    expect(validateNorms(emptyNorms())).toBeNull();
    expect(validateNorms(withLimit('dog', 'temp', '40', '38'))).toMatch(/больше/);
    expect(validateNorms(withLimit('dog', 'temp', 'abc', ''))).toMatch(/число/);
    expect(validateNorms(withLimit('dog', 'temp', '37,5', '39'))).toBeNull();
  });
});

describe('нормы: версии и журнал', () => {
  it('каждая правка — новая версия, журнал содержит изменения, повтор ничего не создаёт', async () => {
    expect(await latestNorms()).toBeUndefined();
    const n1 = withLimit('dog', 'pulse', '60', '140'); n1.dog.source = 'протокол клиники'; n1.dog.approvedOn = '2026-11-26';
    const v1 = (await saveNorms(n1, 'АК'))!;
    expect(v1.version).toBe(1);
    expect(await saveNorms(n1, 'АК')).toBeNull();
    const n2 = JSON.parse(JSON.stringify(n1)); n2.dog.limits.pulse.max = '150';
    const v2 = (await saveNorms(n2, 'ИП'))!;
    expect(v2.version).toBe(2);
    expect((await db.normSets.get(v1.id))!.data.dog.limits.pulse.max).toBe('140');
    const log = await db.edits.where('entityId').equals(v2.id).toArray();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ entity: 'нормы', field: 'dog.pulse.до', oldValue: '140', newValue: '150', authorInitials: 'ИП' });
    expect(diffNorms(v1.data, v2.data)).toHaveLength(1);
  });
  it('старая отметка сохраняет свой флаг и версию после правки справочника; тяжесть не меняется', async () => {
    const day = await createPatientDay({ code: 'Н-1', name: 'Тест', species: 'собака' }, '2026-11-25', { severity: 'yellow' });
    const v = (await latestNorms())!;
    const flags = flagsFor('pulse', '170', v.data, 'dog');
    expect(flags).toEqual({ pulse: 'up' });
    const ev = await addEvent({ patientDayId: day.id, kind: 'mon', rowId: 'pulse', slot: 1, time: new Date().toISOString(), value: '170', status: 'done', authorInitials: 'АК', flags, normsVersionId: v.id });
    const n3 = JSON.parse(JSON.stringify(v.data)); n3.dog.limits.pulse.max = '200';
    const v3 = (await saveNorms(n3, 'АК'))!;
    const stored = (await db.events.get(ev.id))!;
    expect(stored.flags).toEqual({ pulse: 'up' });
    expect(stored.normsVersionId).toBe(v.id);
    expect(stored.normsVersionId).not.toBe(v3.id);
    expect(flagsFor('pulse', '170', v3.data, 'dog')).toEqual({});
    expect(severityOf((await db.days.get(day.id))!)).toBe('yellow');
  });
});

describe('импорт/экспорт справочников', () => {
  it('пустой шаблон разбирается и ничего не меняет', async () => {
    const r = parseReference(emptyTemplate());
    expect(r.ok).toBe(true);
    const cur = await currentReference();
    const base = { ...cur, norms: emptyNorms() };
    expect(previewImport(base, r.data!).total).toBe(0);
    expect(JSON.stringify(JSON.parse(emptyTemplate()).norms)).not.toMatch(/\d/);
  });
  it('ошибки блокируют импорт', () => {
    expect(parseReference('не json').ok).toBe(false);
    expect(parseReference('{"format":"other","formatVersion":1}').ok).toBe(false);
    expect(parseReference('{"format":"icu-reference","formatVersion":2}').ok).toBe(false);
    expect(parseReference('{"format":"icu-reference","formatVersion":1,"drugs":[{"concentration":"1"}]}').errors[0]).toMatch(/нет названия/);
    expect(parseReference('{"format":"icu-reference","formatVersion":1,"drugs":[{"name":"А"},{"name":"а"}]}').ok).toBe(false);
    expect(parseReference('{"format":"icu-reference","formatVersion":1,"routes":["в/в","В/В"]}').ok).toBe(false);
    const bad = JSON.stringify({ format: 'icu-reference', formatVersion: 1, norms: { dog: { limits: { pulse: { min: 10, max: 5 } } } } });
    expect(parseReference(bad).errors[0]).toMatch(/больше/);
    const baddate = JSON.stringify({ format: 'icu-reference', formatVersion: 1, norms: { cat: { approvedOn: '26.11.2026', limits: {} } } });
    expect(parseReference(baddate).ok).toBe(false);
    expect(parseReference(JSON.stringify({ format: 'icu-reference', formatVersion: 1, norms: { horse: {} } })).warnings[0]).toMatch(/horse/);
  });
  it('импорт: предпросмотр, новая версия норм, журнал; группа заменяется, остальные не трогаются; повтор — без изменений', async () => {
    const file = JSON.stringify({ format: 'icu-reference', formatVersion: 1,
      norms: { cat: { source: 'протокол', approvedOn: '2026-11-26', limits: { temp: { min: 37.5, max: '39,2' } } } },
      drugs: [{ name: 'Маропитант', concentration: '10', concUnit: 'мг/мл', defaultRoute: 'в/в' }], routes: ['в/в', 'п/к'] });
    const r = parseReference(file); expect(r.ok).toBe(true);
    const before = await currentReference();
    const pv = previewImport(before, r.data!);
    expect(pv.normChanges).toBe(4);
    expect(pv.drugs!.added).toEqual(['Маропитант']);
    expect(pv.routes!.added).toEqual(['в/в', 'п/к']);
    const dogBefore = JSON.stringify(before.norms.dog);
    const res = await applyReference(r.data!, 'АК');
    expect(res.normsVersion).toBe(before.normsVersion! + 1);
    const after = await currentReference();
    expect(after.norms.cat.limits.temp).toEqual({ min: '37.5', max: '39.2' });
    expect(JSON.stringify(after.norms.dog)).toBe(dogBefore);
    expect(after.drugs).toHaveLength(1); expect(after.routes).toEqual(['в/в', 'п/к']);
    const log = (await db.edits.toArray()).filter(e => e.entity === 'препараты');
    expect(log[0]).toMatchObject({ field: 'Маропитант', authorInitials: 'АК', newValue: 'добавлен' });
    expect((await applyReference(r.data!, 'АК')).changes).toBe(0);
    expect(previewImport(after, r.data!).total).toBe(0);
    // замена списка: удаление попадает в журнал
    const r2 = parseReference(JSON.stringify({ format: 'icu-reference', formatVersion: 1, routes: ['в/в'] }));
    expect(previewImport(after, r2.data!).routes!.removed).toEqual(['п/к']);
    await applyReference(r2.data!, 'ИП');
    expect((await currentReference()).routes).toEqual(['в/в']);
  });
  it('экспорт → импорт даёт ноль изменений', async () => {
    const cur = await currentReference();
    const r = parseReference(exportReference(cur, cur.normsVersion, '2026-11-26T10:00:00Z'));
    expect(r.ok).toBe(true);
    expect(previewImport(cur, r.data!).total).toBe(0);
    expect(mergeNorms(cur.norms, r.data!.norms)).toEqual(cur.norms);
  });
});

describe('плашка просрочек', () => {
  it('склонения и разбивка', () => {
    expect(plural(1, 'замер', 'замера', 'замеров')).toBe('замер');
    expect(plural(2, 'замер', 'замера', 'замеров')).toBe('замера');
    expect(plural(11, 'замер', 'замера', 'замеров')).toBe('замеров');
    expect(plural(21, 'замер', 'замера', 'замеров')).toBe('замер');
    expect(overdueText({ rx: 2, mon: 59 })).toBe('2 назначения · 59 замеров');
    expect(overdueText({ rx: 0, mon: 1 })).toBe('1 замер');
    expect(overdueText({ rx: 0, mon: 0 })).toBe('');
  });
});
