// Проверки документации ОРИТ: вес перед назначением, снимок введения, единица ИПС,
// анализы вне референса, полнота суток, противоречие пола и диагноза.
// Пункты 1–3 блокируют сохранение; 4–6 только предупреждают. Старые записи без новых полей открываются.
import type { LabItem, LabPanel } from './lab';
import { labRow, speciesKey } from './labBlank';
import { isFixedMlUnit, isTabletUnit } from './tablets';
import { canCalcDose } from './validate';
import type { MarkEvent, PatientDay, Prescription } from '../db/db';
// Типы записей — только для проверки; сохранение остаётся в db.ts.

export const WEIGHT_REQUIRED_MSG = 'Укажите вес пациента — без веса назначения сохранить нельзя';
export const RATE_UNIT_REQUIRED_MSG = 'Укажите единицу скорости (например мл/ч)';

/** Вес суток годится для назначений: число больше 0. */
export function dayWeightOk(weightKg: number | null | undefined): boolean {
  return canCalcDose(weightKg);
}

export function requireDayWeight(weightKg: number | null | undefined): string | null {
  return dayWeightOk(weightKg) ? null : WEIGHT_REQUIRED_MSG;
}

/** Последний вес суток из отметок. 0 и пустое считаются отсутствием веса. */
export function latestDayWeightKg(events: readonly Pick<MarkEvent, 'kind' | 'status' | 'value' | 'createdAt'>[]): number | null {
  const weights = events.filter(e => e.kind === 'weight' && e.status !== 'void').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const raw = weights[0]?.value;
  const n = typeof raw === 'string' || typeof raw === 'number' ? Number(String(raw).replace(',', '.')) : NaN;
  return dayWeightOk(n) ? n : null;
}

export interface RxGivenSnap {
  drug: string;
  dose: string;
  doseUnit: string;
  route: string;
}

/** Доза как в назначении: мг/кг, мкг/кг, мл или таблетки. */
export function rxDoseAsPrescribed(
  rx: Pick<Prescription, 'doseMgKg' | 'doseMg' | 'tabQty' | 'concUnit' | 'freqKind'>,
  drug?: { bolusUnit?: string; criUnit?: string } | null,
): { dose: string; doseUnit: string } {
  if (isTabletUnit(rx.concUnit)) {
    const mg = (rx.doseMg ?? '').trim();
    const qty = (rx.tabQty ?? '').trim();
    if (mg) return { dose: mg, doseUnit: 'мг' };
    if (qty) return { dose: qty, doseUnit: 'таб' };
    return { dose: '', doseUnit: 'мг' };
  }
  if (isFixedMlUnit(rx.concUnit)) return { dose: (rx.doseMgKg ?? '').trim(), doseUnit: 'мл' };
  const unit = ((rx.freqKind === 'cri' ? drug?.criUnit : drug?.bolusUnit) || 'мг/кг').trim() || 'мг/кг';
  return { dose: (rx.doseMgKg ?? '').trim(), doseUnit: unit };
}

export function snapshotRxGiven(
  rx: Pick<Prescription, 'drug' | 'doseMgKg' | 'doseMg' | 'tabQty' | 'concUnit' | 'route' | 'freqKind'>,
  drug?: { bolusUnit?: string; criUnit?: string } | null,
): RxGivenSnap {
  const d = rxDoseAsPrescribed(rx, drug);
  return { drug: rx.drug.trim(), dose: d.dose, doseUnit: d.doseUnit, route: (rx.route ?? '').trim() };
}

export function formatRxGiven(s: RxGivenSnap, timeHm: string): string {
  const dose = [s.dose, s.doseUnit].filter(Boolean).join(' ');
  return [s.drug, dose, s.route, timeHm].filter(Boolean).join(' · ');
}

/** Снимок с отметки; у старых отметок без поля — из текущего назначения. */
export function rxGivenOf(
  ev: Pick<MarkEvent, 'rxGiven' | 'time'>,
  rx: Pick<Prescription, 'drug' | 'doseMgKg' | 'doseMg' | 'tabQty' | 'concUnit' | 'route' | 'freqKind'> | undefined,
  drug?: { bolusUnit?: string; criUnit?: string } | null,
): RxGivenSnap | null {
  if (ev.rxGiven?.drug) return ev.rxGiven;
  if (!rx) return null;
  return snapshotRxGiven(rx, drug);
}

export function requireRateUnit(rateUnit: string | null | undefined): string | null {
  return (rateUnit ?? '').trim() ? null : RATE_UNIT_REQUIRED_MSG;
}

const FLAG_OUT = /^(H|HH|HI|HIGH|L|LL|LO|LOW|↑|↓)$/i;

export function labItemOutOfRef(item: Partial<LabItem>, analyzer: LabPanel['analyzer'] = 'other', species = ''): boolean {
  if (item.error) return false;
  const row = labRow(item, analyzer, speciesKey(species));
  if (row.status === 'high' || row.status === 'low') return true;
  return FLAG_OUT.test(String(item.flag ?? '').trim());
}

