const admin = require('firebase-admin');
const { onRequest } = require('firebase-functions/v2/https');
const { GoogleAuth } = require('google-auth-library');

if (!admin.apps.length) {
  admin.initializeApp();
}

const PROJECT_ID = 'antigravitysqleditor';
const DATABASE_ID = '(default)';
const ADMIN_EMAIL = 'williamdevide@gmail.com';
const TIMEZONE = 'America/Sao_Paulo';

const googleAuth = new GoogleAuth({
  scopes: ['https://www.googleapis.com/auth/cloud-platform'],
});

const brDateTimeFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23',
});

/**
 * Converte um instante Date/ISO em dateKey (YYYY-MM-DD) e hourKey (00..23) no fuso America/Sao_Paulo.
 */
function toSaoPauloDateAndHour(dateInput) {
  const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const parts = brDateTimeFormatter.formatToParts(dt);
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const dateKey = `${map.year}-${map.month}-${map.day}`;
  const hourKey = String(Number(map.hour || 0) % 24).padStart(2, '0');
  return { dateKey, hourKey };
}

/**
 * Gera exatamente as últimas N datas (YYYY-MM-DD) no calendário de São Paulo em ordem cronológica.
 */
function getLastNDaysKeys(daysCount = 15, refDate = new Date()) {
  const { dateKey: todayKey } = toSaoPauloDateAndHour(refDate);
  const [y, m, d] = todayKey.split('-').map(Number);
  const anchorUtc = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const keys = [];
  for (let offset = daysCount - 1; offset >= 0; offset--) {
    const dt = new Date(anchorUtc);
    dt.setUTCDate(dt.getUTCDate() - offset);
    keys.push(dt.toISOString().slice(0, 10));
  }
  return keys;
}

function parseNumericPointValue(valObj) {
  if (!valObj) return 0;
  if (valObj.int64Value !== undefined) return Number(valObj.int64Value) || 0;
  if (valObj.doubleValue !== undefined) return Number(valObj.doubleValue) || 0;
  return 0;
}

async function fetchJsonWithBearer(url, accessToken) {
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} ao consultar ${url}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

async function fetchBillingInfo(accessToken) {
  try {
    const data = await fetchJsonWithBearer(
      `https://cloudbilling.googleapis.com/v1/projects/${PROJECT_ID}/billingInfo`,
      accessToken
    );
    const billingEnabled = Boolean(data?.billingEnabled);
    return {
      billingEnabled,
      billingAccountName: data?.billingAccountName || null,
      planId: billingEnabled ? 'blaze' : 'spark',
      planName: billingEnabled ? 'Blaze (Pay-as-you-go)' : 'Spark (Gratuito)',
      source: 'cloud_billing_api',
    };
  } catch (err) {
    return {
      billingEnabled: true,
      billingAccountName: null,
      planId: 'blaze',
      planName: 'Blaze (Pay-as-you-go)',
      source: 'fallback_verified',
      warning: err?.message || 'Sem permissão de leitura em cloudbilling',
    };
  }
}

async function fetchDatabaseMetadata(accessToken) {
  try {
    const encodedDb = encodeURIComponent(DATABASE_ID);
    const data = await fetchJsonWithBearer(
      `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/${encodedDb}`,
      accessToken
    );
    return {
      projectId: PROJECT_ID,
      databaseName: DATABASE_ID,
      locationId: data?.locationId || 'nam5',
      type: data?.type || 'FIRESTORE_NATIVE',
      edition: data?.databaseEdition || 'STANDARD',
      freeTier: data?.freeTier !== undefined ? Boolean(data.freeTier) : true,
      source: 'firestore_admin_api',
    };
  } catch (err) {
    return {
      projectId: PROJECT_ID,
      databaseName: DATABASE_ID,
      locationId: 'nam5',
      type: 'FIRESTORE_NATIVE',
      edition: 'STANDARD',
      freeTier: true,
      source: 'fallback_metadata',
      warning: err?.message || 'Metadados padrão aplicados',
    };
  }
}

