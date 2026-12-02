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
} as const

export type Defect = keyof typeof DEFECTS
export const DEFECT_NAMES = Object.keys(DEFECTS) as Defect[]

export function perturb(html: string, defect: Defect): string {
  const script = `<script data-eval-perturb="${defect}">(() => {${PRELUDE}${DEFECTS[defect]}})()</script>`
  const close = html.toLowerCase().lastIndexOf('</body>')
  return close >= 0 ? html.slice(0, close) + script + html.slice(close) : html + script
}
