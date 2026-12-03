import {
  collection,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  setDoc,
  where,
} from 'firebase/firestore';
import { auth, db } from './firebase';
import { createTtlCache } from '../utils/firestoreCache';
import type {
  ClassItem,
  ClassPresenceItem,
  FirestoreDailyMetricsDoc,
  FirestoreHourlyBucket,
  UserProfile,
} from '../types';

export const FIREBASE_MONITOR_METADATA = {
  projectId: 'antigravitysqleditor',
  databaseName: '(default)',
  databaseType: 'Cloud Firestore (Native • Standard)',
  serverRegion: 'nam5 (Multi-Region US)',
  planId: 'blaze' as const,
  planName: 'Blaze (Pay-as-you-go)',
  metricsEndpointUrl:
    (import.meta as any)?.env?.VITE_FIREBASE_METRICS_URL ||
    'https://us-central1-antigravitysqleditor.cloudfunctions.net/getOfficialFirebaseMetrics',
  dailyLimits: {
    reads: 50_000,
    writes: 20_000,
    deletes: 20_000,
    storageGb: 1,
  },
  consoleUsageUrl:
    'https://console.firebase.google.com/project/antigravitysqleditor/usage/details',
  consoleAuthUrl:
    'https://console.firebase.google.com/project/antigravitysqleditor/authentication/users',
  cloudOAuthConsentUrl:
    'https://console.cloud.google.com/apis/credentials/consent?project=antigravitysqleditor',
} as const;

export type FirestoreOpType = 'read' | 'write' | 'delete';

interface PendingTelemetryBuffer {
  dateKey: string;
  reads: number;
  writes: number;
  deletes: number;
  hours: Record<string, FirestoreHourlyBucket>;
  byFeature: Record<string, number>;
}

// Como as métricas globais agora vêm 100% oficiais do Cloud Monitoring API v3, desativa gravações periódicas dos clientes em system_metrics_daily
export const CLIENT_TELEMETRY_FIRESTORE_FLUSH_ENABLED = false;

const FLUSH_INTERVAL_MS = 180_000; // Mantido para uso eventual caso CLIENT_TELEMETRY_FIRESTORE_FLUSH_ENABLED seja reativado
const RATE_WINDOW_MS = 60_000;
const recentOpsLog: Array<{ ts: number; op: FirestoreOpType; count: number }> = [];
let pendingBuffer: PendingTelemetryBuffer | null = null;
let flushTimerStarted = false;
let isFlushing = false;

const userCountsCache = createTtlCache<{
  total: number;
  students: number;
  teachers: number;
}>(300_000); // 5 minutos — usa getCountFromServer em vez de baixar todos os docs de users

const sessionTotals = {
  reads: 0,
  writes: 0,
  deletes: 0,
};

