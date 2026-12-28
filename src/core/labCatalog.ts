// Каталог бланков анализов ОРИТ, выровненный 1-в-1 с формами E-note.
// Порядок разделов: ОАК · БХ · ОАМ · ПЦР · Флуоро · Сторонняя.
import type { LabAnalyzer, LabItem, LabPanel, LabParse } from './lab';

export type LabKind = 'oak' | 'biochem' | 'urine' | 'pcr' | 'fluoro' | 'external';

export interface LabKindMeta {
  id: LabKind;
  short: string;
  label: string;
  analyzer: LabAnalyzer;
  supportsOcr?: boolean;
}

export const LAB_KINDS: readonly LabKindMeta[] = [
  { id: 'oak', short: 'ОАК', label: 'Общий анализ крови', analyzer: 'hema', supportsOcr: true },
  { id: 'biochem', short: 'БХ', label: 'Биохимия крови', analyzer: 'easyra', supportsOcr: true },
  { id: 'urine', short: 'ОАМ', label: 'Общий анализ мочи', analyzer: 'other' },
  { id: 'pcr', short: 'ПЦР', label: 'ПЦР', analyzer: 'other' },
  { id: 'fluoro', short: 'Флуоро', label: 'Флуориметрический (Vcheck)', analyzer: 'other' },
  { id: 'external', short: 'Сторонняя', label: 'Сторонняя лаборатория', analyzer: 'other' },
];

export const labKindMeta = (k: LabKind): LabKindMeta => LAB_KINDS.find(x => x.id === k) ?? LAB_KINDS[0];
export const labKindShort = (k: LabKind): string => labKindMeta(k).short;
export const labKindLabel = (k: LabKind): string => labKindMeta(k).label;

export interface LabFieldDef {
  code: string;
  label: string;
  unit: string;
  group: string;
  input?: 'num' | 'text' | 'radio' | 'checkbox';
  options?: readonly string[];
  species?: 'dog' | 'cat';
  aliases?: readonly string[];
  guid?: string;
}

