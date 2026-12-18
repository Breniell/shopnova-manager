import JsBarcode from 'jsbarcode';
import { isValidEAN13 } from '@/lib/utils';

/**
 * Étiquettes code-barres : encodage, mise en page et recherche au scan.
 *
 * Tout est calculé ici, en chaînes de caractères. La fenêtre d'impression
 * d'Electron tourne sans JavaScript : le code-barres doit donc déjà être un SVG
 * dans le HTML qu'on lui remet.
 */

// ── Encodage ──────────────────────────────────────────────────────────────────

export interface EncodedBarcode {
  symbology: 'EAN13' | 'CODE128';
  /** Suite de modules : « 1 » pour une barre, « 0 » pour un blanc. */
  bits: string;
  /** Zones de silence, en modules. Sans elles, les lecteurs ne lisent rien. */
  quietLeft: number;
  quietRight: number;
}

/** En dessous, la caisse ne distingue pas un scan d'une frappe au clavier. */
const MIN_SCANNABLE_LENGTH = 4;

/**
 * Un EAN-13 valide sort en EAN-13. Tout autre code sort en Code 128, qui rend au
 * lecteur exactement les caractères enregistrés. `null` si rien n'est imprimable.
 */
export function encodeBarcode(code: string): EncodedBarcode | null {
  if (code.length < MIN_SCANNABLE_LENGTH || !/^[\x20-\x7E]+$/.test(code)) return null;
  const symbology = isValidEAN13(code) ? 'EAN13' : 'CODE128';
  const target: { encodings?: Array<{ data: string }> } = {};
  try {
    // Sur un objet nu, JsBarcode dépose les modules au lieu de dessiner.
    JsBarcode(target, code, { format: symbology, flat: true });
  } catch {
    return null;
  }
  const bits = (target.encodings ?? []).map(encoding => encoding.data).join('');
  if (!bits) return null;
  return symbology === 'EAN13'
    ? { symbology, bits, quietLeft: 11, quietRight: 7 }
    : { symbology, bits, quietLeft: 10, quietRight: 10 };
}

export function barcodeModules(barcode: EncodedBarcode): number {
  return barcode.quietLeft + barcode.bits.length + barcode.quietRight;
}

/** Tracé SVG des barres : une unité par module, une unité de haut. */
export function barcodePath(barcode: EncodedBarcode): string {
  let path = '';
  for (const bar of barcode.bits.matchAll(/1+/g)) {
    path += `M${barcode.quietLeft + bar.index} 0h${bar[0].length}v1h-${bar[0].length}z`;
  }
  return path;
}

// ── Formats d'étiquette ───────────────────────────────────────────────────────

export interface LabelFormat {
  id: string;
  kind: 'sheet' | 'thermal';
  /** Dimensions d'une étiquette, en mm. */
  width: number;
  height: number;
  /** Largeur réellement imprimable pour le code-barres, en mm. */
  usableWidth: number;
  barHeight: number;
  /** Corps des textes, en points. */
  nameSize: number;
  nameLines: number;
  priceSize: number;
  codeSize: number;
  /** Planches seulement. */
  columns: number;
  rows: number;
  marginTop: number;
  marginLeft: number;
  columnGap: number;
}

const noSheet = { columns: 1, rows: 1, marginTop: 0, marginLeft: 0, columnGap: 0 };