export function getTodayDateKey(refDate = new Date()): string {
  const y = refDate.getFullYear();
  const m = String(refDate.getMonth() + 1).padStart(2, '0');
  const d = String(refDate.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getLast15DateKeys(refDate = new Date()): string[] {
  const keys: string[] = [];
  for (let offset = 14; offset >= 0; offset--) {
    const dt = new Date(refDate);
    dt.setDate(dt.getDate() - offset);
    keys.push(getTodayDateKey(dt));
  }
  return keys;
}

function getHourKey(refDate = new Date()): string {
  return String(refDate.getHours()).padStart(2, '0');
}

function ensureBuffer(dateKey: string): PendingTelemetryBuffer {
  if (!pendingBuffer || pendingBuffer.dateKey !== dateKey) {
    pendingBuffer = {
      dateKey,
      reads: 0,
      writes: 0,
      deletes: 0,
      hours: {},
      byFeature: {},
    };
  }
  return pendingBuffer;
}

function pruneOldRateEntries(nowMs: number) {
  const cutoff = nowMs - RATE_WINDOW_MS;
  while (recentOpsLog.length > 0 && recentOpsLog[0].ts < cutoff) {
    recentOpsLog.shift();
  }
}

export function getRecentOpsPerMinute(): {
  readsPerMin: number;
  writesPerMin: number;
  deletesPerMin: number;
} {
  const now = Date.now();
  pruneOldRateEntries(now);
  let readsPerMin = 0;
  let writesPerMin = 0;
  let deletesPerMin = 0;
  for (const item of recentOpsLog) {
    if (item.op === 'read') readsPerMin += item.count;
    else if (item.op === 'write') writesPerMin += item.count;
    else deletesPerMin += item.count;
  }
  return { readsPerMin, writesPerMin, deletesPerMin };
}

export function getSessionTelemetryTotals() {
  return { ...sessionTotals };
}

export function getPendingTelemetryTotals() {
  return pendingBuffer
    ? {
        reads: pendingBuffer.reads,
        writes: pendingBuffer.writes,
        deletes: pendingBuffer.deletes,
      }
    : { reads: 0, writes: 0, deletes: 0 };
}

function startTelemetryLifecycleOnce() {
  if (!CLIENT_TELEMETRY_FIRESTORE_FLUSH_ENABLED) return;
  if (flushTimerStarted || typeof window === 'undefined') return;
  flushTimerStarted = true;

  window.setInterval(() => {
    void flushTelemetryBuffer();
  }, FLUSH_INTERVAL_MS);

  const flushOnHide = () => {
    if (
      pendingBuffer &&
      pendingBuffer.reads + pendingBuffer.writes + pendingBuffer.deletes >= 5
    ) {
      void flushTelemetryBuffer();
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushOnHide();
  });
  window.addEventListener('pagehide', flushOnHide);
}

/**
 * Registra localmente uma operação Firestore e agenda flush agregado por hora/dia.
 * Nunca dispara exceções nem realiza leituras extras.
 */
export function trackFirestoreOp(
  op: FirestoreOpType,
  count = 1,
  feature = 'geral'
): void {
  const safeCount = Math.max(1, Math.round(count || 1));
  const now = new Date();
  const dateKey = getTodayDateKey(now);
  const hourKey = getHourKey(now);

  if (op === 'read') sessionTotals.reads += safeCount;
  else if (op === 'write') sessionTotals.writes += safeCount;
  else sessionTotals.deletes += safeCount;

  recentOpsLog.push({ ts: now.getTime(), op, count: safeCount });
  pruneOldRateEntries(now.getTime());

  const buf = ensureBuffer(dateKey);
  if (op === 'read') buf.reads += safeCount;
  else if (op === 'write') buf.writes += safeCount;
  else buf.deletes += safeCount;

  if (!buf.hours[hourKey]) {
    buf.hours[hourKey] = { reads: 0, writes: 0, deletes: 0 };
  }
  if (op === 'read') buf.hours[hourKey].reads += safeCount;
  else if (op === 'write') buf.hours[hourKey].writes += safeCount;
  else buf.hours[hourKey].deletes += safeCount;

  const safeFeature = (feature || 'geral').replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 32);
  buf.byFeature[safeFeature] = (buf.byFeature[safeFeature] || 0) + safeCount;

  startTelemetryLifecycleOnce();
}

/**
 * Persiste o lote pendente no documento agregado diário `system_metrics_daily/{YYYY-MM-DD}`.
 */
export async function flushTelemetryBuffer(): Promise<boolean> {
  if (!CLIENT_TELEMETRY_FIRESTORE_FLUSH_ENABLED) return false;
  if (isFlushing || !pendingBuffer) return false;
  if (!auth.currentUser) return false;

  const totalPending =
    pendingBuffer.reads + pendingBuffer.writes + pendingBuffer.deletes;
  if (totalPending <= 0) return false;

  const snapshot = pendingBuffer;
  pendingBuffer = null;
  isFlushing = true;

  try {
    const hoursUpdate: Record<string, any> = {};
    for (const [hh, bucket] of Object.entries(snapshot.hours)) {
      const hUpdate: Record<string, any> = {};
      if (bucket.reads > 0) hUpdate.reads = increment(bucket.reads);
      if (bucket.writes > 0) hUpdate.writes = increment(bucket.writes);
      if (bucket.deletes > 0) hUpdate.deletes = increment(bucket.deletes);
      if (Object.keys(hUpdate).length > 0) {
        hoursUpdate[hh] = hUpdate;
      }
    }

    const byFeatureUpdate: Record<string, any> = {};
    for (const [feat, val] of Object.entries(snapshot.byFeature)) {
      if (val > 0) byFeatureUpdate[feat] = increment(val);
    }

    const payload: Record<string, any> = {
      dateKey: snapshot.dateKey,
      updatedAt: new Date().toISOString(),
    };
    if (snapshot.reads > 0) payload.reads = increment(snapshot.reads);
    if (snapshot.writes > 0) payload.writes = increment(snapshot.writes);
    if (snapshot.deletes > 0) payload.deletes = increment(snapshot.deletes);
    if (Object.keys(hoursUpdate).length > 0) payload.hours = hoursUpdate;
    if (Object.keys(byFeatureUpdate).length > 0) payload.byFeature = byFeatureUpdate;

    await setDoc(doc(db, 'system_metrics_daily', snapshot.dateKey), payload, {
      merge: true,
    });
    return true;
  } catch {
    // Recoloca o saldo não enviado no buffer atual sem perder a contagem
    const target = ensureBuffer(snapshot.dateKey);
    target.reads += snapshot.reads;
    target.writes += snapshot.writes;
    target.deletes += snapshot.deletes;
    for (const [hh, bucket] of Object.entries(snapshot.hours)) {
      if (!target.hours[hh]) target.hours[hh] = { reads: 0, writes: 0, deletes: 0 };
      target.hours[hh].reads += bucket.reads;
      target.hours[hh].writes += bucket.writes;
      target.hours[hh].deletes += bucket.deletes;
    }
    for (const [feat, val] of Object.entries(snapshot.byFeature)) {
      target.byFeature[feat] = (target.byFeature[feat] || 0) + val;
    }
    return false;
  } finally {
    isFlushing = false;
  }
}

export interface FirestoreHealthResult {
  status: 'online' | 'degraded' | 'offline';
  latencyMs: number | null;
  checkedAt: string;
  errorMessage?: string;
}

export async function checkFirestoreHealth(): Promise<FirestoreHealthResult> {
  const started = performance.now();
  try {
    const todayKey = getTodayDateKey();
    await getDoc(doc(db, 'system_metrics_daily', todayKey));
    const latencyMs = Math.round(performance.now() - started);
    return {
      status: latencyMs > 1800 ? 'degraded' : 'online',
      latencyMs,
      checkedAt: new Date().toISOString(),
    };
  } catch (err: any) {
    return {
      status: 'offline',
      latencyMs: null,
      checkedAt: new Date().toISOString(),
      errorMessage: err?.message || 'Falha ao consultar o Firestore.',
    };
  }
}

export interface OfficialFirebaseMetricsPayload {
  source: 'cloud_monitoring';
  timezone: string;
  fetchedAt: string;
  billing: {
    billingEnabled: boolean;
    planId: 'blaze' | 'spark';
    planName: string;
  };
  database: {
    projectId: string;
    databaseName: string;
    locationId: string;
    type: string;
    edition: string;
    freeTier: boolean;
  };
  activeListeners: number | null;
  todayMetrics: FirestoreDailyMetricsDoc;
  last15Days: FirestoreDailyMetricsDoc[];
  recentOpsPerMin: { readsPerMin: number; writesPerMin: number; deletesPerMin: number };
}

export interface AdminMonitoringSnapshot {
  health: FirestoreHealthResult;
  todayMetrics: FirestoreDailyMetricsDoc;
  last15Days: FirestoreDailyMetricsDoc[];
  totalRegisteredUsers: number;
  totalStudents: number;
  totalTeachers: number;
  onlineUsersCount: number;
  onlineStudentsCount: number;
  activeExamClasses: Array<{ id: string; name: string; label: string; startedAt?: string | null }>;
  recentOpsPerMin: { readsPerMin: number; writesPerMin: number; deletesPerMin: number };
  metricsSource: 'cloud_monitoring' | 'app_telemetry';
  metricsSourceNote: string;
  officialError?: string | null;
  billing: {
    billingEnabled: boolean;
    planId: 'blaze' | 'spark';
    planName: string;
  };
  database: {
    projectId: string;
    databaseName: string;
    locationId: string;
    type: string;
    edition: string;
    freeTier: boolean;
  };
  activeListeners: number | null;
  appTelemetryTodayReads: number;
}

function emptyDailyDoc(dateKey: string): FirestoreDailyMetricsDoc {
  return {
    dateKey,
    reads: 0,
    writes: 0,
    deletes: 0,
    hours: {},
    byFeature: {},
    updatedAt: '',
  };
}

function normalizeDailyDoc(dateKey: string, raw: any): FirestoreDailyMetricsDoc {
  if (!raw) return emptyDailyDoc(dateKey);
  const rawHours = raw.hours && typeof raw.hours === 'object' ? raw.hours : {};
  const hours: Record<string, FirestoreHourlyBucket> = {};
  for (const [k, v] of Object.entries(rawHours)) {
    const bucket = v as any;
    hours[k] = {
      reads: Number(bucket?.reads) || 0,
      writes: Number(bucket?.writes) || 0,
      deletes: Number(bucket?.deletes) || 0,
    };
  }
  return {
    dateKey: String(raw.dateKey || dateKey),
    reads: Number(raw.reads) || 0,
    writes: Number(raw.writes) || 0,
    deletes: Number(raw.deletes) || 0,
    hours,
    byFeature: raw.byFeature && typeof raw.byFeature === 'object' ? raw.byFeature : {},
    updatedAt: String(raw.updatedAt || ''),
  };
}

async function fetchOfficialMetricsFromCloudFunction(): Promise<{
  payload: OfficialFirebaseMetricsPayload | null;
  error: string | null;
}> {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { payload: null, error: 'Sessão administrativa não autenticada.' };
    }
    const idToken = await currentUser.getIdToken();
    const res = await fetch(FIREBASE_MONITOR_METADATA.metricsEndpointUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(12_000),
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => null);
      return {
        payload: null,
        error: errBody?.error || `HTTP ${res.status} ao consultar Cloud Monitoring.`,
      };
    }

    const data = (await res.json()) as OfficialFirebaseMetricsPayload;
    if (!data || !Array.isArray(data.last15Days) || !data.todayMetrics) {
      return { payload: null, error: 'Resposta inválida da Cloud Function de métricas.' };
    }
    return { payload: data, error: null };
  } catch (err: any) {
    return {
      payload: null,
      error: err?.message || 'Cloud Function de monitoramento oficial indisponível.',
    };
  }
}

