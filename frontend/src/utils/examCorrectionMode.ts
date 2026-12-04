import { selectRelevantSetupScripts } from '../services/autoGraderService';
import { groupLatestStudentSubmissions } from './examPromptExtractor';
import type {
  CorrectionMenuItem,
  CorrectionTabMeta,
  SavedScriptItem,
  TabItem,
} from '../types';

export interface ResolvedCorrectionTabSpec {
  title: string;
  content: string;
  role: CorrectionTabMeta['role'];
  sourceSubmissionId?: string;
}

export interface ResolvedCorrectionBundle {
  examLabel: string;
  databaseScripts: Array<{ id: string; title: string; content: string }>;
  databaseTabs: ResolvedCorrectionTabSpec[];
  examTemplateTab: ResolvedCorrectionTabSpec | null;
  answerKeyTab: ResolvedCorrectionTabSpec;
  submissionTab: ResolvedCorrectionTabSpec | null;
}

/**
 * Remove prefixos automáticos e sufixo de aluno/versão de títulos de entrega.
 */
export function cleanExamSubmissionLabel(raw?: string | null): string {
  const base = (raw || '').trim();
  if (!base) return 'Avaliação';
  const withoutPrefix = base.replace(/^\[Entrega(?:\s+Manual)?\]\s*/i, '').trim();
  // Remove sufixo " - Nome do Aluno (Versão N)" quando não vier de examSessionLabel
  const withoutVersion = withoutPrefix.replace(/\s*\(Vers[aã]o\s+\d+\)\s*$/i, '').trim();
  return withoutVersion || 'Avaliação';
}

/**
 * Localiza o script de avaliação (category === 'exam') correspondente à entrega do aluno.
 */
export function findMatchingExamScript(
  submission: Partial<SavedScriptItem>,
  examMaterials: SavedScriptItem[]
): SavedScriptItem | undefined {
  if (!examMaterials || examMaterials.length === 0) return undefined;

  const cleanLabel = cleanExamSubmissionLabel(
    submission.examSessionLabel || submission.title || ''
  ).toLowerCase();

  // 1. Correspondência direta entre título da prova e rótulo/título da entrega
  const exactMatch = examMaterials.find((m) => {
    const t = (m.title || '').trim().toLowerCase();
    return Boolean(t && cleanLabel && (cleanLabel.includes(t) || t.includes(cleanLabel)));
  });
  if (exactMatch) return exactMatch;

  // 2. Correspondência pelo examSessionId caso o material possua vínculo
  if (submission.examSessionId) {
    const bySession = examMaterials.find((m) => m.examSessionId === submission.examSessionId);
    if (bySession) return bySession;
  }

  // 3. Fallback: primeira prova com gabarito oficial ou primeira prova disponível
  return (
    examMaterials.find((m) => Boolean(m.answerKeySql?.trim())) ||
    examMaterials.find((m) => Boolean(m.content?.trim())) ||
    examMaterials[0]
  );
}

/**
 * Reconstrói um gabarito SQL comentando os enunciados quando o script da prova não
 * estiver disponível ou sem answerKeySql, utilizando os detalhes gravados na correção.
 */
export function buildAnswerKeyContentFromGradeDetails(
  submission: SavedScriptItem,
  examLabel: string
): string {
  const items = submission.autoGradeDetails?.items || [];
  const validItems = items.filter((item) => Boolean(item.expectedSqlClean?.trim()));
  if (validItems.length === 0) return '';

  const lines: string[] = [
    `-- =====================================================================`,
    `-- GABARITO OFICIAL — ${examLabel}`,
    `-- Reconstruído a partir dos critérios oficiais de correção`,
    `-- =====================================================================`,
    '',
  ];

  validItems.forEach((item, idx) => {
    const qLabel = item.label || `Questão ${idx + 1}`;
    const prompt = (item.promptText || '').trim();
    lines.push(`-- ${qLabel}${prompt ? `: ${prompt.replace(/\r?\n/g, ' ')}` : ''}`);
    const sql = (item.expectedSqlClean || '').trim();
    lines.push(sql.endsWith(';') ? sql : `${sql};`);
    lines.push('');
  });

  return lines.join('\n').trim() + '\n';
}

/**
 * Monta os itens de "Carregar Correções" para o aluno:
 * - Considera apenas a entrega final mais recente de cada avaliação;
 * - Exige estritamente `gradePublished === true` (só libera após o professor publicar notas).
 */
