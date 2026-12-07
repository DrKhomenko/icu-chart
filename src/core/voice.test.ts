import { describe, expect, it } from 'vitest';
import { parseVoice, type VoiceLists } from './voice';
import { DEFAULT_MUCOSA } from './lists';

const L: VoiceLists = { mucosa: DEFAULT_MUCOSA.map(m => m.name), stool: ['Жидкий', 'Оформленный'], vomit: [], mental: ['Ясное', 'Угнетённое'] };
const P = (s: string, l: VoiceLists = L) => parseVoice(s, l);
const val = (s: string, id: string, l?: VoiceLists) => P(s, l).fields.find(f => f.id === id);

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
    expect(val('слизистые розовые снк две секунды', 'mucosa')?.value).toBe('Розовые / 1–2 с');
    expect(val('СНК меньше секунды', 'mucosa')?.value).toBe('<1 с');
    expect(val('снк один два секунды', 'mucosa')?.value).toBe('1–2 с');
    expect(val('капиллярное наполнение полторы', 'mucosa')).toBeUndefined();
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
    expect(val('сознание ясное', 'mental')?.value).toBe('Ясное');
    expect(val('сознание заторможено', 'mental')).toMatchObject({ value: '', uncertain: expect.stringContaining('нет в списке') });
    expect(val('сознание ясное', 'mental', { ...L, mental: [] })).toBeUndefined();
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
