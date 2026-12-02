import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
} from 'firebase/firestore';
import { db } from './firebase';
import { withFirestoreTimeout } from './firestoreUtils';
import { logExamAuditEvent } from './examAuditService';
import { formatStudentDisplayName } from '../utils/studentNameFormatter';
import type { ExamBackupPackage, SavedScriptItem } from '../types';

/**
 * Baixa o pacote JSON completo da avaliação (sessão, prova/gabarito, BDs e todas as entregas).
 */
export function downloadExamBackupJson(pkg: ExamBackupPackage): string {
  const safeSlug = (pkg.session.label || 'avaliacao')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'avaliacao';
  const datePart = new Date().toISOString().slice(0, 10);
  const fileName = `BACKUP_AVALIACAO_${safeSlug}_${datePart}.json`;

  const blob = new Blob([JSON.stringify(pkg, null, 2)], {
    type: 'application/json;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  return fileName;
}

/**
 * Reimporta um backup de avaliação de forma 100% não-destrutiva:
 * nunca sobrescreve nem apaga entregas já existentes; restaura apenas sessões,
 * materiais (prova/gabarito/BDs) e entregas ausentes na turma de destino.
 */
export async function importExamBackupPackage(
  pkg: ExamBackupPackage,
  targetClassId: string,
  actor: { uid: string; name: string; email: string }
): Promise<{
  sessionRestored: boolean;
  effectiveSessionId: string;
  materialsRestored: number;
  submissionsRestored: number;
  submissionsSkippedExisting: number;
}> {
  const now = new Date().toISOString();

  // 1. Garante ou restaura o documento de exam_sessions sem sobrescrever outra turma
  let effectiveSessionId = pkg.session.id || `exam_${targetClassId}_${Date.now()}`;
  let sessionRestored = false;

  const existingSessRef = doc(db, 'exam_sessions', effectiveSessionId);
  const existingSessSnap = await withFirestoreTimeout(
    getDoc(existingSessRef),
    10000,
    'verificar sessão do backup'
  );

  if (existingSessSnap.exists()) {
    const existingData = existingSessSnap.data() as { classId?: string };
    if (existingData.classId !== targetClassId) {
      // Sessão pertence a outra turma: cria novo ID na turma atual preservando dados
      effectiveSessionId = `${effectiveSessionId}_imp_${Date.now().toString(36)}`;
      await withFirestoreTimeout(
        setDoc(doc(db, 'exam_sessions', effectiveSessionId), {
          ...pkg.session,
          id: effectiveSessionId,
          classId: targetClassId,
          status: 'ended',
          updatedAt: now,
        }),
        10000,
        'restaurar sessão da avaliação'
      );
      sessionRestored = true;
    }
  } else if (!pkg.session.id.startsWith('__')) {
    await withFirestoreTimeout(
      setDoc(existingSessRef, {
        ...pkg.session,
        id: effectiveSessionId,
        classId: targetClassId,
        status: 'ended',
        updatedAt: now,
      }),
      10000,
      'restaurar sessão da avaliação'
    );
    sessionRestored = true;
  }

  // 2. Mapeia scripts/entregas já presentes na turma para evitar qualquer sobrescrita
  const existingQ = query(
    collection(db, 'savedScripts'),
    where('classIds', 'array-contains', targetClassId)
  );
  const existingSnap = await withFirestoreTimeout(
    getDocs(existingQ),
    12000,
    'consultar registros existentes na turma'
  );
  const existingIds = new Set<string>();
  const existingSubmissionFingerprints = new Set<string>();

  existingSnap.forEach((d) => {
    existingIds.add(d.id);
    const data = d.data() as Partial<SavedScriptItem>;
    if (data.category === 'exam_submission') {
      existingSubmissionFingerprints.add(
        `${data.authorUid || ''}|${data.submittedAt || data.createdAt || ''}|${data.submissionVersion || 1}`
      );
    }
  });

  // 3. Restaura materiais da prova e BDs ausentes (preservando os existentes)
  let materialsRestored = 0;
  const allMaterials = [...(pkg.examMaterials || []), ...(pkg.databaseMaterials || [])];
  for (const mat of allMaterials) {
    if (!mat || !mat.title) continue;
    const matId = mat.id;
    const existsHere = matId && existingIds.has(matId);
    if (existsHere) continue;

    let targetMatRef = matId ? doc(db, 'savedScripts', matId) : doc(collection(db, 'savedScripts'));
    if (matId) {
      const checkGlobal = await getDoc(targetMatRef);
      if (checkGlobal.exists()) {
        // Se existe globalmente com outro classId, gera novo ID para não alterar outro registro
        targetMatRef = doc(collection(db, 'savedScripts'));
      }
    }

    const sanitizedMaterial = JSON.parse(
      JSON.stringify({
        ...mat,
        id: targetMatRef.id,
        classIds: Array.from(new Set([...(mat.classIds || []), targetClassId])).filter(
          (cid) => cid !== 'normal_global'
        ),
        createdAt: mat.createdAt || now,
        updatedAt: now,
      })
    );
    await withFirestoreTimeout(
      setDoc(targetMatRef, sanitizedMaterial),
      10000,
      'restaurar material da avaliação'
    );
    existingIds.add(targetMatRef.id);
    materialsRestored += 1;
  }

  // 4. Restaura entregas dos alunos (idempotente: jamais apaga ou sobrescreve entregas já existentes)
  let submissionsRestored = 0;
  let submissionsSkippedExisting = 0;

  for (const sub of pkg.submissions || []) {
    if (!sub) continue;
    const fp = `${sub.authorUid || ''}|${sub.submittedAt || sub.createdAt || ''}|${sub.submissionVersion || 1}`;
    if (existingIds.has(sub.id) || existingSubmissionFingerprints.has(fp)) {
      submissionsSkippedExisting += 1;
      continue;
    }

    let targetSubRef = sub.id ? doc(db, 'savedScripts', sub.id) : doc(collection(db, 'savedScripts'));
    if (sub.id) {
      const globalCheck = await getDoc(targetSubRef);
      if (globalCheck.exists()) {
        targetSubRef = doc(collection(db, 'savedScripts'));
      }
    }

    const cleanName = formatStudentDisplayName(sub.authorName, sub.authorEmail).slice(0, 100);
    const sanitizedSub = JSON.parse(
      JSON.stringify({
        ...sub,
        id: targetSubRef.id,
        authorName: cleanName,
        classIds: [targetClassId],
        examSessionId: effectiveSessionId,
        examSessionLabel: pkg.session.label,
        createdAt: sub.createdAt || now,
        updatedAt: sub.updatedAt || now,
      })
    );

    await withFirestoreTimeout(
      setDoc(targetSubRef, sanitizedSub),
      10000,
      'restaurar entrega do aluno'
    );
    existingIds.add(targetSubRef.id);
    existingSubmissionFingerprints.add(fp);
    submissionsRestored += 1;
  }

  await logExamAuditEvent({
    classId: targetClassId,
    action: 'BACKUP_IMPORTED',
    actorUid: actor.uid,
    actorName: actor.name,
    actorEmail: actor.email,
    examSessionId: effectiveSessionId,
    examSessionLabel: pkg.session.label,
    details: `Backup da avaliação "${pkg.session.label}" reimportado: ${submissionsRestored} entrega(s) restaurada(s), ${submissionsSkippedExisting} já existente(s) preservada(s), ${materialsRestored} material(is) restaurado(s).`,
  });

  return {
    sessionRestored,
    effectiveSessionId,
    materialsRestored,
    submissionsRestored,
    submissionsSkippedExisting,
  };
}