export function buildStudentCorrectionMenuItems(
  deliveredExamScripts: SavedScriptItem[],
  classScripts: SavedScriptItem[],
  classNameMap: Record<string, string> = {}
): CorrectionMenuItem[] {
  const latestSubmissions = groupLatestStudentSubmissions(deliveredExamScripts || []);
  const examMaterials = (classScripts || []).filter((s) => s.category === 'exam');

  return latestSubmissions
    .filter((sub) => sub.gradePublished === true)
    .map((sub) => {
      const matchedExam = findMatchingExamScript(sub, examMaterials);
      const rawSessionLabel = (sub.examSessionLabel || '').trim();
      const examLabel = rawSessionLabel || matchedExam?.title || cleanExamSubmissionLabel(sub.title);
      const classId = (sub.classIds || []).find((cid) => cid && cid !== 'all');
      const hasAnswerKey =
        Boolean(matchedExam?.answerKeySql?.trim()) ||
        Boolean(sub.autoGradeDetails?.items?.some((item) => Boolean(item.expectedSqlClean?.trim())));

      return {
        id: `student_corr_${sub.examSessionId || sub.id}`,
        kind: 'student' as const,
        examLabel,
        classId,
        className: classId ? classNameMap[classId] : undefined,
        grade: typeof sub.grade === 'number' ? sub.grade : null,
        submittedAt: sub.submittedAt || sub.createdAt,
        gradePublished: true,
        hasAnswerKey,
        submission: sub,
        examScript: matchedExam,
      };
    })
    .sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || ''));
}

/**
 * Monta os itens de "Carregar Correções" para professor/administrador:
 * lista as avaliações das turmas para abertura imediata de BD + Prova + Gabarito em sala.
 */
export function buildTeacherCorrectionMenuItems(
  classes: Array<{ id: string; name: string }>,
  scriptsByClassId: Record<string, SavedScriptItem[]>,
  publishedExamKeys?: Set<string>
): CorrectionMenuItem[] {
  const items: CorrectionMenuItem[] = [];
  const seen = new Set<string>();

  for (const cls of classes || []) {
    const scripts = scriptsByClassId[cls.id] || [];
    const exams = scripts.filter((s) => s.category === 'exam');
    for (const exam of exams) {
      const uniqueKey = `${cls.id}::${exam.id}`;
      if (seen.has(uniqueKey)) continue;
      seen.add(uniqueKey);

      items.push({
        id: `teacher_corr_${cls.id}_${exam.id}`,
        kind: 'teacher',
        examLabel: exam.title || 'Avaliação',
        classId: cls.id,
        className: cls.name,
        grade: null,
        submittedAt: exam.updatedAt || exam.createdAt,
        gradePublished: Boolean(publishedExamKeys?.has(exam.id) || publishedExamKeys?.has(cls.id)),
        hasAnswerKey: Boolean(exam.answerKeySql?.trim()),
        examScript: exam,
      });
    }
  }

  return items.sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || ''));
}

/**
 * Sanitiza um rótulo curto para compor o nome das guias abertas no Modo Correção.
 */
function buildShortTabSlug(examLabel: string): string {
  const clean = (examLabel || 'avaliacao')
    .replace(/\.sql$/i, '')
    .trim()
    .slice(0, 32)
    .trim();
  return clean || 'avaliacao';
}

/**
 * Resolve o pacote completo da correção:
 * - Banco(s) de dados efetivamente usados na avaliação;
 * - Prova/Enunciado (para professor);
 * - Gabarito oficial (do script da prova ou reconstruído dos itens corrigidos);
 * - Entrega final do aluno (somente para aluno).
 */
