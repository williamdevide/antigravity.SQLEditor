import { compareNamesPtBr, formatStudentDisplayName } from './studentNameFormatter';
import type {
  ClassItem,
  ClassMemberItem,
  ExamBackupPackage,
  ExamSessionItem,
  SavedScriptItem,
} from '../types';

export type ExamProcessStatus = 'active' | 'in_grading' | 'graded' | 'no_submissions';

export interface ExamQuestionScoreSummary {
  label: string;
  earned: number | null;
  max: number;
  status: 'correct' | 'partial' | 'wrong' | 'pending';
}

export interface StudentExamResultRow {
  studentUid: string;
  studentName: string;
  studentEmail: string;
  delivered: boolean;
  graded: boolean;
  gradePublished: boolean;
  totalScore: number | null;
  submittedAt: string | null;
  submissionId: string | null;
  submissionVersion: number;
  submission: SavedScriptItem | null;
  questionScores: ExamQuestionScoreSummary[];
}

export interface ExamQuestionAggregate {
  label: string;
  maxPoints: number;
  averagePoints: number;
  averagePercent: number;
  correctCount: number;
  partialCount: number;
  wrongCount: number;
  evaluatedCount: number;
}

export interface ExamAnalyticsSummary {
  rows: StudentExamResultRow[];
  questionHeaders: Array<{ label: string; maxPoints: number }>;
  questionStats: ExamQuestionAggregate[];
  classSummary: {
    enrolledCount: number;
    deliveredCount: number;
    gradedCount: number;
    pendingGradingCount: number;
    publishedCount: number;
    averageScore: number;
    medianScore: number;
    minScore: number;
    maxScore: number;
    passCount: number;
    passRate: number;
    scoreBuckets: Array<{ label: string; count: number; color: string }>;
  };
}

export interface ExamProcessForAnalytics {
  id: string;
  label: string;
  status: 'active' | 'ended';
  startedAt: string;
  endedAt?: string | null;
  durationMinutes?: number | null;
  maxScore: number;
  isLegacy?: boolean;
  submissions: SavedScriptItem[];
  studentGroups: Array<{
    studentUid: string;
    studentName: string;
    studentEmail: string;
    latest: SavedScriptItem;
    extras: SavedScriptItem[];
  }>;
}

export type GradeColorTier = 'high' | 'medium' | 'low';
export type StudentSortMode = 'alpha' | 'ranking';

/**
 * Ordena linhas de rendimento de alunos por ordem alfabética (A–Z)
 * ou ranking (maior nota para menor, mantendo pendentes e N/E ao final).
 */
export function sortStudentResultRows(
  rows: StudentExamResultRow[],
  mode: StudentSortMode
): StudentExamResultRow[] {
  const copy = [...(rows || [])];
  if (mode === 'alpha') {
    return copy.sort((a, b) => compareNamesPtBr(a.studentName, b.studentName));
  }

  return copy.sort((a, b) => {
    const rankGroup = (r: StudentExamResultRow): number => {
      if (r.delivered && r.graded && typeof r.totalScore === 'number') return 0;
      if (r.delivered) return 1;
      return 2;
    };
    const ga = rankGroup(a);
    const gb = rankGroup(b);
    if (ga !== gb) return ga - gb;
    if (ga === 0) {
      const diff = (b.totalScore ?? 0) - (a.totalScore ?? 0);
      if (Math.abs(diff) > 0.001) return diff;
    }
    return compareNamesPtBr(a.studentName, b.studentName);
  });
}

/**
 * Classifica a nota proporcionalmente em relação à pontuação máxima da prova:
 * - >= 70%: verde ('high')
 * - >= 50% e < 70%: amarelo ('medium')
 * - < 50%: vermelho ('low')
 */
export function getGradeColorTier(score: number, maxScore = 100): GradeColorTier {
  const safeMax = Number.isFinite(maxScore) && maxScore > 0 ? maxScore : 100;
  const safeScore = Number.isFinite(score) ? score : 0;
  const pct = (safeScore / safeMax) * 100;
  if (pct >= 70) return 'high';
  if (pct >= 50) return 'medium';
  return 'low';
}

/**
 * Retorna classes Tailwind padronizadas para badges de nota conforme a faixa proporcional (>=70%, >=50%, <50%).
 */
export function getGradeBadgeClasses(score: number, maxScore = 100): string {
  const tier = getGradeColorTier(score, maxScore);
  if (tier === 'high') {
    return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/35';
  }
  if (tier === 'medium') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/35';
  }
  return 'bg-rose-500/15 text-rose-400 border-rose-500/30';
}

