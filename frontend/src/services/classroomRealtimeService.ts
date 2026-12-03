import {
  collection,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  arrayUnion,
  serverTimestamp,
  type WriteBatch,
} from 'firebase/firestore';
import { db } from './firebase';
import { withFirestoreTimeout } from './firestoreUtils';
import { trackFirestoreOp } from './firestoreTelemetryService';
import { createSubscriptionHub } from '../utils/firestoreCache';
import {
  EXAM_ALERT_TYPE_LABELS,
  extractTimestampMs,
  computePresenceOnlineStatus,
  groupExamAlertsBySession,
  type ExamAlertSessionGroup,
} from '../utils/classroomHelpers';
export {
  EXAM_ALERT_TYPE_LABELS,
  extractTimestampMs,
  computePresenceOnlineStatus,
  groupExamAlertsBySession,
  type ExamAlertSessionGroup,
};
import { formatStudentDisplayName } from '../utils/studentNameFormatter';
import type {
  ClassPresenceItem,
  ClassMessageItem,
  ExamAlertItem,
  ExamAlertType,
  StudentLiveStateItem,
  StudentLiveTabSnapshot,
  UserRole,
} from '../types';

const PRESENCE_THROTTLE_MS = 150000;
const lastPresenceWriteByKey = new Map<string, { atMs: number; isOnline: boolean }>();

type RawPresenceEntry = {
  id: string;
  docData: ClassPresenceItem;
  rawLastSeenAt: unknown;
};

const presenceHub = createSubscriptionHub<{
  rawItems: RawPresenceEntry[];
  serverClockOffsetMs: number;
}>(5_000);
const messagesHub = createSubscriptionHub<ClassMessageItem[]>(5_000);
const examAlertsHub = createSubscriptionHub<ExamAlertItem[]>(5_000);

/**
 * Atualiza ou registra o status de presença online de um usuário na turma
 */
export async function updateClassPresence(params: {
  classId: string;
  uid: string;
  displayName: string;
  email: string;
  role: UserRole;
  photoURL?: string;
  isOnline: boolean;
  activeView?: string;
  force?: boolean;
}): Promise<void> {
  if (!params.classId || !params.uid) return;
  const docId = `${params.classId}_${params.uid}`;
  const nowMs = Date.now();
  const prevWrite = lastPresenceWriteByKey.get(docId);

  // Evita gravações redundantes em sequência quando o usuário já está marcado como online (a menos que force=true)
  if (
    !params.force &&
    params.isOnline === true &&
    prevWrite?.isOnline === true &&
    nowMs - prevWrite.atMs < PRESENCE_THROTTLE_MS
  ) {
    return;
  }

  lastPresenceWriteByKey.set(docId, { atMs: nowMs, isOnline: params.isOnline });
  const safeName = formatStudentDisplayName(params.displayName, params.email).slice(0, 100);
  try {
    await withFirestoreTimeout(
      setDoc(
        doc(db, 'class_presence', docId),
        {
          id: docId,
          classId: params.classId.slice(0, 128),
          uid: params.uid.slice(0, 128),
          displayName: safeName,
          email: (params.email || '').slice(0, 150),
          role: params.role || 'aluno',
          photoURL: (params.photoURL || '').slice(0, 1000),
          isOnline: params.isOnline,
          lastSeenAt: serverTimestamp(),
          clientUpdatedAtMs: nowMs,
          activeView: (params.activeView || 'workspace').slice(0, 100),
        },
        { merge: true }
      ),
      8000,
      'atualizar presença na turma'
    );
    trackFirestoreOp('write', 1, 'presence');
  } catch (err) {
    // Reverte controle de throttle em caso de falha para permitir nova tentativa
    if (prevWrite) {
      lastPresenceWriteByKey.set(docId, prevWrite);
    } else {
      lastPresenceWriteByKey.delete(docId);
    }
    console.warn('[ClassroomRealtime] Erro ao atualizar presença:', err);
  }
}

