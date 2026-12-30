import { clinicClock } from './day';
// Мастер жидкостной терапии в листе ОРИТ. Источник: 2024 AAHA Fluid Therapy Guidelines for Dogs and Cats (Pardo et al., JAAHA 2024;60:131–163).
// Все признаки, дозы и формулы — только из этого гайда, со ссылкой на страницу и таблицу.
// Хранение: события kind:'fluid' в таблице events (только добавление, схема сервера не меняется), rowId — id плана (один план на лист суток).
import type { MarkEvent } from '../db/db';

export const FLUID_SOURCE = 'AAHA 2024 Fluid Therapy Guidelines, JAAHA 60:131–163';
export type FluidSpecies = 'dog' | 'cat';
export const speciesOf = (species: string | undefined, normGroup?: string): FluidSpecies | null => {
  if (normGroup === 'cat' || normGroup === 'kitten') return 'cat';
  if (normGroup === 'dog' || normGroup === 'puppy') return 'dog';
  const s = (species ?? '').trim().toLowerCase();
  if (s.startsWith('кош')) return 'cat';
  if (s.startsWith('соб')) return 'dog';
  return null;
};

// ───────── Шаг 0. Оценка ОЦК ─────────
/** Табл. 1, с. 136 — оценка внутрисосудистого объёма, столбец «Hypovolemia». */
export const T1_HYPOVOLEMIA: { criteria: string; text: string }[] = [
  { criteria: 'Анамнез', text: 'рвота, диарея, снижение потребления воды, анорексия или гипорексия, дыхательные нарушения, лихорадка, кровопотеря и кровотечение' },
  { criteria: 'Осмотр', text: 'см. табл. 2; может быть тяжёлая дегидратация (>12%); может быть кровотечение (кровоизлияния, экхимозы и т. п.)' },
  { criteria: 'АД или ЭКГ', text: 'гипотензия, аритмия' },
  { criteria: 'Лабораторно', text: 'гиперлактатемия, метаболический ацидоз, острая анемия, гипопротеинемия (может быть вторичной к кровотечению)' },
  { criteria: 'Визуализация', text: 'микрокардия, узкая каудальная полая вена, индекс коллабирования каудальной полой вены >27%' },
];
export const T1_HYPERVOLEMIA_HINT = 'Признаки гиперволемии (табл. 1): скачущий пульс, новые шумы в сердце, влажные хрипы, глазная / носовая секреция, набухание яремных вен, периферические отёки; аритмия; гемодилюция Ht, мочевины и электролитов; расширение брюшных вен, индекс коллабирования КПВ <27%, плевральный выпот, асцит, забрюшинный выпот, выпот в перикарде.';

export type ShockStage = 'compensatory' | 'early' | 'late';
export const STAGE_LABEL: Record<ShockStage, string> = { compensatory: 'компенсаторная', early: 'ранняя декомпенсированная', late: 'поздняя декомпенсированная' };
export const STAGE_ORDER: ShockStage[] = ['compensatory', 'early', 'late'];
export interface ShockParam { id: string; label: string; cells: Record<ShockStage, string> }
/** Табл. 2, с. 136 — стадии и клинические признаки гиповолемического шока. Текст ячеек переведён дословно. */
export const SHOCK_TABLE: Record<FluidSpecies, ShockParam[]> = {
  dog: [
    { id: 'hr', label: 'ЧСС', cells: { compensatory: 'в норме или повышена', early: 'повышена', late: 'в норме или снижена' } },
    { id: 'crt', label: 'СНК', cells: { compensatory: '1–2 с', early: '>2 с', late: '>2 с или нет' } },
    { id: 'mm', label: 'Цвет слизистых', cells: { compensatory: 'нормальные или красные', early: 'бледные или белые', late: 'белые' } },
    { id: 'pulse', label: 'Периферический пульс', cells: { compensatory: 'скачущий', early: 'слабый', late: 'отсутствует' } },
    { id: 'bp', label: 'Периферическое АД', cells: { compensatory: 'в норме или повышено', early: 'в норме или снижено', late: 'низкое или не определяется' } },
    { id: 'extr', label: 'Конечности', cells: { compensatory: 'нормальной температуры на ощупь', early: 'прохладные на ощупь', late: 'прохладные или холодные на ощупь' } },
    { id: 'temp', label: 'Температура тела', cells: { compensatory: 'гипо-, гипертермия или нормотермия', early: 'гипо-, гипертермия или нормотермия', late: 'гипо-, гипертермия или нормотермия' } },
  ],
  cat: [
    { id: 'hr', label: 'ЧСС', cells: { compensatory: '', early: 'в норме или снижена', late: 'снижена' } },
    { id: 'crt', label: 'СНК', cells: { compensatory: '', early: '>2 с', late: '>2 с или нет' } },
    { id: 'mm', label: 'Цвет слизистых', cells: { compensatory: '', early: 'бледные', late: 'белые' } },
    { id: 'pulse', label: 'Периферический пульс', cells: { compensatory: '', early: 'слабый', late: 'отсутствует' } },
    { id: 'bp', label: 'Периферическое АД', cells: { compensatory: '', early: 'низкое', late: 'низкое или не определяется' } },
    { id: 'extr', label: 'Конечности', cells: { compensatory: '', early: 'прохладные на ощупь', late: 'прохладные или холодные на ощупь' } },
    { id: 'temp', label: 'Температура тела', cells: { compensatory: '', early: 'гипотермия', late: 'гипотермия' } },
  ],
};
export const CAT_COMPENSATORY_NOTE = 'Кошки, компенсаторная стадия: «распознаётся редко (длится от секунд до нескольких минут)» (табл. 2).';

