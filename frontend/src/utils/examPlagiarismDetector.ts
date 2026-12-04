import { stripSqlComments } from '../services/autoGraderService';
import { parseSqlStatementsWithRanges } from '../services/sqlStatementParser';
import { compareNamesPtBr, formatStudentDisplayName } from './studentNameFormatter';
import type { ExamProcessForAnalytics } from './examAnalytics';
import type { SavedScriptItem } from '../types';

export type PlagiarismRiskLevel = 'critical' | 'high' | 'moderate' | 'low';

export interface PlagiarismMatchDetail {
  targetUid: string;
  targetName: string;
  targetEmail: string;
  targetSubmissionId: string;
  /** % no modo Arquivo Completo / Origem do Arquivo (desconsiderando enunciados na %) */
  fullFileSimilarity: number;
  /** % no modo Somente Conteúdo (resposta a resposta exata/quase-exata por questão) */
  answersOnlySimilarity: number;
  /** Linhas de código do aluno idênticas na exata mesma linha 1-based */
  sameExactLineContentCount: number;
  /** Quantidade de respostas em questão com igualdade exata (100%) */
  exactMatchCount: number;
  /** Quantidade de respostas em questão quase idênticas (>=95% e <100%) */
  nearExactMatchCount: number;
  /** Total de questões efetivamente respondidas pelo aluno base */
  totalAnsweredA: number;
  /** Números (1-based) das questões idênticas (100%) */
  exactMatchedQuestions: number[];
  /** Números (1-based) das questões quase idênticas (>=95%) */
  nearExactMatchedQuestions: number[];
  /** Quantidade de lacunas/espaçamentos ou deslocamentos de âncora coincidentes */
  structuralMatchesCount: number;
  // Aliases legados mantidos por compatibilidade com componentes/testes
  identicalFullLinesCount: number;
  identicalAnswerLinesCount: number;
}

export interface StudentPlagiarismRow {
  studentUid: string;
  studentName: string;
  studentEmail: string;
  submissionId: string;
  submittedAt: string | null;
  totalFullLines: number;
  totalContentLines: number;
  totalAnswerQuestions: number;
  hasAnswers: boolean;
  fullFileBestMatch: PlagiarismMatchDetail | null;
  answersOnlyBestMatch: PlagiarismMatchDetail | null;
  highestRisk: PlagiarismRiskLevel;
}

export interface ExamPlagiarismReport {
  examSessionId: string;
  examLabel: string;
  analyzedStudentsCount: number;
  criticalCount: number;
  highCount: number;
  averageAnswersSimilarity: number;
  averageFullFileSimilarity: number;
  rows: StudentPlagiarismRow[];
}

export type AnnotatedLineKind = 'prompt' | 'blank' | 'content';
export type AnnotatedLineMatchType =
  | 'exact_same_line'
  | 'exact_shifted'
  | 'blank_same_pos'
  | 'prompt_ignored'
  | 'none';

export interface AnnotatedFullLine {
  lineNumber: number; // 1-based
  text: string;
  kind: AnnotatedLineKind;
  matchType: AnnotatedLineMatchType;
  counterpartLineNumber?: number;
}

export type QuestionComparisonStatus = 'exact' | 'near_exact' | 'different' | 'empty';

export interface QuestionComparisonItem {
  questionNumber: number;
  label: string;
  status: QuestionComparisonStatus;
  similarity: number; // 0..100
  sqlA: string;
  sqlB: string;
}

export interface PairwisePlagiarismDiff {
  fullFileSimilarity: number;
  answersOnlySimilarity: number;
  sameExactLineContentCount: number;
  structuralMatchesCount: number;
  exactMatchCount: number;
  nearExactMatchCount: number;
  exactMatchedQuestions: number[];
  nearExactMatchedQuestions: number[];
  questionComparisons: QuestionComparisonItem[];
  annotatedFullLinesA: AnnotatedFullLine[];
  annotatedFullLinesB: AnnotatedFullLine[];
  // Compatibilidade legada
  fullLinesA: string[];
  fullLinesB: string[];
  matchedFullLinesA: Set<number>;
  matchedFullLinesB: Set<number>;
  answerLinesA: string[];
  answerLinesB: string[];
  matchedAnswerLinesA: Set<number>;
  matchedAnswerLinesB: Set<number>;
}