/**
 * Inscreve para ouvir a lista de presença em tempo real da turma (com multiplexação por turma).
 * Compensa eventuais diferenças de relógio entre máquinas do laboratório e o servidor Firestore.
 */
export function subscribeToClassPresence(
  classId: string,
  callback: (items: ClassPresenceItem[]) => void,
  currentUid?: string
): () => void {
  if (!classId) {
    callback([]);
    return () => {};
  }

  let latestRawItems: RawPresenceEntry[] = [];
  let serverClockOffsetMs = 0;

  const emitComputed = () => {
    const nowMs = Date.now();
    const items: ClassPresenceItem[] = latestRawItems.map(({ id, docData, rawLastSeenAt }) => {
      const computed = computePresenceOnlineStatus(
        docData,
        rawLastSeenAt,
        nowMs,
        serverClockOffsetMs,
        420000
      );
      return {
        ...docData,
        id,
        lastSeenAt: computed.lastSeenAtIso,
        isOnline: computed.isOnline,
      };
    });
    callback(items);
  };

  const unsubHub = presenceHub.subscribe(
    classId,
    (emit) => {
      const q = query(collection(db, 'class_presence'), where('classId', '==', classId));
      return onSnapshot(
        q,
        (snap) => {
          trackFirestoreOp('read', Math.max(1, snap.docChanges().length || snap.size), 'presence');
          const nextRaw: RawPresenceEntry[] = [];
          let offset = serverClockOffsetMs;
          snap.forEach((d) => {
            const data = d.data({ serverTimestamps: 'estimate' }) as ClassPresenceItem;
            // Calibra desvio entre relógio do servidor Firestore e relógio local do usuário
            if (
              currentUid &&
              data.uid === currentUid &&
              typeof data.clientUpdatedAtMs === 'number' &&
              Number.isFinite(data.clientUpdatedAtMs)
            ) {
              const srvMs = extractTimestampMs(data.lastSeenAt);
              if (srvMs !== null) {
                offset = data.clientUpdatedAtMs - srvMs;
              }
            }
            nextRaw.push({
              id: d.id,
              docData: data,
              rawLastSeenAt: data.lastSeenAt,
            });
          });
          emit({ rawItems: nextRaw, serverClockOffsetMs: offset });
        },
        (err) => {
          console.warn('[ClassroomRealtime] Erro ao escutar presença da turma:', err);
        }
      );
    },
    (payload) => {
      latestRawItems = payload.rawItems;
      serverClockOffsetMs = payload.serverClockOffsetMs;
      emitComputed();
    }
  );

  const refreshTimer = window.setInterval(emitComputed, 30000);

  return () => {
    window.clearInterval(refreshTimer);
    unsubHub();
  };
}

/**
 * Envia uma mensagem de texto ou um script SQL compartilhado na turma
 */
export async function sendClassMessage(params: {
  classId: string;
  senderUid: string;
  senderName: string;
  senderRole: UserRole;
  senderPhotoURL?: string;
  recipientUid: string | 'all';
  recipientName?: string;
  text: string;
  type: 'text' | 'script';
  scriptTitle?: string;
  scriptContent?: string;
}): Promise<ClassMessageItem> {
  const now = new Date().toISOString();
  const payload: Omit<ClassMessageItem, 'id'> = {
    classId: params.classId,
    senderUid: params.senderUid,
    senderName: params.senderName || 'Usuário',
    senderRole: params.senderRole || 'aluno',
    senderPhotoURL: params.senderPhotoURL || '',
    recipientUid: params.recipientUid || 'all',
    recipientName: params.recipientName || (params.recipientUid === 'all' ? 'Toda a Turma' : ''),
    text: params.text.trim(),
    type: params.type,
    createdAt: now,
    readBy: [params.senderUid],
  };

  if (params.scriptTitle) payload.scriptTitle = params.scriptTitle;
  if (params.scriptContent) payload.scriptContent = params.scriptContent;

  const docRef = await addDoc(collection(db, 'class_messages'), payload);
  trackFirestoreOp('write', 1, 'chat');
  return { id: docRef.id, ...payload };
}

