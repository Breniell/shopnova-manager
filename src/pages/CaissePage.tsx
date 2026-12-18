import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useProductStore, Product, isParent } from '@/stores/useProductStore';
import { useSaleStore, PaymentMode, MobileOperator } from '@/stores/useSaleStore';
import { useAuthStore } from '@/stores/useAuthStore';
import { useCashSessionStore } from '@/stores/useCashSessionStore';
import { usePaymentStore } from '@/stores/usePaymentStore';
import { useCustomerStore } from '@/stores/useCustomerStore';
import type { Customer } from '@/stores/useCustomerStore';
import { useHeldSaleStore } from '@/stores/useHeldSaleStore';
import type { HeldSaleIssue } from '@/stores/useHeldSaleStore';
import { HoldSaleDialog, HeldSalesListDialog, ReplaceCartDialog } from '@/components/ui/HeldSaleDialogs';
import { checkCreditLimit, getCustomerOutstanding } from '@/lib/credit';
import { useTranslation } from '@/i18n';
import { formatPrice, formatFCFA } from '@/utils/formatters';

import { StatusBadge } from '@/components/ui/StatusBadge';
import { ReceiptModal } from '@/components/ui/ReceiptModal';
import { BarcodeScanner } from '@/components/ui/BarcodeScanner';
import { findByScannedCode, physicalKeyChar } from '@/lib/barcodeLabels';
import { CustomerPicker } from '@/components/ui/CustomerPicker';
import { VariantPicker } from '@/components/ui/VariantPicker';
import { PriceEditor } from '@/components/ui/PriceEditor';
import { ManagerOverrideModal } from '@/components/ui/ManagerOverrideModal';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { OneTimeHint } from '@/components/ui/OneTimeHint';
import { isNegociable, getEffectiveFloor, getAppliedPrice, checkCartDiscount } from '@/lib/pricing';
import { canValidateMomo, isValidMomoRef } from '@/lib/momoValidation';
import { isThermalAvailable, buildReceiptHtml } from '@/lib/thermalPrint';
import { useSettingsStore } from '@/stores/useSettingsStore';
import { getStockStatus, cn } from '@/lib/utils';
import { productImages } from '@/assets/productImages';
import { Search, ScanBarcode, Minus, Plus, Trash2, ShoppingCart, Check, Package, X, Pencil, Handshake, Banknote, Smartphone, NotebookPen, AlertTriangle, PauseCircle } from 'lucide-react';
import { toast } from 'sonner';
import type { Sale } from '@/stores/useSaleStore';

