import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  User,
} from 'firebase/auth';
import { CartItem, AppliedCoupon, Order, OrderAnalytics, ProductSalesMetric, isFromAwaitingPersistEpoch } from '../types';
import { PRODUCTS, ADMIN_PHONE, USER_UPI_ID } from '../data/products';
import {
  auth,
  googleProvider,
  isAuthorizedFounderUser,
  firebaseProjectId,
  firebaseDatabaseId,
  checkDomainAuthorizedInFirebase,
} from '../firebase';

const FORCE_LOGOUT_EPOCH_KEY = 'hairology_founder_epoch_v3_logged_out';
import {
  fsFetchAllOrdersOnce,
  fsFetchDeletedOrderIds,
  fsWatchAllOrders,
  fsWatchDeletedOrders,
  fsConfirmOrderPaid,
  fsMarkOrderFailed,
  fsUpdateDeliveryStatus,
  fsDeleteOrder,
  fsMarkOrdersDeleted,
  fsDeleteUnpaidOrder,
  fsClearAllUnpaidOrders,
  fsCreateManualOrder,
  fsSyncPaidOrdersToCloud,
  fsSyncAwaitingOrdersToCloud,
} from '../services/firestoreOrders';

async function safeParseJson(res: Response): Promise<Record<string, unknown> | null> {
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) return null;
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface FounderAuthHeaders {
  email: string;
  token?: string;
  code?: string;
}

function buildFounderHeaders(authHeaders: FounderAuthHeaders, includeJson = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJson) headers['Content-Type'] = 'application/json';
  if (authHeaders.email) headers['x-founder-email'] = authHeaders.email;
  if (authHeaders.token) {
    headers['x-founder-token'] = authHeaders.token;
  }
  return headers;
}

const DELIVERY_RANK: Record<Order['orderStatus'], number> = {
  PAYMENT_FAILED: 0,
  PENDING_CONFIRMATION: 1,
  CONFIRMED: 2,
  DISPATCHED: 3,
  OUT_FOR_DELIVERY: 4,
  DELIVERED: 5,
};

function pickPreferredOrder(a: Order, b: Order): Order {
  if (a.paymentStatus === 'PAID' && b.paymentStatus !== 'PAID') return a;
  if (b.paymentStatus === 'PAID' && a.paymentStatus !== 'PAID') return b;
  if (a.paymentStatus === 'PAID' && b.paymentStatus === 'PAID') {
    if (DELIVERY_RANK[b.orderStatus] > DELIVERY_RANK[a.orderStatus]) return b;
    if (DELIVERY_RANK[a.orderStatus] > DELIVERY_RANK[b.orderStatus]) return a;
    if (!a.gatewayTransactionId && b.gatewayTransactionId) return b;
    return a;
  }
  if (a.paymentStatus === 'FAILED' && b.paymentStatus === 'PENDING') return a;
  if (b.paymentStatus === 'FAILED' && a.paymentStatus === 'PENDING') return b;
  if (DELIVERY_RANK[b.orderStatus] > DELIVERY_RANK[a.orderStatus]) return b;
  return a;
}

interface CartContextType {
  items: CartItem[];
  addItem: (productId: string, variantId: string, quantity?: number) => void;
  removeItem: (productId: string, variantId: string) => void;
  updateQuantity: (productId: string, variantId: string, quantity: number) => void;
  clearCart: () => void;
  subtotal: number;
  totalMrp: number;
  totalSavings: number;
  tieredDiscount: number;
  couponDiscount: number;
  appliedCoupon: AppliedCoupon | null;
  applyCoupon: (code: string) => { success: boolean; message: string };
  removeCoupon: () => void;
  shippingFee: number;
  freeShippingUnlocked: boolean;
  extraTenPercentUnlocked: boolean;
  nextMilestone: {
    target: number;
    title: string;
    remaining: number;
    progressPercent: number;
  } | null;
  isCartOpen: boolean;
  openCart: () => void;
  closeCart: () => void;
  isCheckoutOpen: boolean;
  openCheckout: () => void;
  closeCheckout: () => void;
  isAdminOpen: boolean;
  openAdmin: () => void;
  closeAdmin: () => void;
  isSpinWheelOpen: boolean;
  openSpinWheel: () => void;
  closeSpinWheel: () => void;
  isVideoModalOpen: boolean;
  openVideoModal: () => void;
  closeVideoModal: () => void;
  orders: Order[];
  analytics: OrderAnalytics;
  upsertOrder: (order: Order) => void;
  setOrdersAndAnalytics: (orders: Order[], analytics: OrderAnalytics | null) => void;
  fetchFounderOrders: (founderAuth: FounderAuthHeaders, forceFirestoreRefresh?: boolean) => Promise<{ ok: boolean; error?: string; unauthorized?: boolean; revoked?: boolean }>;
  updateOrderStatus: (
    orderId: string,
    status: Order['orderStatus'],
    founderAuth?: FounderAuthHeaders
  ) => Promise<{ ok: boolean; error?: string }>;
  founderVerifyUpiPayment: (
    orderId: string,
    utrRef: string,
    founderAuth: FounderAuthHeaders
  ) => Promise<{ ok: boolean; message?: string }>;
  founderMarkPaymentFailed: (
    orderId: string,
    reason: string,
    founderAuth: FounderAuthHeaders
  ) => Promise<{ ok: boolean; message?: string }>;
  founderCreateManualOrder: (
    payload: {
      recipientName: string;
      phoneNumber: string;
      streetAddress?: string;
      city?: string;
      state?: string;
      pincode?: string;
      items: CartItem[];
      total: number;
      utrRef?: string;
      paymentStatus: 'PAID' | 'PENDING';
      orderDate?: string;
    },
    founderAuth: FounderAuthHeaders
  ) => Promise<{ ok: boolean; order?: Order; message?: string }>;
  founderResetAllOrders: (
    founderAuth: FounderAuthHeaders
  ) => Promise<{ ok: boolean; message?: string }>;
  founderDeleteOrder: (
    orderId: string,
    founderAuth: FounderAuthHeaders
  ) => Promise<{ ok: boolean; message?: string }>;
  founderDeleteUnpaidOrder: (
    orderId: string,
    founderAuth: FounderAuthHeaders
  ) => Promise<{ ok: boolean; message?: string }>;
  founderClearUnpaidOrders: (
    founderAuth: FounderAuthHeaders
  ) => Promise<{ ok: boolean; message?: string }>;
  isFirebaseConnected: boolean;
  isFirebaseUserVerified: boolean;
  firebaseUserEmail: string | null;
  firebaseSyncError: string | null;
  unauthorizedDomainHost: string | null;
  firebaseAuthSettingsUrl: string;
  checkFirebaseDomainStatus: () => Promise<boolean | null>;
  connectAndRetrieveFromFirebase: (
    founderAuth?: FounderAuthHeaders
  ) => Promise<{
    ok: boolean;
    totalCount: number;
    paidCount: number;
    pendingCount: number;
    message: string;
    unauthorizedDomainHost?: string;
    redirecting?: boolean;
  }>;
  disconnectFirebase: () => Promise<void>;
  setFounderUnlocked: (unlocked: boolean) => void;
  recentAdminAlert: string | null;
  clearAdminAlert: () => void;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

const STORAGE_KEY_CART = 'hairology_cart_items_v2';
const STORAGE_KEY_ORDERS = 'hairology_orders_v3';
const STORAGE_KEY_VERIFIED_ORDERS = 'hairology_verified_orders_forever_v1';
const STORAGE_KEY_DISMISSED_IDS = 'hairology_dismissed_order_ids_v1';
const STORAGE_KEY_PURGED_IDS = 'hairology_purged_order_ids_v1';

function normalizeStoredOrder(raw: unknown): Order | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Order;
  if (typeof o.id !== 'string' || !o.id.trim()) return null;
  const upperPay = String(o.paymentStatus || '').toUpperCase();
  const upperStatus = String(o.orderStatus || '').toUpperCase();
  const isConfirmedPaid =
    upperPay === 'PAID' ||
    upperStatus === 'CONFIRMED' ||
    upperStatus === 'DISPATCHED' ||
    upperStatus === 'OUT_FOR_DELIVERY' ||
    upperStatus === 'DELIVERED';
  const normalizedItems = Array.isArray(o.items)
    ? o.items.map(it =>
        it && typeof it.image === 'string' && /^\/assets\/(?!brand\/)[^/]+\//.test(it.image)
          ? { ...it, image: it.image.replace(/^\/assets\/[^/]+\//, '/assets/brand/') }
          : it
      )
    : o.items;
  return {
    ...o,
    items: normalizedItems,
    paymentStatus: isConfirmedPaid
      ? 'PAID'
      : upperPay === 'FAILED' || upperStatus === 'PAYMENT_FAILED'
        ? 'FAILED'
        : upperPay === 'REFUNDED'
          ? 'REFUNDED'
          : 'PENDING',
    orderStatus:
      upperStatus === 'CONFIRMED' ||
      upperStatus === 'DISPATCHED' ||
      upperStatus === 'OUT_FOR_DELIVERY' ||
      upperStatus === 'DELIVERED' ||
      upperStatus === 'PAYMENT_FAILED' ||
      upperStatus === 'PENDING_CONFIRMATION'
        ? (upperStatus as Order['orderStatus'])
        : isConfirmedPaid
          ? 'CONFIRMED'
          : 'PENDING_CONFIRMATION',
  };
}

function readOrdersFromStorageKey(key: string): Order[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeStoredOrder).filter((x): x is Order => x !== null);
  } catch {
    return [];
  }
}

function readVerifiedOrdersForever(extraPurged?: Set<string>): Order[] {
  const purgedIds = readPurgedIds();
  if (extraPurged) {
    for (const id of extraPurged) purgedIds.add(id);
  }
  const keys = [
    STORAGE_KEY_VERIFIED_ORDERS,
    STORAGE_KEY_ORDERS,
    'hairology_orders',
    'hairology_orders_v1',
    'hairology_orders_v2',
  ];
  const map = new Map<string, Order>();
  for (const k of keys) {
    for (const ord of readOrdersFromStorageKey(k)) {
      if (ord.paymentStatus === 'PAID' && !purgedIds.has(ord.id)) {
        const prev = map.get(ord.id);
        map.set(ord.id, prev ? pickPreferredOrder(prev, ord) : ord);
      }
    }
  }
  return Array.from(map.values());
}

