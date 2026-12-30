import { TIME_ACK, activeTimeAcks, futureTimeConfirmed } from '../core/futureTime';
import Dexie, { type Table } from 'dexie';
import { afterCancellation, FUTURE_MARK_ERR, futureMark } from '../core/validate';
import type { MonValue } from '../core/carry';
import type { MarkStatus } from '../core/state';
import { DEFAULT_FREQS, type Freq, type FreqKind } from '../core/freq';
import { APPROVED_BY, APPROVED_LOG, APPROVED_VERSION, parseApproved } from '../core/approved';
import { diffDrugs, diffFreqs, diffMucosa, diffRoutes, diffStaff, mergeNorms, type Current, type Drug, type ParsedRef, previewImport } from '../core/reference';
import { DEFAULT_MUCOSA, type Mucosa, type Staff } from '../core/lists';
import type { OutcomeKind } from '../core/outcome';
import type { InfKind } from '../core/infusion';
import { currentOutcome, inCurrentEpisode, isLethalOutcome, outcomeLabel, validateOutcome } from '../core/outcome';
import { buildInfusions } from '../core/infusion';
import { clinicLocale, admitStart, dayKeyFor, hhmm, hourLabel, slotStart } from '../core/day';
import { MON_ROW_BY_ID } from '../core/rows';
import { clockIso, clockNow, clockNowMs } from '../core/clock';
import { diffNorms, emptyNorms, flagsFor, groupOf, type Flag, type NormSet, type NormsData } from '../core/norms';
import { SYNC_TABLES, stampMs, isStorageError, storageErrorDetail, type Row } from '../sync/core';
import { getStorageDetail, setStorageDetail } from '../sync/bus';
import { currentReplay, currentWriteContext, decideManualWrite, getFailedWrites, newManualDecision, patientLabel, recordFailedWrite, recordSuccessfulWrite, rememberChartRow, draftDate, replaceFailedOps, replayFailedWrite, setFailedTargets, type FailedOp, type FailedTarget, type FailedWrite, type ManualDecision, type WriteContext } from './failedWrites';
import { notifyLocalChange } from '../sync/bus';
import { isWard, type WardId } from '../core/ward';
import { isPlannedPatient, type PatientAdmissionStatus } from '../core/patientMeta';
import { deterministicDayId, findDuplicatePatients } from '../core/duplicates';
import { ensureCoursesOnDay, rxsOnDay } from './courseApply';

/** Время последней правки записи (ставится автоматически, нужно синхронизации). У старых записей нет — берётся время создания. */
export interface Stamp { updatedAt?: string }
export interface Patient extends Stamp {
  id: string; code: string; name: string; species: string; createdAt: string; deviceId: string;
  /** Дата рождения ГГГГ-ММ-ДД. Если неизвестна — приблизительный возраст на дату ввода (ageAsOf). */
  birthDate?: string; ageYears?: string; ageMonths?: string; ageAsOf?: string;
  /** Владелец (необязательно, свободный текст). У старых записей поля нет. */
  ownerName?: string;
  /** Телефон владельца (необязательно). У старых записей поля нет. */
  ownerPhone?: string;
  /** Статус поступления: 'planned' — запланирован до фактического поступления в ОРИТ; отсутствие/active — в стационаре. */
  status?: PatientAdmissionStatus;
  /** Палата: кошачий, собачий или инфекция. Нет у старых записей — тогда палата берётся по виду. */
  ward?: WardId | '';
  /** Мягкое скрытие дубля (синхронизируется без DELETE). */
  archivedAt?: string; archivedBy?: string; archivedReason?: string;
}
export interface Catheter {
  type: string; size: string; placedOn: string;
  /** Нет у старых записей. new — новая постановка, replace — замена. */
  placement?: '' | 'new' | 'replace';
  /** Кто поставил. Нет у старых записей. */
  placedBy?: string;
}
export interface RowFreq { everyH: number | null; fromHour: number | null; slots?: number[] }
export interface Infusion { solution: string; rate: string; rateUnit?: string; additives: string }
export interface Diet { diet: string; dailyVolume: string; feedings: string; portion: string; percentRer: string; water: string }
export interface PatientDay extends Stamp {
  id: string; patientId: string; date: string; hospitalDay: string; doctor: string; problems: string;
  status: string; attention: string; severity?: '' | 'red' | 'yellow' | 'green'; normGroup?: '' | 'dog' | 'cat' | 'puppy' | 'kitten'; catheter: Catheter; rowFreq: Record<string, RowFreq>;
  infusion: Infusion; diet: Diet; createdAt: string; deviceId: string;
  /** Хронические проблемы и аллергии: копируются в следующие сутки. Диета — day.diet.diet. */
  chronic?: string; allergies?: string;
  /** Заметка передачи смены (эти сутки). На новые сутки не переносится. */
  handoverNote?: string;
  /** Момент исхода пациента: после него новых отметок нет. Ставится и снимается вместе с исходом. */
  closedAt?: string;
  /** Мягкое скрытие дубля суток (синхронизируется без DELETE). */
  archivedAt?: string; archivedBy?: string; archivedReason?: string;
  /** День 1: первая видимая клетка (час создания карты), 1..23. Нет поля или 0 — полные сутки 12:00–11:00. */
  startSlot?: number;
  /** Повторное поступление: этот лист начинает новый эпизод. Прошлые исходы остаются, но пациента не закрывают. */
  readmittedAt?: string;
  /** Инфузии, перенесённые при повторном поступлении: план, не запущен (без событий start). */
  plannedInfusions?: PlannedInfusion[];
}
export interface PlannedInfusion { id: string; solution: string; additives: string; rate: string; rateUnit: string; needsReview?: string }
export type CancelReason = 'entered_in_error' | 'discontinued';
export const CANCEL_REASON_LABEL: Record<CancelReason, string> = { entered_in_error: 'Назначено ошибочно', discontinued: 'Отменено врачом' };
export interface Prescription extends Stamp {
  id: string; patientDayId: string; drug: string; concentration: string; concUnit: string; doseMgKg: string;
  /** Единица дозы, выбранная врачом (Ед/кг, мкг/кг, …). Нет у старых назначений — берётся из справочника или концентрации. */
  doseUnit?: string;
  route: string; frequency: string; freqKind?: FreqKind; slots: number[]; windowMin: number | null; prescribedBy: string;
  createdAt: string; deviceId: string; cancelledAt: string | null; cancelledBy: string | null;
  /** Только для отображения: читается из журнала edits (field 'cancelReason'), который старые клиенты не перезаписывают. */
  cancelReason?: CancelReason;
  /** Таблетки (концентрация в «мг/таб»): мг на приём и число таблеток как ввели («½», «1½»). */
  doseMg?: string; tabQty?: string;
  /** Курс: число суток (нет поля или 1 — как раньше, только эти сутки). */
  courseLen?: number;
  /** Курс «до отмены»: переносится на новые сутки, пока врач не отменит или карта не закроется исходом. */
  courseUntilCancel?: boolean;
  /** Id исходного назначения (у исходного совпадает с id). Копии суток получают детерминированный id c:<origin>:<дата>. */
  courseOriginId?: string;
  courseStartDate?: string;
  courseDate?: string;
  courseFirstHour?: number | null;
  courseCustomHours?: number[];
  /** Вес на момент назначения; на новых сутках дозу не пересчитываем. */
  weightKgAtStart?: string;
  /** Свой препарат (принесли владельцы — не списывать). Переносится на следующие сутки курса. */
  ownerSupply?: boolean;
  /** Препарат клиники списан за эти сутки (на следующие сутки не переносится). */
  billed?: boolean;
  billedAt?: string | null;
  billedBy?: string | null;
  /** Курс: при переносе на новые сутки требовать подтверждения врачом. */
  courseRequireDoctorConfirm?: boolean;
  /** Назначение перенесено с прошлого дня и ждёт подтверждения врачом — выполнение заблокировано. */
  awaitingDoctorConfirm?: boolean;
  confirmedAt?: string | null;
  confirmedBy?: string | null;
  /** 'proc' — манипуляция (дренаж, небулайзер, обработка ран и т.п.): отдельно от лекарств и списания. */
  entryKind?: 'rx' | 'proc';
  /** Для манипуляций с учётом отделяемого (дренаж, мочевой): при отметке вводится объём в мл. */
  trackVolume?: boolean;
  /** Перенесено при повторном поступлении: янтарная пометка до подтверждения врачом. */
  needsReview?: string;
}
/** Исход пациента. Не стирается: отмена — пометка voidedAt с причиной и записью в журнале. */
export interface Outcome extends Stamp {
  id: string; patientId: string; patientDayId: string; kind: OutcomeKind; time: string; doctor: string; ownerConsent: boolean;
  authorInitials: string; createdAt: string; deviceId: string;
  /** Назначения, отменённые этим исходом, и остановленные им инфузии (для отката). */
  cancelledRxIds: string[]; stopEventIds: string[];
  voidedAt?: string; voidedBy?: string; voidReason?: string;
}
/** Запись об инфузии — только добавление. Одна инфузия = infusionId; start, затем change/stop. */
export interface InfEvent extends Stamp {
  id: string; patientId: string; patientDayId: string; infusionId: string; kind: InfKind; time: string;
  solution: string; additives: string; rate: string; rateUnit: string; auto?: boolean;
  authorInitials: string; createdAt: string; deviceId: string; voidedAt?: string; voidedBy?: string;
}
export type EventKind = 'rx' | 'mon' | 'weight' | 'lab' | 'scale' | 'order' | 'anesthesia' | 'catheter' | 'fluid' | 'note' | 'change_ack' | 'time_ack';
/** Отметка — только добавление, ничего не перезаписывается (готово к синхронизации нескольких устройств). */
export interface MarkEvent extends Stamp {
  id: string; patientDayId: string; kind: EventKind; rowId: string; slot: number; time: string;
  value: MonValue | null; status: MarkStatus; reason?: string; carried?: boolean;
  /** Выход за норму, посчитанный в момент записи, и версия норм, по которой считали. Не пересчитывается. */
  flags?: Record<string, Flag>; normsVersionId?: string;
  /** Общая заметка часа (быстрый ввод). Не заменяет значение строки. */
  note?: string;
  /** Оценка клинической шкалы (kind === 'scale'). Старые клиенты поле игнорируют. */
  scale?: import('../core/scales').ScaleAssessment;
  /** Анализы с бланка анализатора (kind === 'lab'): подтверждённые врачом показатели. Фото не хранится. Старые клиенты поле игнорируют. */
  labs?: import('../core/lab').LabPanel[];
  /** Катетер (kind === 'catheter'): постановка или снятие; rowId — id катетера. Старые клиенты поле игнорируют. */
  catheter?: import('../core/catheter').CatheterOp;
  /** Разовое назначение (kind === 'order'): шаг цепочки. Старые клиенты поле и этот kind игнорируют. */
  order?: import('../core/orders').OrderMeta;
  /** Запись сохранена больше чем через 1 ч после времени измерения: время сохранения и инициалы. Старые клиенты поле игнорируют. */
  lateEntry?: { savedAt: string; by: string } | null;
  /** Анестезия (kind === 'anesthesia'): шаг цепочки связи с наркозной картой. Старые клиенты поле и этот kind игнорируют. */
  anesthesia?: import('../core/anesthesia').AnesMeta;
  /** Жидкостная терапия (kind === 'fluid'): шаг мастера; rowId — id плана. Старые клиенты поле и этот kind игнорируют. */
  fluid?: import('../core/fluids').FluidMeta;
  authorInitials: string; createdAt: string; deviceId: string;
}
/** Фото: пациента (scope «patient») или строки/часа листа (scope «row», подпись — например «Рана»). Сжато на устройстве; удаление — только пометка. */
export interface Photo extends Stamp {
  id: string; patientId: string; patientDayId: string; scope: 'patient' | 'row'; caption: string; slot: number; time: string;
  authorInitials: string; thumb: string; full: string; createdAt: string; deviceId: string; voidedAt?: string; voidedBy?: string;
}
export interface EditLog extends Stamp { labOcr?: import('../core/labOcrLog').LabOcrLog; reason?: string; id: string; entity: string; entityId: string; patientDayId: string; field: string; oldValue: string; newValue: string; authorInitials: string; at: string; deviceId: string }

