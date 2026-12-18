import {
  BarcodeFormat, BinaryBitmap, DecodeHintType, HybridBinarizer, MultiFormatReader, RGBLuminanceSource,
} from '@zxing/library';
import {
  LABEL_FORMATS, buildLabelsHtml, encodeBarcode, findByScannedCode, labelFormatById,
  labelPageSize, labelStatus, moduleWidth, physicalKeyChar, type EncodedBarcode,
} from '@/lib/barcodeLabels';
import { ean13CheckDigit, generateInternalBarcode, isValidEAN13 } from '@/lib/utils';
import { ar, de, en, es, fr, ja, pt, tr, zh } from '@/i18n';

/** Dessine le code puis le relit avec un vrai décodeur, comme le ferait une douchette. */
function scan(barcode: EncodedBarcode): string {
  const scale = 3;
  const height = 40;
  const modules = '0'.repeat(barcode.quietLeft) + barcode.bits + '0'.repeat(barcode.quietRight);
  const width = modules.length * scale;
  const pixels = new Uint8ClampedArray(width * height);
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = modules[Math.floor((i % width) / scale)] === '1' ? 0 : 255;
  }
  const reader = new MultiFormatReader();
  reader.setHints(new Map([[
    DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13, BarcodeFormat.CODE_128],
  ]]));
  return reader.decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pixels, width, height)))).getText();
}

const countLabels = (html: string) => html.split('<div class="label">').length - 1;
const INTERNAL = '2001234567893';

describe('codes internes', () => {
  it('calcule la clé EAN-13 de codes connus', () => {
    expect(ean13CheckDigit('400638133393')).toBe(1);
    expect(ean13CheckDigit('590123412345')).toBe(7);
    expect(isValidEAN13('4006381333932')).toBe(false);
    expect(isValidEAN13('400638133393')).toBe(false);
  });

  it('ne rend jamais un code déjà pris', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    const first = generateInternalBarcode();
    expect(first).toBe('2000000000008');
    // Onze tirages redonnent le même code, refusé ; les suivants en donnent un autre.
    random.mockReset();
    for (let i = 0; i < 11; i++) random.mockReturnValueOnce(0);
    random.mockReturnValue(0.5);
    expect(generateInternalBarcode(new Set([first]))).toMatch(/^25{11}\d$/);
    random.mockRestore();
  });

  it('produit un lot sans doublon', () => {
    const taken = new Set<string>();
    for (let i = 0; i < 2000; i++) taken.add(generateInternalBarcode(taken));
    expect(taken.size).toBe(2000);
    expect([...taken].every(isValidEAN13)).toBe(true);
  });
});

describe('encodage', () => {
  it('se relit à l’identique', () => {
    for (const code of [generateInternalBarcode(), '4006381333931', 'ART-0042', '12345678', 'abc def/9']) {
      const barcode = encodeBarcode(code);
      expect(barcode, code).not.toBeNull();
      expect(scan(barcode!)).toBe(code);
    }
  });

  it('réserve l’EAN-13 aux codes dont la clé est juste', () => {
    expect(encodeBarcode('4006381333931')?.symbology).toBe('EAN13');
    expect(encodeBarcode('4006381333932')?.symbology).toBe('CODE128');
  });

  it('refuse un code que la caisse ne pourrait pas lire', () => {
    expect(encodeBarcode('123')).toBeNull();
    expect(encodeBarcode('Été-2026')).toBeNull();
  });
});

