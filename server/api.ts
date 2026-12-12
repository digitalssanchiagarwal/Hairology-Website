import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Order, OrderAnalytics, ProductSalesMetric } from '../src/types/index.js';

const AWAITING_PERSIST_FROM_ISO = '2026-12-10T18:30:00.000Z';
const AWAITING_PERSIST_FROM_MS = Date.parse(AWAITING_PERSIST_FROM_ISO);

function isFromAwaitingPersistEpoch(order: Pick<Order, 'createdAt'>): boolean {
  const ts = Date.parse(order.createdAt);
  return Number.isFinite(ts) && ts >= AWAITING_PERSIST_FROM_MS;
}

const AUTHORIZED_FOUNDER_EMAIL_HASHES = new Set([
  '79af972227f5ba85b98a0c20bfec6834fa4575e6e8b33d9399350f6e3c623028',
]);
const REVOKED_FOUNDER_EMAIL_HASHES = new Set([
  '8c095f9276dbd5c3a691934538fd21bae818f2152a8588bc30195dc886114282',
  '2b54bc48854ede38cc2ea133c321fb68964de70a928997fc73df4cdaa5047663',
]);
const FALLBACK_FOUNDER_CODE_HASH =
  'e5bb044b4f5763cb6a5b3eb9a5905033:7adf1a69a09a85e4b993c6df600925092d203e9c0726af9eba853a63aaa79f3b14fa94c522d0e799b8b17e329db8107506400b1f8850ce5455e0941629d5e8df';
const WEAK_COMMON_CODES = new Set([
  '1234',
  '0000',
  '123456',
  '654321',
  '000000',
  '111111',
  '12345678',
  '123456789',
  '987654321',
  'password',
  'password1',
  'password123',
  'admin123',
  'admin1234',
  'welcome1',
  'letmein1',
  'qwerty12',
  'qwerty123',
  'automatic',
  'default123',
]);
const SESSION_TOKEN_TTL_MS = 2 * 60 * 60 * 1000;
const MIN_FOUNDER_TOKEN_VERSION = 3;
const SESSION_KEY_EPOCH = 'v3-revoked-2026-12-11';
const RUNTIME_FALLBACK_SESSION_KEY = crypto.randomBytes(32).toString('hex');

function getSessionSigningKey(): string {
  const explicitSecret = process.env.FOUNDER_SESSION_SECRET?.trim();
  if (explicitSecret && explicitSecret.length >= 16) {
    return crypto.createHash('sha256').update(`hairology:session:${SESSION_KEY_EPOCH}:${explicitSecret}`).digest('hex');
  }
  const serverSecretMaterial = [
    process.env.FOUNDER_ACCESS_CODE?.trim(),
    process.env.UPI_WEBHOOK_SECRET?.trim(),
    process.env.GEMINI_API_KEY?.trim(),
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim(),
  ]
    .filter((v): v is string => Boolean(v && v.length >= 8))
    .join('|');
  if (serverSecretMaterial) {
    return crypto
      .createHash('sha256')
      .update(`hairology:derived-session:${SESSION_KEY_EPOCH}:${serverSecretMaterial}`)
      .digest('hex');
  }
  // Serverless multi-instance consistency (Vercel / Cloud Run when no custom secrets are configured yet):
  // derive deterministically from platform-injected deployment env vars + active password hash so
  // Container B verifies tokens signed by Container A without ever kicking the founder out.
  const platformMaterial = [
    process.env.VERCEL_PROJECT_ID?.trim(),
    process.env.VERCEL_ORG_ID?.trim(),
    process.env.VERCEL_DEPLOYMENT_ID?.trim(),
    process.env.VERCEL_URL?.trim(),
    process.env.AWS_LAMBDA_FUNCTION_NAME?.trim(),
    process.env.K_SERVICE?.trim(),
    process.env.K_REVISION?.trim(),
    process.env.GOOGLE_CLOUD_PROJECT?.trim(),
  ]
    .filter((v): v is string => Boolean(v && v.length >= 3))
    .join('|');
  if (platformMaterial) {
    const cfg = readFounderConfig();
    const verifierMaterial =
      typeof cfg.accessCodeHash === 'string' && cfg.accessCodeHash.includes(':')
        ? cfg.accessCodeHash
        : FALLBACK_FOUNDER_CODE_HASH;
    return crypto
      .createHash('sha256')
      .update(`hairology:platform-session:${SESSION_KEY_EPOCH}:${platformMaterial}:${verifierMaterial}`)
      .digest('hex');
  }
  return RUNTIME_FALLBACK_SESSION_KEY;
}
const CONNECTED_UPI_ID = 'guddan1102@okhdfcbank';
const CONNECTED_UPI_NAME = 'HAIROLOGY';
const OWNER_WHATSAPP_DIGITS = (process.env.OWNER_WHATSAPP_NUMBER || '918104559706').replace(/\D/g, '');

const SEED_DATA_DIR = path.resolve(process.cwd(), '.data');
function resolveWritableDataDir(): string {
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    return '/tmp/hairology-data';
  }
  try {
    if (!fs.existsSync(SEED_DATA_DIR)) {
      fs.mkdirSync(SEED_DATA_DIR, { recursive: true });
    }
    fs.accessSync(SEED_DATA_DIR, fs.constants.W_OK);
    return SEED_DATA_DIR;
  } catch {
    return '/tmp/hairology-data';
  }
}
const DATA_DIR = resolveWritableDataDir();
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
const ORDERS_BACKUP_FILE = path.join(DATA_DIR, 'orders.backup.json');
const DISMISSED_FILE = path.join(DATA_DIR, 'dismissed_orders.json');
const CONFIG_FILE = path.join(DATA_DIR, 'founder_config.json');
let memoryFounderConfig: FounderConfig | null = null;

interface PersistedSessionHash {
  hash: string;
  email: string;
  v: number;
  exp: number;
}

interface FounderConfig {
  accessCodeHash?: string;
  tokenVersion?: number;
  sessionHashes?: PersistedSessionHash[];
  cardPaymentLink?: string;
  upiId?: string;
  upiName?: string;
  backupUpiId?: string;
  backupUpiName?: string;
  upiMobileNumber?: string;
  qrMode?: 'standard' | 'auto_amount';
  purgedOrderIds?: string[];
}

function ensureDataDir(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    // When running on serverless ephemeral storage (/tmp), seed from bundled .data/ committed in GitHub
    if (DATA_DIR !== SEED_DATA_DIR) {
      const seedOrders = path.join(SEED_DATA_DIR, 'orders.json');
      const seedBackup = path.join(SEED_DATA_DIR, 'orders.backup.json');
      const seedConfig = path.join(SEED_DATA_DIR, 'founder_config.json');
      if (!fs.existsSync(ORDERS_FILE) && fs.existsSync(seedOrders)) {
        fs.copyFileSync(seedOrders, ORDERS_FILE);
      }
      if (!fs.existsSync(ORDERS_BACKUP_FILE) && fs.existsSync(seedBackup)) {
        fs.copyFileSync(seedBackup, ORDERS_BACKUP_FILE);
      }
      if (!fs.existsSync(CONFIG_FILE) && fs.existsSync(seedConfig)) {
        fs.copyFileSync(seedConfig, CONFIG_FILE);
      }
    }
  } catch (err) {
    console.error('Data directory setup notice:', err);
  }
}