export const OAK_FIELDS: readonly LabFieldDef[] = [
  { code: 'WBC', label: 'Лейкоциты (WBC)', unit: 'тыс/мкл', group: 'Общие показатели', guid: '8b9e813a-26cc-11ee-0692-7e48c11bb924' },
  { code: 'LYM#', label: 'Лимфоциты (LYM#)', unit: 'тыс/мкл', group: 'Общие показатели', guid: '2dc3541a-ff7c-11e6-4588-b2c2c2580d75' },
  { code: 'RBC', label: 'Эритроциты (RBC)', unit: 'млн/мкл', group: 'Общие показатели', guid: 'a69ebc50-95d2-11e4-5c8c-448a5b5dd04b' },
  { code: 'HGB', label: 'Гемоглобин (HGB)', unit: 'г/л', group: 'Общие показатели', guid: 'a69a2dac-95d2-11e4-5c8c-448a5b5dd04b' },
  { code: 'HCT', label: 'Гематокрит (HCT)', unit: '%', group: 'Общие показатели', guid: 'a699b0d4-95d2-11e4-5c8c-448a5b5dd04b' },
  { code: 'MCV', label: 'Средний объём эритроцита (MCV)', unit: 'фл', group: 'Общие показатели', guid: 'a69c47b8-95d2-11e4-5c8c-448a5b5dd04b' },
  { code: 'MCH', label: 'Среднее сод. гемоглобина (MCH)', unit: 'пг', group: 'Общие показатели', guid: 'a69b752c-95d2-11e4-5c8c-448a5b5dd04b' },
  { code: 'MCHC', label: 'Средняя конц. гемоглобина (MCHC)', unit: 'г/л', group: 'Общие показатели', guid: 'a69cb0ae-95d2-11e4-5c8c-448a5b5dd04b' },
  { code: 'RDW', label: 'Ширина распр. эритроцитов (RDW)', unit: '%', group: 'Общие показатели', aliases: ['RDW-CV'], guid: 'a69e530a-95d2-11e4-5c8c-448a5b5dd04b' },
  { code: 'PLT', label: 'Тромбоциты (PLT)', unit: 'тыс/мкл', group: 'Общие показатели', guid: 'a69d81b4-95d2-11e4-5c8c-448a5b5dd04b' },
  { code: 'MPV', label: 'Средний объём тромбоцита (MPV)', unit: 'фл', group: 'Общие показатели', guid: 'a69bdf12-95d2-11e4-5c8c-448a5b5dd04b' },
  { code: 'PDW', label: 'Ширина распр. тромбоцитов (PDW)', unit: '%', group: 'Общие показатели', guid: 'a69dea78-95d2-11e4-5c8c-448a5b5dd04b' },
  { code: 'PCT', label: 'Тромбокрит (PCT)', unit: '%', group: 'Общие показатели', guid: 'a69d1878-95d2-11e4-5c8c-448a5b5dd04b' },
  // Лейкоформула (сворачиваемая)
  { code: 'LYM%', label: 'Лимфоциты %', unit: '%', group: 'Лейкоформула', guid: '38bbcd74-268b-11ee-9d9f-7e48c11bb924' },
  { code: 'MID%', label: 'Средние клетки (MID%)', unit: '%', group: 'Лейкоформула' },
  { code: 'GRA%', label: 'Гранулоциты (GRA%)', unit: '%', group: 'Лейкоформула' },
  { code: 'P-LCR', label: 'Крупные тромбоциты (P-LCR)', unit: '%', group: 'Лейкоформула' },
  { code: 'SEG%', label: 'Сегментоядерные %', unit: '%', group: 'Лейкоформула', aliases: ['NEU%'], guid: '27c662ea-268b-11ee-9d9f-7e48c11bb924' },
  { code: 'BAND%', label: 'Палочкоядерные %', unit: '%', group: 'Лейкоформула', guid: '0d53233a-268b-11ee-9d9f-7e48c11bb924' },
  { code: 'MON%', label: 'Моноциты %', unit: '%', group: 'Лейкоформула', guid: '47ac2b62-268b-11ee-9d9f-7e48c11bb924' },
  { code: 'EOS%', label: 'Эозинофилы %', unit: '%', group: 'Лейкоформула', guid: 'f1e7aca6-268a-11ee-9d9f-7e48c11bb924' },
  { code: 'BAS%', label: 'Базофилы %', unit: '%', group: 'Лейкоформула', guid: 'dbe5b33a-268a-11ee-9d9f-7e48c11bb924' },
  { code: 'SEG#', label: 'Сегментоядерные (абс.)', unit: 'тыс/мкл', group: 'Лейкоформула', aliases: ['NEU#', 'GRA#'], guid: 'b8bae2bc-268b-11ee-9d9f-7e48c11bb924' },
  { code: 'BAND#', label: 'Палочкоядерные (абс.)', unit: 'тыс/мкл', group: 'Лейкоформула', guid: 'a0ae9542-268b-11ee-9d9f-7e48c11bb924' },
  { code: 'MON#', label: 'Моноциты (абс.)', unit: 'тыс/мкл', group: 'Лейкоформула', aliases: ['MID#'], guid: 'e473e886-268b-11ee-9d9f-7e48c11bb924' },
  { code: 'EOS#', label: 'Эозинофилы (абс.)', unit: 'тыс/мкл', group: 'Лейкоформула', guid: '8a33cec2-268b-11ee-9d9f-7e48c11bb924' },
  { code: 'BAS#', label: 'Базофилы (абс.)', unit: 'тыс/мкл', group: 'Лейкоформула', guid: '79a7c4a0-268b-11ee-9d9f-7e48c11bb924' },
];

export const BIOCHEM_GROUPS = ['Все', 'Почки', 'Печень', 'Обмен', 'Электролиты'] as const;