/** Справочник препаратов / путей: каждая правка — новая версия целиком. */
export type RefKind = 'drugs' | 'routes' | 'freqs' | 'staff' | 'mucosa' | 'stool' | 'vomit' | 'mental';
export interface RefMap { drugs: Drug[]; routes: string[]; freqs: Freq[]; staff: Staff[]; mucosa: Mucosa[]; stool: string[]; vomit: string[]; mental: string[] }
export interface RefSet extends Stamp { id: string; kind: RefKind; version: number; createdAt: string; authorInitials: string; deviceId: string; items: RefMap[RefKind] }

export class IcuDb extends Dexie {
  patients!: Table<Patient, string>;
  days!: Table<PatientDay, string>;
  prescriptions!: Table<Prescription, string>;
  events!: Table<MarkEvent, string>;
  edits!: Table<EditLog, string>;
  normSets!: Table<NormSet, string>;
  refSets!: Table<RefSet, string>;
  photos!: Table<Photo, string>;
  outcomes!: Table<Outcome, string>;
  infEvents!: Table<InfEvent, string>;
  /** Служебные таблицы устройства (в резервную копию не входят): что уже отправлено на сервер и настройки синхронизации. */
  syncSent!: Table<{ key: string; ms: number }, string>;
  kv!: Table<{ key: string; value: unknown }, string>;
  constructor(name = 'icu-chart') {
    super(name);
    this.version(1).stores({
      patients: 'id, code',
      days: 'id, patientId, date',
      prescriptions: 'id, patientDayId',
      events: 'id, patientDayId, [patientDayId+kind], createdAt',
      edits: 'id, patientDayId, entityId, at',
    });
    this.version(2).stores({ normSets: 'id, version' });
    this.version(3).stores({ refSets: 'id, kind, version' });
    this.version(4).stores({ photos: 'id, patientId, patientDayId' });
    // v5: исходы и инфузии (новые таблицы), в карточках появились необязательные поля — старые данные открываются как были.
    this.version(5).stores({ outcomes: 'id, patientId', infEvents: 'id, patientId, infusionId' });
    // v6: только служебные таблицы синхронизации; существующие таблицы и данные не трогаются.
    this.version(6).stores({ syncSent: 'key', kv: 'key' });
  }
}
export const db = new IcuDb();

export function reportStorageError(e: unknown): void {
  if (isStorageError(e)) setStorageDetail(storageErrorDetail(e) || 'QuotaExceededError');
}
type Capture = { id: string | null };
type TrackedTx = { ops: FailedOp[]; context: WriteContext | null; replay: string | null; failed: boolean; remote: boolean; capture?: Capture; wrote?: boolean; decision: ManualDecision; chart?: { table: string; v: unknown }[] };
type DexieCapture = { icuCapture?: Capture; icuDry?: FailedOp[]; icuRemote?: boolean; parent?: DexieCapture | null } | null;
function dexieTx(): DexieCapture { return Dexie.currentTransaction as unknown as DexieCapture; }
function txFlag<K extends 'icuCapture' | 'icuDry' | 'icuRemote'>(k: K): NonNullable<DexieCapture>[K] | undefined {
  let t = dexieTx();
  while (t) { if (t[k]) return t[k]; t = t.parent ?? null; }
  return undefined;
}
const trackedTx = new WeakMap<object, TrackedTx>();
const dryTx = new WeakSet<object>();
const clinicalTables = new Set<string>(SYNC_TABLES);

// Любое чтение или запись, упёршиеся в диск, видны пользователю; сама ошибка передаётся дальше.
db.use({
  stack: 'dbcore',
  level: -1,
  create(down) {
    const watch = <T,>(p: Promise<T>): Promise<T> => p.then(undefined, (e: unknown) => { reportStorageError(e); throw e; });
    const fail = (tr: TrackedTx | undefined, e: unknown) => {
      reportStorageError(e);
      if (!tr || tr.remote || tr.failed || !isStorageError(e)) return;
      tr.failed = true;
      const id = recordFailedWrite(tr.ops, tr.context, tr.replay);
      if (tr.capture) tr.capture.id = id;
      if (id) setTimeout(() => { void enrichFailedWrite(id, true); }, 0);
    };
    return {
      transaction(stores, mode, options) {
        try {
          const tx = down.transaction(stores, mode, options);
          if (mode === 'readwrite') {
            const native = tx as unknown as IDBTransaction;
            const replay = currentReplay();
            const tr: TrackedTx = { ops: [], context: currentWriteContext(), replay, failed: false, remote: false, decision: newManualDecision() };
            trackedTx.set(tx, tr);
            native.addEventListener?.('abort', () => { if (!dryTx.has(tx)) fail(tr, native.error); });
            native.addEventListener?.('complete', () => {
              if (!tr.failed && !tr.remote && tr.ops.length) recordSuccessfulWrite(tr.ops, tr.context, tr.replay, tr.decision);
              if (!tr.failed) tr.chart?.forEach(x => rememberChartRow(x.table, x.v));
              if (!tr.failed && tr.wrote && !dryTx.has(tx) && getStorageDetail() != null) setStorageDetail(null);
              tr.ops = [];
            });
          }
          return tx;
        } catch (e) { reportStorageError(e); throw e; }
      },
      table(name) {
        const t = down.table(name);
        const chart = name === 'patients' || name === 'days';
        return {
          ...t,
          get: req => {
            const p = watch(t.get(req));
            return chart ? p.then(v => { rememberChartRow(name, v); return v; }) : p;
          },
          getMany: req => {
            const p = watch(t.getMany(req));
            return chart ? p.then(v => { v.forEach(x => rememberChartRow(name, x)); return v; }) : p;
          },
          query: req => {
            const p = watch(t.query(req));
            return chart && req.values !== false ? p.then(v => { v.result.forEach(x => rememberChartRow(name, x)); return v; }) : p;
          },
          openCursor: req => watch(t.openCursor(req)),
          count: req => watch(t.count(req)),
          mutate: req => {
            const dry = txFlag('icuDry');
            if (dry) {
              if (req.trans) dryTx.add(req.trans);
              if (req.type === 'add' || req.type === 'put') dry.push({ table: name, type: req.type, values: [...req.values] });
              else if (req.type === 'delete') dry.push({ table: name, type: 'delete', keys: [...req.keys] });
              else if (req.type === 'deleteRange') dry.push({ table: name, type: 'deleteRange', range: req.range });
              const results = req.type === 'add' || req.type === 'put' ? req.values.map(v => v.id) : [];
              return Dexie.Promise.resolve({ numFailures: 0, failures: {}, lastResult: results[results.length - 1], results });
            }
            const tr = clinicalTables.has(name) && req.trans ? trackedTx.get(req.trans) : undefined;
            const remote = !!txFlag('icuRemote') || !!tr?.remote;
            if (tr && !remote && !tr.replay) {
              let op: FailedOp | null = null;
              if (req.type === 'add' || req.type === 'put') op = { table: name, type: req.type, values: [...req.values] };
              else if (req.type === 'delete') op = { table: name, type: 'delete', keys: [...req.keys] };
              if (op && op.table !== 'edits') decideManualWrite(op, tr.context, tr.decision);
            }
            if (tr && !remote) tr.wrote = true;
            if (tr && chart && (req.type === 'add' || req.type === 'put')) (tr.chart ??= []).push(...req.values.map(v => ({ table: name, v })));
            if (tr && (tr.context || tr.replay || typeof document === 'undefined')) {
              tr.capture = txFlag('icuCapture');
              if (txFlag('icuRemote')) tr.remote = true;
              if (!tr.remote) {
                if (req.type === 'add' || req.type === 'put') tr.ops.push({ table: name, type: req.type, values: [...req.values] });
                else if (req.type === 'delete') tr.ops.push({ table: name, type: 'delete', keys: [...req.keys] });
                else if (req.type === 'deleteRange') tr.ops.push({ table: name, type: 'deleteRange', range: req.range });
              }
            }
            // No user action: still allow the persistent diagnostic warning.
            let p: ReturnType<typeof t.mutate>;
            try { p = t.mutate(req); }
            catch (e) { fail(tr, e); throw e; }
            return p.then(res => {
              if (res.numFailures) Object.values(res.failures).forEach(e => fail(tr, e));
              return res;
            }, (e: unknown) => { fail(tr, e); throw e; });
          },
        };
      },
    };
  },
});
// Если явная транзакция оборвалась на первой записи, собираем остальные её действия без записи в базу.
const originalTransaction = db.transaction.bind(db) as (...args: any[]) => any;
(db as any).transaction = function (...args: any[]) {
  const scope = args[args.length - 1];
  if (typeof scope !== 'function' || !String(args[0]).startsWith('rw') || Dexie.currentTransaction || currentReplay()) {
    return originalTransaction(...args);
  }
  const capture: Capture = { id: null };
  const isAsync = Object.prototype.toString.call(scope) === '[object AsyncFunction]';
  // Dexie различает async-функции; сохраняем тип исходного обработчика.
  const wrapped = isAsync
    ? async (tx: any) => { tx.icuCapture = capture; return await scope(tx); }
    : (tx: any) => { tx.icuCapture = capture; return scope(tx); };
  const result = originalTransaction(...args.slice(0, -1), wrapped);
  return result.catch(async (e: unknown) => {
    if (isStorageError(e)) {
      // Событие abort может прийти после отклонения промиса.
      await new Promise(r => setTimeout(r, 0));
      if (capture.id) {
        const dry: FailedOp[] = [];
        const stop = {};
        try {
          await originalTransaction(...args.slice(0, -1), async (tx: any) => {
            tx.icuDry = dry;
            await scope(tx);
            throw stop;
          });
        } catch { /* пробная транзакция всегда отменяется */ }
        const id = capture.id;
        if (dry.length && dry.every(o => clinicalTables.has(o.table))) replaceFailedOps(id, dry, true);
        else replaceFailedOps(id, getFailedWrites().find(d => d.id === id)?.ops ?? [], false);
        await enrichFailedWrite(id, true);
      }
    }
    throw e;
  });
};

export type IcuDbType = IcuDb;

/** Метка времени правки: у каждой записи таблиц синхронизации при создании и при любой правке обновляется updatedAt (не меньше прежней +1 мс).
 *  Транзакции синхронизации и импорта помечаются icuRaw — в них метки приходят готовыми и не переписываются. */
type RawTrans = { icuRaw?: boolean } | null | undefined;
export const markRaw = () => { const t = Dexie.currentTransaction as unknown as RawTrans; if (t) t.icuRaw = true; };
export const markRemoteSync = () => { const t = Dexie.currentTransaction as unknown as { icuRemote?: boolean } | null; if (t) t.icuRemote = true; };

