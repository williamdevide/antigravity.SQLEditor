import alasql from 'alasql';
import { registerMySQLFunctions, preprocessSqlQuery } from './mysqlFunctions';
import { parseSqlStatementsWithRanges } from './sqlStatementParser';
import { extractExamQuestionPrompts } from '../utils/examPromptExtractor';
import {
  DEFAULT_GRADING_CRITERIA_CONFIG,
  computeQuestionWeight,
  computeRulePenaltyPercent,
  formatPenaltyPercent,
  formatScorePoints,
  getRuleFromProfile,
  normalizeGradingCriteriaConfig,
} from '../utils/gradingCriteriaConfig';
import type {
  AutoGradeCriterionItem,
  AutoGradeDetails,
  AutoGradeQueryDetail,
  AutoGradeQuestionCut,
  AutoGradeStrictness,
  GradingCriteriaConfigDoc,
  GradingOrigin,
  QuestionCutSource,
  SavedScriptItem,
} from '../types';

export interface AutoGradeStrictnessWeights {
  verb: number;
  noError: number;
  structure: number;
  structureFallback: number;
  cols: number;
  rows: number;
  maxPartial: number;
  syntaxErrorBonus: number;
  syntaxErrorCap: number | null;
  wrongTableZeroRowsCap: number;
  extraColumnsFixedPenalty: number | null;
}

export const AUTO_GRADE_WEIGHTS_BY_STRICTNESS: Record<AutoGradeStrictness, AutoGradeStrictnessWeights> = {
  lenient: {
    verb: 0.1,
    noError: 0.15,
    structure: 0.45,
    structureFallback: 0.25,
    cols: 0.05,
    rows: 0.25,
    maxPartial: 0.95,
    syntaxErrorBonus: 0.05,
    syntaxErrorCap: 0.65,
    wrongTableZeroRowsCap: 0.15,
    extraColumnsFixedPenalty: 0.5,
  },
  normal: {
    verb: 0.1,
    noError: 0.15,
    structure: 0.4,
    structureFallback: 0.2,
    cols: 0.1,
    rows: 0.25,
    maxPartial: 0.95,
    syntaxErrorBonus: 0,
    syntaxErrorCap: null,
    wrongTableZeroRowsCap: 0.15,
    extraColumnsFixedPenalty: null,
  },
  strict: {
    verb: 0.05,
    noError: 0.1,
    structure: 0.3,
    structureFallback: 0.1,
    cols: 0.15,
    rows: 0.4,
    maxPartial: 0.85,
    syntaxErrorBonus: 0,
    syntaxErrorCap: 0.35,
    wrongTableZeroRowsCap: 0.15,
    extraColumnsFixedPenalty: null,
  },
};

export interface AutoGradeStrictnessMeta {
  id: AutoGradeStrictness;
  label: string;
  description: string;
  badgeClass: string;
}

export const AUTO_GRADE_STRICTNESS_META: Record<AutoGradeStrictness, AutoGradeStrictnessMeta> = {
  lenient: {
    id: 'lenient',
    label: 'Leve',
    description:
      'Valoriza estrutura SQL (45%) + saída (25%), aceita erros leves de sintaxe (teto 65%) e desconta só 0,5 pt fixo ao exibir coluna(s) a mais.',
    badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
  },
  normal: {
    id: 'normal',
    label: 'Normal',
    description:
      'Critério padrão equilibrado entre verbo (10%), execução limpa (15%), estrutura (40%), colunas (10%) e saída (25%).',
    badgeClass: 'bg-purple-500/15 text-purple-300 border-purple-500/35',
  },
  strict: {
    id: 'strict',
    label: 'Rigoroso',
    description:
      'Exige execução limpa (10%) e saída fiel (40% linhas + 15% colunas); aplica teto rígido (35%) quando há erro de sintaxe.',
    badgeClass: 'bg-rose-500/15 text-rose-400 border-rose-500/35',
  },
};

/**
 * Identifica se a entrega já foi corrigida individualmente pelo professor (manualmente,
 * por ajuste de pontos por questão ou execução individual) vs apenas em lote automático.
 */
export function isIndividualGradedSubmission(sub?: Partial<SavedScriptItem> | null): boolean {
  if (!sub || typeof sub.grade !== 'number' || !Number.isFinite(sub.grade)) {
    return false;
  }
  if (sub.autoGradeDetails?.gradingOrigin === 'individual') return true;
  if (sub.autoGradeDetails?.gradingOrigin === 'batch') return false;
  if (!sub.autoGradeDetails) return true;
  if (sub.autoGradeDetails.items?.some((it) => typeof it.manualPoints === 'number')) {
    return true;
  }
  const fb = (sub.teacherFeedback || '').trim();
  if (fb && !fb.startsWith('Correção automática em lote')) {
    return true;
  }
  return false;
}

/**
 * Resume o critério de auto-correção predominante nas entregas corrigidas de uma avaliação.
 */
export function summarizeExamGradingStrictness(
  latestSubmissions: Array<Partial<SavedScriptItem>>
): {
  mode: AutoGradeStrictness | 'mixed' | 'manual';
  label: string;
  badgeClass: string;
} | null {
  const graded = latestSubmissions.filter(
    (s) => typeof s.grade === 'number' && Number.isFinite(s.grade)
  );
  if (graded.length === 0) return null;

  const autoSubs = graded.filter((s) => Boolean(s.autoGradeDetails));
  if (autoSubs.length === 0) {
    return {
      mode: 'manual',
      label: 'Critério: Manual',
      badgeClass: 'bg-zinc-500/15 text-[var(--text-secondary)] border-[var(--border-color)]',
    };
  }

  const uniqueCriteria = new Set<AutoGradeStrictness>(
    autoSubs.map((s) => s.autoGradeDetails?.strictness || 'normal')
  );

  if (uniqueCriteria.size === 1) {
    const only = Array.from(uniqueCriteria)[0];
    const meta = AUTO_GRADE_STRICTNESS_META[only];
    return {
      mode: only,
      label: `Critério: ${meta.label}`,
      badgeClass: meta.badgeClass,
    };
  }

  return {
    mode: 'mixed',
    label: 'Critério: Misto',
    badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
  };
}

/**
 * Remove eventuais blocos de abas auxiliares de exemplo em entregas legadas
 * preservando exatamente o número de linhas do arquivo original (substitui linhas removidas por linhas em branco).
 */
function filterLegacyExampleTabBlocks(rawSql: string): string {
  const normalized = (rawSql || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const markerRegex = /^--\s*===\s*ABA:\s*(.+?)\s*===/gim;
  const matches = Array.from(normalized.matchAll(markerRegex));
  if (matches.length <= 1) return normalized;

  const blocks: { title: string; content: string }[] = [];
  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].index ?? 0;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? normalized.length) : normalized.length;
    blocks.push({
      title: (matches[i][1] || '').trim(),
      content: normalized.slice(start, end),
    });
  }

  const nonExampleBlocks = blocks.filter((b) => !/exemplo/i.test(b.title));
  if (nonExampleBlocks.length > 0 && nonExampleBlocks.length < blocks.length) {
    const prefix = normalized.slice(0, matches[0].index ?? 0);
    return (
      prefix +
      blocks
        .map((b) => (/exemplo/i.test(b.title) ? b.content.replace(/[^\n]/g, '') : b.content))
        .join('')
    );
  }
  return normalized;
}

/**
 * Núcleo de remoção de comentários SQL (--, # e /* ... *\/) preservando
 * literais de string ('...', "...") e identificadores com crase (`...`) e quebras de linha (\n).
 */
function stripSqlCommentsCore(sql: string): string {
  if (!sql) return '';
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = i + 1 < sql.length ? sql[i + 1] : '';

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += '\n';
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
        out += ' ';
      } else if (ch === '\n') {
        out += '\n';
      }
      continue;
    }

    if (inSingle) {
      out += ch;
      if (ch === '\\' && next) {
        out += next;
        i++;
        continue;
      }
      if (ch === "'") {
        if (next === "'") {
          out += next;
          i++;
          continue;
        }
        inSingle = false;
      }
      continue;
    }

    if (inDouble) {
      out += ch;
      if (ch === '\\' && next) {
        out += next;
        i++;
        continue;
      }
      if (ch === '"') {
        if (next === '"') {
          out += next;
          i++;
          continue;
        }
        inDouble = false;
      }
      continue;
    }

    if (inBacktick) {
      out += ch;
      if (ch === '`') {
        if (next === '`') {
          out += next;
          i++;
          continue;
        }
        inBacktick = false;
      }
      continue;
    }

    // Início de literais
    if (ch === "'") {
      inSingle = true;
      out += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += ch;
      continue;
    }
    if (ch === '`') {
      inBacktick = true;
      out += ch;
      continue;
    }

    // Início de comentários (--, #, /*)
    if (ch === '-' && next === '-') {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '#') {
      inLineComment = true;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }

    out += ch;
  }

  return out;
}

/**
 * Remove comentários SQL preservando rigorosamente a contagem e numeração original das linhas.
 */
