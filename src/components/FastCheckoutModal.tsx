import React, { useState, useEffect, useRef } from 'react';
import QRCode from 'qrcode';
import {
  X,
  ShieldCheck,
  Check,
  QrCode,
  ArrowRight,
  ArrowLeft,
  Share2,
  AlertCircle,
  MapPin,
  Lock,
  Send,
  CheckCircle2,
  Clock,
  XCircle,
  Smartphone,
  Copy,
  RefreshCw,
  Phone,
  Download
} from 'lucide-react';
import { useCart } from '../context/CartContext';
import {
  USER_LOGO_IMAGE,
  USER_UPI_ID
} from '../data/products';
import { Order } from '../types';
import {
  fsCreatePendingOrder,
  fsWatchOrderStatus,
  fsGetPaymentConfig,
  StorePaymentConfig
} from '../services/firestoreOrders';

export const FastCheckoutModal: React.FC = () => {
  const {
    isCheckoutOpen,
    closeCheckout,
    items,
    subtotal,
    shippingFee,
    orders,
    upsertOrder
  } = useCart();

  // Stepper State: Step 1 (Delivery Address) -> Step 2 (UPI Payment Scanner)
  const [checkoutStep, setCheckoutStep] = useState<1 | 2>(1);

  // Step 1: Customer & Delivery details
  const [recipientName, setRecipientName] = useState('');
  const [phone, setPhone] = useState('');
  const [streetAddress, setStreetAddress] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [pincode, setPincode] = useState('');
  const [addressError, setAddressError] = useState<string | null>(null);

  // Step 2: UPI Payment Scanner & Live Order State
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [isCreatingOrder, setIsCreatingOrder] = useState(false);
  const [pendingOrder, setPendingOrder] = useState<Order | null>(null);
  const [completedOrder, setCompletedOrder] = useState<Order | null>(null);
  const [paymentConfig, setPaymentConfig] = useState<StorePaymentConfig>({
    upiId: USER_UPI_ID,
    upiName: 'Ssanchi Agarwal',
    backupUpiId: '',
    backupUpiName: '',
    upiMobileNumber: '',
    qrMode: 'standard',
  });
  const [usingBackupUpi, setUsingBackupUpi] = useState(false);
  const [standardQrUrl, setStandardQrUrl] = useState<string>('');
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [copiedMobile, setCopiedMobile] = useState(false);
  const [copiedAmount, setCopiedAmount] = useState(false);
  const [upiNotice, setUpiNotice] = useState<string | null>(null);
  const qrSectionRef = useRef<HTMLDivElement | null>(null);
  const fsCreatedOrderIdsRef = useRef<Set<string>>(new Set());

  const grandTotal = Math.max(0, Math.round(subtotal + shippingFee));

  const hasBackupUpi = Boolean(paymentConfig.backupUpiId && paymentConfig.backupUpiId.includes('@'));
  const activeUpiId =
    usingBackupUpi && hasBackupUpi
      ? paymentConfig.backupUpiId!.trim()
      : paymentConfig.upiId || USER_UPI_ID;
  const activeUpiName =
    usingBackupUpi && hasBackupUpi
      ? paymentConfig.backupUpiName?.trim() || paymentConfig.upiName || 'Ssanchi Agarwal'
      : paymentConfig.upiName || 'Ssanchi Agarwal';

  const isMerchantAutoFill = paymentConfig.qrMode === 'auto_amount';
  const baseUpiParams =
    isMerchantAutoFill && grandTotal > 0
      ? `pa=${encodeURIComponent(activeUpiId)}&pn=${encodeURIComponent(activeUpiName)}&am=${grandTotal.toFixed(2)}&cu=INR`
      : `pa=${encodeURIComponent(activeUpiId)}&pn=${encodeURIComponent(activeUpiName)}`;
  const upiDeepLink = `upi://pay?${baseUpiParams}`;

  const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
  const isIOS = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const isMobileDevice = isAndroid || isIOS;

  const gpayDeepLink = isAndroid
    ? `intent://pay?${baseUpiParams}#Intent;scheme=upi;package=com.google.android.apps.nbu.paisa.user;end`
    : isIOS
      ? `tez://upi/pay?${baseUpiParams}`
      : upiDeepLink;
  const phonepeDeepLink = isAndroid
    ? `intent://pay?${baseUpiParams}#Intent;scheme=upi;package=com.phonepe.app;end`
    : isIOS
      ? `phonepe://pay?${baseUpiParams}`
      : upiDeepLink;
  const paytmDeepLink = isAndroid
    ? `intent://pay?${baseUpiParams}#Intent;scheme=upi;package=net.one97.paytm;end`
    : isIOS
      ? `paytmmp://pay?${baseUpiParams}`
      : upiDeepLink;

  // Load latest active UPI ID / Backup UPI / Mobile Number from server & Firestore whenever checkout opens
  useEffect(() => {
    if (!isCheckoutOpen) return;
    let cancelled = false;

    const loadPaymentConfig = async () => {
      const [apiCfg, fsCfg] = await Promise.all([
        fetch('/api/payment-config')
          .then(async res => {
            const ct = res.headers.get('content-type') || '';
            if (!res.ok || !ct.includes('application/json')) return null;
            return (await res.json()) as Partial<StorePaymentConfig>;
          })
          .catch(() => null),
        fsGetPaymentConfig().catch(() => null),
      ]);

      if (cancelled) return;

      const resolvedUpiId =
        fsCfg?.upiId ||
        (apiCfg?.upiId && apiCfg.upiId !== USER_UPI_ID ? apiCfg.upiId : '') ||
        apiCfg?.upiId ||
        USER_UPI_ID;

      const resolvedUpiName =
        fsCfg?.upiName ||
        (apiCfg?.upiId && apiCfg.upiId !== USER_UPI_ID ? apiCfg.upiName : '') ||
        apiCfg?.upiName ||
        'Ssanchi Agarwal';

      const resolvedQrMode: 'standard' | 'auto_amount' =
        (fsCfg?.qrMode || apiCfg?.qrMode) === 'auto_amount'
          ? 'auto_amount'
          : 'standard';

      setPaymentConfig({
        upiId: resolvedUpiId,
        upiName: resolvedUpiName,
        backupUpiId: fsCfg?.backupUpiId || apiCfg?.backupUpiId || '',
        backupUpiName: fsCfg?.backupUpiName || apiCfg?.backupUpiName || '',
        upiMobileNumber: fsCfg?.upiMobileNumber || apiCfg?.upiMobileNumber || '',
        qrMode: resolvedQrMode,
      });
    };

    void loadPaymentConfig();
    return () => {
      cancelled = true;
    };
  }, [isCheckoutOpen]);

  useEffect(() => {
    if (grandTotal <= 0) return;
    QRCode.toDataURL(upiDeepLink, {
      width: 600,
      margin: 4,
      color: { dark: '#000000', light: '#FFFFFF' },
      errorCorrectionLevel: 'H'
    })
      .then(url => setStandardQrUrl(url))
      .catch(err => console.error('Failed to generate Standard UPI QR', err));
  }, [grandTotal, upiDeepLink]);

  // Listen to real-time Firestore order status, local context, and Express server polling every 2 seconds.
  // Thank You confirmation ONLY unlocks once paymentStatus === 'PAID'.
  useEffect(() => {
    if (!isCheckoutOpen || checkoutStep !== 2 || !pendingOrder?.id || completedOrder) return;

    const matchInContext = orders.find(o => o.id === pendingOrder.id);
    if (matchInContext?.paymentStatus === 'PAID') {
      setCompletedOrder(matchInContext);
      setPendingOrder(null);
      return;
    }
    if (matchInContext?.paymentStatus === 'FAILED') {
      setPaymentError(
        matchInContext.paymentFailureReason || 'Payment was not received or was declined. Please retry UPI payment.'
      );
    }

    const unsubFirestore = fsWatchOrderStatus(
      pendingOrder.id,
      statusUpdate => {
        if (statusUpdate.paymentStatus === 'PAID') {
          const paidOrder: Order = {
            ...pendingOrder,
            paymentStatus: 'PAID',
            orderStatus: statusUpdate.orderStatus,
            gatewayTransactionId:
              statusUpdate.gatewayTransactionId || pendingOrder.gatewayTransactionId,
            trackingNumber: statusUpdate.trackingNumber || pendingOrder.trackingNumber,
            paymentVerifiedAt: new Date().toISOString(),
            paymentFailureReason: undefined,
          };
          upsertOrder(paidOrder);
          setCompletedOrder(paidOrder);
          setPendingOrder(null);
        } else if (statusUpdate.paymentStatus === 'FAILED') {
          setPaymentError(
            statusUpdate.paymentFailureReason ||
              'Payment was not received or was declined. Please retry UPI payment.'
          );
        }
      },
      () => {
        // Ignore transient listener warnings; API polling fallback stays active
      }
    );

    const pollServerStatus = async () => {
      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(pendingOrder.id)}/status`);
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !contentType.includes('application/json')) return;
        const data = await res.json();
        if (data?.paid) {
          const paidOrder: Order = {
            ...pendingOrder,
            paymentStatus: 'PAID',
            orderStatus:
              typeof data.orderStatus === 'string'
                ? (data.orderStatus as Order['orderStatus'])
                : 'CONFIRMED',
            gatewayTransactionId:
              typeof data.gatewayTransactionId === 'string' && data.gatewayTransactionId
                ? data.gatewayTransactionId
                : pendingOrder.gatewayTransactionId,
            trackingNumber:
              typeof data.trackingNumber === 'string' && data.trackingNumber
                ? data.trackingNumber
                : pendingOrder.trackingNumber,
            paymentVerifiedAt: new Date().toISOString(),
            paymentFailureReason: undefined,
          };
          upsertOrder(paidOrder);
          setCompletedOrder(paidOrder);
          setPendingOrder(null);
        } else if (data?.paymentStatus === 'FAILED') {
          setPaymentError(
            data.paymentFailureReason || 'Payment was not received or was declined. Please retry UPI payment.'
          );
        }
      } catch {
        // ignore transient network poll error
      }
    };

    const interval = setInterval(pollServerStatus, 2000);
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void pollServerStatus();
      }
    };
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      unsubFirestore();
      clearInterval(interval);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [isCheckoutOpen, checkoutStep, pendingOrder, completedOrder, orders, upsertOrder]);

  // Background retry: if the initial Firestore create timed out or hit a transient network hiccup,
  // keep retrying cleanly while customer is on Step 2 so the order always reaches Firebase Cloud.
  useEffect(() => {
    if (!isCheckoutOpen || checkoutStep !== 2 || !pendingOrder?.id || completedOrder) return;
    if (fsCreatedOrderIdsRef.current.has(pendingOrder.id)) return;
    let cancelled = false;
    let attempt = 0;
    const retrySave = async () => {
      while (!cancelled && attempt < 3 && !fsCreatedOrderIdsRef.current.has(pendingOrder.id)) {
        attempt += 1;
        await new Promise(resolve => setTimeout(resolve, attempt * 2500));
        if (cancelled || fsCreatedOrderIdsRef.current.has(pendingOrder.id)) return;
        try {
          await fsCreatePendingOrder(pendingOrder);
          fsCreatedOrderIdsRef.current.add(pendingOrder.id);
          return;
        } catch (err) {
          console.warn(`Firestore pending order retry #${attempt} notice:`, err);
        }
      }
    };
    void retrySave();
    return () => {
      cancelled = true;
    };
  }, [isCheckoutOpen, checkoutStep, pendingOrder, completedOrder]);

  const handlePincodeChange = (val: string) => {
    const clean = val.replace(/\D/g, '').slice(0, 6);
    setPincode(clean);
    if (addressError) setAddressError(null);
  };

  const getCustomerPhoneDigits = (rawPhone: string) => {
    const digits = rawPhone.replace(/\D/g, '');
    return digits.length > 10 ? digits.slice(-10) : digits;
  };

  // STEP 1 VALIDATION & LOGGING PENDING UPI ORDER BEFORE SHOWING SCANNER
  const handleProceedToPayment = async () => {
    setAddressError(null);
    setPaymentError(null);

    const cleanName = recipientName.trim();
    const cleanPhone = phone.replace(/\D/g, '');
    const cleanAddress = streetAddress.trim();
    const cleanPincode = pincode.trim();
    const cleanCity = city.trim();
    const cleanState = state.trim();

    if (!cleanName || cleanName.length < 2) {
      setAddressError('Please enter the recipient full name.');
      return;
    }

    if (!cleanPhone || cleanPhone.length < 10) {
      setAddressError('Please enter a valid 10-digit mobile number for WhatsApp updates.');
      return;
    }

    if (!cleanAddress || cleanAddress.length < 5) {
      setAddressError('Please enter your complete street address (Flat/House No., Building, Area).');
      return;
    }

    if (!cleanPincode || cleanPincode.length !== 6) {
      setAddressError('Please enter a valid 6-digit Indian postal pincode.');
      return;
    }

    if (!cleanCity || cleanCity.length < 2) {
      setAddressError('Please enter your city (at least 2 characters).');
      return;
    }

    if (!cleanState || cleanState.length < 2) {
      setAddressError('Please enter your state (at least 2 characters).');
      return;
    }

    if (items.length === 0 || grandTotal <= 0) {
      setAddressError('Your cart is empty. Please add products before continuing.');
      return;
    }

    setIsCreatingOrder(true);
    const cleanCustomerDigits = getCustomerPhoneDigits(phone);
    const customerFormattedPhone = `+91 ${cleanCustomerDigits}`;
    const addressPayload = {
      recipientName: cleanName,
      phoneNumber: customerFormattedPhone,
      streetAddress: cleanAddress,
      city: cleanCity,
      state: cleanState,
      pincode: cleanPincode
    };

    const buildClientFallbackOrder = (): Order => ({
      id: `HR-2026-${Math.floor(100000 + Math.random() * 900000)}`,
      createdAt: new Date().toISOString(),
      customerPhone: customerFormattedPhone,
      deliveryAddress: addressPayload,
      items: [...items],
      subtotal,
      discount: 0,
      shipping: shippingFee,
      codFee: 0,
      total: grandTotal,
      paymentMethod: 'UPI_QR',
      paymentStatus: 'PENDING',
      orderStatus: 'PENDING_CONFIRMATION',
      payerUpi: activeUpiId,
      trackingNumber: `DELHIVERY-AWB-${Math.floor(100000000 + Math.random() * 900000000)}`,
    });

    const shouldCreateFreshOrder =
      !pendingOrder ||
      pendingOrder.total !== grandTotal ||
      pendingOrder.paymentStatus === 'FAILED' ||
      pendingOrder.paymentStatus === 'PAID';

    try {
      let createdOrder: Order | null = null;
      let serverExplicitError: string | null = null;

      try {
        const res = await fetch('/api/orders/upi-create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deliveryAddress: addressPayload,
            items,
            subtotal,
            discount: 0,
            shipping: shippingFee,
            total: grandTotal,
            existingOrderId: shouldCreateFreshOrder ? undefined : pendingOrder?.id
          })
        });
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const data = await res.json();
          if (res.ok && data?.order) {
            createdOrder = data.order as Order;
          } else if (res.status >= 400 && res.status < 500 && res.status !== 404 && data?.error) {
            serverExplicitError = data.error;
          }
        }
      } catch {
        // Static Vercel / serverless fallback below
      }

      if (serverExplicitError) {
        setAddressError(serverExplicitError);
        setIsCreatingOrder(false);
        return;
      }

      if (!createdOrder) {
        createdOrder = buildClientFallbackOrder();
      }

      if (!fsCreatedOrderIdsRef.current.has(createdOrder.id)) {
        const orderToCreate = createdOrder;
        const fsCreatePromise = fsCreatePendingOrder(orderToCreate)
          .then(() => {
            fsCreatedOrderIdsRef.current.add(orderToCreate.id);
          })
          .catch(async err => {
            fsCreatedOrderIdsRef.current.delete(orderToCreate.id);
            console.warn('Firestore pending order create notice:', err);
            const rawErr = err instanceof Error ? err.message : String(err || '');
            // If an order ID unexpectedly collided with an existing Firestore document, retry once with a guaranteed-fresh ID
            if (rawErr.toLowerCase().includes('permission') || rawErr.toLowerCase().includes('already')) {
              const freshId = `HR-2026-${Math.floor(100000 + Math.random() * 900000)}`;
              const retryOrder: Order = { ...orderToCreate, id: freshId };
              try {
                await fsCreatePendingOrder(retryOrder);
                fsCreatedOrderIdsRef.current.add(freshId);
                createdOrder = retryOrder;
                upsertOrder(retryOrder);
                setPendingOrder(retryOrder);
              } catch (retryErr) {
                console.warn('Firestore retry with fresh ID notice:', retryErr);
              }
            }
          });

        await Promise.race([
          fsCreatePromise,
          new Promise<void>(resolve => setTimeout(resolve, 4000))
        ]);
      }

      setUpiNotice(null);
      upsertOrder(createdOrder);
      setPendingOrder(createdOrder);
      setCheckoutStep(2);
    } catch {
      setAddressError('Could not open UPI payment scanner. Please try again.');
    } finally {
      setIsCreatingOrder(false);
    }
  };

  const markPaymentInitiated = async (method: 'UPI_QR' | 'UPI' = 'UPI_QR') => {
    if (!pendingOrder) return;
    const updatedOrder: Order = {
      ...pendingOrder,
      paymentMethod: method,
      paymentInitiated: true,
    };
    setPendingOrder(updatedOrder);
    upsertOrder(updatedOrder);

    if (!fsCreatedOrderIdsRef.current.has(updatedOrder.id)) {
      fsCreatePendingOrder(updatedOrder)
        .then(() => {
          fsCreatedOrderIdsRef.current.add(updatedOrder.id);
        })
        .catch(err => {
          console.warn('Firestore retry pending order notice:', err);
        });
    }

    try {
      await fetch(`/api/orders/${encodeURIComponent(pendingOrder.id)}/payment-initiated`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentMethod: method, order: updatedOrder }),
      });
    } catch {
      // ignore transient network error
    }
  };

  const handleDownloadQrCard = () => {
    if (!standardQrUrl) return;
    void markPaymentInitiated('UPI_QR');

    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 720;
      canvas.height = 880;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.drawImage(img, 80, 40, 560, 560);

      ctx.textAlign = 'center';
      ctx.fillStyle = '#121110';
      ctx.font = 'bold 28px sans-serif';
      ctx.fillText(activeUpiName, canvas.width / 2, 650);

      ctx.fillStyle = '#4B5563';
      ctx.font = '24px monospace';
      ctx.fillText(activeUpiId, canvas.width / 2, 695);

      ctx.fillStyle = '#047857';
      ctx.font = 'bold 34px sans-serif';
      ctx.fillText(`Pay Amount: ₹${grandTotal}`, canvas.width / 2, 760);

      ctx.fillStyle = '#6B7280';
      ctx.font = '20px sans-serif';
      ctx.fillText('HAIROLOGY · Scan in GPay, PhonePe, Paytm or BHIM', canvas.width / 2, 820);

      const link = document.createElement('a');
      link.href = canvas.toDataURL('image/png');
      link.download = `hairology-upi-qr-${pendingOrder?.id || grandTotal}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      setUpiNotice(
        `Clean QR saved! Open Google Pay, PhonePe, or Paytm -> Scan from Gallery, then pay ₹${grandTotal}.`
      );
    };
    img.src = standardQrUrl;
  };

  const handleUpiAppClick = (e: React.MouseEvent<HTMLAnchorElement>, appName: string) => {
    void markPaymentInitiated('UPI');
    navigator.clipboard?.writeText(activeUpiId).catch(() => {});

    if (!isMobileDevice) {
      e.preventDefault();
      setCopiedUpi(true);
      setTimeout(() => setCopiedUpi(false), 3000);
      setUpiNotice(
        isMerchantAutoFill
          ? `Scan the QR code above with ${appName} on your phone — ₹${grandTotal} fills in automatically.`
          : `Scan the QR code above with ${appName} on your phone and enter ₹${grandTotal}.`
      );
      qrSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    setUpiNotice(
      isMerchantAutoFill
        ? `Opening ${appName} with ₹${grandTotal} auto-filled for ${activeUpiName}.`
        : `Opening ${appName} — enter ₹${grandTotal} to pay ${activeUpiName} (${activeUpiId}).`
    );
  };

  const buildCustomerThankYouReceipt = (order: Order) => {
    const itemsList = order.items
      .map(it => `• ${it.quantity}x ${it.productName} (${it.variantLabel}) - ₹${it.price * it.quantity}`)
      .join('\n');

    return `✨ THANK YOU FOR YOUR HAIROLOGY ORDER! ✨\n\nDear ${order.deliveryAddress.recipientName},\nThank you for shopping with HAIROLOGY Haute-Beauté Haircare! Your UPI payment of ₹${order.total} has been confirmed.\n\n📦 ORDER SUMMARY:\n• Order ID: #${order.id}\n• Amount Paid: ₹${order.total} (PAID)\n• Date: ${new Date(order.createdAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })}\n\n🛍️ ITEMS ORDERED:\n${itemsList}\n\n📍 DELIVERY ADDRESS:\n${order.deliveryAddress.recipientName}\n${order.deliveryAddress.streetAddress}, ${order.deliveryAddress.city} - ${order.deliveryAddress.pincode} (${order.deliveryAddress.state})\nMobile: ${order.customerPhone}\n\n🚚 DISPATCH & TRACKING:\n• Courier Partner: Delhivery Express\n• AWB Tracking: ${order.trackingNumber}\n• Delivery Window: 2-4 business days across India\n\nHairology team personally packing your order.\n\nThank you for choosing Hairology! 🌿`;
  };

  const handleModalClose = () => {
    setCheckoutStep(1);
    setCompletedOrder(null);
    setPendingOrder(null);
    setAddressError(null);
    setPaymentError(null);
    setUpiNotice(null);
    setUsingBackupUpi(false);
    setIsCreatingOrder(false);
    closeCheckout();
  };

  if (!isCheckoutOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-[#121110]/75 backdrop-blur-md flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-[#FDFBF7] rounded-3xl border border-[#C5A880]/30 max-w-xl w-full my-auto shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">

        {/* ================= HEADER ================= */}
        <div className="p-4 sm:p-5 bg-[#121110] text-[#FDFBF7] border-b border-[#C5A880]/30 flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <img
                src={USER_LOGO_IMAGE}
                alt="HAIROLOGY Logo"
                className="h-7 sm:h-8 w-auto object-contain bg-[#121110] p-1 rounded-lg border border-[#C5A880]/40 shadow-sm"
              />
              <span className="text-[10px] tracking-widest uppercase bg-[#C5A880] text-[#121110] px-2 py-0.5 rounded font-bold font-sans">
                DIRECT UPI CHECKOUT
              </span>
            </div>
            <div className="text-[11px] text-[#C5A880] flex items-center gap-1 mt-0.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#C5A880]" />
              <span>Official Hairology Storefront • Instant UPI Scanner</span>
            </div>
          </div>

          <button
            onClick={handleModalClose}
            className="p-1.5 text-[#E8DFD1]/80 hover:text-white transition-colors cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* ================= STEPPER PROGRESS BAR ================= */}
        {!completedOrder && (
          <div className="bg-[#F4EFEB] px-4 sm:px-6 py-3 border-b border-[#E8DFD1] flex items-center justify-between text-xs font-semibold">
            <div
              onClick={() => {
                if (checkoutStep === 2 && !isCreatingOrder) setCheckoutStep(1);
              }}
              className={`flex items-center gap-2 cursor-pointer transition-all ${
                checkoutStep === 1
                  ? 'text-[#121110] font-bold'
                  : 'text-emerald-700 hover:text-emerald-900'
              }`}
            >
              <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-mono font-bold ${
                checkoutStep === 1
                  ? 'bg-[#121110] text-[#C5A880]'
                  : 'bg-emerald-600 text-white'
              }`}>
                {checkoutStep === 2 ? <Check className="w-3.5 h-3.5 stroke-[3]" /> : '1'}
              </span>
              <span>1. Delivery Address</span>
            </div>

            <div className={`h-[1px] flex-1 mx-3 sm:mx-4 ${
              checkoutStep === 2 ? 'bg-emerald-600' : 'bg-[#D1C7B7]'
            }`} />

            <div className={`flex items-center gap-2 ${
              checkoutStep === 2
                ? 'text-[#121110] font-bold'
                : 'text-[#8A7463]/70 select-none'
            }`}>
              <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-mono font-bold ${
                checkoutStep === 2
                  ? 'bg-[#121110] text-[#C5A880]'
                  : 'bg-[#E5DFD5] text-[#8A7463] border border-[#D1C7B7]'
              }`}>
                {checkoutStep === 1 ? <Lock className="w-3 h-3 text-[#8A7463]" /> : '2'}
              </span>
              <span>2. UPI Payment</span>
            </div>
          </div>
        )}

        {/* ================= BODY ================= */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">

          {completedOrder ? (
            /* ================= ORDER SUCCESS STATE (ONLY AFTER PAYMENT IS VERIFIED PAID) ================= */
            <div className="py-4 text-center space-y-4 animate-in fade-in zoom-in duration-300">

              <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto shadow-inner">
                <CheckCircle2 className="w-9 h-9 stroke-[2.5]" />
              </div>

              <div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-mono font-bold uppercase tracking-wider mb-2">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  PAYMENT CONFIRMED BY HAIROLOGY
                </span>
                <h3 className="font-serif text-2xl sm:text-3xl font-bold text-[#121110] mt-1">
                  Thank You, Your Order is Confirmed!
                </h3>
                <p className="text-xs text-[#6B7280] mt-1 font-mono">
                  Order ID: <strong className="text-[#121110]">#{completedOrder.id}</strong> • AWB Tracking: <strong className="text-[#C5A880]">{completedOrder.trackingNumber}</strong>
                </p>
                <p className="text-xs font-semibold text-emerald-800 mt-1.5">
                  Hairology team personally packing your order.
                </p>
              </div>

              {/* WHATSAPP RECEIPT DIRECTLY TO CUSTOMER'S NUMBER */}
              <div className="p-4 bg-[#F0FDF4] rounded-2xl border-2 border-[#86EFAC] text-center space-y-3 shadow-md">
                <div className="flex items-center justify-center gap-2 text-emerald-800 font-bold text-xs uppercase tracking-wider">
                  <Send className="w-4 h-4 text-emerald-600" />
                  <span>Thank You Message & Details Ready for {completedOrder.customerPhone}</span>
                </div>

                <p className="text-xs text-[#166534] leading-relaxed max-w-md mx-auto">
                  Tap below to receive your official Hairology Thank You message, item summary, and Delhivery tracking on WhatsApp.
                </p>

                <a
                  href={`https://wa.me/91${getCustomerPhoneDigits(completedOrder.customerPhone)}?text=${encodeURIComponent(
                    buildCustomerThankYouReceipt(completedOrder)
                  )}`}
                  target="_blank"
                  rel="noreferrer"
                  className="w-full py-3.5 bg-[#25D366] hover:bg-[#1EBE5D] text-white font-bold text-xs uppercase tracking-wider rounded-xl transition-all shadow-md flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Share2 className="w-4 h-4" />
                  <span>Send Thank You Message on WhatsApp ({completedOrder.customerPhone})</span>
                </a>
              </div>

              {/* Order summary receipt */}
              <div className="bg-white p-5 rounded-2xl border border-[#E8DFD1] text-left text-xs space-y-3.5 shadow-sm">
                <div className="flex justify-between items-center pb-2.5 border-b border-[#E8DFD1]">
                  <span className="font-bold text-[#121110]">Confirmed Paid Amount:</span>
                  <span className="font-serif text-lg font-bold text-emerald-700 tabular-nums">
                    ₹{completedOrder.total} (PAID)
                  </span>
                </div>

                <div>
                  <span className="font-bold text-[#121110] block mb-1">Delivering to:</span>
                  <div className="text-[#3D3A37] leading-relaxed">
                    <strong>{completedOrder.deliveryAddress.recipientName}</strong>
                    <br />
                    {completedOrder.deliveryAddress.streetAddress}, {completedOrder.deliveryAddress.city} - {completedOrder.deliveryAddress.pincode}
                  </div>
                  <div className="text-[#8A7463] mt-1">Mobile: {completedOrder.customerPhone}</div>
                </div>

                <div className="pt-2.5 border-t border-[#E8DFD1]">
                  <span className="font-bold text-[#121110] block mb-1.5">Items Ordered:</span>
                  <div className="space-y-1.5">
                    {completedOrder.items.map(it => (
                      <div key={`${it.productId}-${it.variantId}`} className="flex justify-between text-[#3D3A37]">
                        <span>{it.quantity}x {it.productName} ({it.variantLabel})</span>
                        <span className="font-mono font-medium">₹{it.price * it.quantity}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <button
                onClick={handleModalClose}
                className="w-full py-3.5 bg-[#121110] hover:bg-[#2A2724] text-[#C5A880] text-xs font-bold uppercase tracking-wider rounded-xl transition-all shadow cursor-pointer"
              >
                Continue Shopping
              </button>
            </div>
          ) : checkoutStep === 1 ? (
            /* ================= STEP 1: DELIVERY ADDRESS (MANDATORY GATEWAY) ================= */
            <div className="space-y-4">
              <div className="flex items-center justify-between pb-1 border-b border-[#E8DFD1]">
                <div>
                  <h4 className="text-sm font-serif font-bold text-[#121110]">
                    Where should we deliver your order?
                  </h4>
                  <p className="text-[11px] text-[#8A7463]">
                    Complete your delivery address first. UPI scanner unlocks after address validation.
                  </p>
                </div>
                <span className="text-[11px] text-emerald-800 font-semibold flex items-center gap-1 bg-emerald-50 px-2 py-1 rounded-full border border-emerald-200 shrink-0">
                  <Check className="w-3 h-3 text-emerald-600" />
                  Free Shipping
                </span>
              </div>

              {addressError && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-center gap-2 font-medium">
                  <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
                  <span>{addressError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="text-[11px] font-semibold text-[#121110] block mb-1">
                    Recipient Full Name *
                  </label>
                  <input
                    type="text"
                    value={recipientName}
                    onChange={e => {
                      setRecipientName(e.target.value);
                      if (addressError) setAddressError(null);
                    }}
                    placeholder="Enter your full name"
                    className="w-full text-xs px-3.5 py-2.5 bg-white border border-[#E8DFD1] rounded-xl outline-none focus:border-[#121110] focus:ring-1 focus:ring-[#121110]"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-semibold text-[#121110] block mb-1">
                    Mobile Number (WhatsApp Updates) *
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono font-bold text-[#8A7463]">
                      +91
                    </span>
                    <input
                      type="tel"
                      maxLength={16}
                      value={phone.replace(/^\+91\s*/, '')}
                      onChange={e => {
                        const rawDigits = e.target.value.replace(/\D/g, '');
                        const digits =
                          rawDigits.length > 10 && (rawDigits.startsWith('91') || rawDigits.startsWith('0'))
                            ? rawDigits.slice(-10)
                            : rawDigits.slice(0, 10);
                        setPhone(digits);
                        if (addressError) setAddressError(null);
                      }}
                      placeholder="10-digit mobile number"
                      className="w-full text-xs pl-11 pr-3.5 py-2.5 bg-white border border-[#E8DFD1] rounded-xl outline-none focus:border-[#121110] focus:ring-1 focus:ring-[#121110] font-mono font-medium"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-semibold text-[#121110] block mb-1">
                  Flat / House No. / Street Address / Landmark *
                </label>
                <input
                  type="text"
                  value={streetAddress}
                  onChange={e => {
                    setStreetAddress(e.target.value);
                    if (addressError) setAddressError(null);
                  }}
                  placeholder="e.g. Flat 402, Green Valley Apartments, 12th Main Road"
                  className="w-full text-xs px-3.5 py-2.5 bg-white border border-[#E8DFD1] rounded-xl outline-none focus:border-[#121110] focus:ring-1 focus:ring-[#121110]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-[11px] font-semibold text-[#121110] block mb-1">
                    Pincode (6 Digits) *
                  </label>
                  <input
                    type="text"
                    maxLength={10}
                    value={pincode}
                    onChange={e => handlePincodeChange(e.target.value)}
                    placeholder="e.g. 400050"
                    className="w-full text-xs px-3.5 py-2.5 bg-white border border-[#E8DFD1] rounded-xl outline-none focus:border-[#121110] focus:ring-1 focus:ring-[#121110] font-mono font-bold"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-semibold text-[#121110] block mb-1">
                    City / Area *
                  </label>
                  <input
                    type="text"
                    value={city}
                    onChange={e => {
                      setCity(e.target.value);
                      if (addressError) setAddressError(null);
                    }}
                    placeholder="City or Town"
                    className="w-full text-xs px-3.5 py-2.5 bg-white border border-[#E8DFD1] rounded-xl outline-none focus:border-[#121110] focus:ring-1 focus:ring-[#121110]"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-semibold text-[#121110] block mb-1">
                    State *
                  </label>
                  <input
                    type="text"
                    value={state}
                    onChange={e => {
                      setState(e.target.value);
                      if (addressError) setAddressError(null);
                    }}
                    placeholder="State"
                    className="w-full text-xs px-3.5 py-2.5 bg-white border border-[#E8DFD1] rounded-xl outline-none focus:border-[#121110] focus:ring-1 focus:ring-[#121110]"
                  />
                </div>
              </div>

              <div className="p-3 bg-[#FAF7F2] rounded-xl border border-[#E8DFD1] flex items-center justify-between text-xs text-[#8A7463]">
                <span>Items in bag: <strong>{items.reduce((s, i) => s + i.quantity, 0)}</strong></span>
                <span className="font-serif text-sm font-bold text-[#121110]">Total Payable: ₹{grandTotal}</span>
              </div>

              <div className="pt-2">
                <button
                  type="button"
                  onClick={handleProceedToPayment}
                  disabled={isCreatingOrder}
                  className="w-full py-4 bg-[#121110] hover:bg-[#2A2724] text-[#C5A880] hover:text-white font-bold text-xs tracking-widest uppercase rounded-xl transition-all shadow-xl flex items-center justify-center gap-2 cursor-pointer border border-[#C5A880]/30 disabled:opacity-60"
                >
                  <span>{isCreatingOrder ? 'OPENING UPI SCANNER...' : 'PROCEED TO UPI PAYMENT (STEP 2)'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                <p className="text-[11px] text-[#8A7463] text-center mt-2 flex items-center justify-center gap-1">
                  <Lock className="w-3 h-3 text-[#8A7463]" />
                  <span>Address must be entered before UPI scanner can be accessed</span>
                </p>
              </div>
            </div>
          ) : (
            /* ================= STEP 2: DIRECT UPI ID AUTO-AMOUNT SCANNER ================= */
            <div className="space-y-4">

              {/* Delivery Address Summary Bar */}
              <div className="p-3.5 bg-white rounded-2xl border border-[#E8DFD1] flex items-start justify-between gap-3 shadow-sm">
                <div className="flex items-start gap-2.5">
                  <MapPin className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                  <div className="text-xs">
                    <div className="font-bold text-[#121110] flex items-center gap-2">
                      <span>{recipientName}</span>
                      <span className="text-[#8A7463] font-mono font-normal">(+91 {getCustomerPhoneDigits(phone)})</span>
                    </div>
                    <div className="text-[#4B5563] text-[11px] mt-0.5 leading-snug">
                      {streetAddress}, {city} - {pincode} ({state})
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setCheckoutStep(1)}
                  className="px-2.5 py-1 bg-[#F4EFEB] hover:bg-[#E8DFD1] text-[#121110] text-[11px] font-bold rounded-lg transition-colors cursor-pointer shrink-0 flex items-center gap-1"
                >
                  <ArrowLeft className="w-3 h-3" />
                  <span>Edit</span>
                </button>
              </div>

              {/* 1. SINGLE STANDARD UPI QR SCANNER */}
              <div ref={qrSectionRef} className="bg-white rounded-2xl border-2 border-[#121110] shadow-sm overflow-hidden p-4 sm:p-5 space-y-4">
                <div className="flex items-center justify-between border-b border-[#E8DFD1] pb-2.5 gap-2">
                  <div className="flex items-center gap-2">
                    <QrCode className="w-4 h-4 text-[#121110] shrink-0" />
                    <span className="text-xs font-bold uppercase tracking-wider text-[#121110]">
                      1. Scan UPI QR Code
                    </span>
                  </div>
                  <span className="text-[11px] font-semibold text-emerald-700 shrink-0 tabular-nums">
                    {isMerchantAutoFill ? `Auto-Fills ₹${grandTotal}` : `Pay ₹${grandTotal}`}
                  </span>
                </div>

                <div className="flex flex-col items-center text-center space-y-3">
                  <div className="bg-white rounded-2xl border border-[#D1C7B7] p-4 shadow-md flex flex-col items-center">
                    {standardQrUrl ? (
                      <img
                        src={standardQrUrl}
                        alt={`UPI QR to pay ₹${grandTotal} to ${activeUpiId}`}
                        className="w-56 h-56 sm:w-64 sm:h-64 object-contain bg-white"
                      />
                    ) : (
                      <div className="w-56 h-56 sm:w-64 sm:h-64 flex items-center justify-center text-xs text-[#8A7463] font-mono">
                        Generating UPI QR...
                      </div>
                    )}
                    <div className="mt-2 pt-2.5 border-t border-[#E8DFD1] w-full text-center space-y-0.5">
                      <div className="text-xs font-bold text-[#121110]">{activeUpiName}</div>
                      <div className="text-[11px] font-mono text-[#6B7280] select-all">{activeUpiId}</div>
                      <div className="text-xs font-bold text-emerald-700 pt-0.5 tabular-nums">
                        {isMerchantAutoFill ? `Amount: ₹${grandTotal}` : `Enter Amount: ₹${grandTotal}`}
                      </div>
                    </div>
                  </div>

                  <p className="text-xs text-[#4B5563] leading-relaxed max-w-sm">
                    {isMerchantAutoFill ? (
                      <>
                        Scan with Google Pay, PhonePe, Paytm, or BHIM — <strong>₹{grandTotal}</strong> fills automatically.
                      </>
                    ) : (
                      <>
                        Scan with Google Pay, PhonePe, Paytm, or BHIM and enter <strong>₹{grandTotal}</strong>.
                      </>
                    )}
                  </p>

                  <div className="w-full max-w-sm pt-1">
                    <button
                      type="button"
                      onClick={handleDownloadQrCard}
                      disabled={!standardQrUrl}
                      className="w-full py-2.5 px-3 bg-[#F4EFEB] hover:bg-[#E8DFD1] text-[#121110] border border-[#D1C7B7] rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition-colors disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download QR Code</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* 2. PAY DIRECTLY BY UPI ID (AVOIDS GALLERY/LINK LIMIT EXCEEDED ON SAME PHONE) */}
              <div className="bg-white rounded-2xl border border-[#E8DFD1] shadow-sm overflow-hidden p-4 sm:p-5 space-y-3.5">
                <div className="flex items-center justify-between border-b border-[#E8DFD1] pb-2.5 gap-2">
                  <div className="flex items-center gap-2">
                    <Smartphone className="w-4 h-4 text-[#121110] shrink-0" />
                    <span className="text-xs font-bold uppercase tracking-wider text-[#121110]">
                      2. Pay via UPI ID on Same Phone (₹{grandTotal})
                    </span>
                  </div>
                  <span className="text-[11px] font-semibold text-emerald-700 shrink-0">
                    Avoids Limit Errors
                  </span>
                </div>

                {/* Direct Copy UPI ID & Mobile Number Box — Recommended on Mobile */}
                <div className="p-3.5 bg-[#FAF7F2] rounded-xl border-2 border-[#C5A880]/70 space-y-2.5">
                  <div className="text-[11px] font-semibold text-[#121110] leading-snug">
                    Paying from the same phone? Copy the UPI ID below, open Google Pay / PhonePe / Paytm &rarr; <strong>Pay UPI ID</strong>, and enter <strong>₹{grandTotal}</strong>.
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <div className="min-w-0">
                      <span className="text-[#6B7280] block text-[10px] uppercase font-bold tracking-wider">
                        {usingBackupUpi ? 'Alternate UPI ID' : 'Standard UPI ID'} ({activeUpiName})
                      </span>
                      <span className="font-mono font-bold text-sm text-[#121110] truncate block select-all">
                        {activeUpiId}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(activeUpiId).catch(() => {});
                        void markPaymentInitiated('UPI');
                        setCopiedUpi(true);
                        setTimeout(() => setCopiedUpi(false), 2500);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#121110] hover:bg-[#2A2724] text-[#C5A880] rounded-lg font-mono font-bold text-xs cursor-pointer shrink-0 transition-colors shadow-sm"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>{copiedUpi ? 'Copied ✓' : 'Copy UPI ID'}</span>
                    </button>
                  </div>

                  {paymentConfig.upiMobileNumber && (
                    <div className="flex items-center justify-between gap-2 text-[11px] pt-2 border-t border-[#E8DFD1]/80">
                      <div className="min-w-0 flex items-center gap-1.5">
                        <Phone className="w-3.5 h-3.5 text-[#8A7463] shrink-0" />
                        <span className="text-[#6B7280]">UPI Mobile:</span>
                        <strong className="font-mono text-[#121110] select-all">
                          {paymentConfig.upiMobileNumber}
                        </strong>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(paymentConfig.upiMobileNumber || '').catch(() => {});
                          void markPaymentInitiated('UPI');
                          setCopiedMobile(true);
                          setTimeout(() => setCopiedMobile(false), 2500);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-[#E8DFD1] text-[#121110] border border-[#E8DFD1] rounded-lg font-mono font-semibold text-[10px] cursor-pointer shrink-0 transition-colors"
                      >
                        <Copy className="w-3 h-3" />
                        <span>{copiedMobile ? 'Copied ✓' : 'Copy Number'}</span>
                      </button>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 text-[11px] pt-2 border-t border-[#E8DFD1]/80">
                    <span className="text-[#6B7280]">
                      Payable Amount: <strong className="text-[#121110] font-mono text-xs">₹{grandTotal}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(String(grandTotal)).catch(() => {});
                        void markPaymentInitiated(usingBackupUpi ? 'UPI' : 'UPI_QR');
                        setCopiedAmount(true);
                        setTimeout(() => setCopiedAmount(false), 2500);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-[#E8DFD1] text-[#121110] border border-[#E8DFD1] rounded-lg font-mono font-semibold text-[10px] cursor-pointer shrink-0 transition-colors"
                    >
                      <Copy className="w-3 h-3" />
                      <span>{copiedAmount ? 'Copied ✓' : `Copy ₹${grandTotal}`}</span>
                    </button>
                  </div>
                </div>

                {/* Direct App Link Buttons only shown when Merchant/Business Auto-Fill VPA is active */}
                {isMerchantAutoFill && (
                  <div className="space-y-2 pt-1">
                    <div className="text-[11px] font-medium text-[#6B7280]">
                      Or open your UPI app directly:
                    </div>
                    <a
                      href={upiDeepLink}
                      target="_top"
                      onClick={e => handleUpiAppClick(e, 'your UPI app')}
                      className="w-full py-3 px-4 bg-[#121110] hover:bg-[#2A2724] text-[#C5A880] hover:text-white rounded-xl text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 transition-all shadow cursor-pointer tabular-nums"
                    >
                      <Smartphone className="w-4 h-4" />
                      <span>Open UPI App (₹{grandTotal})</span>
                      <ArrowRight className="w-4 h-4" />
                    </a>

                    <div className="grid grid-cols-3 gap-2">
                      <a
                        href={gpayDeepLink}
                        target="_top"
                        onClick={e => handleUpiAppClick(e, 'Google Pay')}
                        className="py-2.5 px-2 bg-[#F4EFEB] hover:bg-[#E8DFD1] text-[#121110] rounded-xl text-[11px] font-bold flex items-center justify-center transition-colors border border-[#E8DFD1] whitespace-nowrap"
                      >
                        Google Pay
                      </a>
                      <a
                        href={phonepeDeepLink}
                        target="_top"
                        onClick={e => handleUpiAppClick(e, 'PhonePe')}
                        className="py-2.5 px-2 bg-[#F4EFEB] hover:bg-[#E8DFD1] text-[#121110] rounded-xl text-[11px] font-bold flex items-center justify-center transition-colors border border-[#E8DFD1] whitespace-nowrap"
                      >
                        PhonePe
                      </a>
                      <a
                        href={paytmDeepLink}
                        target="_top"
                        onClick={e => handleUpiAppClick(e, 'Paytm / BHIM')}
                        className="py-2.5 px-2 bg-[#F4EFEB] hover:bg-[#E8DFD1] text-[#121110] rounded-xl text-[11px] font-bold flex items-center justify-center transition-colors border border-[#E8DFD1] whitespace-nowrap"
                      >
                        Paytm / BHIM
                      </a>
                    </div>
                  </div>
                )}

                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900 leading-relaxed">
                  <strong>Avoid &ldquo;Limit Exceeded&rdquo;:</strong> Do not upload QR screenshots from Phone Gallery on personal UPI IDs. Instead, scan from a camera or tap <strong>Copy UPI ID</strong> above and pay <strong>₹{grandTotal}</strong> directly inside GPay, PhonePe, or Paytm.
                </div>

                {hasBackupUpi && (
                  <button
                    type="button"
                    onClick={() => {
                      setUsingBackupUpi(prev => !prev);
                      setUpiNotice(null);
                    }}
                    className="w-full py-2 px-3 bg-[#F4EFEB] hover:bg-[#E8DFD1] text-[#121110] border border-[#E8DFD1] rounded-xl text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>
                      {usingBackupUpi
                        ? `Switch back to Primary UPI (${paymentConfig.upiId})`
                        : `Use Alternate UPI (${paymentConfig.backupUpiId})`}
                    </span>
                  </button>
                )}

                {upiNotice && (
                  <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-[11px] text-emerald-900 leading-relaxed">
                    {upiNotice}
                  </div>
                )}
              </div>

              {/* Awaiting Founder Confirmation Notice (No self-claim or auto-confirm) */}
              {paymentError ? (
                <div className="p-3.5 bg-red-50 border border-red-200 text-red-700 text-xs rounded-2xl flex items-start gap-2.5 font-medium">
                  <XCircle className="w-4 h-4 shrink-0 text-red-600 mt-0.5" />
                  <span>{paymentError}</span>
                </div>
              ) : (
                <div className="p-4 bg-[#121110] text-[#FDFBF7] rounded-2xl border border-[#C5A880]/40 flex items-start gap-3">
                  <Clock className="w-5 h-5 text-[#C5A880] shrink-0 mt-0.5" />
                  <div className="text-xs space-y-1 flex-1">
                    <div className="font-bold text-[#C5A880]">
                      Order #{pendingOrder?.id} — Pay ₹{grandTotal} via UPI &amp; Await Confirmation
                    </div>
                    <p className="text-[11px] text-[#E8DFD1]/85 leading-relaxed">
                      Scan the UPI QR code or pay <strong>₹{grandTotal}</strong> directly to <strong>{activeUpiId}</strong> in your UPI app. This screen updates automatically once Hairology verifies payment receipt.
                    </p>
                  </div>
                </div>
              )}

            </div>
          )}

        </div>

        {/* ================= FOOTER ================= */}
        {!completedOrder && checkoutStep === 2 && (
          <div className="p-4 sm:p-5 bg-white border-t border-[#E8DFD1] flex items-center justify-between text-xs text-[#8A7463]">
            <span>
              Order <strong>#{pendingOrder?.id}</strong> • {items.reduce((s, i) => s + i.quantity, 0)} items
            </span>
            <span className="text-[#121110] font-bold text-sm tabular-nums">Payable: ₹{grandTotal}</span>
          </div>
        )}

      </div>
    </div>
  );
};