function readOrders(): Order[] {
  try {
    ensureDataDir();
    const purgedSet = new Set(readPurgedOrderIds());
    let mainOrders: Order[] = [];
    if (fs.existsSync(ORDERS_FILE)) {
      const raw = fs.readFileSync(ORDERS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      mainOrders = Array.isArray(parsed)
        ? (parsed as Order[]).filter(o => o && typeof o.id === 'string' && !purgedSet.has(o.id))
        : [];
    }

    if (fs.existsSync(ORDERS_BACKUP_FILE)) {
      try {
        const backupRaw = fs.readFileSync(ORDERS_BACKUP_FILE, 'utf-8');
        const backupParsed = JSON.parse(backupRaw);
        const backupPaid = Array.isArray(backupParsed)
          ? (backupParsed as Order[]).filter(
              o => o && typeof o.id === 'string' && o.paymentStatus === 'PAID' && !purgedSet.has(o.id)
            )
          : [];
        if (backupPaid.length > 0) {
          const map = new Map<string, Order>();
          for (const ord of mainOrders) {
            if (ord && typeof ord.id === 'string' && !purgedSet.has(ord.id)) map.set(ord.id, ord);
          }
          let restored = false;
          for (const paidOrd of backupPaid) {
            const existing = map.get(paidOrd.id);
            if (!existing || existing.paymentStatus !== 'PAID') {
              map.set(paidOrd.id, paidOrd);
              restored = true;
            }
          }
          if (restored) {
            const merged = Array.from(map.values()).sort(
              (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
            );
            fs.writeFileSync(ORDERS_FILE, JSON.stringify(merged, null, 2), 'utf-8');
            return merged;
          }
        }
      } catch {
        // ignore backup read error
      }
    }

    if (!fs.existsSync(ORDERS_FILE)) {
      fs.writeFileSync(ORDERS_FILE, JSON.stringify([], null, 2), 'utf-8');
    }
    return mainOrders;
  } catch (err) {
    console.error('Error reading orders file:', err);
    return [];
  }
}

function writeOrders(orders: Order[]): void {
  try {
    ensureDataDir();
    const purgedSet = new Set(readPurgedOrderIds());
    const cleanOrders = orders.filter(o => o && typeof o.id === 'string' && !purgedSet.has(o.id));
    const tempFile = `${ORDERS_FILE}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(cleanOrders, null, 2), 'utf-8');
    fs.renameSync(tempFile, ORDERS_FILE);

    const paidOrders = cleanOrders.filter(o => o.paymentStatus === 'PAID');
    let existingBackup: Order[] = [];
    if (fs.existsSync(ORDERS_BACKUP_FILE)) {
      try {
        const rawB = fs.readFileSync(ORDERS_BACKUP_FILE, 'utf-8');
        const parsedB = JSON.parse(rawB);
        if (Array.isArray(parsedB)) existingBackup = parsedB as Order[];
      } catch {
        // ignore
      }
    }
    const backupMap = new Map<string, Order>();
    for (const ord of [...existingBackup, ...paidOrders]) {
      if (ord && typeof ord.id === 'string' && ord.paymentStatus === 'PAID' && !purgedSet.has(ord.id)) {
        backupMap.set(ord.id, ord);
      }
    }
    const backupTemp = `${ORDERS_BACKUP_FILE}.tmp`;
    fs.writeFileSync(
      backupTemp,
      JSON.stringify(Array.from(backupMap.values()), null, 2),
      'utf-8'
    );
    fs.renameSync(backupTemp, ORDERS_BACKUP_FILE);
  } catch (err) {
    console.error('Error writing orders file:', err);
  }
}

function readDismissedIds(): string[] {
  try {
    ensureDataDir();
    if (fs.existsSync(DISMISSED_FILE)) {
      const raw = fs.readFileSync(DISMISSED_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    }
  } catch {
    // ignore
  }
  return [];
}

function addDismissedIds(ids: string[]): string[] {
  if (ids.length === 0) return readDismissedIds();
  try {
    ensureDataDir();
    const merged = Array.from(new Set([...readDismissedIds(), ...ids])).slice(-500);
    const tmp = `${DISMISSED_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf-8');
    fs.renameSync(tmp, DISMISSED_FILE);
    return merged;
  } catch {
    return readDismissedIds();
  }
}

function removeDismissedIdFromDisk(id: string): void {
  try {
    ensureDataDir();
    const current = readDismissedIds();
    const next = current.filter(x => x !== id);
    if (next.length !== current.length) {
      const tmp = `${DISMISSED_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf-8');
      fs.renameSync(tmp, DISMISSED_FILE);
    }
  } catch {
    // ignore
  }
}

function readFounderConfig(): FounderConfig {
  try {
    ensureDataDir();
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = fs.readFileSync(CONFIG_FILE, 'utf-8');
      const cfg = JSON.parse(raw) as FounderConfig & { accessCode?: string };
      if (cfg && typeof cfg === 'object') {
        // Strip any legacy plaintext accessCode from disk automatically
        if ('accessCode' in cfg) {
          const legacyCode = typeof cfg.accessCode === 'string' ? cfg.accessCode.trim() : '';
          delete cfg.accessCode;
          if (!cfg.accessCodeHash && legacyCode.length >= 6 && !isWeakOrCompromisedCode(legacyCode)) {
            cfg.accessCodeHash = hashPasscode(legacyCode);
          }
          try {
            fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf-8');
          } catch {
            // ignore read-only disk
          }
        }
        memoryFounderConfig = cfg;
        return cfg;
      }
    }
  } catch (err) {
    console.error('Error reading founder config:', err);
  }
  return memoryFounderConfig || {};
}

function writeFounderConfig(patch: Partial<FounderConfig>): void {
  const current = readFounderConfig();
  const next: FounderConfig & { accessCode?: string } = { ...current, ...patch };
  delete next.accessCode;
  memoryFounderConfig = next;
  try {
    ensureDataDir();
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf-8');
  } catch (err) {
    console.error('Error writing founder config (kept in memory):', err);
  }
}

function readPurgedOrderIds(): string[] {
  const cfg = readFounderConfig();
  return Array.isArray(cfg.purgedOrderIds)
    ? cfg.purgedOrderIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : [];
}

function addPurgedOrderId(id: string): string[] {
  return addPurgedOrderIds([id]);
}

function addPurgedOrderIds(ids: string[]): string[] {
  const cleanIds = ids
    .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    .map(x => x.trim());
  if (cleanIds.length === 0) return readPurgedOrderIds();
  const current = readPurgedOrderIds();
  const next = Array.from(new Set([...current, ...cleanIds])).slice(-500);
  writeFounderConfig({ purgedOrderIds: next });
  return next;
}

function removePurgedOrderId(id: string): void {
  const current = readPurgedOrderIds();
  if (current.includes(id)) {
    writeFounderConfig({ purgedOrderIds: current.filter(x => x !== id) });
  }
}

function hasSequentialChars(str: string): boolean {
  const lower = str.toLowerCase();
  const sequences = ['012345', '123456', '234567', '345678', '456789', '987654', '876543', '765432', '654321', 'abcdef', 'qwerty', 'asdfgh'];
  return sequences.some(seq => lower.includes(seq));
}

function isWeakOrCompromisedCode(code: string): boolean {
  const trimmed = code.trim();
  if (!trimmed) return true;
  if (WEAK_COMMON_CODES.has(trimmed.toLowerCase())) return true;
  if (/^(.)\1+$/.test(trimmed)) return true;
  if (hasSequentialChars(trimmed)) return true;
  return false;
}

function validateNewPasscodeStrength(code: string): string | null {
  const trimmed = code.trim();
  if (trimmed.length < 8) {
    return 'Access code must be at least 8 characters long.';
  }
  if (trimmed.length > 64) {
    return 'Access code must be 64 characters or fewer.';
  }
  if (!/[a-zA-Z]/.test(trimmed) || !/[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(trimmed)) {
    return 'Use a custom private code combining letters and numbers/symbols (no numeric-only or automatic codes).';
  }
  if (isWeakOrCompromisedCode(trimmed)) {
    return 'Please choose a stronger private code. Reusing simple, sequential, or automatic codes is blocked.';
  }
  return null;
}

async function getFirebaseAdminAuth() {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as { projectId?: unknown };
    const projectId = typeof parsed.projectId === 'string' ? parsed.projectId.trim() : '';
    if (!projectId || projectId === 'remixed-project-id') return null;
    const [{ initializeApp, getApps, getApp }, { getAuth }] = await Promise.all([
      import('firebase-admin/app'),
      import('firebase-admin/auth'),
    ]);
    const adminApp = getApps().length ? getApp() : initializeApp({ projectId });
    return getAuth(adminApp);
  } catch (err) {
    console.error('Firebase Admin auth init error:', err);
    return null;
  }
}

async function verifyFounderGoogleIdToken(idToken: unknown): Promise<{ email: string } | null> {
  if (typeof idToken !== 'string' || idToken.trim().length < 20) return null;
  const adminAuth = await getFirebaseAdminAuth();
  if (!adminAuth) return null;
  try {
    const decoded = await adminAuth.verifyIdToken(idToken.trim());
    if (decoded.email_verified !== true || typeof decoded.email !== 'string') return null;
    const normalizedEmail = decoded.email.trim().toLowerCase();
    if (!isAuthorizedFounderEmail(normalizedEmail)) return null;
    return { email: normalizedEmail };
  } catch {
    return null;
  }
}

function hashPasscode(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyHashedPasscode(plain: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  try {
    const expectedBuf = Buffer.from(parts[1], 'hex');
    const actualBuf = crypto.scryptSync(plain, parts[0], 64);
    if (expectedBuf.length !== actualBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  } catch {
    return false;
  }
}

function verifyPlainEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a).digest();
  const digestB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function getEnvFounderCode(): string | null {
  const raw = (process.env.FOUNDER_ACCESS_CODE || '').trim();
  if (!raw || isWeakOrCompromisedCode(raw)) return null;
  return raw;
}

function getAuthConfigurationState(): {
  envCode: string | null;
  accessCodeHash: string | null;
  setupRequired: boolean;
  envConfigured: boolean;
  tokenVersion: number;
} {
  const envCode = getEnvFounderCode();
  const cfg = readFounderConfig();
  const accessCodeHash =
    typeof cfg.accessCodeHash === 'string' && cfg.accessCodeHash.includes(':')
      ? cfg.accessCodeHash
      : null;
  const storedVersion =
    typeof cfg.tokenVersion === 'number' && Number.isFinite(cfg.tokenVersion) && cfg.tokenVersion >= 1
      ? cfg.tokenVersion
      : MIN_FOUNDER_TOKEN_VERSION;
  const tokenVersion = Math.max(MIN_FOUNDER_TOKEN_VERSION, storedVersion);
  return {
    envCode,
    accessCodeHash,
    setupRequired: false,
    envConfigured: !accessCodeHash && Boolean(envCode),
    tokenVersion,
  };
}

function verifySubmittedPasscode(input: string): boolean {
  const clean = input.trim();
  if (!clean || isWeakOrCompromisedCode(clean)) return false;
  const state = getAuthConfigurationState();
  if (state.accessCodeHash) {
    return verifyHashedPasscode(clean, state.accessCodeHash);
  }
  if (state.envCode && verifyPlainEqual(clean, state.envCode)) {
    return true;
  }
  return verifyHashedPasscode(clean, FALLBACK_FOUNDER_CODE_HASH);
}

function hashTokenDigest(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function signFounderToken(email: string, tokenVersion: number): string {
  const normalizedEmail = email.trim().toLowerCase();
  const exp = Date.now() + SESSION_TOKEN_TTL_MS;
  const payload = {
    email: normalizedEmail,
    v: tokenVersion,
    exp,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(encodedPayload)
    .digest('base64url');
  const token = `${encodedPayload}.${sig}`;

  try {
    const cfg = readFounderConfig();
    const now = Date.now();
    const existing = Array.isArray(cfg.sessionHashes)
      ? cfg.sessionHashes.filter(
          s =>
            s &&
            typeof s.hash === 'string' &&
            typeof s.email === 'string' &&
            s.v === tokenVersion &&
            s.exp > now
        )
      : [];
    const nextHashes = [
      ...existing.slice(-14),
      {
        hash: hashTokenDigest(token),
        email: normalizedEmail,
        v: tokenVersion,
        exp,
      },
    ];
    writeFounderConfig({ sessionHashes: nextHashes });
  } catch (err) {
    console.warn('Could not persist session digest:', err);
  }

  return token;
}

const revokedTokenDigests = new Set<string>();

function verifyFounderToken(token: string): { email: string; v: number } | null {
  const cleanToken = token.trim();
  const incomingDigest = hashTokenDigest(cleanToken);
  if (revokedTokenDigests.has(incomingDigest)) return null;
  const parts = cleanToken.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [encodedPayload, providedSig] = parts;
  const { tokenVersion } = getAuthConfigurationState();

  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(encodedPayload)
    .digest('base64url');

  if (verifyPlainEqual(providedSig, expectedSig)) {
    try {
      const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf-8')) as {
        email?: unknown;
        v?: unknown;
        exp?: unknown;
      };
      if (
        typeof parsed.email === 'string' &&
        isAuthorizedFounderEmail(parsed.email) &&
        typeof parsed.exp === 'number' &&
        parsed.exp > Date.now() &&
        typeof parsed.v === 'number' &&
        parsed.v === tokenVersion
      ) {
        return { email: parsed.email.trim().toLowerCase(), v: parsed.v };
      }
    } catch {
      return null;
    }
  }

  // Fallback across server restarts: check one-way SHA-256 session digest in founder_config.json
  try {
    const cfg = readFounderConfig();
    const digests = Array.isArray(cfg.sessionHashes) ? cfg.sessionHashes : [];
    const incomingDigest = hashTokenDigest(cleanToken);
    const now = Date.now();
    for (const entry of digests) {
      if (
        entry &&
        typeof entry.hash === 'string' &&
        typeof entry.email === 'string' &&
        entry.v === tokenVersion &&
        entry.exp > now &&
        isAuthorizedFounderEmail(entry.email) &&
        verifyPlainEqual(incomingDigest, entry.hash)
      ) {
        return { email: entry.email.trim().toLowerCase(), v: entry.v };
      }
    }
  } catch {
    return null;
  }

  return null;
}

const AUTH_RATE_LIMIT_MAX = 5;
const GLOBAL_AUTH_RATE_LIMIT_MAX = 12;
const AUTH_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const FAILED_AUTH_DELAY_MS = 650;
const authAttempts = new Map<string, { count: number; resetAt: number }>();

function slowDownFailedAuth(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, FAILED_AUTH_DELAY_MS));
}

function getClientAttemptKey(req: Request, scope: string): string {
  const forwarded = req.headers['x-forwarded-for'];
  const rawIp =
    typeof forwarded === 'string'
      ? forwarded.split(',')[0]?.trim()
      : Array.isArray(forwarded)
        ? forwarded[0]
        : req.ip || 'unknown';
  return `${scope}:${rawIp || 'unknown'}`;
}

function getGlobalAttemptKey(scope: string): string {
  return `global:${scope}`;
}

function checkBucket(key: string, maxAttempts: number): { limited: boolean; retryMinutes: number } {
  const now = Date.now();
  const entry = authAttempts.get(key);
  if (!entry) return { limited: false, retryMinutes: 0 };
  if (now >= entry.resetAt) {
    authAttempts.delete(key);
    return { limited: false, retryMinutes: 0 };
  }
  if (entry.count >= maxAttempts) {
    const retryMinutes = Math.max(1, Math.ceil((entry.resetAt - now) / 60_000));
    return { limited: true, retryMinutes };
  }
  return { limited: false, retryMinutes: 0 };
}

function checkRateLimit(key: string, scope?: string): { limited: boolean; retryMinutes: number } {
  const ipCheck = checkBucket(key, AUTH_RATE_LIMIT_MAX);
  if (ipCheck.limited) return ipCheck;
  if (scope) {
    const globalCheck = checkBucket(getGlobalAttemptKey(scope), GLOBAL_AUTH_RATE_LIMIT_MAX);
    if (globalCheck.limited) return globalCheck;
  }
  return { limited: false, retryMinutes: 0 };
}

function incrementBucket(key: string): void {
  const now = Date.now();
  const entry = authAttempts.get(key);
  if (!entry || now >= entry.resetAt) {
    authAttempts.set(key, { count: 1, resetAt: now + AUTH_RATE_LIMIT_WINDOW_MS });
  } else {
    entry.count += 1;
    authAttempts.set(key, entry);
  }
}

function recordFailedAttempt(key: string, scope?: string): void {
  incrementBucket(key);
  if (scope) {
    incrementBucket(getGlobalAttemptKey(scope));
  }
}

function clearAttempts(key: string, scope?: string): void {
  authAttempts.delete(key);
  if (scope) {
    authAttempts.delete(getGlobalAttemptKey(scope));
  }
}

function getCardPaymentLink(): string {
  const cfg = readFounderConfig();
  if (typeof cfg.cardPaymentLink === 'string' && /^https?:\/\//i.test(cfg.cardPaymentLink.trim())) {
    return cfg.cardPaymentLink.trim();
  }
  const envLink = (process.env.CARD_PAYMENT_LINK || process.env.VITE_CARD_PAYMENT_LINK || '').trim();
  if (/^https?:\/\//i.test(envLink)) return envLink;
  return '';
}

function getActivePaymentConfig() {
  const cfg = readFounderConfig();
  const upiId =
    typeof cfg.upiId === 'string' && cfg.upiId.trim().includes('@')
      ? cfg.upiId.trim()
      : CONNECTED_UPI_ID;
  const upiName =
    typeof cfg.upiName === 'string' && cfg.upiName.trim().length >= 2
      ? cfg.upiName.trim()
      : 'Ssanchi Agarwal';
  const backupUpiId =
    typeof cfg.backupUpiId === 'string' && cfg.backupUpiId.trim().includes('@')
      ? cfg.backupUpiId.trim()
      : '';
  const backupUpiName =
    typeof cfg.backupUpiName === 'string' && cfg.backupUpiName.trim().length >= 2
      ? cfg.backupUpiName.trim()
      : upiName;
  const upiMobileNumber =
    typeof cfg.upiMobileNumber === 'string' ? cfg.upiMobileNumber.trim().slice(0, 20) : '';
  const qrMode: 'standard' | 'auto_amount' =
    cfg.qrMode === 'auto_amount' ? 'auto_amount' : 'standard';
  return {
    upiId,
    upiName,
    backupUpiId,
    backupUpiName,
    upiMobileNumber,
    qrMode,
    cardPaymentLink: getCardPaymentLink(),
  };
}

function buildOwnerOrderAlertMessage(order: Order): string {
  const itemsList = order.items
    .map(it => `• ${it.quantity}x ${it.productName} (${it.variantLabel}) — ₹${it.price * it.quantity}`)
    .join('\n');

  const formattedDate = new Date(order.createdAt).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  return `🛍️ NEW HAIROLOGY ORDER (#${order.id})\n📅 Date: ${formattedDate}\n\n👤 WHO ORDERED:\n• Name: ${order.deliveryAddress.recipientName}\n• Phone: ${order.customerPhone}\n\n📍 FULL DELIVERY ADDRESS:\n${order.deliveryAddress.streetAddress}\n${order.deliveryAddress.city}, ${order.deliveryAddress.state} - ${order.deliveryAddress.pincode}\n\n📦 WHAT WAS ORDERED:\n${itemsList}\n\n💰 BILLING & PAYMENT:\n• Subtotal: ₹${order.subtotal}${order.discount > 0 ? `\n• Discount${order.couponApplied ? ` (${order.couponApplied})` : ''}: -₹${order.discount}` : ''}\n• Shipping: ${order.shipping === 0 ? 'FREE' : `₹${order.shipping}`}\n• Grand Total: ₹${order.total}\n• Payment Method: ${order.paymentMethod}\n• Payment Status: ${order.paymentStatus}\n• UPI ID: ${CONNECTED_UPI_ID}\n• Order Status: ${order.orderStatus.replace(/_/g, ' ')}\n• AWB Tracking: ${order.trackingNumber || 'Pending'}`;
}

function getOwnerWhatsAppUrl(order: Order): string {
  const msg = buildOwnerOrderAlertMessage(order);
  return `https://wa.me/${OWNER_WHATSAPP_DIGITS}?text=${encodeURIComponent(msg)}`;
}

function buildCustomerThankYouMessage(order: Order): string {
  const itemsList = order.items
    .map(it => `• ${it.quantity}x ${it.productName} (${it.variantLabel}) - ₹${it.price * it.quantity}`)
    .join('\n');

  return `✨ THANK YOU FOR YOUR HAIROLOGY ORDER! ✨\n\nDear ${order.deliveryAddress.recipientName},\nThank you for shopping with HAIROLOGY Haute-Beauté Haircare! Your payment of ₹${order.total} has been confirmed.\n\n📦 ORDER SUMMARY:\n• Order ID: #${order.id}\n• Amount Paid: ₹${order.total} (PAID)\n• Date: ${new Date(order.createdAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })}\n\n🛍️ ITEMS ORDERED:\n${itemsList}\n\n📍 DELIVERY ADDRESS:\n${order.deliveryAddress.recipientName}\n${order.deliveryAddress.streetAddress}, ${order.deliveryAddress.city} - ${order.deliveryAddress.pincode} (${order.deliveryAddress.state})\nMobile: ${order.customerPhone}\n\n🚚 DISPATCH & TRACKING:\n• Courier Partner: Delhivery Express\n• AWB Tracking: ${order.trackingNumber}\n• Delivery Window: 2-4 business days across India\n\nHairology team personally packing your order.\n\nThank you for choosing Hairology! 🌿`;
}

async function dispatchOwnerOrderNotification(order: Order): Promise<void> {
  const message = buildOwnerOrderAlertMessage(order);

  const callMeBotKey = (process.env.CALLMEBOT_API_KEY || '').trim();
  if (callMeBotKey && OWNER_WHATSAPP_DIGITS) {
    try {
      const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(OWNER_WHATSAPP_DIGITS)}&text=${encodeURIComponent(message)}&apikey=${encodeURIComponent(callMeBotKey)}`;
      await fetch(url);
    } catch (err) {
      console.warn('CallMeBot WhatsApp webhook warning:', err);
    }
  }

  const customWebhook = (process.env.WHATSAPP_WEBHOOK_URL || '').trim();
  if (customWebhook) {
    try {
      await fetch(customWebhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: OWNER_WHATSAPP_DIGITS,
          message,
          order,
        }),
      });
    } catch (err) {
      console.warn('Custom WhatsApp webhook warning:', err);
    }
  }
}

async function dispatchCustomerThankYouNotification(order: Order): Promise<void> {
  const customerWebhook = (process.env.CUSTOMER_WHATSAPP_WEBHOOK_URL || '').trim();
  if (!customerWebhook) return;

  const digits = order.customerPhone.replace(/\D/g, '');
  const toDigits = digits.startsWith('91') ? digits : `91${digits.slice(-10)}`;
  const message = buildCustomerThankYouMessage(order);

  try {
    await fetch(customerWebhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: toDigits,
        message,
        order,
      }),
    });
  } catch (err) {
    console.warn('Customer WhatsApp webhook warning:', err);
  }
}

function computeOrderAnalytics(orders: Order[]): OrderAnalytics {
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

    const seenProductsForOrder = new Set<string>();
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
        if (!seenProductsForOrder.has(item.productId)) {
          metric.paidOrdersCount += 1;
          seenProductsForOrder.add(item.productId);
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

function normalizeEmailInput(email: unknown): string {
  if (typeof email !== 'string') return '';
  return email.replace(/[\u200B-\u200D\uFEFF\s]+/g, '').toLowerCase();
}

function isAuthorizedFounderEmail(email: unknown): boolean {
  const clean = normalizeEmailInput(email);
  if (!clean) return false;
  const digest = crypto.createHash('sha256').update(`hairology:${clean}`).digest('hex');
  if (AUTHORIZED_FOUNDER_EMAIL_HASHES.has(digest)) return true;
  if (REVOKED_FOUNDER_EMAIL_HASHES.has(digest)) return false;
  const envRaw = (process.env.FOUNDER_AUTHORIZED_EMAILS || '').trim();
  if (envRaw) {
    const allowedFromEnv = envRaw
      .split(',')
      .map(s => normalizeEmailInput(s))
      .filter(Boolean);
    if (allowedFromEnv.length > 0) {
      return allowedFromEnv.includes(clean);
    }
  }
  return false;
}

function requireFounderAuth(req: Request, res: Response, next: NextFunction): void {
  const customTokenHeader = req.headers['x-founder-token'];
  const authHeader = req.headers['authorization'];
  const headerEmail = req.headers['x-founder-email'];

  let token = '';
  if (typeof customTokenHeader === 'string' && customTokenHeader.trim()) {
    token = customTokenHeader.trim();
  } else if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  }

  if (!token) {
    res.status(403).json({ error: 'Access denied. Founder authentication required.' });
    return;
  }

  const verified = verifyFounderToken(token);
  if (!verified) {
    res.status(401).json({
      revoked: true,
      error: 'Session expired or revoked. All previous sessions have been logged out — please sign in again.',
    });
    return;
  }

  const normalizedHeaderEmail = normalizeEmailInput(headerEmail);
  if (normalizedHeaderEmail && normalizedHeaderEmail !== verified.email) {
    res.status(403).json({ error: 'Access denied. Founder email mismatch.' });
    return;
  }

  (req as Request & { founderEmail?: string; founderToken?: string }).founderEmail = verified.email;
  (req as Request & { founderEmail?: string; founderToken?: string }).founderToken = token;
  next();
}

export function attachApiRoutes(app: express.Express): void {
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    next();
  });
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', upiId: CONNECTED_UPI_ID });
  });

  app.get('/api/payment-config', (_req, res) => {
    res.json(getActivePaymentConfig());
  });

  async function resolveAuthorizedFounder(body: unknown): Promise<{ email: string } | null> {
    if (!body || typeof body !== 'object') return null;
    const record = body as Record<string, unknown>;
    if (typeof record.firebaseIdToken === 'string' && record.firebaseIdToken.trim().length >= 20) {
      return verifyFounderGoogleIdToken(record.firebaseIdToken);
    }
    if (typeof record.email === 'string') {
      const normalized = normalizeEmailInput(record.email);
      if (normalized && isAuthorizedFounderEmail(normalized)) {
        return { email: normalized };
      }
    }
    return null;
  }

  // ================= FOUNDER TWO-STEP AUTHENTICATION =================
  app.post('/api/founder/verify-email', async (req, res) => {
    try {
      const rateKey = getClientAttemptKey(req, 'verify-email');
      const limit = checkRateLimit(rateKey, 'verify-email');
      if (limit.limited) {
        res.status(429).json({
          valid: false,
          error: `Too many failed attempts. Locked for ${limit.retryMinutes} minute(s).`,
        });
        return;
      }

      const verifiedOwner = await resolveAuthorizedFounder(req.body);
      if (!verifiedOwner) {
        recordFailedAttempt(rateKey, 'verify-email');
        await slowDownFailedAuth();
        res.status(403).json({
          valid: false,
          error: 'Access denied. Please enter the authorized founder email address.',
        });
        return;
      }

      authAttempts.delete(rateKey);
      const { setupRequired, envConfigured } = getAuthConfigurationState();
      res.json({
        valid: true,
        email: verifiedOwner.email,
        setupRequired,
        envConfigured,
      });
    } catch (err) {
      console.error('Founder verify-email error:', err);
      res.status(500).json({ valid: false, error: 'Verification service error. Please try again.' });
    }
  });

  app.post('/api/founder/setup-code', async (req, res) => {
    try {
      const rateKey = getClientAttemptKey(req, 'setup-code');
      const limit = checkRateLimit(rateKey, 'setup-code');
      if (limit.limited) {
        res.status(429).json({
          authenticated: false,
          error: `Too many attempts. Locked for ${limit.retryMinutes} minute(s).`,
        });
        return;
      }

      // First-time setup on an unconfigured server requires verified Google ownership to prevent takeover
      const verifiedOwner = await verifyFounderGoogleIdToken(req.body?.firebaseIdToken);
      if (!verifiedOwner) {
        recordFailedAttempt(rateKey, 'setup-code');
        await slowDownFailedAuth();
        res.status(403).json({
          authenticated: false,
          error: 'Initial password setup requires verified founder Google Sign-In or FOUNDER_ACCESS_CODE in server secrets.',
        });
        return;
      }

      const newCode = typeof req.body?.newCode === 'string' ? req.body.newCode.trim() : '';

      const authState = getAuthConfigurationState();
      if (!authState.setupRequired) {
        res.status(409).json({
          authenticated: false,
          error: 'Founder security code is already set. Please enter your existing code manually.',
        });
        return;
      }

      const strengthError = validateNewPasscodeStrength(newCode);
      if (strengthError) {
        res.status(400).json({ authenticated: false, error: strengthError });
        return;
      }

      const nextVersion = authState.tokenVersion;
      writeFounderConfig({
        accessCodeHash: hashPasscode(newCode),
        tokenVersion: nextVersion,
        sessionHashes: [],
      });
      clearAttempts(rateKey, 'setup-code');

      res.json({
        authenticated: true,
        email: verifiedOwner.email,
        token: signFounderToken(verifiedOwner.email, nextVersion),
        envConfigured: false,
        cardPaymentLink: getCardPaymentLink(),
      });
    } catch (err) {
      console.error('Founder setup-code error:', err);
      res.status(500).json({ authenticated: false, error: 'Unable to save security code. Please try again.' });
    }
  });

  app.post('/api/founder/login', async (req, res) => {
    try {
      const rateKey = getClientAttemptKey(req, 'login');
      const limit = checkRateLimit(rateKey, 'login');
      if (limit.limited) {
        res.status(429).json({
          authenticated: false,
          error: `Too many incorrect attempts. Locked for ${limit.retryMinutes} minute(s).`,
        });
        return;
      }

      const verifiedOwner = await resolveAuthorizedFounder(req.body);
      if (!verifiedOwner) {
        recordFailedAttempt(rateKey, 'login');
        await slowDownFailedAuth();
        res.status(403).json({
          authenticated: false,
          error: 'Access denied. Invalid founder credentials.',
        });
        return;
      }

      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
      const authState = getAuthConfigurationState();
      if (authState.setupRequired) {
        res.status(409).json({
          authenticated: false,
          setupRequired: true,
          error: 'Please configure FOUNDER_ACCESS_CODE in server secrets to unlock this panel.',
        });
        return;
      }

      if (!verifySubmittedPasscode(code)) {
        recordFailedAttempt(rateKey, 'login');
        await slowDownFailedAuth();
        res.status(401).json({
          authenticated: false,
          error: 'Incorrect security code. Please enter your private code manually.',
        });
        return;
      }

      clearAttempts(rateKey, 'login');
      clearAttempts(getClientAttemptKey(req, 'verify-email'), 'verify-email');
      const orders = readOrders().sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      res.json({
        authenticated: true,
        email: verifiedOwner.email,
        token: signFounderToken(verifiedOwner.email, authState.tokenVersion),
        envConfigured: authState.envConfigured,
        cardPaymentLink: getCardPaymentLink(),
        orders,
        analytics: computeOrderAnalytics(orders),
        dismissedIds: readDismissedIds(),
        purgedIds: readPurgedOrderIds(),
      });
    } catch (err) {
      console.error('Founder login error:', err);
      res.status(500).json({ authenticated: false, error: 'Authentication service error. Please try again.' });
    }
  });

  app.post('/api/founder/logout', requireFounderAuth, (req, res) => {
    const activeToken = (req as Request & { founderToken?: string }).founderToken || '';
    if (activeToken) {
      const digest = hashTokenDigest(activeToken);
      revokedTokenDigests.add(digest);
      if (revokedTokenDigests.size > 500) {
        const first = revokedTokenDigests.values().next().value;
        if (first) revokedTokenDigests.delete(first);
      }
      try {
        const cfg = readFounderConfig();
        const existing = Array.isArray(cfg.sessionHashes) ? cfg.sessionHashes : [];
        writeFounderConfig({
          sessionHashes: existing.filter(entry => entry && entry.hash !== digest),
        });
      } catch {
        // best effort
      }
    }
    res.json({ success: true });
  });

  // Immediately revoke EVERY active Founder Panel session across all devices & browsers
  app.post('/api/founder/logout-all', requireFounderAuth, (req, res) => {
    const activeToken = (req as Request & { founderToken?: string }).founderToken || '';
    if (activeToken) {
      revokedTokenDigests.add(hashTokenDigest(activeToken));
    }
    const authState = getAuthConfigurationState();
    const nextVersion = authState.tokenVersion + 1;
    writeFounderConfig({
      tokenVersion: nextVersion,
      sessionHashes: [],
    });
    authAttempts.clear();
    res.json({ success: true, tokenVersion: nextVersion });
  });

  app.post('/api/founder/change-code', requireFounderAuth, (req, res) => {
    const authState = getAuthConfigurationState();
    const newCode = typeof req.body?.newCode === 'string' ? req.body.newCode.trim() : '';
    const strengthError = validateNewPasscodeStrength(newCode);
    if (strengthError) {
      res.status(400).json({ error: strengthError });
      return;
    }

    const nextVersion = authState.tokenVersion + 1;
    writeFounderConfig({
      accessCodeHash: hashPasscode(newCode),
      tokenVersion: nextVersion,
      sessionHashes: [],
    });

    const founderEmail = (req as Request & { founderEmail?: string }).founderEmail || '';
    res.json({
      success: true,
      token: founderEmail ? signFounderToken(founderEmail, nextVersion) : undefined,
    });
  });

  app.post('/api/founder/payment-links', requireFounderAuth, (req, res) => {
    const rawLink = typeof req.body?.cardPaymentLink === 'string' ? req.body.cardPaymentLink.trim() : undefined;
    if (rawLink && !/^https?:\/\//i.test(rawLink)) {
      res.status(400).json({ error: 'Card payment link must start with https:// or http://' });
      return;
    }
    const upiId = typeof req.body?.upiId === 'string' ? req.body.upiId.trim().slice(0, 64) : undefined;
    const upiName = typeof req.body?.upiName === 'string' ? req.body.upiName.trim().slice(0, 80) : undefined;
    const backupUpiId = typeof req.body?.backupUpiId === 'string' ? req.body.backupUpiId.trim().slice(0, 64) : undefined;
    const backupUpiName = typeof req.body?.backupUpiName === 'string' ? req.body.backupUpiName.trim().slice(0, 80) : undefined;
    const upiMobileNumber = typeof req.body?.upiMobileNumber === 'string' ? req.body.upiMobileNumber.trim().slice(0, 20) : undefined;
    const rawQrMode = req.body?.qrMode;
    const qrMode: 'standard' | 'auto_amount' | undefined =
      rawQrMode === 'auto_amount' || rawQrMode === 'standard' ? rawQrMode : undefined;

    if (upiId && !upiId.includes('@')) {
      res.status(400).json({ error: 'Primary UPI ID must contain @ (e.g. yourname@okhdfcbank).' });
      return;
    }
    if (backupUpiId && !backupUpiId.includes('@')) {
      res.status(400).json({ error: 'Backup UPI ID must contain @ (e.g. yourname@ybl).' });
      return;
    }

    const patch: Partial<FounderConfig> = {};
    if (rawLink !== undefined) patch.cardPaymentLink = rawLink;
    if (upiId !== undefined) patch.upiId = upiId || CONNECTED_UPI_ID;
    if (upiName !== undefined) patch.upiName = upiName || 'Ssanchi Agarwal';
    if (backupUpiId !== undefined) patch.backupUpiId = backupUpiId;
    if (backupUpiName !== undefined) patch.backupUpiName = backupUpiName;
    if (upiMobileNumber !== undefined) patch.upiMobileNumber = upiMobileNumber;
    if (qrMode !== undefined) patch.qrMode = qrMode;

    writeFounderConfig(patch);
    res.json({ success: true, ...getActivePaymentConfig() });
  });

  // ================= CUSTOMER CHECKOUT STEP 2: CREATE PENDING ORDER =================
  app.post('/api/orders/upi-create', (req, res) => {
    try {
      const { deliveryAddress, items, subtotal, discount = 0, shipping = 0, total, couponApplied, paymentMethod } = req.body || {};

      if (!deliveryAddress?.recipientName || !deliveryAddress?.phoneNumber || !deliveryAddress?.streetAddress || !deliveryAddress?.city || !deliveryAddress?.state || !deliveryAddress?.pincode) {
        res.status(400).json({ error: 'Complete delivery address is required before checkout.' });
        return;
      }
      if (!Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: 'Cart items are required.' });
        return;
      }
      if (typeof total !== 'number' || total <= 0) {
        res.status(400).json({ error: 'Valid payable amount is required.' });
        return;
      }

      const orders = readOrders();

      // Deduplicate rapid accidental re-submissions of the same phone + total within 90 seconds,
      // while refreshing deliveryAddress/items if the customer edited their details in Step 1.
      const normalizedPhone = String(deliveryAddress.phoneNumber).trim();
      const nowMs = Date.now();
      const recentCutoffMs = nowMs - 90_000;
      const existingOrderId = typeof req.body?.existingOrderId === 'string' ? req.body.existingOrderId.trim() : '';
      const existingIdx = orders.findIndex(
        ord =>
          ord.paymentStatus === 'PENDING' &&
          ((existingOrderId && ord.id === existingOrderId) ||
            (ord.customerPhone === normalizedPhone &&
              Number(ord.total) === Number(total) &&
              new Date(ord.createdAt).getTime() > recentCutoffMs))
      );

      if (existingIdx !== -1) {
        const refreshedOrder: Order = {
          ...orders[existingIdx],
          customerPhone: normalizedPhone,
          deliveryAddress: {
            recipientName: String(deliveryAddress.recipientName),
            phoneNumber: normalizedPhone,
            streetAddress: String(deliveryAddress.streetAddress),
            city: String(deliveryAddress.city),
            state: String(deliveryAddress.state),
            pincode: String(deliveryAddress.pincode),
          },
          items,
          subtotal,
          discount,
          shipping,
          total,
        };
        const nextOrders = [...orders];
        nextOrders[existingIdx] = refreshedOrder;
        writeOrders(nextOrders);
        const activeCfg = getActivePaymentConfig();
        const extraPart = activeCfg.qrMode === 'auto_amount' ? `&am=${Number(total).toFixed(2)}&cu=INR` : '';
        const upiDeepLink = `upi://pay?pa=${encodeURIComponent(activeCfg.upiId)}&pn=${encodeURIComponent(activeCfg.upiName)}${extraPart}`;
        res.json({ order: refreshedOrder, upiId: activeCfg.upiId, upiDeepLink });
        return;
      }

      const allowedMethods: Array<Order['paymentMethod']> = ['UPI_QR', 'UPI', 'CARD', 'NETBANKING'];
      const chosenMethod: Order['paymentMethod'] = allowedMethods.includes(paymentMethod) ? paymentMethod : 'UPI_QR';

      const activeCfg = getActivePaymentConfig();
      const existingIds = new Set(orders.map(o => o.id));
      let orderId = `HR-2026-${Math.floor(100000 + Math.random() * 900000)}`;
      for (let attempt = 0; attempt < 25 && existingIds.has(orderId); attempt++) {
        orderId = `HR-2026-${Math.floor(100000 + Math.random() * 900000)}`;
      }
      removePurgedOrderId(orderId);
      const newOrder: Order = {
        id: orderId,
        createdAt: new Date().toISOString(),
        customerPhone: normalizedPhone,
        deliveryAddress: {
          recipientName: String(deliveryAddress.recipientName),
          phoneNumber: normalizedPhone,
          streetAddress: String(deliveryAddress.streetAddress),
          city: String(deliveryAddress.city),
          state: String(deliveryAddress.state),
          pincode: String(deliveryAddress.pincode),
        },
        items,
        subtotal,
        discount,
        shipping,
        codFee: 0,
        total,
        couponApplied,
        paymentMethod: chosenMethod,
        paymentStatus: 'PENDING',
        orderStatus: 'PENDING_CONFIRMATION',
        payerUpi: activeCfg.upiId,
        paymentInitiated: false,
        trackingNumber: `DELHIVERY-AWB-${Math.floor(100000000 + Math.random() * 900000000)}`,
      };

      writeOrders([newOrder, ...orders]);
      const extraPart = activeCfg.qrMode === 'auto_amount' ? `&am=${Number(total).toFixed(2)}&cu=INR` : '';
      const upiDeepLink = `upi://pay?pa=${encodeURIComponent(activeCfg.upiId)}&pn=${encodeURIComponent(activeCfg.upiName)}${extraPart}`;

      res.json({
        order: newOrder,
        upiId: activeCfg.upiId,
        upiDeepLink,
      });
    } catch (err) {
      console.error('Create UPI order error:', err);
      res.status(500).json({ error: 'Unable to prepare payment order.' });
    }
  });

  // ================= CUSTOMER POLLING: ORDER PAYMENT STATUS =================
  app.get('/api/orders/:id/status', (req, res) => {
    const orderId = req.params.id;
    const orders = readOrders();
    const ord = orders.find(o => o.id === orderId);
    if (!ord) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }

    if (ord.paymentStatus === 'PAID') {
      res.json({
        paid: true,
        paymentStatus: 'PAID',
        orderStatus: ord.orderStatus,
        gatewayTransactionId: ord.gatewayTransactionId,
        trackingNumber: ord.trackingNumber,
      });
      return;
    }

    res.json({
      paid: false,
      paymentStatus: ord.paymentStatus,
      orderStatus: ord.orderStatus,
      paymentFailureReason: ord.paymentFailureReason,
    });
  });

  // Customer notifies which payment method was opened (UPI App, QR Code, Card, or Netbanking) — strictly stays PENDING until founder confirms
  app.post('/api/orders/:id/payment-initiated', (req, res) => {
    try {
      const orderId = req.params.id;
      const requestedMethod = req.body?.paymentMethod as Order['paymentMethod'] | undefined;
      const rawNote = typeof req.body?.paymentDetailNote === 'string' ? req.body.paymentDetailNote.trim() : '';
      // Strip any accidental long digit sequences (8+ digits) so full card numbers/CVVs are never stored
      const safeDetailNote = rawNote
        .replace(/\d{8,}/g, '••••')
        .slice(0, 100);
      const allowedMethods: Array<Order['paymentMethod']> = ['UPI_QR', 'UPI', 'CARD', 'NETBANKING'];
      const orders = readOrders();
      let idx = orders.findIndex(o => o.id === orderId);
      const fallbackOrder = req.body?.order as Order | undefined;
      if (idx === -1 && fallbackOrder && fallbackOrder.id === orderId) {
        orders.unshift({
          ...fallbackOrder,
          paymentStatus: 'PENDING',
          orderStatus: 'PENDING_CONFIRMATION',
        });
        idx = 0;
      }
      if (idx === -1) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }
      orders[idx] = {
        ...orders[idx],
        paymentInitiated: true,
        ...(requestedMethod && allowedMethods.includes(requestedMethod) ? { paymentMethod: requestedMethod } : {}),
        ...(safeDetailNote ? { paymentDetailNote: safeDetailNote } : {}),
      };
      writeOrders(orders);
      res.json({
        ok: true,
        paymentInitiated: true,
        paymentMethod: orders[idx].paymentMethod,
        paymentDetailNote: orders[idx].paymentDetailNote,
      });
    } catch (err) {
      console.error('Payment initiated mark error:', err);
      res.status(500).json({ error: 'Unable to record payment method selection.' });
    }
  });

  // ================= PROTECTED FOUNDER ORDERS & ANALYTICS ROUTES =================
  // Returns all verified PAID orders and all Step 2 PENDING orders awaiting founder confirmation
  app.get('/api/orders', requireFounderAuth, (_req, res) => {
    const orders = readOrders().sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    const analytics = computeOrderAnalytics(orders);
    res.json({
      orders,
      analytics,
      dismissedIds: readDismissedIds(),
      purgedIds: readPurgedOrderIds(),
      cardPaymentLink: getCardPaymentLink(),
    });
  });

  app.post('/api/orders/reset', requireFounderAuth, (_req, res) => {
    const all = readOrders();
    const legacyUnpaidIds = all
      .filter(o => o.paymentStatus !== 'PAID' && !isFromAwaitingPersistEpoch(o))
      .map(o => o.id);
    const dismissedIds = addDismissedIds(legacyUnpaidIds);
    const preserved = all
      .filter(o => o.paymentStatus === 'PAID' || (o.paymentStatus === 'PENDING' && isFromAwaitingPersistEpoch(o)))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    writeOrders(preserved);
    const analytics = computeOrderAnalytics(preserved);
    res.json({ success: true, orders: preserved, analytics, dismissedIds });
  });

  app.post('/api/orders/sync-cloud', requireFounderAuth, (req, res) => {
    try {
      const incomingOrders = Array.isArray(req.body?.orders) ? (req.body.orders as Order[]) : [];
      const activePaidIds = new Set(
        incomingOrders
          .filter(o => o && typeof o.id === 'string' && o.paymentStatus === 'PAID')
          .map(o => o.id)
      );
      const incomingPurgedIds = Array.isArray(req.body?.purgedIds)
        ? (req.body.purgedIds as unknown[]).filter(
            (x): x is string => typeof x === 'string' && x.trim().length > 0 && !activePaidIds.has(x.trim())
          )
        : [];
      if (incomingPurgedIds.length > 0) {
        addPurgedOrderIds(incomingPurgedIds);
        addDismissedIds(incomingPurgedIds);
      }
      for (const paidId of activePaidIds) {
        removePurgedOrderId(paidId);
      }
      const dismissedSet = new Set(readDismissedIds());
      const purgedSet = new Set(readPurgedOrderIds());
      const currentOrders = readOrders().filter(o => o.paymentStatus === 'PAID' || !purgedSet.has(o.id));
      const deliveryRank: Record<Order['orderStatus'], number> = {
        PAYMENT_FAILED: 0,
        PENDING_CONFIRMATION: 1,
        CONFIRMED: 2,
        DISPATCHED: 3,
        OUT_FOR_DELIVERY: 4,
        DELIVERED: 5,
      };
      const map = new Map<string, Order>();
      for (const ord of currentOrders) {
        if (!ord || typeof ord.id !== 'string' || !ord.id) continue;
        map.set(ord.id, ord);
      }
      for (const ord of incomingOrders) {
        if (!ord || typeof ord.id !== 'string' || !ord.id) continue;
        if (purgedSet.has(ord.id)) continue;
        const isProtectedNewAwaiting = ord.paymentStatus === 'PENDING' && isFromAwaitingPersistEpoch(ord);
        if (ord.paymentStatus !== 'PAID' && !isProtectedNewAwaiting && dismissedSet.has(ord.id)) continue;
        if (ord.paymentStatus === 'PAID') {
          removeDismissedIdFromDisk(ord.id);
        }
        const existing = map.get(ord.id);
        if (!existing) {
          map.set(ord.id, ord);
        } else if (ord.paymentStatus === 'PAID' && existing.paymentStatus !== 'PAID') {
          map.set(ord.id, ord);
        } else if (
          ord.paymentStatus === 'PAID' &&
          existing.paymentStatus === 'PAID' &&
          deliveryRank[ord.orderStatus] > deliveryRank[existing.orderStatus]
        ) {
          map.set(ord.id, ord);
        } else if (ord.paymentStatus === 'FAILED' && existing.paymentStatus === 'PENDING') {
          map.set(ord.id, ord);
        } else if (ord.paymentInitiated && !existing.paymentInitiated) {
          map.set(ord.id, { ...existing, paymentInitiated: true });
        }
      }

      const merged = Array.from(map.values()).sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      writeOrders(merged);
      res.json({
        success: true,
        orders: merged,
        analytics: computeOrderAnalytics(merged),
        dismissedIds: readDismissedIds(),
        purgedIds: readPurgedOrderIds(),
      });
    } catch (err) {
      console.error('Cloud order sync error:', err);
      res.status(500).json({ error: 'Unable to sync orders with server.' });
    }
  });

  const handleManualOrderCreate = (req: Request, res: Response) => {
    try {
      const orderInput = req.body?.order as Partial<Order> | undefined;
      if (!orderInput?.deliveryAddress?.recipientName || !orderInput?.customerPhone || typeof orderInput.total !== 'number' || orderInput.total <= 0) {
        res.status(400).json({ error: 'Recipient name, phone number, items, and valid amount are required.' });
        return;
      }

      const isPaid = orderInput.paymentStatus === 'PAID';
      const nowIso = new Date().toISOString();
      let resolvedCreatedAt = nowIso;
      if (typeof orderInput.createdAt === 'string' && orderInput.createdAt.trim()) {
        const raw = orderInput.createdAt.trim();
        const candidate = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T12:00:00.000Z`) : new Date(raw);
        if (!Number.isNaN(candidate.getTime())) {
          resolvedCreatedAt = candidate.toISOString();
        }
      }
      const currentOrdersList = readOrders();
      const existingOrderIds = new Set(currentOrdersList.map(o => o.id));
      let generatedId = `HR-2026-${Math.floor(100000 + Math.random() * 900000)}`;
      for (let attempt = 0; attempt < 25 && existingOrderIds.has(generatedId); attempt++) {
        generatedId = `HR-2026-${Math.floor(100000 + Math.random() * 900000)}`;
      }
      const orderId = orderInput.id || generatedId;
      removePurgedOrderId(orderId);
      const allowedMethods: Array<Order['paymentMethod']> = ['UPI_QR', 'UPI', 'CARD', 'NETBANKING'];
      const chosenMethod: Order['paymentMethod'] = allowedMethods.includes(orderInput.paymentMethod as Order['paymentMethod'])
        ? (orderInput.paymentMethod as Order['paymentMethod'])
        : 'UPI_QR';

      const newOrder: Order = {
        id: orderId,
        createdAt: resolvedCreatedAt,
        customerPhone: String(orderInput.customerPhone),
        deliveryAddress: {
          recipientName: String(orderInput.deliveryAddress.recipientName),
          phoneNumber: String(orderInput.customerPhone),
          streetAddress: String(orderInput.deliveryAddress.streetAddress || 'Direct Order'),
          city: String(orderInput.deliveryAddress.city || 'India'),
          state: String(orderInput.deliveryAddress.state || 'India'),
          pincode: String(orderInput.deliveryAddress.pincode || '400001'),
        },
        items: Array.isArray(orderInput.items) && orderInput.items.length > 0 ? orderInput.items : [],
        subtotal: Number(orderInput.subtotal ?? orderInput.total),
        discount: Number(orderInput.discount ?? 0),
        shipping: Number(orderInput.shipping ?? 0),
        codFee: 0,
        total: Number(orderInput.total),
        paymentMethod: chosenMethod,
        paymentStatus: isPaid ? 'PAID' : 'PENDING',
        orderStatus: isPaid
          ? (orderInput.orderStatus === 'DISPATCHED' ||
            orderInput.orderStatus === 'OUT_FOR_DELIVERY' ||
            orderInput.orderStatus === 'DELIVERED'
              ? orderInput.orderStatus
              : 'CONFIRMED')
          : 'PENDING_CONFIRMATION',
        payerUpi: CONNECTED_UPI_ID,
        trackingNumber: orderInput.trackingNumber || `DELHIVERY-AWB-${Math.floor(100000000 + Math.random() * 900000000)}`,
        ...(isPaid
          ? {
              gatewayTransactionId:
                orderInput.gatewayTransactionId || `FOUNDER-CONFIRMED-${Date.now().toString().slice(-6)}`,
              paymentVerifiedAt: orderInput.paymentVerifiedAt || resolvedCreatedAt,
            }
          : {}),
      };

      const existing = readOrders().filter(o => o.id !== newOrder.id);
      const updated = [newOrder, ...existing].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      writeOrders(updated);
      res.json({ order: newOrder, orders: updated, analytics: computeOrderAnalytics(updated) });
    } catch (err) {
      console.error('Manual order create error:', err);
      res.status(500).json({ error: 'Unable to log manual order.' });
    }
  };

  app.post('/api/orders/manual', requireFounderAuth, handleManualOrderCreate);
  app.post('/api/orders/manual-create', requireFounderAuth, handleManualOrderCreate);

  app.patch('/api/orders/:id/status', requireFounderAuth, (req, res) => {
    const orderId = req.params.id;
    const nextStatus = req.body?.orderStatus as Order['orderStatus'];
    const allowedStatuses: Order['orderStatus'][] = [
      'PENDING_CONFIRMATION',
      'CONFIRMED',
      'DISPATCHED',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'PAYMENT_FAILED',
    ];

    if (!allowedStatuses.includes(nextStatus)) {
      res.status(400).json({ error: 'Invalid delivery status.' });
      return;
    }

    const orders = readOrders();
    let idx = orders.findIndex(o => o.id === orderId);
    const fallbackOrder = req.body?.order as Order | undefined;
    if (idx === -1 && fallbackOrder && fallbackOrder.id === orderId) {
      orders.unshift(fallbackOrder);
      idx = 0;
    }
    if (idx === -1) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }

    if (
      (nextStatus === 'DISPATCHED' || nextStatus === 'OUT_FOR_DELIVERY' || nextStatus === 'DELIVERED') &&
      orders[idx].paymentStatus !== 'PAID'
    ) {
      res.status(400).json({
        error: 'Safety block: Cannot mark an unpaid order as Dispatched/Delivered until payment is confirmed as PAID.',
      });
      return;
    }

    orders[idx] = { ...orders[idx], orderStatus: nextStatus };
    writeOrders(orders);

    const sorted = [...orders].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    res.json({ order: orders[idx], orders: sorted, analytics: computeOrderAnalytics(sorted) });
  });

  // Founder-only confirmation of payment received (no UTR required)
  app.post('/api/orders/:id/verify-upi', requireFounderAuth, (req, res) => {
    try {
      const orderId = req.params.id;
      const confirmationRef = `FOUNDER-CONFIRMED-${Date.now().toString().slice(-6)}`;
      removeDismissedIdFromDisk(orderId);

      const orders = readOrders();
      let idx = orders.findIndex(o => o.id === orderId);
      const fallbackOrder = req.body?.order as Order | undefined;
      if (idx === -1 && fallbackOrder && fallbackOrder.id === orderId) {
        orders.unshift(fallbackOrder);
        idx = 0;
      }
      if (idx === -1) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }

      const existingStatus = orders[idx].orderStatus;
      const nextOrderStatus: Order['orderStatus'] =
        existingStatus === 'DISPATCHED' ||
        existingStatus === 'OUT_FOR_DELIVERY' ||
        existingStatus === 'DELIVERED'
          ? existingStatus
          : 'CONFIRMED';

      orders[idx] = {
        ...orders[idx],
        paymentMethod: orders[idx].paymentMethod || 'UPI_QR',
        paymentStatus: 'PAID',
        paymentInitiated: true,
        orderStatus: nextOrderStatus,
        gatewayTransactionId: orders[idx].gatewayTransactionId || confirmationRef,
        paymentVerifiedAt: orders[idx].paymentVerifiedAt || new Date().toISOString(),
        paymentFailureReason: undefined,
      };

      writeOrders(orders);
      void dispatchOwnerOrderNotification(orders[idx]);
      void dispatchCustomerThankYouNotification(orders[idx]);
      const sorted = [...orders].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      res.json({
        order: orders[idx],
        orders: sorted,
        analytics: computeOrderAnalytics(sorted),
        ownerWhatsappUrl: getOwnerWhatsAppUrl(orders[idx]),
      });
    } catch (err) {
      console.error('Verify UPI payment error:', err);
      res.status(500).json({ error: 'Unable to confirm order.' });
    }
  });

  // Android GPay / Bank Notification Webhook -> highlights matching pending order in Founder Panel ONLY (never confirms PAID without founder tap)
  app.post('/api/upi/auto-confirm-webhook', async (req, res) => {
    try {
      const rateKey = getClientAttemptKey(req, 'upi-webhook');
      const limit = checkRateLimit(rateKey, 'upi-webhook');
      if (limit.limited) {
        res.status(429).json({ error: `Too many webhook attempts. Locked for ${limit.retryMinutes} minute(s).` });
        return;
      }

      const envWebhookSecret = (process.env.UPI_WEBHOOK_SECRET || '').trim();
      if (!envWebhookSecret) {
        res.status(503).json({ error: 'Webhook secret is not configured on server.' });
        return;
      }

      const providedSecret = String(
        req.headers['x-webhook-secret'] || req.body?.secret || ''
      ).trim();

      const authorized = Boolean(providedSecret && verifyPlainEqual(providedSecret, envWebhookSecret));

      if (!authorized) {
        recordFailedAttempt(rateKey, 'upi-webhook');
        await slowDownFailedAuth();
        res.status(401).json({ error: 'Unauthorized webhook secret.' });
        return;
      }
      clearAttempts(rateKey, 'upi-webhook');

      const text = String(req.body?.text || req.body?.message || req.body?.notification || '');
      let amount = Number(req.body?.amount || 0);
      if ((!Number.isFinite(amount) || amount <= 0) && text) {
        const amtMatch = text.match(/(?:₹|Rs\.?|INR)\s*([0-9,]+(?:\.[0-9]{1,2})?)/i);
        if (amtMatch) {
          amount = Math.round(Number(amtMatch[1].replace(/,/g, '')));
        }
      }

      let orderId = String(req.body?.orderId || '').trim();
      if (!orderId && text) {
        const ordMatch = text.match(/\b(HR-2026-\d{4,6})\b/i);
        if (ordMatch) orderId = ordMatch[1].toUpperCase();
      }

      const orders = readOrders().sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );

      let targetIdx = -1;
      if (orderId) {
        targetIdx = orders.findIndex(o => o.id === orderId && o.paymentStatus !== 'PAID');
      }
      if (targetIdx === -1 && amount > 0) {
        targetIdx = orders.findIndex(
          o =>
            o.paymentStatus === 'PENDING' &&
            o.paymentInitiated === true &&
            Math.round(Number(o.total)) === Math.round(amount)
        );
      }
      if (targetIdx === -1 && amount > 0) {
        targetIdx = orders.findIndex(
          o =>
            o.paymentStatus === 'PENDING' &&
            Math.round(Number(o.total)) === Math.round(amount)
        );
      }

      if (targetIdx === -1) {
        res.status(404).json({
          matched: false,
          error: 'No matching pending order found for that order ID or amount.',
        });
        return;
      }

      orders[targetIdx] = {
        ...orders[targetIdx],
        paymentInitiated: true,
      };

      writeOrders(orders);

      res.json({
        matched: true,
        confirmed: false,
        awaitingFounderConfirmation: true,
        orderId: orders[targetIdx].id,
        total: orders[targetIdx].total,
        order: orders[targetIdx],
      });
    } catch (err) {
      console.error('UPI webhook error:', err);
      res.status(500).json({ error: 'Failed to process UPI notification webhook.' });
    }
  });

  // Founder-only mark payment as FAILED
  app.post('/api/orders/:id/mark-failed', requireFounderAuth, (req, res) => {
    try {
      const orderId = req.params.id;
      const reason = String(req.body?.reason || '').trim() || 'No payment received for this order.';

      const orders = readOrders();
      let idx = orders.findIndex(o => o.id === orderId);
      const fallbackOrder = req.body?.order as Order | undefined;
      if (idx === -1 && fallbackOrder && fallbackOrder.id === orderId) {
        orders.unshift(fallbackOrder);
        idx = 0;
      }
      if (idx === -1) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }

      if (orders[idx].paymentStatus === 'PAID') {
        res.status(400).json({ error: 'Cannot mark an already verified PAID order as failed.' });
        return;
      }

      orders[idx] = {
        ...orders[idx],
        paymentStatus: 'FAILED',
        orderStatus: 'PAYMENT_FAILED',
        paymentFailureReason: reason,
      };

      writeOrders(orders);
      const sorted = [...orders].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      res.json({ order: orders[idx], orders: sorted, analytics: computeOrderAnalytics(sorted) });
    } catch (err) {
      console.error('Mark payment failed error:', err);
      res.status(500).json({ error: 'Unable to mark order as failed.' });
    }
  });

  // Founder-only remove legacy unpaid/visitor entries while preserving PAID orders & new awaiting orders from now onwards
  app.post('/api/orders/clear-unpaid', requireFounderAuth, (_req, res) => {
    try {
      const orders = readOrders();
      const legacyUnpaidIds = orders
        .filter(o => o.paymentStatus !== 'PAID' && !isFromAwaitingPersistEpoch(o))
        .map(o => o.id);
      const dismissedIds = addDismissedIds(legacyUnpaidIds);
      const preserved = orders
        .filter(o => o.paymentStatus === 'PAID' || (o.paymentStatus === 'PENDING' && isFromAwaitingPersistEpoch(o)))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      const removedCount = orders.length - preserved.length;
      writeOrders(preserved);
      res.json({
        success: true,
        removedCount,
        orders: preserved,
        analytics: computeOrderAnalytics(preserved),
        dismissedIds,
      });
    } catch (err) {
      console.error('Clear unpaid orders error:', err);
      res.status(500).json({ error: 'Unable to clear legacy unpaid entries.' });
    }
  });

  // Founder-only purge deleted order IDs synced from another Founder Panel / Firestore
  app.post('/api/orders/purge', requireFounderAuth, (req, res) => {
    try {
      const rawIds = Array.isArray(req.body?.orderIds) ? (req.body.orderIds as unknown[]) : [];
      const cleanIds = rawIds
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map(x => x.trim());
      const purgedIds = addPurgedOrderIds(cleanIds);
      const dismissedIds = addDismissedIds(cleanIds);
      const purgedSet = new Set(purgedIds);
      const remaining = readOrders()
        .filter(o => !purgedSet.has(o.id))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      writeOrders(remaining);
      res.json({
        success: true,
        orders: remaining,
        analytics: computeOrderAnalytics(remaining),
        dismissedIds,
        purgedIds,
      });
    } catch (err) {
      console.error('Purge orders error:', err);
      res.status(500).json({ error: 'Unable to purge deleted orders.' });
    }
  });

  // Founder-only delete any order (including confirmed PAID orders)
  app.delete('/api/orders/:id', requireFounderAuth, (req, res) => {
    try {
      const orderId = req.params.id;
      const purgedIds = addPurgedOrderId(orderId);
      const dismissedIds = addDismissedIds([orderId]);
      const orders = readOrders();
      const remaining = orders
        .filter(o => o.id !== orderId)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      writeOrders(remaining);
      res.json({
        success: true,
        orders: remaining,
        analytics: computeOrderAnalytics(remaining),
        dismissedIds,
        purgedIds,
      });
    } catch (err) {
      console.error('Delete order error:', err);
      res.status(500).json({ error: 'Unable to delete order.' });
    }
  });
  // JSON error handler so API routes never emit unhandled HTML 500 pages
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api/')) {
      next(err);
      return;
    }
    console.error('Unhandled API route error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error. Please try again.' });
    }
  });
}

export function createApiApp(): express.Express {
  const app = express();
  attachApiRoutes(app);
  return app;
}