export const BIOCHEM_FIELDS: readonly LabFieldDef[] = [
  // Почки
  { code: 'UREA', label: 'Мочевина (UREA / BUN)', unit: 'mg/dl', group: 'Почки', aliases: ['BUN', 'BUN-PS'], guid: '93513314-795b-11e4-ff88-448a5b5dd04b' },
  { code: 'CREA', label: 'Креатинин (CREA)', unit: 'mg/dl', group: 'Почки', aliases: ['CRE', 'CREA-PS'], guid: '93518710-795b-11e4-ff88-448a5b5dd04b' },
  { code: 'PHOS', label: 'Фосфор (PHOS)', unit: 'mg/dl', group: 'Почки', aliases: ['PHOS-PS'], guid: '7953a248-0e0c-11e6-6d86-5254a20149d5' },
  { code: 'CA', label: 'Кальций общий (Ca)', unit: 'mg/dl', group: 'Почки', aliases: ['CA-PS', 'СА'], guid: '9351f6d2-795b-11e4-ff88-448a5b5dd04b' },
  // Печень
  { code: 'ALT', label: 'АЛТ (ALT)', unit: 'U/l', group: 'Печень', aliases: ['ALT-PS'], guid: '7951e0b6-0e0c-11e6-6d86-5254a20149d5' },
  { code: 'AST', label: 'АСТ (AST)', unit: 'U/l', group: 'Печень', aliases: ['AST-PS'], guid: '7956b01e-0e0c-11e6-6d86-5254a20149d5' },
  { code: 'ALP', label: 'Щелочная фосфатаза (ALKP)', unit: 'U/l', group: 'Печень', aliases: ['ALKP', 'ALP-PS'], guid: '93544536-795b-11e4-ff88-448a5b5dd04b' },
  { code: 'GGT', label: 'ГГТ (GGT)', unit: 'U/l', group: 'Печень', aliases: ['GGT-PS'], guid: '9354bfb6-795b-11e4-ff88-448a5b5dd04b' },
  { code: 'TBIL', label: 'Общий билирубин (TBIL)', unit: 'mg/dl', group: 'Печень', aliases: ['T-BIL', 'TBIL-PS'], guid: '93553a90-795b-11e4-ff88-448a5b5dd04b' },
  { code: 'TP', label: 'Общий белок (TP)', unit: 'g/l', group: 'Печень', aliases: ['TP-PS', 'ТР'], guid: '93526586-795b-11e4-ff88-448a5b5dd04b' },
  { code: 'ALB', label: 'Альбумин (ALB)', unit: 'g/dl', group: 'Печень', aliases: ['ALB-PS'], guid: '9352d5e8-795b-11e4-ff88-448a5b5dd04b' },
  { code: 'NH3', label: 'Аммиак (NH3)', unit: '', group: 'Печень', aliases: ['NH3-PS'], guid: '8f585346-3579-11e7-0598-b2c2c2580d75' },
  // Обмен
  { code: 'GLU', label: 'Глюкоза (GLU)', unit: 'mmol/l', group: 'Обмен', aliases: ['GLU-PS'], guid: '79552f32-0e0c-11e6-6d86-5254a20149d5' },
  { code: 'AMYL', label: 'Амилаза (AMYL)', unit: 'U/l', group: 'Обмен', aliases: ['AMY', 'AMY-PS'], guid: '9355a9e4-795b-11e4-ff88-448a5b5dd04b' },
  { code: 'CHOL', label: 'Холестерин (CHOL)', unit: 'мг/дл', group: 'Обмен', aliases: ['TCHO', 'TCHO-PS'], guid: '7782ca5a-3090-11e7-778f-b2c2c2580d75' },
  { code: 'TG', label: 'Триглицериды (TG)', unit: 'мг/дл', group: 'Обмен', aliases: ['TG-PS'], guid: '7781f260-3090-11e7-778f-b2c2c2580d75' },
  { code: 'LAC', label: 'Лактат (LAC)', unit: 'mmol/l', group: 'Обмен', guid: '3f7693bc-f521-11eb-0d8d-7e48c11bb924' },
  { code: 'MG', label: 'Магний (Mg)', unit: 'mg/dl', group: 'Обмен', guid: 'c19be952-282d-11e7-ca97-b2c2c2580d75' },
  // Электролиты (ионизированный кальций разведён с общим кальцием)
  { code: 'NA', label: 'Натрий (Na)', unit: 'mmol/l', group: 'Электролиты', guid: 'a390c164-0e0a-11e6-6d86-5254a20149d5' },
  { code: 'K', label: 'Калий (K)', unit: 'mmol/l', group: 'Электролиты', guid: 'a391e350-0e0a-11e6-6d86-5254a20149d5' },
  { code: 'CL', label: 'Хлор (Cl)', unit: 'mEq/l', group: 'Электролиты', guid: 'a393e650-0e0a-11e6-6d86-5254a20149d5' },
  { code: 'iCa', label: 'Кальций ионизированный (Ca²⁺)', unit: 'mmol/l', group: 'Электролиты', aliases: ['ICA', 'CA++', 'CA2+'], guid: 'cac48b6e-f63a-11ee-c495-bc24118a5400' },
];