/** Planches A4 autocollantes courantes, puis étiqueteuses et rouleaux ticket. */
export const LABEL_FORMATS: LabelFormat[] = [
  {
    id: 'a4-24', kind: 'sheet', width: 70, height: 37, usableWidth: 62, barHeight: 14,
    nameSize: 9, nameLines: 2, priceSize: 12, codeSize: 8,
    columns: 3, rows: 8, marginTop: 0.5, marginLeft: 0, columnGap: 0,
  },
  {
    id: 'a4-40', kind: 'sheet', width: 52.5, height: 29.7, usableWidth: 44, barHeight: 10,
    nameSize: 8, nameLines: 2, priceSize: 10, codeSize: 7,
    columns: 4, rows: 10, marginTop: 0, marginLeft: 0, columnGap: 0,
  },
  {
    id: 'a4-65', kind: 'sheet', width: 38.1, height: 21.2, usableWidth: 36, barHeight: 8,
    nameSize: 6.5, nameLines: 1, priceSize: 8, codeSize: 6,
    columns: 5, rows: 13, marginTop: 10.7, marginLeft: 4.75, columnGap: 2.5,
  },
  {
    id: 'thermal-40x30', kind: 'thermal', width: 40, height: 30, usableWidth: 38, barHeight: 11,
    nameSize: 8, nameLines: 2, priceSize: 10, codeSize: 7, ...noSheet,
  },
  {
    id: 'thermal-50x30', kind: 'thermal', width: 50, height: 30, usableWidth: 47, barHeight: 11,
    nameSize: 8, nameLines: 2, priceSize: 10, codeSize: 7, ...noSheet,
  },
  {
    // Rouleaux ticket : l'imprimante n'atteint que 48 mm sur 58, et 72 sur 80.
    id: 'thermal-58x40', kind: 'thermal', width: 58, height: 40, usableWidth: 47, barHeight: 16,
    nameSize: 9, nameLines: 2, priceSize: 13, codeSize: 8, ...noSheet,
  },
  {
    id: 'thermal-80x40', kind: 'thermal', width: 80, height: 40, usableWidth: 70, barHeight: 16,
    nameSize: 10, nameLines: 2, priceSize: 14, codeSize: 9, ...noSheet,
  },
];

export const DEFAULT_LABEL_FORMAT = LABEL_FORMATS[0];

export function labelFormatById(id: unknown): LabelFormat {
  return LABEL_FORMATS.find(format => format.id === id) ?? DEFAULT_LABEL_FORMAT;
}

export const labelsPerPage = (format: LabelFormat): number => format.columns * format.rows;

/** Un point de tête thermique à 203 dpi. */
const THERMAL_DOT_MM = 0.125;
const MIN_MODULE_MM = 0.19;

/**
 * Largeur d'un module, en mm, ou `null` si le code ne tient pas sur l'étiquette.
 *
 * En thermique elle est un multiple du point de tête : sinon des barres de même
 * largeur sortent inégales et le lecteur refuse le code.
 */
export function moduleWidth(barcode: EncodedBarcode, format: LabelFormat): number | null {
  const available = format.usableWidth / barcodeModules(barcode);
  if (format.kind === 'thermal') {
    const dots = Math.min(4, Math.floor(available / THERMAL_DOT_MM));
    return dots >= 2 ? dots * THERMAL_DOT_MM : null;
  }
  return available >= MIN_MODULE_MM ? Math.min(0.4, available) : null;
}

export type LabelStatus = 'ok' | 'missing' | 'invalid' | 'tooLong';

export function labelStatus(code: string, format: LabelFormat): LabelStatus {
  if (!code.trim()) return 'missing';
  const barcode = encodeBarcode(code);
  if (!barcode) return 'invalid';
  return moduleWidth(barcode, format) === null ? 'tooLong' : 'ok';
}

// ── Document imprimable ───────────────────────────────────────────────────────

export interface LabelItem {
  name: string;
  /** Prix déjà mis en forme ; absent si l'étiquette ne doit pas le montrer. */
  price?: string;
  code: string;
  quantity: number;
}

/** Au-delà, une faute de frappe dans une quantité viderait le rouleau. */
export const MAX_LABELS_PER_JOB = 1000;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function labelHtml(item: LabelItem, format: LabelFormat): string | null {
  const barcode = encodeBarcode(item.code);
  const unit = barcode && moduleWidth(barcode, format);
  if (!barcode || !unit) return null;
  const modules = barcodeModules(barcode);
  return '<div class="label">'
    + `<div class="name" dir="auto">${escapeHtml(item.name)}</div>`
    + (item.price ? `<div class="price">${escapeHtml(item.price)}</div>` : '')
    + `<svg width="${(modules * unit).toFixed(3)}mm" height="${format.barHeight}mm"`
    + ` viewBox="0 0 ${modules} 1" preserveAspectRatio="none" shape-rendering="crispEdges">`
    + `<path d="${barcodePath(barcode)}"/></svg>`
    + `<div class="code">${escapeHtml(item.code)}</div>`
    + '</div>';
}

