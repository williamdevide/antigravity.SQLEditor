import {
  collection,
  doc,
  addDoc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  increment,
  writeBatch,
} from 'firebase/firestore';
import { db } from './firebase';
import { logSystemEvent } from './auditService';
import { withFirestoreTimeout } from './firestoreUtils';
import { trackFirestoreOp } from './firestoreTelemetryService';
import {
  formatStudentDisplayName,
  compareNamesPtBr,
  deriveNameFromEmail,
  isGenericStudentName,
} from '../utils/studentNameFormatter';
import { createTtlCache } from '../utils/firestoreCache';
import { invalidateScriptCaches } from './scriptService';
import type { ClassItem, ClassMemberItem, UserProfile, ClassroomMode, ExamSessionItem } from '../types';

const classesByTeacherCache = createTtlCache<ClassItem[]>(180_000); // 3 minutos
const allClassesCache = createTtlCache<ClassItem[]>(180_000); // 3 minutos
const classMembersCache = createTtlCache<ClassMemberItem[]>(180_000); // 3 minutos

/**
 * Invalida os caches em memória de turmas e membros após qualquer mutação.
 */
export function invalidateClassCaches(classId?: string): void {
  allClassesCache.clear();
  classesByTeacherCache.clear();
  if (classId) {
    classMembersCache.invalidate(classId);
  } else {
    classMembersCache.clear();
  }
}

/**
 * Gera um código de acesso de 6 caracteres único e legível para a turma
 * (exclui caracteres ambíguos como 0, O, 1, I)
 */