function stripSqlCommentsPreserveLines(sql: string): string {
  return stripSqlCommentsCore((sql || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n'));
}

/**
 * Remove rigorosamente todos os comentários SQL (--, # e /* ... *\/) preservando
 * literais de string ('...', "...") e identificadores com crase (`...`).
 */
export function stripSqlComments(sql: string): string {
  const out = stripSqlCommentsCore(sql);
  if (!out) return '';
  return out
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
    .join('\n')
    .trim();
}

interface IsolatedExecutionItem {
  statement: string;
  rows: Record<string, any>[];
  columns: string[];
  error?: string;
  codeStartLine?: number;
  codeEndLine?: number;
}

interface ParsedSqlPiece {
  statement: string;
  codeStartLine?: number;
  codeEndLine?: number;
}

function parseExecutableStatementsWithLines(rawSqlPreserveLines: string): ParsedSqlPiece[] {
  const cleanWithLines = stripSqlCommentsPreserveLines(rawSqlPreserveLines);
  if (!cleanWithLines.trim()) return [];
  const parsed = parseSqlStatementsWithRanges(cleanWithLines);
  const out: ParsedSqlPiece[] = [];
  for (const item of parsed) {
    const cleanStmt = item.text.trim();
    if (!cleanStmt) continue;
    if (/^(?:CREATE|DROP)\s+(?:DATABASE|SCHEMA)\b/i.test(cleanStmt) || /^USE\s+/i.test(cleanStmt)) {
      continue;
    }
    out.push({
      statement: cleanStmt,
      codeStartLine: item.codeStartLine,
      codeEndLine: item.codeEndLine,
    });
  }
  return out;
}

/**
 * Executa uma lista já segmentada de instruções SQL dentro de uma instância isolada do AlaSQL,
 * mantendo correspondência 1-para-1 com os itens de entrada.
 */
function executePreParsedStatementsIsolated(
  setupScriptsSql: string[],
  pieces: ParsedSqlPiece[]
): IsolatedExecutionItem[] {
  const dbId = `autograde_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const isoDb = new (alasql as any).Database(dbId);
  registerMySQLFunctions(alasql);

  try {
    // 1. Executa scripts de base de dados (DDL + Carga inicial de dados da aula/prova)
    for (const rawSetup of setupScriptsSql) {
      const cleanSetup = stripSqlComments(rawSetup || '');
      if (!cleanSetup) continue;
      const setupParsed = parseSqlStatementsWithRanges(cleanSetup);
      for (const item of setupParsed) {
        const cleanStmt = item.text.trim();
        if (!cleanStmt) continue;
        // Ignora CREATE DATABASE / USE dentro da instância isolada para manter tudo no mesmo namespace
        if (/^(?:CREATE|DROP)\s+(?:DATABASE|SCHEMA)\b/i.test(cleanStmt) || /^USE\s+/i.test(cleanStmt)) {
          continue;
        }
        try {
          isoDb.exec(preprocessSqlQuery(cleanStmt));
        } catch (_) {
          // Segue mesmo em comandos DDL opcionais (ex: DROP IF EXISTS)
        }
      }
    }

    // 2. Executa as instruções alvo já livres de comentários mantendo linhas originais
    const results: IsolatedExecutionItem[] = [];
    for (const piece of pieces) {
      const cleanStmt = piece.statement.trim();
      try {
        const res = isoDb.exec(preprocessSqlQuery(cleanStmt));
        if (Array.isArray(res)) {
          const rows = res.filter((r) => r && typeof r === 'object');
          const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
          results.push({
            statement: cleanStmt,
            rows,
            columns,
            codeStartLine: piece.codeStartLine,
            codeEndLine: piece.codeEndLine,
          });
        } else {
          results.push({
            statement: cleanStmt,
            rows: [{ affectedRows: Number(res) || 0 }],
            columns: ['affectedRows'],
            codeStartLine: piece.codeStartLine,
            codeEndLine: piece.codeEndLine,
          });
        }
      } catch (err: any) {
        results.push({
          statement: cleanStmt,
          rows: [],
          columns: [],
          error: err?.message || 'Erro de execução SQL',
          codeStartLine: piece.codeStartLine,
          codeEndLine: piece.codeEndLine,
        });
      }
    }

    return results;
  } finally {
    try {
      delete (alasql as any).databases?.[dbId];
    } catch (_) {}
  }
}

/**
 * Executa um bloco SQL limpo (sem comentários) dentro de uma instância isolada do AlaSQL,
 * retornando os resultados de cada instrução executada sem afetar o IndexedDB do navegador.
 */
function executeSqlScriptIsolated(
  setupScriptsSql: string[],
  cleanTargetSql: string
): IsolatedExecutionItem[] {
  const parsedTarget = parseSqlStatementsWithRanges(cleanTargetSql || '');
  const pieces: ParsedSqlPiece[] = [];
  for (const item of parsedTarget) {
    const cleanStmt = item.text.trim();
    if (!cleanStmt) continue;
    if (/^(?:CREATE|DROP)\s+(?:DATABASE|SCHEMA)\b/i.test(cleanStmt) || /^USE\s+/i.test(cleanStmt)) {
      continue;
    }
    pieces.push({
      statement: cleanStmt,
      codeStartLine: item.codeStartLine,
      codeEndLine: item.codeEndLine,
    });
  }
  return executePreParsedStatementsIsolated(setupScriptsSql, pieces);
}

/**
 * Normaliza o valor de uma célula para comparação semântica consistente entre números, strings e NULL.
 */
function normalizeCellValue(v: any): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') {
    return Number.isInteger(v) ? String(v) : Number(v).toFixed(2);
  }
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) {
    const num = Number(v.trim());
    return Number.isInteger(num) ? String(num) : num.toFixed(2);
  }
  return String(v).trim().toLowerCase();
}

/**
 * Normaliza um conjunto de linhas para comparação semântica independente de nomes de colunas/aliases menores.
 */
function normalizeRowsForComparison(rows: Record<string, any>[]): string[] {
  return rows.map((row) => {
    const vals = Object.values(row).map((v) => normalizeCellValue(v));
    return vals.join(' | ');
  });
}

interface ExtraColumnProjectionResult {
  columnIndices: number[];
  extraColumnCount: number;
  extraColumnNames: string[];
  exactOrderMatch: boolean;
  multisetMatch: boolean;
}

/**
 * Verifica se o resultado do aluno contém todas as colunas e valores esperados pelo gabarito,
 * acrescido apenas de coluna(s) extra(s). Retorna os índices projetados em actualCols caso positivo.
 */
function findExpectedColumnProjection(
  expectedRows: Record<string, any>[],
  actualRows: Record<string, any>[],
  expectedCols: string[],
  actualCols: string[],
  allowSameCount = false
): ExtraColumnProjectionResult | null {
  const k = expectedCols.length;
  const m = actualCols.length;
  if (k === 0 || (!allowSameCount && m <= k) || (allowSameCount && m < k)) return null;
  if (expectedRows.length === 0 || actualRows.length !== expectedRows.length) return null;

  const expMatrix = expectedRows.map((row) =>
    expectedCols.map((c) => normalizeCellValue(row[c]))
  );
  const actMatrix = actualRows.map((row) =>
    actualCols.map((c) => normalizeCellValue(row[c]))
  );

  // Pré-computa assinaturas ordenadas de multiconjunto por coluna para podar rapidamente candidatos incompatíveis
  const expColSignatures: string[] = [];
  for (let j = 0; j < k; j++) {
    expColSignatures.push(
      expMatrix.map((r) => r[j]).sort().join('\x01')
    );
  }
  const actColSignatures: string[] = [];
  for (let c = 0; c < m; c++) {
    actColSignatures.push(
      actMatrix.map((r) => r[c]).sort().join('\x01')
    );
  }

  const candidatesPerExpCol: number[][] = [];
  for (let j = 0; j < k; j++) {
    const expNameLower = (expectedCols[j] || '').trim().toLowerCase();
    const sig = expColSignatures[j];
    const matching = [];
    for (let c = 0; c < m; c++) {
      if (actColSignatures[c] === sig) {
        matching.push(c);
      }
    }
    if (matching.length === 0) return null;
    // Prioriza coluna com o mesmo nome case-insensitive
    matching.sort((a, b) => {
      const aMatch = (actualCols[a] || '').trim().toLowerCase() === expNameLower ? 0 : 1;
      const bMatch = (actualCols[b] || '').trim().toLowerCase() === expNameLower ? 0 : 1;
      return aMatch - bMatch || a - b;
    });
    candidatesPerExpCol.push(matching);
  }

  // Ordena pelas colunas mais restritas primeiro para reduzir ramificações do backtracking
  const evalOrder = Array.from({ length: k }, (_, idx) => idx).sort(
    (a, b) => candidatesPerExpCol[a].length - candidatesPerExpCol[b].length
  );

  const assignment = new Array<number>(k).fill(-1);
  const usedActCols = new Set<number>();
  let steps = 0;
  const MAX_STEPS = 300;
  let bestResult: ExtraColumnProjectionResult | null = null;

  const verifyAssignment = (): ExtraColumnProjectionResult | null => {
    // Em comparação com mesma quantidade de colunas, exige ao menos uma troca real de posição
    if (allowSameCount && m === k && assignment.every((cIdx, pos) => cIdx === pos)) {
      return null;
    }
    const expStrs = expMatrix.map((r) => r.join(' | '));
    const projStrs = actMatrix.map((r) => assignment.map((cIdx) => r[cIdx]).join(' | '));

    const exactOrderMatch = expStrs.every((v, idx) => v === projStrs[idx]);
    let multisetMatch = exactOrderMatch;
    if (!multisetMatch) {
      const sortedExp = [...expStrs].sort();
      const sortedProj = [...projStrs].sort();
      multisetMatch = sortedExp.every((v, idx) => v === sortedProj[idx]);
    }
    if (!multisetMatch) return null;

    const assignedSet = new Set(assignment);
    const extraColumnNames = actualCols.filter((_, cIdx) => !assignedSet.has(cIdx));
    return {
      columnIndices: [...assignment],
      extraColumnCount: m - k,
      extraColumnNames,
      exactOrderMatch,
      multisetMatch: true,
    };
  };

  const backtrack = (pos: number): boolean => {
    if (++steps > MAX_STEPS) return false;
    if (pos === k) {
      const verified = verifyAssignment();
      if (verified) {
        bestResult = verified;
        // Se manteve inclusive a ordem exata das linhas, pode parar imediatamente
        if (verified.exactOrderMatch) return true;
      }
      return false;
    }

    const expColIdx = evalOrder[pos];
    for (const candColIdx of candidatesPerExpCol[expColIdx]) {
      if (usedActCols.has(candColIdx)) continue;
      usedActCols.add(candColIdx);
      assignment[expColIdx] = candColIdx;
      const done = backtrack(pos + 1);
      usedActCols.delete(candColIdx);
      if (done) return true;
      if (steps > MAX_STEPS) return false;
    }
    return false;
  };

  backtrack(0);
  return bestResult;
}

/**
 * Infere um mapeamento de colunas esperadas -> colunas do aluno quando há colunas extras
 * combinadas com outro erro (ex.: WHERE ou ORDER BY diferente), permitindo medir a sobreposição
 * real das linhas sem zerar por conta das colunas excedentes.
 */
function inferColumnMappingForPartialOverlap(
  expectedRows: Record<string, any>[],
  actualRows: Record<string, any>[],
  expectedCols: string[],
  actualCols: string[],
  allowSameCount = false
): number[] | null {
  const k = expectedCols.length;
  const m = actualCols.length;
  if (k === 0 || (!allowSameCount && m <= k) || (allowSameCount && m < k)) return null;
  if (expectedRows.length === 0 || actualRows.length === 0) return null;

  const used = new Set<number>();
  const mapping = new Array<number>(k).fill(-1);

  for (let j = 0; j < k; j++) {
    const expNameLower = (expectedCols[j] || '').trim().toLowerCase();
    const exactIdx = actualCols.findIndex(
      (c, idx) => !used.has(idx) && (c || '').trim().toLowerCase() === expNameLower
    );
    if (exactIdx !== -1) {
      used.add(exactIdx);
      mapping[j] = exactIdx;
      continue;
    }

    // Fallback por sobreposição de valores da coluna
    const expVals = new Set(expectedRows.map((r) => normalizeCellValue(r[expectedCols[j]])));
    let bestIdx = -1;
    let bestRatio = 0;
    for (let c = 0; c < m; c++) {
      if (used.has(c)) continue;
      const actVals = actualRows.map((r) => normalizeCellValue(r[actualCols[c]]));
      let hits = 0;
      actVals.forEach((v) => {
        if (expVals.has(v)) hits++;
      });
      const ratio = hits / Math.max(expVals.size, actVals.length, 1);
      if (ratio > bestRatio) {
        bestRatio = ratio;
        bestIdx = c;
      }
    }
    if (bestIdx === -1 || bestRatio < 0.5) return null;
    used.add(bestIdx);
    mapping[j] = bestIdx;
  }

  return mapping;
}

/**
 * Verifica se duas listas de colunas possuem exatamente os mesmos nomes (normalizados),
 * porém em ordem diferente (ex.: SELECT colB, colA vs SELECT colA, colB).
 */
function areSameColumnNamesReordered(expectedCols: string[], actualCols: string[]): boolean {
  if (expectedCols.length < 2 || actualCols.length !== expectedCols.length) return false;
  const norm = (s: string) => {
    const clean = (s || '').trim().toLowerCase();
    return clean.includes('.') ? clean.split('.').pop()! : clean;
  };
  const expList = expectedCols.map(norm);
  const actList = actualCols.map(norm);
  if (expList.some((c) => !c) || actList.some((c) => !c)) return false;

  const sortedExp = [...expList].sort();
  const sortedAct = [...actList].sort();
  const sameMultiset = sortedExp.every((val, idx) => val === sortedAct[idx]);
  if (!sameMultiset) return false;

  return expList.some((val, idx) => val !== actList[idx]);
}

/**
 * Projeta um conjunto de linhas do aluno mantendo apenas as colunas mapeadas na ordem do gabarito.
 */
function projectRowsByColumnIndices(
  rows: Record<string, any>[],
  cols: string[],
  indices: number[]
): Record<string, any>[] {
  return rows.map((row) => {
    const projected: Record<string, any> = {};
    indices.forEach((cIdx, pos) => {
      projected[`c_${pos}`] = row[cols[cIdx]];
    });
    return projected;
  });
}

function areResultSetsEquivalent(
  expectedRows: Record<string, any>[],
  actualRows: Record<string, any>[]
): boolean {
  if (expectedRows.length !== actualRows.length) return false;
  if (expectedRows.length === 0) return true;

  const normExp = normalizeRowsForComparison(expectedRows);
  const normAct = normalizeRowsForComparison(actualRows);

  if (normExp.every((v, i) => v === normAct[i])) return true;

  const sortedExp = [...normExp].sort();
  const sortedAct = [...normAct].sort();
  return sortedExp.every((v, i) => v === sortedAct[i]);
}

interface SqlStructuralFeatures {
  verb: string;
  tables: Set<string>;
  joinCount: number;
  selectItems: Set<string>;
  aggregates: Set<string>;
  clauses: Set<string>;
  literals: Set<string>;
  functions: Set<string>;
  aliases: Set<string>;
}

/**
 * Extrai literais (strings e números) de uma instrução SQL para desempate semântico entre questões.
 */
function extractSqlLiterals(cleanStmt: string): Set<string> {
  const literals = new Set<string>();
  const strRegex = /'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*(?:\\.[^"\\]*)*)"/g;
  let sm: RegExpExecArray | null;
  while ((sm = strRegex.exec(cleanStmt)) !== null) {
    const val = (sm[1] ?? sm[2] ?? '').trim().toLowerCase();
    if (val) literals.add(`s:${val}`);
  }
  const withoutStrings = cleanStmt.replace(strRegex, ' ');
  const numRegex = /\b\d+(?:\.\d+)?\b/g;
  let nm: RegExpExecArray | null;
  while ((nm = numRegex.exec(withoutStrings)) !== null) {
    literals.add(`n:${nm[0]}`);
  }
  return literals;
}

/**
 * Extrai elementos estruturais da instrução SQL limpa para avaliação parcial proporcional.
 */
export function extractSqlFeatures(cleanStmt: string): SqlStructuralFeatures {
  const normalized = cleanStmt.replace(/\s+/g, ' ').trim();
  const upper = normalized.toUpperCase();

  const verbMatch = upper.match(/^([A-Z]+)/);
  const verb = verbMatch ? verbMatch[1] : '';

  // Tabelas referenciadas em FROM, JOIN, INTO, UPDATE, TABLE
  const tables = new Set<string>();
  const tableRegex = /\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+`?([a-zA-Z_][a-zA-Z0-9_.]*)`?/gi;
  let tm: RegExpExecArray | null;
  while ((tm = tableRegex.exec(normalized)) !== null) {
    const rawName = (tm[1] || '').toLowerCase();
    const shortName = rawName.includes('.') ? rawName.split('.').pop() || rawName : rawName;
    if (shortName && !['select', 'where', 'set', 'values'].includes(shortName)) {
      tables.add(shortName);
    }
  }

  // Contagem de JOINs
  const joinMatches = upper.match(/\bJOIN\b/g);
  const joinCount = joinMatches ? joinMatches.length : 0;

  // Projeções e aliases explícitos (AS alias) do SELECT
  const selectItems = new Set<string>();
  const aliases = new Set<string>();
  if (verb === 'SELECT') {
    const selMatch = normalized.match(/^SELECT\s+(?:DISTINCT\s+)?([\s\S]+?)(?:\bFROM\b|$)/i);
    if (selMatch && selMatch[1]) {
      const rawSelectParts = selMatch[1].split(',');
      rawSelectParts.forEach((rawCol) => {
        const aliasMatch = rawCol.match(/\s+AS\s+[`"']?([a-zA-Z_À-ú][a-zA-Z0-9_À-ú]*)[`"']?\s*$/i);
        if (aliasMatch && aliasMatch[1]) {
          aliases.add(aliasMatch[1].toLowerCase());
        }
        const cleanedCol = rawCol
          .replace(/\s+AS\s+[`"'\wÀ-ú]+$/i, '')
          .replace(/[`\s]/g, '')
          .toLowerCase();
        if (cleanedCol) selectItems.add(cleanedCol);
      });
    }
  }

  // Funções de agregação / DISTINCT
  const aggregates = new Set<string>();
  const aggRegex = /\b(COUNT|SUM|AVG|MIN|MAX|DISTINCT)\b/gi;
  let am: RegExpExecArray | null;
  while ((am = aggRegex.exec(upper)) !== null) {
    aggregates.add(am[1].toUpperCase());
  }

  // Funções escalares/auxiliares
  const functions = new Set<string>();
  const fnRegex =
    /\b(UPPER|LOWER|ROUND|CEIL|CEILING|FLOOR|DATE_FORMAT|DATEDIFF|TIMESTAMPDIFF|CURDATE|NOW|MONTH|YEAR|CONCAT|CONCAT_WS|SUBSTRING|LENGTH|LEFT|RIGHT|TRIM|COALESCE|IFNULL)\b/gi;
  let fm: RegExpExecArray | null;
  while ((fm = fnRegex.exec(upper)) !== null) {
    functions.add(fm[1].toUpperCase());
  }

  // Cláusulas estruturais
  const clauses = new Set<string>();
  if (/\bWHERE\b/.test(upper)) clauses.add('WHERE');
  if (/\bGROUP\s+BY\b/.test(upper)) clauses.add('GROUP BY');
  if (/\bHAVING\b/.test(upper)) clauses.add('HAVING');
  if (/\bORDER\s+BY\b/.test(upper)) clauses.add('ORDER BY');
  if (/\bLIMIT\b/.test(upper)) clauses.add('LIMIT');
  if (/\bUNION\b/.test(upper)) clauses.add('UNION');
  if (/\bIS\s+(?:NOT\s+)?NULL\b/.test(upper)) clauses.add('IS NULL');

  const literals = extractSqlLiterals(normalized);

  return { verb, tables, joinCount, selectItems, aggregates, clauses, literals, functions, aliases };
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  a.forEach((v) => {
    if (b.has(v)) intersection++;
  });
  const union = new Set([...a, ...b]).size;
  return union > 0 ? intersection / union : 0;
}