/**
 * Escuta em tempo real as mensagens recentes trafegadas na turma com multiplexação entre telas
 * (limite de 150 mensagens recentes + fallback automático se o índice ainda estiver em criação).
 */
export function subscribeToClassMessages(
  classId: string,
  callback: (messages: ClassMessageItem[]) => void,
  options?: { includeArchived?: boolean }
): () => void {
  if (!classId) {
    callback([]);
    return () => {};
  }
  const includeArchived = Boolean(options?.includeArchived);

  return messagesHub.subscribe(
    classId,
    (emit) => {
      let activeUnsub: (() => void) | null = null;
      let disposed = false;

      const handleSnap = (snap: any) => {
        trackFirestoreOp('read', Math.max(1, snap.docChanges().length || snap.size), 'chat');
        const msgs: ClassMessageItem[] = [];
        snap.forEach((d: any) => {
          msgs.push({ id: d.id, ...(d.data() as Omit<ClassMessageItem, 'id'>) });
        });
        msgs.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
        emit(msgs);
      };

      const startFallback = () => {
        if (disposed) return;
        const fallbackQ = query(collection(db, 'class_messages'), where('classId', '==', classId));
        activeUnsub = onSnapshot(fallbackQ, handleSnap, (err) => {
          console.warn('[ClassroomRealtime] Erro ao escutar mensagens (fallback):', err);
        });
      };

      const boundedQ = query(
        collection(db, 'class_messages'),
        where('classId', '==', classId),
        orderBy('createdAt', 'desc'),
        limit(150)
      );

      activeUnsub = onSnapshot(boundedQ, handleSnap, (err: any) => {
        if (err?.code === 'failed-precondition') {
          if (activeUnsub) activeUnsub();
          startFallback();
          return;
        }
        console.warn('[ClassroomRealtime] Erro ao escutar mensagens da turma:', err);
      });

      return () => {
        disposed = true;
        if (activeUnsub) activeUnsub();
      };
    },
    (allMessages) => {
      callback(includeArchived ? allMessages : allMessages.filter((m) => !m.archived));
    }
  );
}

const MESSAGE_BATCH_CHUNK_SIZE = 450;

/**
 * Executa operações em lote (writeBatch) em blocos compatíveis com o limite de 500 ops do Firestore
 */
async function executeClassMessageBatch(
  messageIds: string[],
  applyOp: (batch: WriteBatch, ref: ReturnType<typeof doc>) => void
): Promise<number> {
  const uniqueIds = Array.from(new Set(messageIds.filter(Boolean)));
  if (uniqueIds.length === 0) return 0;

  for (let i = 0; i < uniqueIds.length; i += MESSAGE_BATCH_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + MESSAGE_BATCH_CHUNK_SIZE);
    const batch = writeBatch(db);
    chunk.forEach((id) => {
      applyOp(batch, doc(db, 'class_messages', id));
    });
    await batch.commit();
  }
  return uniqueIds.length;
}

/**
 * Exclui permanentemente uma única mensagem do chat da turma
 */
export async function deleteClassMessage(messageId: string): Promise<void> {
  if (!messageId) return;
  await deleteDoc(doc(db, 'class_messages', messageId));
}

/**
 * Exclui permanentemente várias mensagens do chat em lote
 */
export async function deleteClassMessagesBatch(messageIds: string[]): Promise<number> {
  return executeClassMessageBatch(messageIds, (batch, ref) => {
    batch.delete(ref);
  });
}

/**
 * Arquiva ou restaura várias mensagens do chat (soft-archive para histórico do professor)
 */