export function generateClassCode(): string {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let result = '';
  for (let i = 0; i < 6; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

/**
 * Cria uma nova turma / classe no Firestore
 */
export async function createClass(params: {
  name: string;
  course: string;
  description?: string;
  teacherId: string;
  teacherName: string;
  teacherEmail: string;
}): Promise<ClassItem> {
  const code = generateClassCode();
  const newClassPayload: Omit<ClassItem, 'id'> = {
    name: params.name.trim(),
    course: params.course.trim(),
    description: (params.description || '').trim(),
    code,
    teacherId: params.teacherId,
    teacherName: params.teacherName,
    teacherEmail: params.teacherEmail,
    createdAt: new Date().toISOString(),
    active: true,
    studentCount: 0,
  };

  const docRef = await addDoc(collection(db, 'classes'), newClassPayload);
  invalidateClassCaches();

  // Registra no log de auditoria de forma assíncrona e resiliente
  try {
    await logSystemEvent({
      type: 'CLASS_CREATED',
      authorUid: params.teacherId,
      authorName: params.teacherName,
      authorEmail: params.teacherEmail,
      details: `Turma criada: "${params.name}" (${params.course}) com código de acesso [${code}].`,
    });
  } catch (auditErr) {
    console.warn('[ClassService] Aviso ao registrar auditoria de turma criada:', auditErr);
  }

  return {
    id: docRef.id,
    ...newClassPayload,
  };
}

/**
 * Lista as turmas criadas por um determinado professor com cache TTL e deduplicação.
 */
export async function getClassesByTeacher(
  teacherId: string,
  options?: { forceRefresh?: boolean }
): Promise<ClassItem[]> {
  if (!teacherId) return [];
  return classesByTeacherCache.getOrFetch(
    teacherId,
    async () => {
      try {
        const q = query(
          collection(db, 'classes'),
          where('teacherId', '==', teacherId)
        );
        const snap = await getDocs(q);
        trackFirestoreOp('read', Math.max(1, snap.size), 'classes');
        const classes: ClassItem[] = [];
        snap.forEach((d) => {
          classes.push({ id: d.id, ...(d.data() as Omit<ClassItem, 'id'>) });
        });
        return classes.sort((a, b) => compareNamesPtBr(a.name, b.name));
      } catch (err) {
        console.warn('[ClassService] Erro ao listar turmas do professor:', err);
        return [];
      }
    },
    { forceRefresh: options?.forceRefresh }
  );
}

/**
 * Lista todas as turmas cadastradas na plataforma (Visão do Administrador) com cache TTL.
 */
export async function getAllClasses(options?: { forceRefresh?: boolean }): Promise<ClassItem[]> {
  return allClassesCache.getOrFetch(
    'all',
    async () => {
      try {
        const snap = await getDocs(collection(db, 'classes'));
        trackFirestoreOp('read', Math.max(1, snap.size), 'classes');
        const classes: ClassItem[] = [];
        snap.forEach((d) => {
          classes.push({ id: d.id, ...(d.data() as Omit<ClassItem, 'id'>) });
        });
        return classes.sort((a, b) => compareNamesPtBr(a.name, b.name));
      } catch (err) {
        console.warn('[ClassService] Erro ao listar todas as turmas:', err);
        return [];
      }
    },
    { forceRefresh: options?.forceRefresh }
  );
}

/**
 * Busca uma turma ativa pelo código de acesso de 6 caracteres
 */
export async function getClassByCode(code: string): Promise<ClassItem | null> {
  const cleanCode = code.trim().toUpperCase();
  if (!cleanCode) return null;

  try {
    const q = query(
      collection(db, 'classes'),
      where('code', '==', cleanCode),
      where('active', '==', true)
    );
    const snap = await getDocs(q);
    if (!snap.empty) {
      const first = snap.docs[0];
      return { id: first.id, ...(first.data() as Omit<ClassItem, 'id'>) };
    }
  } catch (err) {
    console.warn('[ClassService] Erro ao buscar turma por código:', err);
  }
  return null;
}

/**
 * O aluno solicita entrada em uma turma utilizando o código de acesso
 */
export async function requestJoinClass(params: {
  classItem: ClassItem;
  student: UserProfile;
}): Promise<void> {
  const memberDocId = `${params.classItem.id}_${params.student.uid}`;
  const nowIso = new Date().toISOString();
  const safeStudentName = (params.student.displayName || 'Aluno(a) SQLEditor').trim().slice(0, 100) || 'Aluno(a) SQLEditor';
  const safeStudentEmail = (params.student.email || '').trim().slice(0, 150);
  const safeReg = (params.student.registrationNumber || '').trim().slice(0, 50);

  // 1. Verifica se já existe vínculo em class_members (ex: já aprovado) antes de gravar solicitação
  const memberRef = doc(db, 'class_members', memberDocId);
  let targetClassStatus: 'pending' | 'approved' = 'pending';
  const existingMemberSnap = await getDoc(memberRef);

  if (existingMemberSnap.exists() && existingMemberSnap.data()?.status === 'approved') {
    targetClassStatus = 'approved';
  } else {
    const memberPayload: ClassMemberItem = {
      id: memberDocId,
      classId: params.classItem.id,
      classCode: params.classItem.code,
      className: params.classItem.name.slice(0, 100),
      studentUid: params.student.uid,
      studentName: safeStudentName,
      studentEmail: safeStudentEmail,
      studentRegistration: safeReg,
      status: 'pending',
      requestedAt: existingMemberSnap.exists()
        ? (existingMemberSnap.data()?.requestedAt || nowIso)
        : nowIso,
    };
    await setDoc(memberRef, memberPayload);
  }

  // 2. Garante que o documento do aluno exista em 'users/{uid}' (auto-cura caso o perfil inicial tenha ficado apenas em fallback)
  const userRef = doc(db, 'users', params.student.uid);
  const userSnap = await getDoc(userRef);

  if (userSnap.exists()) {
    await updateDoc(userRef, {
      classId: params.classItem.id,
      className: params.classItem.name.slice(0, 100),
      classCode: params.classItem.code,
      classStatus: targetClassStatus,
      turma: params.classItem.name.slice(0, 100),
      updatedAt: nowIso,
    });
  } else {
    await setDoc(userRef, {
      uid: params.student.uid,
      email: safeStudentEmail,
      displayName: safeStudentName,
      role: 'aluno',
      status: 'active',
      course: (params.student.course || 'Técnico em Desenvolvimento de Sistemas').slice(0, 100),
      turma: params.classItem.name.slice(0, 100),
      courseOrClass: params.classItem.course?.slice(0, 150) || params.classItem.name.slice(0, 150),
      registrationNumber: safeReg,
      phone: (params.student.phone || '').slice(0, 30),
      photoURL: (params.student.photoURL || '').slice(0, 1000),
      classId: params.classItem.id,
      className: params.classItem.name.slice(0, 100),
      classCode: params.classItem.code,
      classStatus: targetClassStatus,
      createdAt: params.student.createdAt || nowIso,
      updatedAt: nowIso,
      emailVerified: Boolean(params.student.emailVerified),
      providerId: (params.student.providerId || 'password').slice(0, 50),
    });
  }

  // 3. Auditoria (não deve bloquear a solicitação caso falhe)
  invalidateClassCaches(params.classItem.id);
  try {
    await logSystemEvent({
      type: 'CLASS_STUDENT_REQUESTED',
      authorUid: params.student.uid,
      authorName: safeStudentName,
      authorEmail: safeStudentEmail,
      targetUid: params.classItem.teacherId,
      targetName: params.classItem.name,
      details: `Aluno ${safeStudentName} solicitou entrada na turma "${params.classItem.name}" via código [${params.classItem.code}].`,
    });
  } catch (auditErr) {
    console.warn('[ClassService] Aviso ao auditar solicitação de entrada na turma:', auditErr);
  }
}

/**
 * Lista todos os alunos cadastrados na plataforma que ainda não estão vinculados a nenhuma turma
 */
export async function getAvailableStudents(): Promise<UserProfile[]> {
  try {
    const q = query(collection(db, 'users'), where('role', '==', 'aluno'));
    const snap = await getDocs(q);
    const available: UserProfile[] = [];
    snap.forEach((d) => {
      const data = { uid: d.id, ...(d.data() as Omit<UserProfile, 'uid'>) } as UserProfile;
      const isRejected = data.status === 'rejected';
      const hasNoClass =
        !data.classId ||
        data.classId.trim() === '' ||
        !data.classStatus ||
        data.classStatus === 'none';

      if (!isRejected && hasNoClass) {
        available.push(data);
      }
    });
    return available.sort((a, b) =>
      compareNamesPtBr(
        formatStudentDisplayName(a.displayName, a.email),
        formatStudentDisplayName(b.displayName, b.email)
      )
    );
  } catch (err) {
    console.warn('[ClassService] Erro ao listar alunos disponíveis:', err);
    return [];
  }
}

/**
 * O professor admite diretamente um aluno na turma a partir do seu objeto de perfil (UserProfile)
 */
export async function admitStudentByProfile(params: {
  classItem: ClassItem;
  student: UserProfile;
  teacher: UserProfile;
}): Promise<void> {
  const { student } = params;
  const memberDocId = `${params.classItem.id}_${student.uid}`;
  const now = new Date().toISOString();
  const formattedStudentName = formatStudentDisplayName(student.displayName, student.email);

  const memberPayload: ClassMemberItem = {
    id: memberDocId,
    classId: params.classItem.id,
    classCode: params.classItem.code,
    className: params.classItem.name,
    studentUid: student.uid,
    studentName: formattedStudentName,
    studentEmail: student.email,
    studentRegistration: student.registrationNumber || '',
    status: 'approved',
    requestedAt: now,
    approvedAt: now,
  };

  // 1. Grava membro aprovado
  await setDoc(doc(db, 'class_members', memberDocId), memberPayload);

  // 2. Atualiza o perfil do aluno
  await updateDoc(doc(db, 'users', student.uid), {
    classId: params.classItem.id,
    className: params.classItem.name,
    classCode: params.classItem.code,
    classStatus: 'approved',
    turma: params.classItem.name,
    updatedAt: now,
  });

  // 3. Incrementa contador da turma
  await updateDoc(doc(db, 'classes', params.classItem.id), {
    studentCount: increment(1),
  });
  invalidateClassCaches(params.classItem.id);

  // 4. Auditoria
  await logSystemEvent({
    type: 'CLASS_STUDENT_APPROVED',
    authorUid: params.teacher.uid,
    authorName: params.teacher.displayName,
    authorEmail: params.teacher.email,
    targetUid: student.uid,
    targetName: formattedStudentName,
    targetEmail: student.email,
    details: `Professor(a) ${params.teacher.displayName} inseriu diretamente o aluno ${formattedStudentName} na turma "${params.classItem.name}".`,
  });
}

/**
 * O professor admite diretamente um aluno na turma pelo endereço de e-mail
 */
export async function admitStudentByEmail(params: {
  classItem: ClassItem;
  studentEmail: string;
  teacher: UserProfile;
}): Promise<void> {
  const cleanEmail = params.studentEmail.trim().toLowerCase();

  const usersRef = collection(db, 'users');
  const q = query(usersRef, where('email', '==', cleanEmail));
  const snap = await getDocs(q);

  if (snap.empty) {
    throw new Error(`Nenhum aluno cadastrado no SQLEditor com o e-mail "${cleanEmail}". Peça ao aluno para criar a conta primeiro.`);
  }

  const studentDoc = snap.docs[0];
  const student = { uid: studentDoc.id, ...(studentDoc.data() as Omit<UserProfile, 'uid'>) } as UserProfile;

  await admitStudentByProfile({
    classItem: params.classItem,
    student,
    teacher: params.teacher,
  });
}

/**
 * O professor aprova a solicitação pendente de um aluno que entrou pelo código da turma
 */
export async function approveStudentRequest(params: {
  memberId: string;
  classItem: ClassItem;
  studentUid: string;
  studentName: string;
  studentEmail: string;
  teacher: UserProfile;
}): Promise<void> {
  const now = new Date().toISOString();

  // 1. Atualiza status do membro
  await updateDoc(doc(db, 'class_members', params.memberId), {
    status: 'approved',
    approvedAt: now,
  });

  // 2. Atualiza perfil do aluno
  await updateDoc(doc(db, 'users', params.studentUid), {
    classStatus: 'approved',
    updatedAt: now,
  });

  // 3. Incrementa contador da turma
  await updateDoc(doc(db, 'classes', params.classItem.id), {
    studentCount: increment(1),
  });
  invalidateClassCaches(params.classItem.id);

  // 4. Auditoria
  await logSystemEvent({
    type: 'CLASS_STUDENT_APPROVED',
    authorUid: params.teacher.uid,
    authorName: params.teacher.displayName,
    authorEmail: params.teacher.email,
    targetUid: params.studentUid,
    targetName: params.studentName,
    targetEmail: params.studentEmail,
    details: `Professor(a) ${params.teacher.displayName} aprovou a solicitação de ${params.studentName} na turma "${params.classItem.name}".`,
  });
}

/**
 * O professor remove um aluno de uma turma (o aluno NÃO é excluído da plataforma)
 */
export async function removeStudentFromClass(params: {
  memberId: string;
  classItem: ClassItem;
  studentUid: string;
  studentName: string;
  studentEmail: string;
  teacher: UserProfile;
}): Promise<void> {
  // 1. Remove documento de vínculo
  await deleteDoc(doc(db, 'class_members', params.memberId));

  // 2. Reseta campos de turma no perfil do aluno (permanece ativo na plataforma)
  try {
    await updateDoc(doc(db, 'users', params.studentUid), {
      classId: '',
      className: '',
      classCode: '',
      classStatus: 'none',
      turma: '',
      updatedAt: new Date().toISOString(),
    });
  } catch (e) {
    console.warn('[ClassService] Aviso ao resetar perfil do aluno:', e);
  }

  // 3. Decrementa contador se for maior que zero
  try {
    await updateDoc(doc(db, 'classes', params.classItem.id), {
      studentCount: increment(-1),
    });
  } catch (e) {
    console.warn('[ClassService] Aviso ao decrementar turma:', e);
  }

  // 4. Auditoria
  invalidateClassCaches(params.classItem.id);
  await logSystemEvent({
    type: 'CLASS_STUDENT_REMOVED',
    authorUid: params.teacher.uid,
    authorName: params.teacher.displayName,
    authorEmail: params.teacher.email,
    targetUid: params.studentUid,
    targetName: params.studentName,
    targetEmail: params.studentEmail,
    details: `Professor(a) ${params.teacher.displayName} removeu o aluno ${params.studentName} da turma "${params.classItem.name}". O aluno permanece ativo na plataforma.`,
  });
}

/**
 * Atualiza os dados de uma turma existente (nome, curso, descrição, status ativo)
 */
export async function updateClass(params: {
  classId: string;
  name: string;
  course: string;
  description?: string;
  active?: boolean;
  teacher: UserProfile;
}): Promise<void> {
  const cleanName = params.name.trim();
  const cleanCourse = params.course.trim();
  const cleanDescription = (params.description || '').trim();
  const active = params.active !== undefined ? params.active : true;

  if (!cleanName) {
    throw new Error('O nome da turma não pode ficar em branco.');
  }
  if (!cleanCourse) {
    throw new Error('O curso da turma não pode ficar em branco.');
  }

  // 1. Atualiza documento da turma no Firestore
  await updateDoc(doc(db, 'classes', params.classId), {
    name: cleanName,
    course: cleanCourse,
    description: cleanDescription,
    active,
  });
  invalidateClassCaches(params.classId);

  // 2. Auditoria
  try {
    await logSystemEvent({
      type: 'CLASS_UPDATED',
      authorUid: params.teacher.uid,
      authorName: params.teacher.displayName,
      authorEmail: params.teacher.email,
      targetUid: params.classId,
      targetName: cleanName,
      details: `Professor(a) ${params.teacher.displayName} atualizou os dados da turma "${cleanName}" (${cleanCourse}).`,
    });
  } catch (auditErr) {
    console.warn('[ClassService] Aviso ao registrar auditoria de turma atualizada:', auditErr);
  }
}

/**
 * Exclui uma turma permanentemente do Firestore.
 * Conforme diretrizes acadêmicas SENAI:
 * - Todos os vínculos em class_members são removidos.
 * - Os perfis dos alunos vinculados têm os campos de turma resetados (classId, className, classCode, classStatus, turma).
 * - Os alunos NUNCA são excluídos da plataforma (apenas o Administrador pode excluir usuários).
 * - O documento da turma é excluído ao final.
 */
export async function deleteClass(params: {
  classItem: ClassItem;
  teacher: UserProfile;
}): Promise<void> {
  // 1. Busca todos os membros vinculados à turma
  const members = await getClassMembers(params.classItem.id);

  // 2. Para cada aluno, reseta os campos no perfil de usuário e remove o vínculo em class_members
  // IMPORTANTE: isso é feito ANTES de excluir a turma para que as regras do Firestore (isTeacherOfUserClass / isClassTeacher) continuem válidas
  for (const member of members) {
    try {
      await updateDoc(doc(db, 'users', member.studentUid), {
        classId: '',
        className: '',
        classCode: '',
        classStatus: 'none',
        turma: '',
        updatedAt: new Date().toISOString(),
      });
    } catch (userErr) {
      console.warn(`[ClassService] Aviso ao desvincular aluno ${member.studentUid} do perfil:`, userErr);
    }

    try {
      await deleteDoc(doc(db, 'class_members', member.id));
    } catch (memberErr) {
      console.warn(`[ClassService] Aviso ao remover documento do membro ${member.id}:`, memberErr);
    }
  }

  // 3. Exclui o documento da turma
  await deleteDoc(doc(db, 'classes', params.classItem.id));
  invalidateClassCaches(params.classItem.id);

  // 4. Registra no log de auditoria
  try {
    await logSystemEvent({
      type: 'CLASS_DELETED',
      authorUid: params.teacher.uid,
      authorName: params.teacher.displayName,
      authorEmail: params.teacher.email,
      targetUid: params.classItem.id,
      targetName: params.classItem.name,
      details: `Turma "${params.classItem.name}" [${params.classItem.code}] excluída por ${params.teacher.displayName}. ${members.length} aluno(s) desvinculados com sucesso e mantidos na plataforma.`,
    });
  } catch (auditErr) {
    console.warn('[ClassService] Aviso ao registrar auditoria de turma excluída:', auditErr);
  }
}

/**
 * Retorna todos os membros (aprovados e pendentes) de uma turma com cache TTL e deduplicação.
 */
export async function getClassMembers(
  classId: string,
  options?: { forceRefresh?: boolean }
): Promise<ClassMemberItem[]> {
  if (!classId) return [];
  return classMembersCache.getOrFetch(
    classId,
    async () => {
      try {
        const q = query(
          collection(db, 'class_members'),
          where('classId', '==', classId)
        );
        const snap = await getDocs(q);
        trackFirestoreOp('read', Math.max(1, snap.size), 'class_members');
        const members: ClassMemberItem[] = [];
        snap.forEach((d) => {
          const raw = d.data() as Omit<ClassMemberItem, 'id'>;
          members.push({
            id: d.id,
            ...raw,
            studentName: formatStudentDisplayName(raw.studentName, raw.studentEmail),
          });
        });
        return members.sort((a, b) => compareNamesPtBr(a.studentName, b.studentName));
      } catch (err) {
        console.warn('[ClassService] Erro ao buscar membros da turma:', err);
        return [];
      }
    },
    { forceRefresh: options?.forceRefresh }
  );
}

export interface ExamSessionMetadata {
  activeExamSessionId: string | null;
  activeExamSessionLabel: string | null;
  activeExamStartedAt: string | null;
  activeExamDurationMinutes?: number | null;
  activeExamTimeoutPolicy?: 'extra_time' | 'auto_close' | null;
  activeExamRequireScreenCapture?: boolean | null;
  activeExamTotalQuestions?: number | null;
  activeExamMaxScore?: number | null;
  activeExamEndedAt?: string | null;
  lastEndedExamSessionId?: string | null;
  examAutoOpenScriptIds: string[];
}

/**
 * Gera metadados padrão de sessão de avaliação com data/hora local
 */
export function buildDefaultExamSessionLabel(date = new Date()): string {
  const formatted = date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `Avaliação ${formatted}`;
}

/**
 * Atualiza o modo de operação de uma turma específica ('normal' | 'classroom' | 'exam').
 * Ao iniciar o modo avaliação, cria um novo activeExamSessionId e grava os scripts auto-abertos.
 * Ao encerrar o modo avaliação, limpa os ponteiros ativos mantendo as ocorrências encapsuladas no histórico.
 */
export async function updateClassMode(
  classId: string,
  mode: ClassroomMode,
  teacher: UserProfile,
  options?: {
    examSessionLabel?: string;
    examAutoOpenScriptIds?: string[];
    examDurationMinutes?: number | null;
    examTimeoutPolicy?: 'extra_time' | 'auto_close';
    examRequireScreenCapture?: boolean;
    examTotalQuestions?: number | null;
    examMaxScore?: number | null;
    previousExamSessionId?: string | null;
  }
): Promise<ExamSessionMetadata> {
  const classRef = doc(db, 'classes', classId);
  const nowIso = new Date().toISOString();
  const cleanAutoOpenIds = Array.from(
    new Set((options?.examAutoOpenScriptIds || []).filter((id) => typeof id === 'string' && id.trim()))
  ).slice(0, 50);

  const durationMin =
    typeof options?.examDurationMinutes === 'number' && options.examDurationMinutes > 0
      ? Math.round(options.examDurationMinutes)
      : null;

  const timeoutPolicy: 'extra_time' | 'auto_close' =
    options?.examTimeoutPolicy === 'auto_close' ? 'auto_close' : 'extra_time';
  const requireScreenCapture = Boolean(options?.examRequireScreenCapture);
  const totalQuestions =
    typeof options?.examTotalQuestions === 'number' && options.examTotalQuestions > 0
      ? Math.round(options.examTotalQuestions)
      : null;
  const maxScore =
    typeof options?.examMaxScore === 'number' && Number.isFinite(options.examMaxScore) && options.examMaxScore > 0
      ? Math.min(10000, Math.max(1, Math.round(options.examMaxScore * 100) / 100))
      : 100;

  const sessionMeta: ExamSessionMetadata =
    mode === 'exam'
      ? {
          activeExamSessionId: `exam_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          activeExamSessionLabel: (options?.examSessionLabel?.trim() || buildDefaultExamSessionLabel()).slice(0, 120),
          activeExamStartedAt: nowIso,
          activeExamDurationMinutes: durationMin,
          activeExamTimeoutPolicy: timeoutPolicy,
          activeExamRequireScreenCapture: requireScreenCapture,
          activeExamTotalQuestions: totalQuestions,
          activeExamMaxScore: maxScore,
          activeExamEndedAt: null,
          examAutoOpenScriptIds: cleanAutoOpenIds,
        }
      : {
          activeExamSessionId: null,
          activeExamSessionLabel: null,
          activeExamStartedAt: null,
          activeExamDurationMinutes: null,
          activeExamTimeoutPolicy: null,
          activeExamRequireScreenCapture: false,
          activeExamTotalQuestions: null,
          activeExamMaxScore: null,
          activeExamEndedAt: nowIso,
          lastEndedExamSessionId: options?.previousExamSessionId || null,
          examAutoOpenScriptIds: [],
        };

  const updatePayload: Record<string, any> = {
    classroomMode: mode,
    activeExamSessionId: sessionMeta.activeExamSessionId,
    activeExamSessionLabel: sessionMeta.activeExamSessionLabel,
    activeExamStartedAt: sessionMeta.activeExamStartedAt,
    activeExamDurationMinutes: sessionMeta.activeExamDurationMinutes,
    activeExamTimeoutPolicy: sessionMeta.activeExamTimeoutPolicy ?? null,
    activeExamRequireScreenCapture: sessionMeta.activeExamRequireScreenCapture ?? false,
    activeExamTotalQuestions: sessionMeta.activeExamTotalQuestions ?? null,
    activeExamMaxScore: sessionMeta.activeExamMaxScore ?? null,
    examAutoOpenScriptIds: sessionMeta.examAutoOpenScriptIds,
    updatedAt: nowIso,
  };

  if (mode !== 'exam') {
    updatePayload.activeExamEndedAt = sessionMeta.activeExamEndedAt;
    if (sessionMeta.lastEndedExamSessionId) {
      updatePayload.lastEndedExamSessionId = sessionMeta.lastEndedExamSessionId;
    }
  }

  await withFirestoreTimeout(
    updateDoc(classRef, updatePayload),
    12000,
    'alterar o modo da turma'
  );
  trackFirestoreOp('write', 1, 'classes');
  invalidateClassCaches(classId);

  // Persiste ou encerra o processo de avaliação na coleção 'exam_sessions'
  if (mode === 'exam' && sessionMeta.activeExamSessionId) {
    try {
      const sessionDoc: Omit<ExamSessionItem, 'id'> & { id: string } = {
        id: sessionMeta.activeExamSessionId,
        classId,
        label: sessionMeta.activeExamSessionLabel || buildDefaultExamSessionLabel(),
        status: 'active',
        startedAt: nowIso,
        endedAt: null,
        durationMinutes: durationMin,
        timeoutPolicy,
        requireScreenCapture,
        totalQuestions,
        maxScore,
        autoOpenScriptIds: cleanAutoOpenIds,
        createdBy: teacher.uid,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await setDoc(doc(db, 'exam_sessions', sessionMeta.activeExamSessionId), sessionDoc);
      trackFirestoreOp('write', 1, 'exam_sessions');
    } catch (sessionErr) {
      console.warn('[ClassService] Aviso ao gravar registro em exam_sessions:', sessionErr);
    }
  } else if (mode !== 'exam' && options?.previousExamSessionId) {
    try {
      await updateDoc(doc(db, 'exam_sessions', options.previousExamSessionId), {
        status: 'ended',
        endedAt: nowIso,
        updatedAt: nowIso,
      });
      trackFirestoreOp('write', 1, 'exam_sessions');
    } catch (sessionErr) {
      console.warn('[ClassService] Aviso ao encerrar exam_session (pode ser sessão legada):', sessionErr);
    }
  }

  const modeLabels: Record<ClassroomMode, string> = {
    normal: 'Modo Normal (Padrão)',
    classroom: 'Modo Sala de Aula',
    exam: sessionMeta.activeExamSessionLabel
      ? `Modo Avaliação (${sessionMeta.activeExamSessionLabel})`
      : 'Modo Avaliação',
  };

  try {
    await logSystemEvent({
      type: 'CLASS_UPDATED',
      authorUid: teacher.uid,
      authorName: teacher.displayName,
      authorEmail: teacher.email,
      targetUid: classId,
      details: `Modo da turma alterado para: ${modeLabels[mode]}.`,
    });
  } catch (auditErr) {
    console.warn('[ClassService] Aviso ao registrar auditoria de modo de turma:', auditErr);
  }

  return sessionMeta;
}

/**
 * Atualiza exclusivamente o tempo limite e/ou comportamento ao final do prazo de uma avaliação
 * em andamento sem alterar modo, ID da sessão, horário de início ou scripts configurados.
 */
export async function updateActiveExamRuntimeSettings(
  classId: string,
  examSessionId: string | null | undefined,
  settings: {
    durationMinutes: number | null;
    timeoutPolicy: 'extra_time' | 'auto_close';
  },
  teacher?: UserProfile
): Promise<{
  activeExamDurationMinutes: number | null;
  activeExamTimeoutPolicy: 'extra_time' | 'auto_close';
}> {
  const nowIso = new Date().toISOString();
  const cleanDuration =
    typeof settings.durationMinutes === 'number' && settings.durationMinutes > 0
      ? Math.round(settings.durationMinutes)
      : null;
  const cleanPolicy: 'extra_time' | 'auto_close' =
    settings.timeoutPolicy === 'auto_close' ? 'auto_close' : 'extra_time';

  await withFirestoreTimeout(
    updateDoc(doc(db, 'classes', classId), {
      activeExamDurationMinutes: cleanDuration,
      activeExamTimeoutPolicy: cleanPolicy,
      updatedAt: nowIso,
    }),
    10000,
    'atualizar tempo e política de prazo da avaliação'
  );
  trackFirestoreOp('write', 1, 'classes');

  if (examSessionId) {
    try {
      await updateDoc(doc(db, 'exam_sessions', examSessionId), {
        durationMinutes: cleanDuration,
        timeoutPolicy: cleanPolicy,
        updatedAt: nowIso,
      });
      trackFirestoreOp('write', 1, 'exam_sessions');
    } catch (err) {
      console.warn('[ClassService] Aviso ao atualizar tempo na exam_session:', err);
    }
  }

  if (teacher) {
    try {
      await logSystemEvent({
        type: 'CLASS_UPDATED',
        authorUid: teacher.uid,
        authorName: teacher.displayName,
        authorEmail: teacher.email,
        targetUid: classId,
        details: `Tempo/prazo da avaliação em andamento ajustado: ${cleanDuration ? `${cleanDuration} min` : 'tempo livre'} • ${cleanPolicy === 'auto_close' ? 'Encerramento automático' : 'Tempo extra manual'}.`,
      });
    } catch {}
  }

  return {
    activeExamDurationMinutes: cleanDuration,
    activeExamTimeoutPolicy: cleanPolicy,
  };
}

/**
 * Atualiza o modo de todas as turmas de um professor em lote
 */
export async function updateAllTeacherClassesMode(
  teacherId: string,
  mode: ClassroomMode,
  teacher: UserProfile,
  options?: {
    examSessionLabel?: string;
    examAutoOpenScriptIds?: string[];
    examDurationMinutes?: number | null;
    examTimeoutPolicy?: 'extra_time' | 'auto_close';
    examRequireScreenCapture?: boolean;
    examTotalQuestions?: number | null;
    examMaxScore?: number | null;
    previousExamSessionId?: string | null;
  }
): Promise<Record<string, ExamSessionMetadata>> {
  const classes = await getClassesByTeacher(teacherId);
  const results: Record<string, ExamSessionMetadata> = {};
  for (const c of classes) {
    results[c.id] = await updateClassMode(c.id, mode, teacher, {
      ...options,
      previousExamSessionId: c.activeExamSessionId || options?.previousExamSessionId,
    });
  }
  return results;
}

/**
 * Listener em tempo real (onSnapshot) para uma turma
 * Permite que a interface do aluno reaja instantaneamente à ativação do modo sala de aula ou avaliação
 */
export function subscribeToClass(
  classId: string,
  callback: (classItem: ClassItem | null) => void
): () => void {
  if (!classId) {
    callback(null);
    return () => {};
  }
  const classRef = doc(db, 'classes', classId);
  return onSnapshot(
    classRef,
    (snap) => {
      trackFirestoreOp('read', 1, 'classes');
      if (snap.exists()) {
        callback({ id: snap.id, ...(snap.data() as Omit<ClassItem, 'id'>) });
      } else {
        callback(null);
      }
    },
    (err) => {
      console.warn('[ClassService] Aviso ao escutar turma em tempo real:', err);
    }
  );
}

/**
 * Busca uma turma pelo ID
 */
export async function getClassById(classId: string): Promise<ClassItem | null> {
  if (!classId) return null;
  try {
    const snap = await getDoc(doc(db, 'classes', classId));
    if (snap.exists()) {
      return { id: snap.id, ...(snap.data() as Omit<ClassItem, 'id'>) };
    }
  } catch (err) {
    console.warn('[ClassService] Erro ao buscar turma por ID:', err);
  }
  return null;
}

/**
 * Atualiza configurações em tempo real da turma (chat e compartilhamento de scripts)
 */
export async function updateClassSettings(
  classId: string,
  settings: { chatEnabled?: boolean; scriptSharingEnabled?: boolean },
  teacher?: UserProfile
): Promise<void> {
  const classRef = doc(db, 'classes', classId);
  const payload: Record<string, any> = {
    updatedAt: new Date().toISOString(),
  };
  if (settings.chatEnabled !== undefined) payload.chatEnabled = settings.chatEnabled;
  if (settings.scriptSharingEnabled !== undefined) payload.scriptSharingEnabled = settings.scriptSharingEnabled;

  await updateDoc(classRef, payload);
  invalidateClassCaches(classId);

  if (teacher) {
    try {
      await logSystemEvent({
        type: 'CLASS_UPDATED',
        authorUid: teacher.uid,
        authorName: teacher.displayName,
        authorEmail: teacher.email,
        targetUid: classId,
        details: `Configurações da turma atualizadas: Chat=${settings.chatEnabled ?? 'inalterado'}, Compartilhamento=${settings.scriptSharingEnabled ?? 'inalterado'}.`,
      });
    } catch (auditErr) {
      console.warn('[ClassService] Aviso ao registrar auditoria de configurações da turma:', auditErr);
    }
  }
}

/**
 * Busca todos os processos de avaliação criados para uma turma
 */
export async function getClassExamSessions(classId: string): Promise<ExamSessionItem[]> {
  if (!classId) return [];
  try {
    const q = query(collection(db, 'exam_sessions'), where('classId', '==', classId));
    const snap = await getDocs(q);
    const list: ExamSessionItem[] = [];
    snap.forEach((d) => {
      list.push({ id: d.id, ...(d.data() as Omit<ExamSessionItem, 'id'>) });
    });
    return list.sort((a, b) => (b.startedAt || b.createdAt || '').localeCompare(a.startedAt || a.createdAt || ''));
  } catch (err) {
    console.warn('[ClassService] Erro ao buscar processos de avaliação:', err);
    return [];
  }
}

/**
 * Atualiza a tag (rótulo) de um processo de avaliação na coleção 'exam_sessions'
 * e também na turma caso seja a avaliação ativa no momento
 */
export async function updateExamSessionLabel(
  sessionId: string,
  classId: string,
  newLabel: string,
  isCurrentActive = false
): Promise<void> {
  const trimmed = newLabel.trim().slice(0, 120);
  if (!trimmed) throw new Error('Informe um nome/tag válido para a avaliação.');
  const nowIso = new Date().toISOString();

  await updateDoc(doc(db, 'exam_sessions', sessionId), {
    label: trimmed,
    updatedAt: nowIso,
  });

  if (isCurrentActive) {
    await updateDoc(doc(db, 'classes', classId), {
      activeExamSessionLabel: trimmed,
      updatedAt: nowIso,
    });
  }
}

/**
 * Atualiza a pontuação máxima configurada para um processo de avaliação na coleção 'exam_sessions'
 * e também na turma caso seja a avaliação ativa no momento
 */
export async function updateExamSessionMaxScore(
  sessionId: string,
  classId: string,
  newMaxScore: number,
  isCurrentActive = false
): Promise<number> {
  if (!Number.isFinite(newMaxScore) || newMaxScore <= 0 || newMaxScore > 10000) {
    throw new Error('Informe uma pontuação máxima válida entre 1 e 10.000 pontos.');
  }
  const cleanMaxScore = Math.round(newMaxScore * 100) / 100;
  const nowIso = new Date().toISOString();

  await updateDoc(doc(db, 'exam_sessions', sessionId), {
    maxScore: cleanMaxScore,
    updatedAt: nowIso,
  });

  if (isCurrentActive) {
    await updateDoc(doc(db, 'classes', classId), {
      activeExamMaxScore: cleanMaxScore,
      updatedAt: nowIso,
    });
  }

  invalidateClassCaches(classId);
  return cleanMaxScore;
}

/**
 * Exclui um processo de avaliação (permitido apenas quando não houver entregas vinculadas)
 */
export async function deleteExamSession(sessionId: string): Promise<void> {
  if (!sessionId) return;
  await deleteDoc(doc(db, 'exam_sessions', sessionId));
  invalidateClassCaches();
}

/**
 * Escuta em tempo real (onSnapshot) todos os processos de avaliação da turma
 */
export function subscribeToClassExamSessions(
  classId: string,
  callback: (sessions: ExamSessionItem[]) => void
): () => void {
  if (!classId) {
    callback([]);
    return () => {};
  }
  const q = query(collection(db, 'exam_sessions'), where('classId', '==', classId));
  return onSnapshot(
    q,
    (snap) => {
      trackFirestoreOp('read', Math.max(1, snap.docChanges().length || snap.size), 'exam_sessions');
      const list: ExamSessionItem[] = [];
      snap.forEach((d) => {
        list.push({ id: d.id, ...(d.data() as Omit<ExamSessionItem, 'id'>) });
      });
      callback(
        list.sort((a, b) =>
          (b.startedAt || b.createdAt || '').localeCompare(a.startedAt || a.createdAt || '')
        )
      );
    },
    (err) => {
      console.warn('[ClassService] Erro ao escutar sessões de avaliação em tempo real:', err);
    }
  );
}

export type StandardizeNamesMode = 'generic_only' | 'all_from_email';

/**
 * Padroniza no Firestore o nome de exibição dos alunos de uma turma:
 * - 'generic_only' (padrão): altera somente registros com nome vazio/genérico (ex.: "Aluno(a) SQLEditor");
 * - 'all_from_email': recalcula o nome de todos os alunos a partir do e-mail cadastrado.
 * Nunca altera conteúdos SQL, notas ou datas de entrega.
 */
export async function standardizeClassStudentNames(params: {
  classId: string;
  members: ClassMemberItem[];
  submissions: Array<{ id: string; authorUid: string; authorName: string; authorEmail: string }>;
  isAdmin: boolean;
  mode?: StandardizeNamesMode;
}): Promise<number> {
  const mode: StandardizeNamesMode = params.mode || 'generic_only';
  const operations: Array<{ ref: ReturnType<typeof doc>; data: Record<string, any> }> = [];
  const updatedUserUids = new Set<string>();

  const resolveNextName = (currentName?: string, email?: string): string | null => {
    const trimmed = (currentName || '').trim();
    if (mode === 'all_from_email') {
      const fromEmail = deriveNameFromEmail(email).slice(0, 100);
      if (fromEmail && fromEmail !== trimmed) return fromEmail;
      return null;
    }
    if (!isGenericStudentName(trimmed)) return null;
    const clean = formatStudentDisplayName(trimmed, email).slice(0, 100);
    return clean && clean !== trimmed ? clean : null;
  };

  for (const m of params.members) {
    const clean = resolveNextName(m.studentName, m.studentEmail);
    if (clean) {
      operations.push({
        ref: doc(db, 'class_members', m.id),
        data: { studentName: clean },
      });
      if (params.isAdmin && m.studentUid && !updatedUserUids.has(m.studentUid)) {
        updatedUserUids.add(m.studentUid);
        operations.push({
          ref: doc(db, 'users', m.studentUid),
          data: { displayName: clean },
        });
      }
    }
  }

  for (const sub of params.submissions) {
    const clean = resolveNextName(sub.authorName, sub.authorEmail);
    if (clean) {
      operations.push({
        ref: doc(db, 'savedScripts', sub.id),
        data: { authorName: clean },
      });
    }
  }

  if (operations.length === 0) return 0;

  const chunkSize = 400;
  for (let i = 0; i < operations.length; i += chunkSize) {
    const chunk = operations.slice(i, i + chunkSize);
    const batch = writeBatch(db);
    chunk.forEach((op) => {
      batch.update(op.ref, op.data);
    });
    await withFirestoreTimeout(batch.commit(), 15000, 'padronizar nomes dos alunos');
  }

  invalidateClassCaches(params.classId);
  invalidateScriptCaches({ classId: params.classId });
  return operations.length;
}