/**
 * Determina se uma entrega possui correção/nota atribuída (0..100).
 * Considera `null` e `undefined` como "não corrigida / em correção".
 */
export function isSubmissionGraded(sub?: Partial<SavedScriptItem> | null): boolean {
  if (!sub) return false;
  return typeof sub.grade === 'number' && Number.isFinite(sub.grade);
}

/**
 * Filtra alunos reprovados (nota corrigida abaixo do limite, padrão < 50)
 * e alunos que não entregaram a avaliação, compondo a lista de recuperação.
 * Entregas recebidas ainda não corrigidas (Em correção) permanecem fora da lista.
 */
export function filterFailedOrMissingRows(
  rows: StudentExamResultRow[],
  threshold = 50
): StudentExamResultRow[] {
  return rows.filter(
    (r) => !r.delivered || (r.graded && r.totalScore !== null && r.totalScore < threshold)
  );
}

/**
 * Calcula o status consolidado do processo de avaliação:
 * - active: avaliação em andamento
 * - no_submissions: encerrada sem entregas
 * - in_grading: possui pelo menos 1 entrega mais recente ainda sem correção ("Em correção")
 * - graded: todas as entregas mais recentes estão corrigidas ("Corrigida")
 */
export function computeExamProcessStatus(params: {
  status: 'active' | 'ended';
  uniqueStudentsCount: number;
  gradedLatestCount: number;
}): ExamProcessStatus {
  if (params.status === 'active') return 'active';
  if (params.uniqueStudentsCount <= 0) return 'no_submissions';
  if (params.gradedLatestCount >= params.uniqueStudentsCount) return 'graded';
  return 'in_grading';
}

/**
 * Calcula tabela completa de notas por aluno (total + pontuação por questão),
 * estatísticas da turma e desempenho por questão.
 */