export async function archiveClassMessagesBatch(
  messageIds: string[],
  archivedByUid: string,
  archived = true
): Promise<number> {
  const nowIso = new Date().toISOString();
  return executeClassMessageBatch(messageIds, (batch, ref) => {
    if (archived) {
      batch.update(ref, {
        archived: true,
        archivedAt: nowIso,
        archivedBy: archivedByUid || null,
      });
    } else {
      batch.update(ref, {
        archived: false,
        archivedAt: null,
        archivedBy: null,
      });
    }
  });
}

/**
 * Formata uma lista de mensagens da turma em documento Markdown para download/arquivo local
 */
export function formatClassMessagesToMarkdown(
  className: string,
  classCode: string,
  messages: ClassMessageItem[],
  label: string
): string {
  const exportedAt = new Date().toLocaleString('pt-BR');
  const lines: string[] = [
    `# Histórico de Chat — ${className}${classCode ? ` [${classCode}]` : ''}`,
    ``,
    `- **Escopo:** ${label}`,
    `- **Exportado em:** ${exportedAt}`,
    `- **Total de mensagens:** ${messages.length}`,
    ``,
    `---`,
    ``,
  ];

  messages.forEach((msg, index) => {
    const dateLabel = msg.createdAt ? new Date(msg.createdAt).toLocaleString('pt-BR') : 'Sem data';
    const recipient = msg.recipientUid === 'all' ? 'Toda a Turma' : msg.recipientName || 'Privado';
    const statusTag = msg.archived ? ' [Arquivada]' : '';
    lines.push(`### ${index + 1}. ${msg.senderName} → ${recipient} (${dateLabel})${statusTag}`);
    if (msg.text) {
      lines.push(``);
      lines.push(msg.text);
    }
    if (msg.type === 'script' && (msg.scriptTitle || msg.scriptContent)) {
      lines.push(``);
      if (msg.scriptTitle) lines.push(`**Script compartilhado:** \`${msg.scriptTitle}\``);
      if (msg.scriptContent) {
        lines.push('```sql');
        lines.push(msg.scriptContent);
        lines.push('```');
      }
    }
    lines.push(``);
  });

  return lines.join('\n');
}

/**
 * Marca um conjunto de mensagens como lidas pelo usuário informado usando writeBatch
 */
export async function markClassMessagesAsRead(messageIds: string[], uid: string): Promise<void> {
  const uniqueIds = Array.from(new Set(messageIds.filter(Boolean)));
  if (!uid || uniqueIds.length === 0) return;
  for (let i = 0; i < uniqueIds.length; i += MESSAGE_BATCH_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + MESSAGE_BATCH_CHUNK_SIZE);
    try {
      const batch = writeBatch(db);
      chunk.forEach((id) => {
        batch.update(doc(db, 'class_messages', id), {
          readBy: arrayUnion(uid),
        });
      });
      await batch.commit();
      trackFirestoreOp('write', chunk.length, 'chat');
    } catch (_) {
      // Silencioso caso alguma mensagem já tenha sido excluída
    }
  }
}

/**
 * Registra uma ocorrência / alerta anti-trapaça durante o Modo Avaliação (com evidências)
 */