export const URINE_FIELDS: readonly LabFieldDef[] = [
  { code: 'Количество', label: 'Количество', unit: '', group: 'Физико-химия', input: 'text', guid: '96d4cfbe-5aa8-11e4-8fa0-080027cc5a01' },
  {
    code: 'Цвет', label: 'Цвет', unit: '', group: 'Физико-химия', input: 'radio',
    options: ['светло желтый', 'желтый', 'насыщенно желтый', 'бурый', 'темно бурый', 'кровянистый', 'оранжевый', 'красный', 'беловатый'],
    guid: '96d4cfbf-5aa8-11e4-8fa0-080027cc5a01',
  },
  {
    code: 'Прозрачность', label: 'Прозрачность', unit: '', group: 'Физико-химия', input: 'checkbox',
    options: ['прозрачная', 'слабо мутная', 'мутная'],
    guid: '96d4cfc0-5aa8-11e4-8fa0-080027cc5a01',
  },
  { code: 'Осадок', label: 'Осадок', unit: '', group: 'Физико-химия', input: 'text', guid: '96d4cfc1-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Реакция', label: 'Реакция (pH)', unit: '', group: 'Физико-химия', input: 'text', guid: '96d4cfc2-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Удельный вес', label: 'Удельный вес', unit: '', group: 'Физико-химия', input: 'text', guid: '96d4cfc3-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Белок', label: 'Белок', unit: '', group: 'Физико-химия', input: 'text', guid: '96d4cfc4-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Глюкоза', label: 'Глюкоза', unit: '', group: 'Физико-химия', input: 'text', guid: '96d4cfc5-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Кетоновые тела', label: 'Кетоновые тела', unit: '', group: 'Физико-химия', input: 'text', guid: '96d4cfc6-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Билирубин', label: 'Билирубин', unit: '', group: 'Физико-химия', input: 'text', guid: '96d4cfc7-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Уробилиноген', label: 'Уробилиноген', unit: '', group: 'Физико-химия', input: 'text', guid: '96d4cfc8-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Нитриты', label: 'Нитриты', unit: '', group: 'Физико-химия', input: 'text', guid: '96d4cfc9-5aa8-11e4-8fa0-080027cc5a01' },
  // Микроскопия осадка (сворачиваемая)
  { code: 'Бактерии', label: 'Бактерии', unit: '', group: 'Микроскопия осадка', input: 'text', guid: '96d4cfcb-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Лейкоциты', label: 'Лейкоциты', unit: '', group: 'Микроскопия осадка', input: 'text', guid: '96d4cfcc-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Эритроциты свежие', label: 'Эритроциты свежие', unit: '', group: 'Микроскопия осадка', input: 'text', guid: '96d4cfd4-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Эритроциты измененные', label: 'Эритроциты изменённые', unit: '', group: 'Микроскопия осадка', input: 'text', guid: '96d4cfd3-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Эпителий', label: 'Эпителий', unit: '', group: 'Микроскопия осадка', input: 'text', guid: '96d4cfd2-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Цилиндры', label: 'Цилиндры', unit: '', group: 'Микроскопия осадка', input: 'text', guid: '96d4cfd1-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Соли', label: 'Соли', unit: '', group: 'Микроскопия осадка', input: 'text', guid: '96d4cfd0-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Слизь', label: 'Слизь', unit: '', group: 'Микроскопия осадка', input: 'text', guid: '96d4cfcf-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Нити фибрина', label: 'Нити фибрина', unit: '', group: 'Микроскопия осадка', input: 'text', guid: '96d4cfcd-5aa8-11e4-8fa0-080027cc5a01' },
  { code: 'Прочее', label: 'Прочее', unit: '', group: 'Микроскопия осадка', input: 'text', guid: '96d4cfce-5aa8-11e4-8fa0-080027cc5a01' },
];

