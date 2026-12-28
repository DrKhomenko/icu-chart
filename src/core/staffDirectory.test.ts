import { describe, expect, it } from 'vitest';
import { initialsOwner, initialsTakenText, suggestInitials } from './lists';
import { parseReference, REF_FORMAT, exportReference } from './reference';
import { emptyNorms } from './norms';

const ref = (o: object) => parseReference(JSON.stringify({ format: REF_FORMAT, formatVersion: 1, ...o }));

describe('suggestInitials', () => {
  it('2 слова: первые буквы в порядке слов, как введено', () => {
    expect(suggestInitials('Хоменко Александр', [])).toBe('ХА');
    expect(suggestInitials('Иван Петров', [])).toBe('ИП');
    expect(suggestInitials('Иванов И. И.', [])).toBe('ИИ');
    expect(suggestInitials('Smith John', [])).toBe('SJ');
  });
  it('заняты 2 буквы и есть отчество — 3 буквы', () => {
    expect(suggestInitials('Хоменко Александр Николаевич', ['ХА'])).toBe('ХАН');
  });
  it('заняты 2 и 3 буквы — вторая буква имени, затем вторая буква фамилии', () => {
    expect(suggestInitials('Хоменко Александр Николаевич', ['ха', 'хан'])).toBe('ХАЛ');
    expect(suggestInitials('Хоменко Александр Николаевич', ['ХА', 'ХАН', 'ХАЛ'])).toBe('ХОА');
    expect(suggestInitials('Хоменко Александр', ['ха'])).toBe('ХАЛ');
  });
  it('всё занято или одно слово — цифры', () => {
    expect(suggestInitials('Хоменко Александр Николаевич', ['ХА', 'ХАН', 'ХАЛ', 'ХОА'])).toBe('ХА2');
    expect(suggestInitials('Хоменко Александр Николаевич', ['ХА', 'ХАН', 'ХАЛ', 'ХОА', 'ха2'])).toBe('ХА3');
    expect(suggestInitials('Хоменко', [])).toBe('ХО');
    expect(suggestInitials('Хоменко', ['хо'])).toBe('ХО2');
    expect(suggestInitials('', [])).toBe('');
  });
  it('без учёта регистра и пробелов в занятых', () => {
    expect(suggestInitials('хоменко александр', [' ха '])).toBe('ХАЛ');
  });
});

describe('запрет одинаковых инициалов', () => {
  const staff = [{ fullName: 'Иван Петров', initials: 'ИП', role: '' }, { fullName: 'Ушедший Сотрудник', initials: 'УС', role: '', archived: true }];
  it('активный и архивный с одинаковыми инициалами — ошибка с именем и пометкой архива', () => {
    const r = ref({ staff: [...staff, { fullName: 'Новый Человек', initials: 'ус' }] });
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toContain('Ушедший Сотрудник (в архиве)');
    expect(r.errors.join(' ')).toContain('Новый Человек');
  });
  it('два активных — ошибка', () => {
    expect(ref({ staff: [...staff, { fullName: 'Другой', initials: ' ип ' }] }).ok).toBe(false);
  });
  it('поиск владельца инициалов среди активных и архивных', () => {
    expect(initialsOwner(staff, 'ус')?.fullName).toBe('Ушедший Сотрудник');
    expect(initialsTakenText('ус', staff[1]!)).toBe('«УС» уже заняты: Ушедший Сотрудник (в архиве)');
    expect(initialsOwner(staff, 'ИП', 0)).toBeNull();
    expect(initialsOwner(staff, '')).toBeNull();
  });
});

describe('расширенная карточка сотрудника', () => {
  it('новые поля проходят разбор и экспорт, старые записи не меняются', () => {
    const staff = [
      { fullName: 'Иван Петров', initials: 'ИП', role: 'врач' },
      { fullName: 'Тест Тестов', initials: 'ТТ', role: 'Ассистент', accessRole: 'assistant', department: 'ОРИТ, ночь', phone: 'внутр. 12', note: 'стажёр', archived: true },
      { fullName: 'Плохое', initials: 'ПХ', role: '', accessRole: 'admin', phone: '' },
    ];
    const r = ref({ staff });
    expect(r.ok).toBe(true);
    expect(r.data!.staff).toEqual([
      { fullName: 'Иван Петров', initials: 'ИП', role: 'врач' },
      { fullName: 'Тест Тестов', initials: 'ТТ', role: 'Ассистент', archived: true, accessRole: 'assistant', department: 'ОРИТ, ночь', phone: 'внутр. 12', note: 'стажёр' },
      { fullName: 'Плохое', initials: 'ПХ', role: '' },
    ]);
    const exp = JSON.parse(exportReference({ norms: emptyNorms(), drugs: [], routes: [], frequencies: [], staff: r.data!.staff!, mucosa: [], stool: [], vomit: [], mental: [] }, null, 'x'));
    expect(parseReference(JSON.stringify(exp)).data!.staff).toEqual(r.data!.staff);
  });
});