export async function reportExamAlert(params: {
  classId: string;
  studentUid: string;
  studentName: string;
  studentEmail: string;
  type: ExamAlertType;
  details: string;
  examSessionId?: string | null;
  examSessionLabel?: string | null;
  clipboardContent?: string | null;
  screenshotDataUrl?: string | null;
  screenshotSource?: 'screen_share' | 'dom_canvas' | null;
  examSqlSnapshot?: string | null;
  activeTabTitle?: string | null;
}): Promise<boolean> {
  if (!params.classId || !params.studentUid) return false;
  try {
    const payload: Record<string, any> = {
      classId: params.classId.slice(0, 128),
      studentUid: params.studentUid.slice(0, 128),
      studentName: (params.studentName || 'Aluno').slice(0, 100),
      studentEmail: (params.studentEmail || '').slice(0, 150),
      type: params.type,
      details: (params.details || '').slice(0, 1000),
      createdAt: new Date().toISOString(),
      acknowledged: false,
    };
    if (params.examSessionId) {
      payload.examSessionId = params.examSessionId.slice(0, 128);
    }
    if (params.examSessionLabel) {
      payload.examSessionLabel = params.examSessionLabel.slice(0, 120);
    }
    if (params.clipboardContent !== undefined && params.clipboardContent !== null) {
      payload.clipboardContent = String(params.clipboardContent).slice(0, 4800);
    }
    if (params.screenshotDataUrl) {
      payload.screenshotDataUrl = String(params.screenshotDataUrl).slice(0, 175000);
    }
    if (params.screenshotSource) {
      payload.screenshotSource = params.screenshotSource;
    }
    if (params.examSqlSnapshot !== undefined && params.examSqlSnapshot !== null) {
      payload.examSqlSnapshot = String(params.examSqlSnapshot).slice(0, 24000);
    }
    if (params.activeTabTitle) {
      payload.activeTabTitle = String(params.activeTabTitle).slice(0, 200);
    }
    await withFirestoreTimeout(
      addDoc(collection(db, 'exam_alerts'), payload),
      10000,
      'registrar alerta de avaliação'
    );
    trackFirestoreOp('write', 1, 'exam_alerts');
    return true;
  } catch (err) {
    console.warn('[ClassroomRealtime] Erro ao reportar alerta de avaliação:', err);
    return false;
  }
}

/**
 * Professor escuta alertas anti-trapaça recentes da turma em tempo real (multiplexado + limite de 200)
 */
export function subscribeToClassExamAlerts(
  classId: string,
  callback: (alerts: ExamAlertItem[]) => void
): () => void {
  if (!classId) {
    callback([]);
    return () => {};
  }

  return examAlertsHub.subscribe(
    classId,
    (emit) => {
      let activeUnsub: (() => void) | null = null;
      let disposed = false;

      const handleSnap = (snap: any) => {
        trackFirestoreOp('read', Math.max(1, snap.docChanges().length || snap.size), 'exam_alerts');
        const list: ExamAlertItem[] = [];
        snap.forEach((d: any) => {
          list.push({ id: d.id, ...(d.data() as Omit<ExamAlertItem, 'id'>) });
        });
        list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
        emit(list);
      };

      const startFallback = () => {
        if (disposed) return;
        const fallbackQ = query(collection(db, 'exam_alerts'), where('classId', '==', classId));
        activeUnsub = onSnapshot(fallbackQ, handleSnap, (err) => {
          console.warn('[ClassroomRealtime] Erro ao escutar alertas (fallback):', err);
        });
      };

      const boundedQ = query(
        collection(db, 'exam_alerts'),
        where('classId', '==', classId),
        orderBy('createdAt', 'desc'),
        limit(200)
      );

      activeUnsub = onSnapshot(boundedQ, handleSnap, (err: any) => {
        if (err?.code === 'failed-precondition') {
          if (activeUnsub) activeUnsub();
          startFallback();
          return;
        }
        console.warn('[ClassroomRealtime] Erro ao escutar alertas anti-trapaça:', err);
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
 * Marca um alerta anti-trapaça como ciente pelo professor
 */
export async function acknowledgeExamAlert(alertId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'exam_alerts', alertId), {
      acknowledged: true,
    });
  } catch (err) {
    console.warn('[ClassroomRealtime] Erro ao marcar alerta como ciente:', err);
  }
}

/**
 * Marca vários alertas anti-trapaça como cientes em lote
 */
export async function acknowledgeExamAlertsBatch(alertIds: string[]): Promise<number> {
  const uniqueIds = Array.from(new Set(alertIds.filter(Boolean)));
  if (uniqueIds.length === 0) return 0;

  for (let i = 0; i < uniqueIds.length; i += MESSAGE_BATCH_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + MESSAGE_BATCH_CHUNK_SIZE);
    const batch = writeBatch(db);
    chunk.forEach((id) => {
      batch.update(doc(db, 'exam_alerts', id), { acknowledged: true });
    });
    await batch.commit();
  }
  return uniqueIds.length;
}

/**
 * Exclui uma ocorrência individual de avaliação
 */
export async function deleteExamAlert(alertId: string): Promise<void> {
  if (!alertId) return;
  await deleteDoc(doc(db, 'exam_alerts', alertId));
}

/**
 * Exclui ocorrências de avaliação em lote (ex: por sessão ou turma)
 */
export async function deleteExamAlertsBatch(alertIds: string[]): Promise<number> {
  const uniqueIds = Array.from(new Set(alertIds.filter(Boolean)));
  if (uniqueIds.length === 0) return 0;

  for (let i = 0; i < uniqueIds.length; i += MESSAGE_BATCH_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + MESSAGE_BATCH_CHUNK_SIZE);
    const batch = writeBatch(db);
    chunk.forEach((id) => {
      batch.delete(doc(db, 'exam_alerts', id));
    });
    await batch.commit();
  }
  return uniqueIds.length;
}

