import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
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

describe('инициалы: точки и пробелы не различаются', () => {
  const pairs = [['А.И', 'АИ'], ['А. И.', 'АИ'], ['АИ', 'а. и.']];
  for (const [first, second] of pairs) for (const archived of [false, true]) {
    it(`${first} и ${second} — дубль${archived ? ' (в архиве)' : ''}`, () => {
      const existing = { fullName: 'Первый Сотрудник', initials: first!, role: '', ...(archived ? { archived: true } : {}) };
      const next = { fullName: 'Второй Сотрудник', initials: second!, role: '' };
      expect(initialsOwner([existing], second!)).toEqual(existing);
      const r = ref({ staff: [existing, next] });
      expect(r.ok).toBe(false);
      expect(r.errors.join(' ')).toContain('Первый Сотрудник');
      expect(ref({ staff: [existing, { ...next, archived: true }] }).ok).toBe(false);
    });
  }
  it('подбор обходит инициалы с точками и пробелами', () => {
    expect(suggestInitials('Андреев Иван', ['А.И'])).toBe('АИВ');
    expect(suggestInitials('Андреев Иван Петрович', ['а. и.', 'А. И. П.'])).toBe('АИВ');
    expect(suggestInitials('Андреев Иван', ['А.И', 'А. И. В.'])).toBe('АНИ');
    expect(suggestInitials('Андреев Иван', ['А.И', 'А.И.В', 'А.Н.И', 'А. И. 2'])).toBe('АИ3');
  });
  it('сохранённые инициалы с точками остаются как были', () => {
    const staff = [{ fullName: 'Первый Сотрудник', initials: 'А. И.', role: '' }];
    expect(ref({ staff }).data!.staff).toEqual(staff);
    expect(initialsOwner(staff, 'АИ', 0)).toBeNull();
  });
});

describe('старые дубли в сохранённом списке', () => {
  const staff = [
    { fullName: 'Первый Сотрудник', initials: 'А.И', role: '' },
    { fullName: 'Второй Сотрудник', initials: 'АИ', role: '', archived: true },
    { fullName: 'Третий Сотрудник', initials: 'ТС', role: '' },
  ];
  const save = (list: typeof staff | object[], edited: number) =>
    parseReference(JSON.stringify({ format: REF_FORMAT, formatVersion: 1, staff: list }), edited);
  it('другая карточка сохраняется, старые сотрудники остаются без изменений', () => {
    const next = [...staff.slice(0, 2), { ...staff[2]!, role: 'Ассистент' }];
    const r = save(next, 2);
    expect(r.ok).toBe(true);
    expect(r.data!.staff).toEqual(next);
    const added = [...staff, { fullName: 'Новый Сотрудник', initials: 'НС', role: '' }];
    expect(save(added, 3).data!.staff).toEqual(added);
    expect(save(added, 3).ok).toBe(true);
  });
  it('сохранение дубля запрещено, исправление дубля разрешено', () => {
    expect(save(staff, 0).ok).toBe(false);
    expect(save(staff, 1).ok).toBe(false);
    expect(save([...staff, { fullName: 'Новый Сотрудник', initials: 'а. и.', role: '' }], 3).ok).toBe(false);
    expect(save([staff[0]!, staff[1]!, { ...staff[2]!, initials: 'А. И' }], 2).ok).toBe(false);
    const fixed = [staff[0]!, { ...staff[1]!, initials: 'ВС' }, staff[2]!];
    expect(save(fixed, 1).ok).toBe(true);
    expect(ref({ staff: fixed }).ok).toBe(true);
  });
});

it('справочник показывает всех сотрудников, даже если старые инициалы совпадают без точек', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { StaffDirectory } = await import('../ui/StaffDirectory');
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  try {
    const saved = [
      { fullName: 'Первый Сотрудник', initials: 'А.И', role: '' },
      { fullName: 'Второй Сотрудник', initials: 'АИ', role: '' },
      { fullName: 'Третий Сотрудник', initials: 'А. И.', role: '', archived: true },
    ];
    const before = JSON.stringify(saved);
    const html = renderToStaticMarkup(createElement(StaffDirectory, { saved, onDone: () => {} }));
    expect(html).toContain('Первый Сотрудник');
    expect(html).toContain('Второй Сотрудник');
    expect(html).toContain('Архив (1)');
    expect(JSON.stringify(saved)).toBe(before);
  } finally { vi.unstubAllGlobals(); }
});