export interface StageSuggestion { stage: ShockStage | null; scores: Record<ShockStage, number>; tie: boolean }
/**
 * Подсказка стадии по отмеченным ячейкам табл. 2: для каждого параметра врач отмечает, какая ячейка совпадает с пациентом.
 * Стадия — та, у которой больше всего совпадений. При равенстве или без отметок стадия не предлагается. Решение всегда за врачом.
 */
export function suggestStage(sp: FluidSpecies, picks: Record<string, ShockStage[]>): StageSuggestion {
  const scores: Record<ShockStage, number> = { compensatory: 0, early: 0, late: 0 };
  for (const p of SHOCK_TABLE[sp]) for (const s of picks[p.id] ?? []) if (p.cells[s]) scores[s]++;
  const max = Math.max(scores.compensatory, scores.early, scores.late);
  if (max === 0) return { stage: null, scores, tie: false };
  const best = STAGE_ORDER.filter(s => scores[s] === max);
  return best.length === 1 ? { stage: best[0], scores, tie: false } : { stage: null, scores, tie: true };
}

/** Ресусцитация: табл. 7, с. 140 и табл. 9, с. 142 — изотонический кристаллоид кошке 5–10, собаке 15–20 мл/кг за 15 мин. */
export const BOLUS_MLKG: Record<FluidSpecies, [number, number]> = { cat: [5, 10], dog: [15, 20] };
export const BOLUS_MINUTES = 15;
export const BOLUS_TEXT: Record<FluidSpecies, string> = { cat: '5–10 мл/кг', dog: '15–20 мл/кг' };
export function bolusRangeMl(sp: FluidSpecies, weightKg: number | null): [number, number] | null {
  if (!weightKg || !(weightKg > 0)) return null;
  const [a, b] = BOLUS_MLKG[sp];
  return [round1(a * weightKg), round1(b * weightKg)];
}
/** Табл. 6, с. 137. */
export const CAT_OVERLOAD_NOTE = 'Кошки в гиповолемическом шоке: при сходной стратегии ресусцитации кошки более склонны к гиперволемии и гипергидратации, чем собаки (табл. 6, с. 137).';
/** Табл. 7, с. 140, «End points». */
export const PERFUSION_ENDPOINTS = 'улучшение ЧСС, СНК, АД и ментального статуса';

// ───────── Шаг 1. Дегидратация, табл. 3, с. 137 ─────────
export interface DehydLevel { id: string; label: string; signs: string[] }
export const DEHYD_LEVELS: DehydLevel[] = [
  { id: '<5', label: '<5%', signs: ['изменений не видно'] },
  { id: '5-6', label: '5–6%', signs: ['небольшое изменение тургора'] },
  { id: '6-8', label: '6–8%', signs: ['тургор слегка снижен', 'слизистые сухие'] },
  { id: '8-10', label: '8–10%', signs: ['тургор явно снижен', 'глаза запавшие'] },
  { id: '10-12', label: '10–12%', signs: ['кожная складка не расправляется', 'роговица тусклая', 'признаки гиповолемии'] },
  { id: '>12', label: '>12%', signs: ['гиповолемический шок'] },
];
export const DEHYD_ESTIMATE_NOTE = 'только оценка: связь между признаками и степенью дегидратации сильно варьирует (табл. 3)';
export const DEHYD_HINTS = [
  'сухость слизистых бывает при ОПП/ХБП без дегидратации',
  'запавшие глаза могут появиться уже при 10–12%',
];

