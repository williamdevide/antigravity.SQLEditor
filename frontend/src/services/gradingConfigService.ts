import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { logSystemEvent } from './auditService';
import { trackFirestoreOp } from './firestoreTelemetryService';
import { withFirestoreTimeout } from './firestoreUtils';
import { createTtlCache } from '../utils/firestoreCache';
import {
  DEFAULT_GRADING_CRITERIA_CONFIG,
  cloneGradingCriteriaConfig,
  normalizeGradingCriteriaConfig,
} from '../utils/gradingCriteriaConfig';
import type { GradingCriteriaConfigDoc } from '../types';

const CONFIG_DOC_PATH = 'system_config';
const CONFIG_DOC_ID = 'grading_criteria';
const CACHE_KEY = 'grading_criteria_doc';

const configCache = createTtlCache<GradingCriteriaConfigDoc>(600_000); // 10 minutos
let cachedConfigSync: GradingCriteriaConfigDoc = cloneGradingCriteriaConfig(
  DEFAULT_GRADING_CRITERIA_CONFIG
);

/**
 * Retorna imediatamente a última configuração carregada em memória (ou os padrões do sistema).
 */
export function getCachedGradingCriteriaConfigSync(): GradingCriteriaConfigDoc {
  return cloneGradingCriteriaConfig(cachedConfigSync);
}

/**
 * Busca os critérios e pedágios configurados pelo Administrador no Firestore com cache TTL de 10 min.
 */
export async function getGradingCriteriaConfig(options?: {
  forceRefresh?: boolean;
}): Promise<GradingCriteriaConfigDoc> {
  return configCache.getOrFetch(
    CACHE_KEY,
    async () => {
      try {
        const snap = await withFirestoreTimeout(
          getDoc(doc(db, CONFIG_DOC_PATH, CONFIG_DOC_ID)),
          8000,
          'carregar critérios de correção'
        );
        trackFirestoreOp('read', 1, 'grading_config');
        const normalized = snap.exists()
          ? normalizeGradingCriteriaConfig(snap.data() as Partial<GradingCriteriaConfigDoc>)
          : cloneGradingCriteriaConfig(DEFAULT_GRADING_CRITERIA_CONFIG);
        cachedConfigSync = normalized;
        return normalized;
      } catch (err) {
        console.warn('[GradingConfigService] Usando critérios padrão (fallback):', err);
        return cloneGradingCriteriaConfig(cachedConfigSync);
      }
    },
    { forceRefresh: options?.forceRefresh }
  );
}

/**
 * Persiste no Firestore a tabela completa de critérios e pedágios dos perfis Leve, Normal e Rigoroso.
 */
export async function saveGradingCriteriaConfig(
  config: GradingCriteriaConfigDoc,
  admin: { uid: string; displayName: string; email: string }
): Promise<GradingCriteriaConfigDoc> {
  const now = new Date().toISOString();
  const normalized = normalizeGradingCriteriaConfig({
    ...config,
    version: DEFAULT_GRADING_CRITERIA_CONFIG.version,
    updatedAt: now,
    updatedByUid: admin.uid,
    updatedByName: admin.displayName || 'Administrador',
    updatedByEmail: admin.email || '',
  });

  await withFirestoreTimeout(
    setDoc(doc(db, CONFIG_DOC_PATH, CONFIG_DOC_ID), normalized),
    12000,
    'salvar critérios e pedágios de correção'
  );
  trackFirestoreOp('write', 1, 'grading_config');

  cachedConfigSync = cloneGradingCriteriaConfig(normalized);
  configCache.set(CACHE_KEY, cachedConfigSync);

  try {
    await logSystemEvent({
      type: 'GRADING_CRITERIA_UPDATED',
      authorUid: admin.uid,
      authorName: admin.displayName || 'Administrador',
      authorEmail: admin.email || '',
      details: 'Critérios e pedágios da auto-correção (Leve, Normal e Rigoroso) atualizados no Painel Admin.',
    });
  } catch (err) {
    console.warn('[GradingConfigService] Aviso ao auditar alteração de critérios:', err);
  }

  return cloneGradingCriteriaConfig(normalized);
}

/**
 * Restaura todos os perfis de critérios e pedágios para os valores padrão de fábrica e salva no Firestore.
 */
export async function resetGradingCriteriaConfig(admin: {
  uid: string;
  displayName: string;
  email: string;
}): Promise<GradingCriteriaConfigDoc> {
  return saveGradingCriteriaConfig(cloneGradingCriteriaConfig(DEFAULT_GRADING_CRITERIA_CONFIG), admin);
}