export interface PcrPanelDef {
  id: string;
  label: string;
  species?: 'dog' | 'cat';
  pathogens: readonly { code: string; guid?: string }[];
}

export const PCR_PANELS: readonly PcrPanelDef[] = [
  {
    id: 'cat-gi',
    label: 'Анализ ПЦР КОШКА желудочно-кишечный профиль',
    species: 'cat',
    pathogens: [
      { code: 'Salmonella spp.', guid: 'c0a1097a-05a5-11f0-8226-bc24110ca8f0' },
      { code: 'Campylobacter spp.', guid: 'c0a1967e-05a5-11f0-8226-bc24110ca8f0' },
      { code: 'F. coronavirus', guid: 'c0a21892-05a5-11f0-8226-bc24110ca8f0' },
      { code: 'Toxo.gondii', guid: 'c0a2924a-05a5-11f0-8226-bc24110ca8f0' },
      { code: 'Cryptosporidium', guid: 'c0a31148-05a5-11f0-8226-bc24110ca8f0' },
      { code: 'T. blagburni', guid: 'c0a386a0-05a5-11f0-8226-bc24110ca8f0' },
      { code: 'F. parvovirus', guid: 'c0a3fe28-05a5-11f0-8226-bc24110ca8f0' },
      { code: 'Giardia lamblia', guid: 'c0a012ea-05a5-11f0-8226-bc24110ca8f0' },
    ],
  },
  {
    id: 'cat-fiv-felv',
    label: 'ПЦР кошка ВИК и ВЛК',
    species: 'cat',
    pathogens: [
      { code: 'Вирус иммунодефицита кошек', guid: 'e564e3fa-1ead-11f0-8e25-bc24110ca8f0' },
      { code: 'Вирус лейкемии кошек', guid: '06ced58c-1eae-11f0-8e25-bc24110ca8f0' },
    ],
  },
  {
    id: 'dog-gi',
    label: 'Анализ ПЦР СОБАКА желудочно-кишечный профиль',
    species: 'dog',
    pathogens: [
      { code: 'Salmonella spp.', guid: '3398a1f0-b62c-11ef-4b87-bc24118a5400' },
      { code: 'Campylobacter spp.', guid: 'd25c31a2-bf83-11ef-5287-bc24118a5400' },
      { code: 'C. coronavirus', guid: 'fec4bfb6-bf88-11ef-5287-bc24118a5400' },
      { code: 'C. distempervirus', guid: '2464e750-bf89-11ef-5287-bc24118a5400' },
      { code: 'Criptosporidium', guid: '3ee29f78-bf89-11ef-5287-bc24118a5400' },
      { code: 'C. perfringens', guid: '57c69bb6-bf89-11ef-5287-bc24118a5400' },
      { code: 'C. parvovirus', guid: '69cfa55a-bf89-11ef-5287-bc24118a5400' },
      { code: 'Giardia lamblia', guid: '9554b846-bf89-11ef-4485-bc24118a5400' },
    ],
  },
  {
    id: 'dog-blood',
    label: 'Анализ ПЦР кровопаразитарные собачьи',
    species: 'dog',
    pathogens: [
      { code: 'Ehrilichia', guid: 'ccb2bd12-5812-11ef-8389-bc24118a5400' },
      { code: 'Anaplasma spp.', guid: '1304fec2-4f2d-11ef-ea80-bc24118a5400' },
      { code: 'Hemotropic', guid: '6fe1604c-5813-11ef-8389-bc24118a5400' },
      { code: 'Babesia', guid: '8a4bdbb0-5813-11ef-8389-bc24118a5400' },
      { code: 'Rickettsia', guid: '9df267d8-5813-11ef-8389-bc24118a5400' },
      { code: 'Borrelia', guid: 'af4a1616-5813-11ef-8389-bc24118a5400' },
      { code: 'Leptospira', guid: 'be2dab48-5813-11ef-8389-bc24118a5400' },
      { code: 'Hepatozoon', guid: '190fdace-a84d-11f0-96dd-bc24110ca8f0' },
    ],
  },
];