describe('formats', () => {
  it('accepte un EAN-13 sur chaque format, sans rétrécir les barres à l’excès', () => {
    const barcode = encodeBarcode(INTERNAL) ?? encodeBarcode(generateInternalBarcode())!;
    for (const format of LABEL_FORMATS) {
      const unit = moduleWidth(barcode, format);
      expect(unit, format.id).toBeGreaterThanOrEqual(0.25);
      if (format.kind === 'thermal') expect(unit! / 0.125 % 1, format.id).toBe(0);
    }
  });

  it('tient dans la page', () => {
    for (const format of LABEL_FORMATS) {
      const page = labelPageSize(format);
      expect(format.marginLeft + format.columns * format.width + (format.columns - 1) * format.columnGap)
        .toBeLessThanOrEqual(page.width);
      expect(format.marginTop + format.rows * format.height).toBeLessThanOrEqual(page.height);
    }
  });

  it('signale les codes inutilisables', () => {
    const small = labelFormatById('a4-65');
    expect(labelStatus('', small)).toBe('missing');
    expect(labelStatus('12', small)).toBe('invalid');
    expect(labelStatus('REFERENCE-TRES-LONGUE-0001', small)).toBe('tooLong');
    expect(labelStatus(generateInternalBarcode(), small)).toBe('ok');
  });

  it('revient au format par défaut si le réglage est inconnu', () => {
    expect(labelFormatById('disparu')).toBe(LABEL_FORMATS[0]);
  });
});

describe('document imprimable', () => {
  const item = { name: 'Savon', price: '500 FCFA', code: '4006381333931', quantity: 1 };

  it('répartit les quantités sur le bon nombre de planches', () => {
    const html = buildLabelsHtml([{ ...item, quantity: 20 }, { ...item, quantity: 5 }], labelFormatById('a4-24'), 'x');
    expect(countLabels(html)).toBe(25);
    expect(html.match(/<section>/g)).toHaveLength(2);
  });

  it('met une étiquette thermique par page', () => {
    const html = buildLabelsHtml([{ ...item, quantity: 3 }], labelFormatById('thermal-50x30'), 'x');
    expect(html.match(/<section>/g)).toHaveLength(3);
    expect(html).toContain('size: 50mm 30mm');
  });

  it('omet les articles sans code utilisable et le prix masqué', () => {
    const html = buildLabelsHtml([{ ...item, code: '' }, { ...item, price: undefined }], LABEL_FORMATS[0], 'x');
    expect(countLabels(html)).toBe(1);
    expect(html).not.toContain('class="price"');
  });

  it('n’embarque aucun script et échappe le nom', () => {
    const html = buildLabelsHtml([{ ...item, name: '<img src=x onerror=alert(1)>' }], LABEL_FORMATS[0], '</title>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;img');
    expect(html).toContain('<title>&lt;/title&gt;</title>');
  });
});

describe('recherche au scan', () => {
  const products = [{ codeBarre: '' }, { codeBarre: '2000000000008' }, { codeBarre: '0012345678905' }];

  it('retrouve le code exact', () => {
    expect(findByScannedCode(products, '2000000000008')).toBe(products[1]);
    expect(findByScannedCode(products, '2000000000009')).toBeUndefined();
    expect(findByScannedCode(products, '')).toBeUndefined();
  });

  it('retrouve un code lu par une douchette américaine sur un clavier AZERTY', () => {
    const keys = [...'2000000000008'].map(digit => ({
      key: 'à&é"\'(-è_ç'[Number(digit)], code: `Digit${digit}`,
    }));
    const raw = keys.map(key => key.key).join('');
    expect(findByScannedCode(products, raw)).toBeUndefined();
    expect(findByScannedCode(products, raw, keys.map(physicalKeyChar).join(''))).toBe(products[1]);
  });

  it('rapproche l’UPC-A de l’EAN-13 commençant par 0', () => {
    expect(findByScannedCode(products, '012345678905')).toBe(products[2]);
    expect(findByScannedCode([{ codeBarre: '012345678905' }], '0012345678905')).toBeDefined();
  });
});

describe('traductions', () => {
  it('couvre les étiquettes dans les neuf langues', () => {
    const keys = Object.keys(fr.produits).filter(key => key.startsWith('label')) as Array<keyof typeof fr.produits>;
    expect(keys.length).toBeGreaterThan(20);
    for (const dict of [en, es, pt, de, tr, ar, ja, zh]) {
      for (const key of keys) {
        const placeholders = (text: string) => text.match(/\{\w+\}/g) ?? [];
        expect(dict.produits[key], key).toBeTruthy();
        expect(placeholders(dict.produits[key]), key).toEqual(placeholders(fr.produits[key]));
      }
    }
  });
});
