/**
 * Renders the real label document in Chromium, at its real size, and reads the
 * barcodes back from the pixels - which is what a scanner will have to do.
 *
 * Same reasoning as receipt-render.spec.ts: the app prints this very HTML
 * through webContents.print(), so layout and bar geometry are exercised here and
 * only the printer driver is left for real hardware.
 */
import { test, expect, type Page } from '@playwright/test';
import {
  BarcodeFormat, BinaryBitmap, DecodeHintType, HybridBinarizer, MultiFormatReader, RGBLuminanceSource,
} from '@zxing/library';

const ITEMS = [
  { name: 'Savon de Marseille', price: '1 200 FCFA', code: '4006381333931', quantity: 2 },
  { name: 'Perruque Bob lisse brésilienne — 12 pouces / Noir naturel', price: '45 000 FCFA', code: '2000000000008', quantity: 1 },
  { name: 'Riz parfumé', code: 'RIZ-0042', quantity: 1 },
];

/** Vite serves the shipped module to a blank page, as in receipt-render.spec.ts. */
async function build(page: Page, formatId: string, items: unknown[]) {
  await page.route('**/__print_harness', route => route.fulfill({
    status: 200, contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>print harness</title>',
  }));
  await page.goto('/__print_harness', { waitUntil: 'domcontentloaded' });
  return page.evaluate(async ([id, list, specifier]) => {
    const labels = await import(/* @vite-ignore */ specifier);
    const format = labels.labelFormatById(id);
    return { html: labels.buildLabelsHtml(list, format, 'Etiquettes'), page: labels.labelPageSize(format) };
  }, [formatId, items, '/src/lib/barcodeLabels.ts'] as const);
}

/** The harness page only turns the PNG into pixels; the decoding happens here. */
async function decode(harness: Page, png: Buffer): Promise<string> {
  const { width, height, gray } = await harness.evaluate(async url => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    return {
      width: image.width, height: image.height,
      gray: Array.from({ length: data.length / 4 }, (_, i) => data[i * 4]),
    };
  }, `data:image/png;base64,${png.toString('base64')}`);
  const reader = new MultiFormatReader();
  reader.setHints(new Map<DecodeHintType, unknown>([
    [DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13, BarcodeFormat.CODE_128]],
    [DecodeHintType.TRY_HARDER, true],
  ]));
  const source = new RGBLuminanceSource(Uint8ClampedArray.from(gray), width, height);
  return reader.decode(new BinaryBitmap(new HybridBinarizer(source))).getText();
}

for (const formatId of ['a4-24', 'a4-40', 'a4-65', 'thermal-40x30', 'thermal-50x30', 'thermal-58x40', 'thermal-80x40']) {
  test(`${formatId}: every label is scannable and nothing is clipped`, async ({ page, browser }) => {
    const { html, page: size } = await build(page, formatId, ITEMS);
    // The print window has JavaScript disabled; so does this one.
    const context = await browser.newContext({ javaScriptEnabled: false, deviceScaleFactor: 4 });
    const sheet = await context.newPage();
    await sheet.setContent(html);

    const labels = sheet.locator('.label');
    await expect(labels).toHaveCount(4);
    const expected = [ITEMS[0], ITEMS[0], ITEMS[1], ITEMS[2]];
    for (let i = 0; i < expected.length; i++) {
      const label = labels.nth(i);
      const box = (await label.boundingBox())!;
      for (const part of await label.locator('> *').all()) {
        const inner = (await part.boundingBox())!;
        expect(inner.y, formatId).toBeGreaterThanOrEqual(box.y);
        expect(inner.y + inner.height, formatId).toBeLessThanOrEqual(box.y + box.height);
        expect(inner.x).toBeGreaterThanOrEqual(box.x);
        expect(inner.x + inner.width).toBeLessThanOrEqual(box.x + box.width);
      }
      // The SVG carries its own quiet zones, so it must be readable on its own.
      expect(await decode(page, await label.locator('svg').screenshot())).toBe(expected[i].code);
    }

    // No stray blank page: one sheet, or one page per thermal label.
    const pdf = (await sheet.pdf({ preferCSSPageSize: true })).toString('latin1');
    expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(formatId.startsWith('a4') ? 1 : 4);
    const [, width, height] = /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)/.exec(pdf)!;
    expect(Math.abs(Number(width) / 72 * 25.4 - size.width)).toBeLessThan(0.5);
    expect(Math.abs(Number(height) / 72 * 25.4 - size.height)).toBeLessThan(0.5);
    await context.close();
  });
}

test('a full sheet spills onto a second page, not a blank one', async ({ page }) => {
  for (const [formatId, perPage] of [['a4-24', 24], ['a4-40', 40], ['a4-65', 65]] as const) {
    const { html } = await build(page, formatId, [{ ...ITEMS[0], quantity: perPage + 1 }]);
    await page.setContent(html);
    const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1');
    expect(pdf.match(/\/Type\s*\/Page\b/g), formatId).toHaveLength(2);
  }
});