function saveVerifiedOrdersForever(ordersList: Order[], extraPurged?: Set<string>): void {
  try {
    const purgedIds = readPurgedIds();
    if (extraPurged) {
      for (const id of extraPurged) purgedIds.add(id);
    }
    const existing = readVerifiedOrdersForever(purgedIds);
    const map = new Map<string, Order>();
    for (const ord of [
      ...existing,
      ...ordersList.filter(o => o && o.paymentStatus === 'PAID' && !purgedIds.has(o.id)),
    ]) {
      const prev = map.get(ord.id);
      map.set(ord.id, prev ? pickPreferredOrder(prev, ord) : ord);
    }
    const sorted = Array.from(map.values()).sort(
      (a, b) => (new Date(b.createdAt).getTime() || 0) - (new Date(a.createdAt).getTime() || 0)
    );
    localStorage.setItem(STORAGE_KEY_VERIFIED_ORDERS, JSON.stringify(sorted));
  } catch {
    // ignore storage quota errors
  }
}

function readDismissedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DISMISSED_IDS);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function addDismissedIds(ids: string[]): void {
  if (ids.length === 0) return;
  try {
    const current = readDismissedIds();
    for (const id of ids) current.add(id);
    localStorage.setItem(STORAGE_KEY_DISMISSED_IDS, JSON.stringify(Array.from(current)));
  } catch {
    // ignore
  }
}

function removeDismissedId(id: string): void {
  try {
    const current = readDismissedIds();
    if (current.delete(id)) {
      localStorage.setItem(STORAGE_KEY_DISMISSED_IDS, JSON.stringify(Array.from(current)));
    }
  } catch {
    // ignore
  }
}

function readPurgedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PURGED_IDS);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function addPurgedIdsAndCleanStorage(ids: string[]): Set<string> {
  const purgeSet = new Set(ids.filter(id => typeof id === 'string' && id.trim().length > 0));
  try {
    localStorage.setItem(STORAGE_KEY_PURGED_IDS, JSON.stringify(Array.from(purgeSet)));
    if (purgeSet.size > 0) {
      const orderKeys = [
        STORAGE_KEY_ORDERS,
        STORAGE_KEY_VERIFIED_ORDERS,
        'hairology_orders',
        'hairology_orders_v1',
        'hairology_orders_v2',
      ];
      for (const key of orderKeys) {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) continue;
        const filtered = parsed.filter(
          (item: unknown) =>
            !item ||
            typeof item !== 'object' ||
            typeof (item as { id?: unknown }).id !== 'string' ||
            !purgeSet.has((item as { id: string }).id)
        );
        if (filtered.length !== parsed.length) {
          localStorage.setItem(key, JSON.stringify(filtered));
        }
      }
    }
  } catch {
    // ignore
  }
  return purgeSet;
}

function appendPurgedOrderId(id: string): Set<string> {
  const merged = readPurgedIds();
  if (id.trim()) merged.add(id.trim());
  return addPurgedIdsAndCleanStorage(Array.from(merged));
}

function removePurgedId(id: string): void {
  try {
    const current = readPurgedIds();
    if (current.delete(id)) {
      localStorage.setItem(STORAGE_KEY_PURGED_IDS, JSON.stringify(Array.from(current)));
    }
  } catch {
    // ignore
  }
}

function mergeAuthoritativeOrders(
  authoritativeOrders: Order[],
  localOrders: Order[],
  extraPurged?: Set<string>
): { merged: Order[]; needsServerHeal: Order[] } {
  const purgedIds = readPurgedIds();
  if (extraPurged) {
    for (const id of extraPurged) purgedIds.add(id);
  }
  const verifiedForever = readVerifiedOrdersForever(purgedIds);
  const dismissedIds = readDismissedIds();
  const authMap = new Map<string, Order>();
  const combined = new Map<string, Order>();
  // Authoritative source (Firestore or API) dictates all orders, including PENDING/FAILED lifecycle.
  for (const rawOrd of authoritativeOrders) {
    const ord = normalizeStoredOrder(rawOrd);
    if (!ord || purgedIds.has(ord.id)) continue;
    const prevAuth = authMap.get(ord.id);
    authMap.set(ord.id, prevAuth ? pickPreferredOrder(prevAuth, ord) : ord);
    const prev = combined.get(ord.id);
    combined.set(ord.id, prev ? pickPreferredOrder(prev, ord) : ord);
  }

  // Only PAID orders, awaiting orders from now onwards (>= epoch), and <2m legacy drafts merge upward from localStorage;
  // explicitly deleted (purgedIds) orders and previously dismissed old unpaid visitors are never resurrected.
  const twoMinutesAgo = Date.now() - 120_000;
  for (const rawOrd of [...localOrders, ...verifiedForever]) {
    const ord = normalizeStoredOrder(rawOrd);
    if (!ord || purgedIds.has(ord.id)) continue;
    const isProtectedNewAwaiting = ord.paymentStatus === 'PENDING' && isFromAwaitingPersistEpoch(ord);
    const isFreshLegacyDraft =
      ord.paymentStatus === 'PENDING' &&
      !isFromAwaitingPersistEpoch(ord) &&
      !dismissedIds.has(ord.id) &&
      (new Date(ord.createdAt).getTime() || 0) > twoMinutesAgo;
    if (ord.paymentStatus !== 'PAID' && !isProtectedNewAwaiting && !isFreshLegacyDraft) continue;
    const prev = combined.get(ord.id);
    combined.set(ord.id, prev ? pickPreferredOrder(prev, ord) : ord);
  }

  const merged = Array.from(combined.values())
    .filter(
      ord =>
        !purgedIds.has(ord.id) &&
        (ord.paymentStatus === 'PAID' ||
          (ord.paymentStatus === 'PENDING' && isFromAwaitingPersistEpoch(ord)) ||
          !dismissedIds.has(ord.id))
    )
    .sort((a, b) => (new Date(b.createdAt).getTime() || 0) - (new Date(a.createdAt).getTime() || 0));

  saveVerifiedOrdersForever(merged, purgedIds);

  const needsServerHeal = merged.filter(ord => {
    const srv = authMap.get(ord.id);
    if (!srv) return ord.paymentStatus === 'PAID' || (ord.paymentStatus === 'PENDING' && isFromAwaitingPersistEpoch(ord));
    if (ord.paymentStatus === 'PAID' && srv.paymentStatus !== 'PAID') return true;
    return ord.paymentStatus === 'PAID' && DELIVERY_RANK[ord.orderStatus] > DELIVERY_RANK[srv.orderStatus];
  });

  return { merged, needsServerHeal };
}

export function computeClientAnalytics(orders: Order[]): OrderAnalytics {
  let totalSales = 0;
  let successfulPaymentsCount = 0;
  let successfulPaymentsAmount = 0;
  let failedPaymentsCount = 0;
  let failedPaymentsAmount = 0;
  let pendingOrdersCount = 0;
  let pendingOrdersAmount = 0;

  const deliveryStatusBreakdown: Record<Order['orderStatus'], number> = {
    PENDING_CONFIRMATION: 0,
    CONFIRMED: 0,
    DISPATCHED: 0,
    OUT_FOR_DELIVERY: 0,
    DELIVERED: 0,
    PAYMENT_FAILED: 0,
  };

  const productMap = new Map<string, ProductSalesMetric>();
  for (const prod of PRODUCTS) {
    productMap.set(prod.id, {
      productId: prod.id,
      productName: prod.name,
      unitsSold: 0,
      revenue: 0,
      paidOrdersCount: 0,
      pendingUnits: 0,
      failedUnits: 0,
    });
  }

  for (const ord of orders) {
    if (ord.orderStatus in deliveryStatusBreakdown) {
      deliveryStatusBreakdown[ord.orderStatus] += 1;
    }

    const isPaid = ord.paymentStatus === 'PAID';
    const isFailed = ord.paymentStatus === 'FAILED' || ord.orderStatus === 'PAYMENT_FAILED';
    const isPending = !isPaid && !isFailed && ord.paymentStatus !== 'REFUNDED';

    if (isPaid) {
      totalSales += ord.total;
      successfulPaymentsCount += 1;
      successfulPaymentsAmount += ord.total;
    } else if (isFailed) {
      failedPaymentsCount += 1;
      failedPaymentsAmount += ord.total;
    } else if (isPending) {
      pendingOrdersCount += 1;
      pendingOrdersAmount += ord.total;
    }

    const seenProducts = new Set<string>();
    for (const item of ord.items) {
      let metric = productMap.get(item.productId);
      if (!metric) {
        metric = {
          productId: item.productId,
          productName: item.productName,
          unitsSold: 0,
          revenue: 0,
          paidOrdersCount: 0,
          pendingUnits: 0,
          failedUnits: 0,
        };
        productMap.set(item.productId, metric);
      }

      if (isPaid) {
        metric.unitsSold += item.quantity;
        metric.revenue += item.price * item.quantity;
        if (!seenProducts.has(item.productId)) {
          metric.paidOrdersCount += 1;
          seenProducts.add(item.productId);
        }
      } else if (isFailed) {
        metric.failedUnits += item.quantity;
      } else if (isPending) {
        metric.pendingUnits += item.quantity;
      }
    }
  }

  return {
    totalSales,
    totalOrders: orders.length,
    successfulPaymentsCount,
    successfulPaymentsAmount,
    failedPaymentsCount,
    failedPaymentsAmount,
    pendingOrdersCount,
    pendingOrdersAmount,
    productWiseSales: Array.from(productMap.values()).sort((a, b) => b.revenue - a.revenue),
    deliveryStatusBreakdown,
  };
}