// ───────── Шаг 2. Расчёт, табл. 9, с. 142 ─────────
export type MaintFormula = 'a' | 'b' | 'c';
export const FORMULA_LABEL: Record<FluidSpecies, Record<MaintFormula, string>> = {
  dog: { a: '60 мл/кг/сут', b: '132 × вес^0,75', c: '30 × вес + 70' },
  cat: { a: '40 мл/кг/сут', b: '80 × вес^0,75', c: '30 × вес + 70' },
};
export const PEDIATRIC_FACTOR: Record<FluidSpecies, number> = { dog: 3, cat: 2.5 };
export const FORMULA_NOTE = 'Есть несколько формул расчёта поддержки; данных, что одна лучше другой, нет (с. 140).';
export function maintenanceMlDay(sp: FluidSpecies, weightKg: number, f: MaintFormula, pediatric: boolean): number {
  let v: number;
  if (f === 'a') v = (sp === 'dog' ? 60 : 40) * weightKg;
  else if (f === 'b') v = (sp === 'dog' ? 132 : 80) * Math.pow(weightKg, 0.75);
  else v = 30 * weightKg + 70;
  return v * (pediatric ? PEDIATRIC_FACTOR[sp] : 1);
}
/** Дефицит (л) = вес (кг) × % дегидратации (десятичная дробь), табл. 9. */
export function deficitMl(weightKg: number, pct: number): number { return weightKg * (pct / 100) * 1000; }
export interface PlanInput { weightKg: number; dehydPct: number; rehydHours: 12 | 24; lossesMl: number; lossesHours: number; maintMlDay: number }
export interface PlanResult { deficitMl: number; rehydMlH: number; maintMlH: number; lossesMlH: number; totalMlH: number }
/** Итог = скорость регидратации + текущие потери + поддержка (с. 140, «Total Fluid Requirement»). */
export function fluidPlan(i: PlanInput): PlanResult {
  const def = deficitMl(i.weightKg, i.dehydPct);
  const rehydMlH = def / i.rehydHours;
  const maintMlH = i.maintMlDay / 24;
  const lossesMlH = i.lossesHours > 0 ? i.lossesMl / i.lossesHours : 0;
  return { deficitMl: def, rehydMlH, maintMlH, lossesMlH, totalMlH: rehydMlH + maintMlH + lossesMlH };
}

// ───────── Шаг 4. Контроль, табл. 4, с. 137 ─────────
export const MONITOR_PARAMS: { id: string; label: string }[] = [
  { id: 'turgor', label: 'Тургор кожи' },
  { id: 'mm', label: 'Влажность слизистых' },
  { id: 'pcv', label: 'Гематокрит (Ht)' },
  { id: 'tp', label: 'Общий белок' },
  { id: 'bun', label: 'Мочевина' },
  { id: 'uosm', label: 'Осмоляльность мочи' },
  { id: 'usg', label: 'Удельный вес мочи' },
];

export const round1 = (n: number) => Math.round(n * 10) / 10;
export const fmt = (n: number | null | undefined, d = 1) => n == null || !isFinite(n) ? '—' : (Math.round(n * 10 ** d) / 10 ** d).toString().replace('.', ',');

// ───────── Записи ─────────
export type FluidOp = 'bcc' | 'bolusAccept' | 'bolus' | 'perf' | 'dehyd' | 'calc' | 'infusion' | 'control' | 'reassess';
export interface BccData {
  species: FluidSpecies; weightKg: number | null;
  /** Отмеченные ячейки табл. 2: параметр → стадии. */
  picks: Record<string, ShockStage[]>;
  /** Отмеченные критерии табл. 1. */
  t1: string[];
  suggested: ShockStage | null;
  /** Стадия, подтверждённая врачом; 'none' — врач указал, что признаков гиповолемии нет. */
  confirmed: ShockStage | 'none';
  confirmedBy: string; confirmedAt: string; recheck?: boolean;
}
export interface BolusAcceptData { species: FluidSpecies; weightKg: number; rangeMl: [number, number]; acceptedBy: string; acceptedAt: string }
export interface BolusData { solution: string; ml: number; minutes: number; startAt: string; by: string; repeat: boolean; rangeMl: [number, number] | null }
export type PerfResult = 'normal' | 'improved' | 'notImproved';
export interface PerfData { result: PerfResult; note: string; by: string; at: string; bolusId: string }
export interface DehydData { checked: string[]; suggested: string | null; pct: number; pctLabel: string; confirmedBy: string; confirmedAt: string; recheck?: boolean }
export interface CalcData {
  weightKg: number; dehydPct: number; rehydHours: 12 | 24; lossesMl: number; lossesHours: number;
  species: FluidSpecies; formula: MaintFormula; formulaLabel: string; pediatric: boolean; maintMlDay: number;
  result: PlanResult; by: string; at: string;
}
export interface InfusionAssignData { infusionId: string; solution: string; rateMlH: number; calcMlH: number | null; startAt: string; by: string }
export interface ControlData { dueAt: string; by: string; at: string }
export interface ReassessData { params: Record<string, string>; note: string; by: string; at: string; nextDueAt: string | null }
export type FluidData = BccData | BolusAcceptData | BolusData | PerfData | DehydData | CalcData | InfusionAssignData | ControlData | ReassessData;
export interface FluidMeta { v: 1; op: FluidOp; data: FluidData; src: string }