function multisetRowOverlapRatio(
  expectedRows: Record<string, any>[],
  actualRows: Record<string, any>[]
): { ratio: number; matchedCount: number; expectedCount: number } {
  const normExp = normalizeRowsForComparison(expectedRows);
  const normAct = normalizeRowsForComparison(actualRows);
  if (normExp.length === 0 && normAct.length === 0) {
    return { ratio: 1, matchedCount: 0, expectedCount: 0 };
  }
  if (normExp.length === 0 || normAct.length === 0) {
    return { ratio: 0, matchedCount: 0, expectedCount: normExp.length };
  }

  const counts = new Map<string, number>();
  normExp.forEach((r) => counts.set(r, (counts.get(r) || 0) + 1));

  let matchedCount = 0;
  normAct.forEach((r) => {
    const cur = counts.get(r) || 0;
    if (cur > 0) {
      matchedCount++;
      counts.set(r, cur - 1);
    }
  });

  const denom = Math.max(normExp.length, normAct.length, 1);
  return {
    ratio: matchedCount / denom,
    matchedCount,
    expectedCount: normExp.length,
  };
}

function roundPoints(val: number): number {
  return Math.round((Number.isFinite(val) ? val : 0) * 100) / 100;
}

function roundPercent(val: number): number {
  return Math.round((Number.isFinite(val) ? val : 0) * 100) / 100;
}

function formatDeductionTag(deductedPoints: number): string {
  if (deductedPoints <= 0) return '';
  const rounded = roundPoints(deductedPoints);
  if (rounded <= 0) return '';
  return ` (-${formatScorePoints(rounded)} ${rounded === 1 ? 'pt' : 'pts'})`;
}

function formatBreakdownLineFromCriterion(c: AutoGradeCriterionItem): string {
  const effectiveStatus =
    c.deductedPoints > 0 && c.status !== 'bonus' ? 'error' : c.status;
  const prefix =
    effectiveStatus === 'ok'
      ? '✓'
      : effectiveStatus === 'partial'
      ? '⚠'
      : effectiveStatus === 'bonus'
      ? '+'
      : '✗';
  if (c.status === 'bonus' && c.earnedPoints > 0) {
    const rounded = roundPoints(c.earnedPoints);
    return `${prefix} ${c.label} (+${formatScorePoints(rounded)} ${
      rounded === 1 ? 'pt' : 'pts'
    })`;
  }
  return `${prefix} ${c.label}${formatDeductionTag(c.deductedPoints)}`;
}

function areRowsOrderEqual(
  expectedRows: Record<string, any>[],
  actualRows: Record<string, any>[]
): boolean {
  if (expectedRows.length !== actualRows.length) return false;
  if (expectedRows.length === 0) return true;
  const normExp = normalizeRowsForComparison(expectedRows);
  const normAct = normalizeRowsForComparison(actualRows);
  return normExp.every((v, idx) => v === normAct[idx]);
}

function buildModeTag(
  rule: { weightPercent: number; countingMode: string },
  occurrences: number
): string {
  const wLabel = formatPenaltyPercent(rule.weightPercent);
  if (rule.countingMode === 'unique') {
    return `${wLabel} único`;
  }
  if (rule.countingMode === 'proportional') {
    return `${wLabel} proporcional`;
  }
  return occurrences > 1 ? `${occurrences}× ${wLabel}` : `${wLabel} por ocorr.`;
}

/**
 * Combina características estruturais (funções, tabelas, cláusulas, aliases) de múltiplos
 * fragmentos SQL pertencentes ao mesmo bloco de questão (ex.: quando o aluno digitou ';' ou ';;' no meio).
 */
function mergeBlockSqlFeatures(
  primaryStmt: string,
  allStmts: string[]
): SqlStructuralFeatures {
  const merged = extractSqlFeatures(primaryStmt);
  for (const st of allStmts) {
    if (st === primaryStmt) continue;
    const f = extractSqlFeatures(st);
    if (!merged.verb && f.verb) merged.verb = f.verb;
    merged.joinCount += f.joinCount;
    f.tables.forEach((v) => merged.tables.add(v));
    f.selectItems.forEach((v) => merged.selectItems.add(v));
    f.aggregates.forEach((v) => merged.aggregates.add(v));
    f.clauses.forEach((v) => merged.clauses.add(v));
    f.literals.forEach((v) => merged.literals.add(v));
    f.functions.forEach((v) => merged.functions.add(v));
    f.aliases.forEach((v) => merged.aliases.add(v));
  }
  return merged;
}

/**
 * Avalia dedutivamente uma questão individual a partir de 100% do seu valor,
 * aplicando os pesos (% da questão) e modos (Único / Por Ocorrência / Proporcional) configurados pelo Administrador.
 */