/**
 * Sincroniza o estado ao vivo do workspace do aluno para espelhamento pelo professor
 */
export async function syncStudentLiveState(params: {
  classId: string;
  studentUid: string;
  studentName: string;
  studentEmail: string;
  activeTabTitle: string;
  activeTabContent: string;
  tabs: StudentLiveTabSnapshot[];
  activeDatabase: string;
  lastQueryStatus?: 'success' | 'error';
  lastQueryError?: string;
  lastQuerySummary?: string;
  violationCount?: number;
  examSessionId?: string | null;
  examStudentStatus?: 'in_progress' | 'submitted' | 'reopened' | null;
  examSubmittedAt?: string | null;
  answeredQuestions?: number | null;
  totalQuestions?: number | null;
}): Promise<void> {
  if (!params.classId || !params.studentUid) return;
  const docId = `${params.classId}_${params.studentUid}`;
  try {
    // Compacta snapshots para evitar gargalo de rede em turmas com 30+ alunos
    const safeTabs = params.tabs.slice(0, 6).map((t) => ({
      id: t.id,
      title: (t.title || 'Script').slice(0, 120),
      content: (t.content || '').slice(0, 8000),
    }));

    const safeStudentName = formatStudentDisplayName(params.studentName, params.studentEmail).slice(0, 100);
    const payload: Record<string, any> = {
      id: docId.slice(0, 260),
      classId: params.classId.slice(0, 128),
      studentUid: params.studentUid.slice(0, 128),
      studentName: safeStudentName,
      studentEmail: (params.studentEmail || '').slice(0, 150),
      activeTabTitle: (params.activeTabTitle || 'Script').slice(0, 120),
      activeTabContent: (params.activeTabContent || '').slice(0, 30000),
      tabs: safeTabs,
      activeDatabase: (params.activeDatabase || '').slice(0, 128),
      updatedAt: new Date().toISOString(),
    };

    if (params.lastQueryStatus !== undefined) payload.lastQueryStatus = params.lastQueryStatus;
    if (params.lastQueryError !== undefined) payload.lastQueryError = params.lastQueryError.slice(0, 1000);
    if (params.lastQuerySummary !== undefined) payload.lastQuerySummary = params.lastQuerySummary.slice(0, 1000);
    if (params.violationCount !== undefined) payload.violationCount = params.violationCount;
    if (params.examSessionId !== undefined) payload.examSessionId = params.examSessionId;
    if (params.examStudentStatus !== undefined) payload.examStudentStatus = params.examStudentStatus;
    if (params.examSubmittedAt !== undefined) payload.examSubmittedAt = params.examSubmittedAt;
    if (params.answeredQuestions !== undefined) payload.answeredQuestions = params.answeredQuestions;
    if (params.totalQuestions !== undefined) payload.totalQuestions = params.totalQuestions;

    await setDoc(doc(db, 'student_live_state', docId), payload, { merge: true });
    trackFirestoreOp('write', 1, 'live_state');
  } catch (err) {
    console.warn('[ClassroomRealtime] Erro ao sincronizar estado ao vivo do aluno:', err);
  }
}

