import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DayPrintView } from './print';
import type { PrintPage, PrintSheetModel } from '../core/print';

const render = (severity: string) => renderToStaticMarkup(createElement(DayPrintView, { pages: [{
  page: 1, total: 1, showPassport: true, showHourHead: false, rows: [], blocks: [], footer: '',
  model: { patientName: 'Тест', severity, chronic: '' } as PrintSheetModel,
}] }));

it('печать: тяжесть в легенде и жирный «Критический»', () => {
  const critical = render('Критический');
  const stable = render('Стабильный');
  const legend = critical.match(/<div class="print-legend">(.*?)<\/div>/)?.[1] ?? '';
  expect(legend).toContain('тяжесть:');
  expect(legend).toContain('Нестабильный');
  expect(legend).toContain('Стабильный');
  expect(critical).toMatch(/<span class="print-severity-critical">Критический<\/span>/);
  expect(stable.split('</header>')[0]).not.toContain('print-severity-critical');
  const css = readFileSync(new URL('./print.css', import.meta.url), 'utf8');
  expect(css).toMatch(/\.print-page \.print-severity-critical\{[^}]*font-weight:900/);
});