export const FLUORO_FIELDS: readonly LabFieldDef[] = [
  { code: 'CRP', label: 'C-реактивный белок собак (CRP)', unit: 'mg/l', group: 'Флуоро', species: 'dog', guid: '4091c086-f0a2-11e8-bb8f-a697c9266433' },
  { code: 'SAA', label: 'Сывороточный амилоид А (SAA)', unit: 'mcg/ml', group: 'Флуоро', species: 'cat', guid: 'cd5ac2b4-f0a3-11e8-bb8f-a697c9266433' },
  { code: 'fPL', label: 'Панкреатическая липаза кошек (fPL)', unit: 'ng/ml', group: 'Флуоро', species: 'cat', guid: '3442bcde-f0a4-11e8-bb8f-a697c9266433' },
  { code: 'cPL', label: 'Панкреатическая липаза собак (cPL)', unit: 'ng/ml', group: 'Флуоро', species: 'dog', guid: '86d2aedc-f0a4-11e8-bb8f-a697c9266433' },
  { code: 'SDMA', label: 'SDMA (Vcheck)', unit: 'ug/dl', group: 'Флуоро', guid: 'ad3dc93a-b69c-11e9-af92-a697c9266433' },
  { code: 'T4', label: 'Тироксин (T4)', unit: 'ug/dl', group: 'Флуоро', guid: '839a3a22-e2a8-11e9-9e9d-a697c9266433' },
  { code: 'PROG', label: 'Прогестерон', unit: 'ng/ml', group: 'Флуоро', guid: '87fe97aa-fe25-11e9-269a-a697c9266433' },
  { code: 'TSH', label: 'ТТГ собак (TSH)', unit: 'ng/ml', group: 'Флуоро', species: 'dog', guid: 'ef8e228e-fe28-11e9-269a-a697c9266433' },
  { code: 'CORT', label: 'Кортизол собак', unit: 'ug/dl', group: 'Флуоро', species: 'dog', guid: '7f3fafaa-fe2a-11e9-269a-a697c9266433' },
  { code: 'NT-proBNP', label: 'NT-proBNP кошек', unit: 'pmol/L', group: 'Флуоро', species: 'cat', guid: 'ec81d806-0db3-11f0-8241-bc24110ca8f0' },
  { code: 'D-DIMER', label: 'Д-димер', unit: 'мкг/мл', group: 'Флуоро', guid: '6d6dd774-0cc0-11f1-8cfa-bc24110ca8f0' },
];

export const EXTERNAL_LAB_PRESETS: readonly string[] = [
  'Тироксин (Т4)',
  'ТТГ (тиреотропный гормон)',
  'Желчные кислоты (2 пробы)',
  'Посев мочи + чувствительность',
  'Респираторный большой профиль (кошки)',
  'Глазной малый профиль ПЦР (собаки)',
];

/** Частые опечатки локального OCR на термоленте Hemascreen / EasyRA: никогда не подменяются молча — врач видит янтарную пометку. */
export const OCR_TYPO_MAP: Readonly<Record<string, string>> = {
  MPU: 'MPV',
  HCI: 'HCT',
  'LM%': 'LYM%',
  'LM#': 'LYM#',
  HCB: 'HGB',
  PL1: 'PLT',
  MCU: 'MCV',
  PLI: 'PLT',
  'RDW-CU': 'RDW-CV',
};

