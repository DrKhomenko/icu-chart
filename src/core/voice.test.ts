import { describe, expect, it } from 'vitest';
import { checkFieldsLabel, confirmFieldsLabel, parseVoice, type VoiceLists } from './voice';
import { DEFAULT_MUCOSA } from './lists';

const L: VoiceLists = { mucosa: DEFAULT_MUCOSA.map(m => m.name), stool: ['Жидкий', 'Оформленный'], vomit: [], mental: ['Ясное', 'Угнетённое'] };
const P = (s: string, l: VoiceLists = L, species?: string) => parseVoice(s, l, species);
const val = (s: string, id: string, l?: VoiceLists, species?: string) => P(s, l, species).fields.find(f => f.id === id);
const sc = (s: string, species?: string, l: VoiceLists = L) => P(s, l, species).scales;

describe('голос: числа', () => {
  it('словами и цифрами', () => {
    expect(val('пульс сто сорок восемь', 'pulse')).toMatchObject({ value: '148', uncertain: undefined });
    expect(val('ЧСС 148', 'pulse')?.value).toBe('148');
    expect(val('чсс сто двадцать', 'pulse')?.value).toBe('120');
    expect(val('дыхание сорок шесть', 'rr')?.value).toBe('46');
    expect(val('ЧДД 24', 'rr')?.value).toBe('24');
    expect(val('частота дыхания двадцать', 'rr')?.value).toBe('20');
    expect(val('частота сердечных сокращений сто шестьдесят', 'pulse')?.value).toBe('160');
    expect(val('ч с с девяносто', 'pulse')?.value).toBe('90');
  });
  it('температура: «и», запятая, цифры', () => {
    expect(val('температура тридцать шесть и восемь', 'temp')).toMatchObject({ value: '36,8', uncertain: undefined });
    expect(val('температура 38,5', 'temp')?.value).toBe('38,5');
    expect(val('t 39.1', 'temp')?.value).toBe('39,1');
    expect(val('температура тридцать восемь запятая пять', 'temp')?.value).toBe('38,5');
    expect(val('температура тридцать шесть', 'temp')).toMatchObject({ value: '36', uncertain: undefined });
    expect(val('температура 36 и 8', 'temp')?.value).toBe('36,8');
  });
  it('вес: «двенадцать четыре» = 12,4', () => {
    expect(val('вес двенадцать четыре', 'weight')).toMatchObject({ value: '12,4', uncertain: undefined });
    expect(val('вес 12,4 кг', 'weight')?.value).toBe('12,4');
    expect(val('вес двадцать пять килограмм', 'weight')?.value).toBe('25');
    expect(val('вес три и два', 'weight')?.value).toBe('3,2');
  });
  it('давление и МАД', () => {
    expect(val('давление сто двадцать на восемьдесят', 'bp')?.value).toMatchObject({ sys: '120', dia: '80', map: '93', mapManual: false });
    expect(val('АД 130/85', 'bp')?.value).toMatchObject({ sys: '130', dia: '85' });
    expect(val('давление 120 на 80 мад 95', 'bp')?.value).toMatchObject({ map: '95', mapManual: true });
  });
});

describe('голос: слизистые и СНК', () => {
  it('из списка и по секундам', () => {
    const r = val('слизистые бледные, СНК три секунды', 'mucosa');
    expect(r).toMatchObject({ value: 'Бледные / >2 с', uncertain: undefined });
    expect(val('СНК меньше секунды', 'mucosa')?.value).toBe('<1 с');
    expect(val('снк один два секунды', 'mucosa')?.value).toBe('1–2 с');
    expect(val('капиллярное наполнение полторы', 'mucosa')).toBeUndefined();
    expect(val('слизистые розовые снк 1,5 секунды', 'mucosa')?.value).toBe('Розовые / 1–2 с');
  });
  it('ровно 2 с — на границе, вариант не ставится', () => {
    const a = val('слизистые розовые снк две секунды', 'mucosa');
    expect(a).toMatchObject({ value: 'Розовые', uncertain: 'на границе: 2 с' });
    expect(val('СНК 2', 'mucosa')).toMatchObject({ value: '', uncertain: 'на границе: 2 с' });
    expect(val('СНК 2,0 секунды', 'mucosa')?.uncertain).toBe('на границе: 2 с');
    expect(val('СНК 2 секунды', 'mucosa')?.value).toBe('');
    expect(val('СНК три секунды', 'mucosa')?.value).toBe('>2 с');
  });
  it('не из списка и без ключевого слова — сомнение', () => {
    expect(val('слизистые серые', 'mucosa')).toMatchObject({ value: '', uncertain: expect.stringContaining('нет в списке') });
    expect(val('бледные', 'mucosa')).toMatchObject({ value: 'Бледные', uncertain: expect.any(String) });
    expect(val('слизистые бледные розовые', 'mucosa')?.uncertain).toMatch(/несколько/);
  });
});