async function resolveTargets(d: FailedWrite, ops: FailedOp[] = d.ops): Promise<FailedTarget[]> {
  const rows: { table: string; v: Record<string, any> }[] = [];
  for (const o of ops) {
    if (o.type === 'add' || o.type === 'put') for (const v of o.values) rows.push({ table: o.table, v });
    else if (o.type === 'delete') for (const k of o.keys) {
      const v = await db.table(o.table).get(k);
      if (v) rows.push({ table: o.table, v });
    }
  }
  const dayIds: string[] = [];
  const patientIds: string[] = [];
  for (const { table, v } of rows) {
    const dayId = table === 'days' ? v.id : v.patientDayId;
    if (dayId && !dayIds.includes(dayId)) dayIds.push(dayId);
    else if (!dayId) {
      const pid = table === 'patients' ? v.id : v.patientId;
      if (pid && !patientIds.includes(pid)) patientIds.push(pid);
    }
  }
  // Удаление или старый черновик: открытые при вводе сутки известны из контекста.
  if (!dayIds.length && !patientIds.length && d.scope !== 'app' && rows.length === 0) dayIds.push(d.scope);
  const fromOps = (table: string, id: string) => rows.find(r => r.table === table && r.v.id === id)?.v;
  const out: FailedTarget[] = [];
  for (const dayId of dayIds) {
    const day = (await db.days.get(dayId)) ?? fromOps('days', dayId);
    const source = rows.find(r => r.v.patientDayId === dayId)?.v;
    const patientId = day?.patientId || source?.patientId || '';
    const patient = patientId ? (await db.patients.get(patientId)) ?? fromOps('patients', patientId) : undefined;
    const previous = d.targets?.find(t => t.dayId === dayId);
    out.push({
      dayId, patientId: previous?.patientId || patientId,
      patient: patient ? patientLabel(patient) : previous?.patient || '',
      date: previous?.date || day?.date || '',
    });
  }
  for (const patientId of patientIds) {
    if (out.some(t => t.patientId === patientId)) continue;
    const patient = (await db.patients.get(patientId)) ?? fromOps('patients', patientId);
    out.push({ dayId: '', patientId, patient: patient ? patientLabel(patient) : '', date: '' });
  }
  return out;
}

const enriching = new Map<string, Promise<void>>();
export function enrichFailedWrite(id: string, capture = false): Promise<void> {
  const run = async () => {
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const d = getFailedWrites().find(x => x.id === id);
        if (!d) return;
        const targets = await resolveTargets(d);
        let baseline: Record<string, Record<string, any> | null> | undefined;
        if (capture) {
          baseline = { ...(d.baseline ?? {}) };
          const remember = async (table: string, key: any) => {
            const k = table + ':' + key;
            if (!(k in baseline!)) baseline![k] = (await db.table(table).get(key)) ?? null;
          };
          for (const o of d.ops) {
            if (o.table === 'edits') continue;
            if (o.type === 'add' || o.type === 'put') {
              for (const v of o.values) if (o.table !== 'events') await remember(o.table, v.id);
            } else if (o.type === 'delete') {
              for (const k of o.keys) await remember(o.table, k);
            }
          }
        }
        if (getFailedWrites().find(x => x.id === id) !== d) continue;
        setFailedTargets(id, targets, baseline);
        return;
      }
    } catch { /* черновик остаётся; подпись можно восстановить при следующем открытии */ }
  };
  const next = (enriching.get(id) ?? Promise.resolve()).then(run);
  enriching.set(id, next);
  void next.finally(() => { if (enriching.get(id) === next) enriching.delete(id); });
  return next;
}

export interface DraftConflictItem { label: string; current: string; draft: string }
export class DraftConflictError extends Error {
  constructor(public conflicts: DraftConflictItem[], public signature: string) {
    super('Клетка или запись уже заполнена. Выберите, какое значение оставить. Черновик сохранён.');
    this.name = 'DraftConflictError';
  }
}
export interface DraftDecision { choice: 'current' | 'draft'; signature: string }

function displayRow(table: string, v: Record<string, any> | undefined): string {
  if (!v) return 'пусто';
  if (table === 'events') {
    if (v.status === 'void') return 'запись удалена';
    const val = v.value;
    let text = val == null ? '' : typeof val === 'object'
      ? (val.sys != null || val.dia != null ? String(val.sys ?? '') + '/' + String(val.dia ?? '') : Object.values(val).filter(x => typeof x === 'string' || typeof x === 'number').join(' / '))
      : String(val);
    if (!text && v.kind === 'rx') text = v.status === 'skipped' ? 'пропущено' : 'выполнено';
    if (v.note && v.note !== text) text += (text ? ' · ' : '') + v.note;
    return text || String(v.status || 'запись');
  }
  const name = v.drug || v.name || v.solution || v.caption;
  if (name) return String(name);
  return JSON.stringify(v);
}