function evaluateQuestionProportional(
  label: string,
  exp: IsolatedExecutionItem,
  act: IsolatedExecutionItem | undefined,
  maxPoints: number,
  matchNote?: string,
  strictness: AutoGradeStrictness = 'normal',
  criteriaConfig?: GradingCriteriaConfigDoc,
  structuralOverrideFeat?: SqlStructuralFeatures
): AutoGradeQueryDetail {
  const roundedMax = roundPoints(maxPoints);
  const effectiveConfig = criteriaConfig || DEFAULT_GRADING_CRITERIA_CONFIG;
  const profile =
    effectiveConfig.profiles[strictness] || DEFAULT_GRADING_CRITERIA_CONFIG.profiles.normal;

  const expectedSummary = exp.error
    ? `Erro no gabarito: ${exp.error}`
    : `${exp.rows.length} linha(s), ${exp.columns.length} coluna(s)`;

  if (!act) {
    const item: AutoGradeCriterionItem = {
      key: 'unanswered',
      label: 'Questão não respondida pelo aluno',
      status: 'error',
      maxPoints: roundedMax,
      earnedPoints: 0,
      deductedPoints: roundedMax,
      occurrences: 1,
      weightPercent: 100,
      countingMode: 'unique',
      deductedPercent: 100,
    };
    return {
      label,
      passed: false,
      status: 'wrong',
      maxPoints: roundedMax,
      earnedPoints: 0,
      studentSqlClean: '',
      expectedSqlClean: exp.statement,
      expectedSummary,
      actualSummary: 'Não respondido pelo aluno',
      criterionItems: [item],
      breakdown: [formatBreakdownLineFromCriterion(item)],
    };
  }

  const actualSummaryBase = act.error
    ? `Erro de execução: ${act.error}`
    : `${act.rows.length} linha(s), ${act.columns.length} coluna(s)`;
  const actualSummary = matchNote ? `${actualSummaryBase} (${matchNote})` : actualSummaryBase;

  const expFeat = extractSqlFeatures(exp.statement);
  const actFeat = structuralOverrideFeat || extractSqlFeatures(act.statement);
  const aliasRule = getRuleFromProfile(profile, 'divergent_alias');
  const reorderedColsRule = getRuleFromProfile(profile, 'reordered_columns');

  const emptyColsReordered =
    !exp.error &&
    !act.error &&
    exp.rows.length === 0 &&
    act.rows.length === 0 &&
    !expFeat.selectItems.has('*') &&
    !actFeat.selectItems.has('*') &&
    areSameColumnNamesReordered(Array.from(expFeat.selectItems), Array.from(actFeat.selectItems));

  const sameRowsButReorderedNames =
    !exp.error &&
    !act.error &&
    (areSameColumnNamesReordered(exp.columns, act.columns) || emptyColsReordered);

  const rowsMatchForExact = expFeat.clauses.has('ORDER BY')
    ? areRowsOrderEqual(exp.rows, act.rows)
    : areResultSetsEquivalent(exp.rows, act.rows);

  // Caso 100% equivalente no resultado da execução (avalia apenas alias caso o Admin tenha ativado)
  if (!exp.error && !act.error && rowsMatchForExact && !sameRowsButReorderedNames) {
    const missingAliases =
      aliasRule.enabled && aliasRule.weightPercent > 0 && expFeat.aliases.size > 0
        ? Array.from(expFeat.aliases).filter((al) => !actFeat.aliases.has(al))
        : [];

    if (missingAliases.length > 0) {
      const aliasPct = computeRulePenaltyPercent(aliasRule, missingAliases.length);
      const earnedPoints = roundPoints(Math.max(0, maxPoints * ((100 - aliasPct) / 100)));
      const aliasPenalty = roundPoints(Math.max(0, roundedMax - earnedPoints));
      const criterionItems: AutoGradeCriterionItem[] = [
        {
          key: 'exact',
          label: 'Resultado das linhas e colunas compatível com o gabarito',
          status: 'ok',
          maxPoints: earnedPoints,
          earnedPoints,
          deductedPoints: 0,
        },
        {
          key: 'divergent_alias',
          label: `Alias(es) divergente(s): ${missingAliases.join(', ')} (${buildModeTag(
            aliasRule,
            missingAliases.length
          )})`,
          status: 'partial',
          maxPoints: aliasPenalty,
          earnedPoints: 0,
          deductedPoints: aliasPenalty,
          occurrences: missingAliases.length,
          weightPercent: aliasRule.weightPercent,
          countingMode: aliasRule.countingMode,
          deductedPercent: aliasPct,
        },
      ];
      return {
        label,
        passed: false,
        status: earnedPoints > 0 ? 'partial' : 'wrong',
        maxPoints: roundedMax,
        earnedPoints,
        studentSqlClean: act.statement,
        expectedSqlClean: exp.statement,
        expectedSummary,
        actualSummary,
        criterionItems,
        breakdown: criterionItems.map(formatBreakdownLineFromCriterion),
      };
    }

    const exactItem: AutoGradeCriterionItem = {
      key: 'exact',
      label: 'Resultado exato compatível com o gabarito (100% da questão)',
      status: 'ok',
      maxPoints: roundedMax,
      earnedPoints: roundedMax,
      deductedPoints: 0,
    };
    return {
      label,
      passed: true,
      status: 'correct',
      maxPoints: roundedMax,
      earnedPoints: roundedMax,
      studentSqlClean: act.statement,
      expectedSqlClean: exp.statement,
      expectedSummary,
      actualSummary,
      criterionItems: [exactItem],
      breakdown: [formatBreakdownLineFromCriterion(exactItem)],
    };
  }

  // Regras configuráveis do perfil ativo
  const wrongVerbRule = getRuleFromProfile(profile, 'wrong_verb');
  const syntaxRule = getRuleFromProfile(profile, 'syntax_error');
  const tableRule = getRuleFromProfile(profile, 'missing_or_wrong_table');
  const extraColsRule = getRuleFromProfile(profile, 'extra_columns');
  const missingColsRule = getRuleFromProfile(profile, 'missing_columns');
  const functionRule = getRuleFromProfile(profile, 'missing_or_wrong_function');
  const joinRule = getRuleFromProfile(profile, 'missing_join');
  const clauseRule = getRuleFromProfile(profile, 'missing_clause');
  const orderRule = getRuleFromProfile(profile, 'wrong_ordering');
  const rowsRule = getRuleFromProfile(profile, 'divergent_rows');

  // Caso especial 1: colunas corretas na consulta, porém em ordem diferente (ex.: SELECT colB, colA)
  const hasSameColCountForReorder =
    !exp.error &&
    !act.error &&
    ((exp.columns.length >= 2 && act.columns.length === exp.columns.length) || emptyColsReordered);

  const reorderedColProj =
    hasSameColCountForReorder && !emptyColsReordered
      ? findExpectedColumnProjection(exp.rows, act.rows, exp.columns, act.columns, true)
      : null;

  if (hasSameColCountForReorder && (reorderedColProj?.multisetMatch || emptyColsReordered)) {
    const requiresOrderBy = expFeat.clauses.has('ORDER BY');
    const orderRequirementMet =
      emptyColsReordered ||
      !requiresOrderBy ||
      (Boolean(reorderedColProj?.exactOrderMatch) && actFeat.clauses.has('ORDER BY'));

    if (orderRequirementMet) {
      const reorderedPct = computeRulePenaltyPercent(reorderedColsRule, 1);
      const missingAliases =
        aliasRule.enabled && aliasRule.weightPercent > 0 && expFeat.aliases.size > 0
          ? Array.from(expFeat.aliases).filter((al) => !actFeat.aliases.has(al))
          : [];
      const aliasPct =
        missingAliases.length > 0
          ? computeRulePenaltyPercent(aliasRule, missingAliases.length)
          : 0;
      const totalPct = Math.min(100, reorderedPct + aliasPct);
      const earnedPoints = roundPoints(Math.max(0, maxPoints * ((100 - totalPct) / 100)));
      const actualReorderPenalty = roundPoints(maxPoints * (reorderedPct / 100));
      const actualAliasPenalty = roundPoints(Math.max(0, roundedMax - earnedPoints - actualReorderPenalty));

      const criterionItems: AutoGradeCriterionItem[] = [
        {
          key: 'reordered_columns',
          label:
            reorderedPct > 0
              ? `Colunas corretas em ordem diferente (${buildModeTag(reorderedColsRule, 1)})`
              : 'Colunas corretas em ordem diferente (sem desconto neste perfil)',
          status: reorderedPct > 0 ? 'partial' : 'ok',
          maxPoints: actualReorderPenalty,
          earnedPoints: 0,
          deductedPoints: actualReorderPenalty,
          occurrences: 1,
          weightPercent: reorderedColsRule.weightPercent,
          countingMode: reorderedColsRule.countingMode,
          deductedPercent: reorderedPct,
        },
        {
          key: 'row_overlap',
          label: `Todas as ${exp.rows.length} linha(s) coincidem com o gabarito (0 pts perdidos em linhas divergentes)`,
          status: 'ok',
          maxPoints: earnedPoints,
          earnedPoints,
          deductedPoints: 0,
        },
      ];

      if (aliasPct > 0) {
        criterionItems.push({
          key: 'divergent_alias',
          label: `Alias(es) divergente(s): ${missingAliases.join(', ')} (${buildModeTag(
            aliasRule,
            missingAliases.length
          )})`,
          status: 'partial',
          maxPoints: actualAliasPenalty,
          earnedPoints: 0,
          deductedPoints: actualAliasPenalty,
          occurrences: missingAliases.length,
          weightPercent: aliasRule.weightPercent,
          countingMode: aliasRule.countingMode,
          deductedPercent: aliasPct,
        });
      }

      const isFullMatch = earnedPoints >= roundedMax;
      return {
        label,
        passed: isFullMatch,
        status: isFullMatch ? 'correct' : earnedPoints > 0 ? 'partial' : 'wrong',
        maxPoints: roundedMax,
        earnedPoints,
        studentSqlClean: act.statement,
        expectedSqlClean: exp.statement,
        expectedSummary,
        actualSummary,
        criterionItems,
        breakdown: criterionItems.map(formatBreakdownLineFromCriterion),
      };
    }
  }

  // Caso especial 2: aluno retornou exatamente os mesmos registros esperados com coluna(s) excedente(s)
  const hasExtraColumns =
    !exp.error &&
    !act.error &&
    exp.columns.length > 0 &&
    act.columns.length > exp.columns.length;

  const extraColProj = hasExtraColumns
    ? findExpectedColumnProjection(exp.rows, act.rows, exp.columns, act.columns)
    : null;

  if (hasExtraColumns && extraColProj?.multisetMatch) {
    const requiresOrderBy = expFeat.clauses.has('ORDER BY');
    const orderRequirementMet =
      !requiresOrderBy || (extraColProj.exactOrderMatch && actFeat.clauses.has('ORDER BY'));

    if (orderRequirementMet) {
      const extraCount = extraColProj.extraColumnCount;
      const extraPct = computeRulePenaltyPercent(extraColsRule, extraCount);
      const missingAliases =
        aliasRule.enabled && aliasRule.weightPercent > 0 && expFeat.aliases.size > 0
          ? Array.from(expFeat.aliases).filter((al) => !actFeat.aliases.has(al))
          : [];
      const aliasPct =
        missingAliases.length > 0
          ? computeRulePenaltyPercent(aliasRule, missingAliases.length)
          : 0;
      const totalPct = Math.min(100, extraPct + aliasPct);
      const earnedPoints = roundPoints(Math.max(0, maxPoints * ((100 - totalPct) / 100)));
      const actualExtraPenalty = roundPoints(maxPoints * (extraPct / 100));
      const actualAliasPenalty = roundPoints(Math.max(0, roundedMax - earnedPoints - actualExtraPenalty));

      const previewExtraNames = extraColProj.extraColumnNames.slice(0, 3).join(', ');
      const extraColsSuffix = previewExtraNames
        ? ` (${previewExtraNames}${extraColProj.extraColumnNames.length > 3 ? ', ...' : ''})`
        : '';

      const criterionItems: AutoGradeCriterionItem[] = [
        {
          key: 'logic_ok',
          label: 'Resultado e lógica compatíveis com o enunciado',
          status: 'ok',
          maxPoints: earnedPoints,
          earnedPoints,
          deductedPoints: 0,
        },
        {
          key: 'extra_columns',
          label:
            extraPct > 0
              ? `Exibiu ${extraCount} coluna(s) excedente(s)${extraColsSuffix} (${buildModeTag(
                  extraColsRule,
                  extraCount
                )})`
              : `Exibiu ${extraCount} coluna(s) excedente(s)${extraColsSuffix} (sem desconto neste perfil)`,
          status: extraPct > 0 ? 'partial' : 'ok',
          maxPoints: actualExtraPenalty,
          earnedPoints: 0,
          deductedPoints: actualExtraPenalty,
          occurrences: extraCount,
          weightPercent: extraColsRule.weightPercent,
          countingMode: extraColsRule.countingMode,
          deductedPercent: extraPct,
        },
      ];

      if (aliasPct > 0) {
        criterionItems.push({
          key: 'divergent_alias',
          label: `Alias(es) divergente(s): ${missingAliases.join(', ')} (${buildModeTag(
            aliasRule,
            missingAliases.length
          )})`,
          status: 'partial',
          maxPoints: actualAliasPenalty,
          earnedPoints: 0,
          deductedPoints: actualAliasPenalty,
          occurrences: missingAliases.length,
          weightPercent: aliasRule.weightPercent,
          countingMode: aliasRule.countingMode,
          deductedPercent: aliasPct,
        });
      }

      const isFullMatch = earnedPoints >= roundedMax;
      return {
        label,
        passed: isFullMatch,
        status: isFullMatch ? 'correct' : earnedPoints > 0 ? 'partial' : 'wrong',
        maxPoints: roundedMax,
        earnedPoints,
        studentSqlClean: act.statement,
        expectedSqlClean: exp.statement,
        expectedSummary,
        actualSummary,
        criterionItems,
        breakdown: criterionItems.map(formatBreakdownLineFromCriterion),
      };
    }
  }

  // Para casos combinados com colunas extras ou colunas reordenadas, projeta as colunas na ordem do gabarito
  let partialColMap: number[] | null = null;
  let detectedReorderedInCombined = false;
  if (hasExtraColumns) {
    partialColMap =
      extraColProj?.columnIndices ??
      inferColumnMappingForPartialOverlap(exp.rows, act.rows, exp.columns, act.columns);
  } else if (hasSameColCountForReorder && !emptyColsReordered) {
    const permCand =
      reorderedColProj?.columnIndices ??
      inferColumnMappingForPartialOverlap(exp.rows, act.rows, exp.columns, act.columns, true);
    if (permCand && permCand.some((cIdx, pos) => cIdx !== pos)) {
      partialColMap = permCand;
      detectedReorderedInCombined = true;
    }
  }

  interface RawDeductiveEntry {
    key: string;
    label: string;
    status: AutoGradeCriterionItem['status'];
    dedPct: number;
    occurrences?: number;
    weightPercent?: number;
    countingMode?: AutoGradeCriterionItem['countingMode'];
  }
  const rawEntries: RawDeductiveEntry[] = [];

  // 1. Verbo / Comando SQL Principal
  const sameVerb = Boolean(expFeat.verb && expFeat.verb === actFeat.verb);
  const verbPct = sameVerb ? 0 : computeRulePenaltyPercent(wrongVerbRule, 1);
  rawEntries.push({
    key: 'verb',
    label: sameVerb
      ? `Comando ${actFeat.verb} correto`
      : `Comando esperado: ${expFeat.verb || 'SQL'} (aluno usou ${actFeat.verb || 'desconhecido'})${
          verbPct > 0 ? ` (${buildModeTag(wrongVerbRule, 1)})` : ''
        }`,
    status: sameVerb ? 'ok' : 'error',
    dedPct: verbPct,
    ...(sameVerb
      ? {}
      : {
          occurrences: 1,
          weightPercent: wrongVerbRule.weightPercent,
          countingMode: wrongVerbRule.countingMode,
        }),
  });

  // 2. Erro de Sintaxe / Execução SQL (evita dupla penalização se o erro for apenas nome de tabela ou coluna)
  const hasSyntaxError = Boolean(act.error);
  const rawErrMsg = act.error || '';
  const isMissingTableRuntimeError =
    hasSyntaxError &&
    /(?:table\s+does\s+not\s+exist|unknown\s+table|no\s+such\s+table|tabela\s+.*\s+n[aã]o\s+existe)/i.test(
      rawErrMsg
    );
  const isMissingColumnRuntimeError =
    hasSyntaxError &&
    !isMissingTableRuntimeError &&
    /(?:column\s+does\s+not\s+exist|unknown\s+column|no\s+such\s+column|coluna\s+.*\s+n[aã]o\s+existe)/i.test(
      rawErrMsg
    );
  const isRealSyntaxError =
    hasSyntaxError && !isMissingTableRuntimeError && !isMissingColumnRuntimeError;

  const syntaxPct = isRealSyntaxError ? computeRulePenaltyPercent(syntaxRule, 1) : 0;
  rawEntries.push({
    key: 'syntax',
    label: !hasSyntaxError
      ? 'Executou sem erros de sintaxe'
      : isMissingTableRuntimeError
      ? `Execução interrompida por nome de tabela (${rawErrMsg}) — tratado apenas em Tabela`
      : isMissingColumnRuntimeError
      ? `Execução interrompida por nome de coluna (${rawErrMsg}) — tratado apenas em Colunas`
      : `Erro de execução: ${rawErrMsg}${syntaxPct > 0 ? ` (${buildModeTag(syntaxRule, 1)})` : ''}`,
    status: !hasSyntaxError ? 'ok' : isRealSyntaxError ? 'error' : 'partial',
    dedPct: syntaxPct,
    ...(isRealSyntaxError
      ? {
          occurrences: 1,
          weightPercent: syntaxRule.weightPercent,
          countingMode: syntaxRule.countingMode,
        }
      : {}),
  });

  // 3. Tabelas esperadas
  const missingTables = Array.from(expFeat.tables).filter((t) => !actFeat.tables.has(t));
  const tblSim = expFeat.tables.size > 0 ? jaccardSimilarity(expFeat.tables, actFeat.tables) : 1;
  if (expFeat.tables.size > 0 || isMissingTableRuntimeError) {
    const tblErrCount =
      missingTables.length > 0 ? missingTables.length : isMissingTableRuntimeError ? 1 : 0;
    const tblPct =
      tblErrCount > 0 ? computeRulePenaltyPercent(tableRule, tblErrCount) : 0;
    rawEntries.push({
      key: 'tables',
      label:
        tblErrCount === 0
          ? `Tabela(s) correta(s): ${Array.from(expFeat.tables).join(', ')}`
          : missingTables.length > 0
          ? `Tabela(s) ausente(s)/incorreta(s): ${missingTables.join(', ')}${
              tblPct > 0 ? ` (${buildModeTag(tableRule, tblErrCount)})` : ''
            }`
          : `Tabela inexistente na consulta (${rawErrMsg})${
              tblPct > 0 ? ` (${buildModeTag(tableRule, tblErrCount)})` : ''
            }`,
      status: tblErrCount === 0 ? 'ok' : tblSim > 0 ? 'partial' : 'error',
      dedPct: tblPct,
      ...(tblErrCount > 0
        ? {
            occurrences: tblErrCount,
            weightPercent: tableRule.weightPercent,
            countingMode: tableRule.countingMode,
          }
        : {}),
    });
  }

  // 4 & 5. Colunas Excedentes / Colunas Faltantes (sempre emite key 'col_count')
  const canEvalResultSet = !exp.error;
  if (canEvalResultSet && !hasSyntaxError) {
    // Quando AlaSQL retorna 0 linhas, columns[] vem vazio por limitação do driver; inferimos pelas projeções SELECT
    const expCols = exp.rows.length > 0 ? exp.columns.length : expFeat.selectItems.size;
    let actCols = act.columns.length;
    if (act.rows.length === 0 && expFeat.verb === 'SELECT' && actFeat.verb === 'SELECT') {
      if (actFeat.selectItems.has('*')) {
        actCols = expCols;
      } else {
        const expNormCols = new Set(
          Array.from(expFeat.selectItems).map((c) => (c.includes('.') ? c.split('.').pop()! : c))
        );
        const actNormCols = new Set(
          Array.from(actFeat.selectItems).map((c) => (c.includes('.') ? c.split('.').pop()! : c))
        );
        const matched = Array.from(expNormCols).filter((c) => actNormCols.has(c)).length;
        actCols =
          actNormCols.size === expNormCols.size && matched === expNormCols.size
            ? expCols
            : actNormCols.size;
      }
    }

    if (actCols > expCols) {
      const extraCount = actCols - expCols;
      const extraPct = computeRulePenaltyPercent(extraColsRule, extraCount);
      rawEntries.push({
        key: 'col_count',
        label: `Exibiu ${extraCount} coluna(s) excedente(s) (esperado ${expCols}, retornou ${actCols})${
          extraPct > 0 ? ` (${buildModeTag(extraColsRule, extraCount)})` : ''
        }`,
        status: extraPct > 0 ? 'partial' : 'ok',
        dedPct: extraPct,
        occurrences: extraCount,
        weightPercent: extraColsRule.weightPercent,
        countingMode: extraColsRule.countingMode,
      });
    } else if (expCols > actCols) {
      const missingCount = expCols - actCols;
      const missPct = computeRulePenaltyPercent(missingColsRule, missingCount);
      rawEntries.push({
        key: 'col_count',
        label: `Faltaram ${missingCount} coluna(s) (esperado ${expCols}, retornou ${actCols})${
          missPct > 0 ? ` (${buildModeTag(missingColsRule, missingCount)})` : ''
        }`,
        status: actCols > 0 ? 'partial' : 'error',
        dedPct: missPct,
        occurrences: missingCount,
        weightPercent: missingColsRule.weightPercent,
        countingMode: missingColsRule.countingMode,
      });
    } else {
      rawEntries.push({
        key: 'col_count',
        label: `Quantidade de colunas correta (${actCols})`,
        status: 'ok',
        dedPct: 0,
      });

      if (detectedReorderedInCombined || (sameRowsButReorderedNames && actCols >= 2)) {
        const reorderedPct = computeRulePenaltyPercent(reorderedColsRule, 1);
        rawEntries.push({
          key: 'reordered_columns',
          label: `Colunas corretas em ordem diferente${
            reorderedPct > 0 ? ` (${buildModeTag(reorderedColsRule, 1)})` : ''
          }`,
          status: reorderedPct > 0 ? 'partial' : 'ok',
          dedPct: reorderedPct,
          occurrences: 1,
          weightPercent: reorderedColsRule.weightPercent,
          countingMode: reorderedColsRule.countingMode,
        });
      }
    }
  } else if (isMissingColumnRuntimeError) {
    const expNormCols = new Set(
      Array.from(expFeat.selectItems).map((c) => (c.includes('.') ? c.split('.').pop()! : c))
    );
    const actNormCols = new Set(
      Array.from(actFeat.selectItems).map((c) => (c.includes('.') ? c.split('.').pop()! : c))
    );
    const missingByName = Array.from(expNormCols).filter((c) => c !== '*' && !actNormCols.has(c)).length;
    const wrongColCount = Math.max(1, missingByName);
    const missPct = computeRulePenaltyPercent(missingColsRule, wrongColCount);
    rawEntries.push({
      key: 'col_count',
      label: `Coluna incorreta ou inexistente (${rawErrMsg})${
        missPct > 0 ? ` (${buildModeTag(missingColsRule, wrongColCount)})` : ''
      }`,
      status: 'partial',
      dedPct: missPct,
      occurrences: wrongColCount,
      weightPercent: missingColsRule.weightPercent,
      countingMode: missingColsRule.countingMode,
    });
  } else {
    rawEntries.push({
      key: 'col_count',
      label: 'Colunas de saída não avaliadas (erro de sintaxe/execução)',
      status: 'error',
      dedPct: 0,
    });
  }

  // 6. Funções / Agregações ausentes
  const expectedAllFns = new Set([...expFeat.aggregates, ...expFeat.functions]);
  const actualAllFns = new Set([...actFeat.aggregates, ...actFeat.functions]);
  const missingFns = Array.from(expectedAllFns).filter((fn) => !actualAllFns.has(fn));
  if (expectedAllFns.size > 0) {
    const fnPct =
      missingFns.length > 0 ? computeRulePenaltyPercent(functionRule, missingFns.length) : 0;
    rawEntries.push({
      key: 'aggregates',
      label:
        missingFns.length === 0
          ? `Função/Agregação (${Array.from(expectedAllFns).join(', ')}) correta`
          : `Faltou função esperada (${missingFns.join(', ')})${
              fnPct > 0 ? ` (${buildModeTag(functionRule, missingFns.length)})` : ''
            }`,
      status:
        missingFns.length === 0
          ? 'ok'
          : missingFns.length < expectedAllFns.size
          ? 'partial'
          : 'error',
      dedPct: fnPct,
      ...(missingFns.length > 0
        ? {
            occurrences: missingFns.length,
            weightPercent: functionRule.weightPercent,
            countingMode: functionRule.countingMode,
          }
        : {}),
    });
  }

  // 7. Junções (JOIN) faltantes
  if (expFeat.joinCount > 0) {
    const missingJoins = Math.max(0, expFeat.joinCount - actFeat.joinCount);
    const joinPct =
      missingJoins > 0 ? computeRulePenaltyPercent(joinRule, missingJoins) : 0;
    rawEntries.push({
      key: 'joins',
      label:
        missingJoins === 0
          ? `Junção (JOIN) aplicada (${actFeat.joinCount})`
          : actFeat.joinCount > 0
          ? `Faltaram ${missingJoins} JOIN(s) (${actFeat.joinCount}/${expFeat.joinCount})${
              joinPct > 0 ? ` (${buildModeTag(joinRule, missingJoins)})` : ''
            }`
          : `Faltou cláusula JOIN esperada${
              joinPct > 0 ? ` (${buildModeTag(joinRule, missingJoins)})` : ''
            }`,
      status: missingJoins === 0 ? 'ok' : actFeat.joinCount > 0 ? 'partial' : 'error',
      dedPct: joinPct,
      ...(missingJoins > 0
        ? {
            occurrences: missingJoins,
            weightPercent: joinRule.weightPercent,
            countingMode: joinRule.countingMode,
          }
        : {}),
    });
  }

  // 8. Cláusulas obrigatórias ausentes
  const missingClauses: string[] = [];
  expFeat.clauses.forEach((cl) => {
    if (actFeat.clauses.has(cl)) {
      rawEntries.push({
        key: `clause_${cl.toLowerCase().replace(/\s+/g, '_')}`,
        label: `Cláusula ${cl} presente`,
        status: 'ok',
        dedPct: 0,
      });
    } else {
      missingClauses.push(cl);
    }
  });
  if (missingClauses.length > 0) {
    const totalClausePct = computeRulePenaltyPercent(clauseRule, missingClauses.length);
    const isUnique = clauseRule.countingMode === 'unique';
    const perClauseShare =
      !isUnique && missingClauses.length > 0
        ? roundPercent(totalClausePct / missingClauses.length)
        : 0;
    let allocated = 0;

    missingClauses.forEach((cl, idx) => {
      const share = isUnique
        ? idx === 0
          ? totalClausePct
          : 0
        : idx === missingClauses.length - 1
        ? roundPercent(Math.max(0, totalClausePct - allocated))
        : perClauseShare;
      allocated = roundPercent(allocated + share);

      rawEntries.push({
        key: `clause_${cl.toLowerCase().replace(/\s+/g, '_')}`,
        label:
          isUnique && idx > 0
            ? `Faltou cláusula ${cl} (penalidade única já aplicada)`
            : `Faltou cláusula ${cl} (cláusula obrigatória ausente${
                share > 0 ? ` • ${formatPenaltyPercent(share)}` : ''
              })`,
        status: 'error',
        dedPct: share,
        occurrences: 1,
        weightPercent: clauseRule.weightPercent,
        countingMode: clauseRule.countingMode,
      });
    });
  }

  // 9 & 10. Ordenação incorreta & Linhas divergentes na saída (sempre emite key 'row_overlap')
  let matchedRowsCount = 0;
  if (canEvalResultSet && !hasSyntaxError) {
    const rowsForOverlap = partialColMap
      ? projectRowsByColumnIndices(act.rows, act.columns, partialColMap)
      : act.rows;
    const overlap = multisetRowOverlapRatio(exp.rows, rowsForOverlap);
    matchedRowsCount = overlap.matchedCount;
    const fullRowsMatch =
      overlap.expectedCount > 0
        ? overlap.matchedCount === overlap.expectedCount &&
          exp.rows.length === rowsForOverlap.length
        : rowsForOverlap.length === 0;

    if (fullRowsMatch) {
      rawEntries.push({
        key: 'row_overlap',
        label: `Todas as ${overlap.expectedCount} linha(s) coincidem com o gabarito`,
        status: 'ok',
        dedPct: 0,
      });

      // Se as linhas batem como multiset, mas ORDER BY esperado não respeitou a ordem
      if (
        expFeat.clauses.has('ORDER BY') &&
        actFeat.clauses.has('ORDER BY') &&
        !areRowsOrderEqual(exp.rows, rowsForOverlap)
      ) {
        const orderPct = computeRulePenaltyPercent(orderRule, 1);
        rawEntries.push({
          key: 'wrong_ordering',
          label: `Ordenação divergente (ORDER BY presente, ordem diferente do gabarito)${
            orderPct > 0 ? ` (${buildModeTag(orderRule, 1)})` : ''
          }`,
          status: orderPct > 0 ? 'error' : 'ok',
          dedPct: orderPct,
          occurrences: 1,
          weightPercent: orderRule.weightPercent,
          countingMode: orderRule.countingMode,
        });
      }
    } else {
      const missingRows = Math.max(0, overlap.expectedCount - overlap.matchedCount);
      const extraRows = Math.max(0, rowsForOverlap.length - overlap.matchedCount);
      const divergentOccurrences = Math.max(1, missingRows + extraRows);
      const errorRatio = Math.max(0, Math.min(1, 1 - overlap.ratio));

      // Evita dupla penalização: quando erro estrutural já descontou pontos (ex.: faltou WHERE, tabela, JOIN, função, colunas),
      // a divergência de linhas decorre daquele erro e não deve ser cobrada em dobro.
      const hasPriorStructuralDeduction = rawEntries.some(
        (e) =>
          e.dedPct > 0 &&
          (e.key === 'verb' ||
            e.key === 'syntax' ||
            e.key === 'tables' ||
            e.key === 'col_count' ||
            e.key === 'aggregates' ||
            e.key === 'joins' ||
            e.key.startsWith('clause_'))
      );

      const rowsPct = hasPriorStructuralDeduction
        ? 0
        : computeRulePenaltyPercent(rowsRule, divergentOccurrences, errorRatio);

      rawEntries.push({
        key: 'row_overlap',
        label:
          hasPriorStructuralDeduction
            ? `${overlap.matchedCount} de ${overlap.expectedCount} linha(s) coincidem com o gabarito (sem dupla penalização: erro estrutural já descontado)`
            : overlap.matchedCount > 0
            ? `${overlap.matchedCount} de ${overlap.expectedCount} linha(s) de saída coincidem com o gabarito${
                rowsPct > 0 ? ` (${buildModeTag(rowsRule, divergentOccurrences)})` : ''
              }`
            : `0 de ${overlap.expectedCount} linha(s) de saída coincidem com o gabarito${
                rowsPct > 0 ? ` (${buildModeTag(rowsRule, divergentOccurrences)})` : ''
              }`,
        status: overlap.matchedCount > 0 ? 'partial' : 'error',
        dedPct: rowsPct,
        occurrences: divergentOccurrences,
        weightPercent: rowsRule.weightPercent,
        countingMode: rowsRule.countingMode,
      });
    }
  } else if (canEvalResultSet) {
    rawEntries.push({
      key: 'row_overlap',
      label: 'Saída / linhas não avaliadas (erro de sintaxe/execução)',
      status: 'error',
      dedPct: 0,
    });
  }

  // 11. Alias divergente (quando habilitado pelo Admin)
  if (aliasRule.enabled && aliasRule.weightPercent > 0 && expFeat.aliases.size > 0 && !hasSyntaxError) {
    const missingAliases = Array.from(expFeat.aliases).filter((al) => !actFeat.aliases.has(al));
    if (missingAliases.length > 0) {
      const aliasPct = computeRulePenaltyPercent(aliasRule, missingAliases.length);
      rawEntries.push({
        key: 'divergent_alias',
        label: `Alias(es) divergente(s): ${missingAliases.join(', ')} (${buildModeTag(
          aliasRule,
          missingAliases.length
        )})`,
        status: 'partial',
        dedPct: aliasPct,
        occurrences: missingAliases.length,
        weightPercent: aliasRule.weightPercent,
        countingMode: aliasRule.countingMode,
      });
    }
  }

  // Soma dedutiva em percentual (limitada ao teto de 100% -> nota mínima 0)
  const rawDeductedPct = rawEntries.reduce((acc, e) => acc + e.dedPct, 0);
  let remainingPct = Math.max(0, 100 - rawDeductedPct);

  // Trava 1: Teto opcional configurado pelo Admin em erro real de sintaxe/execução
  if (
    isRealSyntaxError &&
    profile.syntaxErrorCapPercent !== null &&
    remainingPct > profile.syntaxErrorCapPercent
  ) {
    const capLossPct = roundPercent(remainingPct - profile.syntaxErrorCapPercent);
    remainingPct = profile.syntaxErrorCapPercent;
    rawEntries.push({
      key: 'rule_cap',
      label: `Critério ${profile.label}: teto de ${formatPenaltyPercent(
        profile.syntaxErrorCapPercent
      )} devido a erro de sintaxe/execução`,
      status: 'error',
      dedPct: capLossPct,
    });
  }

  // Trava 2: Teto opcional configurado pelo Admin quando tabela está incorreta e 0 linhas coincidem
  if (
    expFeat.tables.size > 0 &&
    tblSim === 0 &&
    (hasSyntaxError || matchedRowsCount === 0) &&
    profile.wrongTableZeroRowsCapPercent !== null &&
    remainingPct > profile.wrongTableZeroRowsCapPercent
  ) {
    const capLossPct = roundPercent(remainingPct - profile.wrongTableZeroRowsCapPercent);
    remainingPct = profile.wrongTableZeroRowsCapPercent;
    rawEntries.push({
      key: 'rule_cap',
      label: `Teto de ${formatPenaltyPercent(
        profile.wrongTableZeroRowsCapPercent
      )}: tabela incorreta e 0 linhas coincidentes`,
      status: 'error',
      dedPct: capLossPct,
    });
  } else if (
    expFeat.tables.size > 0 &&
    actFeat.tables.size === 0 &&
    (hasSyntaxError || matchedRowsCount === 0) &&
    remainingPct > 15
  ) {
    // Trava anti-abuso dedicada: protege contra consultas triviais sem tabela alguma (ex.: SELECT 1;),
    // sem afetar consultas reais com erro de digitação no nome da tabela (ex.: FROM tb_parciente).
    const capLossPct = roundPercent(remainingPct - 15);
    remainingPct = 15;
    rawEntries.push({
      key: 'rule_cap',
      label: 'Teto anti-abuso de 15%: consulta sem tabela referenciada',
      status: 'error',
      dedPct: capLossPct,
    });
  }

  const clampedPct = Math.max(0, Math.min(100, remainingPct));
  const earnedPoints = roundPoints(maxPoints * (clampedPct / 100));
  const targetTotalDeduction = roundPoints(Math.max(0, roundedMax - earnedPoints));

  // Converte os percentuais em pontos garantindo que a soma dos descontos não passe de roundedMax
  const rawTotalDedPct = rawEntries.reduce((acc, e) => acc + e.dedPct, 0);
  const scaleFactor =
    rawTotalDedPct > 100 && rawTotalDedPct > 0 ? 100 / rawTotalDedPct : 1;

  const criterionItems: AutoGradeCriterionItem[] = rawEntries.map((entry) => {
    const effPct = entry.dedPct * scaleFactor;
    const deductedPoints = roundPoints(maxPoints * (effPct / 100));
    const finalStatus: AutoGradeCriterionItem['status'] =
      deductedPoints > 0 && entry.status !== 'bonus' ? 'error' : entry.status;
    return {
      key: entry.key,
      label: entry.label,
      status: finalStatus,
      maxPoints: deductedPoints,
      earnedPoints: 0,
      deductedPoints,
      ...(entry.occurrences !== undefined ? { occurrences: entry.occurrences } : {}),
      ...(entry.weightPercent !== undefined ? { weightPercent: entry.weightPercent } : {}),
      ...(entry.countingMode !== undefined ? { countingMode: entry.countingMode } : {}),
      ...(entry.dedPct > 0 ? { deductedPercent: roundPercent(entry.dedPct) } : {}),
    };
  });

  // Reconcilia eventual diferença de arredondamento para garantir invariante:
  // roundPoints(roundedMax - soma(deductedPoints)) === earnedPoints
  const currentTotalDeduction = roundPoints(
    criterionItems.reduce((acc, it) => acc + it.deductedPoints, 0)
  );
  const netDelta = roundPoints(targetTotalDeduction - currentTotalDeduction);
  if (Math.abs(netDelta) >= 0.01 && criterionItems.length > 0) {
    const targetAdjustItem =
      criterionItems
        .filter((it) => it.status !== 'ok' && it.deductedPoints > 0)
        .sort((a, b) => b.deductedPoints - a.deductedPoints)[0] ||
      criterionItems.find((it) => it.status !== 'ok') ||
      criterionItems[0];
    if (targetAdjustItem) {
      targetAdjustItem.deductedPoints = roundPoints(
        Math.max(0, targetAdjustItem.deductedPoints + netDelta)
      );
      targetAdjustItem.maxPoints = targetAdjustItem.deductedPoints;
    }
  }

  const breakdown = criterionItems.map(formatBreakdownLineFromCriterion);

  return {
    label,
    passed: earnedPoints >= roundedMax,
    status: earnedPoints >= roundedMax ? 'correct' : earnedPoints > 0 ? 'partial' : 'wrong',
    maxPoints: roundedMax,
    earnedPoints,
    studentSqlClean: act.statement,
    expectedSqlClean: exp.statement,
    expectedSummary,
    actualSummary,
    criterionItems,
    breakdown,
    ...(act.error ? { error: act.error } : {}),
  };
}