export function computeExamAnalytics(
  proc: ExamProcessForAnalytics,
  approvedMembers: ClassMemberItem[]
): ExamAnalyticsSummary {
  const examMaxScore = proc.maxScore > 0 ? proc.maxScore : 100;
  // Descobre todas as questões registradas nas entregas corrigidas
  const questionMap = new Map<string, number>();
  proc.studentGroups.forEach((grp) => {
    const items = grp.latest.autoGradeDetails?.items || [];
    items.forEach((it, idx) => {
      const label = it.label || `Questão ${idx + 1}`;
      if (!questionMap.has(label)) {
        const defaultMax =
          items.length > 0 ? Math.round((examMaxScore / items.length) * 100) / 100 : examMaxScore;
        questionMap.set(label, it.maxPoints ?? defaultMax);
      }
    });
  });

  const questionHeaders = Array.from(questionMap.entries()).map(([label, maxPoints]) => ({
    label,
    maxPoints,
  }));

  const groupByUid = new Map<string, (typeof proc.studentGroups)[number]>();
  proc.studentGroups.forEach((g) => {
    groupByUid.set(g.studentUid, g);
  });

  const memberByUid = new Map<string, ClassMemberItem>();
  approvedMembers.forEach((m) => {
    memberByUid.set(m.studentUid, m);
  });

  // Une alunos matriculados + eventuais entregas de alunos já removidos/avulsos
  const allUids = new Set<string>([
    ...approvedMembers.map((m) => m.studentUid),
    ...proc.studentGroups.map((g) => g.studentUid),
  ]);

  const rows: StudentExamResultRow[] = Array.from(allUids).map((uid) => {
    const member = memberByUid.get(uid);
    const grp = groupByUid.get(uid);
    const sub = grp?.latest || null;
    const rawEmail = grp?.studentEmail || member?.studentEmail || '';
    const rawName = grp?.studentName || member?.studentName || '';
    const studentName = formatStudentDisplayName(rawName, rawEmail);

    const graded = isSubmissionGraded(sub);
    const totalScore = graded && sub ? Number(sub.grade) : null;
    const subItems = sub?.autoGradeDetails?.items || [];

    const questionScores: ExamQuestionScoreSummary[] = questionHeaders.map((qh) => {
      const found = subItems.find((it, idx) => (it.label || `Questão ${idx + 1}`) === qh.label);
      if (!found) {
        return {
          label: qh.label,
          earned: null,
          max: qh.maxPoints,
          status: 'pending',
        };
      }
      const maxPts = found.maxPoints ?? qh.maxPoints;
      const earnedPts =
        typeof found.manualPoints === 'number'
          ? found.manualPoints
          : typeof found.earnedPoints === 'number'
          ? found.earnedPoints
          : found.passed
          ? maxPts
          : 0;
      const status: ExamQuestionScoreSummary['status'] =
        found.status || (found.passed ? 'correct' : earnedPts > 0 ? 'partial' : 'wrong');
      return {
        label: qh.label,
        earned: Math.round(earnedPts * 10) / 10,
        max: Math.round(maxPts * 10) / 10,
        status,
      };
    });

    return {
      studentUid: uid,
      studentName,
      studentEmail: rawEmail,
      delivered: Boolean(sub),
      graded,
      gradePublished: Boolean(sub?.gradePublished),
      totalScore,
      submittedAt: sub ? sub.submittedAt || sub.createdAt : null,
      submissionId: sub?.id || null,
      submissionVersion: sub?.submissionVersion || (sub ? 1 : 0),
      submission: sub,
      questionScores,
    };
  });

  rows.sort((a, b) => compareNamesPtBr(a.studentName, b.studentName));

  const gradedScores = rows
    .filter((r) => r.graded && typeof r.totalScore === 'number')
    .map((r) => Number(r.totalScore));
  const sortedScores = [...gradedScores].sort((a, b) => a - b);

  const averageScore =
    gradedScores.length > 0
      ? Math.round((gradedScores.reduce((acc, s) => acc + s, 0) / gradedScores.length) * 10) / 10
      : 0;
  const medianScore =
    sortedScores.length === 0
      ? 0
      : sortedScores.length % 2 === 1
      ? sortedScores[Math.floor(sortedScores.length / 2)]
      : Math.round(
          ((sortedScores[sortedScores.length / 2 - 1] + sortedScores[sortedScores.length / 2]) / 2) *
            10
        ) / 10;
  const minScore = sortedScores.length > 0 ? sortedScores[0] : 0;
  const maxScore = sortedScores.length > 0 ? sortedScores[sortedScores.length - 1] : 0;
  const passThreshold = examMaxScore * 0.6;
  const passCount = gradedScores.filter((s) => s >= passThreshold).length;
  const passRate =
    gradedScores.length > 0 ? Math.round((passCount / gradedScores.length) * 1000) / 10 : 0;

  const isDefault100 = Math.abs(examMaxScore - 100) < 0.01;
  const b30 = Math.round(examMaxScore * 0.3 * 10) / 10;
  const b50 = Math.round(examMaxScore * 0.5 * 10) / 10;
  const b70 = Math.round(examMaxScore * 0.7 * 10) / 10;
  const scoreBuckets = isDefault100
    ? [
        { label: '0 – 29', count: gradedScores.filter((s) => s < 30).length, color: '#ef4444' },
        {
          label: '30 – 49',
          count: gradedScores.filter((s) => s >= 30 && s < 50).length,
          color: '#f97316',
        },
        {
          label: '50 – 69',
          count: gradedScores.filter((s) => s >= 50 && s < 70).length,
          color: '#f59e0b',
        },
        { label: '70 – 100', count: gradedScores.filter((s) => s >= 70).length, color: '#10b981' },
      ]
    : [
        {
          label: `0 – ${Math.max(0, b30 - 0.1).toFixed(1)} (0–29%)`,
          count: gradedScores.filter((s) => (s / examMaxScore) * 100 < 30).length,
          color: '#ef4444',
        },
        {
          label: `${b30.toFixed(1)} – ${Math.max(b30, b50 - 0.1).toFixed(1)} (30–49%)`,
          count: gradedScores.filter((s) => {
            const p = (s / examMaxScore) * 100;
            return p >= 30 && p < 50;
          }).length,
          color: '#f97316',
        },
        {
          label: `${b50.toFixed(1)} – ${Math.max(b50, b70 - 0.1).toFixed(1)} (50–69%)`,
          count: gradedScores.filter((s) => {
            const p = (s / examMaxScore) * 100;
            return p >= 50 && p < 70;
          }).length,
          color: '#f59e0b',
        },
        {
          label: `${b70.toFixed(1)} – ${examMaxScore.toFixed(1)} (70–100%)`,
          count: gradedScores.filter((s) => (s / examMaxScore) * 100 >= 70).length,
          color: '#10b981',
        },
      ];

  const questionStats: ExamQuestionAggregate[] = questionHeaders.map((qh, qIdx) => {
    const evals = rows
      .map((r) => r.questionScores[qIdx])
      .filter((qs) => qs && qs.status !== 'pending' && typeof qs.earned === 'number');
    const evaluatedCount = evals.length;
    const sumEarned = evals.reduce((acc, qs) => acc + (qs.earned ?? 0), 0);
    const averagePoints =
      evaluatedCount > 0 ? Math.round((sumEarned / evaluatedCount) * 10) / 10 : 0;
    const averagePercent =
      evaluatedCount > 0 && qh.maxPoints > 0
        ? Math.min(100, Math.round((averagePoints / qh.maxPoints) * 1000) / 10)
        : 0;

    return {
      label: qh.label,
      maxPoints: qh.maxPoints,
      averagePoints,
      averagePercent,
      correctCount: evals.filter((e) => e.status === 'correct').length,
      partialCount: evals.filter((e) => e.status === 'partial').length,
      wrongCount: evals.filter((e) => e.status === 'wrong').length,
      evaluatedCount,
    };
  });

  const deliveredRows = rows.filter((r) => r.delivered);

  return {
    rows,
    questionHeaders,
    questionStats,
    classSummary: {
      enrolledCount: approvedMembers.length,
      deliveredCount: deliveredRows.length,
      gradedCount: gradedScores.length,
      pendingGradingCount: deliveredRows.filter((r) => !r.graded).length,
      publishedCount: deliveredRows.filter((r) => r.gradePublished).length,
      averageScore,
      medianScore,
      minScore,
      maxScore,
      passCount,
      passRate,
      scoreBuckets,
    },
  };
}

