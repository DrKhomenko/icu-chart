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
  expect(css).toContain('.pcard.sev-red{border-left:10px solid var(--sev-critical);padding-left:15px;background:color-mix(in srgb,var(--sev-critical) 14%,var(--card));--mut:#4b5563;--critical-text:#4b5563}');
  expect(css).toContain('.sevbtn.sev-red:before,.sev-legend-dot{background:var(--sev-critical)}');
  expect(css).toContain('.sevbtn.sev-red,.sev-critical-label{color:var(--sev-critical)}');
});

it('в выборе тяжести «Критический» того же цвета, что на карточке', () => {
  const css = read('./styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  expect(css).toMatch(/\.sevpick button\.sev-red\{[^}]*color:var\(--sev-critical\)/);
  expect(css.indexOf('.sevpick button.sev-red')).toBeGreaterThan(css.indexOf('.sevpick button{'));
});

it('критическая карточка выделяется сильнее остальных, а её текст имеет контраст не ниже 4.5:1', () => {
  const css = read('./styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  expect(css).toContain('.pcard{border-left:7px solid var(--line2)}');
  expect(css).toContain('.pcard.sev-yellow{border-left-color:var(--amber);background:color-mix(in srgb,var(--amber) 10%,var(--card))}');
  expect(css).toContain('.pcard.sev-green{border-left-color:var(--sev-green);background:color-mix(in srgb,var(--sev-green) 6%,var(--card))}');
  expect(css).toContain(':root.dark .pcard.sev-red{background:color-mix(in srgb,var(--sev-critical) 22%,var(--card));--mut:#e5e7eb;--critical-text:#e5e7eb}');
  expect(css).toContain(':root .pcard.sev-red :is(.muted,.link,a:not(.btn.pri),.tag:not(.sev-critical-label,.feedban-tag,.out,.course-tag)){color:var(--critical-text)}');
  expect(css).toContain('.pcard.sev-red :is(.tag.sev-critical-label,.sevbtn.sev-red){background:var(--sev-critical);border-color:var(--sev-critical);color:#fff}');
  expect(css).toContain(':root.dark .pcard.sev-red :is(.tag.sev-critical-label,.sevbtn.sev-red){background:#c4161c;border-color:#c4161c}');

  const rule = (selector: string) => {
    const start = css.indexOf('\n' + selector + '{');
    expect(start, selector).toBeGreaterThanOrEqual(0);
    return css.slice(start + selector.length + 2, css.indexOf('}', start));
  };
  const token = (text: string, name: string) => {
    const m = text.match(new RegExp('(?:^|[;{\\s])' + name + ':(#[0-9a-fA-F]{3,6})(?:[;}]|$)'));
    if (!m) throw new Error('Нет цвета ' + name);
    return m[1];
  };
  type RGB = number[];
  const rgb = (hex: string): RGB => {
    const h = hex.slice(1);
    const full = h.length === 3 ? [...h].map(c => c + c).join('') : h;
    return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16));
  };
  const mix = (a: RGB, b: RGB, p: number): RGB => a.map((v, i) => v * p / 100 + b[i] * (1 - p / 100));
  const lum = (c: RGB) => c.map(v => { const x = v / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; })
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const contrast = (a: RGB, b: RGB) => {
    const x = lum(a), y = lum(b);
    return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
  };
  const [lightTokens, darkTokens] = read('./tokens.css').split(':root.dark');
  for (const dark of [false, true]) {
    const base = rule(dark ? ':root.dark' : ':root');
    const tokens = dark ? darkTokens : lightTokens;
    const card = rgb(token(base, '--card'));
    const critical = rgb(token(tokens, '--sev-critical'));
    const redRule = rule(dark ? ':root.dark .pcard.sev-red' : '.pcard.sev-red');
    const percent = (text: string) => Number(text.match(/background:color-mix\(in srgb,var\(--[\w-]+\) (\d+)%/)![1]);
    const red = mix(critical, card, percent(redRule));
    const yellow = mix(rgb(token(base, '--amber')), card, percent(rule('.pcard.sev-yellow')));
    const green = mix(rgb(token(css, '--sev-green')), card, percent(rule('.pcard.sev-green')));
    expect(contrast(red, card)).toBeGreaterThan(contrast(yellow, card));
    expect(contrast(red, card)).toBeGreaterThan(contrast(green, card));
    for (const fg of [rgb(token(redRule, '--mut')), rgb(token(redRule, '--critical-text')), rgb(token(base, '--txt'))]) {
      expect(contrast(fg, card)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(fg, red)).toBeGreaterThanOrEqual(4.5);
    }
    const tagRule = rule(dark ? ':root.dark .pcard.sev-red :is(.tag.sev-critical-label,.sevbtn.sev-red)' : '.pcard.sev-red :is(.tag.sev-critical-label,.sevbtn.sev-red)');
    const tag = dark ? rgb(token(tagRule, 'background')) : critical;
    expect(contrast(rgb('#ffffff'), tag)).toBeGreaterThanOrEqual(4.5);
  }
});