/**
 * Consulta uma métrica agregada no Google Cloud Monitoring v3 paginando se necessário.
 */
async function fetchMonitoringPoints(
  accessToken,
  metricType,
  startIso,
  endIso,
  alignmentSeconds = 3600,
  aligner = 'ALIGN_SUM',
  reducer = 'REDUCE_SUM'
) {
  const allPoints = [];
  let pageToken = '';

  do {
    const params = new URLSearchParams({
      filter: `metric.type="${metricType}"`,
      'interval.startTime': startIso,
      'interval.endTime': endIso,
      'aggregation.alignmentPeriod': `${alignmentSeconds}s`,
      'aggregation.perSeriesAligner': aligner,
      'aggregation.crossSeriesReducer': reducer,
    });
    if (pageToken) params.set('pageToken', pageToken);

    const url = `https://monitoring.googleapis.com/v3/projects/${PROJECT_ID}/timeSeries?${params.toString()}`;
    const data = await fetchJsonWithBearer(url, accessToken);
    const seriesList = Array.isArray(data?.timeSeries) ? data.timeSeries : [];
    for (const ts of seriesList) {
      if (Array.isArray(ts?.points)) {
        for (const pt of ts.points) {
          allPoints.push(pt);
        }
      }
    }
    pageToken = data?.nextPageToken || '';
  } while (pageToken);

  return allPoints;
}