async function fetchUserRoleCountsOptimized(): Promise<{
  total: number;
  students: number;
  teachers: number;
}> {
  return userCountsCache.getOrFetch('role_counts', async () => {
    try {
      const usersRef = collection(db, 'users');
      const [totalAgg, studentsAgg, teachersAgg] = await Promise.all([
        getCountFromServer(usersRef),
        getCountFromServer(query(usersRef, where('role', '==', 'aluno'))),
        getCountFromServer(query(usersRef, where('role', 'in', ['professor', 'admin']))),
      ]);
      return {
        total: totalAgg.data().count,
        students: studentsAgg.data().count,
        teachers: teachersAgg.data().count,
      };
    } catch {
      const usersSnap = await getDocs(collection(db, 'users')).catch(() => null);
      let total = 0;
      let students = 0;
      let teachers = 0;
      usersSnap?.forEach((d) => {
        const u = d.data() as UserProfile;
        total++;
        if (u.role === 'aluno') students++;
        else if (u.role === 'professor' || u.role === 'admin') teachers++;
      });
      return { total, students, teachers };
    }
  });
}

/**
 * Coleta visão consolidada para o Painel do Administrador (Cloud Monitoring oficial com fallback local).
 */
export async function fetchAdminMonitoringSnapshot(): Promise<AdminMonitoringSnapshot> {
  const dateKeys = getLast15DateKeys();
  const todayKey = dateKeys[dateKeys.length - 1];
  const minDateKey = dateKeys[0];

  const officialPromise = fetchOfficialMetricsFromCloudFunction();
  const userCountsPromise = fetchUserRoleCountsOptimized();
  const presencePromise = getDocs(
    query(collection(db, 'class_presence'), where('isOnline', '==', true), limit(400))
  ).catch(() => null);

  // Aproveita a própria consulta de turmas em avaliação para aferir latência do Firestore sem leitura extra
  const probeStart = performance.now();
  const examClassesProbePromise = getDocs(
    query(collection(db, 'classes'), where('classroomMode', '==', 'exam'), limit(50))
  )
    .then((snap) => ({
      snap,
      health: {
        status: (Math.round(performance.now() - probeStart) > 1800 ? 'degraded' : 'online') as
          | 'online'
          | 'degraded',
        latencyMs: Math.round(performance.now() - probeStart),
        checkedAt: new Date().toISOString(),
      } satisfies FirestoreHealthResult,
    }))
    .catch((err: any) => ({
      snap: null,
      health: {
        status: 'offline' as const,
        latencyMs: null,
        checkedAt: new Date().toISOString(),
        errorMessage: err?.message || 'Falha ao consultar o Firestore.',
      } satisfies FirestoreHealthResult,
    }));

  const [officialRes, userCounts, presenceSnap, examClassesProbe] = await Promise.all([
    officialPromise,
    userCountsPromise,
    presencePromise,
    examClassesProbePromise,
  ]);

  const health = examClassesProbe.health;
  const examClassesSnap = examClassesProbe.snap;

  let appTodayDoc = emptyDailyDoc(todayKey);
  if (!officialRes.payload) {
    const todayAppSnap = await getDoc(doc(db, 'system_metrics_daily', todayKey)).catch(() => null);
    if (todayAppSnap?.exists()) {
      appTodayDoc = normalizeDailyDoc(todayKey, todayAppSnap.data());
    }
  }

  // Soma o saldo local da sessão atual para visibilidade instantânea em fallback
  const pending = pendingBuffer;
  if (pending && pending.dateKey === todayKey) {
    appTodayDoc.reads += pending.reads;
    appTodayDoc.writes += pending.writes;
    appTodayDoc.deletes += pending.deletes;
    const targetFeatures = appTodayDoc.byFeature ?? (appTodayDoc.byFeature = {});
    for (const [feat, val] of Object.entries(pending.byFeature)) {
      targetFeatures[feat] = (targetFeatures[feat] || 0) + val;
    }
  }
  const appTelemetryTodayReads = sessionTotals.reads;

  let todayMetrics: FirestoreDailyMetricsDoc;
  let last15Days: FirestoreDailyMetricsDoc[];
  let metricsSource: 'cloud_monitoring' | 'app_telemetry' = 'app_telemetry';
  let metricsSourceNote =
    'Telemetria agregada do app (fallback) — aguardando resposta do Google Cloud Monitoring.';
  let officialError: string | null = officialRes.error;
  let billing: AdminMonitoringSnapshot['billing'] = {
    billingEnabled: true,
    planId: FIREBASE_MONITOR_METADATA.planId,
    planName: FIREBASE_MONITOR_METADATA.planName,
  };
  let database: AdminMonitoringSnapshot['database'] = {
    projectId: FIREBASE_MONITOR_METADATA.projectId,
    databaseName: FIREBASE_MONITOR_METADATA.databaseName,
    locationId: 'nam5',
    type: 'FIRESTORE_NATIVE',
    edition: 'STANDARD',
    freeTier: true,
  };
  let activeListeners: number | null = null;
  const localRate = getRecentOpsPerMinute();
  let recentOpsPerMin = { ...localRate };

  if (officialRes.payload) {
    const off = officialRes.payload;
    metricsSource = 'cloud_monitoring';
    metricsSourceNote =
      'Dados oficiais em tempo quase real via Google Cloud Monitoring API v3 & Cloud Billing (America/Sao_Paulo).';
    officialError = null;
    if (off.billing) {
      billing = {
        billingEnabled: Boolean(off.billing.billingEnabled),
        planId: off.billing.planId === 'spark' ? 'spark' : 'blaze',
        planName: off.billing.planName || FIREBASE_MONITOR_METADATA.planName,
      };
    }
    if (off.database) {
      database = off.database;
    }
    activeListeners = typeof off.activeListeners === 'number' ? off.activeListeners : null;

    const offMap = new Map<string, FirestoreDailyMetricsDoc>();
    off.last15Days.forEach((d) => {
      const normalized = normalizeDailyDoc(d.dateKey, d);
      offMap.set(normalized.dateKey, normalized);
    });
    last15Days = dateKeys.map((dk) => offMap.get(dk) || emptyDailyDoc(dk));
    todayMetrics = normalizeDailyDoc(todayKey, off.todayMetrics);
    todayMetrics.byFeature = appTodayDoc.byFeature || {};

    if (off.recentOpsPerMin) {
      recentOpsPerMin = {
        readsPerMin: Math.max(off.recentOpsPerMin.readsPerMin || 0, localRate.readsPerMin),
        writesPerMin: Math.max(off.recentOpsPerMin.writesPerMin || 0, localRate.writesPerMin),
        deletesPerMin: Math.max(off.recentOpsPerMin.deletesPerMin || 0, localRate.deletesPerMin),
      };
    }
  } else {
    const metricsSnap = await getDocs(
      query(
        collection(db, 'system_metrics_daily'),
        where('dateKey', '>=', minDateKey),
        orderBy('dateKey', 'asc'),
        limit(20)
      )
    ).catch(() => null);

    const metricsMap = new Map<string, FirestoreDailyMetricsDoc>();
    metricsSnap?.forEach((d) => {
      const normalized = normalizeDailyDoc(d.id, d.data());
      metricsMap.set(normalized.dateKey, normalized);
    });
    last15Days = dateKeys.map((dk) => metricsMap.get(dk) || emptyDailyDoc(dk));
    todayMetrics = metricsMap.get(todayKey) || appTodayDoc;
  }

  const totalRegisteredUsers = userCounts.total;
  const totalStudents = userCounts.students;
  const totalTeachers = userCounts.teachers;

  const nowMs = Date.now();
  const onlineUidSet = new Set<string>();
  const onlineStudentUidSet = new Set<string>();
  presenceSnap?.forEach((d) => {
    const p = d.data() as ClassPresenceItem;
    const ts = p.lastSeenAt ? new Date(p.lastSeenAt).getTime() : 0;
    // Considera online nos últimos 7 minutos
    if (p.isOnline && ts > 0 && nowMs - ts <= 7 * 60 * 1000) {
      onlineUidSet.add(p.uid);
      if (p.role === 'aluno') {
        onlineStudentUidSet.add(p.uid);
      }
    }
  });

  const activeExamClasses: AdminMonitoringSnapshot['activeExamClasses'] = [];
  examClassesSnap?.forEach((d) => {
    const c = d.data() as ClassItem;
    activeExamClasses.push({
      id: d.id,
      name: c.name,
      label: c.activeExamSessionLabel || 'Avaliação Ativa',
      startedAt: c.activeExamStartedAt || null,
    });
  });

  return {
    health,
    todayMetrics,
    last15Days,
    totalRegisteredUsers,
    totalStudents,
    totalTeachers,
    onlineUsersCount: onlineUidSet.size,
    onlineStudentsCount: onlineStudentUidSet.size,
    activeExamClasses,
    recentOpsPerMin,
    metricsSource,
    metricsSourceNote,
    officialError,
    billing,
    database,
    activeListeners,
    appTelemetryTodayReads,
  };
}