export const CartProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [items, setItems] = useState<CartItem[]>(() => {
    try {
      localStorage.removeItem('hairology_cart_items_v1');
      const saved = localStorage.getItem(STORAGE_KEY_CART);
      if (saved) {
        const parsed = JSON.parse(saved);
        return Array.isArray(parsed) ? (parsed as CartItem[]) : [];
      }
    } catch {
      // fallback
    }
    return [];
  });

  const [appliedCoupon, setAppliedCoupon] = useState<AppliedCoupon | null>(null);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [isAdminOpen, setIsAdminOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    const safeDecode = (s: string) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    };
    const pathname = safeDecode(window.location.pathname).toLowerCase().replace(/\/+$/, '');
    const search = safeDecode(window.location.search).toLowerCase();
    const hash = safeDecode(window.location.hash).toLowerCase();
    const matchedKeywords = ['owner', 'founder', 'panel', 'admin', 'orders'];
    return (
      matchedKeywords.some(kw => pathname.includes(kw)) ||
      matchedKeywords.some(kw => search.includes(kw)) ||
      matchedKeywords.some(kw => hash.includes(kw))
    );
  });
  const [isSpinWheelOpen, setIsSpinWheelOpen] = useState(false);
  const [isVideoModalOpen, setIsVideoModalOpen] = useState(false);
  const [recentAdminAlert, setRecentAdminAlert] = useState<string | null>(null);

  const [orders, setOrders] = useState<Order[]>(() => {
    try {
      const legacyV0 = readOrdersFromStorageKey('hairology_orders').filter(o => o.paymentStatus === 'PAID');
      const legacyV1 = readOrdersFromStorageKey('hairology_orders_v1').filter(o => o.paymentStatus === 'PAID');
      const legacyV2 = readOrdersFromStorageKey('hairology_orders_v2').filter(o => o.paymentStatus === 'PAID');
      const localList = readOrdersFromStorageKey(STORAGE_KEY_ORDERS);
      const verifiedForever = readVerifiedOrdersForever();
      const dismissedIds = readDismissedIds();
      const purgedIds = readPurgedIds();
      const map = new Map<string, Order>();
      for (const ord of [...legacyV0, ...legacyV1, ...legacyV2, ...localList, ...verifiedForever]) {
        if (purgedIds.has(ord.id)) continue;
        const prev = map.get(ord.id);
        map.set(ord.id, prev ? pickPreferredOrder(prev, ord) : ord);
      }
      return Array.from(map.values())
        .filter(
          ord =>
            !purgedIds.has(ord.id) &&
            (ord.paymentStatus === 'PAID' ||
              (ord.paymentStatus === 'PENDING' && isFromAwaitingPersistEpoch(ord)) ||
              !dismissedIds.has(ord.id))
        )
        .sort((a, b) => (new Date(b.createdAt).getTime() || 0) - (new Date(a.createdAt).getTime() || 0));
    } catch {
      // fallback
    }
    return [];
  });

  const ordersRef = useRef<Order[]>(orders);
  ordersRef.current = orders;

  const firestoreMapRef = useRef<Map<string, Order>>(new Map());
  const localDeletedIdsRef = useRef<Set<string>>(new Set());
  const cloudDeletedIdsRef = useRef<Set<string>>(new Set());
  const hasSyncedCloudTombstonesRef = useRef<boolean>(false);
  const hasLoadedCloudOrdersRef = useRef<boolean>(false);
  const lastFounderCredsRef = useRef<FounderAuthHeaders | null>(null);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [isFirebaseAuthReady, setIsFirebaseAuthReady] = useState(false);
  const [isFounderUnlocked, setIsFounderUnlocked] = useState(false);
  const [firebaseSyncError, setFirebaseSyncError] = useState<string | null>(null);
  const [unauthorizedDomainHost, setUnauthorizedDomainHost] = useState<string | null>(null);
  const firebaseAuthSettingsUrl = `https://console.firebase.google.com/project/${firebaseProjectId}/authentication/settings`;

  const isFirebaseUserVerified = Boolean(firebaseUser && isAuthorizedFounderUser(firebaseUser));
  const isCloudSyncActive = Boolean(isFirebaseUserVerified && isFounderUnlocked);
  const isCloudSyncActiveRef = useRef<boolean>(isCloudSyncActive);
  isCloudSyncActiveRef.current = isCloudSyncActive;

  const checkFirebaseDomainStatus = useCallback(async (): Promise<boolean | null> => {
    if (typeof window === 'undefined') return null;
    const currentHost = window.location.hostname;
    if (!currentHost) return null;
    const result = await checkDomainAuthorizedInFirebase(currentHost);
    if (result.authorized === false) {
      setUnauthorizedDomainHost(currentHost);
      setFirebaseSyncError(
        `Domain "${currentHost}" is not yet added to Firebase Authorized Domains.`
      );
      return false;
    }
    if (result.authorized === true) {
      setUnauthorizedDomainHost(null);
      setFirebaseSyncError(prev =>
        prev && prev.includes('Authorized Domains') ? null : prev
      );
      return true;
    }
    return null;
  }, []);

  useEffect(() => {
    if (!isFounderUnlocked) return;
    void checkFirebaseDomainStatus();
  }, [isFounderUnlocked, checkFirebaseDomainStatus]);

  const formatFirestoreDiagnostic = useCallback((err: unknown): string => {
    const raw = err instanceof Error ? err.message : String(err || '');
    if (raw.includes('Quota exceeded')) {
      return `Firestore daily free-tier quota exceeded (resets midnight Pacific). Manage database: https://console.firebase.google.com/project/${firebaseProjectId}/firestore/databases/${firebaseDatabaseId}/data?openUpgradeDialog=true`;
    }
    if (raw.toLowerCase().includes('permission-denied') || raw.toLowerCase().includes('missing or insufficient permissions')) {
      return 'Firebase denied access for this Google account. Disconnect and sign in with your authorized founder Gmail account.';
    }
    if (raw.toLowerCase().includes('offline') || raw.toLowerCase().includes('unavailable')) {
      return 'Unable to reach Firebase Cloud right now. Check your internet connection and tap Retrieve All Orders.';
    }
    return 'Firebase Cloud sync hit a temporary issue. Tap Retrieve All Orders to retry.';
  }, []);

  const getEffectivePurgedSet = useCallback((): Set<string> => {
    const set = readPurgedIds();
    for (const id of localDeletedIdsRef.current) set.add(id);
    for (const id of cloudDeletedIdsRef.current) set.add(id);
    return set;
  }, []);

  const syncPurgedOrdersWithBackend = useCallback(
    async (ids: string[], founderAuthOverride?: FounderAuthHeaders) => {
      const creds = founderAuthOverride || lastFounderCredsRef.current;
      const cleanIds = Array.from(new Set(ids.map(x => x.trim()).filter(Boolean)));
      if (!creds || cleanIds.length === 0) return;
      try {
        await fetch('/api/orders/purge', {
          method: 'POST',
          headers: buildFounderHeaders(creds, true),
          body: JSON.stringify({ orderIds: cleanIds }),
        });
      } catch {
        // ignore offline/static hosting error
      }
    },
    []
  );

  useEffect(() => {
    const REDIRECT_FLAG_KEY = 'hairology_pending_firebase_redirect_v1';
    let enforcedOnce = false;

    void getRedirectResult(auth)
      .then(result => {
        try {
          if (sessionStorage.getItem(REDIRECT_FLAG_KEY)) {
            sessionStorage.removeItem(REDIRECT_FLAG_KEY);
            setIsAdminOpen(true);
          }
        } catch {
          // ignore
        }
        if (result?.user) {
          try {
            localStorage.setItem(FORCE_LOGOUT_EPOCH_KEY, '1');
          } catch {
            // ignore
          }
          if (isAuthorizedFounderUser(result.user)) {
            setUnauthorizedDomainHost(null);
            setFirebaseSyncError(null);
            setFirebaseUser(result.user);
            void result.user.getIdToken(true).catch(() => {});
          } else {
            const pickedEmail = result.user.email || 'this Google account';
            setFirebaseSyncError(
              `Google account ${pickedEmail} is not authorized. Please sign in with your authorized founder Gmail account.`
            );
            void signOut(auth).catch(() => {});
          }
        }
      })
      .catch(err => {
        const msg = err instanceof Error ? err.message : String(err || '');
        if (msg.includes('unauthorized-domain') && typeof window !== 'undefined') {
          setUnauthorizedDomainHost(window.location.hostname);
          setFirebaseSyncError(
            `Domain "${window.location.hostname}" is not yet added to Firebase Authorized Domains.`
          );
        }
      });

    const unsub = onAuthStateChanged(auth, user => {
      try {
        if (!enforcedOnce && !localStorage.getItem(FORCE_LOGOUT_EPOCH_KEY)) {
          enforcedOnce = true;
          localStorage.setItem(FORCE_LOGOUT_EPOCH_KEY, '1');
          if (user) {
            setFirebaseUser(null);
            setIsFirebaseAuthReady(true);
            void signOut(auth).catch(() => {});
            return;
          }
        }
      } catch {
        // ignore storage restrictions
      }
      setFirebaseUser(user);
      setIsFirebaseAuthReady(true);
    });
    return () => unsub();
  }, []);

  // Attach real-time Firestore orders + deleted-order tombstones listeners silently when founder Firebase session is active
  useEffect(() => {
    if (!isFirebaseAuthReady || !isCloudSyncActive) {
      hasSyncedCloudTombstonesRef.current = false;
      hasLoadedCloudOrdersRef.current = false;
      cloudDeletedIdsRef.current = new Set();
      return;
    }

    hasSyncedCloudTombstonesRef.current = false;
    hasLoadedCloudOrdersRef.current = false;

    const reconcileWhenReady = () => {
      if (!hasSyncedCloudTombstonesRef.current || !hasLoadedCloudOrdersRef.current) return;
      const fsMap = firestoreMapRef.current;

      // Only explicit Firestore deletion tombstones or in-session founder Delete clicks may delete orders from Firestore.
      // Never allow stale browser localStorage purges to wipe accepted (PAID) or fresh PENDING orders in cloud.
      const authoritativeCloudPurges = new Set([
        ...cloudDeletedIdsRef.current,
        ...localDeletedIdsRef.current,
      ]);
      for (const [id, ord] of fsMap.entries()) {
        if (!authoritativeCloudPurges.has(id) && (ord.paymentStatus === 'PAID' || ord.paymentStatus === 'PENDING')) {
          removePurgedId(id);
        }
      }

      const purgedSet = getEffectivePurgedSet();
      const purgedInFs = Array.from(fsMap.entries())
        .filter(([id]) => authoritativeCloudPurges.has(id))
        .map(([id]) => id);
      if (purgedInFs.length > 0) {
        for (const id of purgedInFs) fsMap.delete(id);
        void fsMarkOrdersDeleted(purgedInFs).catch(() => {});
      }

      const cleanCloudOrders = Array.from(fsMap.values()).filter(o => !authoritativeCloudPurges.has(o.id));
      const { merged } = mergeAuthoritativeOrders(
        cleanCloudOrders,
        ordersRef.current,
        purgedSet
      );
      ordersRef.current = merged;
      setOrders(merged);

      const paidToHeal = merged.filter(ord => {
        if (ord.paymentStatus !== 'PAID' || purgedSet.has(ord.id)) return false;
        const fsOrd = fsMap.get(ord.id);
        return !fsOrd || fsOrd.paymentStatus !== 'PAID' || DELIVERY_RANK[ord.orderStatus] > DELIVERY_RANK[fsOrd.orderStatus];
      });
      if (paidToHeal.length > 0) {
        void fsSyncPaidOrdersToCloud(paidToHeal, fsMap, purgedSet).catch(err => {
          console.warn('Firestore PAID-order sync warning:', err);
        });
      }

      const awaitingToHeal = merged.filter(
        ord =>
          ord.paymentStatus === 'PENDING' &&
          isFromAwaitingPersistEpoch(ord) &&
          !purgedSet.has(ord.id) &&
          !fsMap.has(ord.id)
      );
      if (awaitingToHeal.length > 0) {
        void fsSyncAwaitingOrdersToCloud(awaitingToHeal, fsMap, purgedSet).catch(err => {
          console.warn('Firestore awaiting-order sync warning:', err);
        });
      }

      // Propagate cloud changes from any other panel into this server's persistent order store too
      const creds = lastFounderCredsRef.current;
      if (creds && merged.length > 0) {
        void fetch('/api/orders/sync-cloud', {
          method: 'POST',
          headers: buildFounderHeaders(creds, true),
          body: JSON.stringify({
            orders: merged,
            purgedIds: Array.from(authoritativeCloudPurges),
          }),
        }).catch(() => {});
      }
    };

    const unsubDeleted = fsWatchDeletedOrders(
      deletedIds => {
        hasSyncedCloudTombstonesRef.current = true;
        cloudDeletedIdsRef.current = new Set(deletedIds);

        if (deletedIds.length > 0) {
          const mergedPurged = new Set([
            ...readPurgedIds(),
            ...localDeletedIdsRef.current,
            ...deletedIds,
          ]);
          const purgeSet = addPurgedIdsAndCleanStorage(Array.from(mergedPurged));

          for (const id of purgeSet) {
            firestoreMapRef.current.delete(id);
          }

          const removedAnyFromState = ordersRef.current.some(o => purgeSet.has(o.id));
          if (removedAnyFromState) {
            const filtered = ordersRef.current.filter(o => !purgeSet.has(o.id));
            ordersRef.current = filtered;
            setOrders(filtered);
          }

          void syncPurgedOrdersWithBackend(deletedIds);
        }

        reconcileWhenReady();
      },
      err => {
        console.warn('Firestore deleted-orders listener notice:', err);
        setFirebaseSyncError(formatFirestoreDiagnostic(err));
      }
    );

    const unsubOrders = fsWatchAllOrders(
      (cloudOrders, fsMap) => {
        hasLoadedCloudOrdersRef.current = true;
        setFirebaseSyncError(null);
        setUnauthorizedDomainHost(null);
        const authoritativeCloudPurges = new Set([
          ...cloudDeletedIdsRef.current,
          ...localDeletedIdsRef.current,
        ]);
        for (const ord of cloudOrders) {
          if (!authoritativeCloudPurges.has(ord.id) && (ord.paymentStatus === 'PAID' || ord.paymentStatus === 'PENDING')) {
            removePurgedId(ord.id);
          }
        }
        const purgedSet = getEffectivePurgedSet();
        const purgedInCloud = cloudOrders
          .filter(o => authoritativeCloudPurges.has(o.id))
          .map(o => o.id);
        if (purgedInCloud.length > 0) {
          for (const id of purgedInCloud) fsMap.delete(id);
          void fsMarkOrdersDeleted(purgedInCloud).catch(() => {});
        }
        firestoreMapRef.current = fsMap;

        const cleanCloudOrders = cloudOrders.filter(o => !authoritativeCloudPurges.has(o.id));
        const { merged } = mergeAuthoritativeOrders(
          cleanCloudOrders,
          ordersRef.current,
          purgedSet
        );
        ordersRef.current = merged;
        setOrders(merged);

        reconcileWhenReady();
      },
      err => {
        console.warn('Firestore listener notice:', err);
        setFirebaseSyncError(formatFirestoreDiagnostic(err));
      }
    );

    return () => {
      unsubDeleted();
      unsubOrders();
    };
  }, [isFirebaseAuthReady, isCloudSyncActive, getEffectivePurgedSet, syncPurgedOrdersWithBackend, formatFirestoreDiagnostic]);

  const analytics = useMemo(() => computeClientAnalytics(orders), [orders]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_CART, JSON.stringify(items));
    } catch (e) {
      console.error(e);
    }
  }, [items]);

  const ordersChannelRef = useRef<BroadcastChannel | null>(null);
  const skipNextBroadcastRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let channel: BroadcastChannel | null = null;
    if ('BroadcastChannel' in window) {
      channel = new BroadcastChannel('hairology_orders_sync_v1');
      ordersChannelRef.current = channel;
      channel.onmessage = event => {
        const payload = event.data as { orders?: unknown; purgedIds?: unknown } | null;
        if (Array.isArray(payload?.purgedIds)) {
          const mergedPurged = new Set(readPurgedIds());
          for (const pid of payload.purgedIds) {
            if (typeof pid === 'string' && pid.trim()) mergedPurged.add(pid.trim());
          }
          addPurgedIdsAndCleanStorage(Array.from(mergedPurged));
        }
        const incoming = payload?.orders;
        if (!Array.isArray(incoming)) return;
        skipNextBroadcastRef.current = true;
        const { merged } = mergeAuthoritativeOrders(incoming as Order[], ordersRef.current);
        ordersRef.current = merged;
        setOrders(merged);
      };
    }

    const handleStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY_PURGED_IDS) {
        const purgeSet = readPurgedIds();
        skipNextBroadcastRef.current = true;
        const filtered = ordersRef.current.filter(o => !purgeSet.has(o.id));
        if (filtered.length !== ordersRef.current.length) {
          ordersRef.current = filtered;
          setOrders(filtered);
        }
        return;
      }
      if (e.key !== STORAGE_KEY_ORDERS && e.key !== STORAGE_KEY_VERIFIED_ORDERS) return;
      if (!e.newValue) return;
      try {
        const parsed = JSON.parse(e.newValue);
        if (!Array.isArray(parsed)) return;
        skipNextBroadcastRef.current = true;
        const { merged } = mergeAuthoritativeOrders(parsed as Order[], ordersRef.current);
        ordersRef.current = merged;
        setOrders(merged);
      } catch {
        // ignore invalid storage payload
      }
    };
    window.addEventListener('storage', handleStorage);

    return () => {
      window.removeEventListener('storage', handleStorage);
      if (channel) {
        channel.close();
        ordersChannelRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    try {
      const nextJson = JSON.stringify(orders);
      if (localStorage.getItem(STORAGE_KEY_ORDERS) !== nextJson) {
        localStorage.setItem(STORAGE_KEY_ORDERS, nextJson);
      }
      saveVerifiedOrdersForever(orders);
      if (skipNextBroadcastRef.current) {
        skipNextBroadcastRef.current = false;
      } else if (ordersChannelRef.current) {
        ordersChannelRef.current.postMessage({
          orders,
          purgedIds: Array.from(readPurgedIds()),
        });
      }
    } catch (e) {
      console.error(e);
    }
  }, [orders]);

  useEffect(() => {
    const handleOpenAdmin = () => setIsAdminOpen(true);
    window.addEventListener('open-admin-portal', handleOpenAdmin);
    return () => window.removeEventListener('open-admin-portal', handleOpenAdmin);
  }, []);

  const addItem = (productId: string, variantId: string, quantity = 1) => {
    const product = PRODUCTS.find(p => p.id === productId);
    if (!product) return;
    const variant = product.variants.find(v => v.id === variantId) || product.variants[0];

    setItems(prev => {
      const existingIndex = prev.findIndex(item => item.productId === productId && item.variantId === variant.id);
      if (existingIndex > -1) {
        const next = [...prev];
        next[existingIndex] = {
          ...next[existingIndex],
          quantity: next[existingIndex].quantity + quantity
        };
        return next;
      }
      return [
        ...prev,
        {
          productId: product.id,
          variantId: variant.id,
          productName: product.name,
          variantLabel: variant.label,
          price: variant.price,
          mrp: variant.mrp,
          quantity,
          image: product.image
        }
      ];
    });
    setIsCartOpen(true);
  };

  const removeItem = (productId: string, variantId: string) => {
    setItems(prev => prev.filter(item => !(item.productId === productId && item.variantId === variantId)));
  };

  const updateQuantity = (productId: string, variantId: string, quantity: number) => {
    if (quantity <= 0) {
      removeItem(productId, variantId);
      return;
    }
    setItems(prev =>
      prev.map(item =>
        item.productId === productId && item.variantId === variantId
          ? { ...item, quantity }
          : item
      )
    );
  };

  const clearCart = () => {
    setItems([]);
    setAppliedCoupon(null);
  };

  // Calculations
  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const totalMrp = items.reduce((sum, item) => sum + item.mrp * item.quantity, 0);
  const totalSavings = Math.max(0, totalMrp - subtotal);

  // Milestones
  const freeShippingUnlocked = subtotal >= 449;
  const extraTenPercentUnlocked = false;

  const tieredDiscount = 0;
  const couponDiscount = 0;

  const shippingFee = freeShippingUnlocked || subtotal === 0 ? 0 : 70;

  let nextMilestone = null;
  if (subtotal < 449) {
    nextMilestone = {
      target: 449,
      title: 'Free Express Shipping Across India (Orders Above ₹449)',
      remaining: 449 - subtotal,
      progressPercent: Math.min(100, Math.round((subtotal / 449) * 100))
    };
  }

  const applyCoupon = (_code: string) => {
    setAppliedCoupon(null);
    return { success: false, message: 'Coupons are not applicable.' };
  };

  const removeCoupon = () => {
    setAppliedCoupon(null);
  };

  const upsertOrder = useCallback((order: Order) => {
    removeDismissedId(order.id);
    removePurgedId(order.id);
    localDeletedIdsRef.current.delete(order.id);
    cloudDeletedIdsRef.current.delete(order.id);
    if (order.paymentStatus === 'PAID') {
      saveVerifiedOrdersForever([order]);
    }
    setOrders(prev => {
      const idx = prev.findIndex(o => o.id === order.id);
      let next: Order[];
      if (idx > -1) {
        next = [...prev];
        next[idx] = pickPreferredOrder(prev[idx], order);
      } else {
        next = [order, ...prev];
      }
      ordersRef.current = next;
      return next;
    });

    if (order.paymentStatus === 'PAID') {
      const alertMessage = `✨ UPI PAYMENT VERIFIED: #${order.id}\nUPI Ref: ${order.gatewayTransactionId || 'Verified'}\nItems: ${order.items.map(i => `${i.quantity}x ${i.productName}`).join(', ')}\nTotal: ₹${order.total} (PAID)\nCustomer: ${order.deliveryAddress.recipientName} (${order.customerPhone})\nPincode: ${order.deliveryAddress.pincode} (${order.deliveryAddress.city})\nSynced to Founder ${ADMIN_PHONE}.`;
      setRecentAdminAlert(alertMessage);

      clearCart();
    }
  }, []);

  const setOrdersAndAnalytics = useCallback((nextOrders: Order[], _nextAnalytics: OrderAnalytics | null) => {
    const { merged } = mergeAuthoritativeOrders(nextOrders, ordersRef.current);
    ordersRef.current = merged;
    saveVerifiedOrdersForever(merged);
    setOrders(merged);
  }, []);

  const fetchFounderOrders = useCallback(async (founderAuth: FounderAuthHeaders, forceFirestoreRefresh = false): Promise<{ ok: boolean; error?: string; unauthorized?: boolean; revoked?: boolean }> => {
    lastFounderCredsRef.current = founderAuth;
    try {
      const res = await fetch('/api/orders', {
        cache: 'no-store',
        headers: buildFounderHeaders(founderAuth),
      });
      const data = await safeParseJson(res);
      if (data === null) {
        if (isCloudSyncActiveRef.current) {
          return { ok: true };
        }
        return {
          ok: false,
          error: 'Orders server is unavailable right now. Showing locally saved orders.',
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          unauthorized: res.status === 401 || res.status === 403,
          revoked: Boolean(data.revoked),
          error: typeof data.error === 'string' ? data.error : 'Failed to fetch live orders.',
        };
      }

      if (isCloudSyncActiveRef.current && !hasSyncedCloudTombstonesRef.current) {
        const fsDeletedIds = await fsFetchDeletedOrderIds().catch(() => null);
        if (fsDeletedIds) {
          cloudDeletedIdsRef.current = new Set(fsDeletedIds);
          hasSyncedCloudTombstonesRef.current = true;
        }
      }

      if (Array.isArray(data.dismissedIds)) {
        const srvDismissed = (data.dismissedIds as unknown[]).filter((x): x is string => typeof x === 'string');
        addDismissedIds(srvDismissed);
      }

      const srvPurged = Array.isArray(data.purgedIds)
        ? (data.purgedIds as unknown[]).filter((x): x is string => typeof x === 'string')
        : [];
      const combinedPurged = new Set([
        ...readPurgedIds(),
        ...srvPurged,
        ...localDeletedIdsRef.current,
        ...cloudDeletedIdsRef.current,
      ]);
      const purgedSet = addPurgedIdsAndCleanStorage(Array.from(combinedPurged));
      if (purgedSet.size > 0) {
        ordersRef.current = ordersRef.current.filter(o => !purgedSet.has(o.id));
      }

      if (Array.isArray(data.orders)) {
        const rawServerOrders = data.orders as Order[];
        const serverHasPurged = rawServerOrders.some(o => purgedSet.has(o.id));
        if (serverHasPurged) {
          void syncPurgedOrdersWithBackend(Array.from(purgedSet), founderAuth);
        }
        const serverOrders = rawServerOrders.filter(o => !purgedSet.has(o.id));

        if (isCloudSyncActiveRef.current) {
          if (forceFirestoreRefresh || firestoreMapRef.current.size === 0) {
            try {
              const fetched = await fsFetchAllOrdersOnce();
              firestoreMapRef.current = fetched.firestoreMap;
              setFirebaseSyncError(null);
            } catch (fsErr) {
              setFirebaseSyncError(formatFirestoreDiagnostic(fsErr));
            }
          }
          const authoritativeCloudPurges = new Set([
            ...cloudDeletedIdsRef.current,
            ...localDeletedIdsRef.current,
          ]);
          for (const [id, ord] of firestoreMapRef.current.entries()) {
            if (!authoritativeCloudPurges.has(id) && (ord.paymentStatus === 'PAID' || ord.paymentStatus === 'PENDING')) {
              removePurgedId(id);
              purgedSet.delete(id);
            }
          }
          const purgedInFs = Array.from(firestoreMapRef.current.entries())
            .filter(([id]) => authoritativeCloudPurges.has(id))
            .map(([id]) => id);
          if (purgedInFs.length > 0) {
            for (const id of purgedInFs) firestoreMapRef.current.delete(id);
            void fsMarkOrdersDeleted(purgedInFs).catch(() => {});
          }

          const fsOrders = Array.from(firestoreMapRef.current.values()).filter(
            o => !authoritativeCloudPurges.has(o.id)
          );
          const { merged } = mergeAuthoritativeOrders(
            [...fsOrders, ...serverOrders],
            ordersRef.current,
            purgedSet
          );
          ordersRef.current = merged;
          setOrders(merged);

          if (hasSyncedCloudTombstonesRef.current) {
            const needsFirestoreHeal = merged.filter(ord => {
              if (ord.paymentStatus !== 'PAID' || purgedSet.has(ord.id)) return false;
              const fsOrd = firestoreMapRef.current.get(ord.id);
              return !fsOrd || fsOrd.paymentStatus !== 'PAID' || DELIVERY_RANK[ord.orderStatus] > DELIVERY_RANK[fsOrd.orderStatus];
            });
            if (needsFirestoreHeal.length > 0) {
              void fsSyncPaidOrdersToCloud(needsFirestoreHeal, firestoreMapRef.current, purgedSet).catch(() => {});
            }
            const awaitingToHeal = merged.filter(
              ord =>
                ord.paymentStatus === 'PENDING' &&
                isFromAwaitingPersistEpoch(ord) &&
                !purgedSet.has(ord.id) &&
                !firestoreMapRef.current.has(ord.id)
            );
            if (awaitingToHeal.length > 0) {
              void fsSyncAwaitingOrdersToCloud(awaitingToHeal, firestoreMapRef.current, purgedSet).catch(() => {});
            }
          }

          const srvMap = new Map(serverOrders.map(o => [o.id, o]));
          const serverNeedsSync = merged.some(ord => {
            if (purgedSet.has(ord.id)) return false;
            const srv = srvMap.get(ord.id);
            if (!srv) {
              return (
                ord.paymentStatus === 'PAID' ||
                (ord.paymentStatus === 'PENDING' && isFromAwaitingPersistEpoch(ord)) ||
                firestoreMapRef.current.has(ord.id)
              );
            }
            if (ord.paymentStatus === 'PAID' && srv.paymentStatus !== 'PAID') return true;
            if (ord.paymentStatus === 'PAID' && DELIVERY_RANK[ord.orderStatus] > DELIVERY_RANK[srv.orderStatus]) return true;
            if (ord.paymentStatus === 'FAILED' && srv.paymentStatus === 'PENDING') return true;
            if (ord.paymentInitiated && !srv.paymentInitiated) return true;
            return false;
          });
          if (serverNeedsSync && (merged.length > 0 || purgedSet.size > 0)) {
            void fetch('/api/orders/sync-cloud', {
              method: 'POST',
              headers: buildFounderHeaders(founderAuth, true),
              body: JSON.stringify({
                orders: merged,
                purgedIds: Array.from(purgedSet),
              }),
            }).catch(() => {});
          }
          return { ok: true };
        }

        const { merged, needsServerHeal } = mergeAuthoritativeOrders(
          serverOrders,
          ordersRef.current,
          purgedSet
        );
        ordersRef.current = merged;
        setOrders(merged);

        if (needsServerHeal.length > 0) {
          try {
            const syncRes = await fetch('/api/orders/sync-cloud', {
              method: 'POST',
              headers: buildFounderHeaders(founderAuth, true),
              body: JSON.stringify({
                orders: needsServerHeal,
                purgedIds: Array.from(purgedSet),
              }),
            });
            const syncData = await safeParseJson(syncRes);
            if (syncRes.ok && syncData && Array.isArray(syncData.orders)) {
              const { merged: afterSync } = mergeAuthoritativeOrders(
                syncData.orders as Order[],
                ordersRef.current,
                purgedSet
              );
              ordersRef.current = afterSync;
              setOrders(afterSync);
            }
          } catch {
            // ignore transient network error
          }
        }
      }
      return { ok: true };
    } catch (err) {
      console.error('Fetch founder orders error:', err);
      if (isCloudSyncActiveRef.current) return { ok: true };
      return { ok: false, error: 'Unable to refresh founder orders.' };
    }
  }, [syncPurgedOrdersWithBackend]);

  const updateOrderStatus = useCallback(
    async (
      orderId: string,
      status: Order['orderStatus'],
      founderAuth?: FounderAuthHeaders
    ): Promise<{ ok: boolean; error?: string }> => {
      const targetOrder = ordersRef.current.find(o => o.id === orderId) || firestoreMapRef.current.get(orderId);
      if (
        targetOrder &&
        (status === 'DISPATCHED' || status === 'OUT_FOR_DELIVERY' || status === 'DELIVERED') &&
        targetOrder.paymentStatus !== 'PAID'
      ) {
        return {
          ok: false,
          error: 'Safety block: Cannot mark an unpaid order as Dispatched/Delivered until UPI payment is verified as PAID.',
        };
      }

      if (isCloudSyncActiveRef.current && targetOrder) {
        try {
          await fsUpdateDeliveryStatus(targetOrder, status, firestoreMapRef.current.has(orderId));
          firestoreMapRef.current.set(orderId, { ...targetOrder, orderStatus: status });
        } catch (err) {
          console.error('Firestore status update error:', err);
          return { ok: false, error: 'Unable to update delivery status in Cloud Sync.' };
        }
      }

      if (founderAuth) {
        try {
          const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/status`, {
            method: 'PATCH',
            headers: buildFounderHeaders(founderAuth, true),
            body: JSON.stringify({ orderStatus: status, order: targetOrder }),
          });
          const data = await safeParseJson(res);
          if (data !== null && !res.ok) {
            if (!isCloudSyncActiveRef.current) {
              return { ok: false, error: typeof data.error === 'string' ? data.error : 'Could not update delivery status.' };
            }
          }
        } catch (err) {
          console.error('Update order status error:', err);
        }
      }

      setOrders(prev => {
        const next = prev.map(ord => (ord.id === orderId ? { ...ord, orderStatus: status } : ord));
        ordersRef.current = next;
        saveVerifiedOrdersForever(next);
        return next;
      });
      return { ok: true };
    },
    []
  );

  const founderVerifyUpiPayment = useCallback(
    async (
      orderId: string,
      utrRef: string,
      founderAuth: FounderAuthHeaders
    ): Promise<{ ok: boolean; message?: string }> => {
      const effectiveRef = utrRef.trim() || `FOUNDER-CONFIRMED-${Date.now().toString().slice(-6)}`;
      const verifiedAtIso = new Date().toISOString();
      removeDismissedId(orderId);
      removePurgedId(orderId);
      localDeletedIdsRef.current.delete(orderId);
      cloudDeletedIdsRef.current.delete(orderId);

      const targetOrder = ordersRef.current.find(o => o.id === orderId) || firestoreMapRef.current.get(orderId);

      const confirmedLocalOrder: Order | undefined = targetOrder
        ? {
            ...targetOrder,
            paymentStatus: 'PAID',
            paymentInitiated: true,
            orderStatus:
              targetOrder.orderStatus === 'DISPATCHED' ||
              targetOrder.orderStatus === 'OUT_FOR_DELIVERY' ||
              targetOrder.orderStatus === 'DELIVERED'
                ? targetOrder.orderStatus
                : 'CONFIRMED',
            gatewayTransactionId: targetOrder.gatewayTransactionId || effectiveRef,
            paymentVerifiedAt: targetOrder.paymentVerifiedAt || verifiedAtIso,
            paymentFailureReason: undefined,
          }
        : undefined;

      // Optimistically update local state & verified storage immediately so polling never hides or reverts it
      if (confirmedLocalOrder) {
        saveVerifiedOrdersForever([confirmedLocalOrder]);
        setOrders(prev => {
          const exists = prev.some(o => o.id === orderId);
          const next = exists
            ? prev.map(ord => (ord.id === orderId ? confirmedLocalOrder : ord))
            : [confirmedLocalOrder, ...prev];
          const sorted = [...next].sort(
            (a, b) => (new Date(b.createdAt).getTime() || 0) - (new Date(a.createdAt).getTime() || 0)
          );
          ordersRef.current = sorted;
          saveVerifiedOrdersForever(sorted);
          return sorted;
        });
      }

      if (isCloudSyncActiveRef.current && targetOrder) {
        try {
          await fsConfirmOrderPaid(targetOrder, effectiveRef, firestoreMapRef.current.has(orderId));
          if (confirmedLocalOrder) {
            firestoreMapRef.current.set(orderId, confirmedLocalOrder);
          }
        } catch (err) {
          console.warn('Firestore confirm order notice:', err);
        }
      }

      let serverSynced = false;
      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/verify-upi`, {
          method: 'POST',
          headers: buildFounderHeaders(founderAuth, true),
          body: JSON.stringify({ order: confirmedLocalOrder || targetOrder }),
        });
        const data = await safeParseJson(res);
        if (data !== null && res.ok) {
          serverSynced = true;
          const confirmedOrder = data.order as Order | undefined;
          if (confirmedOrder) {
            saveVerifiedOrdersForever([confirmedOrder]);
          }
          if (Array.isArray(data.orders)) {
            const { merged } = mergeAuthoritativeOrders(data.orders as Order[], ordersRef.current);
            ordersRef.current = merged;
            setOrders(merged);
          }
        }
      } catch (err) {
        console.warn('Server UPI verify notice:', err);
      }

      if (!serverSynced && confirmedLocalOrder) {
        try {
          await fetch('/api/orders/sync-cloud', {
            method: 'POST',
            headers: buildFounderHeaders(founderAuth, true),
            body: JSON.stringify({ orders: [confirmedLocalOrder] }),
          });
        } catch {
          // ignore
        }
      }

      return {
        ok: true,
        message: `Order #${orderId} confirmed PAID & visible under Paid Customers!`,
      };
    },
    []
  );

  const founderMarkPaymentFailed = useCallback(
    async (
      orderId: string,
      reason: string,
      founderAuth: FounderAuthHeaders
    ): Promise<{ ok: boolean; message?: string }> => {
      const targetOrder = ordersRef.current.find(o => o.id === orderId) || firestoreMapRef.current.get(orderId);
      if (isCloudSyncActiveRef.current && targetOrder) {
        try {
          await fsMarkOrderFailed(targetOrder, reason, firestoreMapRef.current.has(orderId));
          firestoreMapRef.current.set(orderId, {
            ...targetOrder,
            paymentStatus: 'FAILED',
            orderStatus: 'PAYMENT_FAILED',
            paymentFailureReason: reason,
          });
        } catch (err) {
          console.warn('Firestore mark-failed notice:', err);
        }
      }

      try {
        await fetch(`/api/orders/${encodeURIComponent(orderId)}/mark-failed`, {
          method: 'POST',
          headers: buildFounderHeaders(founderAuth, true),
          body: JSON.stringify({ reason, order: targetOrder }),
        });
      } catch (err) {
        console.warn('Server mark-failed notice:', err);
      }

      setOrders(prev =>
        prev.map(ord =>
          ord.id === orderId
            ? { ...ord, paymentStatus: 'FAILED', orderStatus: 'PAYMENT_FAILED', paymentFailureReason: reason }
            : ord
        )
      );
      return { ok: true, message: `Order #${orderId} marked as PAYMENT FAILED.` };
    },
    []
  );

  const founderCreateManualOrder = useCallback(
    async (
      payload: {
        recipientName: string;
        phoneNumber: string;
        streetAddress?: string;
        city?: string;
        state?: string;
        pincode?: string;
        items: CartItem[];
        total: number;
        utrRef?: string;
        paymentStatus: 'PAID' | 'PENDING';
        orderDate?: string;
      },
      founderAuth: FounderAuthHeaders
    ): Promise<{ ok: boolean; order?: Order; message?: string }> => {
      const cleanName = payload.recipientName.trim();
      const digits = payload.phoneNumber.replace(/\D/g, '');
      const cleanDigits = digits.length > 10 ? digits.slice(-10) : digits;
      const formattedPhone = cleanDigits.length === 10 ? `+91 ${cleanDigits}` : payload.phoneNumber.trim();
      const total = Math.round(Number(payload.total) || 0);

      if (!cleanName || cleanDigits.length < 10 || !Number.isFinite(total) || total <= 0 || payload.items.length === 0) {
        return {
          ok: false,
          message: 'Please enter customer name, 10-digit mobile number, product, and amount (> ₹0).',
        };
      }

      const isPaid = payload.paymentStatus === 'PAID';
      const now = new Date();
      const todayLocal = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      let orderTimestampIso = now.toISOString();
      const rawDate = (payload.orderDate || '').trim();
      if (rawDate) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
          if (rawDate !== todayLocal) {
            const candidate = new Date(`${rawDate}T12:00:00.000Z`);
            if (!Number.isNaN(candidate.getTime())) {
              orderTimestampIso = candidate.toISOString();
            }
          }
        } else {
          const parsed = new Date(rawDate);
          if (!Number.isNaN(parsed.getTime())) {
            orderTimestampIso = parsed.toISOString();
          }
        }
      }

      const cleanPincode = (payload.pincode || '400001').replace(/\D/g, '').slice(0, 6).padEnd(6, '0');
      const effectiveRef = payload.utrRef?.trim() || (isPaid ? `UPI-RCVD-${Date.now().toString().slice(-6)}` : undefined);

      const existingIds = new Set([
        ...ordersRef.current.map(o => o.id),
        ...Array.from(firestoreMapRef.current.keys()),
      ]);
      let candidateOrderId = `HR-2026-${Math.floor(100000 + Math.random() * 900000)}`;
      for (let attempt = 0; attempt < 25 && existingIds.has(candidateOrderId); attempt++) {
        candidateOrderId = `HR-2026-${Math.floor(100000 + Math.random() * 900000)}`;
      }

      const newOrder: Order = {
        id: candidateOrderId,
        createdAt: orderTimestampIso,
        customerPhone: formattedPhone,
        deliveryAddress: {
          recipientName: cleanName,
          phoneNumber: formattedPhone,
          streetAddress: payload.streetAddress?.trim() || 'Direct UPI Order',
          city: payload.city?.trim() || 'India',
          state: payload.state?.trim() || 'India',
          pincode: cleanPincode,
        },
        items: payload.items,
        subtotal: total,
        discount: 0,
        shipping: 0,
        codFee: 0,
        total,
        paymentMethod: 'UPI_QR',
        paymentStatus: isPaid ? 'PAID' : 'PENDING',
        orderStatus: isPaid ? 'CONFIRMED' : 'PENDING_CONFIRMATION',
        payerUpi: USER_UPI_ID,
        trackingNumber: `DELHIVERY-AWB-${Math.floor(100000000 + Math.random() * 900000000)}`,
        ...(isPaid
          ? {
              gatewayTransactionId: effectiveRef,
              paymentVerifiedAt: orderTimestampIso,
            }
          : {}),
      };

      removePurgedId(newOrder.id);
      localDeletedIdsRef.current.delete(newOrder.id);
      cloudDeletedIdsRef.current.delete(newOrder.id);
      // Immediately persist locally & update UI state so the added order never disappears
      if (isPaid) {
        saveVerifiedOrdersForever([newOrder]);
      }
      const optimisticNext = [newOrder, ...ordersRef.current.filter(o => o.id !== newOrder.id)].sort(
        (a, b) => (new Date(b.createdAt).getTime() || 0) - (new Date(a.createdAt).getTime() || 0)
      );
      ordersRef.current = optimisticNext;
      setOrders(optimisticNext);

      if (isCloudSyncActiveRef.current) {
        try {
          await fsCreateManualOrder(newOrder);
          firestoreMapRef.current.set(newOrder.id, newOrder);
        } catch (err) {
          console.warn('Firestore manual order create notice (saved locally/server):', err);
        }
      }

      try {
        const res = await fetch('/api/orders/manual', {
          method: 'POST',
          headers: buildFounderHeaders(founderAuth, true),
          body: JSON.stringify({ order: newOrder }),
        });
        const data = await safeParseJson(res);
        if (data !== null && res.ok && Array.isArray(data.orders)) {
          const { merged } = mergeAuthoritativeOrders(data.orders as Order[], ordersRef.current);
          ordersRef.current = merged;
          setOrders(merged);
        }
      } catch (err) {
        console.warn('Manual order server fallback notice:', err);
      }

      return {
        ok: true,
        order: newOrder,
        message: `Order #${newOrder.id} (₹${newOrder.total}) recorded as ${newOrder.paymentStatus}!`,
      };
    },
    []
  );

  const founderResetAllOrders = useCallback(
    async (founderAuth: FounderAuthHeaders): Promise<{ ok: boolean; message?: string }> => {
      try {
        const shouldClearLegacyUnpaid = (o: Order) => o.paymentStatus !== 'PAID' && !isFromAwaitingPersistEpoch(o);
        if (isCloudSyncActiveRef.current) {
          const unpaidIds = Array.from(
            new Set([
              ...ordersRef.current.filter(shouldClearLegacyUnpaid).map(o => o.id),
              ...Array.from(firestoreMapRef.current.values())
                .filter(shouldClearLegacyUnpaid)
                .map(o => o.id),
            ])
          );
          if (unpaidIds.length > 0) {
            await fsClearAllUnpaidOrders(unpaidIds);
          }
        }
        try {
          const res = await fetch('/api/orders/reset', {
            method: 'POST',
            headers: buildFounderHeaders(founderAuth),
          });
          const data = await safeParseJson(res);
          if (data !== null && !res.ok) {
            return { ok: false, message: typeof data.error === 'string' ? data.error : 'Could not reset server orders.' };
          }
        } catch {
          // ignore offline error
        }
        setOrders(prev => prev.filter(o => o.paymentStatus === 'PAID' || (o.paymentStatus === 'PENDING' && isFromAwaitingPersistEpoch(o))));
        setRecentAdminAlert(null);
        return {
          ok: true,
          message: 'Legacy unpaid entries cleared! Paid orders and current awaiting orders preserved.',
        };
      } catch (err) {
        console.error('Founder reset orders error:', err);
        return {
          ok: false,
          message: err instanceof Error ? err.message : 'Unable to clear previous orders.',
        };
      }
    },
    []
  );

  const founderDeleteOrder = useCallback(
    async (orderId: string, founderAuth: FounderAuthHeaders): Promise<{ ok: boolean; message?: string }> => {
      lastFounderCredsRef.current = founderAuth;
      const target = ordersRef.current.find(o => o.id === orderId) || firestoreMapRef.current.get(orderId);
      const wasPaid = target?.paymentStatus === 'PAID';

      // 1. Optimistically purge locally & update Total Sales / Revenue immediately before async requests
      localDeletedIdsRef.current.add(orderId);
      cloudDeletedIdsRef.current.add(orderId);
      appendPurgedOrderId(orderId);
      addDismissedIds([orderId]);
      firestoreMapRef.current.delete(orderId);

      const nextOrders = ordersRef.current.filter(o => o.id !== orderId);
      ordersRef.current = nextOrders;
      setOrders(nextOrders);

      // 2. Delete from Firebase Firestore + record deletion tombstone so every connected Founder Panel updates live
      if (isCloudSyncActiveRef.current) {
        try {
          await fsDeleteOrder(orderId);
        } catch (err) {
          console.warn('Firestore delete order notice:', err);
        }
      }

      // 3. Delete permanently from Express server, backup, and server purgedOrderIds
      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
          method: 'DELETE',
          headers: buildFounderHeaders(founderAuth),
        });
        const data = await safeParseJson(res);
        if (data && Array.isArray(data.purgedIds)) {
          const mergedPurged = new Set([
            ...readPurgedIds(),
            ...localDeletedIdsRef.current,
            ...cloudDeletedIdsRef.current,
            ...(data.purgedIds as unknown[]).filter((x): x is string => typeof x === 'string'),
          ]);
          addPurgedIdsAndCleanStorage(Array.from(mergedPurged));
        }
      } catch (err) {
        console.warn('Delete order server notice:', err);
      } finally {
        localDeletedIdsRef.current.delete(orderId);
      }

      const nextAnalytics = computeClientAnalytics(ordersRef.current);
      return {
        ok: true,
        message: wasPaid
          ? `Confirmed order #${orderId} deleted from all panels! Total Sales updated to ₹${nextAnalytics.totalSales.toLocaleString('en-IN')}.`
          : `Order #${orderId} permanently deleted across panels.`,
      };
    },
    []
  );

  const founderDeleteUnpaidOrder = useCallback(
    async (orderId: string, founderAuth: FounderAuthHeaders): Promise<{ ok: boolean; message?: string }> => {
      lastFounderCredsRef.current = founderAuth;
      const target = ordersRef.current.find(o => o.id === orderId) || firestoreMapRef.current.get(orderId);
      if (target?.paymentStatus === 'PAID') {
        return { ok: false, message: 'Safety block: Cannot delete a verified PAID customer order from unpaid list.' };
      }

      localDeletedIdsRef.current.add(orderId);
      cloudDeletedIdsRef.current.add(orderId);
      appendPurgedOrderId(orderId);
      addDismissedIds([orderId]);
      firestoreMapRef.current.delete(orderId);

      const nextOrders = ordersRef.current.filter(o => o.id !== orderId || o.paymentStatus === 'PAID');
      ordersRef.current = nextOrders;
      setOrders(nextOrders);

      if (isCloudSyncActiveRef.current) {
        try {
          await fsDeleteUnpaidOrder(orderId);
        } catch (err) {
          console.error('Firestore delete unpaid order error:', err);
          localDeletedIdsRef.current.delete(orderId);
          return { ok: false, message: 'Could not remove awaiting order from Cloud Sync.' };
        }
      }

      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
          method: 'DELETE',
          headers: buildFounderHeaders(founderAuth),
        });
        const data = await safeParseJson(res);
        if (data && Array.isArray(data.purgedIds)) {
          const mergedPurged = new Set([
            ...readPurgedIds(),
            ...localDeletedIdsRef.current,
            ...cloudDeletedIdsRef.current,
            ...(data.purgedIds as unknown[]).filter((x): x is string => typeof x === 'string'),
          ]);
          addPurgedIdsAndCleanStorage(Array.from(mergedPurged));
        }
      } catch (err) {
        console.warn('Delete unpaid order notice:', err);
      } finally {
        localDeletedIdsRef.current.delete(orderId);
      }

      return { ok: true, message: `Permanently removed awaiting entry #${orderId} across all Founder Panels.` };
    },
    []
  );

  const founderClearUnpaidOrders = useCallback(
    async (founderAuth: FounderAuthHeaders): Promise<{ ok: boolean; message?: string }> => {
      // Only legacy unpaid entries (created before the awaiting persistence epoch) are cleared in bulk.
      // New awaiting orders from now onwards stay in the Awaiting List until individually removed by the founder.
      const isLegacyUnpaid = (o: Order) => o.paymentStatus !== 'PAID' && !isFromAwaitingPersistEpoch(o);
      const unpaidIds = Array.from(
        new Set([
          ...ordersRef.current.filter(isLegacyUnpaid).map(o => o.id),
          ...Array.from(firestoreMapRef.current.values())
            .filter(isLegacyUnpaid)
            .map(o => o.id),
        ])
      );
      if (unpaidIds.length === 0) {
        return {
          ok: true,
          message: 'No legacy visitors to clear. Active awaiting orders stay until you remove them individually.',
        };
      }
      addDismissedIds(unpaidIds);

      if (isCloudSyncActiveRef.current) {
        try {
          await fsClearAllUnpaidOrders(unpaidIds);
        } catch (err) {
          console.error('Firestore clear unpaid orders error:', err);
          return { ok: false, message: 'Could not clear legacy unpaid entries from Cloud Sync.' };
        }
      }

      try {
        await fetch('/api/orders/clear-unpaid', {
          method: 'POST',
          headers: buildFounderHeaders(founderAuth),
        });
      } catch (err) {
        console.warn('Clear unpaid orders notice:', err);
      }

      setOrders(prev => prev.filter(o => o.paymentStatus === 'PAID' || (o.paymentStatus === 'PENDING' && isFromAwaitingPersistEpoch(o))));
      return {
        ok: true,
        message: 'Cleared legacy visitor entries. Paid & new awaiting orders preserved across all panels.',
      };
    },
    []
  );

  const connectAndRetrieveFromFirebase = useCallback(
    async (
      founderAuth?: FounderAuthHeaders
    ): Promise<{
      ok: boolean;
      totalCount: number;
      paidCount: number;
      pendingCount: number;
      message: string;
      unauthorizedDomainHost?: string;
      redirecting?: boolean;
    }> => {
      try {
        setFirebaseSyncError(null);
        setUnauthorizedDomainHost(null);
        try {
          localStorage.setItem(FORCE_LOGOUT_EPOCH_KEY, '1');
        } catch {
          // ignore
        }
        let user = auth.currentUser;
        if (!user || !isAuthorizedFounderUser(user)) {
          try {
            const cred = await signInWithPopup(auth, googleProvider);
            user = cred.user;
            setFirebaseUser(user);
          } catch (popupErr) {
            const errCode = (popupErr as { code?: string })?.code || '';
            const rawPopupMsg = popupErr instanceof Error ? popupErr.message : String(popupErr || '');
            const isTopLevelWindow = typeof window !== 'undefined' && window.self === window.top;
            if (
              isTopLevelWindow &&
              (errCode === 'auth/popup-blocked' ||
                errCode === 'auth/operation-not-supported-in-this-environment' ||
                rawPopupMsg.includes('popup-blocked'))
            ) {
              try {
                sessionStorage.setItem('hairology_pending_firebase_redirect_v1', '1');
              } catch {
                // ignore
              }
              await signInWithRedirect(auth, googleProvider);
              return {
                ok: true,
                totalCount: ordersRef.current.length,
                paidCount: ordersRef.current.filter(o => o.paymentStatus === 'PAID').length,
                pendingCount: ordersRef.current.filter(
                  o => o.paymentStatus !== 'PAID' && o.paymentStatus !== 'FAILED' && o.orderStatus !== 'PAYMENT_FAILED'
                ).length,
                redirecting: true,
                message: 'Redirecting to Google Sign-In to connect Firebase...',
              };
            }
            throw popupErr;
          }
        }

        if (!user || !isAuthorizedFounderUser(user)) {
          const pickedEmail = user?.email || 'that Google account';
          await signOut(auth).catch(() => {});
          setFirebaseUser(null);
          const msg = `Google account ${pickedEmail} is not authorized. Please select your authorized founder Gmail account.`;
          setFirebaseSyncError(msg);
          return {
            ok: false,
            totalCount: 0,
            paidCount: 0,
            pendingCount: 0,
            message: msg,
          };
        }

        // Force-refresh Firebase ID token so Firestore immediately receives verified founder credentials
        try {
          await user.getIdToken(true);
        } catch {
          // continue with existing token if offline
        }

        if (founderAuth) {
          lastFounderCredsRef.current = founderAuth;
          setIsFounderUnlocked(true);
        }

        const [{ orders: fsOrders, firestoreMap }, fsDeletedIds, serverSnapshot] = await Promise.all([
          fsFetchAllOrdersOnce(),
          fsFetchDeletedOrderIds().catch(() => [] as string[]),
          founderAuth
            ? fetch('/api/orders', {
                cache: 'no-store',
                headers: buildFounderHeaders(founderAuth),
              })
                .then(r => (r.ok ? safeParseJson(r) : null))
                .catch(() => null)
            : Promise.resolve(null),
        ]);

        cloudDeletedIdsRef.current = new Set(fsDeletedIds);
        hasSyncedCloudTombstonesRef.current = true;

        const authoritativeCloudPurges = new Set([
          ...localDeletedIdsRef.current,
          ...fsDeletedIds,
        ]);
        // Protect every accepted (PAID) and fresh PENDING order in Firebase from stale local browser purges
        for (const ord of fsOrders) {
          if (!authoritativeCloudPurges.has(ord.id) && (ord.paymentStatus === 'PAID' || ord.paymentStatus === 'PENDING')) {
            removePurgedId(ord.id);
          }
        }

        const purgedSet = addPurgedIdsAndCleanStorage([
          ...readPurgedIds(),
          ...localDeletedIdsRef.current,
          ...fsDeletedIds,
        ]);

        const purgedInCloud = fsOrders
          .filter(o => authoritativeCloudPurges.has(o.id))
          .map(o => o.id);
        if (purgedInCloud.length > 0) {
          for (const id of purgedInCloud) firestoreMap.delete(id);
          void fsMarkOrdersDeleted(purgedInCloud).catch(() => {});
        }
        firestoreMapRef.current = firestoreMap;

        const cleanFsOrders = fsOrders.filter(o => !authoritativeCloudPurges.has(o.id));
        const serverOrders =
          serverSnapshot && Array.isArray(serverSnapshot.orders)
            ? (serverSnapshot.orders as Order[]).filter(o => !purgedSet.has(o.id))
            : [];
        // Firestore accepted orders come FIRST so whatever is already accepted in cloud is never changed
        const { merged } = mergeAuthoritativeOrders(
          [...cleanFsOrders, ...serverOrders],
          ordersRef.current,
          purgedSet
        );
        ordersRef.current = merged;
        setOrders(merged);

        const needsFirestoreHeal = merged.filter(ord => {
          if (ord.paymentStatus !== 'PAID' || purgedSet.has(ord.id)) return false;
          const fsOrd = firestoreMap.get(ord.id);
          return !fsOrd || fsOrd.paymentStatus !== 'PAID' || DELIVERY_RANK[ord.orderStatus] > DELIVERY_RANK[fsOrd.orderStatus];
        });
        if (needsFirestoreHeal.length > 0) {
          void fsSyncPaidOrdersToCloud(needsFirestoreHeal, firestoreMap, purgedSet).catch(() => {});
        }
        const awaitingToHeal = merged.filter(
          ord =>
            ord.paymentStatus === 'PENDING' &&
            isFromAwaitingPersistEpoch(ord) &&
            !purgedSet.has(ord.id) &&
            !firestoreMap.has(ord.id)
        );
        if (awaitingToHeal.length > 0) {
          void fsSyncAwaitingOrdersToCloud(awaitingToHeal, firestoreMap, purgedSet).catch(() => {});
        }

        if (founderAuth && (merged.length > 0 || purgedSet.size > 0)) {
          try {
            const syncRes = await fetch('/api/orders/sync-cloud', {
              method: 'POST',
              headers: buildFounderHeaders(founderAuth, true),
              body: JSON.stringify({
                orders: merged,
                purgedIds: Array.from(purgedSet),
              }),
            });
            const syncData = await safeParseJson(syncRes);
            if (syncRes.ok && syncData && Array.isArray(syncData.orders)) {
              const { merged: afterSync } = mergeAuthoritativeOrders(
                [...cleanFsOrders, ...(syncData.orders as Order[])],
                ordersRef.current,
                purgedSet
              );
              ordersRef.current = afterSync;
              setOrders(afterSync);
            }
          } catch {
            // ignore transient server sync failure
          }
        }

        const paidCount = ordersRef.current.filter(o => o.paymentStatus === 'PAID').length;
        const pendingCount = ordersRef.current.filter(
          o => o.paymentStatus !== 'PAID' && o.paymentStatus !== 'FAILED' && o.orderStatus !== 'PAYMENT_FAILED'
        ).length;

        setFirebaseSyncError(null);
        setUnauthorizedDomainHost(null);
        return {
          ok: true,
          totalCount: ordersRef.current.length,
          paidCount,
          pendingCount,
          message: `Orders updated! ${ordersRef.current.length} total orders synced (${paidCount} Paid preserved, ${pendingCount} Awaiting Confirmation).`,
        };
      } catch (err) {
        console.error('Firebase connect/retrieve error:', err);
        const rawMsg = err instanceof Error ? err.message : 'Unable to connect to Firebase.';
        const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
        if (rawMsg.includes('unauthorized-domain')) {
          setUnauthorizedDomainHost(currentHost);
          const domainMsg = `Add "${currentHost}" to Firebase Authentication -> Authorized domains so Firebase can connect on your live site.`;
          setFirebaseSyncError(domainMsg);
          return {
            ok: false,
            totalCount: 0,
            paidCount: 0,
            pendingCount: 0,
            unauthorizedDomainHost: currentHost,
            message: domainMsg,
          };
        }
        const friendlyMsg = rawMsg.includes('popup-blocked')
          ? 'Pop-up was blocked by your browser. Allow pop-ups for this site and tap Connect Firebase again.'
          : rawMsg.includes('popup-closed-by-user') || rawMsg.includes('cancelled-popup-request')
            ? 'Google Sign-In window was closed before completing login. Please try again.'
            : rawMsg.includes('Quota exceeded')
              ? formatFirestoreDiagnostic(err)
              : rawMsg.toLowerCase().includes('permission-denied') || rawMsg.toLowerCase().includes('missing or insufficient permissions')
                ? 'Firebase denied permission for this Google account. Sign in with your authorized founder Gmail account.'
                : `Unable to retrieve orders from Firebase right now (${rawMsg}). Please try again.`;
        setFirebaseSyncError(friendlyMsg);
        return {
          ok: false,
          totalCount: 0,
          paidCount: 0,
          pendingCount: 0,
          message: friendlyMsg,
        };
      }
    },
    [formatFirestoreDiagnostic]
  );

  const disconnectFirebase = useCallback(async () => {
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
    setFirebaseUser(null);
    setFirebaseSyncError(null);
    firestoreMapRef.current = new Map();
  }, []);

  const clearAdminAlert = () => setRecentAdminAlert(null);

  return (
    <CartContext.Provider
      value={{
        items,
        addItem,
        removeItem,
        updateQuantity,
        clearCart,
        subtotal,
        totalMrp,
        totalSavings,
        tieredDiscount,
        couponDiscount,
        appliedCoupon,
        applyCoupon,
        removeCoupon,
        shippingFee,
        freeShippingUnlocked,
        extraTenPercentUnlocked,
        nextMilestone,
        isCartOpen,
        openCart: () => setIsCartOpen(true),
        closeCart: () => setIsCartOpen(false),
        isCheckoutOpen,
        openCheckout: () => {
          setIsCartOpen(false);
          setIsCheckoutOpen(true);
        },
        closeCheckout: () => setIsCheckoutOpen(false),
        isAdminOpen,
        openAdmin: () => setIsAdminOpen(true),
        closeAdmin: () => setIsAdminOpen(false),
        isSpinWheelOpen,
        openSpinWheel: () => setIsSpinWheelOpen(true),
        closeSpinWheel: () => setIsSpinWheelOpen(false),
        isVideoModalOpen,
        openVideoModal: () => setIsVideoModalOpen(true),
        closeVideoModal: () => setIsVideoModalOpen(false),
        orders,
        analytics,
        upsertOrder,
        setOrdersAndAnalytics,
        fetchFounderOrders,
        updateOrderStatus,
        founderVerifyUpiPayment,
        founderMarkPaymentFailed,
        founderCreateManualOrder,
        founderResetAllOrders,
        founderDeleteOrder,
        founderDeleteUnpaidOrder,
        founderClearUnpaidOrders,
        isFirebaseConnected: isCloudSyncActive,
        isFirebaseUserVerified,
        firebaseUserEmail: firebaseUser?.email || null,
        firebaseSyncError,
        unauthorizedDomainHost,
        firebaseAuthSettingsUrl,
        checkFirebaseDomainStatus,
        connectAndRetrieveFromFirebase,
        disconnectFirebase,
        setFounderUnlocked: setIsFounderUnlocked,
        recentAdminAlert,
        clearAdminAlert,
      }}
    >
      {children}
    </CartContext.Provider>
  );
};

export const useCart = () => {
  const context = useContext(CartContext);
  if (!context) throw new Error('useCart must be used within CartProvider');
  return context;
};