export function resolveCorrectionBundle(params: {
  item: CorrectionMenuItem;
  classScripts: SavedScriptItem[];
}): ResolvedCorrectionBundle {
  const { item, classScripts } = params;
  const allClassDbs = (classScripts || []).filter((s) => s.category === 'class_database');
  const examMaterials = (classScripts || []).filter((s) => s.category === 'exam');

  const matchedExam =
    item.kind === 'teacher'
      ? item.examScript || findMatchingExamScript({ title: item.examLabel }, examMaterials)
      : item.examScript || findMatchingExamScript(item.submission || {}, examMaterials);

  const rawAnswerKey = (matchedExam?.answerKeySql || '').trim();
  const fallbackAnswerKey =
    item.kind === 'student' && item.submission
      ? buildAnswerKeyContentFromGradeDetails(item.submission, item.examLabel)
      : '';
  const resolvedAnswerKeySql = rawAnswerKey || fallbackAnswerKey;

  // Seleciona exatamente os BDs referenciados pela prova/gabarito/entrega
  const referenceSqls = [
    resolvedAnswerKeySql,
    matchedExam?.content || '',
    item.submission?.content || '',
  ].filter((txt) => Boolean(txt && txt.trim()));

  let selectedDbScripts: SavedScriptItem[] = [];
  if (allClassDbs.length > 0) {
    const selectedContents = selectRelevantSetupScripts(
      allClassDbs.map((d) => d.content),
      referenceSqls
    );
    const matchedByContent = allClassDbs.filter((d) => selectedContents.includes(d.content));

    // Se nenhuma cláusula USE filtrou e existem BDs marcados especificamente para prova, prioriza-os
    const examVisibleDbs = allClassDbs.filter((d) => Boolean(d.visibleInExam));
    if (
      matchedByContent.length === allClassDbs.length &&
      examVisibleDbs.length > 0 &&
      examVisibleDbs.length < allClassDbs.length
    ) {
      selectedDbScripts = examVisibleDbs;
    } else {
      selectedDbScripts = matchedByContent.length > 0 ? matchedByContent : allClassDbs;
    }
  }

  const shortSlug = buildShortTabSlug(item.examLabel);
  const databaseScripts = selectedDbScripts.map((db) => ({
    id: db.id,
    title: db.title,
    content: db.content,
  }));

  const databaseTabs: ResolvedCorrectionTabSpec[] = databaseScripts.map((db) => ({
    title: `[BD Prova] ${db.title}`,
    content: db.content,
    role: 'database',
  }));

  const examTemplateTab: ResolvedCorrectionTabSpec | null =
    item.kind === 'teacher' && matchedExam?.content?.trim()
      ? {
          title: `[Avaliação] ${shortSlug}.sql`,
          content: matchedExam.content,
          role: 'exam',
        }
      : null;

  const answerKeyContent = resolvedAnswerKeySql
    ? `-- =====================================================================\n-- GABARITO OFICIAL — ${item.examLabel}\n-- Modo Correção (Somente referência • Ctrl+S salva como cópia pessoal)\n-- =====================================================================\n\n${resolvedAnswerKeySql}\n`
    : `-- =====================================================================\n-- GABARITO OFICIAL — ${item.examLabel}\n-- Gabarito oficial ainda não cadastrado pelo professor para esta avaliação.\n-- =====================================================================\n`;

  const answerKeyTab: ResolvedCorrectionTabSpec = {
    title: `[Gabarito] ${shortSlug}.sql`,
    content: answerKeyContent,
    role: 'answer_key',
  };

  const submissionTab: ResolvedCorrectionTabSpec | null =
    item.kind === 'student' && item.submission
      ? {
          title: `[Minha Entrega] ${shortSlug}.sql`,
          content: item.submission.content || '',
          role: 'student_submission',
          sourceSubmissionId: item.submission.id,
        }
      : null;

  return {
    examLabel: item.examLabel,
    databaseScripts,
    databaseTabs,
    examTemplateTab,
    answerKeyTab,
    submissionTab,
  };
}

/**
 * Garante que qualquer guia proveniente de entrega de avaliação ou do Modo Correção
 * nunca sobrescreva o registro original (sempre força criação de nova cópia pessoal).
 */
export function isImmutableCorrectionTab(
  tab?: Partial<TabItem> | null,
  ownedSavedScript?: Partial<SavedScriptItem> | null
): boolean {
  if (!tab) return false;
  if (ownedSavedScript?.category === 'exam_submission') return true;
  if (tab.savedScriptId?.startsWith('exam_sub_')) return true;
  if (tab.title?.startsWith('[Entrega]')) return true;
  if (tab.title?.startsWith('[Minha Entrega]')) return true;
  if (tab.correctionMeta?.isImmutableSource) return true;
  if (tab.correctionMeta?.role) return true;
  return false;
}

/**
 * Gera um nome limpo para salvar uma guia do Modo Correção como cópia pessoal no perfil.
 */
export function buildPersonalCopyFileNameFromTab(title: string): string {
  const stripped = (title || 'estudo_avaliacao.sql')
    .replace(/^\[(?:Minha Entrega|Entrega(?:\s+Manual)?|Gabarito|BD Prova|Avaliação)\]\s*/i, '')
    .trim();
  const base = stripped || 'estudo_avaliacao.sql';
  return base.toLowerCase().startsWith('copia_') ? base : `copia_${base}`;
}
