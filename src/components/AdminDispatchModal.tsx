import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Database,
  ShieldCheck,
  Bell,
  Package,
  Truck,
  CheckCircle2,
  Clock,
  Send,
  Lock,
  Key,
  LogOut,
  Eye,
  EyeOff,
  ShieldAlert,
  Sparkles,
  Mail,
  ArrowRight,
  ArrowLeft,
  TrendingUp,
  AlertTriangle,
  XCircle,
  RefreshCw,
  BarChart3,
  Phone,
  User,
  Trash2,
  Plus,
  QrCode,
  Check,
  Cloud,
  CloudOff,
  Copy,
  ExternalLink
} from 'lucide-react';
import { useCart } from '../context/CartContext';
import { ADMIN_PHONE, PRODUCTS, USER_UPI_ID } from '../data/products';
import { Order, isFromAwaitingPersistEpoch } from '../types';
import { auth, isAuthorizedFounderUser } from '../firebase';
import { fsGetPaymentConfig, fsSavePaymentConfig } from '../services/firestoreOrders';

const WHATSAPP_SENT_STORAGE_KEY = 'hairology_whatsapp_prompt_done_v1';
const LEGACY_CREDENTIAL_STORAGE_KEYS = [
  'hairology_founder_access_code_v1',
  'hairology_admin_auth_v2',
  'hairology_founder_creds_v1',
];

function scrubLegacyCredentialStorage(): void {
  for (const key of LEGACY_CREDENTIAL_STORAGE_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore
    }
    try {
      sessionStorage.removeItem(key);
    } catch {
      // ignore
    }
  }
}