const SYSTEM_WRAPPER_REGEX = /^--\s*(?:===\s*ABA:\s*.+?===|\[SQLEDITOR-SEAL-V\d+\].*)$/i;
const BOILERPLATE_SQL_REGEX = /^(?:CREATE\s+DATABASE|DROP\s+DATABASE|USE\s+[`"\w]+)\b/i;
const DECORATIVE_COMMENT_REGEX = /^(--|#|\/\/)\s*[=\-_*~#]{3,}\s*$/;
const FILE_HEADER_COMMENT_REGEX =
  /^(--|#|\/\/)\s*(?:AVALIAÇÃO|BANCO DE DADOS|CONTEÚDO|SGBD|PARTE\s+\d+|Especificações técnicas|Demandas reais|Enunciado\s*:)/i;
const QUESTION_MARKER_REGEX =
  /^\s*(?:--|#|\/\/|\/\*)\s*(?:(?:quest[aã]o|exerc[ií]cio|item|q)\s*[#.:º°-]?\s*(\d{1,3})\b|(\d{1,3})\s*(?:[)\]:]|(?:\.(?:\s|$))|(?:\-\s)))/i;

export function getPlagiarismRiskLevel(score: number): PlagiarismRiskLevel {
  if (score >= 85) return 'critical';
  if (score >= 70) return 'high';
  if (score >= 45) return 'moderate';
  return 'low';
}

function roundPercent(ratio: number): number {
  return Math.max(0, Math.min(100, Math.round(ratio * 1000) / 10));
}

function splitCleanRawLines(rawSql: string): string[] {
  const normalized = (rawSql || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized
    .split('\n')
    .filter((line) => !SYSTEM_WRAPPER_REGEX.test(line.trim()));
  while (lines.length > 1 && lines[lines.length - 1].trim() === '') {
    lines.pop();
  }
  return lines;
}

/**
 * Normaliza uma resposta SQL para comparação rigorosa mantendo maiúsculas/minúsculas originais
 * de aliases, strings e identificadores, removendo apenas espaços extras, quebras de linha e ';' final.
 */
export function normalizeAnswerStrict(sql: string): string {
  return (sql || '')
    .replace(/\s+/g, ' ')
    .replace(/;\s*$/, '')
    .trim();
}

function levenshteinSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return 0;
  const maxLen = Math.max(m, n);
  if (Math.abs(m - n) / maxLen > 0.12) {
    // Atalho rápido se diferença de tamanho já impede >= 95%
    return 1 - Math.abs(m - n) / maxLen;
  }

  let prev = new Uint16Array(n + 1);
  let curr = new Uint16Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return 1 - prev[n] / maxLen;
}

function buildTemplateAndPromptContext(
  examTemplateSql: string | undefined,
  allSubmissions: SavedScriptItem[]
): {
  templateTrimmedSet: Set<string>;
  templateAnchorLineMap: Map<number, number>; // questionNumber -> 1-based line in template
} {
  const templateTrimmedSet = new Set<string>();
  const templateAnchorLineMap = new Map<number, number>();

  if (examTemplateSql && examTemplateSql.trim()) {
    const tLines = splitCleanRawLines(examTemplateSql);
    tLines.forEach((rawLine, idx) => {
      const t = rawLine.trim();
      if (!t) return;
      templateTrimmedSet.add(t);
      const qm = t.match(QUESTION_MARKER_REGEX);
      if (qm) {
        const qNum = Number(qm[1] || qm[2]);
        if (qNum >= 1 && qNum <= 50 && !templateAnchorLineMap.has(qNum)) {
          templateAnchorLineMap.set(qNum, idx + 1);
        }
      }
    });
  }

  // Também identifica linhas idênticas compartilhadas por >= 40% da turma como enunciados/cabeçalhos do modelo
  if (allSubmissions.length >= 3) {
    const docFreq = new Map<string, number>();
    for (const sub of allSubmissions) {
      const uniqueLines = new Set<string>();
      for (const ln of splitCleanRawLines(sub.content || '')) {
        const t = ln.trim();
        if (!t) continue;
        if (t.startsWith('--') || t.startsWith('/*') || t.startsWith('*') || t.startsWith('#') || BOILERPLATE_SQL_REGEX.test(t)) {
          uniqueLines.add(t);
        }
      }
      uniqueLines.forEach((t) => docFreq.set(t, (docFreq.get(t) || 0) + 1));
    }
    const threshold = Math.max(2, Math.ceil(allSubmissions.length * 0.4));
    docFreq.forEach((count, t) => {
      if (count >= threshold) {
        templateTrimmedSet.add(t);
      }
    });
  }

  return { templateTrimmedSet, templateAnchorLineMap };
}

function classifyLine(line: string, templateTrimmedSet: Set<string>): AnnotatedLineKind {
  const trimmed = line.trim();
  if (!trimmed) return 'blank';
  if (
    DECORATIVE_COMMENT_REGEX.test(trimmed) ||
    FILE_HEADER_COMMENT_REGEX.test(trimmed) ||
    BOILERPLATE_SQL_REGEX.test(trimmed)
  ) {
    return 'prompt';
  }
  if (templateTrimmedSet.has(trimmed)) {
    return 'prompt';
  }
  if (QUESTION_MARKER_REGEX.test(trimmed)) {
    return 'prompt';
  }
  return 'content';
}

function extractPerQuestionAnswers(submission: SavedScriptItem): Map<number, string> {
  const map = new Map<number, string>();

  // 1. Prioriza cortes já avaliados em autoGradeDetails.items quando presentes
  const items = submission.autoGradeDetails?.items;
  if (items && items.length > 0) {
    let anyPopulated = false;
    items.forEach((it, idx) => {
      const clean = stripSqlComments(it.studentSqlClean || '');
      const filtered = clean
        .split('\n')
        .filter((l) => !BOILERPLATE_SQL_REGEX.test(l.trim()))
        .join(' ');
      const norm = normalizeAnswerStrict(filtered);
      if (norm.length >= 6) {
        anyPopulated = true;
        map.set(idx + 1, norm);
      }
    });
    if (anyPopulated) return map;
  }

  // 2. Fallback por âncoras explícitas (-- 1., -- 2., ...) diretamente no script original
  const rawLines = splitCleanRawLines(submission.content || '');
  const anchors: Array<{ qNum: number; idx: number }> = [];
  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    const m = trimmed.match(QUESTION_MARKER_REGEX);
    if (m) {
      const qNum = Number(m[1] || m[2]);
      if (qNum >= 1 && qNum <= 50) {
        if (anchors.length === 0 || qNum > anchors[anchors.length - 1].qNum) {
          anchors.push({ qNum, idx: i });
        }
      }
    }
  }

  if (anchors.length > 0) {
    const nonLastPopulated = anchors.slice(0, -1).some((a, i) => {
      const slice = rawLines.slice(a.idx, anchors[i + 1].idx).join('\n');
      const cleaned = stripSqlComments(slice)
        .split('\n')
        .filter((l) => !BOILERPLATE_SQL_REGEX.test(l.trim()))
        .join(' ');
      return normalizeAnswerStrict(cleaned).length >= 6;
    });

    if (nonLastPopulated || anchors.length === 1) {
      for (let i = 0; i < anchors.length; i++) {
        const start = anchors[i].idx;
        const end = i + 1 < anchors.length ? anchors[i + 1].idx : rawLines.length;
        const slice = rawLines.slice(start, end).join('\n');
        const cleaned = stripSqlComments(slice)
          .split('\n')
          .filter((l) => !BOILERPLATE_SQL_REGEX.test(l.trim()))
          .join(' ');
        const norm = normalizeAnswerStrict(cleaned);
        if (norm.length >= 6) {
          map.set(anchors[i].qNum, norm);
        }
      }
      return map;
    }
  }

  // 3. Fallback sem âncoras: separa por instruções SQL
  const stripped = stripSqlComments(rawLines.join('\n'));
  const stmts = parseSqlStatementsWithRanges(stripped)
    .map((s) => normalizeAnswerStrict(s.text))
    .filter((t) => t.length >= 6 && !BOILERPLATE_SQL_REGEX.test(t));
  stmts.forEach((st, idx) => {
    map.set(idx + 1, st);
  });
  return map;
}

interface PreparedStudentSignature {
  uid: string;
  name: string;
  email: string;
  submissionId: string;
  submittedAt: string | null;
  fullLines: string[];
  lineKinds: AnnotatedLineKind[];
  contentLines: Array<{ lineNumber: number; text: string }>; // trimEnd preservado
  blankLineNumbers: Set<number>;
  anchorPositions: Map<number, number>; // qNum -> 1-based lineNumber
  answersByQuestion: Map<number, string>;
  hasAnswers: boolean;
}

function prepareSignature(
  params: {
    uid: string;
    name: string;
    email: string;
    submission: SavedScriptItem;
  },
  templateTrimmedSet: Set<string>
): PreparedStudentSignature {
  const fullLines = splitCleanRawLines(params.submission.content || '');
  const lineKinds: AnnotatedLineKind[] = [];
  const contentLines: Array<{ lineNumber: number; text: string }> = [];
  const blankLineNumbers = new Set<number>();
  const anchorPositions = new Map<number, number>();

  for (let i = 0; i < fullLines.length; i++) {
    const lineNum = i + 1;
    const raw = fullLines[i];
    const kind = classifyLine(raw, templateTrimmedSet);
    lineKinds.push(kind);

    if (kind === 'blank') {
      blankLineNumbers.add(lineNum);
    } else if (kind === 'content') {
      contentLines.push({ lineNumber: lineNum, text: raw.trimEnd() });
    }

    const qm = raw.trim().match(QUESTION_MARKER_REGEX);
    if (qm) {
      const qNum = Number(qm[1] || qm[2]);
      if (qNum >= 1 && qNum <= 50 && !anchorPositions.has(qNum)) {
        anchorPositions.set(qNum, lineNum);
      }
    }
  }

  const answersByQuestion = extractPerQuestionAnswers(params.submission);
  const totalAnswerChars = Array.from(answersByQuestion.values()).reduce(
    (acc, val) => acc + val.replace(/\s+/g, '').length,
    0
  );

  return {
    uid: params.uid,
    name: params.name,
    email: params.email,
    submissionId: params.submission.id,
    submittedAt: params.submission.submittedAt || params.submission.createdAt || null,
    fullLines,
    lineKinds,
    contentLines,
    blankLineNumbers,
    anchorPositions,
    answersByQuestion,
    hasAnswers: answersByQuestion.size > 0 && totalAnswerChars >= 8,
  };
}

function computeStringsLcs(linesA: string[], linesB: string[]): number {
  const m = linesA.length;
  const n = linesB.length;
  if (m === 0 || n === 0) return 0;
  let prev = new Uint16Array(n + 1);
  let curr = new Uint16Array(n + 1);
  for (let i = 1; i <= m; i++) {
    const a = linesA[i - 1];
    for (let j = 1; j <= n; j++) {
      if (a === linesB[j - 1]) {
        curr[j] = prev[j - 1] + 1;
      } else {
        curr[j] = prev[j] >= curr[j - 1] ? prev[j] : curr[j - 1];
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
    curr.fill(0);
  }
  return prev[n];
}

function computePairMetrics(
  sigA: PreparedStudentSignature,
  sigB: PreparedStudentSignature,
  templateAnchorLineMap: Map<number, number>,
  includeLineAnnotations = false
) {
  // --- MODO 1: Rastreio de Arquivo / Origem (desconsidera linhas de enunciado na %) ---
  const mapContentBByLine = new Map<number, string>();
  const mapContentBLinesByText = new Map<string, number[]>();
  sigB.contentLines.forEach((c) => {
    mapContentBByLine.set(c.lineNumber, c.text);
    const list = mapContentBLinesByText.get(c.text) || [];
    list.push(c.lineNumber);
    mapContentBLinesByText.set(c.text, list);
  });

  let sameExactLineContentCount = 0;
  let shiftedExactLineCount = 0;
  const exactLineMatchSetA = new Set<number>();
  const exactLineMatchSetB = new Set<number>();
  const shiftedMatchMapA = new Map<number, number>();
  const shiftedMatchMapB = new Map<number, number>();

  for (const itemA of sigA.contentLines) {
    const bTextAtSameLine = mapContentBByLine.get(itemA.lineNumber);
    if (bTextAtSameLine !== undefined && bTextAtSameLine === itemA.text) {
      sameExactLineContentCount++;
      exactLineMatchSetA.add(itemA.lineNumber);
      exactLineMatchSetB.add(itemA.lineNumber);
    } else {
      const otherOccurrences = mapContentBLinesByText.get(itemA.text);
      if (otherOccurrences && otherOccurrences.length > 0) {
        const nearest = otherOccurrences.reduce((best, cand) =>
          Math.abs(cand - itemA.lineNumber) < Math.abs(best - itemA.lineNumber) ? cand : best
        );
        if (Math.abs(nearest - itemA.lineNumber) <= 5) {
          shiftedExactLineCount++;
          shiftedMatchMapA.set(itemA.lineNumber, nearest);
          shiftedMatchMapB.set(nearest, itemA.lineNumber);
        }
      }
    }
  }

  // Fingerprints de posição: âncoras deslocadas do modelo que caíram na mesma linha + brancos coincidentes entre conteúdo
  let shiftedAnchorsPresent = 0;
  let matchingShiftedAnchorPos = 0;
  sigA.anchorPositions.forEach((lineA, qNum) => {
    const tmplLine = templateAnchorLineMap.get(qNum);
    const lineB = sigB.anchorPositions.get(qNum);
    if (lineB !== undefined && (!tmplLine || lineA !== tmplLine || lineB !== tmplLine)) {
      shiftedAnchorsPresent++;
      if (lineA === lineB) {
        matchingShiftedAnchorPos++;
      }
    }
  });

  // Contagem de linhas em branco coincidentes na mesma posição (apenas quando há linhas de conteúdo próximas)
  const lastContentLineA =
    sigA.contentLines.length > 0 ? sigA.contentLines[sigA.contentLines.length - 1].lineNumber : 0;
  const firstContentLineA =
    sigA.contentLines.length > 0 ? sigA.contentLines[0].lineNumber : 0;
  const blankInContentSpanA: number[] = [];
  const blankMatchSet = new Set<number>();
  sigA.blankLineNumbers.forEach((ln) => {
    if (ln >= firstContentLineA && ln <= lastContentLineA) {
      blankInContentSpanA.push(ln);
      if (sigB.blankLineNumbers.has(ln)) {
        blankMatchSet.add(ln);
      }
    }
  });

  const denomContent =
    (sigA.contentLines.length + sigB.contentLines.length) / 2 || 1;
  const sameLineRatio =
    sigA.hasAnswers && sigB.hasAnswers
      ? Math.min(1, (sameExactLineContentCount + 0.65 * shiftedExactLineCount) / denomContent)
      : 0;

  const lcsContentCount =
    sigA.hasAnswers && sigB.hasAnswers
      ? computeStringsLcs(
          sigA.contentLines.map((c) => c.text),
          sigB.contentLines.map((c) => c.text)
        )
      : 0;
  const lcsContentRatio =
    sigA.hasAnswers && sigB.hasAnswers
      ? (2 * lcsContentCount) / (sigA.contentLines.length + sigB.contentLines.length)
      : 0;

  const anchorRatio =
    shiftedAnchorsPresent > 0 ? matchingShiftedAnchorPos / shiftedAnchorsPresent : 0;
  const blankPosRatio =
    blankInContentSpanA.length > 0 && sameLineRatio + lcsContentRatio > 0
      ? blankMatchSet.size / Math.max(1, blankInContentSpanA.length)
      : 0;
  const structuralRatio =
    shiftedAnchorsPresent > 0 ? 0.55 * anchorRatio + 0.45 * blankPosRatio : blankPosRatio * 0.7;

  const fullFileSimilarity =
    sigA.hasAnswers && sigB.hasAnswers
      ? roundPercent(0.45 * sameLineRatio + 0.3 * structuralRatio + 0.25 * lcsContentRatio)
      : 0;

  const structuralMatchesCount = matchingShiftedAnchorPos + blankMatchSet.size;

  // --- MODO 2: Somente Conteúdo (Resposta a Resposta Q1..QN) ---
  const allQuestionNums = Array.from(
    new Set([...sigA.answersByQuestion.keys(), ...sigB.answersByQuestion.keys()])
  ).sort((a, b) => a - b);

  let exactMatchCount = 0;
  let nearExactMatchCount = 0;
  const exactMatchedQuestions: number[] = [];
  const nearExactMatchedQuestions: number[] = [];
  const questionComparisons: QuestionComparisonItem[] = [];

  for (const qNum of allQuestionNums) {
    const sqlA = sigA.answersByQuestion.get(qNum) || '';
    const sqlB = sigB.answersByQuestion.get(qNum) || '';
    if (!sqlA || !sqlB) {
      questionComparisons.push({
        questionNumber: qNum,
        label: `Q${qNum}`,
        status: 'empty',
        similarity: 0,
        sqlA,
        sqlB,
      });
      continue;
    }

    if (sqlA === sqlB) {
      exactMatchCount++;
      exactMatchedQuestions.push(qNum);
      questionComparisons.push({
        questionNumber: qNum,
        label: `Q${qNum}`,
        status: 'exact',
        similarity: 100,
        sqlA,
        sqlB,
      });
    } else {
      const sim = levenshteinSimilarity(sqlA, sqlB);
      if (sim >= 0.95) {
        nearExactMatchCount++;
        nearExactMatchedQuestions.push(qNum);
        questionComparisons.push({
          questionNumber: qNum,
          label: `Q${qNum}`,
          status: 'near_exact',
          similarity: roundPercent(sim),
          sqlA,
          sqlB,
        });
      } else {
        questionComparisons.push({
          questionNumber: qNum,
          label: `Q${qNum}`,
          status: 'different',
          similarity: roundPercent(sim),
          sqlA,
          sqlB,
        });
      }
    }
  }

  const totalAnsweredA = sigA.answersByQuestion.size;
  const answersOnlySimilarity =
    sigA.hasAnswers && sigB.hasAnswers && totalAnsweredA > 0
      ? roundPercent((exactMatchCount + 0.85 * nearExactMatchCount) / totalAnsweredA)
      : 0;

  let annotatedFullLinesA: AnnotatedFullLine[] = [];
  let annotatedFullLinesB: AnnotatedFullLine[] = [];
  if (includeLineAnnotations) {
    annotatedFullLinesA = sigA.fullLines.map((text, idx) => {
      const ln = idx + 1;
      const kind = sigA.lineKinds[idx];
      let matchType: AnnotatedLineMatchType = 'none';
      let counterpartLineNumber: number | undefined;
      if (kind === 'prompt') {
        matchType = 'prompt_ignored';
      } else if (kind === 'blank') {
        if (blankMatchSet.has(ln)) {
          matchType = 'blank_same_pos';
          counterpartLineNumber = ln;
        }
      } else {
        if (exactLineMatchSetA.has(ln)) {
          matchType = 'exact_same_line';
          counterpartLineNumber = ln;
        } else if (shiftedMatchMapA.has(ln)) {
          matchType = 'exact_shifted';
          counterpartLineNumber = shiftedMatchMapA.get(ln);
        }
      }
      return { lineNumber: ln, text, kind, matchType, counterpartLineNumber };
    });

    annotatedFullLinesB = sigB.fullLines.map((text, idx) => {
      const ln = idx + 1;
      const kind = sigB.lineKinds[idx];
      let matchType: AnnotatedLineMatchType = 'none';
      let counterpartLineNumber: number | undefined;
      if (kind === 'prompt') {
        matchType = 'prompt_ignored';
      } else if (kind === 'blank') {
        if (blankMatchSet.has(ln)) {
          matchType = 'blank_same_pos';
          counterpartLineNumber = ln;
        }
      } else {
        if (exactLineMatchSetB.has(ln)) {
          matchType = 'exact_same_line';
          counterpartLineNumber = ln;
        } else if (shiftedMatchMapB.has(ln)) {
          matchType = 'exact_shifted';
          counterpartLineNumber = shiftedMatchMapB.get(ln);
        }
      }
      return { lineNumber: ln, text, kind, matchType, counterpartLineNumber };
    });
  }

  return {
    fullFileSimilarity,
    answersOnlySimilarity,
    sameExactLineContentCount,
    structuralMatchesCount,
    exactMatchCount,
    nearExactMatchCount,
    totalAnsweredA,
    exactMatchedQuestions,
    nearExactMatchedQuestions,
    questionComparisons,
    annotatedFullLinesA,
    annotatedFullLinesB,
  };
}

function buildPreparedSignatures(
  examProcess: ExamProcessForAnalytics,
  examTemplateSql?: string
) {
  const groups = examProcess.studentGroups || [];
  const rawSubs = groups.map((g) => g.latest);
  const { templateTrimmedSet, templateAnchorLineMap } = buildTemplateAndPromptContext(
    examTemplateSql,
    rawSubs
  );
  const signatures = groups.map((g) =>
    prepareSignature(
      {
        uid: g.studentUid,
        name: formatStudentDisplayName(g.studentName, g.studentEmail),
        email: g.studentEmail || '',
        submission: g.latest,
      },
      templateTrimmedSet
    )
  );
  return { signatures, templateAnchorLineMap };
}

/**
 * Executa auditoria cruzada de plágio entre todos os alunos da avaliação nos dois modos:
 * 1. Origem / Arquivo Completo (sem contar enunciados na %, rastreando posição de linhas e espaçamentos);
 * 2. Somente Conteúdo (resposta a resposta Q1..QN exata/quase-exata).
 */
export function analyzeExamPlagiarism(
  examProcess: ExamProcessForAnalytics,
  examTemplateSql?: string
): ExamPlagiarismReport {
  const { signatures, templateAnchorLineMap } = buildPreparedSignatures(
    examProcess,
    examTemplateSql
  );

  const n = signatures.length;
  const rows: StudentPlagiarismRow[] = signatures.map((sigA, i) => {
    let bestFull: PlagiarismMatchDetail | null = null;
    let bestAns: PlagiarismMatchDetail | null = null;

    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const sigB = signatures[j];
      const m = computePairMetrics(sigA, sigB, templateAnchorLineMap, false);

      const candidateDetail: PlagiarismMatchDetail = {
        targetUid: sigB.uid,
        targetName: sigB.name,
        targetEmail: sigB.email,
        targetSubmissionId: sigB.submissionId,
        fullFileSimilarity: m.fullFileSimilarity,
        answersOnlySimilarity: m.answersOnlySimilarity,
        sameExactLineContentCount: m.sameExactLineContentCount,
        exactMatchCount: m.exactMatchCount,
        nearExactMatchCount: m.nearExactMatchCount,
        totalAnsweredA: m.totalAnsweredA,
        exactMatchedQuestions: m.exactMatchedQuestions,
        nearExactMatchedQuestions: m.nearExactMatchedQuestions,
        structuralMatchesCount: m.structuralMatchesCount,
        identicalFullLinesCount: m.sameExactLineContentCount,
        identicalAnswerLinesCount: m.exactMatchCount + m.nearExactMatchCount,
      };

      if (
        !bestFull ||
        candidateDetail.fullFileSimilarity > bestFull.fullFileSimilarity ||
        (candidateDetail.fullFileSimilarity === bestFull.fullFileSimilarity &&
          candidateDetail.answersOnlySimilarity > bestFull.answersOnlySimilarity)
      ) {
        bestFull = candidateDetail;
      }

      if (
        !bestAns ||
        candidateDetail.answersOnlySimilarity > bestAns.answersOnlySimilarity ||
        (candidateDetail.answersOnlySimilarity === bestAns.answersOnlySimilarity &&
          candidateDetail.fullFileSimilarity > bestAns.fullFileSimilarity)
      ) {
        bestAns = candidateDetail;
      }
    }

    const ansSim = sigA.hasAnswers ? bestAns?.answersOnlySimilarity ?? 0 : 0;
    const fullSim = sigA.hasAnswers ? bestFull?.fullFileSimilarity ?? 0 : 0;
    const riskScore = Math.max(ansSim, fullSim);

    return {
      studentUid: sigA.uid,
      studentName: sigA.name,
      studentEmail: sigA.email,
      submissionId: sigA.submissionId,
      submittedAt: sigA.submittedAt,
      totalFullLines: sigA.fullLines.length,
      totalContentLines: sigA.contentLines.length,
      totalAnswerQuestions: sigA.answersByQuestion.size,
      hasAnswers: sigA.hasAnswers,
      fullFileBestMatch: bestFull,
      answersOnlyBestMatch: bestAns,
      highestRisk: getPlagiarismRiskLevel(riskScore),
    };
  });

  rows.sort((a, b) => {
    const peakB = Math.max(
      b.answersOnlyBestMatch?.answersOnlySimilarity ?? 0,
      b.fullFileBestMatch?.fullFileSimilarity ?? 0
    );
    const peakA = Math.max(
      a.answersOnlyBestMatch?.answersOnlySimilarity ?? 0,
      a.fullFileBestMatch?.fullFileSimilarity ?? 0
    );
    if (Math.abs(peakB - peakA) > 0.05) return peakB - peakA;
    return compareNamesPtBr(a.studentName, b.studentName);
  });

  const criticalCount = rows.filter((r) => r.highestRisk === 'critical').length;
  const highCount = rows.filter((r) => r.highestRisk === 'high').length;
  const sumAns = rows.reduce((acc, r) => acc + (r.answersOnlyBestMatch?.answersOnlySimilarity ?? 0), 0);
  const sumFull = rows.reduce((acc, r) => acc + (r.fullFileBestMatch?.fullFileSimilarity ?? 0), 0);

  return {
    examSessionId: examProcess.id,
    examLabel: examProcess.label,
    analyzedStudentsCount: n,
    criticalCount,
    highCount,
    averageAnswersSimilarity: n > 0 ? Math.round((sumAns / n) * 10) / 10 : 0,
    averageFullFileSimilarity: n > 0 ? Math.round((sumFull / n) * 10) / 10 : 0,
    rows,
  };
}

/**
 * Ranqueia todos os colegas de turma em relação ao Aluno X para comparação livre X × Y / Z.
 */
export function rankAllPeersForStudent(
  examProcess: ExamProcessForAnalytics,
  studentUid: string,
  examTemplateSql?: string
): PlagiarismMatchDetail[] {
  const { signatures, templateAnchorLineMap } = buildPreparedSignatures(
    examProcess,
    examTemplateSql
  );
  const sigA = signatures.find((s) => s.uid === studentUid);
  if (!sigA) return [];

  const peers: PlagiarismMatchDetail[] = [];
  for (const sigB of signatures) {
    if (sigB.uid === studentUid) continue;
    const m = computePairMetrics(sigA, sigB, templateAnchorLineMap, false);
    peers.push({
      targetUid: sigB.uid,
      targetName: sigB.name,
      targetEmail: sigB.email,
      targetSubmissionId: sigB.submissionId,
      fullFileSimilarity: m.fullFileSimilarity,
      answersOnlySimilarity: m.answersOnlySimilarity,
      sameExactLineContentCount: m.sameExactLineContentCount,
      exactMatchCount: m.exactMatchCount,
      nearExactMatchCount: m.nearExactMatchCount,
      totalAnsweredA: m.totalAnsweredA,
      exactMatchedQuestions: m.exactMatchedQuestions,
      nearExactMatchedQuestions: m.nearExactMatchedQuestions,
      structuralMatchesCount: m.structuralMatchesCount,
      identicalFullLinesCount: m.sameExactLineContentCount,
      identicalAnswerLinesCount: m.exactMatchCount + m.nearExactMatchCount,
    });
  }

  return peers.sort((a, b) => {
    const peakB = Math.max(b.answersOnlySimilarity, b.fullFileSimilarity);
    const peakA = Math.max(a.answersOnlySimilarity, a.fullFileSimilarity);
    if (Math.abs(peakB - peakA) > 0.05) return peakB - peakA;
    return compareNamesPtBr(a.targetName, b.targetName);
  });
}

/**
 * Gera comparação visual detalhada entre duas entregas (Resposta a Resposta + Rastreio de Arquivo).
 */
export function computePairwisePlagiarismDiff(
  sqlA: string,
  sqlB: string,
  options?: {
    examTemplateSql?: string;
    submissionA?: SavedScriptItem;
    submissionB?: SavedScriptItem;
  }
): PairwisePlagiarismDiff {
  const subA = options?.submissionA || ({ id: 'A', content: sqlA } as SavedScriptItem);
  const subB = options?.submissionB || ({ id: 'B', content: sqlB } as SavedScriptItem);
  const { templateTrimmedSet, templateAnchorLineMap } = buildTemplateAndPromptContext(
    options?.examTemplateSql,
    [subA, subB]
  );

  const sigA = prepareSignature({ uid: 'A', name: 'A', email: '', submission: subA }, templateTrimmedSet);
  const sigB = prepareSignature({ uid: 'B', name: 'B', email: '', submission: subB }, templateTrimmedSet);

  const m = computePairMetrics(sigA, sigB, templateAnchorLineMap, true);

  const matchedFullLinesA = new Set<number>();
  const matchedFullLinesB = new Set<number>();
  m.annotatedFullLinesA.forEach((l, idx) => {
    if (l.matchType === 'exact_same_line' || l.matchType === 'exact_shifted') {
      matchedFullLinesA.add(idx);
    }
  });
  m.annotatedFullLinesB.forEach((l, idx) => {
    if (l.matchType === 'exact_same_line' || l.matchType === 'exact_shifted') {
      matchedFullLinesB.add(idx);
    }
  });

  const matchedAnsSet = new Set<number>();
  const ansLinesA: string[] = [];
  const ansLinesB: string[] = [];
  m.questionComparisons.forEach((qc, idx) => {
    ansLinesA.push(qc.sqlA);
    ansLinesB.push(qc.sqlB);
    if (qc.status === 'exact' || qc.status === 'near_exact') {
      matchedAnsSet.add(idx);
    }
  });

  return {
    fullFileSimilarity: m.fullFileSimilarity,
    answersOnlySimilarity: m.answersOnlySimilarity,
    sameExactLineContentCount: m.sameExactLineContentCount,
    structuralMatchesCount: m.structuralMatchesCount,
    exactMatchCount: m.exactMatchCount,
    nearExactMatchCount: m.nearExactMatchCount,
    exactMatchedQuestions: m.exactMatchedQuestions,
    nearExactMatchedQuestions: m.nearExactMatchedQuestions,
    questionComparisons: m.questionComparisons,
    annotatedFullLinesA: m.annotatedFullLinesA,
    annotatedFullLinesB: m.annotatedFullLinesB,
    fullLinesA: sigA.fullLines,
    fullLinesB: sigB.fullLines,
    matchedFullLinesA,
    matchedFullLinesB,
    answerLinesA: ansLinesA,
    answerLinesB: ansLinesB,
    matchedAnswerLinesA: matchedAnsSet,
    matchedAnswerLinesB: matchedAnsSet,
  };
}