/**
 * Permite ao professor reabrir uma avaliação em andamento para um aluno que já entregou.
 */
export async function reopenExamForStudent(params: {
  classId: string;
  studentUid: string;
  examSessionId: string;
  teacherUid: string;
}): Promise<void> {
  if (!params.classId || !params.studentUid || !params.examSessionId) return;
  const docId = `${params.classId}_${params.studentUid}`;
  const nowIso = new Date().toISOString();
  await setDoc(
    doc(db, 'student_live_state', docId),
    {
      id: docId,
      classId: params.classId.slice(0, 128),
      studentUid: params.studentUid.slice(0, 128),
      examSessionId: params.examSessionId.slice(0, 128),
      examStudentStatus: 'reopened',
      examReopenedAt: nowIso,
      examReopenedBy: params.teacherUid.slice(0, 128),
      isFrozen: false,
      frozenMessage: '',
      updatedAt: nowIso,
    },
    { merge: true }
  );
  trackFirestoreOp('write', 1, 'exam_reopen');
}

/**
 * Professor escuta em tempo real o espelhamento de tela/código de todos os alunos da turma
 */
export function subscribeToClassLiveStates(
  classId: string,
  callback: (states: StudentLiveStateItem[]) => void
): () => void {
  if (!classId) {
    callback([]);
    return () => {};
  }
  const q = query(collection(db, 'student_live_state'), where('classId', '==', classId));
  return onSnapshot(
    q,
    (snap) => {
      trackFirestoreOp('read', Math.max(1, snap.docChanges().length || snap.size), 'live_state');
      const list: StudentLiveStateItem[] = [];
      snap.forEach((d) => {
        list.push({ id: d.id, ...(d.data() as Omit<StudentLiveStateItem, 'id'>) });
      });
      callback(list);
    },
    (err) => {
      console.warn('[ClassroomRealtime] Erro ao escutar espelhamento ao vivo:', err);
    }
  );
}

/**
 * Aluno escuta o próprio estado ao vivo para receber congelamento/desbloqueio remoto do professor
 */
export function subscribeToOwnLiveState(
  classId: string,
  studentUid: string,
  callback: (state: StudentLiveStateItem | null) => void
): () => void {
  if (!classId || !studentUid) {
    callback(null);
    return () => {};
  }
  const docId = `${classId}_${studentUid}`;
  return onSnapshot(
    doc(db, 'student_live_state', docId),
    (snap) => {
      trackFirestoreOp('read', 1, 'live_state');
      if (snap.exists()) {
        callback({ id: snap.id, ...(snap.data() as Omit<StudentLiveStateItem, 'id'>) });
      } else {
        callback(null);
      }
    },
    (err) => {
      console.warn('[ClassroomRealtime] Erro ao escutar próprio estado ao vivo:', err);
    }
  );
}

/**
 * Permite ao professor congelar ou desbloquear o editor de um aluno remotamente
 */
export async function setStudentFrozenState(
  classId: string,
  studentUid: string,
  isFrozen: boolean,
  frozenMessage?: string
): Promise<void> {
  const docId = `${classId}_${studentUid}`;
  await setDoc(
    doc(db, 'student_live_state', docId),
    {
      id: docId,
      classId,
      studentUid,
      isFrozen,
      frozenMessage: isFrozen
        ? frozenMessage || 'Editor temporariamente congelado pelo professor para verificação.'
        : '',
      updatedAt: new Date().toISOString(),
    },
    { merge: true }
  );
}
