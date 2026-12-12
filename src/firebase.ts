import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, User } from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  doc,
  getDocFromServer,
  Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const firebaseProjectId = firebaseConfig.projectId;
export const firebaseDatabaseId = firebaseConfig.firestoreDatabaseId;
export const firebaseApiKey = firebaseConfig.apiKey;

export async function checkDomainAuthorizedInFirebase(
  hostname: string
): Promise<{ authorized: boolean | null; authorizedDomains: string[] }> {
  const cleanHost = hostname.trim().toLowerCase();
  if (!cleanHost) return { authorized: null, authorizedDomains: [] };
  if (cleanHost === 'localhost' || cleanHost === '127.0.0.1') {
    return { authorized: true, authorizedDomains: ['localhost'] };
  }
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects?key=${encodeURIComponent(firebaseConfig.apiKey)}`,
      { cache: 'no-store' }
    );
    if (!res.ok) return { authorized: null, authorizedDomains: [] };
    const data = (await res.json()) as { authorizedDomains?: unknown };
    if (!Array.isArray(data.authorizedDomains)) {
      return { authorized: null, authorizedDomains: [] };
    }
    const domains = data.authorizedDomains
      .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
      .map(d => d.trim().toLowerCase());
    const authorized = domains.some(
      d => d === cleanHost || (d.startsWith('*.') && cleanHost.endsWith(d.slice(1)))
    );
    return { authorized, authorizedDomains: domains };
  } catch {
    return { authorized: null, authorizedDomains: [] };
  }
}

function createFirestoreInstance(): Firestore {
  try {
    return initializeFirestore(
      app,
      { experimentalAutoDetectLongPolling: true },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = createFirestoreInstance();
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

const AUTHORIZED_FOUNDER_DIGESTS = new Set([
  '5e378756:3f412c6a',
]);

function computeFounderDigest(email: string): string {
  const s = email.trim().toLowerCase();
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (c + i) & 0xff;
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}:${h2.toString(16).padStart(8, '0')}`;
}

export function isAuthorizedFounderUser(user: User | null): boolean {
  if (!user || !user.email || !user.emailVerified) return false;
  return AUTHORIZED_FOUNDER_DIGESTS.has(computeFounderDigest(user.email));
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map(provider => ({
          providerId: provider.providerId ?? null,
          email: provider.email ?? null,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  void testConnection();
}