/** HTML autonome et sans script. Les articles au code inutilisable sont omis. */
export function buildLabelsHtml(items: LabelItem[], format: LabelFormat, title: string): string {
  const labels = items.flatMap(item => {
    const html = item.quantity > 0 ? labelHtml(item, format) : null;
    return html ? Array<string>(item.quantity).fill(html) : [];
  });
  const perPage = labelsPerPage(format);
  const pages: string[] = [];
  for (let i = 0; i < labels.length; i += perPage) {
    pages.push(`<section>${labels.slice(i, i + perPage).join('')}</section>`);
  }
  const page = labelPageSize(format);

  // La section est un peu plus courte que la page : à hauteur égale, l'arrondi
  // du moteur d'impression ajoute une page blanche après chaque page.
  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><title>${escapeHtml(title)}</title>
<style>
  @page { size: ${page.width}mm ${page.height}mm; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; }
  section {
    width: ${page.width}mm; height: ${page.height - 0.3}mm; overflow: hidden;
    padding: ${format.marginTop}mm 0 0 ${format.marginLeft}mm;
    display: grid; align-content: start; justify-content: start;
    grid-template-columns: repeat(${format.columns}, ${format.width}mm);
    grid-auto-rows: ${format.height}mm; column-gap: ${format.columnGap}mm;
    break-after: page; break-inside: avoid;
  }
  section:last-child { break-after: auto; }
  .label {
    width: ${format.width}mm; height: ${format.height}mm; overflow: hidden; padding: 1mm;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    text-align: center;
  }
  .name {
    max-width: ${format.usableWidth}mm; flex: none; font-size: ${format.nameSize}pt; line-height: 1.1;
    font-weight: bold; overflow: hidden; overflow-wrap: anywhere;
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: ${format.nameLines};
  }
  .price { flex: none; font-size: ${format.priceSize}pt; line-height: 1.15; font-weight: bold; white-space: nowrap; }
  svg { display: block; flex: none; fill: #000; }
  .code { flex: none; font-family: 'Courier New', Courier, monospace; font-size: ${format.codeSize}pt; line-height: 1.1; white-space: nowrap; }
</style></head><body>${pages.join('')}</body></html>`;
}

export function labelPageSize(format: LabelFormat): { width: number; height: number } {
  return format.kind === 'sheet'
    ? { width: 210, height: 297 }
    : { width: format.width, height: format.height };
}

// ── Recherche au scan ─────────────────────────────────────────────────────────

/**
 * Retrouve l'article correspondant à un code lu.
 *
 * `physicalDigits` est la même lecture d'après la position des touches. Une
 * douchette USB se présente comme un clavier américain : sur un Windows en
 * AZERTY, « 2 » arrive « é » et aucun code n'est reconnu.
 *
 * Beaucoup de lecteurs rendent aussi un EAN-13 commençant par 0 sous sa forme
 * UPC-A à 12 chiffres, ou l'inverse.
 */
export function findByScannedCode<T extends { codeBarre: string }>(
  products: T[],
  scanned: string,
  physicalDigits = scanned,
): T | undefined {
  for (const code of new Set([scanned, physicalDigits])) {
    if (!code) continue;
    const candidates = [code];
    if (/^\d{12}$/.test(code)) candidates.push(`0${code}`);
    if (/^0\d{12}$/.test(code)) candidates.push(code.slice(1));
    for (const candidate of candidates) {
      const found = products.find(product => product.codeBarre === candidate);
      if (found) return found;
    }
  }
  return undefined;
}

/** Caractère lu d'après la touche physique : un chiffre reste un chiffre. */
export function physicalKeyChar(event: { key: string; code: string }): string {
  return /^Digit(\d)$/.exec(event.code)?.[1] ?? event.key;
}
