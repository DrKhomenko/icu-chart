import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  CSU_REASSESS_FOOTNOTE, DOCTOR_DECIDES, FGS_ATTRIBUTION, MGCS_CAT_FOOTNOTE, SCALES,
  eventSummary, formatTotal, painScalesFor, patientSpecies, resultDetails, scaleById, scalesForSpecies, scoreAssessment, severityTone, thresholdFootnotes, thresholdFor,
} from './scales';
import { stoolScoreOf, stoolValue } from './stoolScore';
import { addEvent, createPatientDay, db } from '../db/db';

const ids = () => SCALES.map(s => s.id);

describe('справочник шкал', () => {
  it('ровно 7 утверждённых шкал, тексты из json, без рисунков', () => {
    expect(ids().sort()).toEqual([
      'csu_canine_acute_pain', 'csu_feline_acute_pain', 'feline_grimace_scale',
      'modified_glasgow_coma_scale', 'purina_fecal_score_7', 'wsava_bcs_cat_9', 'wsava_bcs_dog_9',
    ].sort());
    expect(SCALES.every(s => s.name_ru && s.source.citation && s.items.length)).toBe(true);
    expect(SCALES.every(s => !('images' in s) || !(s as { images?: unknown }).images)).toBe(true);
  });

  it('выбор шкалы по виду: собаке CSU/BCS собаки, кошке — кошачьи; стул обеим; mGCS обеим со сноской', () => {
    expect(patientSpecies('собака')).toBe('dog');
    expect(patientSpecies('кошка')).toBe('cat');
    const dog = scalesForSpecies('собака').map(s => s.id);
    const cat = scalesForSpecies('кошка').map(s => s.id);
    expect(dog).toContain('csu_canine_acute_pain');
    expect(dog).not.toContain('csu_feline_acute_pain');
    expect(dog).toContain('wsava_bcs_dog_9');
    expect(dog).not.toContain('feline_grimace_scale');
    expect(cat).toContain('csu_feline_acute_pain');
    expect(cat).toContain('feline_grimace_scale');
    expect(cat).toContain('wsava_bcs_cat_9');
    expect(cat).not.toContain('csu_canine_acute_pain');
    expect(dog).toContain('purina_fecal_score_7');
    expect(cat).toContain('purina_fecal_score_7');
    expect(dog).toContain('modified_glasgow_coma_scale');
    expect(cat).toContain('modified_glasgow_coma_scale');
  });
});