const ANCHOR_SEAL_REGEX = /^--\s*\[SQLEDITOR-SEAL-V\d+\].*$/i;
const ANCHOR_TAB_REGEX = /^--\s*===\s*ABA:\s*.+?===\s*$/i;
const ANCHOR_DECORATIVE_REGEX = /^(--|#|\/\/)\s*[=\-_*~#]{3,}\s*$/;
const ANCHOR_META_REGEX =
  /^(nome|aluno|turma|data|avaliação|avaliacao|curso|matrícula|matricula|obs|banco|selo criptográfico|integridade|não altere)\b/i;
const ANCHOR_QUESTION_REGEX =
  /^(?:quest[aã]o|exerc[ií]cio|item|q)\s*[#.:º°-]?\s*(\d{1,3})\b|^(\d{1,3})\s*(?:[)\]:]|(?:\.(?:\s|$))|(?:\-\s))/i;

interface RawQuestionAnchor {
  questionIndex: number; // 0-based
  questionNumber: number; // 1-based
  anchorLine: number; // 1-based
  sliceStartLine: number; // 1-based
  sliceEndLine: number; // 1-based inclusive
}

/**
 * Localiza marcadores explícitos de questões nos comentários do script original (-- 1., -- Questão 2, etc.),
 * mantendo ordem crescente única e calculando o intervalo de linhas [sliceStartLine..sliceEndLine] de cada bloco.
 */
function extractQuestionAnchorsFromRawSql(rawStud: string, totalQuestions: number): RawQuestionAnchor[] {
  if (!rawStud || totalQuestions <= 0) return [];
  const lines = rawStud.split('\n');
  const candidates: Array<{ questionNumber: number; anchorLine: number }> = [];
  let inBlockComment = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    if (inBlockComment) {
      const endIdx = trimmed.indexOf('*/');
      const inner = (endIdx !== -1 ? trimmed.slice(0, endIdx) : trimmed)
        .replace(/^\s*\*\s?/, '')
        .trim();
      if (endIdx !== -1) inBlockComment = false;
      if (inner && !ANCHOR_META_REGEX.test(inner)) {
        const m = inner.match(ANCHOR_QUESTION_REGEX);
        const qNum = m ? Number(m[1] || m[2]) : 0;
        if (qNum >= 1 && qNum <= totalQuestions) {
          candidates.push({ questionNumber: qNum, anchorLine: i + 1 });
        }
      }
      continue;
    }

    if (trimmed.startsWith('/*')) {
      const endIdx = trimmed.indexOf('*/', 2);
      const inner = (endIdx !== -1 ? trimmed.slice(2, endIdx) : trimmed.slice(2))
        .replace(/^\s*\*\s?/, '')
        .trim();
      if (endIdx === -1) inBlockComment = true;
      if (inner && !ANCHOR_META_REGEX.test(inner)) {
        const m = inner.match(ANCHOR_QUESTION_REGEX);
        const qNum = m ? Number(m[1] || m[2]) : 0;
        if (qNum >= 1 && qNum <= totalQuestions) {
          candidates.push({ questionNumber: qNum, anchorLine: i + 1 });
        }
      }
      continue;
    }

    if (ANCHOR_SEAL_REGEX.test(trimmed) || ANCHOR_TAB_REGEX.test(trimmed) || ANCHOR_DECORATIVE_REGEX.test(trimmed)) {
      continue;
    }

    if (trimmed.startsWith('--') || trimmed.startsWith('#') || trimmed.startsWith('//')) {
      const cleanComment = trimmed.replace(/^\s*(?:--|#|\/\/)\s?/, '').trim();
      if (!cleanComment || ANCHOR_META_REGEX.test(cleanComment)) continue;
      const m = cleanComment.match(ANCHOR_QUESTION_REGEX);
      const qNum = m ? Number(m[1] || m[2]) : 0;
      if (qNum >= 1 && qNum <= totalQuestions) {
        candidates.push({ questionNumber: qNum, anchorLine: i + 1 });
      }
    }
  }

  if (candidates.length === 0) return [];

  // Extrai a maior subsequência estritamente crescente de números de questão únicos
  const dpLen = new Array<number>(candidates.length).fill(1);
  const prevIdx = new Array<number>(candidates.length).fill(-1);
  let bestEnd = 0;

  for (let i = 0; i < candidates.length; i++) {
    for (let j = 0; j < i; j++) {
      if (candidates[j].questionNumber < candidates[i].questionNumber && dpLen[j] + 1 > dpLen[i]) {
        dpLen[i] = dpLen[j] + 1;
        prevIdx[i] = j;
      }
    }
    if (dpLen[i] >= dpLen[bestEnd]) {
      bestEnd = i;
    }
  }

  const ordered: Array<{ questionNumber: number; anchorLine: number }> = [];
  for (let cur = bestEnd; cur !== -1; cur = prevIdx[cur]) {
    ordered.push(candidates[cur]);
  }
  ordered.reverse();

  return ordered.map((item, idx) => ({
    questionIndex: item.questionNumber - 1,
    questionNumber: item.questionNumber,
    anchorLine: item.anchorLine,
    sliceStartLine: item.anchorLine,
    sliceEndLine: idx + 1 < ordered.length ? ordered[idx + 1].anchorLine - 1 : lines.length,
  }));
}

const MIN_SEMANTIC_AFFINITY = 0.55;

/**
 * Calcula afinidade semântica e estrutural entre uma questão esperada do gabarito e uma instrução SQL do aluno.
 */
function computeStatementAffinity(
  exp: IsolatedExecutionItem,
  cand: IsolatedExecutionItem
): number {
  const expFeat = extractSqlFeatures(exp.statement);
  const candFeat = extractSqlFeatures(cand.statement);

  let score = 0;
  const tblSim = jaccardSimilarity(expFeat.tables, candFeat.tables);

  if (!exp.error && !cand.error && areResultSetsEquivalent(exp.rows, cand.rows)) {
    if (exp.rows.length > 0) {
      score += 4.2;
    } else if (tblSim >= 0.3) {
      score += 2.6;
    }
  }

  score += tblSim * 1.8;

  if (expFeat.literals.size > 0 && candFeat.literals.size > 0) {
    score += jaccardSimilarity(expFeat.literals, candFeat.literals) * 1.5;
  }

  if (expFeat.selectItems.size > 0 && candFeat.selectItems.size > 0) {
    score += jaccardSimilarity(expFeat.selectItems, candFeat.selectItems) * 0.9;
  }

  if (expFeat.aggregates.size > 0 && candFeat.aggregates.size > 0) {
    score += jaccardSimilarity(expFeat.aggregates, candFeat.aggregates) * 0.6;
  }

  if (expFeat.functions.size > 0 && candFeat.functions.size > 0) {
    score += jaccardSimilarity(expFeat.functions, candFeat.functions) * 0.5;
  }

  if (expFeat.clauses.size > 0 && candFeat.clauses.size > 0) {
    score += jaccardSimilarity(expFeat.clauses, candFeat.clauses) * 0.4;
  }

  if (expFeat.joinCount > 0 && candFeat.joinCount > 0) {
    score += 0.35;
  }

  if (expFeat.verb && candFeat.verb) {
    score += expFeat.verb === candFeat.verb ? 0.35 : -0.25;
  }

  if (!exp.error && !cand.error) {
    const directOverlap = multisetRowOverlapRatio(exp.rows, cand.rows).ratio;
    if (directOverlap > 0) {
      score += directOverlap * 1.3;
    } else if (cand.columns.length > exp.columns.length) {
      const proj = findExpectedColumnProjection(exp.rows, cand.rows, exp.columns, cand.columns);
      if (proj?.multisetMatch) {
        score += 1.1;
      }
    }
  }

  return score;
}

/**
 * Alinha monotonicamente instruções SQL do aluno às questões esperadas por Programação Dinâmica,
 * preservando lacunas quando o aluno pulou questões sem deslocar as respostas posteriores.
 */
function alignStatementsSemantically(
  expectedResults: IsolatedExecutionItem[],
  studentResults: IsolatedExecutionItem[],
  candidateQuestionIndices?: number[]
): Map<number, { studentIndex: number; source: QuestionCutSource }> {
  const targetQs =
    candidateQuestionIndices && candidateQuestionIndices.length > 0
      ? candidateQuestionIndices
      : expectedResults.map((_, i) => i);

  const m = targetQs.length;
  const k = studentResults.length;
  const resultMap = new Map<number, { studentIndex: number; source: QuestionCutSource }>();
  if (m === 0 || k === 0) return resultMap;

  const scores: number[][] = Array.from({ length: m }, (_, qi) => {
    const exp = expectedResults[targetQs[qi]];
    return Array.from({ length: k }, (__, si) => {
      const aff = computeStatementAffinity(exp, studentResults[si]);
      if (aff < MIN_SEMANTIC_AFFINITY) return -1;
      const relQ = m > 1 ? qi / (m - 1) : 0;
      const relS = k > 1 ? si / (k - 1) : 0;
      return aff + 0.05 * (1 - Math.abs(relQ - relS));
    });
  });

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(k + 1).fill(0));
  const choice: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(k + 1).fill(0));
  // choice: 1 = match(qi-1, si-1), 2 = skip question (up), 3 = skip student stmt (left)

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= k; j++) {
      let best = dp[i - 1][j];
      let ch = 2;

      if (dp[i][j - 1] > best) {
        best = dp[i][j - 1];
        ch = 3;
      }

      const cell = scores[i - 1][j - 1];
      if (cell >= MIN_SEMANTIC_AFFINITY) {
        const candScore = dp[i - 1][j - 1] + cell;
        if (candScore >= best) {
          best = candScore;
          ch = 1;
        }
      }

      dp[i][j] = best;
      choice[i][j] = ch;
    }
  }

  const matchedPairs: Array<{ qi: number; si: number }> = [];
  let ci = m;
  let cj = k;
  while (ci > 0 && cj > 0) {
    const ch = choice[ci][cj];
    if (ch === 1) {
      matchedPairs.push({ qi: ci - 1, si: cj - 1 });
      ci--;
      cj--;
    } else if (ch === 2) {
      ci--;
    } else {
      cj--;
    }
  }
  matchedPairs.reverse();

  for (const p of matchedPairs) {
    resultMap.set(targetQs[p.qi], { studentIndex: p.si, source: 'semantic' });
  }

  // Recupera lacunas exatas 1-para-1 imprensadas entre âncoras confirmadas (ex: erro de digitação no nome da tabela)
  const sentinels = [
    { qi: -1, si: -1 },
    ...matchedPairs,
    { qi: m, si: k },
  ];
  for (let idx = 0; idx < sentinels.length - 1; idx++) {
    const left = sentinels[idx];
    const right = sentinels[idx + 1];
    const qGap = right.qi - left.qi - 1;
    const sGap = right.si - left.si - 1;
    const isStrictlySandwiched = idx > 0 && idx + 1 < sentinels.length - 1;
    const isFullExactCount = m === k;

    if (qGap > 0 && qGap === sGap && (isStrictlySandwiched || isFullExactCount)) {
      for (let step = 1; step <= qGap; step++) {
        const qIdx = targetQs[left.qi + step];
        const sIdx = left.si + step;
        if (!resultMap.has(qIdx)) {
          resultMap.set(qIdx, { studentIndex: sIdx, source: 'positional' });
        }
      }
    }
  }

  return resultMap;
}

