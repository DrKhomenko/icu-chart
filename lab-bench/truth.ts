// Эталоны бенча анализов (значения как напечатаны на снимке). Сверены Александром/ботом по снимкам 7 дек 2026.
export interface Truth { code: string; value: string; unit?: string; flag?: string }
export interface Job { name: string; prefix: string; truth: Truth[] }
const E = (code: string, unit: string, flag: string): Truth => ({ code, value: 'ERR', unit, flag });
const H = (rows: [string, string, string?][]): Truth[] => rows.map(([code, value, flag]) => ({ code, value, flag: flag ?? '' }));

export const JOBS: Job[] = [
  { name: 'easyra-1', prefix: '47e403af', truth: [E('CREA', 'mg/dL', 'SE'), E('BUN', 'mg/dL', 'SE'), { code: 'ALT', value: '62.6', unit: 'U/L', flag: '' }, { code: 'ALB', value: '3.9', unit: 'g/dL', flag: '' }] },
  { name: 'easyra-2', prefix: '5e228c99', truth: [E('TBIL', 'mg/dL', 'LL'), { code: 'BUN', value: '25.8', unit: 'mg/dL', flag: '' }, { code: 'ALB', value: '2.0', unit: 'g/dL', flag: '' }] },
  { name: 'easyra-3', prefix: '2ceb1db5', truth: [E('CREA', 'mg/dL', 'SE'), E('BUN', 'mg/dL', 'SE'), { code: 'ALT', value: '62.6', unit: 'U/L', flag: '' }, { code: 'ALB', value: '3.9', unit: 'g/dL', flag: '' }] },
  { name: 'hema-screen', prefix: 'a3704b29', truth: H([['WBC', '10.06'], ['LYM#', '2.92'], ['MID#', '1.42'], ['GRA#', '5.72'], ['LYM%', '29'], ['MID%', '14.1', 'H'], ['GRA%', '56.9', 'L'],
    ['RBC', '7.25'], ['HGB', '155'], ['MCHC', '306'], ['MCH', '21.4'], ['MCV', '69.9'], ['RDW-CV', '14.88'], ['RDW-SD', '42.5'], ['HCT', '50.7'], ['PLT', '305'],
    ['MPV', '8'], ['PDW', '14.6'], ['PCT', '0.243'], ['P-LCR', '16.5']]) },
  { name: 'hema-receipt', prefix: '4cd12ccc', truth: H([['WBC', '11.11'], ['LYM#', '2.87'], ['MID#', '0.97'], ['GRA#', '7.27'], ['LYM%', '25.8'], ['MID%', '8.7'], ['GRA%', '65.5'],
    ['RBC', '8.27'], ['HGB', '169'], ['MCHC', '298', 'L'], ['MCH', '20.5'], ['MCV', '68.7'], ['RDW-CV', '15.84', 'H'], ['RDW-SD', '44.8'], ['HCT', '56.8', 'H'], ['PLT', '358'],
    ['MPV', '7.6'], ['PDW', '13.2'], ['PCT', '0.27'], ['P-LCR', '14.8']]) },
  { name: 'drichem', prefix: '2576af1c', truth: [{ code: 'TCHO-PS', value: '314', unit: 'mg/dl', flag: 'H' }, { code: 'ALP-PS', value: '47', unit: 'U/l', flag: '' }] },
];
// Синтетика для проверки конвейера (не в отчёт точности по реальным снимкам).
export const SYNTH: Job[] = [
  { name: 'synth-hema', prefix: 'synth-hema', truth: [{ code: 'WBC', value: '11.11' }, { code: 'LYM#', value: '2.87' }, { code: 'MCHC', value: '298', flag: 'L' }, { code: 'RDW-CV', value: '15.84', flag: 'H' }, { code: 'HCT', value: '56.8', flag: 'H' }, { code: 'PLT', value: '358' }] },
  { name: 'synth-dri', prefix: 'synth-dri', truth: [{ code: 'TCHO-PS', value: '314', unit: 'mg/dl', flag: 'H' }, { code: 'ALP-PS', value: '47', unit: 'U/l' }] },
];
SYNTH.push({ name: 'synth-easyra', prefix: 'synth-easyra', truth: [E('CREA', 'mg/dL', 'SE'), E('BUN', 'mg/dL', 'SE'), { code: 'ALT', value: '62.6', unit: 'U/L', flag: '' }, { code: 'ALB', value: '3.9', unit: 'g/dL', flag: '' }] });