describe('подсчёт и пороги — только из json', () => {
  it('CSU: одна строка 0–4; с 2 баллов сноска «пересмотреть анальгезию»', () => {
    const s = scaleById('csu_canine_acute_pain')!;
    expect(scoreAssessment(s, {}).total).toBeNull();
    expect(scoreAssessment(s, { behavior: 1 }).total).toBe(1);
    expect(thresholdFootnotes(s, 1)).not.toContain(CSU_REASSESS_FOOTNOTE);
    expect(thresholdFootnotes(s, 2)).toContain(CSU_REASSESS_FOOTNOTE);
    expect(thresholdFor(s, 2)?.meaning_ru).toMatch(/пересмотреть план анальгезии/i);
    expect(scoreAssessment(s, { behavior: 0 }, 'sleeping').total).toBeNull();
    expect(s.totalMin).toBe(0); expect(s.totalMax).toBe(4);
  });

  it('FGS: сумма видимых AU / (2×N), порог > 0,39; источник Evangelista CC BY 4.0', () => {
    const s = scaleById('feline_grimace_scale')!;
    expect(FGS_ATTRIBUTION).toBe('Evangelista et al. 2019, CC BY 4.0');
    expect(s.source.citation).toMatch(/Evangelista/);
    const ids = s.items.map(i => i.id);
    const five: Record<string, number | null> = { [ids[0]]: 1, [ids[1]]: 1, [ids[2]]: 1, [ids[3]]: 1, [ids[4]]: 0 }; // 4/10 = 0.4 > 0.39
    const a = scoreAssessment(s, five);
    expect(a.total).toBe(4); expect(a.totalMax).toBe(10); expect(a.normalized).toBeCloseTo(0.4); expect(a.aboveCutoff).toBe(true);
    const low = scoreAssessment(s, { [ids[0]]: 0, [ids[1]]: 0, [ids[2]]: 1, [ids[3]]: 1, [ids[4]]: 1 }); // 3/10=0.3
    expect(low.total).toBe(3); expect(low.aboveCutoff).toBe(false);
    // одна AU не оценена: 3/8 = 0.375 ≤ 0.39; 4/8 = 0.5
    const part: Record<string, number | null> = { [ids[0]]: 1, [ids[1]]: 1, [ids[2]]: 1, [ids[3]]: null, [ids[4]]: 0 };
    const p = scoreAssessment(s, part);
    expect(p.total).toBe(3); expect(p.totalMax).toBe(8); expect(p.normalized).toBeCloseTo(0.375); expect(p.aboveCutoff).toBe(false);
    const partHi = scoreAssessment(s, { ...part, [ids[4]]: 1 });
    expect(partHi.total).toBe(4); expect(partHi.normalized).toBe(0.5); expect(partHi.aboveCutoff).toBe(true);
  });

  it('mGCS: сумма трёх разделов 3–18, градации 3–8 / 9–14 / 15–18, сноска про кошек', () => {
    const s = scaleById('modified_glasgow_coma_scale')!;
    const [a, b, c] = s.items.map(i => i.id);
    const grave = scoreAssessment(s, { [a]: 2, [b]: 2, [c]: 2 });
    expect(grave.total).toBe(6);
    expect(thresholdFor(s, 6)?.meaning_ru).toMatch(/Тяжёл/i);
    expect(thresholdFor(s, 10)?.meaning_ru).toMatch(/Осторожн/i);
    expect(thresholdFor(s, 16)?.meaning_ru).toMatch(/Благоприятн/i);
    expect(thresholdFootnotes(s, 10, 'кошка')).toContain(MGCS_CAT_FOOTNOTE);
    expect(thresholdFootnotes(s, 10, 'собака')).not.toContain(MGCS_CAT_FOOTNOTE);
    expect(thresholdFootnotes(s, 10)).not.toContain(MGCS_CAT_FOOTNOTE);
    expect(s.species_note_ru).toMatch(/валидац/i);
    expect(scoreAssessment(s, { [a]: 6, [b]: 6 }).total).toBeNull();
  });

  it('WSAVA BCS собака 4–5 идеал; кошка идеал 5, сноска про 6/9', () => {
    const dog = scaleById('wsava_bcs_dog_9')!;
    const cat = scaleById('wsava_bcs_cat_9')!;
    expect(scoreAssessment(dog, { bcs: 5 }).total).toBe(5);
    expect(thresholdFor(dog, 5)?.meaning_ru).toMatch(/Идеал/);
    expect(thresholdFor(dog, 2)?.meaning_ru).toMatch(/Ниже идеала/);
    expect(thresholdFor(cat, 5)?.meaning_ru).toMatch(/Идеал/);
    expect(thresholdFor(cat, 4)?.meaning_ru).toMatch(/Ниже идеала/);
    expect(thresholdFootnotes(cat, 6).some(x => /6\/9/.test(x))).toBe(true);
    expect(thresholdFootnotes(cat, 5).some(x => /6\/9/.test(x))).toBe(false);
  });

  it('Purina: 2–3 норма, 1 и 4–7 — смена рациона из json', () => {
    const s = scaleById('purina_fecal_score_7')!;
    expect(thresholdFor(s, 2)?.meaning_ru).toMatch(/Норма/);
    expect(thresholdFor(s, 1)?.meaning_ru).toMatch(/смену рациона/);
    expect(thresholdFor(s, 5)?.meaning_ru).toMatch(/смену рациона/);
    expect(scoreAssessment(s, { fecal_consistency: 7 }).total).toBe(7);
  });

  it('пометка «решение принимает врач» и сводка события не выдумывают баллы', () => {
    expect(DOCTOR_DECIDES).toMatch(/Решение принимает врач/);
    const s = scaleById('csu_canine_acute_pain')!;
    const a = scoreAssessment(s, { behavior: 3 });
    const text = eventSummary(s, a);
    expect(text).toMatch(/3\/4/);
    expect(text).toContain(CSU_REASSESS_FOOTNOTE);
    expect(formatTotal(s, scoreAssessment(s, {}))).toBe('не завершена');
  });
});


describe('сохранение оценки как event.kind = scale', () => {
  it('пишется в сутки со временем, старый kind не ломается, повторы не затирают прошлую запись', async () => {
    const day = await createPatientDay({ code: 'С-Ш1', name: 'Рекс', species: 'собака' }, '2026-11-27', {});
    const s = scaleById('csu_canine_acute_pain')!;
    const a = scoreAssessment(s, { behavior: 2 });
    const e1 = await addEvent({ patientDayId: day.id, kind: 'scale', rowId: s.id, slot: 4, time: '2026-11-27T14:10:00.000Z', value: eventSummary(s, a), status: 'done', authorInitials: 'АК', scale: a });
    const e2 = await addEvent({ patientDayId: day.id, kind: 'scale', rowId: s.id, slot: 8, time: '2026-11-27T18:05:00.000Z', value: eventSummary(s, a), status: 'done', authorInitials: 'ИП', scale: a });
    const all = await db.events.where('patientDayId').equals(day.id).toArray();
    expect(all.filter(e => e.kind === 'scale')).toHaveLength(2);
    expect(e1.id).not.toBe(e2.id);
    expect(e1.scale?.total).toBe(2);
    expect(String(e1.value)).toContain(CSU_REASSESS_FOOTNOTE);
    expect(e1.time).toBe('2026-11-27T14:10:00.000Z');
  });
});


