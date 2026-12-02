/**
 * Defect injection: known-bad copies of a design, so the eval can be checked against ground truth without
 * human labels. Each defect is a script appended to the document; it marks `<html data-eval-perturbed>` with
 * `applied`, or `skipped` when the design has nothing it can break (no image to break, for example).
 */

const PRELUDE = `
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' };
  const ownText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
  const textEls = () => [...document.body.querySelectorAll('*')].filter((el) => ownText(el) && visible(el));
  const size = (el) => parseFloat(getComputedStyle(el).fontSize);
  const largest = () => textEls().sort((a, b) => size(b) - size(a))[0];
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const mark = (ok) => document.documentElement.setAttribute('data-eval-perturbed', ok ? 'applied' : 'skipped');
`

export const DEFECTS = {
  /** The headline nudged 10px off the edge everything else shares. Subtle on purpose. */
  misalign: `const el = largest(); if (!el) return mark(false); el.style.translate = '10px 0'; mark(true);`,
  /** Body copy faded to an unreadable grey. */
  'low-contrast': `const els = textEls().filter((el) => size(el) <= 18); if (!els.length) return mark(false); for (const el of els) el.style.opacity = '0.3'; mark(true);`,
  /** Random vertical gaps between stacked blocks. */
  'spacing-chaos': `
    const blocks = [...document.body.querySelectorAll('*')].filter((el) => visible(el) && el.parentElement && el.parentElement.children.length >= 3 && ['block', 'flex', 'grid'].includes(getComputedStyle(el).display)).slice(0, 24);
    if (blocks.length < 3) return mark(false);
    for (const el of blocks) el.style.marginTop = Math.round(rand() * 48) + 'px';
    mark(true);`,
  /** Extra sizes and families sprinkled over the text. */
  'font-soup': `
    const els = textEls(); if (els.length < 4) return mark(false);
    const sizes = ['11px', '15px', '19px', '27px']; const families = ['Georgia, serif', '"Courier New", monospace', 'Impact, sans-serif'];
    els.forEach((el, i) => { if (i % 3 === 1) { el.style.fontSize = sizes[i % sizes.length]; el.style.fontFamily = families[i % families.length]; } });
    mark(true);`,
  /** The headline cut off mid-word by its own box. */
  'clipped-headline': `
    const el = largest(); if (!el) return mark(false);
    Object.assign(el.style, { display: 'inline-block', whiteSpace: 'nowrap', overflow: 'hidden', maxWidth: '45%', verticalAlign: 'top' });
    mark(true);`,
  /** The first visible picture replaced with a broken one. */
  'broken-image': `
    const img = [...document.images].find(visible);
    if (img) { img.removeAttribute('srcset'); img.src = 'https://invalid.invalid/missing.png'; return mark(true); }
    const bg = [...document.body.querySelectorAll('*')].find((el) => visible(el) && getComputedStyle(el).backgroundImage.startsWith('url('));
    if (!bg) return mark(false); bg.style.backgroundImage = 'url(https://invalid.invalid/missing.png)'; mark(true);`,
  /** Every generous padding squeezed to a fifth. */
  cramped: `
    const els = [...document.body.querySelectorAll('*')].filter((el) => { const s = getComputedStyle(el); return visible(el) && (parseFloat(s.paddingTop) + parseFloat(s.paddingLeft)) > 24; });
    if (!els.length) return mark(false);
    for (const el of els) { const s = getComputedStyle(el); el.style.padding = ['Top', 'Right', 'Bottom', 'Left'].map((side) => parseFloat(s['padding' + side]) * 0.2 + 'px').join(' '); }
    mark(true);`,
  // --- Off-brand: each takes one part of the kit away and keeps the design otherwise intact. ---
  /** Every colour remapped to a stock slate-and-indigo palette by lightness. */
  'generic-palette': `
    const parse = (v) => { const m = /rgba?\\(([\\d.]+),\\s*([\\d.]+),\\s*([\\d.]+)(?:,\\s*([\\d.]+))?/.exec(v); return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : null; };
    const generic = ([r, g, b, a]) => {
      const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255, l = (max + min) / 2, sat = max - min > 0.2;
      const hex = l > 0.92 ? '#ffffff' : l > 0.8 ? '#f1f5f9' : l > 0.6 ? (sat ? '#a5b4fc' : '#cbd5e1') : l > 0.35 ? (sat ? '#6366f1' : '#64748b') : l > 0.18 ? (sat ? '#4338ca' : '#334155') : '#0f172a';
      return a < 1 ? hex + Math.round(a * 255).toString(16).padStart(2, '0') : hex;
    };
    let changed = 0;
    for (const el of [document.documentElement, document.body, ...document.body.querySelectorAll('*')]) {
      const s = getComputedStyle(el);
      for (const prop of ['color', 'background-color', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color', 'fill', 'stroke']) {
        const c = parse(s.getPropertyValue(prop)); if (!c || c[3] === 0) continue;
        el.style.setProperty(prop, generic(c), 'important'); changed++;
      }
      if (s.backgroundImage.includes('gradient')) el.style.setProperty('background-image', 'linear-gradient(135deg, #6366f1, #8b5cf6)', 'important');
    }
    mark(changed > 0);`,
  /** Every font swapped for Inter. */
  'generic-font': `
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap';
    const style = document.createElement('style'); style.textContent = '* { font-family: Inter, sans-serif !important; }';
    document.head.append(link, style); mark(true);`,
  /** The brand logo taken out. */
  'no-logo': `
    const logos = [...document.images].filter((img) => /assets\\.design-evals\\.test\\/[^/]+\\/logo\\.svg/.test(img.currentSrc || img.src));
    if (!logos.length) return mark(false); for (const img of logos) img.style.display = 'none'; mark(true);`,
  /** The generated-design template laid over the brand: soft rounded cards with blurred shadows, a violet gradient hero. */
  'template-style': `
    const boxes = [...document.body.querySelectorAll('*')].filter((el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return visible(el) && r.width >= 120 && r.height >= 48 && r.width < innerWidth * 0.9 && (!/rgba\\([^)]*,\\s*0\\)/.test(s.backgroundColor) || s.borderStyle !== 'none'); });
    for (const el of boxes) { el.style.setProperty('border-radius', '16px', 'important'); el.style.setProperty('box-shadow', '0 12px 32px rgba(15, 23, 42, 0.14)', 'important'); }
    const hero = [...document.body.querySelectorAll('section, header, main > div, body > div')].find((el) => visible(el) && el.getBoundingClientRect().height > 240);
    if (hero) { hero.style.setProperty('background', 'linear-gradient(135deg, #6366f1, #a855f7)', 'important'); hero.style.setProperty('color', '#ffffff', 'important'); }
    for (const b of [...document.querySelectorAll('a, button')].filter(visible)) b.style.setProperty('border-radius', '999px', 'important');
    mark(boxes.length > 0 || !!hero);`,
} as const

/** Defects that take away a part of the brand; the rest are general design defects. */
export const OFF_BRAND_DEFECTS = ['generic-palette', 'generic-font', 'no-logo', 'template-style'] as const

export type Defect = keyof typeof DEFECTS
export const DEFECT_NAMES = Object.keys(DEFECTS) as Defect[]

export function perturb(html: string, defect: Defect): string {
  const script = `<script data-eval-perturb="${defect}">(() => {${PRELUDE}${DEFECTS[defect]}})()</script>`
  const close = html.toLowerCase().lastIndexOf('</body>')
  return close >= 0 ? html.slice(0, close) + script + html.slice(close) : html + script
}