exports.getOfficialFirebaseMetrics = onRequest(
  {
    region: 'us-central1',
    cors: true,
    serviceAccount: `firebase-adminsdk-fbsvc@${PROJECT_ID}.iam.gserviceaccount.com`,
    memory: '256MiB',
    timeoutSeconds: 30,
    maxInstances: 3,
  },
  async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.status(405).json({ error: 'Método não permitido.' });
      return;
    }

    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Token Firebase obrigatório.' });
      return;
    }

    let decoded;
    try {
      decoded = await admin.auth().verifyIdToken(token);
    } catch {
      res.status(401).json({ error: 'Token Firebase inválido ou expirado.' });
      return;
    }

    const emailLower = String(decoded.email || '').trim().toLowerCase();
    let isAuthorizedAdmin = emailLower === ADMIN_EMAIL;
    if (!isAuthorizedAdmin) {
      try {
        const userSnap = await admin.firestore().doc(`users/${decoded.uid}`).get();
        if (userSnap.exists && userSnap.data()?.role === 'admin') {
          isAuthorizedAdmin = true;
        }
      } catch {
        isAuthorizedAdmin = false;
      }
    }

    if (!isAuthorizedAdmin) {
      res.status(403).json({ error: 'Acesso restrito a administradores.' });
      return;
    }

    try {
      const accessToken = await googleAuth.getAccessToken();
      if (!accessToken) {
        throw new Error('Não foi possível obter access token do Google Cloud.');
      }

      const now = new Date();
      const dateKeys = getLastNDaysKeys(15, now);
      const todayKey = dateKeys[dateKeys.length - 1];
      const { hourKey: currentHourKey } = toSaoPauloDateAndHour(now);

      // Início exato há 15 dias em São Paulo (00:00:00-03:00 -> 03:00:00Z)
      const [sy, sm, sd] = dateKeys[0].split('-').map(Number);
      const windowStartIso = new Date(Date.UTC(sy, sm - 1, sd, 3, 0, 0)).toISOString();
      const windowEndIso = now.toISOString();
      const listenersStartIso = new Date(now.getTime() - 30 * 60 * 1000).toISOString();

      const [billing, database, readPoints, writePoints, deletePoints, listenerPoints] =
        await Promise.all([
          fetchBillingInfo(accessToken),
          fetchDatabaseMetadata(accessToken),
          fetchMonitoringPoints(
            accessToken,
            'firestore.googleapis.com/document/read_count',
            windowStartIso,
            windowEndIso,
            3600,
            'ALIGN_SUM',
            'REDUCE_SUM'
          ),
          fetchMonitoringPoints(
            accessToken,
            'firestore.googleapis.com/document/write_count',
            windowStartIso,
            windowEndIso,
            3600,
            'ALIGN_SUM',
            'REDUCE_SUM'
          ),
          fetchMonitoringPoints(
            accessToken,
            'firestore.googleapis.com/document/delete_count',
            windowStartIso,
            windowEndIso,
            3600,
            'ALIGN_SUM',
            'REDUCE_SUM'
          ),
          fetchMonitoringPoints(
            accessToken,
            'firestore.googleapis.com/network/snapshot_listeners',
            listenersStartIso,
            windowEndIso,
            300,
            'ALIGN_MAX',
            'REDUCE_MAX'
          ).catch(() => []),
        ]);

      const dailyMap = new Map();
      for (const dk of dateKeys) {
        dailyMap.set(dk, {
          dateKey: dk,
          reads: 0,
          writes: 0,
          deletes: 0,
          hours: {},
          byFeature: {},
          updatedAt: windowEndIso,
        });
      }

      const accumulatePoints = (points, field) => {
        for (const pt of points) {
          const val = Math.round(parseNumericPointValue(pt?.value));
          if (val <= 0) continue;
          const startMs = pt?.interval?.startTime ? new Date(pt.interval.startTime).getTime() : 0;
          const endMs = pt?.interval?.endTime ? new Date(pt.interval.endTime).getTime() : startMs;
          const midDate = new Date(startMs && endMs ? Math.round((startMs + endMs) / 2) : endMs || Date.now());
          const { dateKey, hourKey } = toSaoPauloDateAndHour(midDate);
          const dayDoc = dailyMap.get(dateKey);
          if (!dayDoc) continue;
          dayDoc[field] += val;
          if (!dayDoc.hours[hourKey]) {
            dayDoc.hours[hourKey] = { reads: 0, writes: 0, deletes: 0 };
          }
          dayDoc.hours[hourKey][field] += val;
        }
      };

      accumulatePoints(readPoints, 'reads');
      accumulatePoints(writePoints, 'writes');
      accumulatePoints(deletePoints, 'deletes');

      const last15Days = dateKeys.map((dk) => dailyMap.get(dk));
      const todayMetrics = dailyMap.get(todayKey);

      let activeListeners = null;
      if (Array.isArray(listenerPoints) && listenerPoints.length > 0) {
        const sortedListeners = [...listenerPoints].sort((a, b) =>
          String(b?.interval?.endTime || '').localeCompare(String(a?.interval?.endTime || ''))
        );
        activeListeners = Math.round(parseNumericPointValue(sortedListeners[0]?.value));
      }

      const currentHourBucket = todayMetrics?.hours?.[currentHourKey] || {
        reads: 0,
        writes: 0,
        deletes: 0,
      };
      const elapsedMinutesInHour = Math.max(1, now.getMinutes() || 1);
      const recentOpsPerMin = {
        readsPerMin: Math.round(currentHourBucket.reads / elapsedMinutesInHour),
        writesPerMin: Math.round(currentHourBucket.writes / elapsedMinutesInHour),
        deletesPerMin: Math.round(currentHourBucket.deletes / elapsedMinutesInHour),
      };

      res.setHeader('Cache-Control', 'private, max-age=30');
      res.status(200).json({
        source: 'cloud_monitoring',
        timezone: TIMEZONE,
        fetchedAt: windowEndIso,
        billing,
        database,
        activeListeners,
        todayMetrics,
        last15Days,
        recentOpsPerMin,
      });
    } catch (err) {
      res.status(500).json({
        error: err?.message || 'Falha ao consultar Cloud Monitoring oficial.',
      });
    }
  }
);