export const isFluidEv = (e: MarkEvent): e is MarkEvent & { fluid: FluidMeta } => e.kind === 'fluid' && !!e.fluid && typeof e.fluid === 'object' && !!e.fluid.op;

export interface FluidStep { id: string; op: FluidOp; data: FluidData; time: string; createdAt: string; by: string; dayId: string }
export interface FluidPlan { id: string; dayId: string; steps: FluidStep[] }

export function buildFluidPlans(events: readonly MarkEvent[]): FluidPlan[] {
  const m = new Map<string, FluidStep[]>();
  events.forEach(e => {
    if (!isFluidEv(e)) return;
    const l = m.get(e.rowId) ?? [];
    l.push({ id: e.id, op: e.fluid.op, data: e.fluid.data, time: e.time, createdAt: e.createdAt, by: e.authorInitials, dayId: e.patientDayId });
    m.set(e.rowId, l);
  });
  return [...m.entries()].map(([id, steps]) => {
    steps.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { id, dayId: steps[0].dayId, steps };
  });
}

export const lastOf = <T extends FluidData = FluidData>(p: FluidPlan | null | undefined, op: FluidOp): (FluidStep & { data: T }) | null => {
  if (!p) return null;
  for (let i = p.steps.length - 1; i >= 0; i--) if (p.steps[i].op === op) return p.steps[i] as FluidStep & { data: T };
  return null;
};

export type FluidReminder = { kind: 'perf'; at: number; bolusId: string; text: string } | { kind: 'control'; at: number; text: string };
/** Напоминания плана: переоценить перфузию по окончании болюса (через его длительность); переоценка жидкостного статуса в назначенное врачом время. */
export function fluidReminders(p: FluidPlan | null | undefined, now: Date): FluidReminder[] {
  if (!p) return [];
  const out: FluidReminder[] = [];
  const boluses = p.steps.filter(s => s.op === 'bolus');
  const lastBolus = boluses[boluses.length - 1];
  if (lastBolus) {
    const b = lastBolus.data as BolusData;
    const assessed = p.steps.some(s => s.op === 'perf' && (s.data as PerfData).bolusId === lastBolus.id);
    const end = new Date(b.startAt).getTime() + b.minutes * 60000;
    if (!assessed && now.getTime() >= end) out.push({ kind: 'perf', at: end, bolusId: lastBolus.id, text: 'Переоценить перфузию после болюса' });
  }
  let due: number | null = null;
  for (const s of p.steps) {
    if (s.op === 'control') due = new Date((s.data as ControlData).dueAt).getTime();
    if (s.op === 'reassess') { const n = (s.data as ReassessData).nextDueAt; due = n ? new Date(n).getTime() : null; }
  }
  if (due != null && now.getTime() >= due) out.push({ kind: 'control', at: due, text: 'Переоценка жидкостного статуса' });
  return out;
}

const dt = (iso: string) => { const d = new Date(iso); return `${String(clinicClock(d).getDate()).padStart(2, '0')}.${String(clinicClock(d).getMonth() + 1).padStart(2, '0')} ${String(clinicClock(d).getHours()).padStart(2, '0')}:${String(clinicClock(d).getMinutes()).padStart(2, '0')}`; };
export const PERF_LABEL: Record<PerfResult, string> = { normal: 'показатели нормализовались', improved: 'лучше, но не норма', notImproved: 'без улучшения' };

