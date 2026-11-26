import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { crtShort, DEFAULT_MUCOSA, doseWithUnit, fitSize, formatMucosa, infusionMlPerHour, initialRoute, isPmNo, isPmYes, mucosaColor, parseMucosa, PM_NO, PM_YES, rxLine, rxParts, showPm, visibleRoutes } from './lists';
import { hourLabel, HOURS, isThirdHour } from './day';
import { MON_ROWS } from './rows';
import { BOLUS_UNITS, CRI_UNITS, drugDoseHint, emptyTemplate, exportReference, parseReference, previewImport } from './reference';
import { addPhoto, applyReference, createPatientDay, currentReference, db, livePhotos, refList, voidPhoto } from '../db/db';

const file = (x: object) => JSON.stringify({ format: 'icu-reference', formatVersion: 1, ...x });

describe('сетка и подписи', () => {
  it('полночь подписана 0, утолщённая линия каждые 3 часа', () => {
    expect(hourLabel(12)).toBe('0'); expect(hourLabel(0)).toBe('12');
    expect(HOURS.filter((_, i) => isThirdHour(i))).toEqual([12, 15, 18, 21, 0, 3, 6, 9]);
  });
  it('у каждой строки есть короткая подпись для iPhone', () => { expect(MON_ROWS.every(r => r.short && r.short.length <= 10)).toBe(true); });
});

describe('строка назначения', () => {
  it('нет дозы — плашка, остальные пропуски — «—»', () => {
    expect(rxLine({ doseMgKg: '', concentration: '', concUnit: 'мг/мл', route: '', frequency: '' })).toBe('нет дозы · — · — · —');
    expect(rxParts({ doseMgKg: '', concentration: '10', concUnit: '%', route: 'п/к', frequency: '' })).toEqual([
      { kind: 'nodose', text: 'нет дозы' }, { kind: 'text', text: '10 %' }, { kind: 'text', text: 'п/к' }, { kind: 'text', text: '—' },
    ]);
    expect(rxLine({ doseMgKg: '2', concentration: '10', concUnit: 'мг/мл', route: 'в/в', frequency: 'BID' })).toBe('2 мг/кг · 10 мг/мл · в/в · BID');
  });
  it('«было» / «не было» понимают старые «+» / «−»', () => {
    expect(isPmYes('+') && isPmYes(PM_YES) && isPmNo('−') && isPmNo(PM_NO)).toBe(true);
    expect(showPm('+')).toBe('было'); expect(showPm('−')).toBe('не было'); expect(showPm('жидкий')).toBe('жидкий');
  });
  it('пути: первые 4 и выбранный, остальные за «ещё…»', () => {
    const r = ['в/в', 'в/м', 'п/к', 'п/о', 'ректально', 'местно'];
    expect(visibleRoutes(r, '', false).shown).toEqual(['в/в', 'в/м', 'п/к', 'п/о']);
    expect(visibleRoutes(r, '', false).hasMore).toBe(true);
    expect(visibleRoutes(r, 'местно', false).shown).toEqual(['в/в', 'в/м', 'п/к', 'п/о', 'местно']);
    expect(visibleRoutes(r, 'в/в', true).shown).toEqual(r);
    expect(visibleRoutes(r.slice(0, 3), '', false).hasMore).toBe(false);
  });
  it('фактическая доза: только число + выбранная единица', () => {
    expect(doseWithUnit('0,47', 'мл')).toBe('0,47 мл'); expect(doseWithUnit('', 'мл')).toBe('');
    expect(doseWithUnit('5 мг', 'мл')).toBe('5 мг');
  });
  it('путь: из справочника препарата, иначе последний использованный, иначе пусто; только из списка путей', () => {
    const routes = ['в/в', 'п/к'];
    expect(initialRoute(routes, 'п/к')).toBe('п/к');
    expect(initialRoute(routes, 'п/к', 'в/в')).toBe('в/в');
    expect(initialRoute(routes, 'п/о')).toBe('');
    expect(initialRoute([], 'в/в')).toBe('');
    expect(initialRoute(routes, '', 'В/В')).toBe('в/в');
  });
});

