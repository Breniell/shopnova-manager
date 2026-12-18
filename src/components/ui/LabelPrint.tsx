import React, { useEffect, useMemo, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { AlertTriangle, Hash, Printer, Search, Tag } from 'lucide-react';
import { toast } from 'sonner';
import { formatFCFA } from '@/utils/formatters';
import { useTranslation } from '@/i18n';
import { cn, generateInternalBarcode } from '@/lib/utils';
import {
  LABEL_FORMATS, MAX_LABELS_PER_JOB, barcodeModules, barcodePath, buildLabelsHtml,
  encodeBarcode, labelFormatById, labelPageSize, labelStatus, labelsPerPage,
} from '@/lib/barcodeLabels';
import { bearsStock, useProductStore, type Product } from '@/stores/useProductStore';

interface LabelPrintProps {
  /** Articles déjà cochés à l'ouverture. */
  initialIds: string[];
  onClose: () => void;
}

/** Réglages propres au poste : l'étiqueteuse d'une caisse n'est pas celle d'une autre. */
const PREFS_KEY = 'legwan-label-print';

interface LabelPrefs {
  formatId: string;
  printerName: string;
  showPrice: boolean;
}

function readPrefs(): LabelPrefs {
  let saved: Partial<LabelPrefs> = {};
  try {
    saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') ?? {};
  } catch { /* réglages illisibles : valeurs par défaut */ }
  return {
    formatId: labelFormatById(saved.formatId).id,
    printerName: typeof saved.printerName === 'string' ? saved.printerName : '',
    showPrice: saved.showPrice !== false,
  };
}

/** Impression depuis un navigateur : la boîte de dialogue du système prend le relais. */
function printInPopup(html: string): boolean {
  const win = window.open('', '_blank', 'width=900,height=700');
  if (!win) return false;
  win.document.write(html);
  win.document.close();
  win.addEventListener('afterprint', () => win.close());
  win.focus();
  setTimeout(() => win.print(), 300);
  return true;
}

/** Monté seulement quand la fenêtre est ouverte : l'état repart de zéro à chaque fois. */
export const LabelPrint: React.FC<LabelPrintProps> = ({ initialIds, onClose }) => {
  const { t } = useTranslation();
  const { products, updateProduct } = useProductStore();
  const [quantities, setQuantities] = useState<Record<string, number>>(
    () => Object.fromEntries(initialIds.map(id => [id, 1])),
  );
  const [search, setSearch] = useState('');
  const [prefs, setPrefs] = useState(readPrefs);
  const [printers, setPrinters] = useState<string[]>([]);
  const [isPrinting, setIsPrinting] = useState(false);
  const printerApi = window.legwan?.printer;
  const format = labelFormatById(prefs.formatId);

  useEffect(() => {
    printerApi?.list().then(setPrinters).catch(() => {});
  }, [printerApi]);

  const changePrefs = (change: Partial<LabelPrefs>) => {
    const next = { ...prefs, ...change };
    setPrefs(next);
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch { /* stockage plein */ }
  };

  // Un parent de déclinaisons ne se vend pas : ce sont elles qu'on étiquette.
  const rows = useMemo(() => {
    const first = new Set(initialIds);
    const owners = new Map<string, Product[]>();
    const sellable = products.filter(bearsStock);
    for (const product of sellable) {
      if (product.codeBarre) owners.set(product.codeBarre, [...(owners.get(product.codeBarre) ?? []), product]);
    }
    return sellable
      .map(product => ({
        product,
        status: labelStatus(product.codeBarre, format),
        duplicate: owners.get(product.codeBarre)?.find(other => other.id !== product.id),
      }))
      .sort((a, b) => Number(first.has(b.product.id)) - Number(first.has(a.product.id)));
  }, [products, format, initialIds]);

  const needle = search.trim().toLowerCase();
  const visible = rows.filter(({ product }) =>
    product.nom.toLowerCase().includes(needle) || product.codeBarre.includes(needle));
  const quantityOf = (id: string) => quantities[id] ?? 0;
  const setQuantity = (id: string, quantity: number) =>
    setQuantities(current => ({ ...current, [id]: Math.min(MAX_LABELS_PER_JOB, Math.max(0, Math.trunc(quantity) || 0)) }));

  const selected = rows.filter(({ product }) => quantityOf(product.id) > 0);
  const printable = selected.filter(({ status }) => status === 'ok');
  const total = printable.reduce((sum, { product }) => sum + quantityOf(product.id), 0);
  const withoutCode = rows.filter(({ status }) => status === 'missing');
  const allVisibleSelected = visible.length > 0 && visible.every(({ product }) => quantityOf(product.id) > 0);

  const toggleVisible = () => setQuantities(current => {
    const next = { ...current };
    for (const { product } of visible) next[product.id] = allVisibleSelected ? 0 : (next[product.id] || 1);
    return next;
  });

  const matchStock = () => setQuantities(current => {
    const next = { ...current };
    for (const { product } of selected) {
      next[product.id] = Math.min(MAX_LABELS_PER_JOB, Math.max(0, Math.trunc(product.stock)));
    }
    return next;
  });

  const generateCodes = (targets: Product[]) => {
    const taken = new Set(products.map(product => product.codeBarre));
    for (const product of targets) {
      const codeBarre = generateInternalBarcode(taken);
      taken.add(codeBarre);
      updateProduct(product.id, { codeBarre });
    }
    toast.success(t('produits.labelCodesGenerated').replace('{n}', String(targets.length)));
  };

  const handlePrint = async () => {
    if (total === 0 || total > MAX_LABELS_PER_JOB || isPrinting) return;
    const html = buildLabelsHtml(
      printable.map(({ product }) => ({
        name: product.nom,
        price: prefs.showPrice ? formatFCFA(product.prixVente) : undefined,
        code: product.codeBarre,
        quantity: quantityOf(product.id),
      })),
      format,
      t('produits.labelsTitle'),
    );
    if (!printerApi) {
      if (!printInPopup(html)) toast.error(t('produits.labelPopupBlocked'));
      return;
    }
    setIsPrinting(true);
    try {
      const { width, height } = labelPageSize(format);
      const result = await printerApi.printLabels({
        html, printerName: prefs.printerName, widthMm: width, heightMm: height,
      });
      if (result.ok) toast.success(t('produits.labelSent').replace('{n}', String(total)));
      else toast.error(t('produits.labelPrintError'));
    } catch {
      toast.error(t('produits.labelPrintError'));
    } finally {
      setIsPrinting(false);
    }
  };

  const formatName = (item: typeof format) => item.kind === 'sheet'
    ? `${t('produits.labelSheet').replace('{n}', String(labelsPerPage(item)))} · ${item.width} × ${item.height} mm`
    : `${t('produits.labelThermal')} · ${item.width} × ${item.height} mm`;

  const sample = printable[0]?.product;
  const sampleCode = sample && encodeBarcode(sample.codeBarre);

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="sm:max-w-[760px] max-h-[92vh] overflow-y-auto bg-card border-border">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-foreground">
            <Tag className="w-4 h-4 text-primary" />
            {t('produits.labelsTitle')}
          </DialogTitle>
          <DialogDescription>{t('produits.labelPrintHint')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 min-w-0">
          {withoutCode.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
              <p className="flex-1 min-w-[200px] text-sm text-foreground">
                {t('produits.labelMissingCodes').replace('{n}', String(withoutCode.length))}
              </p>
              <button
                onClick={() => generateCodes(withoutCode.map(({ product }) => product))}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border bg-card hover:bg-muted text-foreground text-sm transition-colors"
              >
                <Hash className="w-4 h-4" /> {t('produits.labelGenerateMissing')}
              </button>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <input
                type="text" value={search} onChange={e => setSearch(e.target.value)}
                className="nova-input w-full pl-10" placeholder={t('produits.searchPlaceholder')}
                aria-label={t('produits.searchPlaceholder')}
              />
            </div>
            <button onClick={toggleVisible} className="px-3 py-2 rounded-lg bg-muted hover:bg-muted/80 text-foreground text-sm transition-colors">
              {allVisibleSelected ? t('produits.labelSelectNone') : t('produits.labelSelectAll')}
            </button>
            <button
              onClick={matchStock} disabled={selected.length === 0}
              className="px-3 py-2 rounded-lg bg-muted hover:bg-muted/80 text-foreground text-sm transition-colors disabled:opacity-50"
            >
              {t('produits.labelQtyFromStock')}
            </button>
          </div>

          <ul className="max-h-[260px] overflow-y-auto rounded-lg border border-border divide-y divide-border">
            {visible.length === 0 && (
              <li className="p-4 text-sm text-center text-muted-foreground">{t('produits.noProduct')}</li>
            )}
            {visible.map(({ product, status, duplicate }) => {
              const quantity = quantityOf(product.id);
              return (
                <li key={product.id} className={cn('flex items-center gap-3 p-2.5', quantity > 0 && 'bg-primary/5')}>
                  <label className="flex items-center gap-3 flex-1 min-w-0 cursor-pointer">
                    <input
                      type="checkbox" className="w-4 h-4 rounded shrink-0" checked={quantity > 0}
                      onChange={e => setQuantity(product.id, e.target.checked ? 1 : 0)}
                    />
                    <span className="min-w-0">
                      <span className="block text-sm text-foreground truncate">{product.nom}</span>
                      <span className="block text-[11px] text-muted-foreground">
                        {product.codeBarre && <span className="font-mono">{product.codeBarre}</span>}
                        {status !== 'ok' && (
                          <span className="text-amber-600"> {t(`produits.labelStatus_${status}`)}</span>
                        )}
                        {status === 'ok' && duplicate && (
                          <span className="text-amber-600"> {t('produits.barcodeDuplicate').replace('{name}', duplicate.nom)}</span>
                        )}
                      </span>
                    </span>
                  </label>
                  {(status === 'missing' || status === 'invalid') && (
                    <button
                      onClick={() => generateCodes([product])}
                      className="shrink-0 flex items-center gap-1 px-2 py-1.5 rounded-lg border border-border bg-muted hover:bg-muted/80 text-xs text-foreground transition-colors"
                    >
                      <Hash className="w-3.5 h-3.5" /> {t('produits.generate')}
                    </button>
                  )}
                  <input
                    type="number" min={0} max={MAX_LABELS_PER_JOB} value={quantity || ''} placeholder="0"
                    onChange={e => setQuantity(product.id, Number(e.target.value))}
                    aria-label={`${t('produits.labelQuantity')} - ${product.nom}`}
                    className="nova-input w-20 shrink-0 text-right tabular-nums"
                  />
                </li>
              );
            })}
          </ul>

          <div className="grid sm:grid-cols-2 gap-4">
            <div className="space-y-3">
              <label className="block">
                <span className="text-xs text-muted-foreground mb-1 block">{t('produits.labelFormat')}</span>
                <select value={format.id} onChange={e => changePrefs({ formatId: e.target.value })} className="nova-input w-full">
                  {LABEL_FORMATS.map(item => <option key={item.id} value={item.id}>{formatName(item)}</option>)}
                </select>
              </label>
              {printerApi && (
                <label className="block">
                  <span className="text-xs text-muted-foreground mb-1 block">{t('produits.labelPrinter')}</span>
                  <select
                    value={printers.includes(prefs.printerName) ? prefs.printerName : ''}
                    onChange={e => changePrefs({ printerName: e.target.value })}
                    className="nova-input w-full"
                  >
                    <option value="">{t('produits.labelDefaultPrinter')}</option>
                    {printers.map(name => <option key={name} value={name}>{name}</option>)}
                  </select>
                </label>
              )}
              <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
                <input
                  type="checkbox" className="w-4 h-4 rounded" checked={prefs.showPrice}
                  onChange={e => changePrefs({ showPrice: e.target.checked })}
                />
                {t('produits.labelShowPrice')}
              </label>
            </div>

            <div className="flex flex-col items-center justify-center rounded-lg border border-border bg-white p-3 text-center text-black min-h-[130px]">
              {sample && sampleCode ? (
                <>
                  <p dir="auto" className="text-xs font-bold line-clamp-2">{sample.nom}</p>
                  {prefs.showPrice && <p className="text-base font-bold">{formatFCFA(sample.prixVente)}</p>}
                  <svg
                    viewBox={`0 0 ${barcodeModules(sampleCode)} 1`} preserveAspectRatio="none"
                    shapeRendering="crispEdges" className="w-full max-w-[226px] h-12" role="img" aria-label={sample.codeBarre}
                  >
                    <path d={barcodePath(sampleCode)} />
                  </svg>
                  <p className="font-mono text-[11px]">{sample.codeBarre}</p>
                </>
              ) : (
                <p className="text-sm text-neutral-500">{t('produits.labelNothingSelected')}</p>
              )}
            </div>
          </div>

          {selected.length > printable.length && (
            <p className="flex items-center gap-2 text-sm text-amber-600">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {t('produits.labelSkipped').replace('{n}', String(selected.length - printable.length))}
            </p>
          )}
          {total > MAX_LABELS_PER_JOB && (
            <p className="text-sm text-destructive">
              {t('produits.labelTooMany').replace('{max}', String(MAX_LABELS_PER_JOB))}
            </p>
          )}

          <div className="flex gap-2">
            <button onClick={onClose} className="flex-1 py-2.5 rounded-lg bg-muted text-foreground text-sm hover:bg-muted/80 transition-colors">
              {t('produits.cancel')}
            </button>
            <button
              onClick={handlePrint}
              disabled={total === 0 || total > MAX_LABELS_PER_JOB || isPrinting}
              className="flex-1 nova-btn-primary py-2.5 flex items-center justify-center gap-1.5 text-sm disabled:opacity-50"
            >
              <Printer className="w-4 h-4" />
              {t('produits.labelPrint')} ({total})
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