/**
 * Compara rendimento da turma entre todas as avaliações realizadas.
 */
export function computeClassAcrossExamsAnalytics(
  processes: ExamProcessForAnalytics[],
  approvedMembers: ClassMemberItem[]
): Array<{
  sessionId: string;
  label: string;
  startedAt: string;
  maxScore: number;
  averageScore: number;
  passRate: number;
  gradedCount: number;
  deliveredCount: number;
}> {
  return [...processes]
    .sort((a, b) => (a.startedAt || '').localeCompare(b.startedAt || ''))
    .map((proc) => {
      const analytics = computeExamAnalytics(proc, approvedMembers);
      return {
        sessionId: proc.id,
        label: proc.label,
        startedAt: proc.startedAt,
        maxScore: proc.maxScore > 0 ? proc.maxScore : 100,
        averageScore: analytics.classSummary.averageScore,
        passRate: analytics.classSummary.passRate,
        gradedCount: analytics.classSummary.gradedCount,
        deliveredCount: analytics.classSummary.deliveredCount,
      };
    });
}

/**
 * Serializa pacote completo de backup da avaliação (sessão, prova/gabarito, BDs e entregas).
 */
export function buildExamBackupPackage(params: {
  exportedBy: { uid: string; name: string; email: string };
  classItem: ClassItem;
  session: ExamSessionItem;
  examMaterials: SavedScriptItem[];
  databaseMaterials: SavedScriptItem[];
  submissions: SavedScriptItem[];
}): ExamBackupPackage {
  return {
    format: 'sqleditor-exam-backup-v1',
    exportedAt: new Date().toISOString(),
    exportedBy: params.exportedBy,
    classInfo: {
      id: params.classItem.id,
      name: params.classItem.name,
      course: params.classItem.course,
      code: params.classItem.code,
    },
    session: params.session,
    examMaterials: params.examMaterials,
    databaseMaterials: params.databaseMaterials,
    submissions: params.submissions,
  };
}

/**
 * Valida a integridade estrutural de um JSON de backup antes da reimportação.
 */
export function validateExamBackupPackage(
  raw: unknown
): { valid: true; pkg: ExamBackupPackage } | { valid: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { valid: false, error: 'Arquivo JSON inválido ou vazio.' };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== 'sqleditor-exam-backup-v1') {
    return { valid: false, error: 'Formato de backup não reconhecido (esperado: sqleditor-exam-backup-v1).' };
  }
  const session = obj.session as Record<string, unknown> | undefined;
  if (!session || typeof session !== 'object' || typeof session.label !== 'string' || !session.label.trim()) {
    return { valid: false, error: 'Metadados da sessão de avaliação ausentes no backup.' };
  }
  if (!Array.isArray(obj.submissions)) {
    return { valid: false, error: 'Lista de entregas ausente no arquivo de backup.' };
  }
  return { valid: true, pkg: raw as ExamBackupPackage };
}
