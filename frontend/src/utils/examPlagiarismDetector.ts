import { stripSqlComments } from '../services/autoGraderService';
import { compareNamesPtBr, formatStudentDisplayName } from './studentNameFormatter';
import type { ExamProcessForAnalytics } from './examAnalytics';
import type { SavedScriptItem } from '../types';

export type PlagiarismRiskLevel = 'critical' | 'high' | 'moderate' | 'low';

export interface PlagiarismMatchDetail {
  targetUid: string;
  targetName: string;
  targetEmail: string;
  targetSubmissionId: string;
  fullFileSimilarity: number; // 0 a 100 (1 casa decimal)
  answersOnlySimilarity: number; // 0 a 100 (1 casa decimal)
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
  totalAnswerLines: number;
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

export interface PairwisePlagiarismDiff {
  fullFileSimilarity: number;
  answersOnlySimilarity: number;
  fullLinesA: string[];
  fullLinesB: string[];
  matchedFullLinesA: Set<number>; // 0-based indices
  matchedFullLinesB: Set<number>; // 0-based indices
  answerLinesA: string[];
  answerLinesB: string[];
  matchedAnswerLinesA: Set<number>; // 0-based indices
  matchedAnswerLinesB: Set<number>; // 0-based indices
}

const SYSTEM_WRAPPER_REGEX = /^--\s*(?:===\s*ABA:\s*.+?===|\[SQLEDITOR-SEAL-V\d+\].*)$/i;
const BOILERPLATE_SQL_REGEX = /^(?:CREATE\s+DATABASE|DROP\s+DATABASE|USE\s+[`"\w]+)\b/i;

/**
 * Classifica o percentual de similaridade em faixas de risco pedagógico.
 */
export function getPlagiarismRiskLevel(score: number): PlagiarismRiskLevel {
  if (score >= 85) return 'critical';
  if (score >= 70) return 'high';
  if (score >= 45) return 'moderate';
  return 'low';
}

/**
 * Prepara linhas do arquivo completo preservando enunciados, comentários,
 * indentação e linhas em branco (remove apenas selos/marcadores de aba gerados pelo sistema).
 */
export function prepareFullFileLines(rawSql: string): string[] {
  const normalized = (rawSql || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const kept = lines.filter((line) => !SYSTEM_WRAPPER_REGEX.test(line.trim()));
  // Trim apenas de linhas em branco sobrando no extremo final para não distorcer comparação
  while (kept.length > 0 && kept[kept.length - 1].trim() === '' && kept.length > 1) {
    kept.pop();
  }
  return kept;
}

/**
 * Extrai somente o conteúdo das respostas SQL do aluno, eliminando enunciados/comentários,
 * linhas em branco e declarações USE/CREATE DATABASE iniciais.
 */
export function prepareAnswersOnlyLines(rawSql: string): string[] {
  const normalized = (rawSql || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const withoutWrappers = normalized
    .split('\n')
    .filter((line) => !SYSTEM_WRAPPER_REGEX.test(line.trim()))
    .join('\n');

  const noComments = stripSqlComments(withoutWrappers);
  if (!noComments) return [];

  return noComments
    .split('\n')
    .map((ln) => ln.replace(/\s+/g, ' ').trim())
    .filter((ln) => ln.length > 0 && !BOILERPLATE_SQL_REGEX.test(ln));
}

function tokenizeSqlForShingles(text: string): string[] {
  const matches = text
    .toLowerCase()
    .match(/'[^']*'|`[^`]*`|[a-zA-ZÀ-ÿ_][a-zA-ZÀ-ÿ0-9_]*|\d+(?:\.\d+)?|[(),.;=<>!+\-*/]/g);
  return matches || [];
}

function buildNGramCounts(items: string[], n: number): Map<string, number> {
  const map = new Map<string, number>();
  if (items.length === 0) return map;
  if (items.length <= n) {
    const key = items.join('\u0001');
    map.set(key, 1);
    return map;
  }
  for (let i = 0; i <= items.length - n; i++) {
    const key = items.slice(i, i + n).join('\u0001');
    map.set(key, (map.get(key) || 0) + 1);
  }
  return map;
}

function buildCharShingleCounts(text: string, n: number): Map<string, number> {
  const map = new Map<string, number>();
  if (!text) return map;
  if (text.length <= n) {
    map.set(text, 1);
    return map;
  }
  for (let i = 0; i <= text.length - n; i++) {
    const gram = text.slice(i, i + n);
    map.set(gram, (map.get(gram) || 0) + 1);
  }
  return map;
}

function diceCoefficientFromCounts(a: Map<string, number>, b: Map<string, number>): number {
  let totalA = 0;
  let totalB = 0;
  a.forEach((v) => {
    totalA += v;
  });
  b.forEach((v) => {
    totalB += v;
  });
  if (totalA === 0 && totalB === 0) return 0;
  if (totalA === 0 || totalB === 0) return 0;

  let intersection = 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  smaller.forEach((countA, key) => {
    const countB = larger.get(key);
    if (countB) {
      intersection += Math.min(countA, countB);
    }
  });

  return (2 * intersection) / (totalA + totalB);
}

/**
 * Calcula LCS (Maior Subsequência Comum) entre vetores de linhas e devolve os índices exatos pareados.
 */
function computeLineLcs(linesA: string[], linesB: string[]): {
  matchedCount: number;
  ratio: number;
  matchedIndicesA: Set<number>;
  matchedIndicesB: Set<number>;
} {
  const m = linesA.length;
  const n = linesB.length;
  const matchedIndicesA = new Set<number>();
  const matchedIndicesB = new Set<number>();
  if (m === 0 || n === 0) {
    return { matchedCount: 0, ratio: 0, matchedIndicesA, matchedIndicesB };
  }

  // Usa matriz Uint16Array compacta para máxima velocidade mesmo com scripts longos
  const stride = n + 1;
  const dp = new Uint16Array((m + 1) * stride);
  for (let i = 1; i <= m; i++) {
    const rowOff = i * stride;
    const prevOff = (i - 1) * stride;
    const la = linesA[i - 1];
    for (let j = 1; j <= n; j++) {
      if (la === linesB[j - 1]) {
        dp[rowOff + j] = dp[prevOff + (j - 1)] + 1;
      } else {
        const up = dp[prevOff + j];
        const left = dp[rowOff + (j - 1)];
        dp[rowOff + j] = up >= left ? up : left;
      }
    }
  }

  let i = m;
  let j = n;
  while (i > 0 && j > 0) {
    const cur = dp[i * stride + j];
    if (linesA[i - 1] === linesB[j - 1] && cur === dp[(i - 1) * stride + (j - 1)] + 1) {
      matchedIndicesA.add(i - 1);
      matchedIndicesB.add(j - 1);
      i--;
      j--;
    } else if (dp[(i - 1) * stride + j] >= dp[i * stride + (j - 1)]) {
      i--;
    } else {
      j--;
    }
  }

  const matchedCount = dp[m * stride + n];
  const ratio = (2 * matchedCount) / (m + n);
  return { matchedCount, ratio, matchedIndicesA, matchedIndicesB };
}

interface PreparedStudentSignature {
  uid: string;
  name: string;
  email: string;
  submissionId: string;
  submittedAt: string | null;
  fullLines: string[];
  fullLinesForLcs: string[];
  fullShingles: Map<string, number>;
  answerLines: string[];
  answerLinesLower: string[];
  answerToken3Grams: Map<string, number>;
  answerChar5Grams: Map<string, number>;
  answerCharLength: number;
  hasAnswers: boolean;
}

function prepareSignature(params: {
  uid: string;
  name: string;
  email: string;
  submission: SavedScriptItem;
}): PreparedStudentSignature {
  const fullLines = prepareFullFileLines(params.submission.content || '');
  const fullLinesForLcs = fullLines.map((l) => l.trimEnd());
  const fullText = fullLinesForLcs.join('\n');
  const fullShingles = buildCharShingleCounts(fullText, 5);

  const answerLines = prepareAnswersOnlyLines(params.submission.content || '');
  const answerLinesLower = answerLines.map((l) => l.toLowerCase());
  const answerCompactText = answerLinesLower.join('\n');
  const answerTokens = tokenizeSqlForShingles(answerCompactText);
  const answerToken3Grams = buildNGramCounts(answerTokens, 3);
  const answerChar5Grams = buildCharShingleCounts(answerCompactText.replace(/\s+/g, ' '), 5);
  const answerCharLength = answerCompactText.replace(/\s+/g, '').length;

  return {
    uid: params.uid,
    name: params.name,
    email: params.email,
    submissionId: params.submission.id,
    submittedAt: params.submission.submittedAt || params.submission.createdAt || null,
    fullLines,
    fullLinesForLcs,
    fullShingles,
    answerLines,
    answerLinesLower,
    answerToken3Grams,
    answerChar5Grams,
    answerCharLength,
    hasAnswers: answerCharLength >= 8,
  };
}

function roundPercent(val: number): number {
  return Math.max(0, Math.min(100, Math.round(val * 1000) / 10));
}

function computePairMetrics(a: PreparedStudentSignature, b: PreparedStudentSignature) {
  const fullLcs = computeLineLcs(a.fullLinesForLcs, b.fullLinesForLcs);
  const fullCharDice = diceCoefficientFromCounts(a.fullShingles, b.fullShingles);
  const fullScore =
    a.fullLines.length === 0 || b.fullLines.length === 0
      ? 0
      : roundPercent(0.6 * fullLcs.ratio + 0.4 * fullCharDice);

  let answerScore = 0;
  let answerMatchedCount = 0;
  let matchedAnswerLinesA = new Set<number>();
  let matchedAnswerLinesB = new Set<number>();

  if (a.hasAnswers && b.hasAnswers) {
    const ansLcs = computeLineLcs(a.answerLinesLower, b.answerLinesLower);
    const tokDice = diceCoefficientFromCounts(a.answerToken3Grams, b.answerToken3Grams);
    const charDice = diceCoefficientFromCounts(a.answerChar5Grams, b.answerChar5Grams);
    answerScore = roundPercent(0.5 * tokDice + 0.3 * ansLcs.ratio + 0.2 * charDice);
    answerMatchedCount = ansLcs.matchedCount;
    matchedAnswerLinesA = ansLcs.matchedIndicesA;
    matchedAnswerLinesB = ansLcs.matchedIndicesB;
  }

  return {
    fullScore,
    answerScore,
    identicalFullLinesCount: fullLcs.matchedCount,
    identicalAnswerLinesCount: answerMatchedCount,
    matchedFullLinesA: fullLcs.matchedIndicesA,
    matchedFullLinesB: fullLcs.matchedIndicesB,
    matchedAnswerLinesA,
    matchedAnswerLinesB,
  };
}

/**
 * Executa auditoria cruzada de plágio entre todos os alunos da avaliação nos dois modos simultaneamente:
 * 1. Arquivo Completo (enunciados, linhas em branco e conteúdo das respostas);
 * 2. Somente Conteúdo das Respostas SQL.
 */
export function analyzeExamPlagiarism(examProcess: ExamProcessForAnalytics): ExamPlagiarismReport {
  const groups = examProcess.studentGroups || [];
  const signatures: PreparedStudentSignature[] = groups.map((g) =>
    prepareSignature({
      uid: g.studentUid,
      name: formatStudentDisplayName(g.studentName, g.studentEmail),
      email: g.studentEmail || '',
      submission: g.latest,
    })
  );

  const n = signatures.length;
  const rows: StudentPlagiarismRow[] = signatures.map((sigA, i) => {
    let bestFull: PlagiarismMatchDetail | null = null;
    let bestAns: PlagiarismMatchDetail | null = null;

    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const sigB = signatures[j];
      const metrics = computePairMetrics(sigA, sigB);

      const candidateDetail: PlagiarismMatchDetail = {
        targetUid: sigB.uid,
        targetName: sigB.name,
        targetEmail: sigB.email,
        targetSubmissionId: sigB.submissionId,
        fullFileSimilarity: metrics.fullScore,
        answersOnlySimilarity: metrics.answerScore,
        identicalFullLinesCount: metrics.identicalFullLinesCount,
        identicalAnswerLinesCount: metrics.identicalAnswerLinesCount,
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
    // O risco principal acompanha a similaridade das respostas SQL (enunciados compartilhados não inflam o alerta sozinhos)
    const effectiveRiskScore =
      ansSim >= 85
        ? ansSim
        : ansSim >= 75 && fullSim >= 93
        ? Math.max(ansSim, 85)
        : ansSim;

    return {
      studentUid: sigA.uid,
      studentName: sigA.name,
      studentEmail: sigA.email,
      submissionId: sigA.submissionId,
      submittedAt: sigA.submittedAt,
      totalFullLines: sigA.fullLines.length,
      totalAnswerLines: sigA.answerLines.length,
      hasAnswers: sigA.hasAnswers,
      fullFileBestMatch: bestFull,
      answersOnlyBestMatch: bestAns,
      highestRisk: getPlagiarismRiskLevel(effectiveRiskScore),
    };
  });

  rows.sort((a, b) => {
    const ansDiff =
      (b.answersOnlyBestMatch?.answersOnlySimilarity ?? 0) -
      (a.answersOnlyBestMatch?.answersOnlySimilarity ?? 0);
    if (Math.abs(ansDiff) > 0.05) return ansDiff;
    const fullDiff =
      (b.fullFileBestMatch?.fullFileSimilarity ?? 0) -
      (a.fullFileBestMatch?.fullFileSimilarity ?? 0);
    if (Math.abs(fullDiff) > 0.05) return fullDiff;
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
 * Gera comparação visual detalhada linha a linha entre duas entregas (Arquivo Completo e Somente Respostas).
 */
export function computePairwisePlagiarismDiff(sqlA: string, sqlB: string): PairwisePlagiarismDiff {
  const sigA = prepareSignature({
    uid: 'A',
    name: 'A',
    email: '',
    submission: { id: 'A', content: sqlA } as SavedScriptItem,
  });
  const sigB = prepareSignature({
    uid: 'B',
    name: 'B',
    email: '',
    submission: { id: 'B', content: sqlB } as SavedScriptItem,
  });
  const metrics = computePairMetrics(sigA, sigB);

  return {
    fullFileSimilarity: metrics.fullScore,
    answersOnlySimilarity: metrics.answerScore,
    fullLinesA: sigA.fullLines,
    fullLinesB: sigB.fullLines,
    matchedFullLinesA: metrics.matchedFullLinesA,
    matchedFullLinesB: metrics.matchedFullLinesB,
    answerLinesA: sigA.answerLines,
    answerLinesB: sigB.answerLines,
    matchedAnswerLinesA: metrics.matchedAnswerLinesA,
    matchedAnswerLinesB: metrics.matchedAnswerLinesB,
  };
}