const CaissePage: React.FC = () => {
  const navigate = useNavigate();
  const { products } = useProductStore();
  const { cart, discount, addToCart, removeFromCart, updateCartQuantity, clearCart, setDiscount, getCartSubtotal, getCartTotal, completeSale, applyPriceOverride } = useSaleStore();
  const { currentUser } = useAuthStore();
  const { getCurrentSession } = useCashSessionStore();
  const currentSession = getCurrentSession();
  const { shop } = useSettingsStore();
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('especes');
  const [amountReceived, setAmountReceived] = useState('');
  const [mobileOperator, setMobileOperator] = useState<MobileOperator>('mtn');
  const [mobileRef, setMobileRef] = useState('');
  const [confirmationReceived, setConfirmationReceived] = useState(false);
  const [mobileRefError, setMobileRefError] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isDone, setIsDone] = useState(false);
  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);
  const [showReceipt, setShowReceipt] = useState(false);
  const [showScanner, setShowScanner] = useState(false);
  const [addedProductId, setAddedProductId] = useState<string | null>(null);
  /** Parent dont on est en train de choisir la déclinaison, ou null. */
  const [variantParent, setVariantParent] = useState<Product | null>(null);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [dueDate, setDueDate] = useState<string>('');
  const [priceEditorTarget, setPriceEditorTarget] = useState<{ productId: string; currentPrice: number } | null>(null);
  const [overrideContext, setOverrideContext] = useState<{
    productId: string; productName: string; requestedPrice: number; floor: number;
  } | null>(null);
  // Autorisation d'une remise qui descend sous les limites fixées par le gérant.
  const [discountAuthOpen, setDiscountAuthOpen] = useState(false);
  const [discountAuthorizedBy, setDiscountAuthorizedBy] = useState<{ userId: string; userName: string } | null>(null);
  const [mobileView, setMobileView] = useState<'products' | 'cart'>('products');
  // ── Ventes en attente ──────────────────────────────────────────────────────
  const { heldSales, holdCurrentCart, resumeHeldSale, removeHeldSale } = useHeldSaleStore();
  const [showHoldDialog, setShowHoldDialog] = useState(false);
  const [showHeldList, setShowHeldList] = useState(false);
  /** Vente à reprendre, en attente de la décision sur le panier courant. */
  const [replaceTargetId, setReplaceTargetId] = useState<string | null>(null);
  /** Écarts constatés à la reprise (stock, prix, client), à faire vérifier. */
  const [resumeNotes, setResumeNotes] = useState<string[] | null>(null);
  /**
   * Autorisation de remise à rétablir après la reprise. L'effet qui remet
   * l'autorisation à zéro à chaque changement de panier la consomme une fois.
   */
  const restoredDiscountAuthRef = useRef<{ userId: string; userName: string } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // ── Physical barcode scanner (USB HID / Bluetooth pistol-type) ─────────────
  const SCAN_SPEED_MS = 50;
  const barcodeBuffer = useRef('');
  /** La même lecture d'après la position des touches (Windows en AZERTY). */
  const physicalBuffer = useRef('');
  const barcodeTimeout = useRef<ReturnType<typeof setTimeout>>();
  const lastKeyTime = useRef(0);
  const isScanningRef = useRef(false);

  const handleBarcodeScanned = useCallback((barcode: string, physicalDigits?: string) => {
    const product = findByScannedCode(products, barcode, physicalDigits);
    if (product) {
      const inCart = cart.find(c => c.productId === product.id);
      const qtyInCart = inCart ? inCart.quantity : 0;
      if (product.stock <= 0) {
        toast.error(t('caisse.outOfStockName').replace('{name}', product.nom));
        return;
      }
      if (qtyInCart >= product.stock) {
        toast.error(
          t('caisse.insufficientStockScan')
            .replace('{available}', String(product.stock))
            .replace('{qty}', String(qtyInCart))
        );
        return;
      }
      addToCart({
        productId: product.id,
        nom: product.nom,
        prixVente: product.prixVente,
        prixAchat: product.prixAchat,
      });
      setAddedProductId(product.id);
      setTimeout(() => setAddedProductId(null), 500);
      toast.success(t('caisse.addedToCartName').replace('{name}', product.nom));
    } else {
      toast.error(t('caisse.productNotFound').replace('{barcode}', barcode));
    }
  }, [products, addToCart, cart, t]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const now = Date.now();
      const timeSinceLast = now - lastKeyTime.current;

      if (timeSinceLast < SCAN_SPEED_MS && e.key.length === 1) {
        isScanningRef.current = true;
      }

      if (e.key === 'Enter') {
        if (isScanningRef.current && barcodeBuffer.current.length > 3) {
          e.preventDefault();
          const barcode = barcodeBuffer.current;
          const physicalDigits = physicalBuffer.current;
          barcodeBuffer.current = '';
          physicalBuffer.current = '';
          isScanningRef.current = false;
          lastKeyTime.current = 0;
          handleBarcodeScanned(barcode, physicalDigits);
        } else {
          barcodeBuffer.current = '';
          physicalBuffer.current = '';
          isScanningRef.current = false;
        }
        return;
      }

      if (e.key.length === 1) {
        if (isScanningRef.current) {
          e.preventDefault();
        }
        barcodeBuffer.current += e.key;
        physicalBuffer.current += physicalKeyChar(e);
        clearTimeout(barcodeTimeout.current);
        barcodeTimeout.current = setTimeout(() => {
          barcodeBuffer.current = '';
          physicalBuffer.current = '';
          isScanningRef.current = false;
        }, 200);
      }

      lastKeyTime.current = now;
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      clearTimeout(barcodeTimeout.current);
    };
  }, [handleBarcodeScanned]);

  const handleAddProduct = (product: Product) => {
    // Un parent regroupe des déclinaisons : il n'a ni prix ni stock, et le
    // laisser entrer au panier fausserait le total comme le contrôle des
    // remises. On ouvre le sélecteur à la place.
    if (isParent(product)) {
      setVariantParent(product);
      return;
    }
    const inCart = cart.find(c => c.productId === product.id);
    const qtyInCart = inCart ? inCart.quantity : 0;
    if (product.stock <= 0) {
      toast.error(t('caisse.outOfStockClick'));
      return;
    }
    if (qtyInCart >= product.stock) {
      toast.error(
        t('caisse.insufficientStockScan')
          .replace('{available}', String(product.stock))
          .replace('{qty}', String(qtyInCart))
      );
      return;
    }
    addToCart({
      productId: product.id,
      nom: product.nom,
      prixVente: product.prixVente,
      prixAchat: product.prixAchat,
    });
    setAddedProductId(product.id);
    setTimeout(() => setAddedProductId(null), 500);
    toast.success(t('caisse.addedName').replace('{name}', product.nom));
  };

  const subtotal = getCartSubtotal();
  const total = getCartTotal();
  const change = paymentMode === 'especes' && amountReceived ? (parseInt(amountReceived, 10) || 0) - total : 0;
  const cartCount = cart.reduce((sum, c) => sum + c.quantity, 0);

  // ─── Calculs crédit ──────────────────────────────────────────────────────
  const { sales: allSales } = useSaleStore();
  const { payments: allPayments } = usePaymentStore();

  const customerOutstanding = useMemo(() => {
    if (!selectedCustomer) return 0;
    return getCustomerOutstanding(selectedCustomer.id, allSales, allPayments);
  }, [selectedCustomer, allSales, allPayments]);

  const creditLimitCheck = useMemo(() => {
    if (paymentMode !== 'credit' || !selectedCustomer) return { ok: true as const };
    return checkCreditLimit(
      selectedCustomer.id,
      total,
      selectedCustomer.plafondCredit,
      allSales,
      allPayments,
    );
  }, [paymentMode, selectedCustomer, total, allSales, allPayments]);

  const momoMerchantCode = mobileOperator === 'mtn'
    ? shop.momoMerchantCodeMtn
    : shop.momoMerchantCodeOrange;

  const handleSetPaymentMode = (mode: PaymentMode) => {
    setPaymentMode(mode);
    setConfirmationReceived(false);
    setMobileRefError(null);
  };

  /**
   * Une remise en pourcentage revient à négocier chaque ligne d'un coup. Elle
   * doit donc respecter les mêmes limites : sans ce contrôle, baisser une ligne
   * sous son plancher demandait le PIN d'un gérant, mais 100 % de remise sur
   * tout le panier passait sans rien demander.
   */
  const discountCheck = useMemo(
    () => checkCartDiscount(cart, id => products.find(p => p.id === id), discount),
    [cart, products, discount],
  );
  const isCaissier = currentUser?.role === 'caissier';
  const discountBlocked = discountCheck.status === 'blocked';
  const discountNeedsAuth = isCaissier && discountBlocked && !discountAuthorizedBy;
  const worstDiscountLine = discountCheck.status === 'blocked' ? discountCheck.lines[0] : null;

  // Une autorisation vaut pour un panier et un taux précis : toute modification
  // de l'un ou de l'autre la reprend à zéro.
  // Exception : la reprise d'une vente en attente rend l'autorisation obtenue
  // pour ce même panier, si rien n'y a changé entre-temps.
  useEffect(() => {
    if (restoredDiscountAuthRef.current) {
      setDiscountAuthorizedBy(restoredDiscountAuthRef.current);
      restoredDiscountAuthRef.current = null;
    } else {
      setDiscountAuthorizedBy(null);
    }
  }, [discount, cart]);

  const canValidate = cart.length > 0 && !isProcessing && !discountNeedsAuth && (
    paymentMode === 'especes' ? (amountReceived && (parseInt(amountReceived, 10) || 0) >= total) :
    paymentMode === 'mobile_money' ? canValidateMomo({ mobileOperator, momoMerchantCode, confirmationReceived, mobileRef }) :
    paymentMode === 'credit' ? (!!selectedCustomer && creditLimitCheck.ok) :
    false
  );

  const handleValidate = async () => {
    if (!canValidate || !currentUser) return;
    setIsProcessing(true);

    await new Promise(resolve => setTimeout(resolve, 600));

    const sale = completeSale({
      paymentMode,
      mobileOperator: paymentMode === 'mobile_money' ? mobileOperator : undefined,
      mobileReference: paymentMode === 'mobile_money' ? mobileRef.trim() : undefined,
      momoMerchantCode: paymentMode === 'mobile_money' ? momoMerchantCode : undefined,
      confirmationAcknowledged: paymentMode === 'mobile_money' ? true : undefined,
      amountReceived: paymentMode === 'especes' ? (parseInt(amountReceived, 10) || 0) : undefined,
      changeGiven: paymentMode === 'especes' ? Math.max(0, change) : undefined,
      userId: currentUser.id,
      userName: `${currentUser.prenom} ${currentUser.nom}`,
      discountAuthorizedBy: discountAuthorizedBy?.userId,
      discountAuthorizedByName: discountAuthorizedBy?.userName,
      customerId: selectedCustomer?.id,
      customerName: selectedCustomer ? `${selectedCustomer.prenom} ${selectedCustomer.nom}` : undefined,
      dueDate: paymentMode === 'credit' && dueDate ? dueDate : undefined,
    });

    setIsProcessing(false);
    setIsDone(true);
    setReceiptSale(sale);
    toast.success(t('caisse.saleSuccess'));

    // Auto-print on sale (never blocks or loses the sale on failure)
    let autoPrinted = false;
    if (shop.autoPrintOnSale && isThermalAvailable() && shop.printerName) {
      try {
        const payLabel = paymentMode === 'especes' ? t('receipt.payEspeces') : paymentMode === 'mobile_money' ? t('receipt.payMobile') : t('receipt.payCredit');
        const html = buildReceiptHtml(sale, shop, payLabel);
        const result = await window.legwan!.printer!.printReceipt({ html, printerName: shop.printerName, paperWidth: shop.paperWidth });
        if (result.ok) {
          autoPrinted = true;
          if (shop.openDrawerOnSale) {
            window.legwan!.printer!.openDrawer().catch(() => {});
          }
        } else {
          toast.error(t('caisse.printError'));
        }
      } catch {
        toast.error(t('caisse.printError'));
      }
    }

    await new Promise(resolve => setTimeout(resolve, 600));

    setIsDone(false);
    if (!autoPrinted) setShowReceipt(true);
    resetCheckoutState();
  };

  /** Remet à zéro tout ce qui accompagne le panier (paiement, client, échéance). */
  const resetCheckoutState = () => {
    setAmountReceived('');
    setMobileRef('');
    setConfirmationReceived(false);
    setMobileRefError(null);
    setSelectedCustomer(null);
    setDueDate('');
    setPaymentMode('especes');
    setResumeNotes(null);
    setMobileView('products');
  };

  const customerLabel = selectedCustomer ? `${selectedCustomer.prenom} ${selectedCustomer.nom}` : '';

  /**
   * Met le panier de côté. Rien n'est vendu : ni stock ni numéro de reçu. Le
   * montant reçu et la référence MoMo ne sont pas gardés : ils seront saisis
   * quand le client paiera vraiment.
   */
  const holdCart = (label: string) => {
    if (!currentUser || cart.length === 0) return;
    const held = holdCurrentCart({
      label,
      discountAuthorizedBy,
      customerId: selectedCustomer?.id,
      customerName: selectedCustomer ? customerLabel : undefined,
      paymentMode,
      mobileOperator: paymentMode === 'mobile_money' ? mobileOperator : undefined,
      dueDate: paymentMode === 'credit' && dueDate ? dueDate : undefined,
      userId: currentUser.id,
      userName: `${currentUser.prenom} ${currentUser.nom}`,
    }, products);
    resetCheckoutState();
    toast.success(t('caisse.heldToast').replace('{label}', held.label || t('caisse.heldUnnamed')));
  };

  const describeIssue = (issue: HeldSaleIssue): string => {
    switch (issue.kind) {
      case 'missing': return t('caisse.heldIssueMissing').replace('{name}', issue.nom);
      case 'outOfStock': return t('caisse.heldIssueOutOfStock').replace('{name}', issue.nom);
      case 'stockReduced': return t('caisse.heldIssueStock')
        .replace('{name}', issue.nom)
        .replace('{available}', String(issue.available))
        .replace('{requested}', String(issue.requested));
      case 'priceChanged': return t(issue.negotiationDropped ? 'caisse.heldIssuePriceNegotiation' : 'caisse.heldIssuePrice')
        .replace('{name}', issue.nom)
        .replace('{before}', formatFCFA(issue.before))
        .replace('{after}', formatFCFA(issue.after));
    }
  };

  const performResume = (id: string) => {
    const { held, issues, discountAuthorizationKept } = resumeHeldSale(id, products);
    const notes = issues.map(describeIssue);

    const customer = held.customerId
      ? useCustomerStore.getState().customers.find(c => c.id === held.customerId) ?? null
      : null;
    if (held.customerId && !customer) notes.push(t('caisse.heldCustomerMissing'));
    if (held.discountAuthorizedBy && !discountAuthorizationKept) notes.push(t('caisse.heldDiscountReauth'));
    restoredDiscountAuthRef.current = discountAuthorizationKept ? held.discountAuthorizedBy ?? null : null;

    setSelectedCustomer(customer);
    setPaymentMode(held.paymentMode);
    if (held.mobileOperator) setMobileOperator(held.mobileOperator);
    setDueDate(held.dueDate ?? '');
    setAmountReceived('');
    setMobileRef('');
    setConfirmationReceived(false);
    setMobileRefError(null);
    setResumeNotes(notes.length > 0 ? notes : null);
    setShowHeldList(false);
    setMobileView('cart');
    if (notes.length > 0) toast.warning(t('caisse.heldIssuesTitle'));
    else toast.success(t('caisse.heldResumed'));
  };

  const requestResume = (id: string) => {
    // Jamais d'écrasement : un panier en cours est d'abord mis en attente.
    if (cart.length > 0) { setReplaceTargetId(id); return; }
    performResume(id);
  };

  const confirmReplace = () => {
    const id = replaceTargetId;
    setReplaceTargetId(null);
    if (!id) return;
    holdCart(customerLabel);
    if (useSaleStore.getState().cart.length > 0) return;
    performResume(id);
  };

  /**
   * La grille montre les produits ordinaires et les parents - jamais les
   * déclinaisons, sinon une perruque en 60 combinaisons rendrait l'écran
   * inutilisable, ce que les déclinaisons existent précisément pour éviter.
   *
   * Exception : quand la recherche désigne explicitement des déclinaisons
   * (« Noir », un code-barres), les afficher directement épargne un détour par
   * le sélecteur.
   */
  const needle = search.toLowerCase();
  const matchedVariants = search.trim()
    ? products.filter(p => p.parentId && (p.nom.toLowerCase().includes(needle) || p.codeBarre.includes(search)))
    : [];
  const filteredProducts = [
    ...products.filter(p =>
      !p.parentId && (
        p.nom.toLowerCase().includes(needle)
        || p.codeBarre.includes(search)
        || products.some(v => v.parentId === p.id && v.nom.toLowerCase().includes(needle))
      )
    ),
    ...matchedVariants,
  ];

  const getProductImage = (product: Product) => product.imageUrl || productImages[product.id] || null;
  const getProductImageById = (productId: string) => {
    const product = products.find(p => p.id === productId);
    return product ? getProductImage(product) : (productImages[productId] || null);
  };

  const firstNegotiableProductId = cart.find(item => {
    const p = products.find(pp => pp.id === item.productId);
    return p ? isNegociable(p) : false;
  })?.productId;

  // ── Shared cart panel content ──────────────────────────────────────────────
  const CartPanel = (
    <div className="flex flex-col h-full bg-card">
      <div className="p-4 lg:p-5 border-b border-border flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <ShoppingCart className="w-5 h-5 text-primary" aria-hidden="true" />
          <h2 className="nova-heading text-foreground">{t('caisse.cartTitle')}</h2>
        </div>
        <div className="flex items-center gap-2">
          {heldSales.length > 0 && (
            <button
              type="button"
              onClick={() => setShowHeldList(true)}
              className="relative inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-amber-500 bg-amber-500/10 hover:bg-amber-500/20 transition-colors"
              aria-label={`${t('caisse.heldListTitle')} (${heldSales.length})`}
              title={t('caisse.heldListTitle')}
            >
              <PauseCircle className="w-4 h-4" aria-hidden="true" />
              {t('caisse.heldListButton')}
              <span className="ml-0.5 bg-amber-500 text-white text-[10px] font-bold min-w-4 h-4 px-1 rounded-full flex items-center justify-center" data-testid="held-count">
                {heldSales.length}
              </span>
            </button>
          )}
          {cart.length > 0 && (
          <>
            <span className="bg-primary/20 text-primary text-xs font-medium px-2.5 py-1 rounded-full">
              {cartCount > 1
                ? t('caisse.cartArticlePlural').replace('{n}', String(cartCount))
                : t('caisse.cartArticle').replace('{n}', String(cartCount))}
            </span>
            <button
              onClick={() => { clearCart(); setResumeNotes(null); }}
              className="p-1.5 rounded-lg hover:bg-destructive/20 text-muted-foreground hover:text-destructive transition-colors"
              aria-label={t('caisse.clearCartAriaLabel')}
              title={t('caisse.clearCartAriaLabel')}
            >
              <X className="w-4 h-4" />
            </button>
          </>
          )}
        </div>
      </div>

      {resumeNotes && (
        <div className="mx-4 lg:mx-5 mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 space-y-1.5 shrink-0" role="alert">
          <p className="text-xs font-semibold text-amber-500 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5" /> {t('caisse.heldIssuesTitle')}
          </p>
          <ul className="text-xs text-foreground list-disc pl-5 space-y-0.5">
            {resumeNotes.map((note, i) => <li key={i}>{note}</li>)}
          </ul>
          <button type="button" onClick={() => setResumeNotes(null)} className="text-[11px] text-primary underline">
            {t('caisse.heldIssuesDismiss')}
          </button>
        </div>
      )}

      {/* Customer picker */}
      <div className="px-4 lg:px-5 pt-3 pb-2 border-b border-border shrink-0">
        <CustomerPicker
          selectedCustomer={selectedCustomer}
          onSelect={setSelectedCustomer}
        />
      </div>

      {cart.length === 0 ? (
        <EmptyState
          icon={<Package className="w-12 h-12" />}
          title={t('caisse.cartEmptyTitle')}
          description={t('caisse.cartEmptyDesc')}
          className="flex-1"
        />
      ) : (
        <>
          <div className="flex-1 overflow-y-auto p-3 lg:p-4 space-y-2">
            {cart.map((item, index) => {
              const cartProduct = products.find(p => p.id === item.productId);
              const isFirstNegotiable = cartProduct && isNegociable(cartProduct) && item.productId === firstNegotiableProductId;
              return (
              <React.Fragment key={item.productId}>
                {isFirstNegotiable && (
                  <OneTimeHint id="caisse-negotiate">{t('caisse.negotiableHint')}</OneTimeHint>
                )}
              <div
                className="flex items-center gap-2 lg:gap-3 p-2 lg:p-3 rounded-lg bg-muted/30 hover:bg-muted/50 transition-colors animate-slide-in-right"
                style={{ animationDelay: `${index * 50}ms` }}
              >
                {getProductImageById(item.productId) ? (
                  <img src={getProductImageById(item.productId)!} alt={item.nom} className="w-9 h-9 lg:w-10 lg:h-10 rounded-lg object-cover shrink-0" />
                ) : (
                  <div className="w-9 h-9 lg:w-10 lg:h-10 rounded-lg bg-muted flex items-center justify-center shrink-0">
                    <Package className="w-4 h-4 text-muted-foreground" />
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <p className="text-xs lg:text-sm font-medium text-foreground truncate">{item.nom}</p>
                  {(() => {
                    const product = products.find(p => p.id === item.productId);
                    const applied = getAppliedPrice(item);
                    const isNegotiated = !!item.negotiated;
                    const belowFloor = item.negotiated?.belowFloor;
                    // Le prix d'un produit a prix fixe s'ouvre aussi : c'etait
                    // un simple <span>, donc aucun chemin n'existait pour
                    // negocier, meme avec le gerant a cote. Toute baisse passe
                    // desormais par son autorisation (voir checkPrice).
                    return (
                      <button
                        type="button"
                        onClick={() => {
                          if (!product) return;
                          setPriceEditorTarget({ productId: item.productId, currentPrice: applied });
                        }}
                        className={cn(
                          'text-[11px] transition-colors mt-0.5 -ml-0.5 px-1 py-0.5 rounded cursor-pointer hover:bg-muted inline-flex items-center gap-1',
                          isNegotiated && belowFloor ? 'text-destructive font-semibold'
                            : isNegotiated ? 'text-amber-400 font-medium'
                            : 'text-muted-foreground'
                        )}
                        title={t('caisse.clickToNegotiate')}
                      >
                        {isNegotiated && (
                          <span className="line-through text-muted-foreground/60 mr-1 tabular-nums">
                            {formatFCFA(item.prixVente)}
                          </span>
                        )}
                        <span className="tabular-nums">{formatFCFA(applied)}</span> / u.
                        {isNegotiated && (belowFloor ? ' ⚡' : ' •')}
                        <Pencil className="w-2.5 h-2.5 ml-0.5 shrink-0" />
                      </button>
                    );
                  })()}
                </div>
                <div className="flex items-center gap-1 lg:gap-2">
                  <button
                    onClick={() => updateCartQuantity(item.productId, item.quantity - 1)}
                    className="w-10 h-10 rounded-lg bg-muted border border-border flex items-center justify-center hover:bg-muted/80 transition-all active:scale-90"
                    aria-label={t('caisse.decreaseQty').replace('{name}', item.nom)}
                  >
                    <Minus className="w-4 h-4 text-foreground" aria-hidden="true" />
                  </button>
                  <span className="w-8 text-center text-sm font-semibold text-foreground tabular-nums" aria-label={t('caisse.quantityLabel').replace('{n}', String(item.quantity))}>{item.quantity}</span>
                  <button onClick={() => {
                    const product = products.find(p => p.id === item.productId);
                    if (product && item.quantity >= product.stock) {
                      toast.error(t('caisse.stockMaxReached').replace('{n}', String(product.stock)));
                      return;
                    }
                    updateCartQuantity(item.productId, item.quantity + 1);
                  }}
                    className="w-10 h-10 rounded-lg bg-muted border border-border flex items-center justify-center hover:bg-muted/80 transition-all active:scale-90"
                    aria-label={t('caisse.increaseQty').replace('{name}', item.nom)}
                  >
                    <Plus className="w-4 h-4 text-foreground" aria-hidden="true" />
                  </button>
                </div>
                <span className="text-xs lg:text-sm font-semibold text-foreground tabular-nums w-20 lg:w-24 text-right">{formatPrice(item.quantity * getAppliedPrice(item))}</span>
                <button
                  onClick={() => removeFromCart(item.productId)}
                  className="p-1.5 rounded-lg hover:bg-destructive/20 transition-all active:scale-90 text-muted-foreground hover:text-destructive"
                  aria-label={t('caisse.removeFromCart').replace('{name}', item.nom)}
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
              </React.Fragment>
            );
            })}
          </div>

          {/* Totals & Payment */}
          <div className="border-t border-border p-4 lg:p-5 space-y-3 lg:space-y-4 shrink-0">
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">{t('caisse.subtotal')}</span>
                <span className="text-foreground tabular-nums">{formatPrice(subtotal)}</span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">{t('caisse.discount')}</span>
                <input
                  type="number" min="0" max="100"
                  value={discount || ''}
                  onChange={e => setDiscount(Math.min(100, Math.max(0, Number(e.target.value) || 0)))}
                  className="nova-input w-20 text-right py-1 px-2 text-sm"
                  placeholder="0"
                />
              </div>

              {/* Une remise sous les limites du gérant demande son PIN, comme un prix négocié. */}
              {isCaissier && discountBlocked && worstDiscountLine && !discountAuthorizedBy && (
                <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-2.5 space-y-2">
                  <p className="text-xs text-destructive font-medium">
                    {worstDiscountLine.nom} · {t('priceEditor.statusBelowFloor').replace('{floor}', formatFCFA(worstDiscountLine.floor))}
                  </p>
                  <button
                    onClick={() => setDiscountAuthOpen(true)}
                    className="w-full py-1.5 rounded-lg bg-primary text-white text-xs font-semibold hover:bg-primary/90 transition-colors"
                  >
                    {t('priceEditor.requestAuth')}
                  </button>
                </div>
              )}
              {isCaissier && discountBlocked && discountAuthorizedBy && (
                <p className="text-xs text-secondary font-medium">
                  {t('caisse.overrideApproved').replace('{name}', discountAuthorizedBy.userName)}
                </p>
              )}

              <div className="pt-2 border-t border-border">
                <p className="text-[13px] text-muted-foreground font-medium mb-0.5">{t('caisse.total')}</p>
                <p className="money text-3xl lg:text-4xl text-primary text-right">{formatPrice(total)}</p>
              </div>
            </div>

            {/* Payment mode tabs */}
            <div className="flex gap-2">
              {([
                { mode: 'especes' as PaymentMode, Icon: Banknote, label: t('caisse.payEspeces') },
                { mode: 'mobile_money' as PaymentMode, Icon: Smartphone, label: t('caisse.payMobile') },
                { mode: 'credit' as PaymentMode, Icon: NotebookPen, label: t('caisse.payCredit') },
              ]).map(({ mode, Icon, label }) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => handleSetPaymentMode(mode)}
                  className={cn(
                    'flex-1 flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 transition-all duration-150 min-h-[60px] px-1',
                    paymentMode === mode
                      ? mode === 'credit'
                        ? 'bg-red-500/10 border-red-500 text-red-500'
                        : 'bg-primary/10 border-primary text-primary'
                      : 'bg-muted border-border text-muted-foreground hover:text-foreground hover:border-border'
                  )}
                >
                  <Icon className="w-6 h-6" />
                  <span className="text-[11px] font-semibold leading-tight text-center">{label}</span>
                </button>
              ))}
            </div>

            {paymentMode === 'especes' && (
              <div className="space-y-2">
                <input
                  type="number" value={amountReceived}
                  onChange={e => setAmountReceived(e.target.value)}
                  className="nova-input w-full py-2"
                  placeholder={t('caisse.amountReceivedPlaceholder')}
                />
                {amountReceived && (parseInt(amountReceived, 10) || 0) >= total && (
                  <div className="rounded-xl bg-secondary/10 border border-secondary/30 p-3 text-center">
                    <p className="text-[11px] text-secondary/70 font-semibold uppercase tracking-wide mb-0.5">{t('caisse.changeLabel')}</p>
                    <p className="money text-2xl text-secondary">{formatFCFA((parseInt(amountReceived, 10) || 0) - total)}</p>
                  </div>
                )}
              </div>
            )}
            {paymentMode === 'mobile_money' && (
              <div className="space-y-3">
                {/* Step 1 - operator */}
                <div className="flex gap-2">
                  <button
                    onClick={() => { setMobileOperator('mtn'); setConfirmationReceived(false); }}
                    className={cn('flex-1 flex items-center justify-center gap-2 rounded-xl border-2 transition-all min-h-[48px] text-sm font-semibold',
                      mobileOperator === 'mtn' ? 'bg-amber-500/15 border-amber-500 text-amber-500' : 'bg-muted border-border text-muted-foreground')}
                  >
                    <Smartphone className="w-4 h-4" /> MTN MoMo
                  </button>
                  <button
                    onClick={() => { setMobileOperator('orange'); setConfirmationReceived(false); }}
                    className={cn('flex-1 flex items-center justify-center gap-2 rounded-xl border-2 transition-all min-h-[48px] text-sm font-semibold',
                      mobileOperator === 'orange' ? 'bg-orange-500/15 border-orange-500 text-orange-500' : 'bg-muted border-border text-muted-foreground')}
                  >
                    <Smartphone className="w-4 h-4" /> Orange Money
                  </button>
                </div>

                {/* Step 2 - instructions or warning */}
                {momoMerchantCode ? (
                  <div className="rounded-xl bg-primary/5 border border-primary/20 p-3 space-y-1.5">
                    <p className="text-[11px] text-muted-foreground font-semibold uppercase tracking-wide">
                      {mobileOperator === 'mtn' ? 'MTN MoMo' : 'Orange Money'}
                    </p>
                    <p className="text-xs text-foreground leading-snug">
                      {(mobileOperator === 'mtn'
                        ? t('caisse.momoInstructionsMtn')
                        : t('caisse.momoInstructionsOrange'))
                        .replace('{code}', momoMerchantCode)
                        .replace('{amount}', String(total))}
                    </p>
                    <p className="money text-lg text-primary text-right pt-1">{formatFCFA(total)}</p>
                  </div>
                ) : (
                  <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-amber-500">{t('caisse.momoNoCodeWarning')}</p>
                      <a href="#/parametres" className="text-[11px] text-primary underline">{t('caisse.momoGoToSettings')}</a>
                    </div>
                  </div>
                )}

                {/* Step 3 - SMS confirmation checkbox */}
                <label className="flex items-center gap-3 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={confirmationReceived}
                    onChange={e => setConfirmationReceived(e.target.checked)}
                    className="w-4 h-4 accent-primary rounded"
                  />
                  <span className="text-xs font-medium text-foreground">{t('caisse.momoSmsConfirm')}</span>
                </label>

                {/* Step 4 - reference input */}
                <div>
                  <label className="text-[11px] text-muted-foreground font-semibold uppercase tracking-wide block mb-1">
                    {t('caisse.momoRefLabel')}
                  </label>
                  <input
                    type="text"
                    value={mobileRef}
                    onChange={e => {
                      setMobileRef(e.target.value);
                      setMobileRefError(null);
                    }}
                    onBlur={() => {
                      if (mobileRef && !isValidMomoRef(mobileRef)) {
                        setMobileRefError(t('caisse.momoRefError'));
                      }
                    }}
                    className={cn('nova-input w-full', mobileRefError ? 'border-destructive focus:ring-destructive' : '')}
                    placeholder={t('caisse.mobileRefPlaceholder')}
                  />
                  {mobileRefError && (
                    <p className="text-[11px] text-destructive mt-1">{mobileRefError}</p>
                  )}
                </div>
              </div>
            )}
            {paymentMode === 'credit' && (
              <div className="space-y-2">
                {!selectedCustomer ? (
                  <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-400 text-xs">
                    {t('caisse.creditNoCustomer')}
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between text-xs">
                      <span className="text-muted-foreground">{t('caisse.creditOutstanding')}</span>
                      <span className="text-foreground tabular-nums">
                        {formatFCFA(customerOutstanding)}
                      </span>
                    </div>
                    {selectedCustomer.plafondCredit !== undefined && (
                      <div className="flex justify-between text-xs">
                        <span className="text-muted-foreground">{t('caisse.creditLimit')}</span>
                        <span className="text-foreground tabular-nums">
                          {formatFCFA(selectedCustomer.plafondCredit)}
                        </span>
                      </div>
                    )}
                    {creditLimitCheck.ok === false && (
                      <div className="p-2 rounded-lg bg-destructive/10 border border-destructive/30 text-destructive text-xs">
                        {t('caisse.creditLimitExceeded').replace('{n}', formatFCFA(creditLimitCheck.afterSale))}
                      </div>
                    )}
                    <input
                      type="date" value={dueDate}
                      onChange={e => setDueDate(e.target.value)}
                      min={new Date().toISOString().split('T')[0]}
                      className="nova-input w-full py-2 text-xs"
                      placeholder={t('caisse.dueDatePlaceholder')}
                    />
                    <p className="text-[10px] text-muted-foreground">
                      {t('caisse.creditReceiptNote')}
                    </p>
                  </>
                )}
              </div>
            )}

            <button
              onClick={handleValidate}
              disabled={!canValidate}
              className={cn(
                'w-full rounded-xl text-base font-bold transition-all duration-150 flex items-center justify-center gap-2',
                isDone ? 'bg-secondary text-secondary-foreground' : 'nova-btn-primary'
              )}
              style={{ minHeight: '56px' }}
            >
              {isProcessing ? (
                <><LoadingSpinner size={18} className="text-white" />{t('caisse.validate')}</>
              ) : isDone ? (
                <><Check className="w-5 h-5" /> {t('caisse.validating')}</>
              ) : (
                t('caisse.validate')
              )}
            </button>
            {/* Client qui tarde à payer : on met le panier de côté pour servir le suivant. */}
            <button
              type="button"
              onClick={() => setShowHoldDialog(true)}
              disabled={isProcessing || isDone}
              className="w-full min-h-[44px] rounded-xl border border-border text-sm font-semibold text-muted-foreground hover:text-amber-500 hover:border-amber-500/50 hover:bg-amber-500/10 transition-colors inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <PauseCircle className="w-4 h-4" aria-hidden="true" />
              {t('caisse.holdSale')}
            </button>
          </div>
        </>
      )}
    </div>
  );

  // ── Guard : un caissier doit avoir une session ouverte pour vendre ────────
  if (currentUser?.role === 'caissier' && !currentSession) {
    return (
      <div className="min-h-[80vh] flex items-center justify-center p-4">
        <div className="nova-card-accent p-8 max-w-md text-center">
          <div className="w-16 h-16 rounded-2xl bg-amber-500/15 flex items-center justify-center mx-auto mb-4">
            <ShoppingCart className="w-8 h-8 text-amber-400" />
          </div>
          <h2 className="nova-heading text-lg text-foreground mb-2">
            {t('caisse.noSessionTitle')}
          </h2>
          <p className="text-sm text-muted-foreground mb-5">
            {t('caisse.noSessionDesc')}
          </p>
          <button
            onClick={() => navigate('/ouverture-session')}
            className="nova-btn-primary px-5 py-2.5 inline-flex items-center gap-2"
          >
            {t('caisse.openSession')}
            <Plus className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="animate-fade-in flex flex-col lg:flex-row" style={{ height: 'calc(100vh - 0px)' }}>

      {/* Products panel */}
      <div className={cn(
        'flex flex-col border-r border-border',
        'lg:flex-[58]',
        mobileView === 'products' ? 'flex flex-col flex-1' : 'hidden lg:flex'
      )}>
        <div className="p-3 lg:p-5 border-b border-border shrink-0">
          <div className="relative">
            <Search className="absolute left-3 lg:left-4 top-1/2 -translate-y-1/2 w-4 lg:w-5 h-4 lg:h-5 text-muted-foreground" />
            <input
              id="pos-search"
              ref={searchRef}
              type="text"
              placeholder={t('caisse.searchPlaceholder')}
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="nova-input w-full pl-10 lg:pl-12 pr-10 lg:pr-12 py-2 lg:py-3 text-sm"
              aria-label={t('caisse.searchAriaLabel')}
            />
            <button
              onClick={() => setShowScanner(true)}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 lg:p-2 rounded-lg hover:bg-muted transition-colors"
              aria-label={t('caisse.scannerAriaLabel')}
            >
              <ScanBarcode className="w-4 lg:w-5 h-4 lg:h-5 text-muted-foreground" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 lg:p-5">
          {filteredProducts.length === 0 ? (
            <EmptyState icon={<Package className="w-10 h-10" />} title={t('caisse.noProduct')} />
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 gap-2 lg:gap-3">
              {filteredProducts.map(product => {
                // Un parent ne porte pas de stock : sans ce cumul il
                // s'afficherait en rupture et serait impossible à ouvrir.
                const children = isParent(product)
                  ? products.filter(p => p.parentId === product.id)
                  : [];
                const effectiveStock = isParent(product)
                  ? children.reduce((sum, c) => sum + c.stock, 0)
                  : product.stock;
                const effectiveThreshold = isParent(product)
                  ? children.reduce((sum, c) => sum + c.seuilAlerte, 0)
                  : product.seuilAlerte;
                const prices = children.map(c => c.prixVente);
                const status = getStockStatus(effectiveStock, effectiveThreshold);
                const isOut = status === 'stockout';
                const justAdded = addedProductId === product.id;
                const image = getProductImage(product);
                return (
                  <button
                    key={product.id}
                    onClick={() => handleAddProduct(product)}
                    disabled={isOut}
                    className={cn(
                      'nova-card p-0 text-left transition-all duration-200 group relative overflow-hidden',
                      isOut ? 'opacity-40 cursor-not-allowed' : 'hover:scale-[1.03] hover:shadow-xl hover:shadow-primary/15 hover:border-primary/30 active:scale-[0.97]',
                      status === 'low' && 'border-amber-500/30',
                      justAdded && 'ring-2 ring-secondary scale-[0.97]'
                    )}
                  >
                    {justAdded && (
                      <div className="absolute inset-0 bg-secondary/20 rounded-xl animate-fade-in pointer-events-none z-10" />
                    )}
                    <div className="w-full h-20 lg:h-24 bg-muted/30 flex items-center justify-center overflow-hidden relative">
                      {image ? (
                        <img src={image} alt={product.nom} loading="lazy" className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-300" />
                      ) : (
                        <Package className="w-7 lg:w-8 h-7 lg:h-8 text-muted-foreground/40" />
                      )}
                      {isOut && (
                        <div className="absolute inset-0 bg-background/60 flex items-center justify-center">
                          <span className="text-[9px] font-bold uppercase tracking-wider text-destructive bg-destructive/10 px-1.5 py-0.5 rounded">{t('caisse.outOfStock')}</span>
                        </div>
                      )}
                      <div className="absolute top-1.5 right-1.5">
                        <StatusBadge status={status} className="text-[9px] px-1.5 py-0" />
                      </div>
                      {isNegociable(product) && !isOut && (
                        <div className="absolute top-1.5 left-1.5">
                          <span className="inline-flex items-center gap-0.5 bg-amber-500/90 text-white text-[9px] font-bold px-1.5 py-0.5 rounded">
                            <Handshake className="w-2.5 h-2.5" />
                            {t('caisse.negotiableBadge')}
                          </span>
                        </div>
                      )}
                    </div>
                    <div className="p-2 lg:p-3">
                      <p className="text-[13px] font-semibold text-foreground line-clamp-2 leading-tight">{product.nom}</p>
                      <p className="money text-sm text-primary mt-1">
                        {isParent(product)
                          ? (prices.length === 0
                              ? '—'
                              : Math.min(...prices) === Math.max(...prices)
                                ? formatFCFA(Math.min(...prices))
                                : `${formatFCFA(Math.min(...prices))} – ${formatFCFA(Math.max(...prices))}`)
                          : formatFCFA(product.prixVente)}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Cart panel */}
      <div className={cn(
        'lg:flex-[42]',
        mobileView === 'cart' ? 'flex flex-col flex-1' : 'hidden lg:flex lg:flex-col'
      )}>
        {CartPanel}
      </div>

      {/* ── Mobile bottom tab bar ── */}
      <div className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-card border-t border-border flex pb-safe">
        <button
          onClick={() => setMobileView('products')}
          className={cn(
            'flex-1 flex flex-col items-center gap-1 py-3 text-xs font-medium transition-colors',
            mobileView === 'products' ? 'text-primary' : 'text-muted-foreground'
          )}
        >
          <Package className="w-5 h-5" />
          {t('caisse.tabProducts')}
        </button>
        <button
          onClick={() => setMobileView('cart')}
          className={cn(
            'flex-1 flex flex-col items-center gap-1 py-3 text-xs font-medium transition-colors relative',
            mobileView === 'cart' ? 'text-primary' : 'text-muted-foreground'
          )}
        >
          <ShoppingCart className="w-5 h-5" />
          {t('caisse.tabCart')}
          {cartCount > 0 && (
            <span className="absolute top-2 right-[calc(50%-18px)] bg-primary text-white text-[10px] font-bold w-4 h-4 rounded-full flex items-center justify-center">
              {cartCount > 9 ? '9+' : cartCount}
            </span>
          )}
        </button>
      </div>

      {/* Spacer for mobile tab bar */}
      <div className="lg:hidden" style={{ height: 'calc(4rem + env(safe-area-inset-bottom))' }} />

      <BarcodeScanner
        open={showScanner}
        onClose={() => setShowScanner(false)}
        onScan={handleBarcodeScanned}
      />
      <ReceiptModal sale={receiptSale} open={showReceipt} onClose={() => setShowReceipt(false)} />

      <HoldSaleDialog
        open={showHoldDialog}
        defaultLabel={customerLabel}
        onClose={() => setShowHoldDialog(false)}
        onConfirm={label => { setShowHoldDialog(false); holdCart(label); }}
      />
      <HeldSalesListDialog
        open={showHeldList}
        heldSales={heldSales}
        onClose={() => setShowHeldList(false)}
        onResume={requestResume}
        onDelete={removeHeldSale}
      />
      <ReplaceCartDialog
        open={!!replaceTargetId}
        onClose={() => setReplaceTargetId(null)}
        onConfirm={confirmReplace}
      />

      {/* Choix d'une déclinaison avant l'ajout au panier */}
      <VariantPicker
        parent={variantParent}
        variants={variantParent ? products.filter(p => p.parentId === variantParent.id) : []}
        onClose={() => setVariantParent(null)}
        onPick={variant => { setVariantParent(null); handleAddProduct(variant); }}
      />

      {/* Négociation de prix */}
      <PriceEditor
        open={!!priceEditorTarget}
        product={priceEditorTarget ? products.find(p => p.id === priceEditorTarget.productId) ?? null : null}
        currentPrice={priceEditorTarget?.currentPrice ?? 0}
        onClose={() => setPriceEditorTarget(null)}
        onApply={(newPrice, requiresOverride) => {
          if (!priceEditorTarget) return;
          const product = products.find(p => p.id === priceEditorTarget.productId);
          if (!product) return;

          if (requiresOverride) {
            setOverrideContext({
              productId: product.id,
              productName: product.nom,
              requestedPrice: newPrice,
              // Le plancher d'un produit a prix fixe est son prix de VENTE,
              // pas son prix d'achat : getEffectiveFloor() retomberait sur
              // l'achat, et l'annoncer comme plancher revelerait la marge.
              floor: isNegociable(product) ? getEffectiveFloor(product) : product.prixVente,
            });
            setPriceEditorTarget(null);
          } else {
            applyPriceOverride(product.id, newPrice, false);
            const isBelowTarget = product.prixCible !== undefined && newPrice < product.prixCible;
            if (isBelowTarget) {
              toast.warning(t('caisse.priceNegotiatedReduced'));
            } else if (newPrice < product.prixVente) {
              toast.success(t('caisse.priceNegotiatedApplied'));
            } else {
              toast.success(t('caisse.priceApplied'));
            }
            setPriceEditorTarget(null);
          }
        }}
      />

      {/* Autorisation gérant pour vendre sous le plancher */}
      <ManagerOverrideModal
        open={!!overrideContext}
        context={overrideContext}
        onClose={() => setOverrideContext(null)}
        onAuthorized={(manager) => {
          if (!overrideContext) return;
          applyPriceOverride(
            overrideContext.productId,
            overrideContext.requestedPrice,
            true,
            { userId: manager.userId, userName: manager.userName }
          );
          toast.success(t('caisse.overrideApproved').replace('{name}', manager.userName));
          setOverrideContext(null);
        }}
      />

      {/* Autorisation gérant pour une remise qui passe sous les limites */}
      <ManagerOverrideModal
        open={discountAuthOpen}
        context={worstDiscountLine ? {
          productName: worstDiscountLine.nom,
          requestedPrice: Math.round(worstDiscountLine.priceAfterDiscount),
          floor: worstDiscountLine.floor,
        } : null}
        onClose={() => setDiscountAuthOpen(false)}
        onAuthorized={(manager) => {
          setDiscountAuthorizedBy({ userId: manager.userId, userName: manager.userName });
          setDiscountAuthOpen(false);
          toast.success(t('caisse.overrideApproved').replace('{name}', manager.userName));
        }}
      />
    </div>
  );
};

export default CaissePage;