/** Строки для карточки и PDF: каждая запись плана с аудитом. */
export function fluidStepLines(s: FluidStep): string[] {
  const head = `${dt(s.time)} · ${s.by}`;
  switch (s.op) {
    case 'bcc': {
      const d = s.data as BccData;
      const picks = SHOCK_TABLE[d.species].flatMap(p => (d.picks[p.id] ?? []).filter(st => p.cells[st]).map(st => `${p.label}: ${p.cells[st]}`));
      return [`${head} · Оценка ОЦК${d.recheck ? ' (повторно)' : ''}: ${d.confirmed === 'none' ? 'признаков гиповолемии нет' : 'стадия — ' + STAGE_LABEL[d.confirmed]} · подтвердил ${d.confirmedBy}, ${dt(d.confirmedAt)}`,
        `Отмечено (табл. 2, с. 136): ${picks.join('; ') || '—'}${d.t1.length ? ` · табл. 1: ${d.t1.join('; ')}` : ''} · предложено программой: ${d.suggested ? STAGE_LABEL[d.suggested] : '—'}`];
    }
    case 'bolusAccept': {
      const d = s.data as BolusAcceptData;
      return [`${head} · Рекомендация болюса принята: изотонический кристаллоид ${BOLUS_TEXT[d.species]} за ${BOLUS_MINUTES} мин = ${fmt(d.rangeMl[0])}–${fmt(d.rangeMl[1])} мл при весе ${fmt(d.weightKg, 2)} кг · принял ${d.acceptedBy} (AAHA 2024, табл. 9, с. 142)`];
    }
    case 'bolus': {
      const d = s.data as BolusData;
      return [`${head} · Болюс${d.repeat ? ' (повторный)' : ''}: ${d.solution || '—'}, ${fmt(d.ml)} мл за ${d.minutes} мин, начало ${dt(d.startAt)}${d.rangeMl ? ` · рекомендация ${fmt(d.rangeMl[0])}–${fmt(d.rangeMl[1])} мл` : ''}`];
    }
    case 'perf': {
      const d = s.data as PerfData;
      return [`${head} · Перфузия после болюса: ${PERF_LABEL[d.result]}${d.note ? ' · ' + d.note : ''} (конечные точки: ${PERFUSION_ENDPOINTS}; табл. 7, с. 140)`];
    }
    case 'dehyd': {
      const d = s.data as DehydData;
      const signs = d.checked.flatMap(id => { const l = DEHYD_LEVELS.find(x => x.id === id); return l ? [`${l.label}: ${l.signs.join(', ')}`] : []; });
      return [`${head} · Дегидратация${d.recheck ? ' (повторно)' : ''}: ${d.pctLabel} · подтвердил ${d.confirmedBy}, ${dt(d.confirmedAt)} · отмечено: ${signs.join('; ') || '—'} · предложено: ${d.suggested ?? '—'} (табл. 3, с. 137, только оценка)`];
    }
    case 'calc': {
      const d = s.data as CalcData, r = d.result;
      return [`${head} · Расчёт: вес ${fmt(d.weightKg, 2)} кг, дегидратация ${fmt(d.dehydPct)}% → дефицит ${fmt(r.deficitMl)} мл за ${d.rehydHours} ч = ${fmt(r.rehydMlH)} мл/ч; поддержка ${d.formulaLabel}${d.pediatric ? (d.species === 'dog' ? ' × 3 (щенок)' : ' × 2,5 (котёнок)') : ''} = ${fmt(d.maintMlDay)} мл/сут = ${fmt(r.maintMlH)} мл/ч; потери ${fmt(d.lossesMl)} мл за ${fmt(d.lossesHours)} ч = ${fmt(r.lossesMlH)} мл/ч`,
        `Итого ${fmt(r.totalMlH)} мл/ч (табл. 9, с. 142)`];
    }
    case 'infusion': {
      const d = s.data as InfusionAssignData;
      return [`${head} · Назначена инфузия: ${d.solution}, ${fmt(d.rateMlH)} мл/ч, старт ${dt(d.startAt)}${d.calcMlH != null && Math.abs(d.calcMlH - d.rateMlH) > 0.05 ? ` (расчёт ${fmt(d.calcMlH)} мл/ч, изменено врачом)` : ''}`];
    }
    case 'control': {
      const d = s.data as ControlData;
      return [`${head} · Переоценка жидкостного статуса назначена на ${dt(d.dueAt)}`];
    }
    case 'reassess': {
      const d = s.data as ReassessData;
      const ps = MONITOR_PARAMS.filter(p => (d.params[p.id] ?? '').trim()).map(p => `${p.label}: ${d.params[p.id].trim()}`);
      return [`${head} · Переоценка: ${ps.join('; ') || '—'}${d.note ? ' · ' + d.note : ''}${d.nextDueAt ? ` · следующая ${dt(d.nextDueAt)}` : ''} (табл. 4, с. 137)`];
    }
  }
  return [];
}