/**
 * Avalia um bloco isolado pertencente a uma única questão (aceita 0, 1 ou múltiplas instruções no mesmo bloco
 * sem nunca deslocar as questões seguintes).
 */
function evaluateQuestionSlot(params: {
  label: string;
  exp: IsolatedExecutionItem;
  slotStmts: IsolatedExecutionItem[];
  questionWeight: number;
  strictness: AutoGradeStrictness;
  criteriaConfig?: GradingCriteriaConfigDoc;
  promptText: string;
  cut: AutoGradeQuestionCut;
  matchNote?: string;
}): AutoGradeQueryDetail {
  const { label, exp, slotStmts, questionWeight, strictness, criteriaConfig, promptText, cut, matchNote } = params;

  let evaluated: AutoGradeQueryDetail;
  if (slotStmts.length === 0) {
    evaluated = evaluateQuestionProportional(
      label,
      exp,
      undefined,
      questionWeight,
      undefined,
      strictness,
      criteriaConfig
    );
  } else if (slotStmts.length === 1) {
    evaluated = evaluateQuestionProportional(
      label,
      exp,
      slotStmts[0],
      questionWeight,
      matchNote,
      strictness,
      criteriaConfig
    );
  } else {
    const candidates = slotStmts.map((st) =>
      evaluateQuestionProportional(
        label,
        exp,
        st,
        questionWeight,
        matchNote,
        strictness,
        criteriaConfig
      )
    );
    let bestIdx = 0;
    for (let i = 1; i < candidates.length; i++) {
      const c = candidates[i];
      const bestCurr = candidates[bestIdx];
      if (c.passed && !bestCurr.passed) {
        bestIdx = i;
      } else if (c.passed === bestCurr.passed && (c.earnedPoints ?? 0) >= (bestCurr.earnedPoints ?? 0)) {
        bestIdx = i;
      }
    }
    let best = candidates[bestIdx];
    const combinedSql = slotStmts.map((s) => s.statement).join(';\n');
    // Se nenhum fragmento isolado passou 100%, consolida as funções/cláusulas/tabelas do bloco todo
    // para evitar falso erro de "faltou função/cláusula" quando o aluno digitou ';' ou ';;' no meio da resposta.
    if (!best.passed) {
      const mergedFeat = mergeBlockSqlFeatures(
        slotStmts[bestIdx].statement,
        slotStmts.map((s) => s.statement)
      );
      best = evaluateQuestionProportional(
        label,
        exp,
        slotStmts[bestIdx],
        questionWeight,
        matchNote,
        strictness,
        criteriaConfig,
        mergedFeat
      );
    }
    const infoNote = `ℹ Bloco da questão contém ${slotStmts.length} instruções SQL; avaliada a melhor correspondência sem deslocar as seguintes`;
    evaluated = {
      ...best,
      studentSqlClean: combinedSql,
      breakdown: [infoNote, ...(best.breakdown || [])],
    };
  }

  return {
    ...evaluated,
    ...(promptText ? { promptText } : {}),
    sourceStartLine: cut.startLine,
    sourceEndLine: cut.endLine,
    cutSource: cut.source,
  };
}