export interface MappedOcrResult {
  /** Заполненные значения по коду поля бланка. */
  values: Record<string, { value: string; unit: string; ref: string; flag: string; error: boolean; ocrFrom?: string }>;
  /** Нераспознанные строки и неизвестные коды (никогда не создают «придуманных» показателей). */
  unparsed: string[];
  takenAt: string;
}

/** Раскладывает распознанные строки OCR по полям конкретного бланка (ОАК или БХ). */
export function mapOcrToFields(fields: readonly LabFieldDef[], parse: LabParse): MappedOcrResult {
  const byCode = new Map<string, LabFieldDef>();
  for (const f of fields) {
    byCode.set(f.code.toUpperCase(), f);
    for (const a of f.aliases ?? []) byCode.set(a.toUpperCase(), f);
  }
  const values: MappedOcrResult['values'] = {};
  const unparsed = [...parse.unparsed];
  for (const it of parse.items) {
    const rawKey = it.code.trim().toUpperCase();
    let def = byCode.get(rawKey);
    let ocrFrom: string | undefined;
    if (!def && OCR_TYPO_MAP[rawKey]) {
      const fixed = OCR_TYPO_MAP[rawKey];
      def = byCode.get(fixed.toUpperCase());
      if (def) ocrFrom = it.code.trim();
    }
    if (!def) {
      const txt = [it.code, it.error ? 'ошибка' : it.value, it.unit, it.ref].filter(Boolean).join(' ');
      if (txt) unparsed.push(txt);
      continue;
    }
    values[def.code] = {
      value: it.error ? '' : it.value,
      unit: it.unit || def.unit,
      ref: it.ref,
      flag: it.flag,
      error: it.error,
      ...(ocrFrom ? { ocrFrom } : {}),
    };
  }
  return { values, unparsed, takenAt: parse.takenAt };
}

export function labKindOf(p: Pick<LabPanel, 'kind' | 'analyzer' | 'items'>): LabKind {
  if (p.kind) return p.kind;
  if (p.analyzer === 'hema') return 'oak';
  if (p.analyzer === 'easyra' || p.analyzer === 'drichem') return 'biochem';
  const codes = p.items.map(i => i.code.trim().toUpperCase());
  if (codes.some(c => c === 'WBC' || c === 'RBC' || c === 'HGB' || c === 'PLT')) return 'oak';
  if (codes.some(c => c === 'CREA' || c === 'UREA' || c === 'BUN' || c === 'ALT' || c === 'ICA')) return 'biochem';
  return 'external';
}

export function speciesOfPatient(species: string | undefined | null): 'dog' | 'cat' | null {
  const s = (species ?? '').toLowerCase();
  if (/собак|пёс|пес|щен|dog|canin/.test(s)) return 'dog';
  if (/кош|кот|котён|котен|cat|felin/.test(s)) return 'cat';
  return null;
}

export function buildPanelFromFields(opts: {
  kind: LabKind;
  fields: readonly LabFieldDef[];
  values: Record<string, { value: string; unit?: string; ref?: string; flag?: string; error?: boolean }>;
  takenAt: string;
  confirmedBy: string;
  title?: string;
  note?: string;
  pending?: boolean;
}): LabPanel {
  const items: LabItem[] = [];
  for (const f of opts.fields) {
    const v = opts.values[f.code];
    if (!v) continue;
    const val = (v.value ?? '').trim();
    if (!val && !v.error) continue;
    items.push({
      code: f.code,
      value: v.error ? '' : val,
      unit: (v.unit ?? f.unit).trim(),
      ref: (v.ref ?? '').trim(),
      flag: (v.flag ?? '').trim().toUpperCase(),
      error: !!v.error,
      known: true,
    });
  }
  const meta = labKindMeta(opts.kind);
  return {
    analyzer: meta.analyzer,
    kind: opts.kind,
    ...(opts.title?.trim() ? { title: opts.title.trim() } : {}),
    ...(opts.note?.trim() ? { note: opts.note.trim() } : {}),
    ...(opts.pending ? { pending: true } : {}),
    takenAt: opts.takenAt,
    items,
    confirmedBy: opts.confirmedBy,
  };
}
