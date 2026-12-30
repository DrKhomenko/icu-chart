import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { formatTabQty, isTabletUnit, parseTabQty, tabMg, tabMismatch, TABLET_UNIT, CONC_UNITS } from './tablets';
import { rxLine, rxParts } from './lists';
import { exportReference, parseReference, drugDoseHint } from './reference';
import { ageFromBirth, ageText, validateBirth } from './age';
import { activeOutcome, OUTCOMES, validateOutcome } from './outcome';
import { buildInfusions, infusionTotal, sumTotals, validateStep, type InfEventLike } from './infusion';
import { emptyNorms } from './norms';
import { dayStart, ymd } from './day';
import { overdueSplit, monSlots } from './compute';
import { MON_ROWS } from './rows';
import { addEvent, addInfEvent, CLOSED_ERR, createNextDay, createPatientDay, db, recordOutcome, updateWithLog, uuid, voidInfEvent, voidOutcome, activeOutcomeFor, type Prescription } from '../db/db';

const file = (x: object) => JSON.stringify({ format: 'icu-reference', formatVersion: 1, ...x });

describe('таблетки', () => {
  it('единица мг/таб есть в списке и узнаётся без учёта регистра', () => {
    expect((CONC_UNITS as readonly string[]).includes(TABLET_UNIT)).toBe(true);
    expect(CONC_UNITS).toContain('мг/мл');
    expect(isTabletUnit('мг/таб') && isTabletUnit(' мг/Таб ')).toBe(true); expect(isTabletUnit('мг/мл')).toBe(false);
  });
  it('доли таблетки: ¼ ½ ¾ 1 1½ 2 и записи через дробь и запятую', () => {
    expect(['¼', '½', '¾', '1', '1½', '2', '2½'].map(parseTabQty)).toEqual([0.25, 0.5, 0.75, 1, 1.5, 2, 2.5]);
    expect(parseTabQty('1/2')).toBe(0.5); expect(parseTabQty('1 1/2')).toBe(1.5); expect(parseTabQty('0,5')).toBe(0.5); expect(parseTabQty('½ таб')).toBe(0.5);
    expect(parseTabQty('')).toBeNull(); expect(parseTabQty('0')).toBeNull(); expect(parseTabQty('abc')).toBeNull(); expect(parseTabQty('1/0')).toBeNull();
    expect([0.25, 0.5, 0.75, 1, 1.5, 2, 3].map(formatTabQty)).toEqual(['¼', '½', '¾', '1', '1½', '2', '3']);
  });
  it('строка назначения таблетки: таблетки и мг, не мл и не мг/кг', () => {
    const base = { doseMgKg: '', concentration: '50', concUnit: 'мг/таб', route: 'п/о', frequency: 'BID' };
    expect(rxLine({ ...base, tabQty: '½' })).toBe('½ таб · 25 мг · 50 мг/таб · п/о · BID');
    expect(rxLine({ ...base, tabQty: '1½', doseMg: '75' })).toBe('1½ таб · 75 мг · 50 мг/таб · п/о · BID');
    expect(rxLine({ ...base, doseMg: '10' })).toBe('10 мг · 50 мг/таб · п/о · BID');
    expect(rxParts(base)[0]).toEqual({ kind: 'nodose', text: 'нет дозы' });
    // не таблетки — как раньше
    expect(rxLine({ doseMgKg: '2', concentration: '10', concUnit: 'мг/мл', route: 'в/в', frequency: 'BID', tabQty: '½' })).toBe('2 мг/кг · 10 мг/мл · в/в · BID');
  });
  it('мг из таблеток — простое умножение; расхождение — только подсказка', () => {
    expect(tabMg({ concentration: '50', concUnit: 'мг/таб', tabQty: '¼' })).toBe('12,5');
    expect(tabMg({ concentration: '', concUnit: 'мг/таб', tabQty: '¼' })).toBe('');
    expect(tabMg({ concentration: '50', concUnit: 'мг/мл', tabQty: '1' })).toBe('');
    expect(tabMismatch({ concentration: '50', concUnit: 'мг/таб', tabQty: '½', doseMg: '30' })).toBe(true);
    expect(tabMismatch({ concentration: '50', concUnit: 'мг/таб', tabQty: '½', doseMg: '25' })).toBe(false);
  });
  it('парсер справочника принимает мг/таб, нормализует запись и сохраняет в экспорте; подсказки доз не появляются без источника', () => {
    const r = parseReference(file({ drugs: [{ name: 'ТестТаб', concentration: '50', concUnit: 'мг/Таб', defaultRoute: 'п/о' }] }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const d = r.data!.drugs![0];
    expect(d.concUnit).toBe('мг/таб');
    expect(drugDoseHint(d, 'bolus', 'кошка', 'cat')).toBeNull();
    const cur = { norms: emptyNorms(), drugs: r.data!.drugs!, routes: [], frequencies: [], staff: [], mucosa: [], stool: [], vomit: [], mental: [] };
    const back = parseReference(exportReference(cur, null, '2026-11-26T10:00:00Z'));
    expect(back.ok && back.data!.drugs![0].concUnit).toBe('мг/таб');
  });
  it('таблеточное назначение хранится в базе рядом со старыми и читается', async () => {
    const d = await createPatientDay({ code: 'T1', name: 'Таб', species: 'кошка' }, '2026-11-20', {});
    const rx: Prescription = { id: uuid(), patientDayId: d.id, drug: 'Х', concentration: '50', concUnit: 'мг/таб', doseMgKg: '', doseMg: '25', tabQty: '½', route: 'п/о', frequency: 'BID', slots: [0, 12], windowMin: null, prescribedBy: 'А', createdAt: '', deviceId: '', cancelledAt: null, cancelledBy: null };
    await db.prescriptions.add(rx);
    const got = await db.prescriptions.get(rx.id);
    expect(got?.tabQty).toBe('½'); expect(got?.doseMg).toBe('25');
  });
});

describe('возраст и шапка', () => {
  it('из даты рождения: годы+месяцы, месяцы, дни', () => {
    expect(ageText({ birthDate: '2023-09-26' }, '2026-11-26')).toBe('3 г. 2 мес.');
    expect(ageText({ birthDate: '2023-11-26' }, '2026-11-26')).toBe('3 г.');
    expect(ageText({ birthDate: '2026-06-10' }, '2026-11-26')).toBe('5 мес.');
    expect(ageText({ birthDate: '2026-11-14' }, '2026-11-26')).toBe('12 дн.');
    expect(ageFromBirth('2024-02-29', '2026-03-01')).toEqual({ y: 2, m: 0, d: 0 });
  });
  it('день рождения ещё не наступил — год не добавляется', () => {
    expect(ageText({ birthDate: '2020-12-01' }, '2026-11-26')).toBe('5 г. 11 мес.');
  });
  it('будущая дата рождения и неверный формат отклоняются', () => {
    expect(validateBirth('2027-01-01', '2026-11-26')).toBeTruthy(); expect(validateBirth('26.11.2020', '2026-11-26')).toBeTruthy();
    expect(validateBirth('', '2026-11-26')).toBeNull(); expect(validateBirth('2020-01-01', '2026-11-26')).toBeNull();
    expect(ageText({ birthDate: '2027-01-01' }, '2026-11-26')).toBe('');
  });
  it('приблизительный возраст идёт дальше с даты ввода и помечен «≈»', () => {
    expect(ageText({ ageYears: '3', ageAsOf: '2026-11-26' }, '2026-11-26')).toBe('≈ 3 г.');
    expect(ageText({ ageYears: '3', ageMonths: '2', ageAsOf: '2026-11-26' }, '2027-02-26')).toBe('≈ 3 г. 5 мес.');
    expect(ageText({ ageMonths: '4', ageAsOf: '2026-11-26' }, '2026-11-26')).toBe('≈ 4 мес.');
    expect(ageText({}, '2026-11-26')).toBe(''); expect(ageText(undefined, '2026-11-26')).toBe('');
    // дата рождения важнее приблизительного
    expect(ageText({ birthDate: '2023-11-26', ageYears: '9', ageAsOf: '2026-11-26' }, '2026-11-26')).toBe('3 г.');
  });
  it('хронические, аллергии и диета переходят в следующие сутки; тяжесть и исход — нет', async () => {
    const d = await createPatientDay({ code: 'H1', name: 'Хрон', species: 'собака', birthDate: '2020-01-01' }, '2026-11-20', { severity: 'red' });
    await updateWithLog(db.days, 'сутки', d.id, d, { chronic: 'ХБП', allergies: 'пенициллин', diet: { ...d.diet, diet: 'почечная' } }, 'АК');
    const edited = (await db.days.get(d.id))!;
    const n = await createNextDay(edited, '2026-11-21');
    expect(n.chronic).toBe('ХБП'); expect(n.allergies).toBe('пенициллин'); expect(n.diet.diet).toBe('почечная'); expect(n.hospitalDay).toBe('2');
    expect(n.severity).toBe(''); expect(n.closedAt).toBeUndefined();
    const log = await db.edits.where('patientDayId').equals(d.id).toArray();
    expect(log.map(l => l.field)).toEqual(expect.arrayContaining(['chronic', 'allergies', 'diet']));
    const p = (await db.patients.get(d.patientId))!;
    await updateWithLog(db.patients, 'пациент', d.id, p, { birthDate: '2021-05-05' }, 'АК');
    expect((await db.patients.get(d.patientId))!.birthDate).toBe('2021-05-05');
    expect((await db.edits.where('patientDayId').equals(d.id).toArray()).some(l => l.field === 'birthDate' && l.oldValue === '2020-01-01')).toBe(true);
  });
});

describe('исход: проверка полей', () => {
  const ok = { kind: 'died' as const, time: new Date(Date.now() - 60000).toISOString(), doctor: 'Врач', authorInitials: 'АК', ownerConsent: false };
  it('четыре исхода; врач, время и инициалы обязательны', () => {
    expect(OUTCOMES.map(o => o.label)).toEqual(['Выписан', 'Переведён', 'Умер', 'Эвтаназия']);
    expect(validateOutcome(ok)).toBeNull();
    expect(validateOutcome({ ...ok, kind: '' })).toBeTruthy(); expect(validateOutcome({ ...ok, doctor: ' ' })).toBeTruthy();
    expect(validateOutcome({ ...ok, authorInitials: '' })).toBeTruthy(); expect(validateOutcome({ ...ok, time: '' })).toBeTruthy();
    expect(validateOutcome({ ...ok, time: new Date(Date.now() + 3600000).toISOString() })).toBeTruthy();
  });
  it('эвтаназия — только с отметкой согласия владельца', () => {
    expect(validateOutcome({ ...ok, kind: 'euthanized' })).toContain('Согласие владельца получено');
    expect(validateOutcome({ ...ok, kind: 'euthanized', ownerConsent: true })).toBeNull();
    expect(validateOutcome({ ...ok, kind: 'discharged' })).toBeNull();
  });
  it('действующий исход — последний не отменённый', () => {
    expect(activeOutcome([])).toBeNull();
    expect(activeOutcome([{ createdAt: '1', voidedAt: 'x' }, { createdAt: '2' }, { createdAt: '3', voidedAt: 'y' }])?.createdAt).toBe('2');
  });
});

describe('исход: карта, назначения, журнал', () => {
  const threeDaysAgo = ymd(new Date(Date.now() - 3 * 86400000));
  async function setup() {
    const d = await createPatientDay({ code: 'O' + uuid().slice(0, 4), name: 'Исход', species: 'кошка' }, threeDaysAgo, {});
    const rx: Prescription = { id: uuid(), patientDayId: d.id, drug: 'Х', concentration: '', concUnit: 'мг/мл', doseMgKg: '1', route: 'в/в', frequency: 'q1h', slots: [0, 1, 2, 3, 4, 5], windowMin: null, prescribedBy: 'А', createdAt: '', deviceId: '', cancelledAt: null, cancelledBy: null };
    await db.prescriptions.add(rx);
    const rowId = MON_ROWS[0].id;
    await db.days.update(d.id, { rowFreq: { [rowId]: { everyH: 1, fromHour: 12 } } });
    const day = (await db.days.get(d.id))!;
    return { day, rx, rowId };
  }
  const outTime = (day: { date: string }) => new Date(dayStart(day.date).getTime() + 2.5 * 3600000).toISOString(); // 14:30
  const reload = async (id: string) => ({ day: (await db.days.get(id))!, rxs: await db.prescriptions.where('patientDayId').equals(id).toArray(), events: await db.events.where('patientDayId').equals(id).toArray() });

  it('карта закрывается, неисполненные после времени исхода отменяются и не просрочены; до исхода — остаются', async () => {
    const { day, rowId } = await setup();
    const now = new Date();
    let s = await reload(day.id);
    expect(overdueSplit(s.day, s.rxs, s.events, now, null)).toEqual({ rx: 6, mon: 24 });
    const out = await recordOutcome(day.patientId, day.id, { kind: 'died', time: outTime(day), doctor: 'Врач', ownerConsent: false, authorInitials: 'АК' });
    s = await reload(day.id);
    expect(s.day.closedAt).toBe(out.time);
    expect(s.rxs[0].cancelledAt).toBe(out.time); expect(s.rxs[0].cancelledBy).toBe('АК');
    expect(out.cancelledRxIds).toEqual([s.rxs[0].id]);
    // в 14:30 просрочены только 12:00 и 13:00; 14:00 в окне и после закрытия не становится просрочкой, 15:00–17:00 отменены
    expect(overdueSplit(s.day, s.rxs, s.events, now, null)).toEqual({ rx: 2, mon: 2 });
    expect(monSlots(s.day, rowId)).toEqual([0, 1, 2]);
    expect((await activeOutcomeFor(day.patientId))?.id).toBe(out.id);
  });
  it('после исхода новые отметки, инфузии и новые сутки не добавляются', async () => {
    const { day, rx } = await setup();
    await recordOutcome(day.patientId, day.id, { kind: 'discharged', time: outTime(day), doctor: 'Врач', ownerConsent: false, authorInitials: 'АК' });
    await expect(addEvent({ patientDayId: day.id, kind: 'rx', rowId: rx.id, slot: 0, time: new Date().toISOString(), value: '1 мл', status: 'done', authorInitials: 'АК' })).rejects.toThrow(CLOSED_ERR);
    await expect(addInfEvent({ patientId: day.patientId, patientDayId: day.id, infusionId: uuid(), kind: 'start', time: new Date().toISOString(), solution: 'NaCl', additives: '', rate: '10', rateUnit: 'мл/ч', authorInitials: 'АК' })).rejects.toThrow(CLOSED_ERR);
    await expect(createNextDay((await db.days.get(day.id))!, '2026-12-01')).rejects.toThrow();
    await expect(recordOutcome(day.patientId, day.id, { kind: 'died', time: outTime(day), doctor: 'В', ownerConsent: false, authorInitials: 'АК' })).rejects.toThrow();
  });
  it('эвтаназия без согласия не записывается, с согласием — сохраняет отметку (без имени владельца)', async () => {
    const { day } = await setup();
    await expect(recordOutcome(day.patientId, day.id, { kind: 'euthanized', time: outTime(day), doctor: 'Врач', ownerConsent: false, authorInitials: 'АК' })).rejects.toThrow('Согласие владельца получено');
    expect(await activeOutcomeFor(day.patientId)).toBeNull();
    const out = await recordOutcome(day.patientId, day.id, { kind: 'euthanized', time: outTime(day), doctor: 'Врач', ownerConsent: true, authorInitials: 'АК' });
    expect(out.ownerConsent).toBe(true);
    expect(Object.keys(out).some(k => /owner(name|phone|fio)/i.test(k))).toBe(false);
  });
  it('исход записывается в журнал; отмена исхода — исправление с причиной: карта открывается, назначения возвращаются', async () => {
    const { day, rx } = await setup();
    const now = new Date();
    const out = await recordOutcome(day.patientId, day.id, { kind: 'transferred', time: outTime(day), doctor: 'Врач', ownerConsent: false, authorInitials: 'АК' });
    let log = await db.edits.where('patientDayId').equals(day.id).toArray();
    expect(log.some(l => l.entity === 'исход' && l.field === 'записан' && l.newValue.includes('Переведён'))).toBe(true);
    await expect(voidOutcome(out.id, 'АК', '  ')).rejects.toThrow('причину');
    await expect(voidOutcome(out.id, '', 'ошибка')).rejects.toThrow();
    await voidOutcome(out.id, 'АК', 'выбрали не того пациента');
    const s = await reload(day.id);
    expect(s.day.closedAt).toBeUndefined(); expect(s.rxs[0].cancelledAt).toBeNull();
    expect(overdueSplit(s.day, s.rxs, s.events, now, null).rx).toBe(6);
    expect(await activeOutcomeFor(day.patientId)).toBeNull();
    const stored = (await db.outcomes.get(out.id))!;
    expect(stored.voidedAt && stored.voidReason).toBeTruthy();   // запись исхода не стёрта
    log = await db.edits.where('patientDayId').equals(day.id).toArray();
    expect(log.some(l => l.entity === 'исход' && l.field === 'отменён' && l.newValue.includes('выбрали не того'))).toBe(true);
    // после отмены отметки снова можно, и исход можно записать заново
    await addEvent({ patientDayId: day.id, kind: 'rx', rowId: rx.id, slot: 0, time: new Date().toISOString(), value: '1 мл', status: 'done', authorInitials: 'АК' });
    await recordOutcome(day.patientId, day.id, { kind: 'died', time: outTime(day), doctor: 'Врач', ownerConsent: false, authorInitials: 'АК' });
  });
  it('уже отменённое назначение исходом не трогается и после отмены остаётся отменённым', async () => {
    const { day, rx } = await setup();
    await db.prescriptions.update(rx.id, { cancelledAt: new Date(Date.now() - 86400000).toISOString(), cancelledBy: 'ВР' });
    const before = (await db.prescriptions.get(rx.id))!.cancelledAt;
    const out = await recordOutcome(day.patientId, day.id, { kind: 'discharged', time: outTime(day), doctor: 'Врач', ownerConsent: false, authorInitials: 'АК' });
    expect(out.cancelledRxIds).toEqual([]);
    await voidOutcome(out.id, 'АК', 'тест');
    expect((await db.prescriptions.get(rx.id))!.cancelledAt).toBe(before);
  });
  it('открытая инфузия останавливается временем исхода, а после отмены исхода идёт снова', async () => {
    const { day } = await setup();
    const start = new Date(dayStart(day.date).getTime() + 3600000).toISOString();
    const infusionId = uuid();
    await addInfEvent({ patientId: day.patientId, patientDayId: day.id, infusionId, kind: 'start', time: start, solution: 'NaCl', additives: '', rate: '10', rateUnit: 'мл/ч', authorInitials: 'АК' });
    const out = await recordOutcome(day.patientId, day.id, { kind: 'died', time: outTime(day), doctor: 'Врач', ownerConsent: false, authorInitials: 'АК' });
    let v = buildInfusions(await db.infEvents.where('patientId').equals(day.patientId).toArray())[0];
    expect(v.stoppedMs).toBe(new Date(out.time).getTime()); expect(v.current).toBeNull();
    await voidOutcome(out.id, 'АК', 'ошибка');
    v = buildInfusions(await db.infEvents.where('patientId').equals(day.patientId).toArray())[0];
    expect(v.stoppedMs).toBeNull(); expect(v.current?.rate).toBe('10');
  });
});

describe('инфузии', () => {
  const day = '2026-11-20', from = dayStart(day).getTime(), H = 3600000;
  let n = 0;
  const ev = (infusionId: string, kind: 'start' | 'change' | 'stop', hours: number, o: Partial<InfEventLike> = {}): InfEventLike =>
    ({ id: 'e' + ++n, infusionId, kind, time: new Date(from + hours * H).toISOString(), createdAt: String(1000 + n), solution: 'NaCl 0,9%', additives: '', rate: '10', rateUnit: 'мл/ч', authorInitials: 'АК', ...o });
  it('несколько инфузий одновременно — каждая со своими отрезками; смена скорости/состава — новый отрезок с автором', () => {
    const list = [
      ev('A', 'start', 0), ev('A', 'change', 2, { rate: '20', authorInitials: 'ВР' }), ev('A', 'change', 3.5, { additives: 'KCl', rate: '20' }), ev('A', 'stop', 5),
      ev('B', 'start', 1, { solution: 'Рингер', rate: '2', rateUnit: 'мл/кг/ч' }),
    ];
    const v = buildInfusions(list);
    expect(v.map(x => x.infusionId)).toEqual(['A', 'B']);
    const a = v[0];
    expect(a.segments).toHaveLength(3);
    expect(a.segments.map(s => [s.rate, s.additives, s.authorInitials])).toEqual([['10', '', 'АК'], ['20', '', 'ВР'], ['20', 'KCl', 'АК']]);
    expect(a.segments[0].endMs).toBe(from + 2 * H); expect(a.segments[2].endMs).toBe(from + 5 * H);
    expect(a.stoppedMs).toBe(from + 5 * H); expect(a.current).toBeNull(); expect(v[1].current?.solution).toBe('Рингер');
    // порядок записей во входе не важен
    expect(buildInfusions([...list].reverse())[0].segments).toHaveLength(3);
  });
  it('объём за сутки: мл/ч × время по отрезкам; мл/кг/ч — только с весом; мкг/кг/мин в объём не переводится', () => {
    const vs = buildInfusions([
      ev('A', 'start', 0), ev('A', 'change', 2, { rate: '20' }), ev('A', 'stop', 3.5),
      ev('B', 'start', 1, { rate: '2', rateUnit: 'мл/кг/ч' }), ev('B', 'stop', 3),
      ev('C', 'start', 0, { solution: 'Х', rate: '5', rateUnit: 'мкг/кг/мин' }), ev('C', 'stop', 4),
    ]);
    const [a, b, c] = ['A', 'B', 'C'].map(id => vs.find(v => v.infusionId === id)!);
    const to = from + 24 * H;
    expect(infusionTotal(a, from, to, from + 30 * H, null)).toEqual({ ml: 10 * 2 + 20 * 1.5, needsWeight: false, notVolume: false }); // 50
    expect(infusionTotal(b, from, to, from + 30 * H, 5)).toEqual({ ml: 2 * 5 * 2, needsWeight: false, notVolume: false });           // 20
    expect(infusionTotal(b, from, to, from + 30 * H, null)).toEqual({ ml: null, needsWeight: true, notVolume: false });
    expect(infusionTotal(c, from, to, from + 30 * H, 5)).toEqual({ ml: null, needsWeight: false, notVolume: true });
    expect(sumTotals([infusionTotal(a, from, to, 0, null), infusionTotal(b, from, to, 0, 5), infusionTotal(c, from, to, 0, 5)])).toEqual({ ml: 70, partial: true });
    expect(sumTotals([infusionTotal(a, from, to, 0, null)])).toEqual({ ml: 50, partial: false });
  });
  it('инфузия через границу суток делится по суткам; открытая считается до «сейчас»', () => {
    const [x] = buildInfusions([ev('X', 'start', 20), ev('X', 'stop', 30)]);
    expect(infusionTotal(x, from, from + 24 * H, 0, null).ml).toBe(40);
    expect(infusionTotal(x, from + 24 * H, from + 48 * H, 0, null).ml).toBe(60);
    const [o] = buildInfusions([ev('O', 'start', 22)]);
    expect(infusionTotal(o, from, from + 24 * H, from + 23.5 * H, null).ml).toBe(15);
    expect(infusionTotal(o, from, from + 24 * H, from + 40 * H, null).ml).toBe(20);   // дальше конца суток не считаем
    expect(infusionTotal(o, from + 24 * H, from + 48 * H, from + 40 * H, null).ml).toBe(160); // следующие сутки: с 0 до 16 ч
  });
  it('отменённые записи не участвуют; без старта запись игнорируется; повторный старт и изменения после стопа — тоже', () => {
    expect(buildInfusions([ev('A', 'start', 0), ev('A', 'change', 2, { rate: '30', voidedAt: 'x' })])[0].segments).toHaveLength(1);
    expect(buildInfusions([ev('A', 'change', 2)])).toEqual([]);
    const v = buildInfusions([ev('A', 'start', 0), ev('A', 'stop', 1), ev('A', 'change', 2), ev('A', 'start', 3)])[0];
    expect(v.segments).toHaveLength(1); expect(v.stoppedMs).toBe(from + H);
  });
  it('проверка шага: раствор, скорость числом, единица, время; изменение должно что-то менять', () => {
    const now = from + 10 * H, t = (h: number) => new Date(from + h * H).toISOString();
    const base = { kind: 'start' as const, time: t(1), solution: 'NaCl', rate: '10', rateUnit: 'мл/ч', authorInitials: 'АК' };
    expect(validateStep(base, null, now)).toBeNull();
    expect(validateStep({ ...base, solution: '' }, null, now)).toBeTruthy(); expect(validateStep({ ...base, rate: '0' }, null, now)).toBeTruthy();
    expect(validateStep({ ...base, rate: 'abc' }, null, now)).toBeTruthy(); expect(validateStep({ ...base, rateUnit: '' }, null, now)).toBeTruthy();
    expect(validateStep({ ...base, authorInitials: '' }, null, now)).toBeTruthy(); expect(validateStep({ ...base, time: t(12) }, null, now)).toBeTruthy();
    const prev = buildInfusions([ev('A', 'start', 2, { solution: 'NaCl', rate: '10' })])[0];
    expect(validateStep({ ...base, kind: 'change', time: t(3) }, prev, now)).toContain('не изменились');
    expect(validateStep({ ...base, kind: 'change', time: t(3), rate: '10,0' }, prev, now)).toContain('не изменились');
    expect(validateStep({ ...base, kind: 'change', time: t(3), rate: '15' }, prev, now)).toBeNull();
    expect(validateStep({ ...base, kind: 'change', time: t(3), additives: 'KCl' }, prev, now)).toBeNull();
    expect(validateStep({ ...base, kind: 'change', time: t(1), rate: '15' }, prev, now)).toContain('раньше');
    expect(validateStep({ ...base, kind: 'stop', time: t(3), solution: '', rate: '', rateUnit: '' }, prev, now)).toBeNull();
  });
  it('в базе: запись только добавлением, отмена последней записи — пометка и журнал', async () => {
    const d = await createPatientDay({ code: 'I1', name: 'Инф', species: 'собака' }, '2026-11-20', {});
    const id = uuid(), mk = (kind: 'start' | 'change' | 'stop', h: number, rate = '10') => addInfEvent({ patientId: d.patientId, patientDayId: d.id, infusionId: id, kind, time: new Date(from + h * H).toISOString(), solution: kind === 'stop' ? '' : 'NaCl', additives: '', rate: kind === 'stop' ? '' : rate, rateUnit: kind === 'stop' ? '' : 'мл/ч', authorInitials: 'АК' });
    await mk('start', 0); const ch = await mk('change', 2, '20'); await mk('stop', 4);
    // второй, одновременный
    await addInfEvent({ patientId: d.patientId, patientDayId: d.id, infusionId: uuid(), kind: 'start', time: new Date(from + H).toISOString(), solution: 'Рингер', additives: '', rate: '5', rateUnit: 'мл/ч', authorInitials: 'ВР' });
    let all = await db.infEvents.where('patientId').equals(d.patientId).toArray();
    expect(buildInfusions(all)).toHaveLength(2);
    const stop = all.find(e => e.kind === 'stop')!;
    await voidInfEvent(stop, 'АК');
    all = await db.infEvents.where('patientId').equals(d.patientId).toArray();
    expect(all).toHaveLength(4);                               // ничего не стёрто
    const a = buildInfusions(all).find(v => v.infusionId === id)!;
    expect(a.current?.rate).toBe('20'); expect(a.stoppedMs).toBeNull();
    expect((await db.edits.where('entityId').equals(stop.id).toArray()).some(l => l.field === 'voidedAt')).toBe(true);
    expect(ch.time).toBeTruthy();
  });
});