export interface AutoGradeStudentParams {
  studentSql: string;
  answerKeySql: string;
  setupDatabaseScripts: string[];
  strictness?: AutoGradeStrictness;
  maxScore?: number;
  criteriaConfig?: GradingCriteriaConfigDoc;
  gradingOrigin?: GradingOrigin;
  customQuestionCuts?: AutoGradeQuestionCut[];
  examTemplateSql?: string;
}

/**
 * Filtra e deduplica scripts de criação de banco de dados mantendo apenas os BDs efetivamente
 * referenciados por comandos USE da prova/gabarito (evita carregar bancos pesados de outras aulas).
 */
export function selectRelevantSetupScripts(
  setupScriptsSql: string[],
  referenceSqls: string[]
): string[] {
  const uniqueScripts: string[] = [];
  const seenNormalized = new Set<string>();
  for (const raw of setupScriptsSql || []) {
    const trimmed = (raw || '').trim();
    if (!trimmed) continue;
    const key = trimmed.replace(/\s+/g, ' ');
    if (seenNormalized.has(key)) continue;
    seenNormalized.add(key);
    uniqueScripts.push(raw);
  }
  if (uniqueScripts.length <= 1) return uniqueScripts;

  const referencedDbs: string[] = [];
  for (const refSql of referenceSqls || []) {
    const matches = Array.from((refSql || '').matchAll(/\bUSE\s+`?([a-zA-Z0-9_]+)`?/gi));
    for (const m of matches) {
      const db = (m[1] || '').toLowerCase();
      if (db && !referencedDbs.includes(db)) referencedDbs.push(db);
    }
    if (referencedDbs.length > 0) break;
  }

  if (referencedDbs.length === 0) return uniqueScripts;

  const picked: string[] = [];
  const pickedSet = new Set<string>();
  for (const dbName of referencedDbs) {
    const match = uniqueScripts.find((script) => {
      const declRegex = new RegExp(
        `\\b(?:CREATE\\s+DATABASE(?:\\s+IF\\s+NOT\\s+EXISTS)?|USE)\\s+\`?${dbName}\`?\\b`,
        'i'
      );
      return declRegex.test(script) || script.toLowerCase().includes(dbName);
    });
    if (match && !pickedSet.has(match)) {
      pickedSet.add(match);
      picked.push(match);
    }
  }

  return picked.length > 0 ? picked : uniqueScripts;
}

/**
 * Corrige automaticamente o código SQL do aluno comparando-o com o Gabarito SQL oficial,
 * eliminando todos os comentários de ambos antes de executar e pontuando de 0 a 100
 * com pesos iguais por questão, cortes por questão alinhados e análise proporcional de acertos parciais.
 */
