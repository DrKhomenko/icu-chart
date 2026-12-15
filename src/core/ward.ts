/** Три палаты доски ОРИТ. У старых пациентов поля нет: кошка и собака попадают в свою палату по виду, инфекция — только если её назначили. */
export const WARDS = [
  { id: 'cats', label: 'Кошачий' },
  { id: 'dogs', label: 'Собачий' },
  { id: 'infectious', label: 'Инфекция' },
] as const;
export type WardId = (typeof WARDS)[number]['id'];

export function isWard(s: string | undefined | null): s is WardId {
  return s === 'cats' || s === 'dogs' || s === 'infectious';
}
export function wardLabel(id: string | undefined | null): string {
  return WARDS.find(w => w.id === id)?.label ?? '';
}
export function wardOf(p: { ward?: string | null; species?: string | null }): WardId | '' {
  if (isWard(p.ward)) return p.ward;
  const s = (p.species ?? '').trim().toLowerCase();
  if (s.startsWith('кош') || s === 'cat' || s === 'feline') return 'cats';
  if (s.startsWith('соб') || s === 'dog' || s === 'canine') return 'dogs';
  return '';
}