function readWhatsappPromptDoneIds(): string[] {
  try {
    const raw = localStorage.getItem(WHATSAPP_SENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function getTodayDateInputValue(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

async function tryParseJson(res: Response): Promise<Record<string, unknown> | null> {
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) return null;
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

type OrderFilterType =
  | 'ALL'
  | 'PAID'
  | 'PENDING'
  | 'FAILED'
  | 'CONFIRMED'
  | 'DISPATCHED'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED';

export const AdminDispatchModal: React.FC = () => {
  const {
    isAdminOpen,
    closeAdmin,
    orders,
    analytics,
    setOrdersAndAnalytics,
    fetchFounderOrders,
    updateOrderStatus,
    founderVerifyUpiPayment,
    founderMarkPaymentFailed,
    founderCreateManualOrder,
    founderDeleteOrder,
    founderDeleteUnpaidOrder,
    founderClearUnpaidOrders,
    isFirebaseConnected,
    isFirebaseUserVerified,
    firebaseUserEmail,
    firebaseSyncError,
    unauthorizedDomainHost,
    firebaseAuthSettingsUrl,
    checkFirebaseDomainStatus,
    connectAndRetrieveFromFirebase,
    disconnectFirebase,
    setFounderUnlocked
  } = useCart();

  // Two-Step Authentication Gate State (Verified Google Account -> Manual Private Access Code)
  // Credentials stay strictly in React memory (never persisted in localStorage or sessionStorage)
  const [savedCreds, setSavedCreds] = useState<{ email: string; token: string } | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [authStep, setAuthStep] = useState<'email' | 'code' | 'setup'>('email');
  const isAuthenticatedRef = useRef<boolean>(false);
  const isAdminOpenRef = useRef<boolean>(false);
  const authStepRef = useRef<'email' | 'code' | 'setup'>('email');
  isAuthenticatedRef.current = isAuthenticated;
  isAdminOpenRef.current = isAdminOpen;
  authStepRef.current = authStep;
  const [envCodeConfigured, setEnvCodeConfigured] = useState<boolean>(false);
  const [emailInput, setEmailInput] = useState('');
  const [verifiedEmail, setVerifiedEmail] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState('');
  const [setupCodeInput, setSetupCodeInput] = useState('');
  const [confirmSetupCodeInput, setConfirmSetupCodeInput] = useState('');
  const [showCode, setShowCode] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [isAuthenticating, setIsAuthenticating] = useState(false);

  const [showChangeCode, setShowChangeCode] = useState(false);
  const [newCode, setNewCode] = useState('');
  const [codeChangeMsg, setCodeChangeMsg] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<'orders' | 'products' | 'webhooks' | 'schema'>('orders');
  const [statusFilter, setStatusFilter] = useState<OrderFilterType>('PAID');
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [orderSearchQuery, setOrderSearchQuery] = useState('');
  const [whatsappToast, setWhatsappToast] = useState<string | null>(null);
  const [isLoadingOrders, setIsLoadingOrders] = useState(false);
  const [apiLoadError, setApiLoadError] = useState<string | null>(null);
  const [isVerifyingUtr, setIsVerifyingUtr] = useState(false);
  const [isMarkingFailed, setIsMarkingFailed] = useState(false);
  const [isDeletingUnpaid, setIsDeletingUnpaid] = useState(false);
  const [isDeletingOrder, setIsDeletingOrder] = useState(false);
  const [confirmDeleteOrderId, setConfirmDeleteOrderId] = useState<string | null>(null);
  const [confirmDismissOrderId, setConfirmDismissOrderId] = useState<string | null>(null);
  const [isClearingUnpaid, setIsClearingUnpaid] = useState(false);
  const [isConnectingFirebase, setIsConnectingFirebase] = useState(false);
  const [firebaseStatusMsg, setFirebaseStatusMsg] = useState<string | null>(null);
  const [copiedDomainHost, setCopiedDomainHost] = useState<string | null>(null);
  const [isCheckingDomain, setIsCheckingDomain] = useState(false);
  const [justVerifiedOrderId, setJustVerifiedOrderId] = useState<string | null>(null);
  const [whatsappPromptDoneIds, setWhatsappPromptDoneIds] = useState<string[]>(() =>
    readWhatsappPromptDoneIds()
  );
  const [showAddOrderForm, setShowAddOrderForm] = useState(false);
  const [manualName, setManualName] = useState('');
  const [manualPhone, setManualPhone] = useState('');
  const [manualAddress, setManualAddress] = useState('');
  const [manualCity, setManualCity] = useState('');
  const [manualState, setManualState] = useState('');
  const [manualPincode, setManualPincode] = useState('');
  const [manualProductId, setManualProductId] = useState(PRODUCTS[0]?.id || 'the-trio');
  const [manualAmount, setManualAmount] = useState(String(PRODUCTS[0]?.variants[0]?.price || 1299));
  const [manualOrderDate, setManualOrderDate] = useState<string>(() => getTodayDateInputValue());
  const [isSavingManual, setIsSavingManual] = useState(false);
  const [manualFormError, setManualFormError] = useState<string | null>(null);

  // UPI ID & Scanner Config (Tab 3)
  const [cfgUpiId, setCfgUpiId] = useState(USER_UPI_ID);
  const [cfgUpiName, setCfgUpiName] = useState('Ssanchi Agarwal');
  const [cfgBackupUpiId, setCfgBackupUpiId] = useState('');
  const [cfgBackupUpiName, setCfgBackupUpiName] = useState('');
  const [cfgUpiMobileNumber, setCfgUpiMobileNumber] = useState('');
  const [cfgQrMode, setCfgQrMode] = useState<'standard' | 'auto_amount'>('standard');
  const [isSavingUpiConfig, setIsSavingUpiConfig] = useState(false);
  const [upiConfigMsg, setUpiConfigMsg] = useState<string | null>(null);
  const [upiConfigError, setUpiConfigError] = useState<string | null>(null);

  const markWhatsappPromptDone = (orderId: string) => {
    setWhatsappPromptDoneIds(prev => {
      if (prev.includes(orderId)) return prev;
      const next = [...prev, orderId];
      try {
        localStorage.setItem(WHATSAPP_SENT_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
    setJustVerifiedOrderId(prev => (prev === orderId ? null : prev));
  };

  const handleSelectOrder = (orderId: string) => {
    if (justVerifiedOrderId && justVerifiedOrderId !== orderId) {
      markWhatsappPromptDone(justVerifiedOrderId);
    }
    setConfirmDeleteOrderId(null);
    setConfirmDismissOrderId(null);
    setSelectedOrderId(orderId);
  };

  const consecutiveUnauthorizedRef = useRef<number>(0);

  // Fetch live server orders whenever authenticated panel opens, on tab focus, and auto-refresh every 10 seconds
  useEffect(() => {
    if (!isAdminOpen || !isAuthenticated || !savedCreds) return;
    consecutiveUnauthorizedRef.current = 0;

    const handleSyncResult = (res: { ok: boolean; error?: string; unauthorized?: boolean; revoked?: boolean }) => {
      if (res.unauthorized) {
        consecutiveUnauthorizedRef.current += 1;
        // Immediately enforce server-side session revocation; otherwise require 2 consecutive 401/403s for transient resilience
        if (!res.revoked && consecutiveUnauthorizedRef.current < 2) {
          setApiLoadError('Re-verifying secure session...');
          return;
        }
        if (res.revoked) {
          void disconnectFirebase();
        }
        setFounderUnlocked(false);
        setSavedCreds(null);
        setIsAuthenticated(false);
        setCodeInput('');
        if (res.revoked) {
          setVerifiedEmail('');
          setAuthStep('email');
          setEmailError(res.error || 'All sessions have been logged out. Please sign in again.');
        } else if (savedCreds.email) {
          setVerifiedEmail(savedCreds.email);
          setAuthStep('code');
          setCodeError(res.error || 'Session expired — please re-enter your private code.');
        } else {
          setAuthStep('email');
          setEmailError(res.error || 'Session expired. Please sign in again.');
        }
        return;
      }
      if (res.ok) {
        consecutiveUnauthorizedRef.current = 0;
      }
      setApiLoadError(res.ok ? null : res.error || 'Could not load orders.');
    };

    setIsLoadingOrders(true);
    fetchFounderOrders(savedCreds, true)
      .then(handleSyncResult)
      .finally(() => {
        setIsLoadingOrders(false);
      });

    const syncNow = () => {
      void fetchFounderOrders(savedCreds).then(handleSyncResult);
    };

    const interval = setInterval(syncNow, 10000);
    const handleVisibility = () => {
      if (!document.hidden) syncNow();
    };
    window.addEventListener('focus', syncNow);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', syncNow);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isAdminOpen, isAuthenticated, savedCreds, fetchFounderOrders]);

  // Inform CartContext whether Founder Panel is actively unlocked so Cloud Sync auto-resumes securely on unlock
  useEffect(() => {
    setFounderUnlocked(isAdminOpen && isAuthenticated);
  }, [isAdminOpen, isAuthenticated, setFounderUnlocked]);

  // Load current UPI & scanner settings when Founder Panel opens (prioritize Firestore live config so all panels match)
  useEffect(() => {
    if (!isAdminOpen || !isAuthenticated) return;
    let cancelled = false;
    Promise.all([
      fetch('/api/payment-config')
        .then(res => tryParseJson(res))
        .catch(() => null),
      fsGetPaymentConfig().catch(() => null),
    ]).then(([apiCfg, fsCfg]) => {
      if (cancelled) return;
      const upiId =
        fsCfg?.upiId ||
        (typeof apiCfg?.upiId === 'string' && apiCfg.upiId !== USER_UPI_ID ? apiCfg.upiId : '') ||
        (typeof apiCfg?.upiId === 'string' ? apiCfg.upiId : '') ||
        USER_UPI_ID;
      const upiName =
        fsCfg?.upiName ||
        (typeof apiCfg?.upiId === 'string' && apiCfg.upiId !== USER_UPI_ID && typeof apiCfg?.upiName === 'string'
          ? apiCfg.upiName
          : '') ||
        (typeof apiCfg?.upiName === 'string' ? apiCfg.upiName : '') ||
        'Ssanchi Agarwal';
      setCfgUpiId(upiId);
      setCfgUpiName(upiName);
      setCfgBackupUpiId(
        fsCfg?.backupUpiId || (typeof apiCfg?.backupUpiId === 'string' ? apiCfg.backupUpiId : '') || ''
      );
      setCfgBackupUpiName(
        fsCfg?.backupUpiName || (typeof apiCfg?.backupUpiName === 'string' ? apiCfg.backupUpiName : '') || ''
      );
      setCfgUpiMobileNumber(
        fsCfg?.upiMobileNumber || (typeof apiCfg?.upiMobileNumber === 'string' ? apiCfg.upiMobileNumber : '') || ''
      );
      setCfgQrMode(
        (fsCfg?.qrMode || apiCfg?.qrMode) === 'auto_amount' ? 'auto_amount' : 'standard'
      );
    });
    return () => {
      cancelled = true;
    };
  }, [isAdminOpen, isAuthenticated]);

  // Reset gate only on initial mount or when modal is closed & not actively logged in
  useEffect(() => {
    const resetGate = () => {
      scrubLegacyCredentialStorage();
      setSavedCreds(null);
      setIsAuthenticated(false);
      setAuthStep('email');
      setEnvCodeConfigured(false);
      setEmailInput('');
      setVerifiedEmail('');
      setCodeInput('');
      setSetupCodeInput('');
      setConfirmSetupCodeInput('');
      setEmailError(null);
      setCodeError(null);
      setOrderSearchQuery('');
      setStatusFilter('PAID');
      setActiveTab('orders');
      setSelectedOrderId(null);
      setConfirmDeleteOrderId(null);
      setConfirmDismissOrderId(null);
    };
    resetGate();
    const handlePortalTrigger = () => {
      if (isAuthenticatedRef.current) return;
      if (isAdminOpenRef.current && authStepRef.current !== 'email') return;
      resetGate();
    };
    window.addEventListener('open-admin-portal', handlePortalTrigger);
    return () => window.removeEventListener('open-admin-portal', handlePortalTrigger);
  }, []);

  const showToast = (msg: string, ms = 3500) => {
    setWhatsappToast(msg);
    setTimeout(() => setWhatsappToast(null), ms);
  };

  const handleVerifyEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = emailInput.replace(/[\u200B-\u200D\uFEFF\s]+/g, '').toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setEmailError('Please type your authorized founder email address.');
      return;
    }
    setEmailError(null);
    setCodeError(null);
    setIsAuthenticating(true);
    try {
      const res = await fetch('/api/founder/verify-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail }),
      });
      const data = await tryParseJson(res);
      if (data === null) {
        setEmailError(`Verification server is refreshing (HTTP ${res.status}). Please reload the page and try again.`);
        return;
      }
      if (res.ok && data.valid && typeof data.email === 'string') {
        setVerifiedEmail(data.email);
        setCodeInput('');
        setSetupCodeInput('');
        setConfirmSetupCodeInput('');
        setEnvCodeConfigured(Boolean(data.envConfigured));
        setAuthStep(data.setupRequired ? 'setup' : 'code');
      } else {
        const baseError =
          typeof data.error === 'string'
            ? data.error
            : 'Access denied. Please enter the authorized founder email address.';
        setEmailError(
          res.status === 403
            ? `${baseError} (Entered: "${cleanEmail}")`
            : baseError
        );
      }
    } catch {
      setEmailError('Unable to reach verification server. Please reload the page and try again.');
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleSetupFirstCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanNew = setupCodeInput.trim();
    const cleanConfirm = confirmSetupCodeInput.trim();

    if (cleanNew.length < 8) {
      setCodeError('New private code must be at least 8 characters long.');
      return;
    }
    if (!/[a-zA-Z]/.test(cleanNew) || !/[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(cleanNew)) {
      setCodeError('Combine letters with numbers/symbols (no numeric-only or automatic codes).');
      return;
    }
    if (cleanNew !== cleanConfirm) {
      setCodeError('Both security code fields must match exactly.');
      return;
    }
    if (!verifiedEmail) {
      setAuthStep('email');
      setEmailError('Please enter your authorized founder email first.');
      return;
    }

    setIsAuthenticating(true);
    try {
      const res = await fetch('/api/founder/setup-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: verifiedEmail, newCode: cleanNew }),
      });
      const data = await tryParseJson(res);
      if (data === null) {
        setCodeError(`Security server is refreshing (HTTP ${res.status}). Please reload the page and try again.`);
        return;
      }
      if (res.ok && data.authenticated && typeof data.token === 'string' && typeof data.email === 'string') {
        const creds = { email: data.email, token: data.token };
        setSavedCreds(creds);
        setEnvCodeConfigured(Boolean(data.envConfigured));
        setIsAuthenticated(true);
        setCodeError(null);
        setSetupCodeInput('');
        setConfirmSetupCodeInput('');
        showToast('New private security code activated!', 5000);
      } else {
        setCodeError(
          typeof data.error === 'string'
            ? data.error
            : 'Unable to save new security code. Please choose a stronger custom code.'
        );
      }
    } catch {
      setCodeError('Unable to reach security server. Please check connection and try again.');
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = codeInput.trim();
    if (!cleanCode) {
      setCodeError('Please type your private security code manually.');
      return;
    }
    if (!verifiedEmail) {
      setAuthStep('email');
      setEmailError('Please enter your authorized founder email first.');
      return;
    }
    setIsAuthenticating(true);
    try {
      const res = await fetch('/api/founder/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: verifiedEmail, code: cleanCode })
      });
      const data = await tryParseJson(res);
      if (data === null) {
        setCodeError(`Security server is refreshing (HTTP ${res.status}). Please reload the page and try again.`);
        return;
      }
      if (res.ok && data.authenticated && typeof data.token === 'string' && typeof data.email === 'string') {
        const creds = { email: data.email, token: data.token };
        if (Array.isArray(data.orders) && data.orders.length > 0) {
          setOrdersAndAnalytics(data.orders as Order[], null);
        }
        setSavedCreds(creds);
        setEnvCodeConfigured(Boolean(data.envConfigured));
        setIsAuthenticated(true);
        setCodeError(null);
        setCodeInput('');
      } else if (data.setupRequired) {
        setCodeError(null);
        setCodeInput('');
        setAuthStep('setup');
      } else {
        setCodeError(
          typeof data.error === 'string'
            ? data.error
            : 'Incorrect security code. Please enter your private code manually.'
        );
      }
    } catch {
      setCodeError('Unable to reach security server. Please try again.');
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleLockSession = () => {
    if (justVerifiedOrderId) {
      markWhatsappPromptDone(justVerifiedOrderId);
    }
    if (savedCreds?.token) {
      void fetch('/api/founder/logout', {
        method: 'POST',
        headers: {
          'x-founder-token': savedCreds.token,
          'x-founder-email': savedCreds.email,
        },
      }).catch(() => {});
    }
    scrubLegacyCredentialStorage();
    setFounderUnlocked(false);
    setSavedCreds(null);
    setIsAuthenticated(false);
    setAuthStep('email');
    setEmailInput('');
    setVerifiedEmail('');
    setCodeInput('');
    setSetupCodeInput('');
    setConfirmSetupCodeInput('');
    setEmailError(null);
    setCodeError(null);
  };

  // Auto-lock Founder Panel after 15 minutes of inactivity so unattended sessions cannot be used
  useEffect(() => {
    if (!isAdminOpen || !isAuthenticated) return;
    const IDLE_LOCK_MS = 15 * 60 * 1000;
    let timer = window.setTimeout(() => {
      handleLockSession();
      setEmailError('Session locked automatically after 15 minutes of inactivity.');
    }, IDLE_LOCK_MS);
    const resetIdleTimer = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        handleLockSession();
        setEmailError('Session locked automatically after 15 minutes of inactivity.');
      }, IDLE_LOCK_MS);
    };
    const events: (keyof WindowEventMap)[] = ['pointerdown', 'keydown', 'scroll'];
    for (const ev of events) {
      window.addEventListener(ev, resetIdleTimer, { passive: true });
    }
    return () => {
      window.clearTimeout(timer);
      for (const ev of events) {
        window.removeEventListener(ev, resetIdleTimer);
      }
    };
  }, [isAdminOpen, isAuthenticated, savedCreds]);

  const handleLockAndClose = () => {
    handleLockSession();
    closeAdmin();
  };

  const handleLogoutAllDevices = async () => {
    if (justVerifiedOrderId) {
      markWhatsappPromptDone(justVerifiedOrderId);
    }
    if (savedCreds?.token) {
      await fetch('/api/founder/logout-all', {
        method: 'POST',
        headers: {
          'x-founder-token': savedCreds.token,
          'x-founder-email': savedCreds.email,
        },
      }).catch(() => {});
    }
    scrubLegacyCredentialStorage();
    await disconnectFirebase();
    setFounderUnlocked(false);
    setSavedCreds(null);
    setIsAuthenticated(false);
    setAuthStep('email');
    setEmailInput('');
    setVerifiedEmail('');
    setCodeInput('');
    setSetupCodeInput('');
    setConfirmSetupCodeInput('');
    setCodeError(null);
    setEmailError('All active sessions across every device have been logged out. Sign in again to continue.');
  };

  const handleSaveNewCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!savedCreds) return;
    const trimmed = newCode.trim();
    if (trimmed.length < 8) {
      setCodeChangeMsg('New access code must be at least 8 characters.');
      return;
    }
    try {
      const res = await fetch('/api/founder/change-code', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-founder-token': savedCreds.token,
          'x-founder-email': savedCreds.email,
        },
        body: JSON.stringify({ newCode: trimmed })
      });
      const data = await tryParseJson(res);
      if (data !== null && res.ok) {
        if (typeof data.token === 'string') {
          setSavedCreds({ ...savedCreds, token: data.token });
        }
        setCodeChangeMsg('Code updated & all other sessions signed out!');
        setTimeout(() => {
          setCodeChangeMsg(null);
          setShowChangeCode(false);
          setNewCode('');
        }, 1800);
      } else {
        setCodeChangeMsg(typeof data?.error === 'string' ? data.error : 'Could not update code.');
      }
    } catch {
      setCodeChangeMsg('Unable to reach server to update access code.');
    }
  };

  const handleRefreshLiveOrders = async () => {
    if (!savedCreds) return;
    setIsLoadingOrders(true);
    const res = await fetchFounderOrders(savedCreds, true);
    setIsLoadingOrders(false);
    if (res.unauthorized) {
      setSavedCreds(null);
      setIsAuthenticated(false);
      setCodeInput('');
      if (savedCreds.email) {
        setVerifiedEmail(savedCreds.email);
        setAuthStep('code');
        setCodeError(res.error || 'Session expired — please re-enter your private code.');
      } else {
        setAuthStep('email');
        setEmailError(res.error || 'Session expired. Please sign in again.');
      }
      return;
    }
    if (res.ok) {
      setApiLoadError(null);
      showToast('Live orders & sales analytics refreshed!');
    } else {
      setApiLoadError(res.error || 'Could not refresh orders.');
      showToast(res.error || 'Could not refresh orders.');
    }
  };

  const handleConnectAndRetrieveFirebase = async () => {
    setIsConnectingFirebase(true);
    setFirebaseStatusMsg(null);
    const res = await connectAndRetrieveFromFirebase(savedCreds || undefined);
    setIsConnectingFirebase(false);
    if (res.ok) {
      setApiLoadError(null);
      setFirebaseStatusMsg(res.message);
      showToast(res.message, 5000);
      if (res.pendingCount > 0 && res.paidCount === 0) {
        setStatusFilter('PENDING');
      } else if (res.pendingCount > 0) {
        setStatusFilter('ALL');
      }
    } else {
      setFirebaseStatusMsg(res.message);
      showToast(res.message, 5000);
    }
  };

  const handleDisconnectFirebase = async () => {
    await disconnectFirebase();
    setFirebaseStatusMsg(null);
    showToast('Firebase Google sync disconnected.');
  };

  const visibleOrders = orders;

  const awaitingOrders = visibleOrders.filter(
    ord => ord.paymentStatus !== 'PAID' && ord.paymentStatus !== 'FAILED' && ord.orderStatus !== 'PAYMENT_FAILED'
  );
  const awaitingPaymentCount = awaitingOrders.length;
  const legacyAwaitingCount = awaitingOrders.filter(o => !isFromAwaitingPersistEpoch(o)).length;
  const trimmedSearch = orderSearchQuery.trim();

  const filteredOrders = visibleOrders.filter(ord => {
    if (trimmedSearch) {
      const q = trimmedSearch.toLowerCase();
      return (
        ord.id.toLowerCase().includes(q) ||
        ord.deliveryAddress.recipientName.toLowerCase().includes(q) ||
        ord.customerPhone.toLowerCase().includes(q) ||
        ord.deliveryAddress.city.toLowerCase().includes(q) ||
        ord.deliveryAddress.pincode.includes(q) ||
        (ord.gatewayTransactionId || '').toLowerCase().includes(q) ||
        ord.items.some(it => it.productName.toLowerCase().includes(q))
      );
    }

    if (statusFilter === 'ALL') return true;
    if (statusFilter === 'PAID') return ord.paymentStatus === 'PAID';
    if (statusFilter === 'FAILED') return ord.paymentStatus === 'FAILED' || ord.orderStatus === 'PAYMENT_FAILED';
    if (statusFilter === 'PENDING') {
      return ord.paymentStatus !== 'PAID' && ord.paymentStatus !== 'FAILED' && ord.orderStatus !== 'PAYMENT_FAILED';
    }
    return ord.orderStatus === statusFilter;
  });

  const selectedOrder =
    filteredOrders.find(o => o.id === selectedOrderId) ||
    filteredOrders[0] ||
    null;

  const handleStatusChange = async (orderId: string, newStatus: Order['orderStatus']) => {
    if (!savedCreds) return;
    const res = await updateOrderStatus(orderId, newStatus, savedCreds);
    if (res.ok) {
      showToast(`Delivery status updated to ${newStatus.replace(/_/g, ' ')}.`);
    } else {
      showToast(res.error || 'Unable to update delivery status.');
    }
  };

  const handleVerifyUpiPayment = async (orderId: string) => {
    if (!savedCreds) return;
    setIsVerifyingUtr(true);
    const res = await founderVerifyUpiPayment(orderId, '', savedCreds);
    setIsVerifyingUtr(false);
    if (res.ok) {
      if (!whatsappPromptDoneIds.includes(orderId)) {
        setJustVerifiedOrderId(orderId);
      }
      setOrderSearchQuery('');
      setStatusFilter('PAID');
      setSelectedOrderId(orderId);
    }
    showToast(res.message || 'Order confirmed.');
  };

  const handleMarkPaymentFailed = async (orderId: string) => {
    if (!savedCreds) return;
    setIsMarkingFailed(true);
    const res = await founderMarkPaymentFailed(orderId, 'No UPI payment received for this order.', savedCreds);
    setIsMarkingFailed(false);
    showToast(res.message || 'Updated payment status.');
  };

  const handleDeleteUnpaidOrder = async (orderId: string) => {
    if (!savedCreds) return;
    setIsDeletingUnpaid(true);
    const res = await founderDeleteUnpaidOrder(orderId, savedCreds);
    setIsDeletingUnpaid(false);
    if (res.ok && selectedOrderId === orderId) {
      setSelectedOrderId(null);
    }
    showToast(res.message || 'Removed non-paying visitor entry.');
  };

  const handleDeleteAnyOrder = async (orderId: string) => {
    if (!savedCreds) return;
    setIsDeletingOrder(true);
    const res = await founderDeleteOrder(orderId, savedCreds);
    setIsDeletingOrder(false);
    setConfirmDeleteOrderId(null);
    if (res.ok && selectedOrderId === orderId) {
      setSelectedOrderId(null);
    }
    showToast(res.message || 'Order permanently deleted.');
  };

  const handleClearAllUnpaidOrders = async () => {
    if (!savedCreds) return;
    setIsClearingUnpaid(true);
    const res = await founderClearUnpaidOrders(savedCreds);
    setIsClearingUnpaid(false);
    if (res.ok) {
      setSelectedOrderId(null);
      setStatusFilter('PAID');
    }
    showToast(res.message || 'Cleared unpaid visitor entries.');
  };

  const handleTestWebhook = () => {
    showToast(`Test notification ready for ${ADMIN_PHONE} via Hairology Notification Bridge.`);
  };

  const handleSaveUpiConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!savedCreds) return;
    setUpiConfigError(null);
    setUpiConfigMsg(null);

    const cleanUpiId = cfgUpiId.trim();
    const cleanUpiName = cfgUpiName.trim();
    const cleanBackupUpiId = cfgBackupUpiId.trim();
    const cleanBackupUpiName = cfgBackupUpiName.trim();
    const cleanMobile = cfgUpiMobileNumber.trim();

    if (!cleanUpiId || !cleanUpiId.includes('@')) {
      setUpiConfigError('Primary UPI ID must include @ (e.g. yourname@okhdfcbank or merchant@paytm).');
      return;
    }
    if (!cleanUpiName || cleanUpiName.length < 2) {
      setUpiConfigError('Please enter Account Holder or Business Name (min 2 characters).');
      return;
    }
    if (cleanBackupUpiId && !cleanBackupUpiId.includes('@')) {
      setUpiConfigError('Backup UPI ID must include @ (or leave it blank).');
      return;
    }

    setIsSavingUpiConfig(true);
    try {
      let apiError: string | null = null;
      let savedSomewhere = false;

      try {
        const res = await fetch('/api/founder/payment-links', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-founder-token': savedCreds.token,
            'x-founder-email': savedCreds.email,
          },
          body: JSON.stringify({
            upiId: cleanUpiId,
            upiName: cleanUpiName,
            backupUpiId: cleanBackupUpiId,
            backupUpiName: cleanBackupUpiName,
            upiMobileNumber: cleanMobile,
            qrMode: cfgQrMode,
          }),
        });
        const data = await tryParseJson(res);
        if (data !== null) {
          if (res.ok) {
            savedSomewhere = true;
          } else {
            apiError = typeof data.error === 'string' ? data.error : 'Could not save UPI settings.';
          }
        }
      } catch {
        // Static hosting fallback below
      }

      if (apiError) {
        setUpiConfigError(apiError);
        return;
      }

      if (auth.currentUser && isAuthorizedFounderUser(auth.currentUser)) {
        await fsSavePaymentConfig({
          upiId: cleanUpiId,
          upiName: cleanUpiName,
          backupUpiId: cleanBackupUpiId,
          backupUpiName: cleanBackupUpiName,
          upiMobileNumber: cleanMobile,
          qrMode: cfgQrMode,
        }).catch(() => {});
        savedSomewhere = true;
      }

      if (savedSomewhere) {
        setUpiConfigMsg('UPI ID & Scanner settings saved! Checkout updated immediately.');
        showToast('UPI & Scanner settings updated!');
        setTimeout(() => setUpiConfigMsg(null), 4000);
      } else {
        setUpiConfigError('Could not reach backend to save settings. Please try again.');
      }
    } finally {
      setIsSavingUpiConfig(false);
    }
  };

  const getCleanPhone = (phoneStr: string) => {
    const digits = phoneStr.replace(/\D/g, '');
    return digits.startsWith('91') ? digits : `91${digits.slice(-10)}`;
  };

  const getCustomerThankYouMessage = (order: Order) => {
    return `✨ THANK YOU FOR YOUR HAIROLOGY ORDER! ✨\n\nDear ${order.deliveryAddress.recipientName},\nThank you for choosing HAIROLOGY Haute-Beauté Haircare! Your UPI payment of ₹${order.total} has been confirmed.\n\n📦 ORDER SUMMARY:\n• Order ID: #${order.id}\n• Amount Paid: ₹${order.total} (PAID)\n• Delivery Status: ${order.orderStatus.replace(/_/g, ' ')}\n• Date: ${new Date(order.createdAt).toLocaleDateString('en-IN')}\n\n🛍️ ITEMS ORDERED:\n${order.items.map(it => `• ${it.quantity}x ${it.productName} (${it.variantLabel}) - ₹${it.price * it.quantity}`).join('\n')}\n\n📍 DELIVERY ADDRESS:\n${order.deliveryAddress.recipientName}\n${order.deliveryAddress.streetAddress}, ${order.deliveryAddress.city} - ${order.deliveryAddress.pincode} (${order.deliveryAddress.state})\nPhone: ${order.customerPhone}\n\n🚚 DISPATCH & TRACKING:\n• Courier Partner: Delhivery Express\n• AWB Tracking: ${order.trackingNumber || 'Assigned on Dispatch'}\n\nHairology team personally packing your order.\n\nThank you for supporting Hairology! 🌿`;
  };

  const getOwnerOrderDetailsMessage = (order: Order) => {
    const formattedDate = new Date(order.createdAt).toLocaleString('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short'
    });
    const itemsList = order.items
      .map(it => `• ${it.quantity}x ${it.productName} (${it.variantLabel}) — ₹${it.price * it.quantity}`)
      .join('\n');

    return `🛍️ HAIROLOGY ORDER DETAILS (#${order.id})\n📅 Date: ${formattedDate}\n\n👤 WHO ORDERED:\n• Name: ${order.deliveryAddress.recipientName}\n• Phone: ${order.customerPhone}\n\n📍 FULL DELIVERY ADDRESS:\n${order.deliveryAddress.streetAddress}\n${order.deliveryAddress.city}, ${order.deliveryAddress.state} - ${order.deliveryAddress.pincode}\n\n📦 WHAT WAS ORDERED:\n${itemsList}\n\n💰 BILLING & PAYMENT:\n• Subtotal: ₹${order.subtotal}${order.discount > 0 ? `\n• Discount${order.couponApplied ? ` (${order.couponApplied})` : ''}: -₹${order.discount}` : ''}\n• Shipping: ${order.shipping === 0 ? 'FREE' : `₹${order.shipping}`}\n• Grand Total: ₹${order.total}\n• Payment Status: ${order.paymentStatus}\n• Delivery Status: ${order.orderStatus.replace(/_/g, ' ')}\n• AWB Tracking: ${order.trackingNumber || 'Pending'}`;
  };

  const getAllOrdersSummaryMessage = (list: Order[]) => {
    const slice = list.slice(0, 15);
    const lines = slice.map((ord, idx) => {
      const dt = new Date(ord.createdAt).toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
      const itemsText = ord.items.map(i => `${i.quantity}x ${i.productName}`).join(', ');
      return `${idx + 1}. #${ord.id} (${dt}) — ₹${ord.total} [${ord.paymentStatus}]\n   Name: ${ord.deliveryAddress.recipientName} | ${ord.customerPhone}\n   Address: ${ord.deliveryAddress.streetAddress}, ${ord.deliveryAddress.city} - ${ord.deliveryAddress.pincode}\n   Items: ${itemsText}`;
    });
    const extraNote = list.length > 15 ? `\n\n(+${list.length - 15} more orders in Founder Panel)` : '';
    const heading = statusFilter === 'PAID' ? 'PAID ORDERS SUMMARY' : 'ORDERS SUMMARY';
    return `📊 HAIROLOGY ${heading} (${list.length} Orders | Paid Sales: ₹${analytics.totalSales})\n\n${lines.join('\n\n')}${extraNote}`;
  };

  const getStatusBadgeClasses = (ord: Order) => {
    if (ord.paymentStatus === 'FAILED' || ord.orderStatus === 'PAYMENT_FAILED') {
      return 'bg-red-950/70 text-red-300 border border-red-500/40';
    }
    if (ord.orderStatus === 'PENDING_CONFIRMATION') {
      return 'bg-amber-500/20 text-amber-300 border border-amber-500/40';
    }
    if (ord.orderStatus === 'CONFIRMED') {
      return 'bg-emerald-900/60 text-emerald-300 border border-emerald-500/40';
    }
    if (ord.orderStatus === 'DISPATCHED' || ord.orderStatus === 'OUT_FOR_DELIVERY') {
      return 'bg-blue-900/60 text-blue-300 border border-blue-500/40';
    }
    return 'bg-emerald-900/80 text-emerald-200 border border-emerald-400/50';
  };

  if (!isAdminOpen) return null;

  // ================= 1. TWO-STEP SECURITY LOGIN SCREEN (GMAIL -> ACCESS CODE) =================
  if (!isAuthenticated) {
    return (
      <div className="fixed inset-0 z-50 bg-[#121110]/85 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto">
        <div className="bg-[#1C1A18] text-[#FDFBF7] rounded-3xl border border-[#C5A880]/40 max-w-md w-full my-auto p-6 sm:p-8 shadow-2xl relative">

          <button
            onClick={handleLockAndClose}
            className="absolute top-5 right-5 text-[#8A7463] hover:text-white p-1 transition-colors cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="text-center space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-[#C5A880]/15 border border-[#C5A880]/40 text-[#C5A880] flex items-center justify-center mx-auto shadow-inner">
              {authStep === 'email' ? <Mail className="w-7 h-7" /> : <Lock className="w-7 h-7" />}
            </div>

            <div>
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#121110] border border-[#C5A880]/30 text-[10px] tracking-widest uppercase font-bold text-[#C5A880] mb-2 font-mono">
                <ShieldAlert className="w-3 h-3 text-[#C5A880]" />
                RESTRICTED FOUNDER ACCESS • STEP {authStep === 'email' ? '1' : '2'} OF 2
              </div>
              <h3 className="font-serif text-xl sm:text-2xl font-bold text-white">
                Hairology Owner Portal
              </h3>
              <p className="text-xs text-[#8A7463] mt-1.5 leading-relaxed max-w-xs mx-auto">
                {authStep === 'email'
                  ? 'Type your authorized founder email address to continue. Automatic or saved passwords are blocked.'
                  : authStep === 'setup'
                    ? 'Email verified. Create a brand-new manual private code (8+ chars with letters & numbers).'
                    : 'Email verified. Manually type your private security access code to unlock.'}
              </p>
            </div>

            <div className="flex items-center justify-center gap-2 text-[10px] font-mono uppercase tracking-wider">
              <span className={`px-2.5 py-1 rounded-full border ${
                authStep === 'email'
                  ? 'bg-[#C5A880]/20 border-[#C5A880] text-[#C5A880] font-bold'
                  : 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300 font-bold'
              }`}>
                1. Owner Email {authStep !== 'email' && '✓'}
              </span>
              <span className="text-[#8A7463]">→</span>
              <span className={`px-2.5 py-1 rounded-full border ${
                authStep !== 'email'
                  ? 'bg-[#C5A880]/20 border-[#C5A880] text-[#C5A880] font-bold'
                  : 'bg-[#121110] border-white/10 text-[#8A7463]'
              }`}>
                {authStep === 'setup' ? '2. New Private Code' : '2. Manual Code'}
              </span>
            </div>

            {isFirebaseUserVerified && (
              <div className="px-3 py-2 rounded-xl bg-emerald-950/50 border border-emerald-500/35 text-[11px] text-emerald-200 flex items-center justify-center gap-1.5">
                <Cloud className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                <span>Firebase Cloud verified — unlock below to auto-sync live orders.</span>
              </div>
            )}

            {authStep === 'email' ? (
              <form onSubmit={handleVerifyEmail} autoComplete="off" className="space-y-4 pt-1">
                <div className="relative">
                  <input
                    type="text"
                    inputMode="email"
                    name="founder_manual_email_entry"
                    value={emailInput}
                    onChange={e => {
                      setEmailInput(e.target.value);
                      setEmailError(null);
                    }}
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    data-lpignore="true"
                    data-1p-ignore="true"
                    data-bwignore="true"
                    data-form-type="other"
                    placeholder="Type authorized founder email"
                    className={`w-full text-center text-sm font-mono py-3.5 px-4 bg-[#121110] border rounded-xl outline-none transition-all text-[#FDFBF7] placeholder:text-xs placeholder:font-sans placeholder-[#8A7463]/70 ${
                      emailError
                        ? 'border-red-500 ring-2 ring-red-500/30'
                        : 'border-[#C5A880]/40 focus:border-[#C5A880] focus:ring-2 focus:ring-[#C5A880]/20'
                    }`}
                  />
                </div>

                {emailError && (
                  <div className="text-xs text-red-400 font-medium">
                    ✗ {emailError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isAuthenticating}
                  className="w-full py-3.5 bg-gradient-to-r from-[#C5A880] to-[#A88B60] hover:from-[#d4b993] hover:to-[#bfa378] text-[#121110] font-bold text-xs tracking-widest uppercase rounded-xl shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer font-sans disabled:opacity-60"
                >
                  <span>{isAuthenticating ? 'VERIFYING EMAIL...' : 'VERIFY OWNER EMAIL'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            ) : authStep === 'setup' ? (
              <form onSubmit={handleSetupFirstCode} autoComplete="off" className="space-y-3.5 pt-1 text-left">
                <div className="px-3.5 py-2 rounded-xl bg-emerald-950/30 border border-emerald-500/30 flex items-center justify-between text-xs">
                  <span className="flex items-center gap-2 text-emerald-300 font-mono truncate">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{verifiedEmail}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthStep('email');
                      setSetupCodeInput('');
                      setConfirmSetupCodeInput('');
                      setCodeError(null);
                    }}
                    className="text-[11px] text-[#C5A880] hover:underline font-semibold shrink-0 ml-2 flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowLeft className="w-3 h-3" />
                    <span>Switch</span>
                  </button>
                </div>

                <div className="p-3 rounded-xl bg-amber-950/40 border border-amber-500/40 text-[11px] text-amber-200 leading-relaxed">
                  Type a custom private code (8+ chars, letters + numbers/symbols). Browser autofill &amp; automatic/simple codes are blocked.
                </div>

                <div className="relative">
                  <input
                    type="text"
                    name="founder_manual_setup_entry"
                    maxLength={64}
                    value={setupCodeInput}
                    onChange={e => {
                      setSetupCodeInput(e.target.value);
                      setCodeError(null);
                    }}
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    data-lpignore="true"
                    data-1p-ignore="true"
                    data-bwignore="true"
                    data-form-type="other"
                    placeholder="Type private code (min 8 chars, letters + numbers)"
                    className={`w-full text-sm font-mono py-3 pl-4 pr-10 bg-[#121110] border border-[#C5A880]/40 focus:border-[#C5A880] rounded-xl outline-none text-[#FDFBF7] placeholder:text-xs placeholder:font-sans placeholder-[#8A7463]/70 ${
                      showCode ? '' : 'secure-code-mask'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowCode(!showCode)}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#8A7463] hover:text-[#C5A880] p-1 cursor-pointer"
                    aria-label={showCode ? 'Hide code' : 'Show code'}
                  >
                    {showCode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                <input
                  type="text"
                  name="founder_manual_setup_confirm"
                  maxLength={64}
                  value={confirmSetupCodeInput}
                  onChange={e => {
                    setConfirmSetupCodeInput(e.target.value);
                    setCodeError(null);
                  }}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-bwignore="true"
                  data-form-type="other"
                  placeholder="Re-type private access code manually"
                  className={`w-full text-sm font-mono py-3 px-4 bg-[#121110] border border-[#C5A880]/40 focus:border-[#C5A880] rounded-xl outline-none text-[#FDFBF7] placeholder:text-xs placeholder:font-sans placeholder-[#8A7463]/70 ${
                    showCode ? '' : 'secure-code-mask'
                  }`}
                />

                {codeError && (
                  <div className="text-xs text-red-400 font-medium text-center">
                    ✗ {codeError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isAuthenticating}
                  className="w-full py-3.5 bg-gradient-to-r from-[#C5A880] to-[#A88B60] hover:from-[#d4b993] hover:to-[#bfa378] text-[#121110] font-bold text-xs tracking-widest uppercase rounded-xl shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer font-sans disabled:opacity-60"
                >
                  <Key className="w-4 h-4" />
                  <span>{isAuthenticating ? 'SECURING...' : 'SAVE PRIVATE CODE & UNLOCK'}</span>
                </button>
              </form>
            ) : (
              <form onSubmit={handleVerifyCode} autoComplete="off" className="space-y-4 pt-1">
                <div className="px-3.5 py-2 rounded-xl bg-emerald-950/30 border border-emerald-500/30 flex items-center justify-between text-xs">
                  <span className="flex items-center gap-2 text-emerald-300 font-mono truncate">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{verifiedEmail}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthStep('email');
                      setCodeInput('');
                      setCodeError(null);
                    }}
                    className="text-[11px] text-[#C5A880] hover:underline font-semibold shrink-0 ml-2 flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowLeft className="w-3 h-3" />
                    <span>Switch</span>
                  </button>
                </div>

                <div className="relative">
                  <input
                    type="text"
                    name="founder_manual_access_entry"
                    maxLength={64}
                    value={codeInput}
                    onChange={e => {
                      setCodeInput(e.target.value);
                      setCodeError(null);
                    }}
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    data-lpignore="true"
                    data-1p-ignore="true"
                    data-bwignore="true"
                    data-form-type="other"
                    placeholder="Type private code manually (no autofill)"
                    className={`w-full text-center text-base tracking-[0.18em] font-mono py-3.5 px-10 bg-[#121110] border rounded-xl outline-none transition-all text-[#FDFBF7] placeholder:text-xs placeholder:tracking-normal placeholder:font-sans placeholder-[#8A7463]/70 ${
                      showCode ? '' : 'secure-code-mask'
                    } ${
                      codeError
                        ? 'border-red-500 ring-2 ring-red-500/30'
                        : 'border-[#C5A880]/40 focus:border-[#C5A880] focus:ring-2 focus:ring-[#C5A880]/20'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowCode(!showCode)}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#8A7463] hover:text-[#C5A880] p-1 cursor-pointer"
                    aria-label={showCode ? 'Hide code' : 'Show code'}
                  >
                    {showCode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                {codeError && (
                  <div className="text-xs text-red-400 font-medium">
                    ✗ {codeError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isAuthenticating}
                  className="w-full py-3.5 bg-gradient-to-r from-[#C5A880] to-[#A88B60] hover:from-[#d4b993] hover:to-[#bfa378] text-[#121110] font-bold text-xs tracking-widest uppercase rounded-xl shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer font-sans disabled:opacity-60"
                >
                  <Key className="w-4 h-4" />
                  <span>{isAuthenticating ? 'UNLOCKING...' : 'UNLOCK SALES ANALYTICS & ORDERS'}</span>
                </button>
              </form>
            )}

            <div className="pt-2 text-[11px] text-[#8A7463] flex items-center justify-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
              <span>Owner email &amp; manual code gate. No automatic passwords.</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ================= 2. FULL AUTHENTICATED FOUNDER ANALYTICS & CONTROL HUB =================
  const analyticsById = new Map(analytics.productWiseSales.map(p => [p.productId, p]));
  const catalogProductMetrics = PRODUCTS.map((catalogProd, index) => {
    const metric = analyticsById.get(catalogProd.id);
    const primaryVariant = catalogProd.variants[0];
    const discountPct =
      catalogProd.id === 'hot-water-rosemary-duo' || catalogProd.id === 'protein-rosemary-duo'
        ? 13
        : Math.round(((primaryVariant.mrp - primaryVariant.price) / primaryVariant.mrp) * 100);
    return {
      rank: index + 1,
      productId: catalogProd.id,
      productName: catalogProd.name,
      image: catalogProd.image,
      size: primaryVariant.size,
      price: primaryVariant.price,
      mrp: primaryVariant.mrp,
      discountPct,
      unitsSold: metric?.unitsSold || 0,
      revenue: metric?.revenue || 0,
      paidOrdersCount: metric?.paidOrdersCount || 0,
      pendingUnits: metric?.pendingUnits || 0,
      failedUnits: metric?.failedUnits || 0,
    };
  });
  for (const extra of analytics.productWiseSales) {
    if (!PRODUCTS.some(p => p.id === extra.productId)) {
      catalogProductMetrics.push({
        rank: catalogProductMetrics.length + 1,
        productId: extra.productId,
        productName: extra.productName,
        image: PRODUCTS[0]?.image || '',
        size: '250 ml',
        price: 0,
        mrp: 0,
        discountPct: 0,
        unitsSold: extra.unitsSold,
        revenue: extra.revenue,
        paidOrdersCount: extra.paidOrdersCount,
        pendingUnits: extra.pendingUnits,
        failedUnits: extra.failedUnits,
      });
    }
  }
  const maxProductRevenue = Math.max(1, ...catalogProductMetrics.map(p => p.revenue));

  return (
    <div className="fixed inset-0 z-50 bg-[#121110]/85 backdrop-blur-md flex items-center justify-center p-2 sm:p-5 overflow-y-auto">
      <div className="bg-[#1C1A18] text-[#FDFBF7] rounded-3xl border border-[#C5A880]/40 max-w-6xl w-full my-auto shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]">

        {/* ================= MODAL HEADER ================= */}
        <div className="p-4 sm:p-5 bg-[#121110] border-b border-[#C5A880]/20 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#C5A880]/20 text-[#C5A880] flex items-center justify-center font-bold shrink-0">
              <TrendingUp className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-serif text-lg sm:text-xl font-bold text-white">
                  Hairology Founder Sales & Dispatch Hub
                </h3>
                <span className="text-[10px] bg-emerald-900/60 text-emerald-300 border border-emerald-500/40 px-2 py-0.5 rounded font-mono font-bold">
                  VERIFIED: {savedCreds?.email || 'Founder'}
                </span>
              </div>
              <div className="text-xs text-[#C5A880] font-mono mt-0.5">
                Owner: {ADMIN_PHONE} • Connected UPI: {cfgUpiId || USER_UPI_ID} • Live Sales &amp; Delivery Control
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setManualFormError(null);
                setShowAddOrderForm(prev => !prev);
              }}
              className="px-2.5 py-1.5 bg-[#C5A880] hover:bg-[#d4b993] text-[#121110] text-[11px] font-bold rounded-lg transition-colors cursor-pointer flex items-center gap-1"
              title="Add or Restore Confirmed Order"
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Add Order</span>
            </button>

            <button
              type="button"
              onClick={handleConnectAndRetrieveFirebase}
              disabled={isConnectingFirebase}
              className={`px-2.5 py-1.5 text-[11px] font-bold rounded-lg border transition-colors cursor-pointer flex items-center gap-1.5 disabled:opacity-60 ${
                isFirebaseConnected
                  ? 'bg-emerald-950/60 hover:bg-emerald-900/70 text-emerald-300 border-emerald-500/40'
                  : 'bg-[#C5A880]/15 hover:bg-[#C5A880]/25 text-[#C5A880] border-[#C5A880]/40'
              }`}
              title={
                isFirebaseConnected
                  ? 'Retrieve Latest Paid & Awaiting Orders from Firebase'
                  : 'Connect Firebase & Retrieve All Previous Orders'
              }
            >
              <Cloud className={`w-3.5 h-3.5 ${isConnectingFirebase ? 'animate-pulse' : ''}`} />
              <span>
                {isConnectingFirebase
                  ? 'Updating...'
                  : isFirebaseConnected
                    ? 'Update Orders'
                    : 'Sync Cloud Orders'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleRefreshLiveOrders}
              disabled={isLoadingOrders}
              className="px-2.5 py-1.5 bg-[#23201D] hover:bg-[#322E2A] text-emerald-300 text-[11px] font-semibold rounded-lg border border-emerald-500/30 transition-colors cursor-pointer flex items-center gap-1.5"
              title="Refresh Live Orders"
            >
              <RefreshCw className={`w-3 h-3 ${isLoadingOrders ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setShowChangeCode(prev => !prev);
                setNewCode('');
                setCodeChangeMsg(null);
              }}
              className="px-2.5 py-1.5 bg-[#23201D] hover:bg-[#322E2A] text-[#C5A880] text-[11px] font-semibold rounded-lg border border-[#C5A880]/30 transition-colors cursor-pointer hidden sm:flex items-center gap-1.5"
              title="Change Security Access Code"
            >
              <Key className="w-3 h-3" />
              <span>Change Code</span>
            </button>

            <button
              type="button"
              onClick={handleLogoutAllDevices}
              className="px-2.5 py-1.5 bg-red-950/60 hover:bg-red-900/80 text-red-200 text-[11px] font-semibold rounded-lg border border-red-500/40 transition-colors cursor-pointer hidden sm:flex items-center gap-1.5"
              title="Log Out Every Device & Revoke All Active Sessions"
            >
              <ShieldAlert className="w-3 h-3" />
              <span>Log Out All</span>
            </button>

            <button
              type="button"
              onClick={handleLockSession}
              className="px-2.5 py-1.5 bg-red-950/40 hover:bg-red-900/60 text-red-300 text-[11px] font-semibold rounded-lg border border-red-500/30 transition-colors cursor-pointer flex items-center gap-1.5"
              title="Lock Admin Session Immediately"
            >
              <LogOut className="w-3 h-3" />
              <span>Lock</span>
            </button>

            <button
              type="button"
              onClick={handleLockAndClose}
              className="p-1.5 text-[#E8DFD1]/70 hover:text-white cursor-pointer"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Change Access Code Bar */}
        {showChangeCode && (
          <div className="p-3 bg-[#2A2622] border-b border-[#C5A880]/30 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
            <span className="text-[#C5A880] font-medium flex items-center gap-1.5">
              <Key className="w-3.5 h-3.5" />
              <span>
                {envCodeConfigured
                  ? 'Security Code Managed via Private Server Secrets'
                  : 'Update Private Access Code (signs out all other devices):'}
              </span>
            </span>
            {!envCodeConfigured && (
              <form onSubmit={handleSaveNewCode} autoComplete="off" className="flex items-center gap-2 w-full sm:w-auto">
                <input
                  type="text"
                  name="founder_manual_change_code"
                  maxLength={64}
                  value={newCode}
                  onChange={e => setNewCode(e.target.value)}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-bwignore="true"
                  data-form-type="other"
                  placeholder="New code (8+ chars, letters & numbers)"
                  className="px-3 py-1.5 bg-[#121110] border border-[#C5A880]/40 rounded-lg text-xs font-mono text-white outline-none w-56 secure-code-mask"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 bg-[#C5A880] text-[#121110] font-bold rounded-lg text-xs hover:bg-[#d4b993] cursor-pointer"
                >
                  Save Code
                </button>
              </form>
            )}
            {codeChangeMsg && (
              <span className="text-emerald-400 font-bold text-xs">{codeChangeMsg}</span>
            )}
          </div>
        )}

        {/* ================= NAVIGATION TABS ================= */}
        <div className="px-4 sm:px-6 py-2 bg-[#23201D] border-b border-white/5 flex gap-4 text-xs font-semibold tracking-wider uppercase overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('orders')}
            className={`py-2 border-b-2 transition-all flex items-center gap-1.5 shrink-0 cursor-pointer ${
              activeTab === 'orders'
                ? 'border-[#C5A880] text-[#C5A880]'
                : 'border-transparent text-[#8A7463] hover:text-white'
            }`}
          >
            <Package className="w-4 h-4" />
            <span>Paid Orders ({analytics.successfulPaymentsCount})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('products')}
            className={`py-2 border-b-2 transition-all flex items-center gap-1.5 shrink-0 cursor-pointer ${
              activeTab === 'products'
                ? 'border-[#C5A880] text-[#C5A880]'
                : 'border-transparent text-[#8A7463] hover:text-white'
            }`}
          >
            <BarChart3 className="w-4 h-4" />
            <span>Product-Wise Sales ({PRODUCTS.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('webhooks')}
            className={`py-2 border-b-2 transition-all flex items-center gap-1.5 shrink-0 cursor-pointer ${
              activeTab === 'webhooks'
                ? 'border-[#C5A880] text-[#C5A880]'
                : 'border-transparent text-[#8A7463] hover:text-white'
            }`}
          >
            <Bell className="w-4 h-4" />
            <span>Owner Alerts</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('schema')}
            className={`py-2 border-b-2 transition-all flex items-center gap-1.5 shrink-0 cursor-pointer ${
              activeTab === 'schema'
                ? 'border-[#C5A880] text-[#C5A880]'
                : 'border-transparent text-[#8A7463] hover:text-white'
            }`}
          >
            <Database className="w-4 h-4" />
            <span>DB Schema</span>
          </button>
        </div>

        {/* Add / Restore Confirmed Order Form */}
        {showAddOrderForm && (
          <form
            onSubmit={async e => {
              e.preventDefault();
              if (!savedCreds) return;
              setManualFormError(null);
              const prod = PRODUCTS.find(p => p.id === manualProductId) || PRODUCTS[0];
              const variant = prod.variants[0];
              const amountNum = Math.round(Number(manualAmount) || variant.price);
              setIsSavingManual(true);
              const res = await founderCreateManualOrder(
                {
                  recipientName: manualName,
                  phoneNumber: manualPhone,
                  streetAddress: manualAddress,
                  city: manualCity,
                  state: manualState,
                  pincode: manualPincode,
                  items: [
                    {
                      productId: prod.id,
                      variantId: variant.id,
                      productName: prod.name,
                      variantLabel: variant.label,
                      price: amountNum,
                      mrp: variant.mrp,
                      quantity: 1,
                      image: prod.image,
                    },
                  ],
                  total: amountNum,
                  paymentStatus: 'PAID',
                  orderDate: manualOrderDate || getTodayDateInputValue(),
                },
                savedCreds
              );
              setIsSavingManual(false);
              if (res.ok && res.order) {
                setShowAddOrderForm(false);
                setManualName('');
                setManualPhone('');
                setManualAddress('');
                setManualCity('');
                setManualState('');
                setManualPincode('');
                setManualOrderDate(getTodayDateInputValue());
                setOrderSearchQuery('');
                setStatusFilter('PAID');
                setSelectedOrderId(res.order.id);
                const formattedOrderDate = new Date(res.order.createdAt).toLocaleDateString('en-IN', {
                  day: '2-digit',
                  month: 'short',
                  year: 'numeric',
                });
                showToast(`Order #${res.order.id} saved for ${formattedOrderDate} & synced across all panels!`);
              } else {
                setManualFormError(res.message || 'Please check customer name, 10-digit phone, and amount.');
              }
            }}
            className="p-4 bg-[#23201D] border-b border-[#C5A880]/30 space-y-3 text-xs"
          >
            <div className="flex items-center justify-between">
              <span className="font-bold text-[#C5A880] uppercase tracking-wider text-[11px]">
                Add / Restore Confirmed Order (Syncs to All Panels)
              </span>
              <button
                type="button"
                onClick={() => setShowAddOrderForm(false)}
                className="text-[#8A7463] hover:text-white text-xs cursor-pointer"
              >
                Cancel
              </button>
            </div>
            {manualFormError && (
              <div className="text-red-300 bg-red-950/60 border border-red-500/40 rounded-lg px-3 py-1.5">
                {manualFormError}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <input
                type="text"
                required
                value={manualName}
                onChange={e => setManualName(e.target.value)}
                placeholder="Customer Full Name *"
                className="px-3 py-2 bg-[#121110] border border-white/15 rounded-lg text-white outline-none focus:border-[#C5A880]"
              />
              <input
                type="tel"
                required
                value={manualPhone}
                onChange={e => setManualPhone(e.target.value)}
                placeholder="10-Digit Mobile Number *"
                className="px-3 py-2 bg-[#121110] border border-white/15 rounded-lg text-white font-mono outline-none focus:border-[#C5A880]"
              />
              <label className="flex items-center gap-2 px-3 py-1.5 bg-[#121110] border border-[#C5A880]/40 rounded-lg focus-within:border-[#C5A880]">
                <span className="text-[10px] text-[#C5A880] font-bold uppercase shrink-0">Date *</span>
                <input
                  type="date"
                  required
                  value={manualOrderDate}
                  onChange={e => setManualOrderDate(e.target.value)}
                  aria-label="Order Date"
                  title="Order Date (order will be added on this exact date)"
                  className="w-full bg-transparent text-white font-mono outline-none [color-scheme:dark]"
                />
              </label>
              <div className="flex gap-2">
                <select
                  value={manualProductId}
                  onChange={e => {
                    const nextId = e.target.value;
                    setManualProductId(nextId);
                    const found = PRODUCTS.find(p => p.id === nextId);
                    if (found?.variants[0]) setManualAmount(String(found.variants[0].price));
                  }}
                  className="flex-1 px-2.5 py-2 bg-[#121110] border border-white/15 rounded-lg text-white outline-none focus:border-[#C5A880]"
                >
                  {PRODUCTS.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  required
                  min={1}
                  value={manualAmount}
                  onChange={e => setManualAmount(e.target.value)}
                  placeholder="₹"
                  className="w-24 px-2.5 py-2 bg-[#121110] border border-white/15 rounded-lg text-white font-mono outline-none focus:border-[#C5A880]"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <input
                type="text"
                value={manualAddress}
                onChange={e => setManualAddress(e.target.value)}
                placeholder="Street Address (optional)"
                className="sm:col-span-2 px-3 py-2 bg-[#121110] border border-white/15 rounded-lg text-white outline-none focus:border-[#C5A880]"
              />
              <input
                type="text"
                value={manualCity}
                onChange={e => setManualCity(e.target.value)}
                placeholder="City"
                className="px-3 py-2 bg-[#121110] border border-white/15 rounded-lg text-white outline-none focus:border-[#C5A880]"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  maxLength={6}
                  value={manualPincode}
                  onChange={e => setManualPincode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="Pincode"
                  className="flex-1 px-3 py-2 bg-[#121110] border border-white/15 rounded-lg text-white font-mono outline-none focus:border-[#C5A880]"
                />
                <button
                  type="submit"
                  disabled={isSavingManual}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg cursor-pointer shrink-0 disabled:opacity-60"
                >
                  {isSavingManual ? 'Saving...' : 'Save Order'}
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Toast alert */}
        {whatsappToast && (
          <div className="bg-emerald-900 text-emerald-100 text-xs py-2 px-4 text-center border-b border-emerald-700 flex items-center justify-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
            <span>{whatsappToast}</span>
          </div>
        )}

        {apiLoadError && (
          <div className="bg-amber-950/90 text-amber-200 text-xs py-2 px-4 text-center border-b border-amber-500/40 flex items-center justify-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{apiLoadError}</span>
          </div>
        )}

        {/* ================= TAB 1: EXECUTIVE ANALYTICS + CUSTOMER ORDERS & DELIVERY ================= */}
        {activeTab === 'orders' && (
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">

            {/* FIREBASE CLOUD SYNC & ORDER RETRIEVAL BAR */}
            {!isFirebaseConnected ? (
              <div className="p-3.5 bg-[#23201D] rounded-2xl border border-[#C5A880]/40 space-y-3 text-xs">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <div className="w-8 h-8 rounded-xl bg-[#C5A880]/15 text-[#C5A880] flex items-center justify-center shrink-0 mt-0.5">
                      <Cloud className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="font-bold text-white flex items-center gap-2 flex-wrap">
                        <span>Sync Latest Cloud Orders (Accepted Orders Protected)</span>
                        {typeof window !== 'undefined' && window.location.hostname && (
                          <span className="text-[10px] font-mono font-normal px-2 py-0.5 rounded bg-[#121110] border border-white/10 text-[#E8DFD1]/70">
                            {window.location.hostname}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-[#E8DFD1]/70 mt-0.5 leading-relaxed">
                        Tap Connect once on each website address you use (for example your custom domain, Vercel URL, or preview panel) with your authorized founder Gmail so every panel stays synced live to the same Firebase order database.
                      </p>
                      {(firebaseStatusMsg || firebaseSyncError) && !unauthorizedDomainHost && (
                        <div className="text-[11px] text-amber-300 mt-1.5 font-medium break-words">
                          {firebaseStatusMsg || firebaseSyncError}
                        </div>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleConnectAndRetrieveFirebase}
                    disabled={isConnectingFirebase}
                    className="px-4 py-2 bg-[#C5A880] hover:bg-[#d4b993] text-[#121110] font-bold rounded-xl text-xs transition-colors cursor-pointer flex items-center justify-center gap-2 shrink-0 disabled:opacity-60"
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    <span>
                      {isConnectingFirebase
                        ? 'Updating Orders...'
                        : 'Connect Firebase & Update Orders'}
                    </span>
                  </button>
                </div>

                {unauthorizedDomainHost && (() => {
                  const pairedDomain = unauthorizedDomainHost.startsWith('www.')
                    ? unauthorizedDomainHost.slice(4)
                    : unauthorizedDomainHost.split('.').length === 2
                      ? `www.${unauthorizedDomainHost}`
                      : null;
                  const domainsToAdd = pairedDomain
                    ? [unauthorizedDomainHost, pairedDomain]
                    : [unauthorizedDomainHost];
                  return (
                    <div className="p-3 rounded-xl bg-amber-950/55 border border-amber-500/45 space-y-2.5 text-[11px] text-amber-100">
                      <div className="font-bold text-amber-300 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>Domain Not Authorized in Firebase Yet</span>
                      </div>
                      <p className="text-amber-100/90 leading-relaxed">
                        This panel is running on <strong className="text-white">{unauthorizedDomainHost}</strong>, which is not listed in Firebase Authentication -&gt; Authorized domains yet. Add {domainsToAdd.length > 1 ? 'both domains below' : 'the domain below'} in Firebase, save, then tap <strong>Re-check Domain</strong> and <strong>Connect Firebase &amp; Update Orders</strong>.
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        {domainsToAdd.map(domainItem => (
                          <div key={domainItem} className="inline-flex items-center gap-1.5">
                            <code className="px-2.5 py-1.5 rounded-lg bg-[#121110] border border-amber-500/40 font-mono text-amber-200 select-all">
                              {domainItem}
                            </code>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(domainItem).catch(() => {});
                                setCopiedDomainHost(domainItem);
                                setTimeout(() => setCopiedDomainHost(prev => (prev === domainItem ? null : prev)), 2500);
                              }}
                              className="px-2.5 py-1.5 bg-[#121110] hover:bg-[#2A2622] text-amber-200 border border-amber-500/40 rounded-lg font-bold flex items-center gap-1 cursor-pointer"
                            >
                              {copiedDomainHost === domainItem ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                              <span>{copiedDomainHost === domainItem ? 'Copied!' : 'Copy'}</span>
                            </button>
                          </div>
                        ))}
                        <a
                          href={firebaseAuthSettingsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 py-1.5 bg-amber-400 hover:bg-amber-300 text-[#121110] rounded-lg font-bold flex items-center gap-1.5"
                        >
                          <span>Open Firebase Authorized Domains</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <button
                          type="button"
                          disabled={isCheckingDomain}
                          onClick={async () => {
                            setIsCheckingDomain(true);
                            const ok = await checkFirebaseDomainStatus();
                            setIsCheckingDomain(false);
                            if (ok === true) {
                              showToast(`Domain ${unauthorizedDomainHost} is now authorized! Tap Connect Firebase & Update Orders.`, 5000);
                            } else if (ok === false) {
                              showToast(`Still waiting for "${unauthorizedDomainHost}" to appear in Firebase Authorized Domains.`, 4500);
                            }
                          }}
                          className="px-2.5 py-1.5 bg-[#121110] hover:bg-[#2A2622] text-emerald-300 border border-emerald-500/40 rounded-lg font-bold flex items-center gap-1 cursor-pointer disabled:opacity-60"
                        >
                          <RefreshCw className={`w-3 h-3 ${isCheckingDomain ? 'animate-spin' : ''}`} />
                          <span>{isCheckingDomain ? 'Checking...' : 'Re-check Domain'}</span>
                        </button>
                      </div>
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div className="p-3 bg-emerald-950/35 rounded-2xl border border-emerald-500/35 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                <div className="flex items-center gap-2.5">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${firebaseSyncError ? 'bg-amber-400' : 'bg-emerald-400 animate-pulse'}`} />
                  <Cloud className="w-4 h-4 text-emerald-300 shrink-0" />
                  <div>
                    <span className="font-bold text-emerald-200">
                      Firebase Connected: {firebaseUserEmail}
                    </span>
                    <span className="text-emerald-300/80 ml-2 text-[11px]">
                      • Live Sync Active Across Every Founder Panel
                    </span>
                    {firebaseSyncError ? (
                      <div className="text-[11px] text-amber-300 mt-0.5 break-words">{firebaseSyncError}</div>
                    ) : (
                      firebaseStatusMsg && (
                        <div className="text-[11px] text-emerald-300 mt-0.5">{firebaseStatusMsg}</div>
                      )
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleConnectAndRetrieveFirebase}
                    disabled={isConnectingFirebase}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-[11px] transition-colors cursor-pointer flex items-center gap-1.5 disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3 h-3 ${isConnectingFirebase ? 'animate-spin' : ''}`} />
                    <span>{isConnectingFirebase ? 'Retrieving...' : 'Retrieve All Orders'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDisconnectFirebase}
                    className="px-2.5 py-1.5 bg-[#121110]/70 hover:bg-red-950/50 text-[#E8DFD1]/70 hover:text-red-300 border border-white/10 hover:border-red-500/30 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer flex items-center gap-1"
                    title="Disconnect Firebase Google Session"
                  >
                    <CloudOff className="w-3 h-3" />
                    <span>Disconnect</span>
                  </button>
                </div>
              </div>
            )}

            {/* AWAITING CONFIRMATION ALERT BANNER (PREVENTS NEW CUSTOMER ORDERS FROM HIDING BEHIND PAID TAB) */}
            {awaitingPaymentCount > 0 && statusFilter === 'PAID' && !trimmedSearch && (
              <div className="p-3.5 bg-amber-950/45 rounded-2xl border border-amber-500/45 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <div className="flex items-start gap-2.5">
                  <Clock className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold text-amber-200">
                      {awaitingPaymentCount} {awaitingPaymentCount === 1 ? 'Customer Order' : 'Customer Orders'} Awaiting Payment Confirmation
                    </div>
                    <div className="text-[11px] text-amber-200/80 mt-0.5 leading-relaxed">
                      Recent:{' '}
                      {awaitingOrders
                        .slice(0, 3)
                        .map(o => `${o.deliveryAddress.recipientName} (₹${o.total})`)
                        .join(', ')}
                      {awaitingOrders.length > 3 ? ` +${awaitingOrders.length - 3} more` : ''}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('PENDING');
                    if (awaitingOrders[0]) setSelectedOrderId(awaitingOrders[0].id);
                  }}
                  className="px-3.5 py-2 bg-amber-400 hover:bg-amber-300 text-[#121110] font-bold rounded-xl text-[11px] transition-colors cursor-pointer shrink-0"
                >
                  Review &amp; Confirm ({awaitingPaymentCount}) →
                </button>
              </div>
            )}

            {/* 5 PAID-ONLY EXECUTIVE KPI SUMMARY CARDS */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              {/* 1. Total Sales */}
              <div className="bg-gradient-to-br from-[#2A241A] to-[#1A1714] p-3.5 rounded-2xl border border-[#C5A880]/40 col-span-2 sm:col-span-1">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#C5A880] flex items-center justify-between">
                  <span>Total Sales</span>
                  <TrendingUp className="w-3.5 h-3.5 text-[#C5A880]" />
                </div>
                <div className="font-serif text-xl sm:text-2xl font-bold text-white mt-1 tabular-nums">
                  ₹{analytics.totalSales.toLocaleString('en-IN')}
                </div>
                <div className="text-[10px] text-[#8A7463] mt-0.5">Verified paid revenue</div>
              </div>

              {/* 2. Paid Orders */}
              <div
                onClick={() => setStatusFilter('PAID')}
                className="bg-[#23201D] hover:bg-[#292521] p-3.5 rounded-2xl border border-emerald-500/30 cursor-pointer transition-colors"
              >
                <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 flex items-center justify-between">
                  <span>Paid Orders</span>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                </div>
                <div className="font-serif text-xl sm:text-2xl font-bold text-emerald-300 mt-1 tabular-nums">
                  {analytics.successfulPaymentsCount}
                </div>
                <div className="text-[10px] text-emerald-400/80 font-mono mt-0.5">
                  ₹{analytics.successfulPaymentsAmount.toLocaleString('en-IN')} verified
                </div>
              </div>

              {/* 3. Confirmed / Packing */}
              <div
                onClick={() => setStatusFilter('CONFIRMED')}
                className="bg-[#23201D] hover:bg-[#292521] p-3.5 rounded-2xl border border-[#C5A880]/30 cursor-pointer transition-colors"
              >
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#C5A880] flex items-center justify-between">
                  <span>Confirmed</span>
                  <ShieldCheck className="w-3.5 h-3.5 text-[#C5A880]" />
                </div>
                <div className="font-serif text-xl sm:text-2xl font-bold text-white mt-1 tabular-nums">
                  {analytics.deliveryStatusBreakdown.CONFIRMED}
                </div>
                <div className="text-[10px] text-[#8A7463] mt-0.5">Ready to pack &amp; ship</div>
              </div>

              {/* 4. In Transit */}
              <div
                onClick={() => setStatusFilter('DISPATCHED')}
                className="bg-[#23201D] hover:bg-[#292521] p-3.5 rounded-2xl border border-blue-500/30 cursor-pointer transition-colors"
              >
                <div className="text-[10px] font-bold uppercase tracking-wider text-blue-300 flex items-center justify-between">
                  <span>In Transit</span>
                  <Truck className="w-3.5 h-3.5 text-blue-300" />
                </div>
                <div className="font-serif text-xl sm:text-2xl font-bold text-blue-200 mt-1 tabular-nums">
                  {analytics.deliveryStatusBreakdown.DISPATCHED + analytics.deliveryStatusBreakdown.OUT_FOR_DELIVERY}
                </div>
                <div className="text-[10px] text-[#8A7463] mt-0.5">Dispatched + OFD</div>
              </div>

              {/* 5. Delivered */}
              <div
                onClick={() => setStatusFilter('DELIVERED')}
                className="bg-[#23201D] hover:bg-[#292521] p-3.5 rounded-2xl border border-white/10 cursor-pointer transition-colors"
              >
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#E8DFD1] flex items-center justify-between">
                  <span>Delivered</span>
                  <Package className="w-3.5 h-3.5 text-[#C5A880]" />
                </div>
                <div className="font-serif text-xl sm:text-2xl font-bold text-white mt-1 tabular-nums">
                  {analytics.deliveryStatusBreakdown.DELIVERED}
                </div>
                <div className="text-[10px] text-[#8A7463] mt-0.5">Completed orders</div>
              </div>
            </div>

            {/* DELIVERY STATUS BREAKDOWN & FILTER BAR */}
            <div className="p-3 bg-[#23201D] rounded-2xl border border-white/10 flex flex-wrap items-center justify-between gap-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: 'PAID', label: `Paid Customers Only (${analytics.successfulPaymentsCount})` },
                    { key: 'ALL', label: `All Orders (${orders.length})` },
                    { key: 'CONFIRMED', label: `Confirmed (${analytics.deliveryStatusBreakdown.CONFIRMED})` },
                    { key: 'DISPATCHED', label: `Dispatched (${analytics.deliveryStatusBreakdown.DISPATCHED})` },
                    { key: 'OUT_FOR_DELIVERY', label: `Out for Delivery (${analytics.deliveryStatusBreakdown.OUT_FOR_DELIVERY})` },
                    { key: 'DELIVERED', label: `Delivered (${analytics.deliveryStatusBreakdown.DELIVERED})` }
                  ] as Array<{ key: OrderFilterType; label: string }>
                ).map(pill => (
                  <button
                    key={pill.key}
                    type="button"
                    onClick={() => setStatusFilter(pill.key)}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer border ${
                      statusFilter === pill.key
                        ? 'bg-[#C5A880] text-[#121110] border-[#C5A880]'
                        : 'bg-[#121110] text-[#E8DFD1]/70 border-white/10 hover:border-white/30'
                    }`}
                  >
                    {pill.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setStatusFilter('PENDING')}
                  className={`px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer border ${
                    statusFilter === 'PENDING'
                      ? 'bg-amber-400 text-[#121110] border-amber-400'
                      : 'bg-amber-950/40 text-amber-300 border-amber-500/30 hover:border-amber-400'
                  }`}
                >
                  Awaiting Confirmation ({awaitingPaymentCount})
                </button>

                {statusFilter === 'PENDING' && legacyAwaitingCount > 0 && (
                  <button
                    type="button"
                    onClick={handleClearAllUnpaidOrders}
                    disabled={isClearingUnpaid}
                    className="px-2.5 py-1 bg-red-950/60 hover:bg-red-900/70 text-red-200 border border-red-500/40 rounded-lg text-[10px] font-bold uppercase tracking-wider cursor-pointer flex items-center gap-1.5 disabled:opacity-60"
                    title="Clears only older legacy visitors from before today; active awaiting orders stay until removed individually"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>{isClearingUnpaid ? 'Cleaning...' : `Clear Legacy Visitors (${legacyAwaitingCount})`}</span>
                  </button>
                )}
              </div>
            </div>

            {/* ORDERS SPLIT VIEW: LIST + DETAIL INSPECTOR */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-5">

              {/* Orders list on left */}
              <div className="md:col-span-5 space-y-2.5">
                <input
                  type="text"
                  value={orderSearchQuery}
                  onChange={e => setOrderSearchQuery(e.target.value)}
                  placeholder="Search any customer (Paid or Awaiting), phone, order ID..."
                  className="w-full text-xs px-3.5 py-2.5 bg-[#121110] border border-white/15 rounded-xl text-white placeholder-[#8A7463] outline-none focus:border-[#C5A880]"
                />
                {trimmedSearch && (
                  <div className="flex items-center justify-between text-[10px] text-[#C5A880] px-1">
                    <span>Searching across all Paid, Awaiting &amp; Failed orders</span>
                    <button
                      type="button"
                      onClick={() => setOrderSearchQuery('')}
                      className="underline hover:text-white cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                )}

                {filteredOrders.length === 0 ? (
                  <div className="p-6 text-center bg-[#23201D] rounded-2xl border border-white/10 text-xs text-[#8A7463] space-y-3">
                    <div className="font-semibold text-white">
                      {trimmedSearch
                        ? `No order found matching "${trimmedSearch}"`
                        : statusFilter === 'PAID'
                          ? 'No Confirmed Paid Customers Yet'
                          : 'No orders match this view'}
                    </div>
                    <div className="leading-relaxed">
                      {trimmedSearch
                        ? isFirebaseConnected
                          ? 'No synced order matched your search. Re-fetch from Firebase to check for new customer checkouts, or add the order manually if they paid directly.'
                          : 'Orders placed by customers on the live site are stored in Firebase Cloud Sync. Connect Firebase above to retrieve all Paid & Awaiting orders.'
                        : statusFilter === 'PAID'
                          ? 'Only customers whose payment is confirmed appear here — website visitors awaiting payment appear under Awaiting Confirmation.'
                          : orders.length === 0
                            ? 'Confirmed UPI payments will appear here with customer names, phone numbers, and delivery addresses.'
                            : 'Try clearing your search or switching the filter tab above.'}
                    </div>
                    {trimmedSearch ? (
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={handleConnectAndRetrieveFirebase}
                          disabled={isConnectingFirebase}
                          className="px-3.5 py-2 bg-[#C5A880] hover:bg-[#d4b993] text-[#121110] rounded-xl text-[11px] font-bold cursor-pointer transition-colors flex items-center gap-1.5 disabled:opacity-60"
                        >
                          <Cloud className="w-3.5 h-3.5" />
                          <span>
                            {isConnectingFirebase
                              ? 'Syncing Firebase...'
                              : isFirebaseConnected
                                ? 'Re-fetch from Firebase'
                                : 'Connect Firebase & Retrieve'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const looksLikeName = /[a-zA-Z]/.test(trimmedSearch) && !trimmedSearch.toUpperCase().startsWith('HR-');
                            if (looksLikeName) {
                              const formattedName = trimmedSearch.replace(/\b\w/g, c => c.toUpperCase());
                              setManualName(formattedName);
                            } else if (/^\d{10}$/.test(trimmedSearch.replace(/\D/g, ''))) {
                              setManualPhone(trimmedSearch.replace(/\D/g, '').slice(-10));
                            }
                            setManualFormError(null);
                            setShowAddOrderForm(true);
                          }}
                          className="px-3.5 py-2 bg-[#121110] hover:bg-[#2A2622] text-[#C5A880] border border-[#C5A880]/40 rounded-xl text-[11px] font-bold cursor-pointer transition-colors flex items-center gap-1"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Add Order</span>
                        </button>
                      </div>
                    ) : (
                      statusFilter === 'PAID' &&
                      awaitingPaymentCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setStatusFilter('PENDING')}
                          className="mt-1 px-3.5 py-2 bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 rounded-xl text-[11px] font-bold cursor-pointer transition-colors"
                        >
                          Review Awaiting Confirmation ({awaitingPaymentCount}) →
                        </button>
                      )
                    )}
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[430px] overflow-y-auto pr-1">
                    {filteredOrders.map(ord => (
                      <div
                        key={ord.id}
                        onClick={() => handleSelectOrder(ord.id)}
                        className={`p-3.5 rounded-xl border text-left cursor-pointer transition-all ${
                          selectedOrder?.id === ord.id
                            ? 'border-[#C5A880] bg-[#2A2622] shadow'
                            : 'border-white/10 bg-[#1F1C1A] hover:border-white/25'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="font-mono text-xs font-bold text-[#C5A880]">#{ord.id}</span>
                          <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full uppercase ${getStatusBadgeClasses(ord)}`}>
                            {ord.orderStatus.replace(/_/g, ' ')}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <div className="text-xs font-bold text-white truncate">
                            {ord.deliveryAddress.recipientName}
                          </div>
                          <div className="font-serif text-sm font-bold text-white tabular-nums shrink-0">
                            ₹{ord.total}
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-[11px] mt-1">
                          <span className="font-mono text-emerald-400 flex items-center gap-1">
                            <Phone className="w-3 h-3" />
                            <span>{ord.customerPhone}</span>
                          </span>
                          <span className={`text-[10px] font-mono font-bold ${
                            ord.paymentStatus === 'PAID'
                              ? 'text-emerald-400'
                              : ord.paymentStatus === 'FAILED'
                                ? 'text-red-400'
                                : 'text-amber-400'
                          }`}>
                            {ord.paymentStatus}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-[10px] text-[#8A7463] mt-1">
                          <span className="truncate">
                            {ord.items.map(i => `${i.quantity}x ${i.productName}`).join(', ')}
                          </span>
                          <span className="font-mono text-[#E8DFD1]/70 shrink-0">
                            {new Date(ord.createdAt).toLocaleDateString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Selected order detail panel */}
              <div className="md:col-span-7 bg-[#23201D] rounded-2xl p-5 border border-white/10 flex flex-col justify-between space-y-4">
                {selectedOrder ? (
                  <div className="space-y-4">
                    <div className="flex items-start justify-between pb-3 border-b border-white/10 gap-3">
                      <div>
                        <div className="font-mono text-xs text-[#C5A880]">Order #{selectedOrder.id}</div>
                        <h4 className="font-serif text-xl font-bold text-white mt-0.5 flex items-center gap-2">
                          <User className="w-4 h-4 text-[#C5A880]" />
                          <span>{selectedOrder.deliveryAddress.recipientName}</span>
                        </h4>
                        <div className="font-mono text-xs text-emerald-400 mt-0.5 flex items-center gap-1.5">
                          <Phone className="w-3.5 h-3.5" />
                          <span>{selectedOrder.customerPhone}</span>
                        </div>
                      </div>
                      <div className="text-right flex flex-col items-end gap-1.5">
                        <div className="font-serif text-2xl font-bold text-[#C5A880] tabular-nums">
                          ₹{selectedOrder.total}
                        </div>
                        <div className={`text-[10px] font-bold font-mono ${
                          selectedOrder.paymentStatus === 'PAID'
                            ? 'text-emerald-400'
                            : selectedOrder.paymentStatus === 'FAILED'
                              ? 'text-red-400'
                              : 'text-amber-400'
                        }`}>
                          {selectedOrder.paymentStatus} • {selectedOrder.paymentMethod}
                        </div>
                        {confirmDeleteOrderId !== selectedOrder.id && (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteOrderId(selectedOrder.id)}
                            disabled={isDeletingOrder}
                            className="px-2.5 py-1 bg-red-950/70 hover:bg-red-900/80 text-red-200 border border-red-500/40 rounded-lg text-[10px] font-bold cursor-pointer disabled:opacity-60 flex items-center gap-1 transition-colors"
                            title="Delete order permanently from all Founder Panels & Total Sales"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Delete Order</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {confirmDeleteOrderId === selectedOrder.id && (
                      <div className="border border-red-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-red-950/60 rounded-xl p-3 text-xs">
                        <div className="text-[11px] text-red-100 leading-snug">
                          Delete order <strong>#{selectedOrder.id}</strong> permanently from every Founder Panel &amp; remove <strong>₹{selectedOrder.total.toLocaleString('en-IN')}</strong> from Total Sales?
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteOrderId(null)}
                            disabled={isDeletingOrder}
                            className="px-2.5 py-1 bg-[#121110] hover:bg-[#23201D] text-[#E8DFD1] border border-white/15 rounded-lg text-[10px] font-bold cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteAnyOrder(selectedOrder.id)}
                            disabled={isDeletingOrder}
                            className="px-2.5 py-1 bg-red-600 hover:bg-red-500 text-white rounded-lg text-[10px] font-bold cursor-pointer disabled:opacity-60 flex items-center gap-1"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>{isDeletingOrder ? 'Deleting...' : 'Yes, Delete'}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* UPI PAYMENT VERIFICATION STATUS CARD */}
                    {selectedOrder.paymentStatus === 'PAID' ? (
                      <div className="p-3.5 rounded-xl bg-emerald-950/40 border border-emerald-500/40 space-y-2 text-xs">
                        <div className="flex items-center justify-between text-emerald-300 font-bold gap-2 flex-wrap">
                          <span className="flex items-center gap-1.5">
                            <ShieldCheck className="w-4 h-4 text-emerald-400" />
                            <span>UPI Payment Verified &amp; Confirmed</span>
                          </span>
                          <span className="text-[10px] font-mono bg-emerald-900/70 px-2 py-0.5 rounded">PAID</span>
                        </div>
                        <div className="text-[11px] font-mono text-emerald-200/80 flex flex-wrap gap-x-4 gap-y-1">
                          <span>Status: <strong>Confirmed by Founder</strong></span>
                          <span>UPI ID: {cfgUpiId || USER_UPI_ID}</span>
                        </div>
                      </div>
                    ) : selectedOrder.paymentStatus === 'FAILED' || selectedOrder.orderStatus === 'PAYMENT_FAILED' ? (
                      <div className="p-3.5 rounded-xl bg-red-950/40 border border-red-500/40 space-y-2 text-xs">
                        <div className="flex items-center justify-between text-red-300 font-bold gap-2">
                          <span className="flex items-center gap-1.5">
                            <XCircle className="w-4 h-4 text-red-400" />
                            <span>Payment Failed / Not Received</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => handleDeleteUnpaidOrder(selectedOrder.id)}
                            disabled={isDeletingUnpaid}
                            className="px-2.5 py-1 bg-[#121110] hover:bg-red-900 text-red-200 border border-red-500/40 rounded-lg text-[10px] font-bold cursor-pointer disabled:opacity-60 flex items-center gap-1"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>{isDeletingUnpaid ? 'Removing...' : 'Remove Visitor'}</span>
                          </button>
                        </div>
                        <div className="text-[11px] text-red-200/90">
                          Reason: <strong>{selectedOrder.paymentFailureReason || 'No UPI payment received'}</strong>
                        </div>
                      </div>
                    ) : (
                      <div className="p-3.5 rounded-xl bg-amber-950/40 border border-amber-500/40 space-y-3 text-xs">
                        <div className="flex items-center justify-between text-amber-300 font-bold gap-2 flex-wrap">
                          <span className="flex items-center gap-1.5">
                            <Clock className="w-4 h-4 text-amber-400" />
                            <span>Awaiting Your Confirmation (₹{selectedOrder.total})</span>
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleMarkPaymentFailed(selectedOrder.id)}
                              disabled={isMarkingFailed}
                              className="px-2.5 py-1 bg-red-950/80 hover:bg-red-900 text-red-200 border border-red-500/40 rounded-lg text-[10px] font-bold cursor-pointer disabled:opacity-60"
                            >
                              {isMarkingFailed ? 'Updating...' : 'Mark Failed'}
                            </button>
                            {confirmDismissOrderId !== selectedOrder.id && (
                              <button
                                type="button"
                                onClick={() => setConfirmDismissOrderId(selectedOrder.id)}
                                disabled={isDeletingUnpaid}
                                className="px-2.5 py-1 bg-[#121110] hover:bg-red-950 text-[#E8DFD1] border border-white/15 rounded-lg text-[10px] font-bold cursor-pointer disabled:opacity-60 flex items-center gap-1"
                                title="Remove this order from the awaiting list across all Founder Panels"
                              >
                                <Trash2 className="w-3 h-3 text-red-300" />
                                <span>Remove</span>
                              </button>
                            )}
                          </div>
                        </div>
                        {confirmDismissOrderId === selectedOrder.id && (
                          <div className="p-2.5 rounded-lg bg-red-950/60 border border-red-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-red-100">
                            <span>Permanently remove awaiting order <strong>#{selectedOrder.id}</strong> across all Founder Panels?</span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => setConfirmDismissOrderId(null)}
                                className="px-2.5 py-1 bg-[#121110] text-[#E8DFD1] border border-white/15 rounded-md text-[10px] font-bold cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDismissOrderId(null);
                                  void handleDeleteUnpaidOrder(selectedOrder.id);
                                }}
                                disabled={isDeletingUnpaid}
                                className="px-2.5 py-1 bg-red-600 hover:bg-red-500 text-white rounded-md text-[10px] font-bold cursor-pointer disabled:opacity-60"
                              >
                                {isDeletingUnpaid ? 'Removing...' : 'Yes, Remove'}
                              </button>
                            </div>
                          </div>
                        )}
                        <div className="text-[11px] text-amber-200/85 leading-relaxed">
                          Received <strong>₹{selectedOrder.total}</strong> on <strong>{cfgUpiId || USER_UPI_ID}</strong>? This customer stays in your Awaiting List across every Founder Panel until you confirm payment or remove them.
                        </div>

                        <button
                          type="button"
                          onClick={() => handleVerifyUpiPayment(selectedOrder.id)}
                          disabled={isVerifyingUtr}
                          className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold uppercase tracking-wider rounded-xl transition-colors cursor-pointer disabled:opacity-60 shadow-md flex items-center justify-center gap-2"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>
                            {isVerifyingUtr
                              ? 'Confirming Order...'
                              : `I Received ₹${selectedOrder.total} — Confirm Order`}
                          </span>
                        </button>
                      </div>
                    )}

                    {/* Customer & Shipping details */}
                    <div className="text-xs space-y-1.5 bg-[#1A1816] p-3.5 rounded-xl border border-white/5">
                      <div><strong>Customer Name:</strong> {selectedOrder.deliveryAddress.recipientName}</div>
                      <div><strong>Phone Number:</strong> <span className="font-mono text-emerald-400">{selectedOrder.customerPhone}</span></div>
                      <div><strong>Delivery Address:</strong> {selectedOrder.deliveryAddress.streetAddress}, {selectedOrder.deliveryAddress.city} - {selectedOrder.deliveryAddress.pincode} ({selectedOrder.deliveryAddress.state})</div>
                      <div><strong>Billing Breakdown:</strong> Subtotal ₹{selectedOrder.subtotal} • Shipping {selectedOrder.shipping === 0 ? 'FREE' : `₹${selectedOrder.shipping}`} • Total <strong className="text-[#C5A880]">₹{selectedOrder.total}</strong></div>
                      <div><strong>Payment Method:</strong> <span className="font-mono text-[#C5A880]">{selectedOrder.paymentMethod}</span>{selectedOrder.paymentDetailNote ? <span className="text-[#E8DFD1]/85"> ({selectedOrder.paymentDetailNote})</span> : null}</div>
                      <div><strong>AWB Tracking:</strong> <span className="font-mono text-[#C5A880]">{selectedOrder.trackingNumber}</span></div>
                      <div><strong>Order Timestamp:</strong> {new Date(selectedOrder.createdAt).toLocaleString('en-IN')}</div>
                    </div>

                    {/* One-time WhatsApp prompt shown ONLY right while confirming an order */}
                    {justVerifiedOrderId === selectedOrder.id &&
                      selectedOrder.paymentStatus === 'PAID' &&
                      !whatsappPromptDoneIds.includes(selectedOrder.id) && (
                        <div className="p-3 rounded-2xl bg-emerald-950/40 border border-emerald-500/50 shadow-lg space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-[11px] font-bold text-emerald-300 flex items-center gap-1.5">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                              <span>Order Confirmed &amp; Saved! Send WhatsApp details (one-time):</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => markWhatsappPromptDone(selectedOrder.id)}
                              className="text-[10px] font-bold text-[#8A7463] hover:text-white px-2 py-0.5 rounded border border-white/10 cursor-pointer shrink-0"
                            >
                              Done
                            </button>
                          </div>

                          <a
                            href={`https://wa.me/${getCleanPhone(selectedOrder.customerPhone)}?text=${encodeURIComponent(
                              getCustomerThankYouMessage(selectedOrder)
                            )}`}
                            target="_blank"
                            rel="noreferrer"
                            onClick={() => markWhatsappPromptDone(selectedOrder.id)}
                            className="w-full py-2.5 bg-[#25D366] hover:bg-[#1EBE5D] text-white text-xs font-bold uppercase tracking-wider rounded-xl flex items-center justify-center gap-2 transition-all shadow-md cursor-pointer"
                          >
                            <Send className="w-4 h-4" />
                            <span>Send Thank You Message to Customer ({selectedOrder.customerPhone})</span>
                          </a>
                        </div>
                      )}

                    {/* Items list */}
                    <div>
                      <div className="text-xs font-bold text-[#8A7463] uppercase tracking-wider mb-2">
                        Products in Order
                      </div>
                      <div className="space-y-2">
                        {selectedOrder.items.map((it, idx) => (
                          <div key={idx} className="flex justify-between items-center bg-[#1A1816] p-2.5 rounded-lg border border-white/5 text-xs">
                            <div>
                              <span className="font-bold text-white">{it.quantity}x {it.productName}</span>
                              <span className="text-[#8A7463] ml-2">({it.variantLabel})</span>
                            </div>
                            <span className="font-mono font-bold text-[#C5A880]">₹{it.price * it.quantity}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Delivery Status Update Flow */}
                    <div className="pt-3 border-t border-white/10">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-bold text-[#8A7463] uppercase tracking-wider">
                          Delivery Status Control
                        </span>
                        {selectedOrder.paymentStatus !== 'PAID' && (
                          <span className="text-[10px] text-amber-400 flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3" />
                            <span>Dispatch locked until PAID</span>
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {(['CONFIRMED', 'DISPATCHED', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const).map(st => {
                          const disabled = selectedOrder.paymentStatus !== 'PAID';
                          return (
                            <button
                              key={st}
                              type="button"
                              disabled={disabled}
                              onClick={() => handleStatusChange(selectedOrder.id, st)}
                              className={`py-1.5 px-3 text-[10px] font-bold rounded-lg border transition-all ${
                                selectedOrder.orderStatus === st
                                  ? 'bg-[#C5A880] text-[#121110] border-[#C5A880]'
                                  : disabled
                                    ? 'bg-[#1A1816]/40 text-[#8A7463]/40 border-white/5 cursor-not-allowed'
                                    : 'bg-[#1A1816] text-[#E8DFD1]/80 border-white/10 hover:border-[#C5A880]/60 cursor-pointer'
                              }`}
                            >
                              {st.replace(/_/g, ' ')}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                  </div>
                ) : (
                  <div className="text-center py-14 text-xs text-[#8A7463] space-y-2">
                    <div className="font-semibold text-[#E8DFD1]">
                      {statusFilter === 'PAID'
                        ? 'Showing Paid Customers Only'
                        : 'No order selected'}
                    </div>
                    <div className="max-w-sm mx-auto leading-relaxed">
                      {statusFilter === 'PAID'
                        ? 'Select a verified paid customer on the left to view full delivery details and send Thank You WhatsApp updates. Non-paying visitors are hidden.'
                        : 'Select an order to inspect customer phone, UPI verification, and delivery status.'}
                    </div>
                  </div>
                )}
              </div>

            </div>

            {/* PER-ORDER SALES & REVENUE TOTALS LEDGER */}
            <div className="bg-[#23201D] p-4 sm:p-5 rounded-2xl border border-white/10 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-white/10">
                <div>
                  <h4 className="font-serif text-base sm:text-lg font-bold text-white flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-[#C5A880]" />
                    <span>Per-Order Sales &amp; Totals Breakdown</span>
                  </h4>
                  <p className="text-[11px] text-[#8A7463] mt-0.5">
                    {statusFilter === 'PAID'
                      ? 'Showing verified PAID customers only. Tap any row to inspect.'
                      : 'Filtered orders breakdown and cumulative sales summary. Tap any row to inspect.'}
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap self-start sm:self-auto">
                  {filteredOrders.length > 0 && (
                    <a
                      href={`https://wa.me/${getCleanPhone(ADMIN_PHONE)}?text=${encodeURIComponent(
                        getAllOrdersSummaryMessage(filteredOrders)
                      )}`}
                      target="_blank"
                      rel="noreferrer"
                      className="px-3 py-1.5 bg-[#25D366] hover:bg-[#1EBE5D] text-white text-[11px] font-bold rounded-xl flex items-center gap-1.5 transition-colors shadow cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>
                        {statusFilter === 'PAID' ? 'Forward Paid Customers to WhatsApp' : 'Forward Listed Orders to WhatsApp'}
                      </span>
                    </a>
                  )}
                  <div className="text-xs font-mono text-[#C5A880] bg-[#121110] px-3 py-1.5 rounded-xl border border-[#C5A880]/30">
                    {statusFilter === 'PAID'
                      ? `${filteredOrders.length} Paid Customer${filteredOrders.length === 1 ? '' : 's'}`
                      : `Showing ${filteredOrders.length} Orders`}
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-white/10">
                <table className="w-full text-left text-xs text-[#E8DFD1]">
                  <thead className="bg-[#121110] text-[#C5A880] uppercase tracking-wider text-[10px] font-mono border-b border-white/10">
                    <tr>
                      <th className="py-3 px-3">Order #</th>
                      <th className="py-3 px-3">Date</th>
                      <th className="py-3 px-3">Customer &amp; Phone</th>
                      <th className="py-3 px-3">Items</th>
                      <th className="py-3 px-3 text-right">Subtotal</th>
                      <th className="py-3 px-3 text-right">Shipping</th>
                      <th className="py-3 px-3 text-right">Order Total</th>
                      <th className="py-3 px-3">Payment Status</th>
                      <th className="py-3 px-3">Delivery Status</th>
                      <th className="py-3 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {filteredOrders.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="py-8 text-center text-xs text-[#8A7463]">
                          {statusFilter === 'PAID'
                            ? 'No verified PAID customers in this view — non-paying visitors are hidden.'
                            : 'No orders match the current filter.'}
                        </td>
                      </tr>
                    ) : (
                      filteredOrders.map(ord => (
                        <tr
                          key={`ledger-${ord.id}`}
                          onClick={() => handleSelectOrder(ord.id)}
                          className={`cursor-pointer transition-colors ${
                            selectedOrder?.id === ord.id ? 'bg-[#C5A880]/10' : 'hover:bg-white/5'
                          }`}
                        >
                          <td className="py-2.5 px-3 font-mono font-bold text-[#C5A880] whitespace-nowrap">
                            #{ord.id}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-[#E8DFD1]/80 whitespace-nowrap">
                            {new Date(ord.createdAt).toLocaleDateString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric'
                            })}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-semibold text-white">{ord.deliveryAddress.recipientName}</div>
                            <div className="font-mono text-[10px] text-emerald-400">{ord.customerPhone}</div>
                          </td>
                          <td className="py-2.5 px-3 max-w-[220px] truncate text-[#E8DFD1]/90">
                            {ord.items.map(i => `${i.quantity}x ${i.productName}`).join(', ')}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                            ₹{ord.subtotal.toLocaleString('en-IN')}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap text-[#8A7463]">
                            {ord.shipping === 0 ? 'FREE' : `₹${ord.shipping.toLocaleString('en-IN')}`}
                          </td>
                          <td className="py-2.5 px-3 text-right font-serif font-bold text-white tabular-nums whitespace-nowrap">
                            ₹{ord.total.toLocaleString('en-IN')}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded ${
                                ord.paymentStatus === 'PAID'
                                  ? 'bg-emerald-900/60 text-emerald-300'
                                  : ord.paymentStatus === 'FAILED'
                                    ? 'bg-red-900/60 text-red-300'
                                    : 'bg-amber-900/60 text-amber-300'
                              }`}
                            >
                              {ord.paymentStatus}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${getStatusBadgeClasses(ord)}`}>
                              {ord.orderStatus.replace(/_/g, ' ')}
                            </span>
                          </td>
                          <td
                            className="py-2.5 px-3 text-right whitespace-nowrap"
                            onClick={e => e.stopPropagation()}
                          >
                            {confirmDeleteOrderId === ord.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteOrderId(null)}
                                  disabled={isDeletingOrder}
                                  className="px-2 py-1 bg-[#121110] hover:bg-[#23201D] text-[#E8DFD1] border border-white/15 rounded text-[10px] font-bold cursor-pointer"
                                >
                                  No
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteAnyOrder(ord.id)}
                                  disabled={isDeletingOrder}
                                  className="px-2 py-1 bg-red-600 hover:bg-red-500 text-white rounded text-[10px] font-bold cursor-pointer disabled:opacity-60"
                                >
                                  {isDeletingOrder ? '...' : 'Yes'}
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteOrderId(ord.id)}
                                disabled={isDeletingOrder}
                                className="px-2 py-1 bg-red-950/60 hover:bg-red-900/80 text-red-200 border border-red-500/35 rounded text-[10px] font-bold cursor-pointer disabled:opacity-60 inline-flex items-center gap-1"
                                title={`Delete order #${ord.id} permanently`}
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Delete</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {/* Cumulative Totals Summary Bar (Paid-Only Metrics) */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 pt-1 text-xs">
                <div className="bg-[#121110] p-3 rounded-xl border border-white/10">
                  <div className="text-[10px] uppercase tracking-wider text-[#8A7463]">Paid Customers</div>
                  <div className="font-serif text-lg font-bold text-white mt-0.5 tabular-nums">
                    {analytics.successfulPaymentsCount}
                  </div>
                </div>
                <div className="bg-[#121110] p-3 rounded-xl border border-emerald-500/30">
                  <div className="text-[10px] uppercase tracking-wider text-emerald-400">Verified Paid Sales</div>
                  <div className="font-serif text-lg font-bold text-emerald-300 mt-0.5 tabular-nums">
                    ₹{analytics.totalSales.toLocaleString('en-IN')}
                  </div>
                </div>
                <div className="bg-[#121110] p-3 rounded-xl border border-[#C5A880]/30">
                  <div className="text-[10px] uppercase tracking-wider text-[#C5A880]">Confirmed / Packing</div>
                  <div className="font-serif text-lg font-bold text-white mt-0.5 tabular-nums">
                    {analytics.deliveryStatusBreakdown.CONFIRMED}
                  </div>
                </div>
                <div className="bg-[#121110] p-3 rounded-xl border border-blue-500/30">
                  <div className="text-[10px] uppercase tracking-wider text-blue-300">In Transit</div>
                  <div className="font-serif text-lg font-bold text-blue-200 mt-0.5 tabular-nums">
                    {analytics.deliveryStatusBreakdown.DISPATCHED + analytics.deliveryStatusBreakdown.OUT_FOR_DELIVERY}
                  </div>
                </div>
                <div className="bg-[#121110] p-3 rounded-xl border border-white/15 col-span-2 sm:col-span-1">
                  <div className="text-[10px] uppercase tracking-wider text-[#E8DFD1]">Delivered</div>
                  <div className="font-serif text-lg font-bold text-[#C5A880] mt-0.5 tabular-nums">
                    {analytics.deliveryStatusBreakdown.DELIVERED}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ================= TAB 2: PRODUCT-WISE SALES ANALYTICS ================= */}
        {activeTab === 'products' && (
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-white/10">
              <div>
                <h4 className="font-serif text-xl font-bold text-white flex items-center gap-2">
                  <BarChart3 className="w-5 h-5 text-[#C5A880]" />
                  <span>Product-Wise Sales & Revenue Breakdown</span>
                </h4>
                <p className="text-xs text-[#8A7463] mt-0.5">
                  Units sold and revenue calculated exclusively from verified PAID orders.
                </p>
              </div>
              <div className="text-xs font-mono text-[#C5A880] bg-[#121110] px-3 py-1.5 rounded-xl border border-[#C5A880]/30">
                Total Verified Revenue: <strong className="text-emerald-400">₹{analytics.totalSales.toLocaleString('en-IN')}</strong>
              </div>
            </div>

            {/* Product Metric Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {catalogProductMetrics.map(prod => {
                const sharePct = analytics.totalSales > 0 ? Math.round((prod.revenue / analytics.totalSales) * 100) : 0;
                const barWidth = Math.round((prod.revenue / maxProductRevenue) * 100);
                return (
                  <div key={prod.productId} className="bg-[#23201D] p-5 rounded-2xl border border-white/10 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        {prod.image && (
                          <img
                            src={prod.image}
                            alt={prod.productName}
                            className="w-12 h-14 rounded-xl object-cover border border-[#C5A880]/30 shrink-0 bg-[#121110]"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[10px] font-mono font-bold bg-[#121110] text-[#C5A880] px-1.5 py-0.5 rounded border border-[#C5A880]/30">
                              #{prod.rank}
                            </span>
                            <span className="text-[10px] font-mono text-[#8A7463]">{prod.size}</span>
                          </div>
                          <h5 className="font-serif text-base font-bold text-white mt-1 leading-snug">
                            {prod.productName}
                          </h5>
                          {prod.price > 0 && (
                            <div className="flex items-center gap-2 mt-1 text-xs font-mono">
                              <span className="font-bold text-[#C5A880]">₹{prod.price.toLocaleString('en-IN')}</span>
                              <span className="line-through text-[#8A7463] text-[11px]">₹{prod.mrp.toLocaleString('en-IN')}</span>
                              <span className="text-[10px] font-bold text-emerald-300 bg-emerald-950/60 px-1.5 py-0.5 rounded">
                                {prod.discountPct}% OFF
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                      <span className="text-[11px] font-mono font-bold bg-[#121110] text-[#C5A880] px-2 py-1 rounded-lg border border-[#C5A880]/30 shrink-0">
                        {sharePct}% share
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5 text-xs">
                      <div className="bg-[#121110] p-2.5 rounded-xl border border-white/5">
                        <div className="text-[10px] text-[#8A7463] uppercase">Verified Revenue</div>
                        <div className="font-serif text-lg font-bold text-emerald-400 mt-0.5">
                          ₹{prod.revenue.toLocaleString('en-IN')}
                        </div>
                      </div>
                      <div className="bg-[#121110] p-2.5 rounded-xl border border-white/5">
                        <div className="text-[10px] text-[#8A7463] uppercase">Units Sold</div>
                        <div className="font-serif text-lg font-bold text-white mt-0.5">
                          {prod.unitsSold} pcs
                        </div>
                      </div>
                    </div>

                    <div className="w-full h-2 bg-[#121110] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-[#C5A880] to-emerald-400 rounded-full transition-all"
                        style={{ width: `${barWidth}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-[#8A7463] font-mono pt-1">
                      <span>Paid Orders: <strong className="text-white">{prod.paidOrdersCount}</strong></span>
                      <span>Pending: <strong className="text-amber-300">{prod.pendingUnits}</strong></span>
                      <span>Failed: <strong className="text-red-300">{prod.failedUnits}</strong></span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Product-Wise Table */}
            <div className="bg-[#23201D] p-5 rounded-2xl border border-white/10">
              <div className="text-xs font-bold uppercase tracking-wider text-white mb-3">
                Product Performance &amp; Live Catalog Pricing Ledger ({catalogProductMetrics.length} Products)
              </div>
              <div className="overflow-x-auto rounded-xl border border-white/10">
                <table className="w-full text-left text-xs text-[#E8DFD1]">
                  <thead className="bg-[#121110] text-[#C5A880] uppercase tracking-wider text-[10px] font-mono border-b border-white/10">
                    <tr>
                      <th className="py-3 px-4">#</th>
                      <th className="py-3 px-4">Product Name</th>
                      <th className="py-3 px-4">Size</th>
                      <th className="py-3 px-4">Live Price (MRP)</th>
                      <th className="py-3 px-4">Units Sold (Paid)</th>
                      <th className="py-3 px-4">Paid Orders</th>
                      <th className="py-3 px-4">Pending</th>
                      <th className="py-3 px-4">Failed</th>
                      <th className="py-3 px-4 text-right">Net Revenue (INR)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {catalogProductMetrics.map(prod => (
                      <tr key={prod.productId} className="hover:bg-white/5">
                        <td className="py-3 px-4 font-mono text-[#C5A880] font-bold">{prod.rank}</td>
                        <td className="py-3 px-4 font-semibold text-white">
                          <div className="flex items-center gap-2.5">
                            {prod.image && (
                              <img
                                src={prod.image}
                                alt={prod.productName}
                                className="w-8 h-9 rounded-md object-cover border border-white/10 shrink-0"
                              />
                            )}
                            <span>{prod.productName}</span>
                          </div>
                        </td>
                        <td className="py-3 px-4 font-mono text-[#8A7463] whitespace-nowrap">{prod.size}</td>
                        <td className="py-3 px-4 font-mono whitespace-nowrap">
                          {prod.price > 0 ? (
                            <span>
                              <strong className="text-[#C5A880]">₹{prod.price}</strong>{' '}
                              <span className="line-through text-[#8A7463] text-[10px]">₹{prod.mrp}</span>{' '}
                              <span className="text-emerald-300 text-[10px]">({prod.discountPct}%)</span>
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono">{prod.unitsSold}</td>
                        <td className="py-3 px-4 font-mono text-emerald-300">{prod.paidOrdersCount}</td>
                        <td className="py-3 px-4 font-mono text-amber-300">{prod.pendingUnits}</td>
                        <td className="py-3 px-4 font-mono text-red-300">{prod.failedUnits}</td>
                        <td className="py-3 px-4 font-serif font-bold text-emerald-400 text-right">
                          ₹{prod.revenue.toLocaleString('en-IN')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ================= TAB 3: OWNER ALERTS & UPI BRIDGE ================= */}
        {activeTab === 'webhooks' && (
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
            {/* UPI ID & SCANNER SETTINGS (RESOLVES BANK/QR LIMIT EXCEEDED) */}
            <form
              onSubmit={handleSaveUpiConfig}
              className="bg-[#23201D] p-5 rounded-2xl border border-[#C5A880]/40 space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <QrCode className="w-5 h-5 text-[#C5A880]" />
                    <h4 className="font-serif text-lg font-bold text-white">
                      UPI ID &amp; Scanner Settings (Fix &ldquo;Limit Exceeded&rdquo;)
                    </h4>
                  </div>
                  <p className="text-xs text-[#E8DFD1]/80 mt-1 leading-relaxed">
                    <strong>Why &ldquo;Limit Exceeded&rdquo; happens:</strong> Personal UPI IDs (<code className="font-mono text-[#C5A880]">@okhdfcbank</code>) have a strict HDFC/NPCI cap (20 incoming P2P transfers per 24h, plus ₹2,000/day caps on Gallery QR screenshots &amp; browser links). To remove this permanently, replace the Primary UPI ID below with a free <strong>Google Pay for Business / Paytm Business / PhonePe Business UPI ID</strong>, or add a <strong>Backup UPI ID</strong> + <strong>UPI Mobile Number</strong>.
                  </p>
                </div>
              </div>

              {upiConfigError && (
                <div className="p-3 bg-red-950/60 border border-red-500/40 rounded-xl text-xs text-red-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
                  <span>{upiConfigError}</span>
                </div>
              )}

              {upiConfigMsg && (
                <div className="p-3 bg-emerald-950/60 border border-emerald-500/40 rounded-xl text-xs text-emerald-200 flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{upiConfigMsg}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
                <div>
                  <label className="block text-[11px] font-semibold text-[#C5A880] mb-1">
                    Primary UPI ID (Personal or Business Merchant) *
                  </label>
                  <input
                    type="text"
                    value={cfgUpiId}
                    onChange={e => setCfgUpiId(e.target.value)}
                    placeholder="e.g. guddan1102@okhdfcbank or merchant@paytm"
                    className="w-full px-3.5 py-2.5 bg-[#121110] border border-white/15 rounded-xl text-white font-mono outline-none focus:border-[#C5A880]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#C5A880] mb-1">
                    Account Holder / Store Name *
                  </label>
                  <input
                    type="text"
                    value={cfgUpiName}
                    onChange={e => setCfgUpiName(e.target.value)}
                    placeholder="e.g. Ssanchi Agarwal or HAIROLOGY"
                    className="w-full px-3.5 py-2.5 bg-[#121110] border border-white/15 rounded-xl text-white outline-none focus:border-[#C5A880]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#E8DFD1] mb-1">
                    Backup UPI ID (Shown as 1-Tap Fallback in Checkout)
                  </label>
                  <input
                    type="text"
                    value={cfgBackupUpiId}
                    onChange={e => setCfgBackupUpiId(e.target.value)}
                    placeholder="e.g. secondaccount@ybl or business@okicici"
                    className="w-full px-3.5 py-2.5 bg-[#121110] border border-white/15 rounded-xl text-white font-mono outline-none focus:border-[#C5A880]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#E8DFD1] mb-1">
                    Backup Account Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={cfgBackupUpiName}
                    onChange={e => setCfgBackupUpiName(e.target.value)}
                    placeholder="e.g. HAIROLOGY Official"
                    className="w-full px-3.5 py-2.5 bg-[#121110] border border-white/15 rounded-xl text-white outline-none focus:border-[#C5A880]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-[#E8DFD1] mb-1">
                    UPI Mobile Number (Optional — lets customers pay via phone number in GPay/PhonePe)
                  </label>
                  <input
                    type="text"
                    value={cfgUpiMobileNumber}
                    onChange={e => setCfgUpiMobileNumber(e.target.value)}
                    placeholder="e.g. 8104559706"
                    className="w-full px-3.5 py-2.5 bg-[#121110] border border-white/15 rounded-xl text-white font-mono outline-none focus:border-[#C5A880]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-[#C5A880] mb-1.5">
                    Scanner QR Mode
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setCfgQrMode('standard')}
                      className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                        cfgQrMode === 'standard'
                          ? 'bg-[#121110] border-[#C5A880] text-white'
                          : 'bg-[#121110]/50 border-white/10 text-[#E8DFD1]/70 hover:border-white/25'
                      }`}
                    >
                      <div className="font-bold text-xs text-[#C5A880]">
                        Standard Open-Amount QR (Recommended)
                      </div>
                      <div className="text-[11px] text-[#E8DFD1]/75 mt-0.5 leading-snug">
                        Fixes scan failures &amp; &ldquo;Limit Exceeded&rdquo; on personal UPI IDs (@okhdfcbank).
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setCfgQrMode('auto_amount')}
                      className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                        cfgQrMode === 'auto_amount'
                          ? 'bg-[#121110] border-[#C5A880] text-white'
                          : 'bg-[#121110]/50 border-white/10 text-[#E8DFD1]/70 hover:border-white/25'
                      }`}
                    >
                      <div className="font-bold text-xs text-white">
                        Auto-Fill Exact Order Amount QR
                      </div>
                      <div className="text-[11px] text-[#E8DFD1]/75 mt-0.5 leading-snug">
                        Only for Business/Merchant UPI IDs (GPay Business / Paytm Business).
                      </div>
                    </button>
                  </div>
                </div>
              </div>

              <button
                type="submit"
                disabled={isSavingUpiConfig}
                className="px-4 py-2.5 bg-[#C5A880] hover:bg-[#B39265] text-[#121110] text-xs font-bold uppercase tracking-wider rounded-xl cursor-pointer transition-colors disabled:opacity-60"
              >
                {isSavingUpiConfig ? 'Saving UPI Settings...' : 'Save UPI & Scanner Settings'}
              </button>
            </form>

            <div className="bg-[#23201D] p-5 rounded-2xl border border-white/10">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Bell className="w-5 h-5 text-[#C5A880]" />
                  <h4 className="font-serif text-lg font-bold text-white">
                    UPI Verification &amp; Founder Alert Bridge
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={handleTestWebhook}
                  className="px-3 py-1.5 bg-[#C5A880] text-[#121110] text-xs font-bold rounded-lg hover:bg-[#B39265] cursor-pointer"
                >
                  Send Test Ping
                </button>
              </div>

              <p className="text-xs text-[#E8DFD1]/80 leading-relaxed mb-4">
                Payments arrive directly on your connected UPI ID <code className="font-mono text-[#C5A880]">{cfgUpiId || USER_UPI_ID}</code>. Order alerts are formatted for your WhatsApp number <strong>{ADMIN_PHONE}</strong> and can trigger silent background alerts when configured in your server Secrets.
              </p>

              <div className="bg-[#121110] p-4 rounded-xl border border-[#C5A880]/30 font-mono text-xs text-[#C5A880] space-y-1 select-all">
                <div className="text-[#8A7463]">Live Order Notification Preview ({ADMIN_PHONE}):</div>
                <div className="text-emerald-400">🛍️ HAIROLOGY ORDER DETAILS: #{selectedOrder?.id || 'HR-2026-0001'}</div>
                <div>Payment Method: {selectedOrder?.paymentMethod || 'UPI_QR'}</div>
                <div>Total: ₹{selectedOrder?.total || 1299} ({selectedOrder?.paymentStatus || 'PAID'})</div>
                <div>Customer: {selectedOrder?.deliveryAddress.recipientName || 'Customer Name'} ({selectedOrder?.customerPhone || '+91 XXXXXXXXXX'})</div>
              </div>

              {selectedOrder && (
                <a
                  href={`https://wa.me/${getCleanPhone(ADMIN_PHONE)}?text=${encodeURIComponent(
                    getOwnerOrderDetailsMessage(selectedOrder)
                  )}`}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-4 w-full py-2.5 bg-[#25D366] hover:bg-[#1EBE5D] text-white text-xs font-bold uppercase tracking-wider rounded-xl flex items-center justify-center gap-2 transition-all shadow cursor-pointer"
                >
                  <Send className="w-4 h-4" />
                  <span>Send Order #{selectedOrder.id} Details to My Number ({ADMIN_PHONE})</span>
                </a>
              )}
            </div>

            <div className="bg-[#23201D] p-5 rounded-2xl border border-[#C5A880]/30 space-y-3">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#C5A880]" />
                <h4 className="font-serif text-base font-bold text-white">
                  Founder-Only Order Confirmation (Optional GPay Alert Bridge)
                </h4>
              </div>
              <p className="text-xs text-[#E8DFD1]/80 leading-relaxed">
                Orders are confirmed <strong>only when you tap &ldquo;I Received ₹... — Confirm Order&rdquo;</strong> inside this Founder Panel. If you link an Android notification forwarder (like MacroDroid) to the endpoint below, it will highlight incoming GPay payments under <strong>Awaiting Confirmation</strong> for your final approval:
              </p>
              <div className="bg-[#121110] p-3.5 rounded-xl border border-white/10 font-mono text-[11px] text-[#E8DFD1] space-y-1.5 overflow-x-auto">
                <div>
                  <span className="text-[#8A7463]">POST Webhook URL: </span>
                  <span className="text-emerald-400 select-all">
                    {typeof window !== 'undefined' ? window.location.origin : ''}/api/upi/auto-confirm-webhook
                  </span>
                </div>
                <div>
                  <span className="text-[#8A7463]">Header: </span>
                  <span className="text-[#C5A880]">x-webhook-secret: YOUR_PRIVATE_WEBHOOK_SECRET</span>
                </div>
                <div>
                  <span className="text-[#8A7463]">JSON Body: </span>
                  <span className="text-white">{`{"text": "{notification_text}"}`}</span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div className="bg-[#23201D] p-4 rounded-xl border border-white/10">
                <div className="font-bold text-[#C5A880] mb-1">Founder Phone Contact</div>
                <div className="font-mono text-white text-sm">{ADMIN_PHONE}</div>
                <div className="text-[11px] text-[#8A7463] mt-1">Order verification &amp; owner alerts</div>
              </div>

              <div className="bg-[#23201D] p-4 rounded-xl border border-white/10">
                <div className="font-bold text-[#C5A880] mb-1">Active Storefront UPI ID</div>
                <div className="font-mono text-white text-sm">{cfgUpiId || USER_UPI_ID}</div>
                <div className="text-[11px] text-[#8A7463] mt-1">
                  {cfgQrMode === 'auto_amount'
                    ? 'Auto-Fill QR & app links pre-fill exact cart amount'
                    : 'Open-Amount Standard UPI QR & app links prevent Limit Exceeded errors'}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ================= TAB 5: DATABASE SCHEMA ================= */}
        {activeTab === 'schema' && (
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
            <div className="text-xs text-[#E8DFD1]/80">
              System Database Architecture (Orders + UPI Verification Ledger):
            </div>

            <div className="bg-[#121110] p-4 rounded-xl border border-white/10 font-mono text-xs text-[#E8DFD1] overflow-x-auto leading-relaxed">
              <pre>{`CREATE TABLE orders (
    id VARCHAR(30) PRIMARY KEY,
    customer_phone VARCHAR(15) NOT NULL,
    delivery_address JSONB NOT NULL,
    subtotal_paise INT NOT NULL,
    discount_paise INT DEFAULT 0,
    shipping_paise INT DEFAULT 0,
    total_amount_paise INT NOT NULL,
    payment_method VARCHAR(30) NOT NULL,
    payment_status VARCHAR(25) DEFAULT 'PENDING', -- 'PAID' | 'FAILED' | 'PENDING'
    order_status VARCHAR(30) DEFAULT 'PENDING_CONFIRMATION',
    upi_transaction_ref VARCHAR(64),
    payer_upi VARCHAR(64),
    payment_failure_reason TEXT,
    payment_verified_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);`}</pre>
            </div>
          </div>
        )}

        {/* ================= MODAL FOOTER ================= */}
        <div className="p-4 bg-[#121110] border-t border-white/10 flex items-center justify-between text-xs text-[#8A7463]">
          <div>Authorized Founder: {savedCreds?.email || 'Founder'} • Connected to {ADMIN_PHONE}</div>
          <button
            type="button"
            onClick={handleLockAndClose}
            className="px-4 py-2 bg-white/10 hover:bg-white/20 text-white rounded-lg font-bold cursor-pointer"
          >
            Close Console
          </button>
        </div>

      </div>
    </div>
  );
};