export function autoGradeStudentSubmission(params: AutoGradeStudentParams): AutoGradeDetails {
  const strictness: AutoGradeStrictness = params.strictness || 'normal';
  const effectiveMaxScore =
    typeof params.maxScore === 'number' && Number.isFinite(params.maxScore) && params.maxScore > 0
      ? roundPoints(params.maxScore)
      : 100;
  const criteriaConfig = params.criteriaConfig
    ? normalizeGradingCriteriaConfig(params.criteriaConfig)
    : DEFAULT_GRADING_CRITERIA_CONFIG;
  const gradingOrigin = params.gradingOrigin;
  const rawStud = filterLegacyExampleTabBlocks(params.studentSql || '');
  const rawLines = rawStud.split('\n');
  const cleanKeySql = stripSqlComments(params.answerKeySql || '');
  const relevantSetupScripts = selectRelevantSetupScripts(params.setupDatabaseScripts, [
    params.answerKeySql || '',
    params.examTemplateSql || '',
    params.studentSql || '',
  ]);

  // Sem gabarito oficial: valida execução sem erro com escala 0–maxScore e pesos iguais por comando
  if (!cleanKeySql) {
    const studPieces = parseExecutableStatementsWithLines(rawStud);
    const studRes = executePreParsedStatementsIsolated(relevantSetupScripts, studPieces);
    if (studRes.length === 0) {
      const emptyCut: AutoGradeQuestionCut = {
        questionIndex: 0,
        questionNumber: 1,
        label: 'Questão #1',
        startLine: null,
        endLine: null,
        source: 'empty',
      };
      return {
        totalQueries: 1,
        passedQueries: 0,
        partialQueries: 0,
        maxScore: effectiveMaxScore,
        score: 0,
        strictness,
        ...(gradingOrigin ? { gradingOrigin } : {}),
        segmentationMode: 'semantic',
        questionCuts: [emptyCut],
        items: [
          {
            label: 'Questão #1',
            passed: false,
            status: 'wrong',
            maxPoints: effectiveMaxScore,
            earnedPoints: 0,
            studentSqlClean: '',
            expectedSqlClean: '',
            expectedSummary: 'Instruções SQL válidas (sem gabarito vinculado)',
            actualSummary: 'Nenhum comando SQL encontrado após remoção de comentários',
            breakdown: ['✗ Nenhum comando SQL encontrado'],
            sourceStartLine: null,
            sourceEndLine: null,
            cutSource: 'empty',
          },
        ],
      };
    }

    const weight = computeQuestionWeight(effectiveMaxScore, studRes.length);
    const cuts: AutoGradeQuestionCut[] = [];
    const items: AutoGradeQueryDetail[] = studRes.map((r, idx) => {
      const ok = !r.error;
      const lenientPartial = !ok && strictness === 'lenient' && r.statement.trim().length >= 8;
      const earned = ok ? roundPoints(weight) : lenientPartial ? roundPoints(weight * 0.3) : 0;
      const cut: AutoGradeQuestionCut = {
        questionIndex: idx,
        questionNumber: idx + 1,
        label: `Questão #${idx + 1}`,
        startLine: r.codeStartLine ?? null,
        endLine: r.codeEndLine ?? null,
        source: 'semantic',
      };
      cuts.push(cut);
      return {
        label: cut.label,
        passed: ok,
        status: ok ? 'correct' : lenientPartial ? 'partial' : 'wrong',
        maxPoints: roundPoints(weight),
        earnedPoints: earned,
        studentSqlClean: r.statement,
        expectedSqlClean: '',
        expectedSummary: 'Execução sem erros (sem gabarito oficial)',
        actualSummary: r.error
          ? `Erro: ${r.error}`
          : `${r.rows.length} registro(s) retornado(s)`,
        breakdown: [
          ok
            ? '✓ Executou sem erros'
            : lenientPartial
            ? `⚠ Critério Leve: considerou tentativa desenvolvida mesmo com erro (${r.error})`
            : `✗ Erro: ${r.error}`,
        ],
        sourceStartLine: cut.startLine,
        sourceEndLine: cut.endLine,
        cutSource: cut.source,
        ...(r.error ? { error: r.error } : {}),
      };
    });

    const passedCount = items.filter((i) => i.passed).length;
    const partialCount = items.filter((i) => i.status === 'partial').length;
    const totalScore =
      passedCount === items.length
        ? effectiveMaxScore
        : Math.min(
            effectiveMaxScore,
            roundPoints(items.reduce((acc, it) => acc + (it.earnedPoints || 0), 0))
          );

    return {
      totalQueries: items.length,
      passedQueries: passedCount,
      partialQueries: partialCount,
      maxScore: effectiveMaxScore,
      score: totalScore,
      strictness,
      ...(gradingOrigin ? { gradingOrigin } : {}),
      segmentationMode: 'semantic',
      questionCuts: cuts,
      items,
    };
  }

  const expectedResults = executeSqlScriptIsolated(relevantSetupScripts, cleanKeySql);
  if (expectedResults.length === 0) {
    return {
      totalQueries: 0,
      passedQueries: 0,
      partialQueries: 0,
      maxScore: effectiveMaxScore,
      score: 0,
      strictness,
      ...(gradingOrigin ? { gradingOrigin } : {}),
      segmentationMode: 'semantic',
      questionCuts: [],
      items: [],
    };
  }

  const totalQuestions = expectedResults.length;
  const questionWeight = computeQuestionWeight(effectiveMaxScore, totalQuestions);
  const extractedPrompts = extractExamQuestionPrompts({
    totalQuestions,
    examTemplateSql: params.examTemplateSql,
    answerKeySql: params.answerKeySql,
    studentSql: rawStud,
  });

  // Estrutura por questão após segmentação
  const slotPiecesByQuestion: ParsedSqlPiece[][] = Array.from({ length: totalQuestions }, () => []);
  const questionCuts: AutoGradeQuestionCut[] = Array.from({ length: totalQuestions }, (_, idx) => ({
    questionIndex: idx,
    questionNumber: idx + 1,
    label: `Questão #${idx + 1}`,
    startLine: null,
    endLine: null,
    source: 'empty' as QuestionCutSource,
  }));
  const matchNotes: Array<string | undefined> = new Array(totalQuestions).fill(undefined);
  let segmentationMode: 'manual' | 'anchor' | 'semantic' | 'hybrid' = 'semantic';
  let hasManualCuts = false;

  const hasValidCustomCuts =
    Array.isArray(params.customQuestionCuts) && params.customQuestionCuts.length > 0;

  if (hasValidCustomCuts) {
    // MODO A: Cortes manuais definidos pelo professor
    segmentationMode = 'manual';
    hasManualCuts = true;
    const cutByQ = new Map<number, AutoGradeQuestionCut>();
    for (const c of params.customQuestionCuts!) {
      cutByQ.set(c.questionIndex, c);
    }

    for (let qIdx = 0; qIdx < totalQuestions; qIdx++) {
      const manualCut = cutByQ.get(qIdx);
      if (manualCut && manualCut.startLine && manualCut.endLine) {
        const sLine = Math.max(1, Math.min(rawLines.length, manualCut.startLine));
        const eLine = Math.max(sLine, Math.min(rawLines.length, manualCut.endLine));
        const sliceText = rawLines.slice(sLine - 1, eLine).join('\n');
        const parsed = parseExecutableStatementsWithLines(sliceText).map((p) => ({
          ...p,
          codeStartLine: p.codeStartLine !== undefined ? p.codeStartLine + sLine - 1 : sLine,
          codeEndLine: p.codeEndLine !== undefined ? p.codeEndLine + sLine - 1 : eLine,
        }));
        slotPiecesByQuestion[qIdx] = parsed;
        questionCuts[qIdx] = {
          questionIndex: qIdx,
          questionNumber: qIdx + 1,
          label: `Questão #${qIdx + 1}`,
          startLine: sLine,
          endLine: eLine,
          source: 'manual',
        };
      } else {
        questionCuts[qIdx] = {
          questionIndex: qIdx,
          questionNumber: qIdx + 1,
          label: `Questão #${qIdx + 1}`,
          startLine: null,
          endLine: null,
          source: 'manual',
        };
      }
    }
  } else {
    const anchors = extractQuestionAnchorsFromRawSql(rawStud, totalQuestions);
    const anchoredPieces = new Map<number, ParsedSqlPiece[]>();

    for (const a of anchors) {
      const sliceText = rawLines.slice(a.sliceStartLine - 1, a.sliceEndLine).join('\n');
      const parsed = parseExecutableStatementsWithLines(sliceText).map((p) => ({
        ...p,
        codeStartLine:
          p.codeStartLine !== undefined ? p.codeStartLine + a.sliceStartLine - 1 : a.sliceStartLine,
        codeEndLine:
          p.codeEndLine !== undefined ? p.codeEndLine + a.sliceStartLine - 1 : a.sliceEndLine,
      }));
      anchoredPieces.set(a.questionIndex, parsed);
    }

    const lastAnchor = anchors.length > 0 ? anchors[anchors.length - 1] : null;
    const lastSlotCount = lastAnchor ? (anchoredPieces.get(lastAnchor.questionIndex)?.length ?? 0) : 0;
    const nonLastPopulatedCount = anchors.filter(
      (a) => a !== lastAnchor && (anchoredPieces.get(a.questionIndex)?.length ?? 0) > 0
    ).length;

    const isPureBottomWriter =
      anchors.length >= Math.max(2, Math.ceil(totalQuestions * 0.4)) &&
      nonLastPopulatedCount === 0 &&
      lastSlotCount >= 2;

    if (anchors.length > 0 && !isPureBottomWriter) {
      // MODO B: Segmentação guiada pelos marcadores de questão (-- 1., -- 2., ...)
      segmentationMode = 'anchor';

      // Verifica padrão híbrido: aluno deixou >= 2 blocos vazios antes do último marcador e concentrou >= 3 instruções no fim
      const emptyBeforeLast = anchors.filter(
        (a) => a !== lastAnchor && (anchoredPieces.get(a.questionIndex)?.length ?? 0) === 0
      );
      const isTrailingDumpHybrid =
        Boolean(lastAnchor) && emptyBeforeLast.length >= 2 && lastSlotCount >= 3;

      if (isTrailingDumpHybrid && lastAnchor) {
        segmentationMode = 'hybrid';
        for (const a of anchors) {
          if (a === lastAnchor) continue;
          const pieces = anchoredPieces.get(a.questionIndex) || [];
          if (pieces.length > 0) {
            slotPiecesByQuestion[a.questionIndex] = pieces;
            questionCuts[a.questionIndex] = {
              questionIndex: a.questionIndex,
              questionNumber: a.questionNumber,
              label: `Questão #${a.questionNumber}`,
              startLine: pieces[0].codeStartLine ?? a.sliceStartLine,
              endLine: pieces[pieces.length - 1].codeEndLine ?? a.sliceEndLine,
              source: 'anchor',
            };
          }
        }
        const trailingPieces = anchoredPieces.get(lastAnchor.questionIndex) || [];
        const populatedIndices = new Set(
          anchors
            .filter((a) => a !== lastAnchor && (anchoredPieces.get(a.questionIndex)?.length ?? 0) > 0)
            .map((a) => a.questionIndex)
        );
        const remainingQs = expectedResults
          .map((_, idx) => idx)
          .filter((idx) => !populatedIndices.has(idx));
        const trailingExec = executePreParsedStatementsIsolated(
          relevantSetupScripts,
          trailingPieces
        );
        const aligned = alignStatementsSemantically(expectedResults, trailingExec, remainingQs);
        aligned.forEach((mapping, qIdx) => {
          const piece = trailingPieces[mapping.studentIndex];
          if (!piece) return;
          slotPiecesByQuestion[qIdx] = [piece];
          questionCuts[qIdx] = {
            questionIndex: qIdx,
            questionNumber: qIdx + 1,
            label: `Questão #${qIdx + 1}`,
            startLine: piece.codeStartLine ?? null,
            endLine: piece.codeEndLine ?? null,
            source: 'bottom',
          };
          matchNotes[qIdx] = `bloco final alinhado semanticamente (L${piece.codeStartLine ?? '?'})`;
        });
      } else {
        for (const a of anchors) {
          const pieces = anchoredPieces.get(a.questionIndex) || [];
          if (pieces.length > 0) {
            slotPiecesByQuestion[a.questionIndex] = pieces;
            questionCuts[a.questionIndex] = {
              questionIndex: a.questionIndex,
              questionNumber: a.questionNumber,
              label: `Questão #${a.questionNumber}`,
              startLine: pieces[0].codeStartLine ?? a.sliceStartLine,
              endLine: pieces[pieces.length - 1].codeEndLine ?? a.sliceEndLine,
              source: 'anchor',
            };
          }
        }
      }
    } else {
      // MODO C: Sem marcadores úteis ou aluno escreveu todas as respostas ao final (Bottom-writer)
      segmentationMode = 'semantic';
      const sourceForParsing =
        isPureBottomWriter && lastAnchor
          ? rawLines
              .map((ln, idx) => (idx + 1 >= lastAnchor.sliceStartLine ? ln : ''))
              .join('\n')
          : rawStud;
      const unanchoredPieces = parseExecutableStatementsWithLines(sourceForParsing);
      const unanchoredExec = executePreParsedStatementsIsolated(
        relevantSetupScripts,
        unanchoredPieces
      );
      const aligned = alignStatementsSemantically(expectedResults, unanchoredExec);
      const cutSourceUsed: QuestionCutSource = isPureBottomWriter ? 'bottom' : 'semantic';

      aligned.forEach((mapping, qIdx) => {
        const piece = unanchoredPieces[mapping.studentIndex];
        if (!piece) return;
        slotPiecesByQuestion[qIdx] = [piece];
        questionCuts[qIdx] = {
          questionIndex: qIdx,
          questionNumber: qIdx + 1,
          label: `Questão #${qIdx + 1}`,
          startLine: piece.codeStartLine ?? null,
          endLine: piece.codeEndLine ?? null,
          source: mapping.source === 'positional' && !isPureBottomWriter ? 'positional' : cutSourceUsed,
        };
        if (mapping.studentIndex !== qIdx) {
          matchNotes[qIdx] = `pareado com instrução #${mapping.studentIndex + 1}`;
        }
      });
    }
  }

  // Executa todas as instruções selecionadas em uma única sessão AlaSQL respeitando a ordem das questões
  const orderedPieces: ParsedSqlPiece[] = [];
  const sliceRanges: Array<{ start: number; end: number }> = [];
  for (let qIdx = 0; qIdx < totalQuestions; qIdx++) {
    const pieces = slotPiecesByQuestion[qIdx];
    const start = orderedPieces.length;
    orderedPieces.push(...pieces);
    sliceRanges.push({ start, end: orderedPieces.length });
  }

  const executedAll =
    orderedPieces.length > 0
      ? executePreParsedStatementsIsolated(relevantSetupScripts, orderedPieces)
      : [];

  const items: AutoGradeQueryDetail[] = expectedResults.map((exp, idx) => {
    const range = sliceRanges[idx];
    const slotStmts = executedAll.slice(range.start, range.end);
    const promptText = (extractedPrompts[idx] || '').trim();
    return evaluateQuestionSlot({
      label: `Questão #${idx + 1}`,
      exp,
      slotStmts,
      questionWeight,
      strictness,
      criteriaConfig,
      promptText,
      cut: questionCuts[idx],
      matchNote: matchNotes[idx],
    });
  });

  const passedQueries = items.filter((i) => i.status === 'correct' || i.passed).length;
  const partialQueries = items.filter((i) => i.status === 'partial').length;
  const rawTotal = items.reduce((acc, item) => acc + (item.earnedPoints || 0), 0);
  // Se todas as questões passaram exatamente, garante exatamente effectiveMaxScore (evita arredondamento em dízimas)
  const score =
    passedQueries === totalQuestions
      ? effectiveMaxScore
      : Math.min(effectiveMaxScore, roundPoints(rawTotal));

  return {
    totalQueries: totalQuestions,
    passedQueries,
    partialQueries,
    maxScore: effectiveMaxScore,
    score,
    strictness,
    ...(gradingOrigin ? { gradingOrigin } : {}),
    questionCuts,
    segmentationMode,
    hasManualCuts,
    items,
  };
}

/**
 * Calcula previamente os cortes automáticos e a prévia de correção de uma entrega sem alterar o banco.
 */
export function previewSubmissionQuestionCuts(params: {
  studentSql: string;
  answerKeySql: string;
  setupDatabaseScripts: string[];
  strictness?: AutoGradeStrictness;
  maxScore?: number;
  criteriaConfig?: GradingCriteriaConfigDoc;
  examTemplateSql?: string;
}): AutoGradeDetails {
  return autoGradeStudentSubmission({
    ...params,
    gradingOrigin: 'individual',
  });
}