describe('голос: было / не было и списки', () => {
  it('полярность', () => {
    expect(val('рвоты не было', 'vomit')?.value).toBe('не было');
    expect(val('рвота была', 'vomit')?.value).toBe('было');
    expect(val('нет рвоты', 'vomit')?.value).toBe('не было');
    expect(val('моча была, стула нет', 'urine')?.value).toBe('было');
    expect(val('моча была, стула нет', 'stool')?.value).toBe('не было');
    expect(val('стул был рвоты не было', 'stool')?.value).toBe('было');
    expect(val('стул был рвоты не было', 'vomit')?.value).toBe('не было');
    expect(val('аппетит есть', 'appetite')?.value).toBe('было');
  });
  it('значения только из справочника', () => {
    expect(val('стул жидкий', 'stool')?.value).toBe('Жидкий');
  });
  it('словесное сознание не заполняет поле — уходит в «Не разобрано»', () => {
    const r = P('сознание ясное, боль угнетённая');
    expect(r.fields.find(f => f.id === 'mental')).toBeUndefined();
    expect(r.scales).toEqual([]);
    expect(r.unparsed.map(u => u.text)).toEqual(['сознание ясное', 'боль угнетённая']);
  });
});

describe('голос: целая фраза', () => {
  const phrase = 'Вес двенадцать четыре, слизистые бледные, СНК три секунды, пульс сто сорок восемь слабый, дыхание сорок шесть, температура тридцать шесть и восемь';
  it('раскладывает по полям, лишнее — отдельно', () => {
    const r = P(phrase);
    expect(Object.fromEntries(r.fields.map(f => [f.id, f.value]))).toEqual({ temp: '36,8', pulse: '148', rr: '46', mucosa: 'Бледные / >2 с', weight: '12,4' });
    expect(r.fields.every(f => !f.uncertain)).toBe(true);
    expect(r.unparsed.map(u => u.text)).toEqual(['слабый']);
    const pf = r.fields.find(f => f.id === 'pulse')!;
    expect(pf.source).toBe('пульс сто сорок восемь');
    expect(phrase.slice(...pf.spans[0])).toBe('пульс сто сорок восемь');
  });
  it('как пишет диктовка iPad: цифры и запятые', () => {
    const r = P('Пульс 148, дыхание 46, температура 36,8, слизистые бледные, СНК 3 секунды, давление 120 на 80, вес 12,4 кг, стул жидкий, рвоты не было.');
    expect(Object.fromEntries(r.fields.map(f => [f.id, f.value]))).toMatchObject({ pulse: '148', rr: '46', temp: '36,8', mucosa: 'Бледные / >2 с', weight: '12,4', stool: 'Жидкий', vomit: 'не было', bp: { sys: '120', dia: '80', map: '93' } });
    expect(r.fields.every(f => !f.uncertain)).toBe(true);
    expect(r.unparsed).toEqual([]);
  });
  it('что не названо — нет в результате (ничего не подставляется)', () => {
    const r = P('температура 38,2');
    expect(r.fields.map(f => f.id)).toEqual(['temp']);
  });
  it('заметка — всё после слова', () => {
    expect(P('пульс 100 заметка пациент вялый, пил воду').note).toBe('пациент вялый, пил воду');
  });
});

