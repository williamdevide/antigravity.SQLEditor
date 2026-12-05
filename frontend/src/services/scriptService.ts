import {
  collection,
  doc,
  addDoc,
  getDocs,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from './firebase';
import {
  getClassroomDbScripts,
  getAvailableSolutions,
  formatSolutionTitle,
} from './scriptsLoader';
import { withFirestoreTimeout } from './firestoreUtils';
import { trackFirestoreOp } from './firestoreTelemetryService';
import { formatStudentDisplayName } from '../utils/studentNameFormatter';
import { createTtlCache, createSubscriptionHub } from '../utils/firestoreCache';
export { filterPersonalSavedScripts, computeDatabasesFingerprint } from '../utils/classroomHelpers';
import type { SavedScriptItem, SavedScriptCategory, UserRole, AutoGradeDetails } from '../types';

export const NORMAL_GLOBAL_CLASS_ID = 'normal_global';

export const CLASS_MATERIAL_CATEGORIES: SavedScriptCategory[] = [
  'class_database',
  'example',
  'exercise',
  'solution',
  'exam',
];

let normalGlobalCache: { items: SavedScriptItem[]; cachedAtMs: number } | null = null;
const NORMAL_GLOBAL_CACHE_TTL_MS = 300_000; // 5 minutos

const classScriptsCache = createTtlCache<SavedScriptItem[]>(180_000); // 3 minutos
const globalAllClassScriptsCache = createTtlCache<SavedScriptItem[]>(300_000); // 5 minutos
const userSavedScriptsCache = createTtlCache<SavedScriptItem[]>(120_000); // 2 minutos
const teacherPublishedCache = createTtlCache<SavedScriptItem[]>(180_000); // 3 minutos
const examSubmissionsHub = createSubscriptionHub<SavedScriptItem[]>(5_000);

export function invalidateNormalGlobalCache(): void {
  normalGlobalCache = null;
}

/**
 * Invalida os caches de scripts em memória após qualquer criação, edição ou exclusão.
 */
export function invalidateScriptCaches(scope?: { classId?: string; authorUid?: string }): void {
  invalidateNormalGlobalCache();
  globalAllClassScriptsCache.clear();
  if (scope?.classId) {
    classScriptsCache.invalidatePrefix(`${scope.classId}::`);
    classScriptsCache.invalidatePrefix('__none__::');
  } else {
    classScriptsCache.clear();
  }
  if (scope?.authorUid) {
    userSavedScriptsCache.invalidate(scope.authorUid);
    teacherPublishedCache.invalidate(scope.authorUid);
  } else {
    userSavedScriptsCache.clear();
    teacherPublishedCache.clear();
  }
}

/**
 * Normaliza o título de um script para o formato de arquivo kebab-case com extensão .sql.
 * Exemplos:
 *  - "teste" -> "teste.sql"
 *  - "meu teste" -> "meu-teste.sql"
 *  - "meu teste.sql" -> "meu-teste.sql"
 *  - "Aula 03 - Joins & Views!" -> "aula-03-joins-views.sql"
 */
export function formatScriptFileName(input: string): string {
  if (!input) return 'script.sql';
  let val = input.trim();
  // Remove extensão .sql caso já tenha sido informada
  if (val.toLowerCase().endsWith('.sql')) {
    val = val.slice(0, -4).trim();
  }
  // Normaliza caracteres acentuados (remove acentuação)
  val = val.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  // Converte para minúsculas
  val = val.toLowerCase();
  // Substitui sequências de espaços, underscores ou pontuações por um único hífen
  val = val.replace(/[^a-z0-9]+/g, '-');
  // Remove hifens nas pontas
  val = val.replace(/^-+|-+$/g, '');
  if (!val) {
    val = 'script';
  }
  return val + '.sql';
}

/**
 * Salva um novo script ou atualiza um script existente no Firestore
 */
export async function saveScript(
  payload: {
    title: string;
    description?: string;
    content: string;
    authorUid: string;
    authorName: string;
    authorEmail: string;
    authorRole: UserRole;
    category: SavedScriptCategory;
    classIds?: string[];
    visibleInNormal?: boolean;
    visibleInClassroom?: boolean;
    visibleInExam?: boolean;
    answerKeySql?: string;
    isTemporary?: boolean;
    submittedAt?: string;
    examSessionId?: string | null;
    examSessionLabel?: string | null;
  },
  existingId?: string
): Promise<SavedScriptItem> {
  const now = new Date().toISOString();
  const cleanClassIds = payload.classIds && payload.classIds.length > 0 ? payload.classIds : ['all'];

  const cleanContent = payload.content ?? '';

  if (existingId) {
    const scriptRef = doc(db, 'savedScripts', existingId);
    const updatePayload: Partial<SavedScriptItem> = {
      title: payload.title.trim(),
      description: (payload.description || '').trim(),
      content: cleanContent,
      category: payload.category,
      classIds: cleanClassIds,
      updatedAt: now,
    };
    if (payload.visibleInNormal !== undefined) {
      updatePayload.visibleInNormal = payload.visibleInNormal;
    }
    if (payload.visibleInClassroom !== undefined) {
      updatePayload.visibleInClassroom = payload.visibleInClassroom;
    }
    if (payload.visibleInExam !== undefined) {
      updatePayload.visibleInExam = payload.visibleInExam;
    }
    if (payload.answerKeySql !== undefined) {
      updatePayload.answerKeySql = payload.answerKeySql;
    }
    if (payload.isTemporary !== undefined) {
      updatePayload.isTemporary = payload.isTemporary;
    }
    if (payload.submittedAt) {
      updatePayload.submittedAt = payload.submittedAt;
    }
    await withFirestoreTimeout(
      updateDoc(scriptRef, updatePayload as any),
      12000,
      'atualizar o script no perfil'
    );
    trackFirestoreOp('write', 1, 'scripts');
    invalidateScriptCaches({ authorUid: payload.authorUid });
    return {
      id: existingId,
      ...payload,
      content: cleanContent,
      classIds: cleanClassIds,
      createdAt: now,
      updatedAt: now,
    };
  }

  const docPayload: any = {
    title: payload.title.trim() || 'Script sem título',
    description: (payload.description || '').trim(),
    content: cleanContent,
    authorUid: payload.authorUid,
    authorName: payload.authorName || 'Usuário',
    authorEmail: payload.authorEmail || '',
    authorRole: payload.authorRole || 'professor',
    category: payload.category,
    classIds: cleanClassIds,
    visibleInNormal: payload.visibleInNormal ?? false,
    visibleInClassroom: payload.visibleInClassroom ?? true,
    visibleInExam: payload.visibleInExam ?? (payload.category === 'exam'),
    isTemporary: Boolean(payload.isTemporary),
    createdAt: now,
    updatedAt: now,
  };

  if (payload.answerKeySql && payload.answerKeySql.trim()) {
    docPayload.answerKeySql = payload.answerKeySql;
  }

  if (payload.submittedAt) {
    docPayload.submittedAt = payload.submittedAt;
  }
  if (payload.examSessionId) {
    docPayload.examSessionId = payload.examSessionId;
  }
  if (payload.examSessionLabel) {
    docPayload.examSessionLabel = payload.examSessionLabel;
  }

  const docRef = await withFirestoreTimeout(
    addDoc(collection(db, 'savedScripts'), docPayload),
    12000,
    'salvar o script no perfil'
  );
  trackFirestoreOp('write', 1, 'scripts');
  invalidateScriptCaches({ authorUid: payload.authorUid });
  return {
    id: docRef.id,
    ...docPayload,
    isTemporary: docPayload.isTemporary,
    submittedAt: docPayload.submittedAt || undefined,
  };
}

/**
 * Busca todos os scripts salvos pelo próprio usuário (exibidos no "Meu Perfil" e no menu "Carregar Scripts Salvos")
 * Utiliza cache em memória com TTL e deduplicação de requisições simultâneas.
 */
export async function getUserSavedScripts(
  authorUid: string,
  options?: { forceRefresh?: boolean }
): Promise<SavedScriptItem[]> {
  if (!authorUid) return [];
  return userSavedScriptsCache.getOrFetch(
    authorUid,
    async () => {
      try {
        const q = query(
          collection(db, 'savedScripts'),
          where('authorUid', '==', authorUid)
        );
        const snap = await getDocs(q);
        trackFirestoreOp('read', Math.max(1, snap.size), 'user_scripts');
        const scripts: SavedScriptItem[] = [];
        snap.forEach((d) => {
          scripts.push({ id: d.id, ...(d.data() as Omit<SavedScriptItem, 'id'>) });
        });
        return scripts.sort((a, b) =>
          (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')
        );
      } catch (err) {
        console.warn('[ScriptService] Erro ao buscar scripts salvos do usuário:', err);
        return [];
      }
    },
    { forceRefresh: options?.forceRefresh }
  );
}

/**
 * Busca exclusivamente os materiais pedagógicos de uma turma (ou globais com 'all')
 * filtrando por categoria no servidor para nunca baixar entregas de provas de alunos junto.
 */
export async function getClassScripts(
  classId?: string,
  category?: SavedScriptCategory,
  options?: { forceRefresh?: boolean }
): Promise<SavedScriptItem[]> {
  const cacheKey = `${classId || '__none__'}::${category || '__materials__'}`;

  return classScriptsCache.getOrFetch(
    cacheKey,
    async () => {
      try {
        const scriptsRef = collection(db, 'savedScripts');

        if (classId && category) {
          try {
            const qFiltered = query(
              scriptsRef,
              where('classIds', 'array-contains-any', [classId, 'all']),
              where('category', '==', category)
            );
            const snap = await withFirestoreTimeout(
              getDocs(qFiltered),
              12000,
              'carregar os materiais filtrados da turma'
            );
            trackFirestoreOp('read', Math.max(1, snap.size), 'class_scripts');
            const list: SavedScriptItem[] = [];
            snap.forEach((d) => {
              const data = d.data() as Omit<SavedScriptItem, 'id'>;
              if (!data.isTemporary && data.category === category) {
                list.push({ id: d.id, ...data });
              }
            });
            return list.sort((a, b) =>
              (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')
            );
          } catch (err: any) {
            if (err?.code !== 'failed-precondition') throw err;
            // Fallback seguro caso o índice composto ainda esteja em criação no Firestore
          }
        }

        if (classId && !category) {
          try {
            const classQ = query(
              scriptsRef,
              where('classIds', 'array-contains', classId),
              where('category', 'in', CLASS_MATERIAL_CATEGORIES)
            );

            const [classSnap, globalAllList] = await Promise.all([
              withFirestoreTimeout(getDocs(classQ), 12000, 'carregar os materiais da turma'),
              globalAllClassScriptsCache.getOrFetch(
                'all_materials',
                async () => {
                  const globalQ = query(
                    scriptsRef,
                    where('classIds', 'array-contains', 'all'),
                    where('category', 'in', CLASS_MATERIAL_CATEGORIES)
                  );
                  const globalSnap = await withFirestoreTimeout(
                    getDocs(globalQ),
                    12000,
                    'carregar os materiais compartilhados'
                  );
                  trackFirestoreOp('read', Math.max(1, globalSnap.size), 'class_scripts_global');
                  const items: SavedScriptItem[] = [];
                  globalSnap.forEach((d) => {
                    const data = d.data() as Omit<SavedScriptItem, 'id'>;
                    if (!data.isTemporary) {
                      items.push({ id: d.id, ...data });
                    }
                  });
                  return items;
                },
                { forceRefresh: options?.forceRefresh }
              ),
            ]);

            trackFirestoreOp('read', Math.max(1, classSnap.size), 'class_scripts');
            const mergedMap = new Map<string, SavedScriptItem>();
            globalAllList.forEach((item) => mergedMap.set(item.id, item));
            classSnap.forEach((d) => {
              const data = d.data() as Omit<SavedScriptItem, 'id'>;
              if (!data.isTemporary) {
                mergedMap.set(d.id, { id: d.id, ...data });
              }
            });

            return Array.from(mergedMap.values()).sort((a, b) =>
              (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')
            );
          } catch (err: any) {
            if (err?.code !== 'failed-precondition') throw err;
            // Fallback transparente se o índice composto ainda estiver em construção
          }
        }

        const qFallback = classId
          ? query(scriptsRef, where('classIds', 'array-contains-any', [classId, 'all']))
          : category
          ? query(scriptsRef, where('category', '==', category))
          : query(scriptsRef);

        const snap = await withFirestoreTimeout(
          getDocs(qFallback),
          12000,
          'carregar os materiais da turma'
        );
        trackFirestoreOp('read', Math.max(1, snap.size), 'class_scripts');
        const scripts: SavedScriptItem[] = [];

        snap.forEach((d) => {
          const data = d.data() as Omit<SavedScriptItem, 'id'>;
          if (data.isTemporary) return;
          if (category && data.category !== category) return;
          if (!category && classId && !CLASS_MATERIAL_CATEGORIES.includes(data.category)) return;
          scripts.push({ id: d.id, ...data });
        });

        return scripts.sort((a, b) =>
          (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')
        );
      } catch (err) {
        console.warn('[ScriptService] Erro ao buscar scripts da turma:', err);
        return [];
      }
    },
    { forceRefresh: options?.forceRefresh }
  );
}

/**
 * Busca todos os scripts criados pelo professor/admin (para gestão na aba Materiais & Provas do Painel)
 */
export async function getTeacherPublishedScripts(
  teacherUid: string,
  options?: { forceRefresh?: boolean }
): Promise<SavedScriptItem[]> {
  if (!teacherUid) return [];
  return teacherPublishedCache.getOrFetch(
    teacherUid,
    async () => {
      try {
        const q = query(
          collection(db, 'savedScripts'),
          where('authorUid', '==', teacherUid)
        );
        const snap = await getDocs(q);
        trackFirestoreOp('read', Math.max(1, snap.size), 'teacher_scripts');
        const scripts: SavedScriptItem[] = [];
        snap.forEach((d) => {
          const data = d.data() as Omit<SavedScriptItem, 'id'>;
          // Apenas scripts pedagógicos do professor (não entregas ou temporários)
          if (CLASS_MATERIAL_CATEGORIES.includes(data.category)) {
            scripts.push({ id: d.id, ...data });
          }
        });
        return scripts.sort((a, b) =>
          (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')
        );
      } catch (err) {
        console.warn('[ScriptService] Erro ao buscar scripts publicados do professor:', err);
        return [];
      }
    },
    { forceRefresh: options?.forceRefresh }
  );
}

/**
 * Atualiza campos de um script salvo (renomear, alterar código, turmas, etc.)
 */
export async function updateScript(
  id: string,
  updates: Partial<SavedScriptItem>
): Promise<void> {
  const scriptRef = doc(db, 'savedScripts', id);
  await updateDoc(scriptRef, {
    ...updates,
    updatedAt: new Date().toISOString(),
  });
  trackFirestoreOp('write', 1, 'scripts');
  invalidateScriptCaches();
}

/**
 * Exclui permanentemente um script salvo
 */
export async function deleteScript(id: string): Promise<void> {
  await deleteDoc(doc(db, 'savedScripts', id));
  trackFirestoreOp('delete', 1, 'scripts');
  invalidateScriptCaches();
}

/**
 * Remove todos os scripts marcados como temporários de um determinado usuário em lote (limpeza pós-avaliação)
 */
export async function deleteUserTemporaryScripts(authorUid: string): Promise<number> {
  const scripts = await getUserSavedScripts(authorUid, { forceRefresh: true });
  const temps = scripts.filter((s) => s.isTemporary);
  if (temps.length === 0) return 0;

  const chunkSize = 400;
  for (let i = 0; i < temps.length; i += chunkSize) {
    const chunk = temps.slice(i, i + chunkSize);
    const batch = writeBatch(db);
    chunk.forEach((t) => batch.delete(doc(db, 'savedScripts', t.id)));
    await withFirestoreTimeout(batch.commit(), 12000, 'remover backups temporários');
  }
  trackFirestoreOp('delete', temps.length, 'scripts');
  invalidateScriptCaches({ authorUid });
  return temps.length;
}

/**
 * Converte os scripts temporários do usuário em scripts permanentes em lote
 */
export async function keepUserTemporaryScripts(authorUid: string): Promise<number> {
  const scripts = await getUserSavedScripts(authorUid, { forceRefresh: true });
  const temps = scripts.filter((s) => s.isTemporary);
  if (temps.length === 0) return 0;

  const now = new Date().toISOString();
  const chunkSize = 400;
  for (let i = 0; i < temps.length; i += chunkSize) {
    const chunk = temps.slice(i, i + chunkSize);
    const batch = writeBatch(db);
    chunk.forEach((t) =>
      batch.update(doc(db, 'savedScripts', t.id), {
        isTemporary: false,
        updatedAt: now,
      })
    );
    await withFirestoreTimeout(batch.commit(), 12000, 'manter scripts temporários');
  }
  trackFirestoreOp('write', temps.length, 'scripts');
  invalidateScriptCaches({ authorUid });
  return temps.length;
}

/**
 * Envia / entrega formalmente a resolução de uma avaliação pelo aluno
 */
export async function submitExam(params: {
  studentUid: string;
  studentName: string;
  studentEmail: string;
  classId: string;
  className?: string;
  examId?: string;
  examTitle: string;
  content: string;
  examSessionId?: string | null;
  examSessionLabel?: string | null;
  submittedInExtraTime?: boolean;
  extraTimeMinutes?: number;
  forcedSubmission?: boolean;
}): Promise<SavedScriptItem> {
  const now = new Date().toISOString();

  // Busca histórico prévio do aluno para versionamento preservado na sessão atual
  let previousSubmissionsCount = 0;
  try {
    const prevQ = query(
      collection(db, 'savedScripts'),
      where('authorUid', '==', params.studentUid),
      where('category', '==', 'exam_submission')
    );
    const snap = await withFirestoreTimeout(
      getDocs(prevQ),
      10000,
      'consultar versões anteriores da entrega'
    );
    trackFirestoreOp('read', Math.max(1, snap.size), 'exam_submission');
    const classSubs: SavedScriptItem[] = [];
    snap.forEach((d) => {
      const data = d.data() as Omit<SavedScriptItem, 'id'>;
      const belongsToClass = (data.classIds || []).includes(params.classId);
      const belongsToSession = !params.examSessionId || data.examSessionId === params.examSessionId;
      if (belongsToClass && belongsToSession) {
        classSubs.push({ id: d.id, ...data });
      }
    });
    previousSubmissionsCount = classSubs.length;

    // Marca versões anteriores com isLatestSubmission = false apenas quando houver atualizações pendentes
    const batch = writeBatch(db);
    let pendingBatchUpdates = 0;
    classSubs.forEach((sub) => {
      if (sub.isLatestSubmission !== false) {
        batch.update(doc(db, 'savedScripts', sub.id), { isLatestSubmission: false });
        pendingBatchUpdates += 1;
      }
    });
    if (pendingBatchUpdates > 0) {
      await withFirestoreTimeout(
        batch.commit(),
        10000,
        'atualizar versão anterior da entrega'
      );
      trackFirestoreOp('write', pendingBatchUpdates, 'exam_submission');
    }
  } catch (err) {
    console.warn('[submitExam] Falha ao consultar envios anteriores para versionamento:', err);
  }

  const nextVersion = previousSubmissionsCount + 1;
  const versionSuffix = nextVersion > 1 ? ` (Versão ${nextVersion})` : '';
  const safeStudentName = formatStudentDisplayName(params.studentName, params.studentEmail).slice(0, 100) || 'Aluno';
  const safeStudentEmail = (params.studentEmail || '').trim().slice(0, 150);
  const safeTitle = `[Entrega] ${params.examTitle} - ${safeStudentName}${versionSuffix}`.slice(0, 250);
  const originLabel = params.forcedSubmission
    ? 'Entrega automática forçada ao término do tempo'
    : params.submittedInExtraTime
    ? `Resolução enviada no tempo extra (+${Math.max(1, params.extraTimeMinutes || 1)} min)`
    : 'Resolução da avaliação enviada pelo aluno';
  const safeDescription = `${originLabel} em ${new Date().toLocaleString('pt-BR')} (Envio v${nextVersion})`.slice(0, 500);

  const payload: Record<string, any> = {
    title: safeTitle,
    description: safeDescription,
    content: (params.content || '').slice(0, 1000000),
    authorUid: params.studentUid,
    authorName: safeStudentName,
    authorEmail: safeStudentEmail,
    authorRole: 'aluno' as UserRole,
    category: 'exam_submission' as SavedScriptCategory,
    classIds: [params.classId],
    examSessionId: params.examSessionId ? params.examSessionId.slice(0, 128) : null,
    examSessionLabel: params.examSessionLabel ? params.examSessionLabel.slice(0, 120) : null,
    submissionVersion: nextVersion,
    isLatestSubmission: true,
    submittedAt: now,
    submittedInExtraTime: Boolean(params.submittedInExtraTime),
    extraTimeMinutes:
      typeof params.extraTimeMinutes === 'number' && params.extraTimeMinutes > 0
        ? Math.round(params.extraTimeMinutes)
        : 0,
    forcedSubmission: Boolean(params.forcedSubmission),
    createdAt: now,
    updatedAt: now,
  };

  const docRef = await withFirestoreTimeout(
    addDoc(collection(db, 'savedScripts'), payload),
    15000,
    'entregar a avaliação'
  );
  trackFirestoreOp('write', 1, 'exam_submission');
  invalidateScriptCaches({ authorUid: params.studentUid });
  return {
    id: docRef.id,
    ...(payload as Omit<SavedScriptItem, 'id'>),
  };
}

/**
 * Busca todas as entregas de avaliação de uma turma para o professor corrigir
 */
export async function getExamSubmissions(classId: string): Promise<SavedScriptItem[]> {
  if (!classId) return [];
  try {
    let snap;
    try {
      const qFiltered = query(
        collection(db, 'savedScripts'),
        where('classIds', 'array-contains', classId),
        where('category', '==', 'exam_submission')
      );
      snap = await withFirestoreTimeout(
        getDocs(qFiltered),
        12000,
        'buscar entregas de avaliações'
      );
    } catch (err: any) {
      if (err?.code !== 'failed-precondition') throw err;
      const qFallback = query(
        collection(db, 'savedScripts'),
        where('classIds', 'array-contains', classId)
      );
      snap = await withFirestoreTimeout(
        getDocs(qFallback),
        12000,
        'buscar entregas de avaliações'
      );
    }
    trackFirestoreOp('read', Math.max(1, snap.size), 'exam_submissions');
    const submissions: SavedScriptItem[] = [];
    snap.forEach((d) => {
      const data = d.data() as Omit<SavedScriptItem, 'id'>;
      if (data.category === 'exam_submission' && !data.isTemporary) {
        submissions.push({ id: d.id, ...data });
      }
    });
    return submissions.sort((a, b) => (b.submittedAt || b.createdAt || '').localeCompare(a.submittedAt || a.createdAt || ''));
  } catch (err) {
    console.warn('[ScriptService] Erro ao buscar entregas de avaliações:', err);
    return [];
  }
}

/**
 * Grava a nota, feedback e relatório de correção automática de uma entrega de avaliação
 */
export async function gradeExamSubmission(
  submissionId: string,
  payload: {
    grade: number;
    examMaxScore?: number;
    teacherFeedback: string;
    gradedBy: string;
    gradePublished: boolean;
    autoGradeDetails?: AutoGradeDetails;
  }
): Promise<void> {
  const now = new Date().toISOString();
  const scriptRef = doc(db, 'savedScripts', submissionId);
  const rawMaxScore = payload.examMaxScore ?? payload.autoGradeDetails?.maxScore ?? 100;
  const effectiveMaxScore =
    Number.isFinite(rawMaxScore) && rawMaxScore > 0
      ? Math.min(10000, Math.round(rawMaxScore * 100) / 100)
      : 100;
  const updateData: Record<string, any> = {
    grade: Math.max(0, Math.min(effectiveMaxScore, Number(payload.grade) || 0)),
    examMaxScore: effectiveMaxScore,
    teacherFeedback: (payload.teacherFeedback || '').trim(),
    gradedBy: payload.gradedBy,
    gradedAt: now,
    gradePublished: Boolean(payload.gradePublished),
    updatedAt: now,
  };
  if (payload.autoGradeDetails) {
    // Remove quaisquer campos 'undefined' aninhados antes de enviar ao Firestore updateDoc
    updateData.autoGradeDetails = JSON.parse(JSON.stringify(payload.autoGradeDetails));
  }
  await updateDoc(scriptRef, updateData);
  trackFirestoreOp('write', 1, 'exam_grading');
  invalidateScriptCaches();
}

/**
 * Busca as entregas de avaliação de um determinado aluno (para visualizar notas publicadas em Minha Classe / Meu Perfil)
 */
export async function getStudentExamSubmissions(studentUid: string): Promise<SavedScriptItem[]> {
  if (!studentUid) return [];
  try {
    const q = query(
      collection(db, 'savedScripts'),
      where('authorUid', '==', studentUid),
      where('category', '==', 'exam_submission')
    );
    const snap = await getDocs(q);
    const list: SavedScriptItem[] = [];
    snap.forEach((d) => {
      list.push({ id: d.id, ...(d.data() as Omit<SavedScriptItem, 'id'>) });
    });
    return list.sort((a, b) => (b.submittedAt || b.createdAt || '').localeCompare(a.submittedAt || a.createdAt || ''));
  } catch (err) {
    console.warn('[ScriptService] Erro ao buscar avaliações entregues do aluno:', err);
    return [];
  }
}

/**
 * Retorna os materiais embutidos originais do SQLEditor (BDs de Aula e Soluções da pasta data/).
 * Usado para popular pela primeira vez o card "Geral (Modo Normal)" e como fallback offline.
 */
export function getBuiltInNormalMaterials(): SavedScriptItem[] {
  const bds = getClassroomDbScripts().map((bd) => ({
    id: `builtin-bd-${bd.fileName}`,
    title: formatSolutionTitle(bd.fileName),
    description: bd.fileName,
    content: bd.content,
    authorUid: 'system',
    authorName: 'SQLEditor Oficial',
    authorEmail: '',
    authorRole: 'admin' as UserRole,
    category: 'class_database' as SavedScriptCategory,
    classIds: [NORMAL_GLOBAL_CLASS_ID],
    visibleInNormal: true,
    visibleInClassroom: false,
    visibleInExam: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }));

  const sols = getAvailableSolutions().map((sol) => ({
    id: `builtin-sol-${sol.fileName}`,
    title: sol.displayName,
    description: sol.fileName,
    content: sol.content,
    authorUid: 'system',
    authorName: 'SQLEditor Oficial',
    authorEmail: '',
    authorRole: 'admin' as UserRole,
    category: 'solution' as SavedScriptCategory,
    classIds: [NORMAL_GLOBAL_CLASS_ID],
    visibleInNormal: true,
    visibleInClassroom: false,
    visibleInExam: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }));

  return [...bds, ...sols];
}

/**
 * Busca os materiais públicos do catálogo "Geral (Modo Normal)" no Firestore.
 * Se ainda não houver documentos semeados (ou em fallback offline), retorna os itens embutidos originais.
 */
export async function getNormalGlobalScripts(forceRefresh = false): Promise<SavedScriptItem[]> {
  if (
    !forceRefresh &&
    normalGlobalCache &&
    Date.now() - normalGlobalCache.cachedAtMs < NORMAL_GLOBAL_CACHE_TTL_MS
  ) {
    return normalGlobalCache.items;
  }
  try {
    const q = query(
      collection(db, 'savedScripts'),
      where('classIds', 'array-contains', NORMAL_GLOBAL_CLASS_ID)
    );
    const snap = await getDocs(q);
    trackFirestoreOp('read', Math.max(1, snap.size), 'normal_global');
    const scripts: SavedScriptItem[] = [];

    snap.forEach((d) => {
      const data = d.data() as Omit<SavedScriptItem, 'id'>;
      if (data.isTemporary || data.visibleInNormal === false) return;
      scripts.push({ id: d.id, ...data });
    });

    const sorted =
      scripts.length === 0
        ? getBuiltInNormalMaterials()
        : scripts.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
    normalGlobalCache = { items: sorted, cachedAtMs: Date.now() };
    return sorted;
  } catch (err) {
    console.warn('[ScriptService] Usando catálogo embutido do Modo Normal (fallback):', err);
    return getBuiltInNormalMaterials();
  }
}

/**
 * Garante que o catálogo "Geral (Modo Normal)" no Firestore contenha todos os materiais originais
 * (BDs embutidos + soluções + materiais já existentes com visibleInNormal === true) sem duplicar itens.
 */
export async function ensureNormalGlobalSeeded(adminUser: {
  uid: string;
  displayName: string;
  email: string;
}): Promise<SavedScriptItem[]> {
  const existingQ = query(
    collection(db, 'savedScripts'),
    where('classIds', 'array-contains', NORMAL_GLOBAL_CLASS_ID)
  );
  const existingSnap = await getDocs(existingQ);
  const existingList: SavedScriptItem[] = [];
  existingSnap.forEach((d) => {
    const data = d.data() as Omit<SavedScriptItem, 'id'>;
    if (!data.isTemporary) {
      existingList.push({ id: d.id, ...data });
    }
  });

  // Marca de controle local para não re-semear caso o administrador tenha excluído propositalmente tudo
  const seedFlagKey = 'sqleditor_normal_global_seeded_v1';
  let alreadyInitialized = false;
  try {
    alreadyInitialized = localStorage.getItem(seedFlagKey) === 'true';
  } catch (_) {}

  if (existingList.length === 0 && !alreadyInitialized) {
    const knownKeys = new Set<string>();

    // 1. Vincula materiais já existentes publicados com visibleInNormal === true
    try {
      const allSnap = await getDocs(collection(db, 'savedScripts'));
      for (const d of allSnap.docs) {
        const data = d.data() as Omit<SavedScriptItem, 'id'>;
        if (
          !data.isTemporary &&
          data.visibleInNormal &&
          ['class_database', 'example', 'exercise', 'solution'].includes(data.category)
        ) {
          const nextClassIds = Array.from(new Set([...(data.classIds || []), NORMAL_GLOBAL_CLASS_ID]));
          await updateScript(d.id, { classIds: nextClassIds, visibleInNormal: true });
          const updatedItem: SavedScriptItem = { id: d.id, ...data, classIds: nextClassIds };
          existingList.push(updatedItem);
          knownKeys.add(`${data.category}:${(data.description || data.title).toLowerCase()}`);
          knownKeys.add(`${data.category}:${data.title.toLowerCase()}`);
        }
      }
    } catch (err) {
      console.warn('[ensureNormalGlobalSeeded] Aviso ao vincular materiais existentes:', err);
    }

    // 2. Insere os BDs e Soluções embutidos que ainda não constam no Firestore
    const builtins = getBuiltInNormalMaterials();
    for (const item of builtins) {
      const keyByFile = `${item.category}:${(item.description || '').toLowerCase()}`;
      const keyByTitle = `${item.category}:${item.title.toLowerCase()}`;
      if (knownKeys.has(keyByFile) || knownKeys.has(keyByTitle)) continue;

      const created = await saveScript({
        title: item.title,
        description: item.description,
        content: item.content,
        authorUid: adminUser.uid,
        authorName: adminUser.displayName || 'Administrador',
        authorEmail: adminUser.email || '',
        authorRole: 'admin',
        category: item.category,
        classIds: [NORMAL_GLOBAL_CLASS_ID],
        visibleInNormal: true,
        visibleInClassroom: false,
        visibleInExam: false,
      });
      existingList.push(created);
    }

    try {
      localStorage.setItem(seedFlagKey, 'true');
    } catch (_) {}
  }

  return existingList.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
}

/**
 * Restaura materiais embutidos que eventualmente tenham sido removidos do catálogo Geral (Modo Normal),
 * sem duplicar nenhum item já presente.
 */
export async function restoreMissingBuiltInNormalMaterials(adminUser: {
  uid: string;
  displayName: string;
  email: string;
}): Promise<number> {
  const existingQ = query(
    collection(db, 'savedScripts'),
    where('classIds', 'array-contains', NORMAL_GLOBAL_CLASS_ID)
  );
  const snap = await getDocs(existingQ);
  const known = new Set<string>();
  snap.forEach((d) => {
    const data = d.data() as Omit<SavedScriptItem, 'id'>;
    known.add(`${data.category}:${(data.description || data.title).toLowerCase()}`);
    known.add(`${data.category}:${data.title.toLowerCase()}`);
  });

  let restored = 0;
  for (const item of getBuiltInNormalMaterials()) {
    const keyByFile = `${item.category}:${(item.description || '').toLowerCase()}`;
    const keyByTitle = `${item.category}:${item.title.toLowerCase()}`;
    if (known.has(keyByFile) || known.has(keyByTitle)) continue;

    await saveScript({
      title: item.title,
      description: item.description,
      content: item.content,
      authorUid: adminUser.uid,
      authorName: adminUser.displayName || 'Administrador',
      authorEmail: adminUser.email || '',
      authorRole: 'admin',
      category: item.category,
      classIds: [NORMAL_GLOBAL_CLASS_ID],
      visibleInNormal: true,
      visibleInClassroom: false,
      visibleInExam: false,
    });
    restored++;
  }
  return restored;
}

/**
 * Copia materiais selecionados do Modo Normal como cópias independentes para dentro de uma turma.
 */
export async function copyNormalMaterialsToClass(params: {
  materials: SavedScriptItem[];
  classId: string;
  authorUid: string;
  authorName: string;
  authorEmail: string;
  authorRole: UserRole;
}): Promise<SavedScriptItem[]> {
  const copied: SavedScriptItem[] = [];
  for (const mat of params.materials) {
    const created = await saveScript({
      title: mat.title,
      description: mat.description,
      content: mat.content,
      authorUid: params.authorUid,
      authorName: params.authorName,
      authorEmail: params.authorEmail,
      authorRole: params.authorRole,
      category: mat.category,
      classIds: [params.classId],
      visibleInNormal: false,
      visibleInClassroom: true,
      visibleInExam: false,
      answerKeySql: mat.answerKeySql,
    });
    copied.push(created);
  }
  return copied;
}

/**
 * Exclui vários materiais em lote (writeBatch) no Firestore e retorna a quantidade removida.
 */
export async function deleteScriptsBatch(ids: string[]): Promise<number> {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  if (uniqueIds.length === 0) return 0;

  const chunkSize = 400;
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize);
    const batch = writeBatch(db);
    chunk.forEach((id) => batch.delete(doc(db, 'savedScripts', id)));
    await withFirestoreTimeout(batch.commit(), 12000, 'excluir materiais em lote');
  }
  trackFirestoreOp('delete', uniqueIds.length, 'scripts');
  invalidateScriptCaches();
  return uniqueIds.length;
}

/**
 * Escuta em tempo real (onSnapshot) todas as entregas de avaliação da turma,
 * compartilhando um único listener por turma e filtrando por categoria no servidor.
 */
export function subscribeToExamSubmissions(
  classId: string,
  callback: (submissions: SavedScriptItem[]) => void
): () => void {
  if (!classId) {
    callback([]);
    return () => {};
  }

  return examSubmissionsHub.subscribe(
    classId,
    (emit) => {
      let activeUnsub: (() => void) | null = null;
      let disposed = false;

      const handleSnap = (snap: any) => {
        trackFirestoreOp('read', Math.max(1, snap.docChanges().length || snap.size), 'exam_submissions');
        const submissions: SavedScriptItem[] = [];
        snap.forEach((d: any) => {
          const data = d.data() as Omit<SavedScriptItem, 'id'>;
          if (data.category === 'exam_submission' && !data.isTemporary) {
            submissions.push({ id: d.id, ...data });
          }
        });
        emit(
          submissions.sort((a, b) =>
            (b.submittedAt || b.createdAt || '').localeCompare(a.submittedAt || a.createdAt || '')
          )
        );
      };

      const startFallback = () => {
        if (disposed) return;
        const fallbackQ = query(
          collection(db, 'savedScripts'),
          where('classIds', 'array-contains', classId)
        );
        activeUnsub = onSnapshot(fallbackQ, handleSnap, (err) => {
          console.warn('[ScriptService] Erro no listener fallback de entregas:', err);
        });
      };

      const filteredQ = query(
        collection(db, 'savedScripts'),
        where('classIds', 'array-contains', classId),
        where('category', '==', 'exam_submission')
      );

      activeUnsub = onSnapshot(filteredQ, handleSnap, (err: any) => {
        if (err?.code === 'failed-precondition') {
          if (activeUnsub) activeUnsub();
          startFallback();
          return;
        }
        console.warn('[ScriptService] Erro no listener de entregas em tempo real:', err);
      });

      return () => {
        disposed = true;
        if (activeUnsub) activeUnsub();
      };
    },
    callback
  );
}

/**
 * Exclui apenas a correção/nota de uma entrega (mantendo o script SQL entregue pelo aluno 100% intacto).
 */
export async function clearExamSubmissionGrade(submissionId: string): Promise<void> {
  const now = new Date().toISOString();
  const scriptRef = doc(db, 'savedScripts', submissionId);
  await withFirestoreTimeout(
    updateDoc(scriptRef, {
      grade: null,
      teacherFeedback: null,
      gradedAt: null,
      gradedBy: null,
      gradePublished: null,
      autoGradeDetails: null,
      updatedAt: now,
    }),
    10000,
    'excluir correção da entrega'
  );
  trackFirestoreOp('write', 1, 'exam_grading');
  invalidateScriptCaches();
}

/**
 * Publica em lote notas que já foram corrigidas (ex.: rascunhos gerados no "Corrigir Todas").
 */
export async function publishExamGradesBatch(submissionIds: string[]): Promise<number> {
  const uniqueIds = Array.from(new Set(submissionIds.filter(Boolean)));
  if (uniqueIds.length === 0) return 0;

  const now = new Date().toISOString();
  const chunkSize = 400;
  let published = 0;

  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize);
    const batch = writeBatch(db);
    chunk.forEach((id) => {
      batch.update(doc(db, 'savedScripts', id), {
        gradePublished: true,
        updatedAt: now,
      });
    });
    await withFirestoreTimeout(batch.commit(), 12000, 'publicar notas em lote');
    published += chunk.length;
  }

  trackFirestoreOp('write', published, 'exam_grading');
  invalidateScriptCaches();
  return published;
}

/**
 * Insere manualmente uma entrega para um aluno na avaliação (preservando versionamento existente).
 */
export async function createManualExamSubmission(params: {
  studentUid: string;
  studentName: string;
  studentEmail: string;
  classId: string;
  examTitle: string;
  content: string;
  examSessionId?: string | null;
  examSessionLabel?: string | null;
  insertedByName: string;
  forcedSubmission?: boolean;
}): Promise<SavedScriptItem> {
  const now = new Date().toISOString();
  let previousSubmissionsCount = 0;

  try {
    const prevQ = query(
      collection(db, 'savedScripts'),
      where('authorUid', '==', params.studentUid),
      where('category', '==', 'exam_submission')
    );
    const snap = await withFirestoreTimeout(
      getDocs(prevQ),
      10000,
      'consultar entregas anteriores do aluno'
    );
    const classSubs: SavedScriptItem[] = [];
    snap.forEach((d) => {
      const data = d.data() as Omit<SavedScriptItem, 'id'>;
      const belongsToClass = (data.classIds || []).includes(params.classId);
      const belongsToSession = !params.examSessionId || data.examSessionId === params.examSessionId;
      if (belongsToClass && belongsToSession) {
        classSubs.push({ id: d.id, ...data });
      }
    });
    previousSubmissionsCount = classSubs.length;

    const batch = writeBatch(db);
    let pendingBatchUpdates = 0;
    classSubs.forEach((sub) => {
      if (sub.isLatestSubmission !== false) {
        batch.update(doc(db, 'savedScripts', sub.id), { isLatestSubmission: false });
        pendingBatchUpdates += 1;
      }
    });
    if (pendingBatchUpdates > 0) {
      await withFirestoreTimeout(
        batch.commit(),
        10000,
        'atualizar versão anterior na entrega manual'
      );
    }
  } catch (err) {
    console.warn('[createManualExamSubmission] Aviso ao consultar versões prévias:', err);
  }

  const nextVersion = previousSubmissionsCount + 1;
  const versionSuffix = nextVersion > 1 ? ` (Versão ${nextVersion})` : '';
  const safeStudentName = formatStudentDisplayName(params.studentName, params.studentEmail).slice(0, 100);
  const safeStudentEmail = (params.studentEmail || '').trim().slice(0, 150);
  const safeTitle = params.forcedSubmission
    ? `[Entrega Forçada] ${params.examTitle} - ${safeStudentName}${versionSuffix}`.slice(0, 250)
    : `[Entrega Manual] ${params.examTitle} - ${safeStudentName}${versionSuffix}`.slice(0, 250);
  const safeDescription = params.forcedSubmission
    ? `Entrega capturada automaticamente no encerramento do tempo em ${new Date().toLocaleString('pt-BR')} (Envio v${nextVersion})`.slice(0, 500)
    : `Entrega inserida manualmente pelo docente ${params.insertedByName} em ${new Date().toLocaleString('pt-BR')} (Envio v${nextVersion})`.slice(0, 500);

  const payload: Record<string, any> = {
    title: safeTitle,
    description: safeDescription,
    content: (params.content || '').slice(0, 1000000),
    authorUid: params.studentUid,
    authorName: safeStudentName,
    authorEmail: safeStudentEmail,
    authorRole: 'aluno' as UserRole,
    category: 'exam_submission' as SavedScriptCategory,
    classIds: [params.classId],
    examSessionId: params.examSessionId ? params.examSessionId.slice(0, 128) : null,
    examSessionLabel: params.examSessionLabel ? params.examSessionLabel.slice(0, 120) : null,
    submissionVersion: nextVersion,
    isLatestSubmission: true,
    submittedAt: now,
    forcedSubmission: Boolean(params.forcedSubmission),
    createdAt: now,
    updatedAt: now,
  };

  const docRef = await withFirestoreTimeout(
    addDoc(collection(db, 'savedScripts'), payload),
    15000,
    'inserir entrega manual'
  );
  trackFirestoreOp('write', 1, 'exam_submission');
  invalidateScriptCaches({ authorUid: params.studentUid });
  return {
    id: docRef.id,
    ...(payload as Omit<SavedScriptItem, 'id'>),
  };
}
