// Телефон владельца (ссылка tel:) и статус поступления пациента (в ОРИТ / запланирован).

export type PatientAdmissionStatus = 'active' | 'planned';

/** Статус поступления: у старых записей поля нет — это активный пациент в ОРИТ. */
export function patientAdmissionStatus(p: { status?: string } | null | undefined): PatientAdmissionStatus {
  return p?.status === 'planned' ? 'planned' : 'active';
}

export function isPlannedPatient(p: { status?: string } | null | undefined): boolean {
  return patientAdmissionStatus(p) === 'planned';
}

/**
 * Нормализация номера для ссылки tel:.
 * 8XXXXXXXXXX / 7XXXXXXXXXX / 9XXXXXXXXX (РФ) → tel:+7XXXXXXXXXX.
 * Если цифр меньше 5 — возвращаем null, чтобы не рисовать битую ссылку.
 */
export function normalizePhoneHref(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  const hasPlus = s.startsWith('+');
  const digits = s.replace(/\D/g, '');
  if (digits.length < 5) return null;
  if (hasPlus) return 'tel:+' + digits;
  if (digits.length === 11 && (digits[0] === '8' || digits[0] === '7')) return 'tel:+7' + digits.slice(1);
  if (digits.length === 10 && digits[0] === '9') return 'tel:+7' + digits;
  return 'tel:' + digits;
}

export function formatPhoneDisplay(raw: string | null | undefined): string {
  return (raw ?? '').trim();
}