function changedFields(a: Record<string, any>, b: Record<string, any>): [string, string] {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k =>
    !['id', 'createdAt', 'updatedAt', 'deviceId'].includes(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  const show = (v: unknown) => v == null || v === '' ? 'пусто' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return [
    keys.map(k => k + ': ' + show(a[k])).join('; ') || displayRow('', a),
    keys.map(k => k + ': ' + show(b[k])).join('; ') || displayRow('', b),
  ];
}

function recordChanged(d: FailedWrite, table: string, key: any, existing: Record<string, any>, adding: boolean): boolean {
  const k = table + ':' + key;
  if (d.baseline && k in d.baseline) return JSON.stringify(d.baseline[k]) !== JSON.stringify(existing);
  return adding || stampMs(existing as Row) > d.t;
}

export interface ActiveDraftCard {
  key: string;
  patientId: string;
  label: string;
  dayMap: Record<string, string>;
}
export class HiddenDraftError extends Error {
  constructor(public candidates: ActiveDraftCard[]) {
    super('Карта скрыта как дубль. Выберите активную карту или отмените сохранение. Черновик оставлен.');
    this.name = 'HiddenDraftError';
  }
}

async function hiddenSources(d: FailedWrite, targets: FailedTarget[]): Promise<FailedTarget[]> {
  const all: FailedTarget[] = [...targets];
  const include = (dayId: string, day: PatientDay | undefined, patientId: string) => {
    if (!all.some(t => t.dayId === dayId)) all.push({ dayId, patientId: day?.patientId || patientId, patient: '', date: day?.date || '' });
  };
  for (const o of d.ops) {
    const rows: Record<string, any>[] = [];
    if (o.type === 'add' || o.type === 'put') rows.push(...o.values);
    else if (o.type === 'delete') for (const k of o.keys) { const v = await db.table(o.table).get(k); if (v) rows.push(v); }
    for (const v of rows) {
      const dayId = o.table === 'days' ? v.id : v.patientDayId;
      if (dayId) include(dayId, await db.days.get(dayId), v.patientId || '');
      else {
        const pid = o.table === 'patients' ? v.id : v.patientId;
        if (pid && !all.some(t => t.patientId === pid)) all.push({ dayId: '', patientId: pid, patient: '', date: '' });
      }
    }
  }
  const hidden: FailedTarget[] = [];
  for (const t of all) {
    const day = t.dayId ? await db.days.get(t.dayId) : undefined;
    const pid = day?.patientId || t.patientId;
    const patient = pid ? await db.patients.get(pid) : undefined;
    if (day?.archivedAt || patient?.archivedAt) hidden.push({ ...t, patientId: pid, date: t.date || day?.date || '' });
  }
  return hidden;
}

async function activeCardsFor(hidden: FailedTarget[]): Promise<ActiveDraftCard[]> {
  const [patients, days, outcomes] = await Promise.all([db.patients.toArray(), db.days.toArray(), db.outcomes.toArray()]);
  const source = await db.patients.get(hidden[0].patientId);
  const likely = new Set(source ? findDuplicatePatients(patients, [], source).map(p => p.id) : []);
  const out: ActiveDraftCard[] = [];
  const sorted = [...patients].sort((a, b) => {
    const rank = (p: Patient) => p.id === hidden[0].patientId ? 0 : likely.has(p.id) ? 1 : 2;
    return rank(a) - rank(b) || patientLabel(a).localeCompare(patientLabel(b), 'ru');
  });
  for (const p of sorted) {
    if (p.archivedAt) continue;
    const own = days.filter(d => d.patientId === p.id);
    const active = own.filter(d => !d.archivedAt);
    if (currentOutcome(outcomes.filter(o => o.patientId === p.id), own)) continue;
    // Для каждого набора активных суток предлагаем отдельный выбор, если листов за одну дату несколько.
    let variants: Record<string, string>[] = [{}];
    for (const t of hidden) {
      if (!t.dayId) continue;
      const matches = active.filter(d => d.date === t.date && !d.closedAt);
      variants = variants.flatMap(v => matches.map(d => ({ ...v, [t.dayId]: d.id })));
      if (!variants.length) break;
    }
    for (const dayMap of variants) {
      const dates = [...new Set(hidden.map(t => t.date).filter(Boolean))].map(draftDate).join(', ');
      out.push({
        key: p.id + ':' + Object.values(dayMap).join(','),
        patientId: p.id,
        label: patientLabel(p) + (dates ? ' · сутки ' + dates : ''),
        dayMap,
      });
    }
  }
  return out;
}

async function redirectDraft(d: FailedWrite, hidden: FailedTarget[], card: ActiveDraftCard): Promise<FailedWrite> {
  const destPatient = (await db.patients.get(card.patientId))!;
  const sourcePatients = new Set(hidden.map(t => t.patientId));
  const idMap = new Map<string, string>();
  const unsupported = () => new Error('Этот черновик нельзя автоматически перенести в активную карту. Черновик оставлен: внесите данные в активную карту вручную.');
  if (d.ops.some(o => o.table === 'outcomes')) throw unsupported();

  const destinationDay = async (dayId: string) => card.dayMap[dayId] ? await db.days.get(card.dayMap[dayId]) : undefined;
  const mapPrescription = async (rxId: string, fallbackDay?: string): Promise<string> => {
    const rx = await db.prescriptions.get(rxId);
    if (!rx) return rxId;
    const home = await db.days.get(rx.patientDayId);
    if (!home) return rxId;
    let dest = await destinationDay(home.id);
    if (!dest && sourcePatients.has(home.patientId) && fallbackDay) dest = await destinationDay(fallbackDay);
    if (!dest) return rxId;
    const allRxs = await db.prescriptions.toArray();
    const allDays = await db.days.toArray();
    const matches = rxsOnDay(dest, allRxs, allDays).filter(r =>
      !r.cancelledAt && r.drug === rx.drug && r.concentration === rx.concentration && r.doseMgKg === rx.doseMgKg && r.doseMg === rx.doseMg);
    if (matches.length !== 1) throw unsupported();
    return matches[0].id;
  };

  // Связи между новыми записями черновика сохраняем.
  const created = new Set<string>();
  for (const o of d.ops) if (o.type === 'add' || o.type === 'put') for (const v of o.values) {
    if (!(await db.table(o.table).get(v.id))) created.add(o.table + ':' + v.id);
  }

  const baseline: Record<string, Record<string, any> | null> = {};
  const ops: FailedOp[] = [];
  const affected = (table: string, v: Record<string, any>) =>
    (table === 'days' && !!card.dayMap[v.id]) ||
    (table === 'patients' && sourcePatients.has(v.id)) ||
    (!!v.patientDayId && !!card.dayMap[v.patientDayId]) ||
    (!!v.patientId && sourcePatients.has(v.patientId));

  const remapNested = (v: any): any => {
    if (Array.isArray(v)) return v.map(remapNested);
    if (!v || typeof v !== 'object') return v;
    const out: Record<string, any> = {};
    for (const [k, x] of Object.entries(v)) {
      if ((k === 'patientDayId' || k === 'dayId') && typeof x === 'string' && card.dayMap[x]) out[k] = card.dayMap[x];
      else if (k === 'patientId' && typeof x === 'string' && sourcePatients.has(x)) out[k] = destPatient.id;
      else out[k] = remapNested(x);
    }
    return out;
  };

  const existingDestination = async (table: string, source: Record<string, any>): Promise<Record<string, any> | undefined> => {
    const dest = source.patientDayId ? await destinationDay(source.patientDayId) : undefined;
    if (table === 'days') return await destinationDay(source.id);
    if (table === 'patients') return destPatient as unknown as Record<string, any>;
    if (table === 'prescriptions') {
      const mapped = await mapPrescription(source.id, source.patientDayId);
      return await db.prescriptions.get(mapped) as unknown as Record<string, any>;
    }
    if (table === 'events' && ['mon', 'weight'].includes(source.kind)) return undefined; // отдельная запись; конфликт проверит поле клетки
    if (table === 'infEvents') throw unsupported();
    if (dest) throw unsupported();
    throw unsupported();
  };

  const protectedFields = new Set(['id', 'patientId', 'patientDayId', 'createdAt', 'updatedAt', 'deviceId', 'archivedAt', 'archivedBy', 'archivedReason', 'closedAt']);
  for (const o of d.ops) {
    if (o.type === 'deleteRange') throw unsupported();
    if (o.type === 'delete') {
      const keys: any[] = [];
      for (const k of o.keys) {
        const v = await db.table(o.table).get(k);
        if (!v || !affected(o.table, v)) { keys.push(k); baseline[o.table + ':' + k] = d.baseline?.[o.table + ':' + k] ?? null; continue; }
        if (o.table === 'days' || o.table === 'patients') throw unsupported();
        const dest = await existingDestination(o.table, v);
        if (!dest) throw unsupported();
        keys.push(dest.id);
        baseline[o.table + ':' + dest.id] = dest;
        idMap.set(o.table + ':' + k, dest.id);
      }
      ops.push({ ...o, keys });
      continue;
    }
    const values: Record<string, any>[] = [];
    for (const v of o.values) {
      const key = o.table + ':' + v.id;
      if (!affected(o.table, v)) {
        values.push(v);
        if (d.baseline && key in d.baseline) baseline[key] = d.baseline[key];
        continue;
      }
      const source = await db.table(o.table).get(v.id);
      let next = remapNested(v);
      let baselineDest: Record<string, any> | null | undefined = null;
      const isNew = !source && (created.has(key) || o.type === 'add') && !d.baseline?.[key];
      if (isNew || o.table === 'edits') {
        if (o.table === 'days' || o.table === 'patients') {
          // Не создаём вторые сутки и не заменяем активную карту новой карточкой.
          throw unsupported();
        }
        if (source && !isNew) {
          // Запись уже существует; не изменяем её в скрытой карте.
          throw unsupported();
        }
      } else {
        const dest = await existingDestination(o.table, source ?? v);
        const base = d.baseline?.[key];
        if (dest) {
          if (!base) throw unsupported();
          next = { ...dest };
          baselineDest = { ...dest };
          for (const k of new Set([...Object.keys(base), ...Object.keys(v)])) {
            if (protectedFields.has(k) || JSON.stringify(base[k]) === JSON.stringify(v[k])) continue;
            if (k in v) next[k] = remapNested(v[k]); else delete next[k];
            if (JSON.stringify(dest[k]) !== JSON.stringify(base[k]) && JSON.stringify(dest[k]) !== JSON.stringify(v[k])) {
              baselineDest[k] = base[k];
            }
          }
          next.updatedAt = v.updatedAt ?? next.updatedAt;
          idMap.set(key, dest.id);
        } else {
          next.id = uuid();
          idMap.set(key, next.id);
        }
      }

      if (o.table === 'events' && next.kind === 'rx' && !created.has('prescriptions:' + v.rowId)) {
        next.rowId = await mapPrescription(v.rowId, v.patientDayId);
      }
      if (o.table === 'infEvents' && !created.has('infEvents:' + v.infusionId)) {
        if (v.infusionId && (await db.infEvents.get(v.infusionId))) throw unsupported();
      }
      values.push(next);
      baseline[o.table + ':' + next.id] = baselineDest ?? null;
    }
    ops.push({ ...o, values });
  }

  // Журнал правок должен указывать на записи активной карты.
  for (const o of ops) if (o.type === 'add' || o.type === 'put') if (o.table === 'edits') {
    for (const v of o.values) {
      const entries = [...idMap.entries()].filter(([k]) => k.slice(k.indexOf(':') + 1) === v.entityId);
      if (entries.length) v.entityId = entries[0][1];
      else if (card.dayMap[v.entityId]) v.entityId = card.dayMap[v.entityId];
      else if (sourcePatients.has(v.entityId)) v.entityId = destPatient.id;
      const entry = await db.edits.get(v.id);
      if (entry) throw unsupported();
    }
  }

  const targets: FailedTarget[] = [];
  for (const t of d.targets?.length ? d.targets : await resolveTargets(d)) {
    if (t.dayId && card.dayMap[t.dayId]) targets.push({ ...t, dayId: card.dayMap[t.dayId], patientId: destPatient.id, patient: patientLabel(destPatient) });
    else if (!t.dayId && sourcePatients.has(t.patientId)) targets.push({ ...t, patientId: destPatient.id, patient: patientLabel(destPatient) });
    else targets.push(t);
  }
  return { ...d, ops, baseline, targets };
}


/** Повторная запись сохранённого черновика после освобождения места. Конфликт решает врач. */
export async function retryFailedWrite(id: string, decision?: DraftDecision, redirect?: string): Promise<void> {
  await replayFailedWrite(id, async originalDraft => {
    let d = originalDraft;
    if (d.incomplete) throw new Error('Черновик сохранён не полностью. Откройте исходное окно и восстановите введённые значения.');
    const names = [...new Set(d.ops.map(o => o.table))];
    if (names.some(n => !clinicalTables.has(n))) throw new Error('Неизвестная таблица в черновике');
    const tables = [...new Set([...(redirect ? SYNC_TABLES : names), 'days', 'patients', 'prescriptions', 'outcomes'])].map(n => db.table(n));
    let targets = d.targets?.length ? d.targets : await resolveTargets(d);
    await db.transaction('rw', tables, async () => {
      markRaw();
      const hidden = await hiddenSources(d, targets);
      if (hidden.length) {
        const candidates = await activeCardsFor(hidden);
        const card = candidates.find(c => c.key === redirect) ?? (
          candidates.filter(c => c.patientId === redirect).length === 1 ? candidates.find(c => c.patientId === redirect) : undefined);
        if (!card) throw new HiddenDraftError(candidates);
        d = await redirectDraft(d, hidden, card);
        targets = d.targets ?? [];
      } else if (redirect) {
        throw new Error('Состояние исходной карты изменилось. Черновик оставлен, нажмите «Сохранить снова» ещё раз.');
      }
      // Всегда проверяем исходные сутки черновика; на текущие сутки ничего не переносим.
      for (const target of targets) {
        if (!target.dayId) continue;
        const day = await db.days.get(target.dayId);
        const createsDay = d.ops.some(o => o.table === 'days' && (o.type === 'add' || o.type === 'put') && o.values.some(v => v.id === target.dayId));
        if (!day && !createsDay) throw new Error('Исходные сутки черновика не найдены. Черновик оставлен, данные карты не изменены.');
        if (day && ((target.date && day.date !== target.date) || (target.patientId && day.patientId !== target.patientId))) {
          // Сам черновик мог переносить сутки на другую дату; тогда сверяем с записанной операцией.
          const moves = d.ops.some(o => o.table === 'days' && (o.type === 'add' || o.type === 'put') && o.values.some(v => v.id === day.id && v.date === day.date && v.patientId === day.patientId));
          if (!moves) throw new Error('Дата или пациент исходных суток изменились. Черновик оставлен, данные карты не изменены.');
        }
      }

      const conflicts: DraftConflictItem[] = [];
      const evidence: unknown[] = [];
      const seen = new Set<string>();
      const addConflict = (key: string, current: unknown, item: DraftConflictItem) => {
        if (seen.has(key)) return;
        seen.add(key); conflicts.push(item); evidence.push([key, current]);
      };
      for (const o of d.ops) {
        if (o.table === 'edits') continue;
        const t = db.table(o.table);
        if (o.type === 'add' || o.type === 'put') {
          for (const v of o.values) {
            const existing = await t.get(v.id);
            if (existing && JSON.stringify(existing) === JSON.stringify(v)) continue;
            const cellKind = o.table === 'events' && ['mon', 'weight', 'rx', 'lab', 'scale'].includes(v.kind);
            if (cellKind) {
              const prev = await db.events.where('[patientDayId+kind]').equals([v.patientDayId, v.kind]).toArray();
              let latest: MarkEvent | undefined;
              for (const e of prev) {
                const same = v.kind === 'weight' || (e.rowId === v.rowId && e.slot === v.slot);
                if (same && (!latest || e.createdAt > latest.createdAt)) latest = e;
              }
              if (latest) {
                const clearedLater = latest.status === 'void' && (latest.createdAt >= v.createdAt || stampMs(latest as unknown as Row) >= d.t);
                if (latest.status !== 'void' || clearedLater) {
                  const label = v.kind === 'mon' ? (MON_ROW_BY_ID[v.rowId]?.label || v.rowId) + ' · ' + hourLabel(v.slot) + ':00' : d.title;
                  addConflict(o.table + ':' + v.patientDayId + ':' + v.kind + ':' + (v.kind === 'weight' ? '' : v.rowId + ':' + v.slot), latest,
                    { label, current: displayRow(o.table, latest as unknown as Record<string, any>), draft: displayRow(o.table, v) });
                }
              }
            }
            if (existing && !cellKind && recordChanged(d, o.table, v.id, existing, o.type === 'add')) {
              const [current, draft] = changedFields(existing, v);
              addConflict(o.table + ':' + v.id, existing, { label: d.title, current, draft });
            }
          }
        } else if (o.type === 'delete') {
          for (const k of o.keys) {
            const existing = await t.get(k);
            if (existing && recordChanged(d, o.table, k, existing, false)) addConflict(o.table + ':' + k, existing, { label: d.title, current: displayRow(o.table, existing), draft: 'удаление записи' });
          }
        }
      }
      if (conflicts.length) {
        const signature = JSON.stringify(evidence);
        if (!decision || decision.signature !== signature) throw new DraftConflictError(conflicts, signature);
        if (decision.choice === 'current') return;
      }

      for (const o of d.ops) {
        const t = db.table(o.table);
        if (o.type === 'add' || o.type === 'put') {
          for (const original of o.values) {
            let v = original;
            const existing = await t.get(v.id);
            if (existing && JSON.stringify(existing) === JSON.stringify(v)) continue;
            if (o.table === 'events' || o.table === 'prescriptions') {
              const day = v.patientDayId ? await db.days.get(v.patientDayId) : undefined;
              if (day?.closedAt) throw new Error(CLOSED_ERR);
            }
            if (o.table === 'events' && v.kind === 'rx' && v.status !== 'void') {
              const rx = await db.prescriptions.get(v.rowId);
              if (rx?.awaitingDoctorConfirm) throw new Error(AWAITING_DOCTOR_ERR);
            }
            if (decision?.choice === 'draft' && conflicts.length) {
              let newest = existing ? stampMs(existing) : 0;
              if (o.table === 'events') {
                v = { ...v };
                const prev = await db.events.where('[patientDayId+kind]').equals([v.patientDayId, v.kind]).toArray();
                let latestCreated = '';
                for (const e of prev) {
                  if (e.id !== v.id && (v.kind === 'weight' || (e.rowId === v.rowId && e.slot === v.slot))) {
                    newest = Math.max(newest, stampMs(e as unknown as Row));
                    if (e.createdAt > latestCreated) latestCreated = e.createdAt;
                  }
                }
                // Внутри одного черновика сохраняем порядок его операций.
                if (latestCreated && v.createdAt <= latestCreated) v.createdAt = new Date(Date.parse(latestCreated) + 1).toISOString();
              }
              if (newest >= stampMs(v as never)) v = { ...v, updatedAt: new Date(Math.max(clockNowMs(), newest + 1)).toISOString() };
            }
            if (o.type === 'add' && existing) await t.put(v);
            else if (o.type === 'add') await t.add(v);
            else await t.put(v);
          }
        } else if (o.type === 'delete') {
          for (const k of o.keys) await t.delete(k);
        } else {
          throw new Error('Этот черновик нельзя сохранить автоматически. Данные остались в списке несохранённых.');
        }
      }
    });
    if (decision?.choice !== 'current') {
      if (getStorageDetail() != null) setStorageDetail(null);
      notifyLocalChange();
    } else if (getFailedWrites().every(x => x.id === id)) {
      setStorageDetail(null);
    }
  });
}

export function installStampHooks(d: IcuDb) {
  for (const name of SYNC_TABLES) {
    const t = (d as unknown as Record<string, Table<Record<string, unknown>, string>>)[name];
    t.hook('creating', (_pk, obj, trans) => {
      if ((trans as unknown as RawTrans)?.icuRaw) return;
      obj.updatedAt = nowIso();
      notifyLocalChange();
    });
    t.hook('updating', (_mods, _pk, obj, trans) => {
      if ((trans as unknown as RawTrans)?.icuRaw) return undefined;
      notifyLocalChange();
      return { updatedAt: new Date(Math.max(clockNowMs(), stampMs(obj as never) + 1)).toISOString() };
    });
  }
}
installStampHooks(db);

export const uuid = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`);
export const nowIso = () => clockIso();
export function deviceId(): string {
  try { let d = localStorage.getItem('icu.deviceId'); if (!d) { d = uuid(); localStorage.setItem('icu.deviceId', d); } return d; } catch { return 'test-device'; }
}

export const emptyDay = (patientId: string, date: string): PatientDay => ({
  id: uuid(), patientId, date, hospitalDay: '1', doctor: '', problems: '', status: '', attention: '', severity: '', normGroup: '', chronic: '', allergies: '',
  catheter: { type: '', size: '', placedOn: '' }, rowFreq: {},
  infusion: { solution: '', rate: '', additives: '' },
  diet: { diet: '', dailyVolume: '', feedings: '', portion: '', percentRer: '', water: '' },
  createdAt: nowIso(), deviceId: deviceId(),
});

export async function createPatientDay(p: { code: string; name: string; species: string } & Pick<Patient, 'birthDate' | 'ageYears' | 'ageMonths' | 'ageAsOf' | 'ownerName' | 'ownerPhone' | 'status' | 'ward'>, date: string, header: Partial<PatientDay>): Promise<PatientDay> {
  const patient: Patient = { id: uuid(), code: p.code, name: p.name, species: p.species, createdAt: nowIso(), deviceId: deviceId() };
  for (const k of ['birthDate', 'ageYears', 'ageMonths', 'ageAsOf', 'ownerName', 'ownerPhone'] as const) if (p[k]) patient[k] = p[k];
  if (p.status === 'planned') patient.status = 'planned';
  if (isWard(p.ward)) patient.ward = p.ward;
  const day = { ...emptyDay(patient.id, date), ...header };
  await db.transaction('rw', db.patients, db.days, async () => { await db.patients.add(patient); await db.days.add(day); });
  return day;
}

export async function dayOnDate(patientId: string, date: string): Promise<PatientDay | undefined> {
  return (await db.days.where('patientId').equals(patientId).toArray()).find(d => d.date === date && !d.archivedAt);
}
/** Следующие сутки: шапка копируется, день стационара +1. Если лист на эту дату уже есть — возвращаем его, второй не создаём.
 *  Детерминированный id day:<patientId>:<date> гарантирует схождение при одновременном создании с двух устройств до синка.
 *  Активные курсы назначений переносятся снимками с детерминированным id (два устройства не создадут дубль).
 *  При исходе новые сутки не создаются, курсы останавливаются (назначения отменяются временем исхода в recordOutcome). */
export async function createNextDay(prev: PatientDay, date: string): Promise<PatientDay> {
  if (prev.archivedAt || (await db.patients.get(prev.patientId))?.archivedAt) throw new Error('Карта скрыта как дубль — новые сутки не создаются');
  if (prev.closedAt || await activeOutcomeFor(prev.patientId)) throw new Error('Карта закрыта исходом — новые сутки не создаются');
  const existing = await dayOnDate(prev.patientId, date);
  if (existing) {
    await ensureCoursesOnDay(existing);
    return existing;
  }
  const n = Number(prev.hospitalDay);
  // Диета (diet.diet), хронические проблемы и аллергии переносятся автоматически; исход, тяжесть и архивность — нет.
  const day: PatientDay = {
    ...prev,
    id: deterministicDayId(prev.patientId, date),
    date,
    hospitalDay: isFinite(n) && prev.hospitalDay ? String(n + 1) : '',
    severity: '',
    chronic: prev.chronic ?? '',
    allergies: prev.allergies ?? '',
    handoverNote: '',
    closedAt: undefined,
    archivedAt: undefined,
    archivedBy: undefined,
    archivedReason: undefined,
    startSlot: undefined, // День 2+ — полная сетка 12:00–11:00
    readmittedAt: undefined,
    plannedInfusions: undefined,
    createdAt: nowIso(),
    deviceId: deviceId(),
  };
  await db.days.put(day);
  await ensureCoursesOnDay(day);
  return day;
}

/** «Листы с 12:00»: следующие сутки всем активным пациентам, у кого уже есть лист текущих суток. Повторное нажатие ничего не дублирует. */
export async function createPlannedDays(today: string, next: string): Promise<number> {
  let n = 0;
  for (const d of await db.days.where('date').equals(today).toArray()) {
    if (d.archivedAt || d.closedAt || await activeOutcomeFor(d.patientId)) continue;
    const p = await db.patients.get(d.patientId);
    if (!p || p.archivedAt || isPlannedPatient(p) || await dayOnDate(d.patientId, next)) continue;
    await createNextDay(d, next); n++;
  }
  return n;
}

/** Пациент только с будущим листом: пустой лист переносим на текущие сутки, заполненный оставляем как есть. */
export async function openFutureDayNow(dayId: string, author: string): Promise<string> {
  return db.transaction('rw', db.tables, async () => {
    const day = await db.days.get(dayId);
    const patient = day ? await db.patients.get(day.patientId) : undefined;
    if (!day || day.archivedAt || !patient || patient.archivedAt) throw new Error('Лист не найден или скрыт');
    if (day.closedAt || await activeOutcomeFor(day.patientId)) throw new Error(CLOSED_ERR);
    const today = dayKeyFor(clockNow());
    const existing = await dayOnDate(day.patientId, today);
    if (existing) return existing.id;
    if (day.date <= today) return day.id;
    const by = author.trim() || '—';
    const counts = await Promise.all([
      db.events.where('patientDayId').equals(day.id).count(),
      db.prescriptions.where('patientDayId').equals(day.id).count(),
      db.infEvents.where('patientId').equals(day.patientId).count(),
      db.photos.where('patientDayId').equals(day.id).count(),
      db.outcomes.where('patientId').equals(day.patientId).filter(o => o.patientDayId === day.id).count(),
    ]);
    // Детерминированный id будущего листа позже может перезаписать createNextDay — такой лист не переносим.
    const empty = counts.every(c => c === 0) && day.id !== deterministicDayId(day.patientId, day.date);
    if (empty) {
      await updateWithLog(db.days, 'сутки', day.id, day, { date: today }, by);
      return day.id;
    }
    const det = deterministicDayId(day.patientId, today);
    const current: PatientDay = {
      ...day, id: await db.days.get(det) ? uuid() : det, date: today,
      handoverNote: '', createdAt: nowIso(), deviceId: deviceId(),
    };
    await db.days.add(current);
    // Новый лист раньше по времени: будущие сутки становятся следующими днями стационара.
    for (const d of await db.days.where('patientId').equals(day.patientId).toArray()) {
      if (d.archivedAt || d.date <= today) continue;
      const n = Number(d.hospitalDay);
      if (d.hospitalDay && Number.isFinite(n)) await updateWithLog(db.days, 'сутки', d.id, d, { hospitalDay: String(n + 1) }, by);
    }
    await db.edits.add({
      id: uuid(), entity: 'сутки', entityId: current.id, patientDayId: current.id, field: 'создано',
      oldValue: '', newValue: today, authorInitials: by, at: nowIso(), deviceId: deviceId(),
    });
    return current.id;
  });
}

/** Мягкое синхронизируемое скрытие ошибочного дубля карты пациента (без DELETE). Пишет аудит в db.edits. */
export async function archiveDuplicatePatient(patientId: string, initials: string, reason = 'дубль'): Promise<void> {
  const by = initials.trim();
  if (!by) throw new Error('Выберите инициалы');
  const why = reason.trim() || 'дубль';
  const at = nowIso();
  const dev = deviceId();
  await db.transaction('rw', [db.patients, db.days, db.edits], async () => {
    const patient = await db.patients.get(patientId);
    if (!patient) throw new Error('Пациент не найден');
    const days = await db.days.where('patientId').equals(patientId).toArray();
    await db.patients.update(patientId, { archivedAt: at, archivedBy: by, archivedReason: why });
    for (const d of days) {
      if (!d.archivedAt) await db.days.update(d.id, { archivedAt: at, archivedBy: by, archivedReason: why });
    }
    await db.edits.add({
      id: uuid(),
      entity: 'пациент',
      entityId: patientId,
      patientDayId: days[0]?.id ?? patientId,
      field: 'archivedAt',
      oldValue: patient.archivedAt ?? '',
      newValue: at,
      reason: why,
      authorInitials: by,
      at,
      deviceId: dev,
    });
  });
  notifyLocalChange();
}

/** Мягкое синхронизируемое скрытие лишнего листа суток (без DELETE). Пишет аудит в db.edits. */
export async function archiveDuplicateDay(dayId: string, initials: string, reason = 'дубль суток'): Promise<void> {
  const by = initials.trim();
  if (!by) throw new Error('Выберите инициалы');
  const why = reason.trim() || 'дубль суток';
  const at = nowIso();
  const dev = deviceId();
  await db.transaction('rw', [db.days, db.edits], async () => {
    const day = await db.days.get(dayId);
    if (!day) throw new Error('Лист не найден');
    await db.days.update(dayId, { archivedAt: at, archivedBy: by, archivedReason: why });
    await db.edits.add({
      id: uuid(),
      entity: 'сутки',
      entityId: dayId,
      patientDayId: dayId,
      field: 'archivedAt',
      oldValue: day.archivedAt ?? '',
      newValue: at,
      reason: why,
      authorInitials: by,
      at,
      deviceId: dev,
    });
  });
  notifyLocalChange();
}

export const CLOSED_ERR = 'Карта закрыта исходом — новые отметки не добавляются';
const HOUR = 3600_000;
/**
 * «внесено позже»: мониторинг и анализы пишутся временем сохранения, поэтому время измерения — начало клетки часа;
 * остальные отметки — по указанному времени события (введение, оценка).
 */
async function lateEntryFor(ev: MarkEvent): Promise<MarkEvent['lateEntry']> {
  const saved = new Date(ev.createdAt).getTime();
  let measured = new Date(ev.time).getTime();
  if ((ev.kind === 'mon' || ev.kind === 'lab') && ev.slot >= 0) {
    const day = await db.days.get(ev.patientDayId);
    if (day) { measured = slotStart(day.date, ev.slot).getTime(); }
  }
  if (!Number.isFinite(measured) || saved - measured <= HOUR) return undefined;
  return { savedAt: ev.createdAt, by: ev.authorInitials || '' };
}
export function lateEntryText(e: { lateEntry?: { savedAt: string; by: string } | null } | null | undefined): string {
  if (!e?.lateEntry) return '';
  const hm = clinicLocale(new Date(e.lateEntry.savedAt), { hour: '2-digit', minute: '2-digit' }, 'time');
  return 'внесено позже · ' + hm + (e.lateEntry.by ? ' · ' + e.lateEntry.by : '');
}

export const AWAITING_DOCTOR_ERR = 'Назначение ждёт подтверждения врача';

export async function addEvent(e: Omit<MarkEvent, 'id' | 'createdAt' | 'deviceId'>, confirmedCancelledAt?: string): Promise<MarkEvent> {
  if ((await db.days.get(e.patientDayId))?.closedAt) throw new Error(CLOSED_ERR);
  if (e.kind === 'rx' && e.status !== 'void') {
    const rx = await db.prescriptions.get(e.rowId);
    if (rx?.awaitingDoctorConfirm) throw new Error(AWAITING_DOCTOR_ERR);
    if (e.status === 'done') {
      const t = Date.parse(e.time);
      if (!Number.isFinite(t)) throw new Error('Укажите время введения в формате ЧЧ:ММ');
      if (futureMark(t, clockNowMs())) throw new Error(FUTURE_MARK_ERR);
      if (afterCancellation(t, rx?.cancelledAt) && confirmedCancelledAt !== rx?.cancelledAt)
        throw new Error('Время введения позже отмены назначения. Подтвердите введение после отмены.');
    }
  }
  const ev: MarkEvent = { ...e, id: uuid(), createdAt: nowIso(), deviceId: deviceId() };
  if (e.kind === 'mon') {
    // Сетка выбирает запись по createdAt: новая отметка или отмена должна быть строго позже предыдущей.
    const prev = await db.events.where('[patientDayId+kind]').equals([e.patientDayId, 'mon']).toArray();
    for (const p of prev) {
      if (p.rowId === e.rowId && p.slot === e.slot && p.createdAt >= ev.createdAt)
        ev.createdAt = new Date(Date.parse(p.createdAt) + 1).toISOString();
    }
  }
  const late = await lateEntryFor(ev);
  if (late) ev.lateEntry = late;
  try { await db.events.add(ev); }
  catch (e) {
    if (isStorageError(e) && !Dexie.currentTransaction) {
      for (const d of getFailedWrites()) {
        if (d.ops.some(o => o.table === 'events' && (o.type === 'add' || o.type === 'put') && o.values.some(v => v.id === ev.id))) await enrichFailedWrite(d.id, true);
      }
    }
    throw e;
  }
  return ev;
}

/** Сохранить один параметр мониторинга в клетке (slot) без переноса прошлых значений и без касания соседних параметров. */
/** Подтверждение для списания: отдельное событие, исходная отметка остаётся как была. */
export async function confirmFutureTime(e: MarkEvent, by: string): Promise<void> {
  if (!by.trim()) throw new Error('Выберите инициалы');
  await db.transaction('rw', db.events, async () => {
    const cur = await db.events.get(e.id);
    if (!cur || cur.kind !== 'rx' || cur.status !== 'done' || cur.time !== e.time)
      throw new Error('Отметка изменилась — откройте её заново');
    const events = await db.events.where('patientDayId').equals(cur.patientDayId).toArray();
    const last = events.filter(x => x.kind === 'rx' && x.rowId === cur.rowId && x.slot === cur.slot).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (last?.id !== cur.id) throw new Error('Отметка изменилась — откройте её заново');
    if (futureTimeConfirmed(cur, events)) return;
    const at = nowIso();
    // Одинаковый номер цикла подтверждения на разных устройствах даёт одно и то же событие.
    const generation = events.filter(x => x.kind === TIME_ACK && x.rowId === cur.id).length;
    const id = 'time_ack:' + cur.id + ':' + cur.time + ':' + generation;
    await db.events.add({ id, patientDayId: cur.patientDayId, kind: TIME_ACK, rowId: cur.id, slot: cur.slot, time: at,
      value: null, status: 'done', note: cur.time, authorInitials: by, createdAt: at, deviceId: deviceId() });
  });
}

/** Отменить только подтверждение: добавляется новое событие, прежние записи сохраняются. */
export async function cancelFutureTimeConfirmation(e: MarkEvent, by: string): Promise<void> {
  if (!by.trim()) throw new Error('Выберите инициалы');
  await db.transaction('rw', db.events, async () => {
    const cur = await db.events.get(e.id);
    if (!cur || cur.kind !== 'rx' || cur.status !== 'done' || cur.time !== e.time)
      throw new Error('Отметка изменилась — откройте её заново');
    const events = await db.events.where('patientDayId').equals(cur.patientDayId).toArray();
    const last = events.filter(x => x.kind === 'rx' && x.rowId === cur.rowId && x.slot === cur.slot).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (last?.id !== cur.id) throw new Error('Отметка изменилась — откройте её заново');
    const active = activeTimeAcks(cur, events);
    if (!active.length) return;
    const at = nowIso();
    await db.events.add({ id: uuid(), patientDayId: cur.patientDayId, kind: TIME_ACK, rowId: cur.id, slot: cur.slot, time: at,
      value: JSON.stringify(active.map(a => a.id)), status: 'void', note: cur.time, reason: 'Подтверждение будущего времени отменено',
      authorInitials: by, createdAt: at, deviceId: deviceId() });
  });
}

export async function saveSingleMon(input: {
  day: PatientDay;
  rowId: string;
  slot: number;
  value: MonValue;
  authorInitials: string;
  species?: string;
  note?: string;
  time?: Date;
}): Promise<MarkEvent> {
  const norms = await latestNorms();
  const group = groupOf(input.day, input.species);
  const flags = norms && group ? flagsFor(input.rowId, input.value, norms.data, group) : {};
  const note = input.note?.trim();
  return addEvent({
    patientDayId: input.day.id,
    kind: 'mon',
    rowId: input.rowId,
    slot: input.slot,
    time: (input.time ?? clockNow()).toISOString(),
    value: input.value,
    status: 'done',
    carried: false,
    authorInitials: input.authorInitials,
    ...(note ? { note } : {}),
    ...(norms && group ? { normsVersionId: norms.id, flags } : {}),
  });
}

/** Заметка по состоянию — новое событие, прошлые не трогаются. */
export async function addStatusNote(day: PatientDay, text: string, by: string, at = clockNow()): Promise<MarkEvent> {
  const { slotIndexOf } = await import('../core/day');
  return addEvent({ patientDayId: day.id, kind: 'note', rowId: 'status', slot: slotIndexOf(day.date, at) ?? 0, time: at.toISOString(), value: null, status: 'done', authorInitials: by, note: text.trim() });
}
/** Ошибочная заметка: append-only void (rowId = id заметки). */
export async function voidStatusNote(dayId: string, noteId: string, by: string): Promise<MarkEvent> {
  return addEvent({ patientDayId: dayId, kind: 'note', rowId: noteId, slot: 0, time: nowIso(), value: null, status: 'void', authorInitials: by });
}

/** Аннулировать ошибочную запись одного параметра мониторинга (append-only void). */
export async function voidSingleMon(dayId: string, rowId: string, slot: number, authorInitials: string): Promise<MarkEvent> {
  if (!authorInitials.trim()) throw new Error('Выберите, кто отмечает');
  return addEvent({
    patientDayId: dayId,
    kind: 'mon',
    rowId,
    slot,
    time: nowIso(),
    value: null,
    status: 'void',
    authorInitials,
  });
}

/** Аннулировать все действующие записи мониторинга за час, включая заметки. */
export async function voidMonSlot(dayId: string, slot: number, authorInitials: string): Promise<void> {
  if (!authorInitials.trim()) throw new Error('Выберите, кто отмечает');
  await db.transaction('rw', db.days, db.events, async () => {
    const events = await db.events.where('[patientDayId+kind]').equals([dayId, 'mon']).toArray();
    const latest = new Map<string, MarkEvent>();
    for (const e of events) if (e.slot === slot) {
      const b = latest.get(e.rowId);
      if (!b || e.createdAt > b.createdAt) latest.set(e.rowId, e);
    }
    for (const e of latest.values()) if (e.status !== 'void') await voidSingleMon(dayId, e.rowId, slot, authorInitials);
  });
}

const str = (v: unknown) => v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
/** Изменить поля записи и записать каждое изменение в журнал правок. */
export async function updateWithLog<T extends { id: string }>(table: Table<T, string>, entity: string, patientDayId: string, rec: T, patch: Partial<T>, authorInitials: string): Promise<number> {
  const logs: EditLog[] = [];
  for (const [k, v] of Object.entries(patch)) {
    const old = (rec as Record<string, unknown>)[k];
    if (str(old) === str(v)) continue;
    logs.push({ id: uuid(), entity, entityId: rec.id, patientDayId, field: k, oldValue: str(old), newValue: str(v), authorInitials, at: nowIso(), deviceId: deviceId() });
  }
  if (!logs.length) return 0;
  await db.transaction('rw', table, db.edits, async () => {
    await table.update(rec.id, patch as never);
    await db.edits.bulkAdd(logs);
  });
  return logs.length;
}

// Инициалы ассистента хранятся только на этом устройстве.
const preferenceMem = new Map<string, string | null>();
function savePreference(k: string, v: string | null) {
  try {
    if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v);
    preferenceMem.delete(k);
  } catch (e) {
    preferenceMem.set(k, v);
    reportStorageError(e);
  }
}
function readPreference(k: string): string | null {
  if (preferenceMem.has(k)) return preferenceMem.get(k) ?? null;
  return localStorage.getItem(k);
}
export function getInitialsList(): string[] { try { return JSON.parse(readPreference('icu.initials') || '[]'); } catch { return []; } }
export function setInitialsList(l: string[]) { savePreference('icu.initials', JSON.stringify(l)); }
export function getCurrentInitials(): string { try { return readPreference('icu.me') || ''; } catch { return ''; } }
export function setCurrentInitials(s: string) { savePreference('icu.me', s); }
/** Окно выполнения по умолчанию, мин. Пусто — весь час клетки. */
export function getDefaultWindow(): number | null { try { const v = readPreference('icu.windowMin'); return v ? Number(v) || null : null; } catch { return null; } }
export function setDefaultWindow(v: number | null) { savePreference('icu.windowMin', v ? String(v) : null); }

export async function latestNorms(): Promise<NormSet | undefined> { return db.normSets.orderBy('version').last(); }
/** Любая правка норм — новая версия целиком (старые версии не меняются); изменения идут в журнал. null — менять нечего. */
export async function saveNorms(data: NormsData, authorInitials: string): Promise<NormSet | null> {
  const prev = await latestNorms();
  const changes = diffNorms(prev?.data ?? emptyNorms(), data);
  if (!changes.length) return null;
  const set: NormSet = { id: uuid(), version: (prev?.version ?? 0) + 1, createdAt: nowIso(), authorInitials, deviceId: deviceId(), data: JSON.parse(JSON.stringify(data)) };
  await db.transaction('rw', db.normSets, db.edits, async () => {
    await db.normSets.add(set);
    await db.edits.bulkAdd(changes.map(c => ({ id: uuid(), entity: 'нормы', entityId: set.id, patientDayId: '', field: c.field, oldValue: c.oldValue, newValue: c.newValue, authorInitials, at: set.createdAt, deviceId: set.deviceId })));
  });
  return set;
}

export async function latestRef<K extends RefKind>(kind: K): Promise<RefMap[K] | null> {
  const all = await db.refSets.where('kind').equals(kind).sortBy('version');
  const last = all[all.length - 1];
  return last ? (last.items as RefMap[K]) : null;
}
/** Список с запасным значением, пока клиника ничего не сохранила (кратности и слизистые — встроенные; остальное пусто). */
export const REF_FALLBACK: { [K in RefKind]: () => RefMap[K] } = {
  drugs: () => [], routes: () => [], staff: () => [], stool: () => [], vomit: () => [], mental: () => [],
  freqs: () => DEFAULT_FREQS.map(x => ({ ...x, fixedHours: [...x.fixedHours] })),
  mucosa: () => DEFAULT_MUCOSA.map(x => ({ ...x })),
};
export async function refList<K extends RefKind>(kind: K): Promise<RefMap[K]> { return (await latestRef(kind)) ?? REF_FALLBACK[kind](); }
export async function currentReference(): Promise<Current & { normsVersion: number | null }> {
  const n = await latestNorms();
  return { norms: n?.data ?? emptyNorms(), drugs: await refList('drugs'), routes: await refList('routes'), frequencies: await refList('freqs'), staff: await refList('staff'),
    mucosa: await refList('mucosa'), stool: await refList('stool'), vomit: await refList('vomit'), mental: await refList('mental'), normsVersion: n?.version ?? null };
}
/** Применить разобранный файл: нормы — новая версия норм, списки — новые версии; всё пишется в журнал правок. */
export async function applyReference(imp: ParsedRef, authorInitials: string, logNote?: string): Promise<{ normsVersion: number | null; changes: number }> {
  const cur = await currentReference();
  let changes = 0, normsVersion: number | null = null;
  if (imp.norms) { const set = await saveNorms(mergeNorms(cur.norms, imp.norms), authorInitials); if (set) { normsVersion = set.version; changes += diffNorms(cur.norms, set.data).length; } }
  const at = nowIso();
  const ENT: Record<RefKind, string> = { drugs: 'препараты', freqs: 'кратности', routes: 'пути введения', staff: 'сотрудники', mucosa: 'слизистые', stool: 'стул', vomit: 'рвота', mental: 'сознание / боль' };
  const addList = async (kind: RefKind, items: RefMap[RefKind], log: { field: string; o: string; n: string }[]) => {
    if (!log.length) return;
    const prev = await db.refSets.where('kind').equals(kind).sortBy('version');
    const set: RefSet = { id: uuid(), kind, version: (prev[prev.length - 1]?.version ?? 0) + 1, createdAt: at, authorInitials, deviceId: deviceId(), items: JSON.parse(JSON.stringify(items)) };
    await db.transaction('rw', db.refSets, db.edits, async () => {
      await db.refSets.add(set);
      await db.edits.bulkAdd(log.map(l => ({ id: uuid(), entity: ENT[kind], entityId: set.id, patientDayId: '', field: l.field, oldValue: l.o, newValue: l.n, authorInitials, at, deviceId: set.deviceId })));
    });
    changes += log.length;
  };
  if (imp.drugs) {
    const d = diffDrugs(cur.drugs, imp.drugs);
    await addList('drugs', imp.drugs, [...d.added.map(x => ({ field: x, o: '', n: 'добавлен' })), ...d.removed.map(x => ({ field: x, o: 'был', n: 'удалён' })), ...d.changed.map(x => ({ field: x, o: 'изменён', n: 'изменён' }))]);
  }
  if (imp.routes) {
    const d = diffRoutes(cur.routes, imp.routes);
    await addList('routes', imp.routes, [...d.added.map(x => ({ field: x, o: '', n: 'добавлен' })), ...d.removed.map(x => ({ field: x, o: 'был', n: 'удалён' }))]);
  }
  if (imp.frequencies) {
    const d = diffFreqs(cur.frequencies, imp.frequencies);
    await addList('freqs', imp.frequencies, [...d.added.map(x => ({ field: x, o: '', n: 'добавлена' })), ...d.removed.map(x => ({ field: x, o: 'была', n: 'удалена' })), ...d.changed.map(x => ({ field: x, o: 'изменена', n: 'изменена' }))]);
  }
  const lst = (kind: RefKind, d: { added: string[]; removed: string[]; changed: string[] }, items: RefMap[RefKind]) =>
    addList(kind, items, [...d.added.map(x => ({ field: x, o: '', n: 'добавлено' })), ...d.removed.map(x => ({ field: x, o: 'было', n: 'удалено' })), ...d.changed.map(x => ({ field: x, o: 'изменено', n: 'изменено' }))]);
  if (imp.staff) await lst('staff', diffStaff(cur.staff, imp.staff), imp.staff);
  if (imp.mucosa) await lst('mucosa', diffMucosa(cur.mucosa, imp.mucosa), imp.mucosa);
  for (const k of ['stool', 'vomit', 'mental'] as const) if (imp[k]) await lst(k, diffRoutes(cur[k], imp[k]!), imp[k]!);
  if (logNote) {
    await db.edits.add({ id: uuid(), entity: 'справочники', entityId: '', patientDayId: '', field: 'импорт', oldValue: '', newValue: logNote, authorInitials, at: nowIso(), deviceId: deviceId() });
  }
  return { normsVersion, changes };
}

const APPROVED_FLAG = 'icu.approvedRef';
let approvedFlagMem = '';
export function approvedRefFlag(): string {
  try { return localStorage.getItem(APPROVED_FLAG) || approvedFlagMem; } catch { return approvedFlagMem; }
}
/** Текущая версия: «applied»/«dismissed» пишутся с номером версии. Старый флаг без версии (предыдущий справочник) предложением не считается. */
export function currentApprovedStatus(): 'applied' | 'dismissed' | '' {
  const f = approvedRefFlag();
  if (f === `${APPROVED_VERSION}:applied`) return 'applied';
  if (f === `${APPROVED_VERSION}:dismissed`) return 'dismissed';
  return '';
}
export function setApprovedRefFlag(v: 'applied' | 'dismissed' | '') {
  approvedFlagMem = v ? `${APPROVED_VERSION}:${v}` : '';
  try { if (approvedFlagMem) localStorage.setItem(APPROVED_FLAG, approvedFlagMem); else localStorage.removeItem(APPROVED_FLAG); } catch { /* нет хранилища */ }
}
/** Для тестов и редких случаев: записать сырое значение флага (например, «applied» предыдущей версии). */
export function setApprovedRefFlagRaw(v: string) {
  approvedFlagMem = v;
  try { if (v) localStorage.setItem(APPROVED_FLAG, v); else localStorage.removeItem(APPROVED_FLAG); } catch { /* нет хранилища */ }
}
export async function isReferenceStoreEmpty(): Promise<boolean> {
  return (await db.normSets.count()) === 0 && (await db.refSets.count()) === 0;
}
/** Записать утверждённый справочник через тот же путь, что и импорт из файла. */
export async function applyApprovedReference(): Promise<{ normsVersion: number | null; changes: number }> {
  const r = await applyReference(parseApproved(), APPROVED_BY, APPROVED_LOG);
  setApprovedRefFlag('applied');
  return r;
}
/** На пустом устройстве — записать сразу. Если справочники уже есть (в том числе предыдущий утверждённый) — не затирать, вернуть «offered». */
export async function seedApprovedReference(): Promise<'seeded' | 'offered' | 'done'> {
  if (await isReferenceStoreEmpty()) { await applyApprovedReference(); return 'seeded'; }
  if (currentApprovedStatus() === 'applied' || currentApprovedStatus() === 'dismissed') return 'done';
  if (previewImport(await currentReference(), parseApproved()).total === 0) { setApprovedRefFlag('applied'); return 'done'; }
  return 'offered';
}


export async function addPhoto(p: Omit<Photo, 'id' | 'createdAt' | 'deviceId'>): Promise<Photo> {
  const ph: Photo = { ...p, id: uuid(), createdAt: nowIso(), deviceId: deviceId() };
  await db.transaction('rw', db.photos, db.edits, async () => {
    await db.photos.add(ph);
    await db.edits.add({ id: uuid(), entity: 'фото', entityId: ph.id, patientDayId: ph.patientDayId, field: 'добавлено', oldValue: '', newValue: ph.scope === 'patient' ? 'фото пациента' : `${ph.caption} · час ${ph.slot}`, authorInitials: ph.authorInitials, at: ph.createdAt, deviceId: ph.deviceId });
  });
  return ph;
}
/** Фото очищается (thumb/full стираются), остаётся лёгкая пометка «удалено» и запись в журнале (без base64 в журнале). */
export async function voidPhoto(ph: Photo, by: string): Promise<void> {
  const at = nowIso(), dev = deviceId();
  await db.transaction('rw', db.photos, db.edits, async () => {
    await db.photos.update(ph.id, { thumb: '', full: '', voidedAt: at, voidedBy: by });
    await db.edits.add({ id: uuid(), entity: 'фото', entityId: ph.id, patientDayId: ph.patientDayId, field: 'voidedAt', oldValue: '', newValue: at, authorInitials: by, at, deviceId: dev });
  });
}
export const livePhotos = (list: Photo[]) => list.filter(p => !p.voidedAt);
export function getLastRoute(): string { try { return localStorage.getItem('icu.lastRoute') || ''; } catch { return ''; } }
export function setLastRoute(r: string) { try { if (r) localStorage.setItem('icu.lastRoute', r); } catch { /* нет хранилища */ } }


// ───────── Исход ─────────
export async function activeOutcomeFor(patientId: string): Promise<Outcome | null> {
  const [outcomes, days] = await Promise.all([db.outcomes.where('patientId').equals(patientId).toArray(), db.days.where('patientId').equals(patientId).toArray()]);
  return currentOutcome(outcomes, days);
}
export interface OutcomeInputDb { kind: OutcomeKind; time: string; doctor: string; ownerConsent: boolean; authorInitials: string }
/** Записать исход: карта закрывается, назначения без отмены отменяются временем исхода, открытые инфузии останавливаются. Всё — в журнал. */
export async function recordOutcome(patientId: string, patientDayId: string, i: OutcomeInputDb): Promise<Outcome> {
  const err = validateOutcome({ kind: i.kind, time: i.time, doctor: i.doctor, authorInitials: i.authorInitials, ownerConsent: i.ownerConsent });
  if (err) throw new Error(err);
  if (await activeOutcomeFor(patientId)) throw new Error('Исход уже записан — сначала отмените его');
  const at = nowIso(), dev = deviceId();
  const out: Outcome = { id: uuid(), patientId, patientDayId, kind: i.kind, time: new Date(i.time).toISOString(), doctor: i.doctor.trim(), ownerConsent: i.kind === 'euthanized' ? i.ownerConsent : false,
    authorInitials: i.authorInitials, createdAt: at, deviceId: dev, cancelledRxIds: [], stopEventIds: [] };
  const log = (entity: string, entityId: string, dayId: string, field: string, oldValue: string, newValue: string): EditLog => ({ id: uuid(), entity, entityId, patientDayId: dayId, field, oldValue, newValue, authorInitials: i.authorInitials, at, deviceId: dev });
  await db.transaction('rw', [db.outcomes, db.days, db.prescriptions, db.infEvents, db.photos, db.edits], async () => {
    const allDays = await db.days.where('patientId').equals(patientId).toArray();
    const days = allDays.filter(d => inCurrentEpisode(d, allDays));
    const logs: EditLog[] = [log('исход', out.id, patientDayId, 'записан', '', `${outcomeLabel(out.kind)} · ${hhmm(out.time)} · ${out.doctor}${out.kind === 'euthanized' ? ' · согласие владельца получено' : ''}`)];
    for (const d of days) {
      await db.days.update(d.id, { closedAt: out.time });
      logs.push(log('сутки', d.id, d.id, 'closedAt', d.closedAt ?? '', out.time));
      for (const r of await db.prescriptions.where('patientDayId').equals(d.id).toArray()) {
        if (r.cancelledAt) continue;
        await db.prescriptions.update(r.id, { cancelledAt: out.time, cancelledBy: i.authorInitials });
        out.cancelledRxIds.push(r.id);
        logs.push(log('назначение', r.id, d.id, 'cancelledAt', '', out.time));
      }
    }
    const views = buildInfusions((await db.infEvents.where('patientId').equals(patientId).toArray()).filter(e => days.some(d => d.id === e.patientDayId)));
    for (const v of views) {
      if (!v.current && v.pausedMs == null) continue;
      const stop: InfEvent = { id: uuid(), patientId, patientDayId, infusionId: v.infusionId, kind: 'stop', time: new Date(Math.max(new Date(out.time).getTime(), v.lastEventMs)).toISOString(),
        solution: '', additives: '', rate: '', rateUnit: '', auto: true, authorInitials: i.authorInitials, createdAt: at, deviceId: dev };
      await db.infEvents.add(stop); out.stopEventIds.push(stop.id);
      logs.push(log('инфузия', v.infusionId, patientDayId, 'остановлена исходом', '', hhmm(stop.time)));
    }
    for (const ph of (await db.photos.where('patientId').equals(patientId).toArray()).filter(ph => days.some(d => d.id === ph.patientDayId))) {
      if (ph.voidedAt && !ph.thumb && !ph.full) continue;
      await db.photos.update(ph.id, { thumb: '', full: '', voidedAt: ph.voidedAt ?? at, voidedBy: ph.voidedBy ?? i.authorInitials });
      logs.push(log('фото', ph.id, ph.patientDayId || patientDayId, 'удалено исходом', '', outcomeLabel(out.kind)));
    }
    await db.outcomes.add(out);
    await db.edits.bulkAdd(logs);
  });
  return out;
}
/** Отмена исхода — исправление ошибки: причина обязательна, всё возвращается как было, запись остаётся в журнале. */
export async function voidOutcome(outcomeId: string, by: string, reason: string): Promise<void> {
  if (!by.trim()) throw new Error('Выберите инициалы');
  if (!reason.trim()) throw new Error('Укажите причину отмены');
  const out = await db.outcomes.get(outcomeId); if (!out || out.voidedAt) throw new Error('Исход уже отменён');
  const at = nowIso(), dev = deviceId();
  const log = (entity: string, entityId: string, dayId: string, field: string, oldValue: string, newValue: string): EditLog => ({ id: uuid(), entity, entityId, patientDayId: dayId, field, oldValue, newValue, authorInitials: by, at, deviceId: dev });
  await db.transaction('rw', [db.outcomes, db.days, db.prescriptions, db.infEvents, db.edits], async () => {
    const logs: EditLog[] = [log('исход', out.id, out.patientDayId, 'отменён', `${outcomeLabel(out.kind)} · ${hhmm(out.time)}`, `причина: ${reason.trim()}`)];
    const all = await db.days.where('patientId').equals(out.patientId).toArray();
    const home = all.find(d => d.id === out.patientDayId);
    if (home && !inCurrentEpisode(home, all)) throw new Error('Это исход прошлой госпитализации — после повторного поступления его не отменить');
    for (const d of all.filter(d => inCurrentEpisode(d, all))) {
      await db.days.update(d.id, { closedAt: undefined });
      logs.push(log('сутки', d.id, d.id, 'closedAt', d.closedAt ?? '', ''));
    }
    for (const id of out.cancelledRxIds) {
      const r = await db.prescriptions.get(id);
      if (r && r.cancelledAt === out.time) { await db.prescriptions.update(id, { cancelledAt: null, cancelledBy: null }); logs.push(log('назначение', id, r.patientDayId, 'cancelledAt', out.time, '')); }
    }
    for (const id of out.stopEventIds) {
      const e = await db.infEvents.get(id);
      if (e && !e.voidedAt) { await db.infEvents.update(id, { voidedAt: at, voidedBy: by }); logs.push(log('инфузия', e.infusionId, e.patientDayId, 'остановка исходом снята', hhmm(e.time), '')); }
    }
    await db.outcomes.update(out.id, { voidedAt: at, voidedBy: by, voidReason: reason.trim() });
    await db.edits.bulkAdd(logs);
  });
}

// ───────── Инфузии ─────────
export async function addInfEvent(e: Omit<InfEvent, 'id' | 'createdAt' | 'deviceId'>): Promise<InfEvent> {
  if (await activeOutcomeFor(e.patientId)) throw new Error(CLOSED_ERR);
  const ev: InfEvent = { ...e, id: uuid(), createdAt: nowIso(), deviceId: deviceId() };
  await db.infEvents.add(ev);
  return ev;
}
/** Отменить запись инфузии (ошибка ввода): пометка с записью в журнале, сама запись остаётся. */
export async function voidInfEvent(ev: InfEvent, by: string): Promise<void> {
  if (await activeOutcomeFor(ev.patientId)) throw new Error(CLOSED_ERR);
  await updateWithLog(db.infEvents, 'инфузия', ev.patientDayId, ev, { voidedAt: nowIso(), voidedBy: by }, by);
}

export const READMIT_RX_NOTE = 'перенесено — сверьте вес и дозу';
export const READMIT_INF_NOTE = 'перенесено — сверьте дозу';

/** Последний лист прошлой госпитализации и что на нём было активно до исхода (для выбора при повторном поступлении). */
export async function readmitSource(patientId: string) {
  const [outcomes, allDays] = await Promise.all([db.outcomes.where('patientId').equals(patientId).toArray(), db.days.where('patientId').equals(patientId).toArray()]);
  const outcome = currentOutcome(outcomes, allDays);
  if (!outcome) return null;
  const days = allDays.filter(d => !d.archivedAt);
  const last = days.find(d => d.id === outcome.patientDayId) ?? days.slice().sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))[0];
  if (!last) return null;
  // Исход отменяет активные назначения временем исхода; отменённые врачом раньше — не активны.
  const rxs = rxsOnDay(last, await db.prescriptions.toArray(), allDays).filter(r => !r.cancelledAt || r.cancelledAt === outcome.time || outcome.cancelledRxIds.includes(r.id));
  const infEvents = await db.infEvents.where('patientId').equals(patientId).toArray();
  const stoppedByOutcome = new Set(infEvents.filter(e => outcome.stopEventIds.includes(e.id)).map(e => e.infusionId));
  const infs = buildInfusions(infEvents)
    .filter(v => v.stoppedMs == null || stoppedByOutcome.has(v.infusionId))
    .map(v => { const seg = v.lastRunning ?? v.segments[v.segments.length - 1]; return { infusionId: v.infusionId, solution: seg.solution, additives: seg.additives, rate: seg.rate, rateUnit: seg.rateUnit }; });
  return { outcome, last, rxs, infs };
}

export interface ReadmitOpts { hospitalDay: string; ward?: WardId; doctor?: string; status?: string; problems?: string; copyRxIds?: string[]; copyInfIds?: string[]; now?: Date }
/** Повторное поступление выписанного/переведённого пациента: новый лист того же пациента. Прошлые листы и исход не меняются. */
export async function readmitPatient(patientId: string, by: string, opts: ReadmitOpts): Promise<PatientDay> {
  if (!by.trim()) throw new Error('Выберите инициалы');
  const patient = await db.patients.get(patientId);
  if (!patient || patient.archivedAt) throw new Error('Пациент не найден или скрыт');
  const src = await readmitSource(patientId);
  if (!src) throw new Error('Карта не закрыта исходом — повторное поступление не нужно');
  if (isLethalOutcome(src.outcome.kind)) throw new Error('Летальный исход — повторное поступление невозможно');
  const now = opts.now ?? clockNow();
  const { date, startSlot } = admitStart(now);
  const at = nowIso();
  const det = deterministicDayId(patientId, date);
  const day: PatientDay = {
    ...emptyDay(patientId, date),
    id: await dayOnDate(patientId, date) || await db.days.get(det) ? uuid() : det,
    hospitalDay: opts.hospitalDay.trim() || '1',
    doctor: opts.doctor ?? src.last.doctor,
    status: opts.status ?? '',
    problems: opts.problems ?? '',
    chronic: src.last.chronic ?? '',
    allergies: src.last.allergies ?? '',
    normGroup: src.last.normGroup ?? '',
    ...(startSlot ? { startSlot } : {}),
    readmittedAt: at,
    createdAt: at,
  };
  const rxIds = new Set(opts.copyRxIds ?? []);
  const infIds = new Set(opts.copyInfIds ?? []);
  const rxs: Prescription[] = src.rxs.filter(r => rxIds.has(r.id)).map(r => {
    const id = uuid();
    const c: Prescription = { ...r, id, patientDayId: day.id, createdAt: at, deviceId: deviceId(), cancelledAt: null, cancelledBy: null,
      billed: undefined, billedAt: null, billedBy: null, awaitingDoctorConfirm: true, confirmedAt: null, confirmedBy: null, needsReview: READMIT_RX_NOTE };
    // Курс продолжается от новой записи: id снимков курса не столкнутся со снимками прошлой госпитализации.
    if (r.courseOriginId || r.courseLen || r.courseUntilCancel) Object.assign(c, { courseOriginId: id, courseStartDate: date, courseDate: date });
    return c;
  });
  const planned = src.infs.filter(i => infIds.has(i.infusionId)).map(i => ({ id: uuid(), solution: i.solution, additives: i.additives, rate: i.rate, rateUnit: i.rateUnit, needsReview: READMIT_INF_NOTE }));
  if (planned.length) day.plannedInfusions = planned;
  await db.transaction('rw', [db.patients, db.days, db.prescriptions, db.edits], async () => {
    await db.days.add(day);
    if (rxs.length) await db.prescriptions.bulkAdd(rxs);
    if (isWard(opts.ward) && opts.ward !== patient.ward) await db.patients.update(patientId, { ward: opts.ward });
    await db.edits.add({ id: uuid(), entity: 'пациент', entityId: patientId, patientDayId: day.id, field: 'повторное поступление', oldValue: outcomeLabel(src.outcome.kind) + ' · ' + hhmm(src.outcome.time),
      newValue: date + ' · день ' + day.hospitalDay + ' · перенесено назначений: ' + rxs.length + ', инфузий: ' + planned.length, authorInitials: by.trim(), at, deviceId: deviceId() });
  });
  return day;
}