describe('слизистые и СНК', () => {
  it('значение «Слизистые / СНК» собирается и разбирается', () => {
    expect(formatMucosa('Розовые', '1–2 с')).toBe('Розовые / 1–2 с');
    expect(parseMucosa('Розовые / 1–2 с')).toEqual({ mucosa: 'Розовые', crt: '1–2 с' });
    expect(parseMucosa('>2 с')).toEqual({ mucosa: '', crt: '>2 с' });
    expect(parseMucosa('Бледные')).toEqual({ mucosa: 'Бледные', crt: '' });
    expect(parseMucosa('розов/1,5')).toEqual({ mucosa: 'розов/1,5', crt: '' }); // старые записи читаются как текст
    expect(formatMucosa('', '')).toBe('');
    expect(crtShort('<1 с')).toBe('<1');
  });
  it('цвет плашки ищется по названию; справочник с описаниями, но без чисел', () => {
    expect(mucosaColor(DEFAULT_MUCOSA, 'розовые')).toMatch(/^#[0-9A-F]{6}$/);
    expect(mucosaColor(DEFAULT_MUCOSA, 'нет такого')).toBeNull();
  });
});

describe('инфузия и фото', () => {
  it('мл/кг/ч пересчитывается в мл/ч по весу; другие единицы не пересчитываются', () => {
    expect(infusionMlPerHour('2', 'мл/кг/ч', 5)).toBe(10);
    expect(infusionMlPerHour('2,5', 'мл/кг/ч', 4)).toBe(10);
    expect(infusionMlPerHour('2', 'мл/ч', 5)).toBeNull();
    expect(infusionMlPerHour('2', 'мл/кг/ч', null)).toBeNull();
    expect(infusionMlPerHour('', 'мл/кг/ч', 5)).toBeNull();
  });
  it('сжатие: длинная сторона не больше максимума, пропорции сохраняются, увеличения нет', () => {
    expect(fitSize(4000, 3000, 1280)).toEqual({ w: 1280, h: 960 });
    expect(fitSize(3000, 4000, 1280)).toEqual({ w: 960, h: 1280 });
    expect(fitSize(800, 600, 1280)).toEqual({ w: 800, h: 600 });
  });
  it('фото добавляется с автором и временем, удаление — пометка и журнал; запись остаётся', async () => {
    const day = await createPatientDay({ code: 'Ф-1', name: 'Рекс', species: 'собака' }, '2026-11-25', {});
    const ph = await addPhoto({ patientId: day.patientId, patientDayId: day.id, scope: 'row', caption: 'Рана', slot: 5, time: '2026-11-25T17:10:00Z', authorInitials: 'АК', thumb: 'data:image/jpeg;base64,AA', full: 'data:image/jpeg;base64,AAAA' });
    expect(livePhotos(await db.photos.toArray()).filter(p => p.id === ph.id)).toHaveLength(1);
    await voidPhoto(ph, 'ИП');
    const all = await db.photos.where('patientId').equals(day.patientId).toArray();
    expect(all).toHaveLength(1); expect(livePhotos(all)).toHaveLength(0);
    expect(all[0]).toMatchObject({ voidedBy: 'ИП', caption: 'Рана', authorInitials: 'АК' });
    const log = await db.edits.where('patientDayId').equals(day.id).toArray();
    expect(log.map(l => l.entity === 'фото' && l.field)).toEqual(expect.arrayContaining(['добавлено', 'voidedAt']));
  });
});

describe('справочники в файле: сотрудники, слизистые, стул/рвота/сознание, препараты с диапазоном', () => {
  it('разбор и проверки', () => {
    const ok = parseReference(file({ staff: [{ fullName: 'Иванов И. И.', initials: 'ии', role: 'врач' }], mucosa: [{ name: 'Розовые', color: '#f4a6b0' }], stool: ['оформленный'], vomit: ['пена'], mental: ['ясное'], drugs: [{ name: 'А', doseMin: '0,5', doseMax: '2' }] }));
    expect(ok.ok).toBe(true);
    expect(ok.data!.staff![0]).toEqual({ fullName: 'Иванов И. И.', initials: 'ИИ', role: 'врач' });
    expect(ok.data!.mucosa![0].color).toBe('#F4A6B0');
    expect(ok.data!.drugs![0]).toMatchObject({ doseMin: '0.5', doseMax: '2' });
    const bad = (x: object) => parseReference(file(x)).ok;
    expect(bad({ staff: [{ fullName: 'Без инициалов' }] })).toBe(false);
    expect(bad({ staff: [{ initials: 'АК' }, { initials: 'ак' }] })).toBe(false);
    expect(bad({ mucosa: [{ name: 'Х', color: 'красный' }] })).toBe(false);
    expect(bad({ mucosa: [{ color: '#000000' }] })).toBe(false);
    expect(bad({ stool: ['а', 'А'] })).toBe(false);
    expect(bad({ vomit: [''] })).toBe(false);
    expect(bad({ drugs: [{ name: 'А', doseMin: '5', doseMax: '1' }] })).toBe(false);
    expect(bad({ drugs: [{ name: 'А', doseMin: 'много' }] })).toBe(false);
  });
  it('шаблон пуст по цифрам и спискам; слизистые — редактируемые описания', async () => {
    const t = JSON.parse(emptyTemplate());
    expect(t.staff).toEqual([]); expect(t.stool).toEqual([]); expect(t.vomit).toEqual([]); expect(t.mental).toEqual([]); expect(t.drugs).toEqual([]); expect(t.routes).toEqual([]);
    expect(t.mucosa.length).toBeGreaterThan(0);
    const cur = await currentReference();
    expect(previewImport(cur, parseReference(emptyTemplate()).data!).total).toBe(0);
  });
  it('импорт: предпросмотр, применение, журнал, повтор — без изменений, экспорт возвращается без потерь', async () => {
    const f = file({ staff: [{ fullName: 'Иванов И. И.', initials: 'ИИ', role: 'врач' }], mucosa: [{ name: 'Розовые', color: '#F4A6B0' }, { name: 'Бледные', color: '#EEEEEE' }], stool: ['оформленный'], vomit: ['пена'], mental: ['ясное', 'сопор'] });
    const r = parseReference(f); expect(r.ok).toBe(true);
    const before = await currentReference();
    const pv = previewImport(before, r.data!);
    expect(pv.staff!.added).toEqual(['ИИ']); expect(pv.stool!.added).toEqual(['оформленный']); expect(pv.mental!.added).toHaveLength(2);
    expect(pv.mucosa!.removed.length).toBeGreaterThan(0); // раздел заменяет текущий целиком
    const res = await applyReference(r.data!, 'АК'); expect(res.changes).toBeGreaterThan(5);
    const after = await currentReference();
    expect(after.staff).toHaveLength(1); expect(after.mucosa.map(m => m.name)).toEqual(['Розовые', 'Бледные']); expect(after.mental).toEqual(['ясное', 'сопор']);
    expect((await refList('stool'))).toEqual(['оформленный']);
    const log = (await db.edits.toArray()).filter(l => l.entity === 'сотрудники' || l.entity === 'слизистые' || l.entity === 'стул');
    expect(log.length).toBeGreaterThan(2); expect(log.every(l => l.authorInitials === 'АК')).toBe(true);
    expect((await applyReference(r.data!, 'АК')).changes).toBe(0);
    const round = parseReference(exportReference(after, after.normsVersion, '2026-11-26T10:00:00Z'));
    expect(round.ok).toBe(true); expect(previewImport(after, round.data!).total).toBe(0);
    expect((await db.refSets.where('kind').equals('stool').toArray()).length).toBe(1); // старые версии не затираются
  });
});

describe('диапазон CRI в справочнике препаратов', () => {
  it('старый файл без cri* читается, поля пустые', () => {
    const r = parseReference(file({ drugs: [{ name: 'А', doseMin: '0,5', doseMax: '2' }] }));
    expect(r.ok).toBe(true);
    expect(r.data!.drugs![0]).toMatchObject({ name: 'А', doseMin: '0.5', doseMax: '2' });
    expect(r.data!.drugs![0].criMin).toBeUndefined();
    expect(r.data!.drugs![0].criMax).toBeUndefined();
    expect(r.data!.drugs![0].criUnit).toBeUndefined();
    expect(r.data!.drugs![0].criSource).toBeUndefined();
  });
  it('разбор criMin/criMax/criUnit/criSource, запятая в числе, ошибки', () => {
    const ok = parseReference(file({ drugs: [{ name: 'Б', criMin: '0,5', criMax: '2', criUnit: 'мкг/кг/мин', criSource: 'источник-пример' }] }));
    expect(ok.ok).toBe(true);
    expect(ok.data!.drugs![0]).toMatchObject({ criMin: '0.5', criMax: '2', criUnit: 'мкг/кг/мин', criSource: 'источник-пример' });
    const bad = (x: object) => parseReference(file(x)).ok;
    expect(bad({ drugs: [{ name: 'А', criMin: '5', criMax: '1', criUnit: 'мкг/кг/мин' }] })).toBe(false);
    expect(bad({ drugs: [{ name: 'А', criMin: 'много' }] })).toBe(false);
    expect(bad({ drugs: [{ name: 'А', criUnit: 'мг/кг' }] })).toBe(false);
    expect(bad({ drugs: [{ name: 'А', criUnit: 'мл/ч' }] })).toBe(false);
  });
  it('предпросмотр считает изменение только cri-полей; экспорт их сохраняет; файл без cri* не считается изменённым', async () => {
    const base = parseReference(file({ drugs: [{ name: 'А', doseMin: '1', doseMax: '2' }] }));
    expect(base.ok).toBe(true);
    await applyReference(base.data!, 'АК');
    const cur = await currentReference();
    const same = parseReference(file({ drugs: [{ name: 'А', doseMin: '1', doseMax: '2' }] }));
    expect(previewImport(cur, same.data!).total).toBe(0);
    const upd = parseReference(file({ drugs: [{ name: 'А', doseMin: '1', doseMax: '2', criMin: '3', criMax: '4', criUnit: 'мг/кг/ч', criSource: 'X' }] }));
    const pv = previewImport(cur, upd.data!);
    expect(pv.drugs!.changed).toEqual(['А']);
    expect(pv.drugs!.added).toEqual([]);
    expect(pv.total).toBe(1);
    const res = await applyReference(upd.data!, 'АК');
    expect(res.changes).toBeGreaterThan(0);
    const after = await currentReference();
    expect(after.drugs[0]).toMatchObject({ doseMin: '1', doseMax: '2', criMin: '3', criMax: '4', criUnit: 'мг/кг/ч', criSource: 'X' });
    const round = parseReference(exportReference(after, after.normsVersion, '2026-11-26T10:00:00Z'));
    expect(round.ok).toBe(true);
    expect(round.data!.drugs![0]).toMatchObject({ criMin: '3', criMax: '4', criUnit: 'мг/кг/ч', criSource: 'X' });
    expect(previewImport(after, round.data!).total).toBe(0);
  });
  it('подсказка: при CRI — диапазон CRI, иначе болюс; пустой диапазон не показывается', () => {
    const d = { name: 'А', concentration: '', concUnit: '', defaultRoute: '', doseMin: '1', doseMax: '2', criMin: '3', criMax: '4', criUnit: 'мкг/кг/мин', note: '' };
    expect(drugDoseHint(d, 'bolus', 'собака')).toBe('Диапазон по справочнику (собака): 1–2 мг/кг');
    expect(drugDoseHint(d, 'cri', 'кошка')).toBe('Диапазон CRI по справочнику (кошка): 3–4 мкг/кг/мин');
    expect(drugDoseHint({ ...d, doseMin: '', doseMax: '' }, 'bolus', 'собака')).toBeNull();
    expect(drugDoseHint({ ...d, criMin: '', criMax: '', criUnit: '' }, 'cri', 'кошка')).toBeNull();
  });
  it('подсказка по виду: свои поля, пустой вид без подсказки, щенок и котёнок без переноса', () => {
    const d = { name: 'А', concentration: '', concUnit: '', defaultRoute: '', note: '',
      bolusUnit: 'мл/кг', bolusDogMin: '15', bolusDogMax: '20', bolusCatMin: '5', bolusCatMax: '10',
      criUnit: 'мл/кг/сут', criDogMin: '60', criDogMax: '', criCatMin: '40', criCatMax: '' };
    expect(drugDoseHint(d, 'bolus', 'собака')).toBe('Диапазон по справочнику (собака): 15–20 мл/кг');
    expect(drugDoseHint(d, 'bolus', 'кошка')).toBe('Диапазон по справочнику (кошка): 5–10 мл/кг');
    expect(drugDoseHint(d, 'cri', 'собака')).toBe('Диапазон CRI по справочнику (собака): 60–— мл/кг/сут');
    expect(drugDoseHint(d, 'cri', 'кошка')).toBe('Диапазон CRI по справочнику (кошка): 40–— мл/кг/сут');
    expect(drugDoseHint({ ...d, bolusCatMin: '', bolusCatMax: '' }, 'bolus', 'кошка')).toBeNull();
    expect(drugDoseHint(d, 'bolus', 'другое')).toBeNull();
    expect(drugDoseHint(d, 'bolus', 'собака', 'puppy')).toBeNull();
    expect(drugDoseHint(d, 'bolus', 'кошка', 'kitten')).toBeNull();
    expect(drugDoseHint(d, 'cri', 'собака', 'puppy')).toBeNull();
  });
  it('списки единиц и разбор видовых полей; неверная единица отклоняется', () => {
    expect([...BOLUS_UNITS]).toEqual(['мг/кг', 'мкг/кг', 'мл/кг', 'Ед/кг', 'мэкв/кг']);
    expect([...CRI_UNITS]).toEqual(['мкг/кг/мин', 'мг/кг/ч', 'мл/кг/ч', 'мл/кг/сут', 'мэкв/кг/ч', 'Ед/кг/ч']);
    const ok = parseReference(file({ drugs: [{ name: 'Б', bolusUnit: 'Ед/кг', bolusDogMin: '0,2', bolusDogMax: '0,4', bolusCatMin: '0,1', bolusCatMax: '0,2', bolusSource: 'источник-пример', criUnit: 'мэкв/кг/ч', criDogMin: '1', criDogMax: '2', criSource: 'Y' }] }));
    expect(ok.ok).toBe(true);
    expect(ok.data!.drugs![0]).toMatchObject({ bolusUnit: 'Ед/кг', bolusDogMin: '0.2', bolusDogMax: '0.4', bolusCatMin: '0.1', bolusCatMax: '0.2', criUnit: 'мэкв/кг/ч', criDogMin: '1', criDogMax: '2' });
    const bad = (x: object) => parseReference(file(x)).ok;
    expect(bad({ drugs: [{ name: 'А', bolusUnit: 'мг' }] })).toBe(false);
    expect(bad({ drugs: [{ name: 'А', criUnit: 'мл/ч' }] })).toBe(false);
    expect(bad({ drugs: [{ name: 'А', bolusDogMin: '5', bolusDogMax: '1' }] })).toBe(false);
    expect(bad({ drugs: [{ name: 'А', criCatMin: '5', criCatMax: '1' }] })).toBe(false);
    expect(parseReference(file({ drugs: [{ name: 'А', criUnit: 'Ед/кг/ч', criCatMin: '1' }] })).ok).toBe(true);
    expect(parseReference(file({ drugs: [{ name: 'А', criUnit: 'мл/кг/сут', criDogMin: '1' }] })).ok).toBe(true);
  });
  it('предпросмотр считает изменение видовых полей; legacy без них — без изменений', async () => {
    const base = parseReference(file({ drugs: [{ name: 'В', doseMin: '1', doseMax: '2' }] }));
    await applyReference(base.data!, 'АК');
    const cur = await currentReference();
    expect(previewImport(cur, parseReference(file({ drugs: [{ name: 'В', doseMin: '1', doseMax: '2' }] })).data!).total).toBe(0);
    const upd = parseReference(file({ drugs: [{ name: 'В', bolusUnit: 'мл/кг', bolusDogMin: '15', bolusDogMax: '20', bolusCatMin: '5', bolusCatMax: '10' }] }));
    expect(previewImport(cur, upd.data!).drugs!.changed).toEqual(['В']);
    await applyReference(upd.data!, 'АК');
    const after = await currentReference();
    expect(after.drugs.find(x => x.name === 'В')).toMatchObject({ bolusUnit: 'мл/кг', bolusDogMin: '15', bolusDogMax: '20', bolusCatMin: '5', bolusCatMax: '10' });
    const round = parseReference(exportReference(after, after.normsVersion, '2026-11-26T12:00:00Z'));
    expect(round.data!.drugs!.find(x => x.name === 'В')).toMatchObject({ bolusDogMin: '15', bolusCatMin: '5', bolusUnit: 'мл/кг' });
  });
});