export function labPanelOutOfRef(panel: Partial<LabPanel> | undefined, species = ''): boolean {
  if (!panel || !Array.isArray(panel.items)) return false;
  const analyzer = (panel.analyzer ?? 'other') as LabPanel['analyzer'];
  return panel.items.some(it => it && labItemOutOfRef(it, analyzer, species));
}

export function labEventOutOfRef(e: Pick<MarkEvent, 'labs'> | undefined, species = ''): boolean {
  return !!e?.labs?.some(p => labPanelOutOfRef(p, species));
}

/** Вне референса и без комментария врача — запись сохранена, но остаётся помеченной. */
export function labEventNeedsComment(e: Pick<MarkEvent, 'labs' | 'labComment' | 'status'> | undefined, species = ''): boolean {
  if (!e || e.status === 'void') return false;
  return labEventOutOfRef(e, species) && !(e.labComment ?? '').trim();
}

export type DayCloseGapId = 'diary' | 'diagnosis' | 'plan' | 'recommendations';
export interface DayCloseGap { id: DayCloseGapId; label: string }

const GAP_LABEL: Record<DayCloseGapId, string> = {
  diary: 'дневник',
  diagnosis: 'диагноз',
  plan: 'план',
  recommendations: 'рекомендации',
};

/** Дневник: поле суток или хотя бы одна заметка по состоянию / старый комментарий смены. */
export function dayHasDiary(day: Pick<PatientDay, 'diary' | 'handoverNote'>, notes: readonly { text?: string }[] = []): boolean {
  if ((day.diary ?? '').trim()) return true;
  if ((day.handoverNote ?? '').trim()) return true;
  return notes.some(n => (n.text ?? '').trim());
}

/** Диагноз: новое поле или прежние «Проблемы». */
export function dayDiagnosisText(day: Pick<PatientDay, 'diagnosis' | 'problems'>): string {
  return (day.diagnosis ?? '').trim() || (day.problems ?? '').trim();
}

export function dayCloseGaps(
  day: Pick<PatientDay, 'diary' | 'handoverNote' | 'diagnosis' | 'problems' | 'plan' | 'recommendations'>,
  notes: readonly { text?: string }[] = [],
): DayCloseGap[] {
  const missing: DayCloseGap[] = [];
  if (!dayHasDiary(day, notes)) missing.push({ id: 'diary', label: GAP_LABEL.diary });
  if (!dayDiagnosisText(day)) missing.push({ id: 'diagnosis', label: GAP_LABEL.diagnosis });
  if (!(day.plan ?? '').trim()) missing.push({ id: 'plan', label: GAP_LABEL.plan });
  if (!(day.recommendations ?? '').trim()) missing.push({ id: 'recommendations', label: GAP_LABEL.recommendations });
  return missing;
}

export type PatientSex = 'male' | 'female' | '';

export function normalizeSex(raw: string | null | undefined): PatientSex {
  const s = (raw ?? '').trim().toLowerCase();
  if (s === 'male' || s === 'm' || s === 'мужской' || s === 'самец' || s === 'кобель' || s === 'кот') return 'male';
  if (s === 'female' || s === 'f' || s === 'женский' || s === 'самка' || s === 'сука' || s === 'кошка') return 'female';
  return '';
}

export function sexLabel(sex: PatientSex | string | undefined): string {
  const n = normalizeSex(sex);
  return n === 'male' ? 'мужской' : n === 'female' ? 'женский' : '';
}

const MALE_DX = /предстательн|простат|семенник|яичк|орхит|крипторх|семенн\w*\s*канатик/i;
const FEMALE_DX = /матк|яичник|пиометр|эндометрит|оварио|вагинит|метрит/i;

export interface SexDxHint { text: string }

/** Подсказка, ничего не исправляет. Пустой пол или диагноз — без подсказки. */
export function sexDiagnosisHint(sex: string | null | undefined, diagnosisText: string): SexDxHint | null {
  const n = normalizeSex(sex);
  const t = (diagnosisText ?? '').trim();
  if (!n || !t) return null;
  if (n === 'female' && MALE_DX.test(t)) {
    return { text: 'Пол женский, а в диагнозе есть признаки мужских органов (предстательная железа или семенник). Проверьте запись.' };
  }
  if (n === 'male' && FEMALE_DX.test(t)) {
    return { text: 'Пол мужской, а в диагнозе есть признаки матки, яичников или пиометры. Проверьте запись.' };
  }
  return null;
}

export function diagnosisBlob(day: Pick<PatientDay, 'diagnosis' | 'problems' | 'chronic'>, extra = ''): string {
  return [day.diagnosis, day.problems, day.chronic, extra].filter(Boolean).join(' ');
}
