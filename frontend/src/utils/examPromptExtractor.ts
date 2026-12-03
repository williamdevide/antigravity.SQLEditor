import type { SavedScriptItem } from '../types';

const SEAL_LINE_REGEX = /^--\s*\[SQLEDITOR-SEAL-V\d+\].*$/gim;
const TAB_HEADER_REGEX = /^--\s*===\s*ABA:\s*.+?===\s*$/gim;
const DECORATIVE_COMMENT_REGEX = /^(--|#|\/\/)\s*[=\-_*~#]{3,}\s*$/;

const FILE_META_REGEX =
  /^(nome|aluno|turma|data|avaliação|avaliacao|curso|matrícula|matricula|obs|use\s+\w+|banco|selo criptográfico|integridade|não altere)\b/i;

const NUMBERED_QUESTION_REGEX =
  /^(?:quest[aã]o|exerc[ií]cio|item|q)\s*#?\s*(\d{1,3})\s*(?:[:.\-)\]]\s*(.*))?$|^(\d{1,3})\s*[).\-:]\s+(.+)$/i;

function sanitizeRawSqlForPromptParsing(rawSql: string): string {
  return (rawSql || '')
    .replace(SEAL_LINE_REGEX, '')
    .replace(TAB_HEADER_REGEX, '');
}

function cleanSingleCommentLine(line: string): string {
  return line
    .replace(/^\s*(?:--|#|\/\/)\s?/, '')
    .replace(/^\s*\*\s?/, '')
    .trim();
}

function cleanBlockCommentText(block: string): string[] {
  const inner = block
    .replace(/^\/\*/, '')
    .replace(/\*\/$/, '')
    .split(/\r?\n/)
    .map(cleanSingleCommentLine)
    .filter((l) => l && !/^[=\-_*~#]{3,}$/.test(l) && !FILE_META_REGEX.test(l));
  return inner;
}

/**
 * Extrai enunciados das questões a partir de comentários SQL em arquivos de prova, gabarito ou entrega do aluno.
 * Passada A: numeração explícita ("Questão 1:", "Questão #2 - ...", "3) ...").
 * Passada B (fallback): blocos de comentário imediatamente anteriores a cada instrução SQL.
 */
export function parseQuestionPromptsFromSql(
  rawSql: string,
  totalQuestions: number
): string[] {
  const count = Math.max(0, Math.round(totalQuestions || 0));
  if (!rawSql || count === 0) return Array(count).fill('');

  const cleanedSql = sanitizeRawSqlForPromptParsing(rawSql);
  const lines = cleanedSql.split(/\r?\n/);

  const numberedPrompts = new Map<number, string[]>();
  const positionalByStatementIdx = new Map<number, string>();

  let currentQuestionNum: number | null = null;
  let pendingCommentLines: string[] = [];
  let inBlockComment = false;
  let blockBuffer: string[] = [];
  let statementIdx = 0;

  const flushPendingAtStatement = (idx: number) => {
    const filtered = pendingCommentLines
      .map((l) => l.trim())
      .filter(Boolean)
      .filter((l) => !FILE_META_REGEX.test(l) && !/^[=\-_*~#]{3,}$/.test(l));
    if (filtered.length > 0 && !positionalByStatementIdx.has(idx)) {
      positionalByStatementIdx.set(idx, filtered.join('\n'));
    }
    pendingCommentLines = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (inBlockComment) {
      const endIdx = rawLine.indexOf('*/');
      if (endIdx !== -1) {
        blockBuffer.push(rawLine.slice(0, endIdx + 2));
        const extracted = cleanBlockCommentText(blockBuffer.join('\n'));
        inBlockComment = false;
        blockBuffer = [];
        for (const cLine of extracted) {
          const match = cLine.match(NUMBERED_QUESTION_REGEX);
          if (match) {
            const qNum = Number(match[1] || match[3]);
            const tail = (match[2] || match[4] || '').trim();
            if (qNum >= 1 && qNum <= count) {
              currentQuestionNum = qNum;
              if (!numberedPrompts.has(qNum)) numberedPrompts.set(qNum, []);
              if (tail) numberedPrompts.get(qNum)!.push(tail);
              pendingCommentLines = [];
              continue;
            }
          }
          if (currentQuestionNum !== null) {
            numberedPrompts.get(currentQuestionNum)!.push(cLine);
          } else {
            pendingCommentLines.push(cLine);
          }
        }
      } else {
        blockBuffer.push(rawLine);
      }
      continue;
    }

    if (trimmed.startsWith('/*')) {
      const endIdx = trimmed.indexOf('*/', 2);
      if (endIdx !== -1) {
        const extracted = cleanBlockCommentText(trimmed.slice(0, endIdx + 2));
        for (const cLine of extracted) {
          const match = cLine.match(NUMBERED_QUESTION_REGEX);
          if (match) {
            const qNum = Number(match[1] || match[3]);
            const tail = (match[2] || match[4] || '').trim();
            if (qNum >= 1 && qNum <= count) {
              currentQuestionNum = qNum;
              if (!numberedPrompts.has(qNum)) numberedPrompts.set(qNum, []);
              if (tail) numberedPrompts.get(qNum)!.push(tail);
              pendingCommentLines = [];
              continue;
            }
          }
          if (currentQuestionNum !== null) {
            numberedPrompts.get(currentQuestionNum)!.push(cLine);
          } else {
            pendingCommentLines.push(cLine);
          }
        }
      } else {
        inBlockComment = true;
        blockBuffer = [rawLine];
      }
      continue;
    }

    const isSingleComment =
      trimmed.startsWith('--') || trimmed.startsWith('#') || trimmed.startsWith('//');

    if (isSingleComment) {
      if (DECORATIVE_COMMENT_REGEX.test(trimmed)) continue;
      const cleanLine = cleanSingleCommentLine(trimmed);
      if (!cleanLine || FILE_META_REGEX.test(cleanLine)) continue;

      const match = cleanLine.match(NUMBERED_QUESTION_REGEX);
      if (match) {
        const qNum = Number(match[1] || match[3]);
        const tail = (match[2] || match[4] || '').trim();
        if (qNum >= 1 && qNum <= count) {
          currentQuestionNum = qNum;
          if (!numberedPrompts.has(qNum)) numberedPrompts.set(qNum, []);
          if (tail) numberedPrompts.get(qNum)!.push(tail);
          pendingCommentLines = [];
          continue;
        }
      }

      if (currentQuestionNum !== null) {
        numberedPrompts.get(currentQuestionNum)!.push(cleanLine);
      } else {
        pendingCommentLines.push(cleanLine);
      }
      continue;
    }

    if (!trimmed) {
      // Linha em branco encerra bloco de questão explícita se já acumulou texto
      if (currentQuestionNum !== null && (numberedPrompts.get(currentQuestionNum)?.length || 0) > 0) {
        currentQuestionNum = null;
      }
      continue;
    }

    // Linha de código SQL real: encerra o enunciado da questão atual e associa comentário pendente ao statementIdx
    currentQuestionNum = null;
    if (/^(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|WITH|SHOW|DESCRIBE)\b/i.test(trimmed)) {
      flushPendingAtStatement(statementIdx);
    }
    if (trimmed.endsWith(';')) {
      flushPendingAtStatement(statementIdx);
      statementIdx++;
    }
  }

  const result: string[] = [];
  for (let i = 0; i < count; i++) {
    const qNum = i + 1;
    const explicitLines = numberedPrompts.get(qNum);
    if (explicitLines && explicitLines.length > 0) {
      result.push(explicitLines.join('\n').trim());
    } else if (positionalByStatementIdx.has(i)) {
      result.push((positionalByStatementIdx.get(i) || '').trim());
    } else {
      result.push('');
    }
  }
  return result;
}

/**
 * Resolve o enunciado de cada questão em cascata:
 * savedPrompts -> examTemplateSql -> answerKeySql -> studentSql.
 */
export function extractExamQuestionPrompts(params: {
  totalQuestions: number;
  savedPrompts?: Array<string | undefined>;
  examTemplateSql?: string;
  answerKeySql?: string;
  studentSql?: string;
}): string[] {
  const count = Math.max(0, Math.round(params.totalQuestions || 0));
  if (count === 0) return [];

  const fromTemplate = params.examTemplateSql
    ? parseQuestionPromptsFromSql(params.examTemplateSql, count)
    : Array(count).fill('');
  const fromAnswerKey = params.answerKeySql
    ? parseQuestionPromptsFromSql(params.answerKeySql, count)
    : Array(count).fill('');
  const fromStudent = params.studentSql
    ? parseQuestionPromptsFromSql(params.studentSql, count)
    : Array(count).fill('');

  const resolved: string[] = [];
  for (let i = 0; i < count; i++) {
    const saved = (params.savedPrompts?.[i] || '').trim();
    const tpl = (fromTemplate[i] || '').trim();
    const key = (fromAnswerKey[i] || '').trim();
    const stud = (fromStudent[i] || '').trim();
    resolved.push(saved || tpl || key || stud || '');
  }
  return resolved;
}

/**
 * Resolve o conteúdo SQL do script de prova original (category === 'exam') correspondente à entrega.
 */
export function findMatchingExamTemplateSql(
  submission: Partial<SavedScriptItem>,
  examMaterials: SavedScriptItem[]
): string | undefined {
  if (!examMaterials || examMaterials.length === 0) return undefined;
  const cleanLabel = (submission.examSessionLabel || submission.title || '')
    .replace(/^\[Entrega(?:\s+Manual)?\]\s*/i, '')
    .trim()
    .toLowerCase();

  const exactMatch = examMaterials.find((m) => {
    const t = (m.title || '').trim().toLowerCase();
    return t && cleanLabel && (cleanLabel.includes(t) || t.includes(cleanLabel));
  });
  if (exactMatch?.content) return exactMatch.content;

  const fallbackWithContent = examMaterials.find((m) => Boolean(m.content?.trim()));
  return fallbackWithContent?.content;
}

/**
 * Agrupa entregas de avaliação do mesmo aluno por sessão/título, retornando sempre
 * a versão mais recente (submittedAt || createdAt desc) para a lista "Minhas Avaliações".
 */
export function groupLatestStudentSubmissions(submissions: SavedScriptItem[]): SavedScriptItem[] {
  const byExam = new Map<string, SavedScriptItem>();
  const sorted = [...(submissions || [])].sort((a, b) =>
    (b.submittedAt || b.createdAt || '').localeCompare(a.submittedAt || a.createdAt || '')
  );

  for (const sub of sorted) {
    if (sub.isTemporary) continue;
    const key = sub.examSessionId || (sub.title || '').replace(/^\[Entrega(?:\s+Manual)?\]\s*/i, '').trim() || sub.id;
    const existing = byExam.get(key);
    if (!existing) {
      byExam.set(key, sub);
    } else if (sub.isLatestSubmission && !existing.isLatestSubmission) {
      byExam.set(key, sub);
    }
  }

  return Array.from(byExam.values()).sort((a, b) =>
    (b.submittedAt || b.createdAt || '').localeCompare(a.submittedAt || a.createdAt || '')
  );
}