describe('правки Клиники до выкладки', () => {
  it('threshold_note_ru и caveats_ru не попадают в итог и историю оценок ни на одной из 7 шкал', () => {
    const markers = ['арифметика составителя', 'статьи не читались', 'сами статьи в этой работе не читались', 'В модуле лучше показывать', 'ВНИМАНИЕ: в текстовом слое PDF', 'не открыт, поэтому где именно'];
    for (const scale of SCALES) {
      const answers: Record<string, number | null> = {};
      if (scale.scoring_mode === 'sum_of_items') {
        for (const it of scale.items) answers[it.id] = it.options.find(o => o.score != null)!.score;
        if (scale.id === 'feline_grimace_scale') {
          const ids = scale.items.map(i => i.id);
          answers[ids[0]] = 1; answers[ids[1]] = 1; answers[ids[2]] = 1; answers[ids[3]] = 1; answers[ids[4]] = 0;
        }
      } else {
        const mid = scale.items[0].options.find(o => o.score != null && o.score >= (scale.totalMin + scale.totalMax) / 2) ?? scale.items[0].options.find(o => o.score != null)!;
        for (const it of scale.items) answers[it.id] = mid.score;
      }
      for (const sp of ['собака', 'кошка', undefined]) {
        const a = scoreAssessment(scale, answers);
        const text = [eventSummary(scale, a, sp), resultDetails(scale, a, sp).meaning, ...resultDetails(scale, a, sp).footnotes].join('\n');
        for (const m of markers) expect(text, `${scale.id} / ${sp} содержит «${m}»`).not.toContain(m);
        const note = scale.threshold_note_ru ?? '';
        const caveats = (scale.caveats_ru ?? []).join(' ');
        if (note) expect(text).not.toContain(note.slice(0, 40));
        if (caveats) expect(text).not.toContain(caveats.slice(0, 40));
      }
    }
  });

  it('FGS: «Выше порога» под итогом один раз (meaning_ru, без второй строки)', () => {
    const s = scaleById('feline_grimace_scale')!;
    const ids = s.items.map(i => i.id);
    const a = scoreAssessment(s, { [ids[0]]: 1, [ids[1]]: 1, [ids[2]]: 1, [ids[3]]: 1, [ids[4]]: 0 });
    const { meaning, footnotes } = resultDetails(s, a, 'кошка');
    const body = [meaning, ...footnotes].join('\n');
    expect((body.match(/Выше порога/g) ?? []).length).toBe(1);
    expect(eventSummary(s, a, 'кошка').match(/Выше порога/g)?.length).toBe(1);
  });

  it('mGCS: сноска только у кошки, в том числе в истории (сводка события)', () => {
    const s = scaleById('modified_glasgow_coma_scale')!;
    const [a, b, c] = s.items.map(i => i.id);
    const scored = scoreAssessment(s, { [a]: 3, [b]: 3, [c]: 3 });
    expect(resultDetails(s, scored, 'кошка').footnotes).toContain(MGCS_CAT_FOOTNOTE);
    expect(resultDetails(s, scored, 'собака').footnotes).not.toContain(MGCS_CAT_FOOTNOTE);
    expect(eventSummary(s, scored, 'кошка')).toContain(MGCS_CAT_FOOTNOTE);
    expect(eventSummary(s, scored, 'собака')).not.toContain(MGCS_CAT_FOOTNOTE);
    expect(eventSummary(s, scored, 'Бакс' as string)).not.toContain(MGCS_CAT_FOOTNOTE);
  });
});

describe('полоса тяжести и вход из меню листа', () => {
  it('mGCS: низкий балл тяжёлый, высокий благоприятный', () => {
    const s = scaleById('modified_glasgow_coma_scale')!;
    expect(severityTone(s, null)).toBe('');
    expect(severityTone(s, 6)).toBe('bad');
    expect(severityTone(s, 10)).toBe('mid');
    expect(severityTone(s, 16)).toBe('good');
  });

  it('боль из меню: собаке одна шкала, кошке две', () => {
    expect(painScalesFor('собака').map(s => s.id)).toEqual(['csu_canine_acute_pain']);
    expect(painScalesFor('кошка').map(s => s.id).sort()).toEqual(['csu_feline_acute_pain', 'feline_grimace_scale']);
  });

  it('балл стула — строка «балл N», чужой текст не становится баллом', () => {
    expect(stoolValue(3)).toBe('балл 3');
    expect(stoolScoreOf('балл 3')).toBe(3);
    expect(stoolScoreOf('было')).toBeNull();
    expect(stoolScoreOf('')).toBeNull();
  });
});
