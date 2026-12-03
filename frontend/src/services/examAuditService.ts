import {
  collection,
  addDoc,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import { db } from './firebase';
import { withFirestoreTimeout } from './firestoreUtils';
import { trackFirestoreOp } from './firestoreTelemetryService';
import type { ExamAuditAction, ExamAuditLogItem } from '../types';

export const EXAM_AUDIT_ACTION_LABELS: Record<ExamAuditAction, string> = {
  EXAM_CREATED: 'Avaliação Iniciada',
  EXAM_ENDED: 'Avaliação Encerrada',
  EXAM_AUTO_ENDED: 'Avaliação Encerrada Automaticamente',
  EXAM_REOPENED_FOR_STUDENT: 'Avaliação Reaberta para Aluno',
  EXAM_RENAMED: 'Tag Renomeada',
  EXAM_DELETED: 'Avaliação Excluída',
  SUBMISSION_GRADED: 'Entrega Corrigida',
  SUBMISSION_GRADE_EDITED: 'Correção Editada',
  SUBMISSION_GRADE_DELETED: 'Correção Excluída',
  BATCH_GRADED: 'Correção em Lote',
  GRADES_PUBLISHED_BATCH: 'Notas Publicadas em Lote',
  SUBMISSION_MANUAL_CREATED: 'Entrega Inserida Manualmente',
  SUBMISSION_FORCED_TIMEOUT: 'Entrega Forçada (Tempo Esgotado)',
  SUBMISSION_DELETED: 'Entrega Excluída',
  BACKUP_EXPORTED: 'Backup Exportado',
  BACKUP_IMPORTED: 'Backup Reimportado',
  NAMES_STANDARDIZED: 'Nomes Padronizados',
};

/**
 * Registra log imutável de auditoria para operações envolvendo avaliações.
 * Nunca lança erro fatal para não bloquear o fluxo principal do docente.
 */
export async function logExamAuditEvent(params: {
  classId: string;
  action: ExamAuditAction;
  actorUid: string;
  actorName: string;
  actorEmail: string;
  details: string;
  examSessionId?: string | null;
  examSessionLabel?: string | null;
  studentUid?: string | null;
  studentName?: string | null;
  submissionId?: string | null;
}): Promise<void> {
  if (!params.classId || !params.actorUid) return;
  try {
    const payload = {
      classId: params.classId.slice(0, 128),
      action: params.action,
      actorUid: params.actorUid.slice(0, 128),
      actorName: (params.actorName || 'Docente').trim().slice(0, 120) || 'Docente',
      actorEmail: (params.actorEmail || '').trim().slice(0, 150),
      details: (params.details || params.action).trim().slice(0, 1500),
      timestamp: new Date().toISOString(),
      examSessionId: params.examSessionId ? params.examSessionId.slice(0, 128) : null,
      examSessionLabel: params.examSessionLabel ? params.examSessionLabel.slice(0, 150) : null,
      studentUid: params.studentUid ? params.studentUid.slice(0, 128) : null,
      studentName: params.studentName ? params.studentName.slice(0, 120) : null,
      submissionId: params.submissionId ? params.submissionId.slice(0, 128) : null,
    };
    await withFirestoreTimeout(
      addDoc(collection(db, 'exam_logs'), payload),
      8000,
      'registrar log da avaliação'
    );
    trackFirestoreOp('write', 1, 'exam_logs');
  } catch (err) {
    console.warn('[ExamAuditService] Aviso ao gravar log de avaliação:', err);
  }
}

/**
 * Escuta em tempo real todos os logs de operações com avaliações da turma selecionada.
 */
export function subscribeToClassExamLogs(
  classId: string,
  callback: (logs: ExamAuditLogItem[]) => void
): () => void {
  if (!classId) {
    callback([]);
    return () => {};
  }

  const q = query(collection(db, 'exam_logs'), where('classId', '==', classId));
  return onSnapshot(
    q,
    (snap) => {
      trackFirestoreOp('read', Math.max(1, snap.size), 'exam_logs');
      const list: ExamAuditLogItem[] = [];
      snap.forEach((d) => {
        list.push({ id: d.id, ...(d.data() as Omit<ExamAuditLogItem, 'id'>) });
      });
      callback(list.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || '')));
    },
    (err) => {
      console.warn('[ExamAuditService] Erro ao escutar logs de avaliações:', err);
    }
  );
}
