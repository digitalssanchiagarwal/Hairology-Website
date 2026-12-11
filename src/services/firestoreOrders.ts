import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  limit,
  setDoc,
  onSnapshot,
  writeBatch,
  serverTimestamp,
  deleteField,
  Timestamp,
  Unsubscribe,
} from 'firebase/firestore';
import { db, OperationType, handleFirestoreError } from '../firebase';
import { CartItem, Order, isFromAwaitingPersistEpoch } from '../types';

function isSafeFirestoreId(val: unknown): val is string {
  return typeof val === 'string' && /^[a-zA-Z0-9_\-]{6,32}$/.test(val.trim());
}

function clampString(val: unknown, fallback: string, minLen: number, maxLen: number): string {
  const clean = typeof val === 'string' ? val.trim() : '';
  const text = clean.length >= minLen ? clean : fallback;
  return text.slice(0, maxLen);
}

function normalizePhone(val: unknown): string {
  const raw = typeof val === 'string' ? val.trim() : '';
  if (raw.length >= 10 && raw.length <= 20) return raw;
  const digits = raw.replace(/\D/g, '').slice(-10);
  return `+91 ${digits.padStart(10, '0')}`.slice(0, 20);
}

function normalizePincode(val: unknown): string {
  const digits = String(val || '').replace(/\D/g, '').slice(0, 6);
  return digits.length === 6 ? digits : '400001';
}

function sanitizeItems(items: CartItem[], fallbackTotal = 1): CartItem[] {
  const source = Array.isArray(items) && items.length > 0 ? items.slice(0, 20) : [];
  if (source.length === 0) {
    const safePrice = Math.max(1, Number(fallbackTotal) || 1);
    return [
      {
        productId: 'the-trio',
        variantId: 'trio-full',
        productName: 'Hairology Order Item',
        variantLabel: 'Standard',
        price: safePrice,
        mrp: safePrice,
        quantity: 1,
        image: '/assets/brand/duo_hero.webp',
      },
    ];
  }
  return source.map(it => {
    const rawImg = clampString(it.image, '/assets/brand/duo_hero.webp', 1, 300).replace(
      /^\/assets\/(?!brand\/)[^/]+\//,
      '/assets/brand/'
    );
    return {
      productId: clampString(it.productId, 'the-duo', 1, 64),
      variantId: clampString(it.variantId, 'duo-full', 1, 64),
      productName: clampString(it.productName, 'Hairology Product', 1, 150),
      variantLabel: clampString(it.variantLabel, 'Standard', 1, 100),
      price: Math.max(0, Number(it.price) || 0),
      mrp: Math.max(0, Number(it.mrp) || Number(it.price) || 0),
      quantity: Math.min(50, Math.max(1, Math.round(Number(it.quantity) || 1))),
      image: rawImg,
    };
  });
}

