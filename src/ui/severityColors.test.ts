import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');

it('критическая тяжесть красная в обеих темах, без фиолетового, карточка с бледно-красным фоном', () => {
  const css = read('./styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const tokens = read('./tokens.css');
  const [light, dark] = tokens.split(':root.dark');
  expect(light).toContain('--sev-critical:#c4161c;');
  expect(dark).toContain('--sev-critical:#ff453a;');

  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(m => /sev-red|sev-critical/.test(m[1]));
  expect(rules.length).toBeGreaterThan(0);
  for (const [, selector, body] of rules) {
    expect(body, selector).not.toMatch(/purple|#6e44c9|#bf8cff|#542a68/i);
  }
  expect(css).toContain('.pcard.sev-red{border-left-color:var(--sev-critical);background:color-mix(in srgb,var(--sev-critical) 10%,var(--card))}');
  expect(css).toContain('.sevbtn.sev-red:before,.sev-legend-dot{background:var(--sev-critical)}');
  expect(css).toContain('.sevbtn.sev-red,.sev-critical-label{color:var(--sev-critical)}');
});

it('в выборе тяжести «Критический» того же цвета, что на карточке', () => {
  const css = read('./styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  expect(css).toMatch(/\.sevpick button\.sev-red\{[^}]*color:var\(--sev-critical\)/);
  expect(css.indexOf('.sevpick button.sev-red')).toBeGreaterThan(css.indexOf('.sevpick button{'));
});
