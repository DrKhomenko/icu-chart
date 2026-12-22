import { describe, expect, it, beforeEach, vi } from 'vitest';
import {
  applyAnesthRows,
  extractLiveAnesthesiaCases,
  formatBp,
  formatLiveVitalsSummary,
  matchAnesthesiaForPatient,
  pullAnesthesiaFeed,
  getAnesthesiaLiveSnapshot,
  resetAnesthesiaLiveForTests,
  type AnesthRemoteRow,
} from './anesthesiaLive';

const NOW = new Date('2026-12-22T12:30:00.000Z');

const row = (tbl: string, id: string, data: Record<string, unknown>, extra: Partial<AnesthRemoteRow> = {}): AnesthRemoteRow => ({
  tbl,
  id,
  case_id: tbl === 'cases' ? null : String(data.caseId || ''),
  data,
  updated_at: '2026-12-22T12:20:00.000Z',
  server_updated_at: '2026-12-22T12:20:00.000Z',
  version: 1,
  device_id: 'dev1',
  deleted_at: null,
  ...extra,
});

describe('anesthesiaLive', () => {
  beforeEach(() => {
    resetAnesthesiaLiveForTests();
  });

  it('парсит записи /anesthesia/sync/pull, отсеивает завершённые/удалённые/старые и извлекает свежие витальные', () => {
    const store = new Map<string, AnesthRemoteRow>();
    applyAnesthRows(store, [
      row('cases', 'c-active', {
        number: '14', date: '2026-12-22', patientName: 'Боня', species: 'dog', weightKg: '12',
        ownerName: 'Иванов И.', operation: 'ОГЭ', stage: 'maintenance', isLocked: false,
        anesthesiaStartAt: '2026-12-22T11:40:00.000Z', anesthesiaEndAt: null,
      }),
      row('cases', 'c-ended', {
        number: '13', date: '2026-12-22', patientName: 'Мурка', species: 'cat',
        stage: 'recovery', anesthesiaEndAt: '2026-12-22T11:30:00.000Z',
      }),
      row('cases', 'c-closed', {
        number: '12', date: '2026-12-22', patientName: 'Рекс', species: 'dog',
        stage: 'closed', isLocked: true,
      }),
      row('cases', 'c-stale', {
        number: '11', date: '2026-12-19', patientName: 'Старый', species: 'dog',
        stage: 'maintenance',
      }, { updated_at: '2026-12-19T10:00:00.000Z' }),
      row('cases', 'c-del', {
        number: '15', date: '2026-12-22', patientName: 'Удалённый', species: 'cat',
        stage: 'maintenance',
      }, { deleted_at: '2026-12-22T12:25:00.000Z' }),
      // Ненужная справочная таблица игнорируется
      row('drugs', 'd1', { name: 'Пропофол' }),
      // Витальные: два замера, во втором нет АД — должно подтянуться с первого, а ЧСС/SpO2/EtCO2 со второго
      row('vitals', 'v1', { caseId: 'c-active', at: '2026-12-22T12:15:00.000Z', hr: 118, spo2: 98, etco2: 40, sys: 112, dia: 68, map: 83, rr: 14, tempC: 37.8 }),
      row('vitals', 'v2', { caseId: 'c-active', at: '2026-12-22T12:25:00.000Z', hr: 110, spo2: 99, etco2: 38 }),
      row('drugAdmins', 'da1', { caseId: 'c-active', drugNameSnapshot: 'Пропофол', phase: 'induction', doseValue: '4', doseUnit: 'мг/кг', volumeMl: 4.8, route: 'в/в', givenAt: '2026-12-22T11:45:00.000Z', givenBy: 'АК', note: '' }),
      row('events', 'ev1', { caseId: 'c-active', at: '2026-12-22T11:48:00.000Z', text: 'Интубация ЭТТ 6.5' }),
    ]);

    const cases = extractLiveAnesthesiaCases(store.values(), NOW);
    expect(cases).toHaveLength(1);
    const c = cases[0];
    expect(c.id).toBe('c-active');
    expect(c.latest).toEqual({
      at: '2026-12-22T12:25:00.000Z',
      hr: 110, spo2: 99, etco2: 38,
      sys: 112, dia: 68, map: 83,
      rr: 14, tempC: 37.8,
    });
    expect(formatBp(c.latest)).toBe('112/68 (83)');
    expect(formatLiveVitalsSummary(c.latest)).toBe('ЧСС 110 · SpO₂ 99% · EtCO₂ 38 · АД 112/68 (83)');
    expect(c.vitals.map(v => v.id)).toEqual(['v1', 'v2']);
    expect(c.drugs).toHaveLength(1);
    expect(c.drugs[0].name).toBe('Пропофол');
    expect(c.events).toHaveLength(1);
    expect(c.events[0].text).toBe('Интубация ЭТТ 6.5');
  });

  it('сопоставляет пациента ОРИТ по icuLink/caseId или нормализованной кличке + виду + владельцу', () => {
    const cases = extractLiveAnesthesiaCases([
      row('cases', 'c1', { patientName: '  Клёпа ', species: 'cat', ownerName: 'Петрова А.В.', stage: 'maintenance' }),
      row('cases', 'c2', { patientName: 'Клепа', species: 'dog', ownerName: 'Сидоров', stage: 'maintenance' }),
      row('cases', 'c3', { patientName: 'Дружок', species: 'dog', stage: 'induction', icuLink: { patientId: 'p-linked', linkId: 'L-9' } }),
    ], NOW);

    // Прямой icuLink.patientId
    expect(matchAnesthesiaForPatient(cases, { id: 'p-linked', name: 'Другое имя', species: 'собака' })?.id).toBe('c3');
    // Нормализованное имя (ё → е, регистр, пробелы) + вид
    expect(matchAnesthesiaForPatient(cases, { id: 'p1', name: 'клепа', species: 'кошка', ownerName: 'Петрова' })?.id).toBe('c1');
    expect(matchAnesthesiaForPatient(cases, { id: 'p2', name: 'Клёпа', species: 'собака' })?.id).toBe('c2');
    // Другой владелец с той же кличкой и видом — не склеиваем чужого пациента
    expect(matchAnesthesiaForPatient(cases, { id: 'p3', name: 'Клёпа', species: 'кошка', ownerName: 'Кузнецова' })).toBeNull();
  });

  it('pullAnesthesiaFeed делает только GET /anesthesia/sync/pull с инкрементальным курсором и без записей', async () => {
    const calls: { url: string; method?: string }[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method });
      const rows = calls.length === 1
        ? [row('cases', 'c1', { patientName: 'Даша', species: 'dog', stage: 'maintenance' }, { updated_at: new Date().toISOString(), server_updated_at: '2026-12-22T12:20:00.000Z' })]
        : [];
      return new Response(JSON.stringify({ rows }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    const auth = async () => ({ url: 'https://icu.example.test/', token: 'tok-123' });
    expect(await pullAnesthesiaFeed({ fetchImpl: fetchMock as unknown as typeof fetch, auth })).toBe(true);
    expect(await pullAnesthesiaFeed({ fetchImpl: fetchMock as unknown as typeof fetch, auth })).toBe(true);

    expect(calls).toHaveLength(2);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].url).toContain('https://icu.example.test/anesthesia/sync/pull?kind=all&limit=500');
    expect(calls[1].url).toContain('since=2026-12-22T12%3A20%3A00.000Z');
    expect(calls[1].url).toContain('after_id=c1');
    expect(getAnesthesiaLiveSnapshot().cases.map(c => c.patientName)).toEqual(['Даша']);
  });
});