function buildOrderCreateDoc(order: Order) {
  const createdAtIso = clampString(order.createdAt, new Date().toISOString(), 10, 40);
  const safePhone = normalizePhone(order.customerPhone || order.deliveryAddress?.phoneNumber);
  const paymentMethod = order.paymentMethod === 'UPI' ? 'UPI' : 'UPI_QR';

  const payload: Record<string, unknown> = {
    id: clampString(order.id, `HR-2026-${Math.floor(1000 + Math.random() * 9000)}`, 6, 32),
    createdAtIso,
    customerPhone: safePhone,
    deliveryAddress: {
      recipientName: clampString(order.deliveryAddress?.recipientName, 'Customer', 2, 100),
      phoneNumber: normalizePhone(order.deliveryAddress?.phoneNumber || safePhone),
      streetAddress: clampString(order.deliveryAddress?.streetAddress, 'Delivery Address', 5, 300),
      city: clampString(order.deliveryAddress?.city, 'India', 2, 80),
      state: clampString(order.deliveryAddress?.state, 'India', 2, 80),
      pincode: normalizePincode(order.deliveryAddress?.pincode),
    },
    items: sanitizeItems(order.items, order.total),
    subtotal: Math.max(0, Number(order.subtotal) || Number(order.total) || 1),
    discount: 0,
    shipping: Math.max(0, Number(order.shipping) || 0),
    codFee: 0,
    total: Math.max(1, Number(order.total) || 1),
    paymentMethod,
    paymentStatus: order.paymentStatus || 'PENDING',
    orderStatus: order.orderStatus || 'PENDING_CONFIRMATION',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (typeof order.paymentInitiated === 'boolean') {
    payload.paymentInitiated = order.paymentInitiated;
  }
  if (order.payerUpi) {
    payload.payerUpi = clampString(order.payerUpi, 'guddan1102@okhdfcbank', 3, 64);
  }
  if (order.trackingNumber) {
    payload.trackingNumber = clampString(order.trackingNumber, 'DELHIVERY-PENDING', 3, 64);
  }
  if (order.gatewayTransactionId) {
    payload.gatewayTransactionId = clampString(order.gatewayTransactionId, 'FOUNDER-CONFIRMED', 3, 64);
  }
  if (order.paymentVerifiedAt) {
    payload.paymentVerifiedAt = clampString(order.paymentVerifiedAt, new Date().toISOString(), 10, 40);
  }
  if (order.paymentFailureReason) {
    payload.paymentFailureReason = clampString(order.paymentFailureReason, 'Payment not received', 1, 200);
  }

  return payload;
}

function buildPublicStatusCreateDoc(order: Order) {
  const payload: Record<string, unknown> = {
    orderId: clampString(order.id, '', 6, 32),
    paymentStatus: order.paymentStatus || 'PENDING',
    orderStatus: order.orderStatus || 'PENDING_CONFIRMATION',
    total: Math.max(1, Number(order.total) || 1),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (order.trackingNumber) {
    payload.trackingNumber = clampString(order.trackingNumber, 'DELHIVERY-PENDING', 3, 64);
  }
  if (order.gatewayTransactionId) {
    payload.gatewayTransactionId = clampString(order.gatewayTransactionId, 'FOUNDER-CONFIRMED', 3, 64);
  }
  if (order.paymentFailureReason) {
    payload.paymentFailureReason = clampString(order.paymentFailureReason, 'Payment not received', 1, 200);
  }

  return payload;
}

function normalizeTimestampToIso(val: unknown): string {
  if (typeof val === 'string' && val.trim()) {
    const parsed = new Date(val);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (val && typeof val === 'object') {
    const maybe = val as { toDate?: () => Date; seconds?: number };
    if (typeof maybe.toDate === 'function') {
      return maybe.toDate().toISOString();
    }
    if (typeof maybe.seconds === 'number') {
      return new Date(maybe.seconds * 1000).toISOString();
    }
  }
  return '';
}

export function parseFirestoreOrder(raw: Record<string, unknown>, docId = ''): Order {
  const createdAt =
    normalizeTimestampToIso(raw.createdAtIso) ||
    normalizeTimestampToIso(raw.createdAt) ||
    normalizeTimestampToIso(raw.paymentVerifiedAt) ||
    new Date().toISOString();

  const addr = (raw.deliveryAddress || {}) as Record<string, unknown>;
  const rawPaymentStatus = String(raw.paymentStatus || '').trim().toUpperCase();
  const rawOrderStatus = String(raw.orderStatus || '').trim().toUpperCase();
  const normalizedOrderStatus: Order['orderStatus'] =
    rawOrderStatus === 'CONFIRMED' ||
    rawOrderStatus === 'DISPATCHED' ||
    rawOrderStatus === 'OUT_FOR_DELIVERY' ||
    rawOrderStatus === 'DELIVERED' ||
    rawOrderStatus === 'PAYMENT_FAILED' ||
    rawOrderStatus === 'PENDING_CONFIRMATION'
      ? (rawOrderStatus as Order['orderStatus'])
      : rawPaymentStatus === 'PAID'
        ? 'CONFIRMED'
        : rawPaymentStatus === 'FAILED'
          ? 'PAYMENT_FAILED'
          : 'PENDING_CONFIRMATION';
  const normalizedPaymentStatus: Order['paymentStatus'] =
    rawPaymentStatus === 'PAID' ||
    normalizedOrderStatus === 'CONFIRMED' ||
    normalizedOrderStatus === 'DISPATCHED' ||
    normalizedOrderStatus === 'OUT_FOR_DELIVERY' ||
    normalizedOrderStatus === 'DELIVERED'
      ? 'PAID'
      : rawPaymentStatus === 'FAILED' || normalizedOrderStatus === 'PAYMENT_FAILED'
        ? 'FAILED'
        : rawPaymentStatus === 'REFUNDED'
          ? 'REFUNDED'
          : 'PENDING';

  const fallbackPhone = String(raw.customerPhone || addr.phoneNumber || raw.phone || '');
  return {
    id: String(raw.id || raw.orderId || docId || ''),
    createdAt,
    customerPhone: fallbackPhone,
    deliveryAddress: {
      recipientName: String(addr.recipientName || raw.customerName || raw.recipientName || 'Customer'),
      phoneNumber: String(addr.phoneNumber || fallbackPhone),
      streetAddress: String(addr.streetAddress || raw.streetAddress || ''),
      city: String(addr.city || raw.city || ''),
      state: String(addr.state || raw.state || ''),
      pincode: String(addr.pincode || raw.pincode || ''),
    },
    items: Array.isArray(raw.items) ? (raw.items as CartItem[]) : [],
    subtotal: Number(raw.subtotal ?? raw.total ?? 0),
    discount: Number(raw.discount ?? 0),
    shipping: Number(raw.shipping ?? 0),
    codFee: Number(raw.codFee ?? 0),
    total: Number(raw.total ?? 0),
    paymentMethod: raw.paymentMethod === 'UPI' ? 'UPI' : 'UPI_QR',
    paymentStatus: normalizedPaymentStatus,
    orderStatus: normalizedOrderStatus,
    ...(typeof raw.paymentInitiated === 'boolean' ? { paymentInitiated: raw.paymentInitiated } : {}),
    ...(typeof raw.payerUpi === 'string' ? { payerUpi: raw.payerUpi } : {}),
    ...(typeof raw.trackingNumber === 'string' ? { trackingNumber: raw.trackingNumber } : {}),
    ...(typeof raw.gatewayTransactionId === 'string'
      ? { gatewayTransactionId: raw.gatewayTransactionId }
      : {}),
    ...(typeof raw.paymentVerifiedAt === 'string' ? { paymentVerifiedAt: raw.paymentVerifiedAt } : {}),
    ...(typeof raw.paymentFailureReason === 'string'
      ? { paymentFailureReason: raw.paymentFailureReason }
      : {}),
  };
}

export async function fsCreatePendingOrder(order: Order): Promise<void> {
  const path = `orders/${order.id}`;
  try {
    const strictPending: Order = {
      ...order,
      discount: 0,
      codFee: 0,
      paymentStatus: 'PENDING',
      orderStatus: 'PENDING_CONFIRMATION',
      paymentInitiated: false,
      gatewayTransactionId: undefined,
      paymentVerifiedAt: undefined,
      paymentFailureReason: undefined,
    };

    const batch = writeBatch(db);
    batch.set(doc(db, 'orders', strictPending.id), buildOrderCreateDoc(strictPending));
    batch.set(doc(db, 'orderStatuses', strictPending.id), buildPublicStatusCreateDoc(strictPending));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export function fsWatchOrderStatus(
  orderId: string,
  onStatus: (status: {
    paymentStatus: Order['paymentStatus'];
    orderStatus: Order['orderStatus'];
    gatewayTransactionId?: string;
    trackingNumber?: string;
    paymentFailureReason?: string;
  }) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `orderStatuses/${orderId}`;
  return onSnapshot(
    doc(db, 'orderStatuses', orderId),
    snapshot => {
      if (!snapshot.exists()) return;
      const d = snapshot.data() as Record<string, unknown>;
      onStatus({
        paymentStatus: (d.paymentStatus as Order['paymentStatus']) || 'PENDING',
        orderStatus: (d.orderStatus as Order['orderStatus']) || 'PENDING_CONFIRMATION',
        ...(typeof d.gatewayTransactionId === 'string'
          ? { gatewayTransactionId: d.gatewayTransactionId }
          : {}),
        ...(typeof d.trackingNumber === 'string' ? { trackingNumber: d.trackingNumber } : {}),
        ...(typeof d.paymentFailureReason === 'string'
          ? { paymentFailureReason: d.paymentFailureReason }
          : {}),
      });
    },
    error => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    }
  );
}

export async function fsFetchAllOrdersOnce(): Promise<{
  orders: Order[];
  firestoreMap: Map<string, Order>;
}> {
  const path = 'orders';
  try {
    const q = query(collection(db, 'orders'), limit(1000));
    const snapshot = await getDocs(q);
    const fsMap = new Map<string, Order>();
    const list: Order[] = [];
    snapshot.forEach(docSnap => {
      const parsed = parseFirestoreOrder(docSnap.data() as Record<string, unknown>, docSnap.id);
      if (parsed.id) {
        fsMap.set(parsed.id, parsed);
        list.push(parsed);
      }
    });
    list.sort((a, b) => (new Date(b.createdAt).getTime() || 0) - (new Date(a.createdAt).getTime() || 0));
    return { orders: list, firestoreMap: fsMap };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export function fsWatchAllOrders(
  onOrders: (orders: Order[], firestoreMap: Map<string, Order>) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'orders';
  const q = query(collection(db, 'orders'), limit(1000));
  return onSnapshot(
    q,
    snapshot => {
      const fsMap = new Map<string, Order>();
      const list: Order[] = [];
      snapshot.forEach(docSnap => {
        const parsed = parseFirestoreOrder(docSnap.data() as Record<string, unknown>, docSnap.id);
        if (parsed.id) {
          fsMap.set(parsed.id, parsed);
          list.push(parsed);
        }
      });
      list.sort((a, b) => (new Date(b.createdAt).getTime() || 0) - (new Date(a.createdAt).getTime() || 0));
      onOrders(list, fsMap);
    },
    error => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    }
  );
}

export async function fsConfirmOrderPaid(
  order: Order,
  confirmationRef: string,
  existsInFirestore: boolean
): Promise<void> {
  const path = `orders/${order.id}`;
  const nowIso = new Date().toISOString();
  const nextOrderStatus: Order['orderStatus'] =
    order.orderStatus === 'DISPATCHED' ||
    order.orderStatus === 'OUT_FOR_DELIVERY' ||
    order.orderStatus === 'DELIVERED'
      ? order.orderStatus
      : 'CONFIRMED';

  try {
    if (!existsInFirestore) {
      const paidOrder: Order = {
        ...order,
        paymentStatus: 'PAID',
        orderStatus: nextOrderStatus,
        paymentInitiated: true,
        gatewayTransactionId: confirmationRef,
        paymentVerifiedAt: nowIso,
        paymentFailureReason: undefined,
      };
      const batch = writeBatch(db);
      batch.set(doc(db, 'orders', order.id), buildOrderCreateDoc(paidOrder));
      batch.set(doc(db, 'orderStatuses', order.id), buildPublicStatusCreateDoc(paidOrder));
      if (isSafeFirestoreId(order.id)) {
        batch.delete(doc(db, 'deletedOrders', order.id));
      }
      await batch.commit();
    } else {
      const batch = writeBatch(db);
      batch.update(doc(db, 'orders', order.id), {
        paymentStatus: 'PAID',
        orderStatus: nextOrderStatus,
        gatewayTransactionId: confirmationRef,
        paymentVerifiedAt: nowIso,
        paymentInitiated: true,
        paymentFailureReason: deleteField(),
        updatedAt: serverTimestamp(),
      });
      const statusSnap = await getDoc(doc(db, 'orderStatuses', order.id)).catch(() => null);
      if (statusSnap && statusSnap.exists()) {
        batch.update(doc(db, 'orderStatuses', order.id), {
          paymentStatus: 'PAID',
          orderStatus: nextOrderStatus,
          gatewayTransactionId: confirmationRef,
          paymentFailureReason: deleteField(),
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(
          doc(db, 'orderStatuses', order.id),
          buildPublicStatusCreateDoc({
            ...order,
            paymentStatus: 'PAID',
            orderStatus: nextOrderStatus,
            gatewayTransactionId: confirmationRef,
          })
        );
      }
      if (isSafeFirestoreId(order.id)) {
        batch.delete(doc(db, 'deletedOrders', order.id));
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function fsMarkOrderFailed(
  order: Order,
  reason: string,
  existsInFirestore: boolean
): Promise<void> {
  const path = `orders/${order.id}`;
  const cleanReason = clampString(reason, 'No UPI payment received for this order.', 1, 200);
  try {
    const batch = writeBatch(db);
    if (!existsInFirestore) {
      const pendingOrder: Order = {
        ...order,
        paymentStatus: 'PENDING',
        orderStatus: 'PENDING_CONFIRMATION',
      };
      batch.set(doc(db, 'orders', order.id), buildOrderCreateDoc(pendingOrder));
      batch.set(doc(db, 'orderStatuses', order.id), buildPublicStatusCreateDoc(pendingOrder));
      await batch.commit();
      // Then mark failed cleanly on existing doc
      const failBatch = writeBatch(db);
      failBatch.update(doc(db, 'orders', order.id), {
        paymentStatus: 'FAILED',
        orderStatus: 'PAYMENT_FAILED',
        paymentFailureReason: cleanReason,
        updatedAt: serverTimestamp(),
      });
      failBatch.update(doc(db, 'orderStatuses', order.id), {
        paymentStatus: 'FAILED',
        orderStatus: 'PAYMENT_FAILED',
        paymentFailureReason: cleanReason,
        updatedAt: serverTimestamp(),
      });
      await failBatch.commit();
    } else {
      batch.update(doc(db, 'orders', order.id), {
        paymentStatus: 'FAILED',
        orderStatus: 'PAYMENT_FAILED',
        paymentFailureReason: cleanReason,
        updatedAt: serverTimestamp(),
      });
      const statusRef = doc(db, 'orderStatuses', order.id);
      const statusSnap = await getDoc(statusRef).catch(() => null);
      if (statusSnap && statusSnap.exists()) {
        batch.update(statusRef, {
          paymentStatus: 'FAILED',
          orderStatus: 'PAYMENT_FAILED',
          paymentFailureReason: cleanReason,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(
          statusRef,
          buildPublicStatusCreateDoc({
            ...order,
            paymentStatus: 'FAILED',
            orderStatus: 'PAYMENT_FAILED',
            paymentFailureReason: cleanReason,
          })
        );
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function fsUpdateDeliveryStatus(
  order: Order,
  nextStatus: Order['orderStatus'],
  existsInFirestore: boolean
): Promise<void> {
  const path = `orders/${order.id}`;
  try {
    const batch = writeBatch(db);
    if (!existsInFirestore) {
      const updatedOrder: Order = { ...order, orderStatus: nextStatus };
      batch.set(doc(db, 'orders', order.id), buildOrderCreateDoc(updatedOrder));
      batch.set(doc(db, 'orderStatuses', order.id), buildPublicStatusCreateDoc(updatedOrder));
    } else {
      batch.update(doc(db, 'orders', order.id), {
        orderStatus: nextStatus,
        updatedAt: serverTimestamp(),
      });
      const statusRef = doc(db, 'orderStatuses', order.id);
      const statusSnap = await getDoc(statusRef).catch(() => null);
      if (statusSnap && statusSnap.exists()) {
        batch.update(statusRef, {
          orderStatus: nextStatus,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(
          statusRef,
          buildPublicStatusCreateDoc({
            ...order,
            orderStatus: nextStatus,
          })
        );
      }
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function fsDeleteOrder(orderId: string): Promise<void> {
  const cleanId = typeof orderId === 'string' ? orderId.trim() : '';
  if (!isSafeFirestoreId(cleanId)) return;
  const path = `orders/${cleanId}`;
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'orders', cleanId));
    batch.delete(doc(db, 'orderStatuses', cleanId));
    batch.set(doc(db, 'deletedOrders', cleanId), {
      orderId: cleanId,
      deletedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function fsMarkOrdersDeleted(orderIds: string[]): Promise<void> {
  const cleanIds = Array.from(new Set(orderIds.map(id => (typeof id === 'string' ? id.trim() : '')).filter(isSafeFirestoreId)));
  if (cleanIds.length === 0) return;
  const path = 'deletedOrders';
  try {
    // 120 orders * 3 writes = 360 writes (< 500 batch limit)
    for (let i = 0; i < cleanIds.length; i += 120) {
      const chunk = cleanIds.slice(i, i + 120);
      const batch = writeBatch(db);
      for (const id of chunk) {
        batch.delete(doc(db, 'orders', id));
        batch.delete(doc(db, 'orderStatuses', id));
        batch.set(doc(db, 'deletedOrders', id), {
          orderId: id,
          deletedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function fsFetchDeletedOrderIds(): Promise<string[]> {
  const path = 'deletedOrders';
  try {
    const q = query(collection(db, 'deletedOrders'), limit(1000));
    const snapshot = await getDocs(q);
    const ids: string[] = [];
    snapshot.forEach(docSnap => {
      const d = docSnap.data() as Record<string, unknown>;
      const id = typeof d.orderId === 'string' ? d.orderId.trim() : docSnap.id;
      if (isSafeFirestoreId(id)) ids.push(id);
    });
    return ids;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export function fsWatchDeletedOrders(
  onDeletedIds: (ids: string[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'deletedOrders';
  const q = query(collection(db, 'deletedOrders'), limit(1000));
  return onSnapshot(
    q,
    snapshot => {
      const ids: string[] = [];
      snapshot.forEach(docSnap => {
        const d = docSnap.data() as Record<string, unknown>;
        const id = typeof d.orderId === 'string' ? d.orderId.trim() : docSnap.id;
        if (isSafeFirestoreId(id)) ids.push(id);
      });
      onDeletedIds(ids);
    },
    error => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    }
  );
}

export async function fsDeleteUnpaidOrder(orderId: string): Promise<void> {
  return fsDeleteOrder(orderId);
}

export async function fsClearAllUnpaidOrders(unpaidIds: string[]): Promise<void> {
  const cleanIds = Array.from(new Set(unpaidIds.map(id => (typeof id === 'string' ? id.trim() : '')).filter(isSafeFirestoreId)));
  if (cleanIds.length === 0) return;
  const path = 'orders';
  try {
    for (let i = 0; i < cleanIds.length; i += 200) {
      const chunk = cleanIds.slice(i, i + 200);
      const batch = writeBatch(db);
      for (const id of chunk) {
        batch.delete(doc(db, 'orders', id));
        batch.delete(doc(db, 'orderStatuses', id));
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function fsCreateManualOrder(order: Order): Promise<void> {
  const path = `orders/${order.id}`;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'orders', order.id), buildOrderCreateDoc(order));
    batch.set(doc(db, 'orderStatuses', order.id), buildPublicStatusCreateDoc(order));
    if (isSafeFirestoreId(order.id)) {
      batch.delete(doc(db, 'deletedOrders', order.id));
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

const FS_DELIVERY_RANK: Record<Order['orderStatus'], number> = {
  PAYMENT_FAILED: 0,
  PENDING_CONFIRMATION: 1,
  CONFIRMED: 2,
  DISPATCHED: 3,
  OUT_FOR_DELIVERY: 4,
  DELIVERED: 5,
};

export async function fsSyncPaidOrdersToCloud(
  paidOrdersToHeal: Order[],
  firestoreMap: Map<string, Order>,
  deletedIdsSet?: Set<string>
): Promise<void> {
  if (paidOrdersToHeal.length === 0) return;
  for (const ord of paidOrdersToHeal) {
    if (ord.paymentStatus !== 'PAID') continue;
    if (deletedIdsSet?.has(ord.id)) continue;
    try {
      const existingFs = firestoreMap.get(ord.id);
      const batch = writeBatch(db);
      let hasWrites = false;

      if (!existingFs) {
        batch.set(doc(db, 'orders', ord.id), buildOrderCreateDoc(ord));
        batch.set(doc(db, 'orderStatuses', ord.id), buildPublicStatusCreateDoc(ord));
        hasWrites = true;
      } else if (existingFs.paymentStatus !== 'PAID') {
        const ref = ord.gatewayTransactionId || `FOUNDER-CONFIRMED-${Date.now().toString().slice(-6)}`;
        const verifiedAt = ord.paymentVerifiedAt || new Date().toISOString();
        const nextStatus =
          ord.orderStatus === 'DISPATCHED' ||
          ord.orderStatus === 'OUT_FOR_DELIVERY' ||
          ord.orderStatus === 'DELIVERED'
            ? ord.orderStatus
            : 'CONFIRMED';

        batch.update(doc(db, 'orders', ord.id), {
          paymentStatus: 'PAID',
          orderStatus: nextStatus,
          gatewayTransactionId: ref,
          paymentVerifiedAt: verifiedAt,
          paymentInitiated: true,
          paymentFailureReason: deleteField(),
          updatedAt: serverTimestamp(),
        });

        const statusRef = doc(db, 'orderStatuses', ord.id);
        const statusSnap = await getDoc(statusRef);
        if (statusSnap.exists()) {
          batch.update(statusRef, {
            paymentStatus: 'PAID',
            orderStatus: nextStatus,
            gatewayTransactionId: ref,
            paymentFailureReason: deleteField(),
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(
            statusRef,
            buildPublicStatusCreateDoc({
              ...ord,
              paymentStatus: 'PAID',
              orderStatus: nextStatus,
              gatewayTransactionId: ref,
            })
          );
        }
        hasWrites = true;
      } else if (FS_DELIVERY_RANK[ord.orderStatus] > FS_DELIVERY_RANK[existingFs.orderStatus]) {
        // Strictly forward-only delivery stage progression; never downgrade or overwrite an already-accepted order
        batch.update(doc(db, 'orders', ord.id), {
          orderStatus: ord.orderStatus,
          updatedAt: serverTimestamp(),
        });

        const statusRef = doc(db, 'orderStatuses', ord.id);
        const statusSnap = await getDoc(statusRef);
        if (statusSnap.exists()) {
          batch.update(statusRef, {
            orderStatus: ord.orderStatus,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(statusRef, buildPublicStatusCreateDoc(ord));
        }
        hasWrites = true;
      }

      if (hasWrites) {
        await batch.commit();
      }
    } catch (err) {
      console.warn(`Firestore sync-paid skipped for ${ord.id}:`, err);
    }
  }
}

export async function fsSyncAwaitingOrdersToCloud(
  pendingOrdersToHeal: Order[],
  firestoreMap: Map<string, Order>,
  deletedIdsSet?: Set<string>
): Promise<void> {
  if (pendingOrdersToHeal.length === 0) return;
  for (const ord of pendingOrdersToHeal) {
    if (ord.paymentStatus !== 'PENDING') continue;
    if (!isFromAwaitingPersistEpoch(ord)) continue;
    if (deletedIdsSet?.has(ord.id)) continue;
    if (firestoreMap.has(ord.id)) continue;
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'orders', ord.id), buildOrderCreateDoc({ ...ord, orderStatus: 'PENDING_CONFIRMATION' }));
      batch.set(
        doc(db, 'orderStatuses', ord.id),
        buildPublicStatusCreateDoc({ ...ord, orderStatus: 'PENDING_CONFIRMATION' })
      );
      await batch.commit();
    } catch (err) {
      console.warn(`Firestore sync-awaiting skipped for ${ord.id}:`, err);
    }
  }
}

export interface StorePaymentConfig {
  upiId: string;
  upiName: string;
  backupUpiId?: string;
  backupUpiName?: string;
  upiMobileNumber?: string;
  qrMode?: 'standard' | 'auto_amount';
}

export async function fsGetPaymentConfig(): Promise<StorePaymentConfig | null> {
  const path = 'storeConfig/payment';
  try {
    const snap = await getDoc(doc(db, 'storeConfig', 'payment'));
    if (!snap.exists()) return null;
    const d = snap.data() as Record<string, unknown>;
    const upiId = typeof d.upiId === 'string' ? d.upiId.trim() : '';
    const upiName = typeof d.upiName === 'string' ? d.upiName.trim() : '';
    if (!upiId || !upiName) return null;
    const qrMode: StorePaymentConfig['qrMode'] =
      d.qrMode === 'auto_amount' ? 'auto_amount' : 'standard';
    return {
      upiId,
      upiName,
      qrMode,
      ...(typeof d.backupUpiId === 'string' && d.backupUpiId.trim() ? { backupUpiId: d.backupUpiId.trim() } : {}),
      ...(typeof d.backupUpiName === 'string' && d.backupUpiName.trim()
        ? { backupUpiName: d.backupUpiName.trim() }
        : {}),
      ...(typeof d.upiMobileNumber === 'string' && d.upiMobileNumber.trim()
        ? { upiMobileNumber: d.upiMobileNumber.trim() }
        : {}),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function fsSavePaymentConfig(cfg: StorePaymentConfig): Promise<void> {
  const path = 'storeConfig/payment';
  try {
    const payload: Record<string, unknown> = {
      upiId: clampString(cfg.upiId, 'guddan1102@okhdfcbank', 5, 64),
      upiName: clampString(cfg.upiName, 'Ssanchi Agarwal', 2, 80),
      qrMode: cfg.qrMode === 'auto_amount' ? 'auto_amount' : 'standard',
      updatedAt: serverTimestamp(),
    };
    if (cfg.backupUpiId?.trim()) {
      payload.backupUpiId = cfg.backupUpiId.trim().slice(0, 64);
    }
    if (cfg.backupUpiName?.trim()) {
      payload.backupUpiName = cfg.backupUpiName.trim().slice(0, 80);
    }
    if (cfg.upiMobileNumber?.trim()) {
      payload.upiMobileNumber = cfg.upiMobileNumber.trim().slice(0, 20);
    }
    await setDoc(doc(db, 'storeConfig', 'payment'), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}
