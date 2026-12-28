// Объём введения: доза × вес / концентрация. Единицы не угадываем: % и таблетки в мл не переводим.
import { isFixedMlUnit, isTabletUnit, tabMg } from './tablets';

export type VolumePer = 'dose' | 'hour';
export type Volume =
  | { ok: true; ml: number; per: VolumePer; text: string }
  | { ok: false; reason: string };

const num = (s: string | undefined | null): number | null => {
  const t = (s ?? '').trim().replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

/** «2», «2,5», «0,24», «0,084» — без лишних нулей. */
export function formatMl(n: number): string {
  const digits = n >= 1 ? 2 : n >= 0.01 ? 3 : 4;
  return n.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '').replace('.', ',');
}

function roundMl(n: number): number {
  return Math.round(n * 10000) / 10000;
}

type Substance = 'mg' | 'mcg' | 'U' | 'meq';

function substanceOf(unit: string): Substance | null {
  if (unit.startsWith('мг/')) return 'mg';
  if (unit.startsWith('мкг/')) return 'mcg';
  if (unit.startsWith('Ед/')) return 'U';
  if (unit.startsWith('мэкв/')) return 'meq';
  return null;
}

export type DoseUnitRx = { freqKind?: string; frequency?: string; doseUnit?: string; concUnit?: string };

const isCriRx = (rx: DoseUnitRx) => rx.freqKind === 'cri' || (rx.frequency ?? '').trim().toLowerCase() === 'cri';

/** Единица дозы по единице концентрации: Ед/мл → Ед/кг, мкг/мл → мкг/кг, мэкв/мл → мэкв/кг, мг/мл → мг/кг (CRI — в час). */
export function doseUnitForConc(concUnit: string | undefined, cri: boolean): string {
  const cu = (concUnit ?? '').trim().toLowerCase();
  const base = cu === 'ед/мл' ? 'Ед/кг' : cu === 'мкг/мл' ? 'мкг/кг' : cu === 'мэкв/мл' ? 'мэкв/кг' : cu === 'мг/мл' ? 'мг/кг' : '';
  return base && cri ? `${base}/ч` : base;
}