describe('голос: сомнительный формат', () => {
  it('дробное в пульсе, лишние цифры, нет нижнего давления', () => {
    expect(val('пульс 98,5', 'pulse')?.uncertain).toBeTruthy();
    expect(val('пульс 1480', 'pulse')?.uncertain).toBeTruthy();
    expect(val('температура 3,8', 'temp')?.uncertain).toBeTruthy();
    expect(val('давление сто двадцать', 'bp')?.uncertain).toMatch(/нижнее/);
    expect(val('давление 60 на 120', 'bp')?.uncertain).toMatch(/верхнее/);
    expect(val('вес 12 4', 'weight')).toMatchObject({ value: '12,4', uncertain: expect.any(String) });
  });
  it('повтор поля с другим значением', () => {
    const f = val('пульс 100, пульс 120', 'pulse')!;
    expect(f.value).toBe('120'); expect(f.uncertain).toMatch(/дважды/);
  });
  it('пустая и посторонняя фраза', () => {
    expect(P('').fields).toEqual([]);
    expect(P('привет как дела').fields).toEqual([]);
  });
});

describe('голос: СНК 2 с и шкалы', () => {
  it('склонение «Проверьте N поля»', () => {
    expect(checkFieldsLabel(1)).toBe('Проверьте 1 поле');
    expect(checkFieldsLabel(2)).toBe('Проверьте 2 поля');
    expect(checkFieldsLabel(3)).toBe('Проверьте 3 поля');
    expect(checkFieldsLabel(4)).toBe('Проверьте 4 поля');
    expect(checkFieldsLabel(5)).toBe('Проверьте 5 полей');
    expect(checkFieldsLabel(11)).toBe('Проверьте 11 полей');
    expect(checkFieldsLabel(21)).toBe('Проверьте 21 поле');
    expect(checkFieldsLabel(22)).toBe('Проверьте 22 поля');
  });
  it('CSU: балл, вид пациента, неоднозначность', () => {
    const dog = sc('боль по CSU 2', 'собака')[0];
    expect(dog).toMatchObject({ scaleId: 'csu_canine_acute_pain', total: 2, totalMax: 4, uncertain: undefined });
    expect(dog.answers).toEqual({ behavior: 2, palpation: 2, body_tension: 2 });
    expect(sc('CSU два', 'кошка')[0]).toMatchObject({ scaleId: 'csu_feline_acute_pain', total: 2, uncertain: undefined });
    const amb = sc('CSU 2')[0];
    expect(amb).toMatchObject({ scaleId: '', total: 2, uncertain: expect.stringMatching(/собаки или кошки/) });
    expect(sc('CSU собак 2')[0].scaleId).toBe('csu_canine_acute_pain');
    expect(sc('CSU 5', 'собака')[0].uncertain).toMatch(/вне диапазона шкалы \(0–4\)/);
    expect(sc('CSU 0', 'собака')[0]).toMatchObject({ total: 0, uncertain: undefined });
  });
  it('FGS и mGCS, в том числе словами', () => {
    const f = sc('FGS 4', 'кошка')[0];
    expect(f).toMatchObject({ scaleId: 'feline_grimace_scale', total: 4, totalMax: 10, uncertain: undefined, answers: {} });
    expect(sc('гримас 4')[0].scaleId).toBe('feline_grimace_scale');
    expect(sc('mGCS 15')[0]).toMatchObject({ scaleId: 'modified_glasgow_coma_scale', total: 15, totalMax: 18, uncertain: undefined, answers: {} });
    expect(sc('шкала Глазго пятнадцать')[0]).toMatchObject({ scaleId: 'modified_glasgow_coma_scale', total: 15, uncertain: undefined });
    expect(sc('mGCS 2')[0].uncertain).toMatch(/вне диапазона шкалы \(3–18\)/);
    expect(sc('FGS 11')[0].uncertain).toMatch(/вне диапазона шкалы \(0–10\)/);
    expect(sc('FGS 4', 'собака')[0].uncertain).toMatch(/для кошек/);
  });
  it('шкала не названа — янтарь; слова без балла не трогаем', () => {
    expect(sc('боль 2')[0]).toMatchObject({ scaleId: '', total: 2, uncertain: 'шкала не названа' });
    expect(P('температура 38, боль по CSU 2', undefined, 'собака').fields.map(f => f.id)).toEqual(['temp']);
    expect(P('температура 38, боль по CSU 2', undefined, 'собака').scales).toHaveLength(1);
  });

  it('FGS: полный знаменатель и неполные единицы', () => {
    const ok = sc('FGS 4', 'кошка')[0];
    expect(ok).toMatchObject({ total: 4, totalMax: 10, incomplete: undefined, uncertain: undefined });
    expect(sc('FGS 4 из 10', 'кошка')[0]).toMatchObject({ total: 4, totalMax: 10, incomplete: undefined, uncertain: undefined });
    const part = sc('FGS 4 из 8', 'кошка')[0];
    expect(part.incomplete).toBe(true);
    expect(part.total).toBe(4);
    expect(part.totalMax).toBe(8);
    expect(part.uncertain).toMatch(/не все единицы оценены/);
    const words = sc('FGS 4, уши не оценены', 'кошка')[0];
    expect(words.incomplete).toBe(true);
    expect(words.uncertain).toMatch(/не все единицы оценены/);
    expect(sc('гримас 4 из 8')[0].incomplete).toBe(true);
  });
  it('CSU: особые состояния sleeping и unrousable', () => {
    const sl = sc('спит, но будится', 'собака')[0];
    expect(sl).toMatchObject({ scaleId: 'csu_canine_acute_pain', specialState: 'sleeping', total: null, uncertain: undefined });
    expect(sc('CSU спит, будится', 'кошка')[0]).toMatchObject({ scaleId: 'csu_feline_acute_pain', specialState: 'sleeping', total: null });
    expect(sc('животное спит, но его можно разбудить', 'собака')[0].specialState).toBe('sleeping');
    const un = sc('не удаётся разбудить', 'собака')[0];
    expect(un).toMatchObject({ scaleId: 'csu_canine_acute_pain', specialState: 'unrousable', total: null, uncertain: undefined });
    expect(sc('не будится', 'кошка')[0].specialState).toBe('unrousable');
    expect(sc('не просыпается', 'собака')[0].specialState).toBe('unrousable');
    expect(sc('спит, но не будится', 'собака')[0].specialState).toBe('unrousable');
    expect(sc('спит и не просыпается', 'кошка')[0].specialState).toBe('unrousable');
    const both = sc('боль по CSU 2, спит но будится', 'собака')[0];
    expect(both).toMatchObject({ scaleId: 'csu_canine_acute_pain', total: 2, specialState: 'sleeping' });
    expect(both.uncertain).toMatch(/балл, и особое состояние/);
    expect(P('температура 38, спит, но будится', undefined, 'собака').unparsed.map(u => u.text).join(' ')).not.toMatch(/спит/);
  });
  it('числа из наркозной карты: целых десятых и с половиной', () => {
    expect(P('температура тридцать восемь целых две десятых').fields[0]).toMatchObject({ id: 'temp', value: '38,2' });
    expect(P('вес двенадцать с половиной').fields[0]).toMatchObject({ id: 'weight', value: '12,5' });
    expect(P('температура тридцать восемь и пять').fields[0].value).toBe('38,5');
  });
  it('подпись кнопки подтверждения', () => {
    expect(confirmFieldsLabel(0)).toBe('Подтвердить');
    expect(confirmFieldsLabel(1)).toBe('Подтвердить 1 поле');
    expect(confirmFieldsLabel(2)).toBe('Подтвердить 2 поля');
    expect(confirmFieldsLabel(5)).toBe('Подтвердить 5 полей');
    expect(confirmFieldsLabel(11)).toBe('Подтвердить 11 полей');
    expect(confirmFieldsLabel(21)).toBe('Подтвердить 21 поле');
  });
});
