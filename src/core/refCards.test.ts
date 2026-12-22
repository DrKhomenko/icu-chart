import { describe, expect, it } from 'vitest';
import { drugMatches, editedByCaption, stampEditedDrugs } from './drugAdded';
import { parseReference, REF_FORMAT, diffStaff, type Drug } from './reference';
import { activeStaff } from './lists';

const d = (name: string): Drug => ({ name, concentration: '10', concUnit: 'мг/мл', defaultRoute: 'в/в', note: '' });
const ref = (o: object) => parseReference(JSON.stringify({ format: REF_FORMAT, formatVersion: 1, ...o }));

describe('карточки препаратов', () => {
  it('поиск по названию без учёта регистра и ё', () => {
    expect(drugMatches(d('Маропитант'), 'мароп')).toBe(true);
    expect(drugMatches(d('Активированный уголь'), 'УГОЛ')).toBe(true);
    expect(drugMatches(d('Пропофол'), 'ёж')).toBe(false);
    expect(drugMatches(d('Ёлка'), 'елк')).toBe(true);
  });
  it('правка помечается инициалами и временем, остальные не трогаются', () => {
    const r = stampEditedDrugs([d('А'), d('Б')], new Set(['б']), ' ак ', '2026-12-22T12:00:00.000Z');
    expect(r.missing).toEqual([]);
    expect(r.drugs[0].editedBy).toBeUndefined();
    expect(r.drugs[1]).toMatchObject({ editedBy: 'ак', editedAt: '2026-12-22T12:00:00.000Z' });
    expect(editedByCaption(r.drugs[1])).toMatch(/^правил ак · \d\d\.12\.2026$/);
  });
  it('без инициалов правка блокируется', () => {
    const r = stampEditedDrugs([d('А')], new Set(['а']), '  ', 'x');
    expect(r.missing).toEqual(['А']);
    expect(r.drugs[0].editedBy).toBeUndefined();
  });
  it('editedBy переживает сохранение/синк (парсер справочника)', () => {
    const r = ref({ drugs: [{ ...d('А'), editedBy: 'АХ', editedAt: '2026-12-22T12:00:00.000Z' }] });
    expect(r.data?.drugs?.[0]).toMatchObject({ editedBy: 'АХ', editedAt: '2026-12-22T12:00:00.000Z' });
  });
});

describe('карточки сотрудников', () => {
  const staff = [{ fullName: 'Иван Петров', initials: 'ип', role: 'врач' }, { fullName: 'Ушла', initials: 'УШ', role: '', archived: true }];
  it('парсинг сохраняет архив и инициалы в верхнем регистре', () => {
    const r = ref({ staff });
    expect(r.data?.staff).toEqual([{ fullName: 'Иван Петров', initials: 'ИП', role: 'врач' }, { fullName: 'Ушла', initials: 'УШ', role: '', archived: true }]);
  });
  it('старый формат без archived читается как активный', () => {
    expect(activeStaff(ref({ staff: [{ fullName: '', initials: 'АХ', role: '' }] }).data!.staff!)).toHaveLength(1);
  });
  it('в «Кто отмечает» только активные', () => {
    expect(activeStaff(ref({ staff }).data!.staff!).map(m => m.initials)).toEqual(['ИП']);
  });
  it('добавление, правка и архивация видны в журнале как изменения, не удаление', () => {
    const a = ref({ staff }).data!.staff!;
    const b = [{ ...a[0], role: 'ординатор', archived: true }, a[1], { fullName: 'Новый', initials: 'НВ', role: '' }];
    expect(diffStaff(a, b)).toEqual({ added: ['НВ'], removed: [], changed: ['ИП'] });
  });
  it('повтор инициалов отклоняется', () => {
    expect(ref({ staff: [{ initials: 'АХ' }, { initials: 'ах' }] }).ok).toBe(false);
  });
});