/** Единица дозы из справочника годится, если объём по ней считается при этой концентрации (мг ↔ мкг переводятся). */
export function unitFitsConc(unit: string, concUnit: string | undefined): boolean {
  const cu = (concUnit ?? '').trim().toLowerCase();
  if (!cu || cu === '%') return true;
  if (unit.startsWith('мл/')) return true;
  const ds = substanceOf(unit), cs = substanceOf(cu.replace(/^ед\//, 'Ед/'));
  if (!ds || !cs) return true;
  // Гидрокарбонат: доза в мэкв/кг, концентрация в справочнике мг/мл — единицу справочника не подменяем.
  if (ds === 'meq' && cs === 'mg') return true;
  return ds === cs || (ds === 'mg' && cs === 'mcg') || (ds === 'mcg' && cs === 'mg');
}

/**
 * Единица дозы назначения: выбранная врачом (rx.doseUnit) → справочник, если он сходится с концентрацией →
 * по единице концентрации → для болюса «мг/кг». CRI без единицы — '' (не угадываем).
 */
export function doseUnitOf(
  rx: DoseUnitRx,
  drug?: { bolusUnit?: string; criUnit?: string } | null,
): string {
  const own = (rx.doseUnit ?? '').trim();
  if (own) return own;
  const cri = isCriRx(rx);
  const fromDrug = ((cri ? drug?.criUnit : drug?.bolusUnit) ?? '').trim();
  if (fromDrug && unitFitsConc(fromDrug, rx.concUnit)) return fromDrug;
  const derived = doseUnitForConc(rx.concUnit, cri);
  if (fromDrug) return derived || fromDrug;
  if (cri) return derived;
  return derived || 'мг/кг';
}

/**
 * Миллилитры на введение или мл/ч для скорости.
 * null — считать нечего (нет дозы, таблетки).
 * ok: false — доза есть, но веса, концентрации или совпадения единиц не хватает.
 */
export function doseVolume(input: {
  dose: string;
  doseUnit: string;
  weightKg: number | null | undefined;
  concentration: string;
  concUnit: string;
}): Volume | null {
  if (isTabletUnit(input.concUnit)) return null;
  const dose = num(input.dose);
  if (dose == null || dose <= 0) return null;
  if (isFixedMlUnit(input.concUnit)) {
    const ml = roundMl(dose);
    return { ok: true, ml, per: 'dose', text: `${formatMl(ml)} мл` };
  }
  const unit = input.doseUnit.trim();
  if (!unit) return null;
  const w = input.weightKg;
  const needWeight = (): Volume | null => (w != null && w > 0 ? null : { ok: false, reason: 'чтобы посчитать мл, нужен вес дня' });

  if (unit === 'мл/кг') {
    const miss = needWeight(); if (miss) return miss;
    const ml = roundMl(dose * w!);
    return { ok: true, ml, per: 'dose', text: `${formatMl(ml)} мл` };
  }
  if (unit === 'мл/кг/ч') {
    const miss = needWeight(); if (miss) return miss;
    const ml = roundMl(dose * w!);
    return { ok: true, ml, per: 'hour', text: `${formatMl(ml)} мл/ч` };
  }
  if (unit === 'мл/кг/сут') {
    const miss = needWeight(); if (miss) return miss;
    const ml = roundMl(dose * w! / 24);
    return { ok: true, ml, per: 'hour', text: `${formatMl(ml)} мл/ч` };
  }

  const substance = substanceOf(unit);
  if (!substance) return null;
  const miss = needWeight(); if (miss) return miss;
  const concRaw = num(input.concentration);
  const cu = input.concUnit.trim();
  if (cu === '%') return { ok: false, reason: 'концентрация в % — укажите мг/мл, чтобы посчитать объём' };
  if (concRaw == null || concRaw <= 0) return { ok: false, reason: 'укажите концентрацию, чтобы посчитать мл' };

  const perHour = unit.endsWith('/ч') || unit.endsWith('/мин');
  const perKg = unit.endsWith('/мин') ? dose * 60 : dose;
  const total = perKg * w!;
  const cuL = cu.toLowerCase();
  let ml: number | null = null;
  if (substance === 'mg' && cuL === 'мг/мл') ml = total / concRaw;
  else if (substance === 'mg' && cuL === 'мкг/мл') ml = total * 1000 / concRaw;
  else if (substance === 'mcg' && cuL === 'мкг/мл') ml = total / concRaw;
  else if (substance === 'mcg' && cuL === 'мг/мл') ml = total / 1000 / concRaw;
  else if (substance === 'U' && cuL === 'ед/мл') ml = total / concRaw;
  else if (substance === 'meq' && cuL === 'мэкв/мл') ml = total / concRaw;
  else return { ok: false, reason: 'единицы дозы и концентрации не сходятся — объём не перевожу' };

  ml = roundMl(ml);
  if (!Number.isFinite(ml) || ml <= 0) return { ok: false, reason: 'объём не посчитан' };
  const per: VolumePer = perHour ? 'hour' : 'dose';
  return { ok: true, ml, per, text: per === 'hour' ? `${formatMl(ml)} мл/ч` : `${formatMl(ml)} мл` };
}

/** Объём назначения по сохранённой дозе. Таблетки — null. */
export function rxVolume(
  rx: { doseMgKg: string; concentration: string; concUnit: string; freqKind?: string; frequency?: string; doseUnit?: string },
  weightKg: number | null | undefined,
  drug?: { bolusUnit?: string; criUnit?: string } | null,
): Volume | null {
  if (isTabletUnit(rx.concUnit) || !rx.doseMgKg.trim()) return null;
  return doseVolume({
    dose: rx.doseMgKg,
    doseUnit: doseUnitOf(rx, drug),
    weightKg,
    concentration: rx.concentration,
    concUnit: rx.concUnit,
  });
}

/** Фактическая доза, которую ввели при отметке (мг, мкг, ЕД — на всё введение, не на кг). «мл» уже объём. */
export function givenVolume(amount: string, unit: string, concentration: string, concUnit: string): Volume | null {
  const u = unit.trim();
  if (u === 'мл') {
    const a = num(amount);
    if (a == null || a <= 0) return null;
    const ml = roundMl(a);
    return { ok: true, ml, per: 'dose', text: `${formatMl(ml)} мл` };
  }
  if (u === 'таб') return null;
  const mapped = u === 'мг' ? 'мг/кг' : u === 'мкг' ? 'мкг/кг' : (u === 'ЕД' || u === 'Ед') ? 'Ед/кг' : '';
  if (!mapped) return null;
  return doseVolume({ dose: amount, doseUnit: mapped, weightKg: 1, concentration, concUnit });
}

export type MarkDoseRx = { doseMgKg: string; concentration: string; concUnit: string; freqKind?: string; frequency?: string; doseUnit?: string; doseMg?: string; tabQty?: string };

/** Фактическая доза по назначению для отметки в один тап. Неизвестную дозу не придумываем. */
export function prescribedMarkDose(rx: MarkDoseRx, weightKg: number | null | undefined, drug?: { bolusUnit?: string; criUnit?: string } | null): { dose: string; unit: string } | null {
  if (isTabletUnit(rx.concUnit)) {
    const q = (rx.tabQty ?? '').trim().replace(/\s*таб\.?$/i, '').trim();
    if (q) return { dose: q, unit: 'таб' };
    const mg = tabMg(rx).replace(/\s*мг\.?$/i, '').trim();
    return mg ? { dose: mg, unit: 'мг' } : null;
  }
  const vol = rxVolume(rx, weightKg, drug);
  if (vol?.ok && vol.per === 'dose') return { dose: formatMl(vol.ml), unit: 'мл' };
  const text = (rx.doseMgKg ?? '').trim();
  if (!text) {
    const mg = (rx.doseMg ?? '').trim();
    return mg ? { dose: mg, unit: 'мг' } : null;
  }
  if (/[A-Za-zА-Яа-яЁё]/.test(text)) return { dose: text, unit: '' };
  const n = Number(text.replace(',', '.'));
  if (Number.isFinite(n) && n <= 0) return null;
  if (isFixedMlUnit(rx.concUnit)) return { dose: text, unit: 'мл' };
  const unit = doseUnitOf(rx, drug);
  // Единица CRI неизвестна — не подставляем другую.
  if (!unit) return null;
  return { dose: text, unit };
}

export const MARK_FRACTIONS = ['1/8', '1/6', '1/4', '1/3', '1/2', '3/4', '1'] as const;
export function fractionalDoseInput(unit: string, rx: Pick<MarkDoseRx, 'concUnit' | 'doseMgKg' | 'tabQty'>): boolean {
  const pieces = /таб|капс|шт/i;
  if (pieces.test(unit)) return true;
  const prescribed = `${rx.tabQty ?? ''} ${rx.doseMgKg ?? ''}`;
  if (pieces.test(rx.concUnit ?? '') || pieces.test(prescribed)) return unit === '';
  return /\d\s*[/⁄]\s*\d|[¼½¾⅓⅔⅛]/.test(prescribed);
}
