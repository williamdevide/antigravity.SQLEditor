import alasql from 'alasql';
import { registerMySQLFunctions, preprocessSqlQuery } from './mysqlFunctions';
import { parseSqlStatementsWithRanges } from './sqlStatementParser';
import { extractExamQuestionPrompts } from '../utils/examPromptExtractor';
import type {
  AutoGradeCriterionItem,
  AutoGradeDetails,
  AutoGradeQueryDetail,
  AutoGradeQuestionCut,
  AutoGradeStrictness,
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
  actualCols: string[]
): ExtraColumnProjectionResult | null {
  const k = expectedCols.length;
  const m = actualCols.length;
  if (k === 0 || m <= k) return null;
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
  actualCols: string[]
): number[] | null {
  const k = expectedCols.length;
  const m = actualCols.length;
  if (k === 0 || m <= k) return null;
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

  // Projeções do SELECT
  const selectItems = new Set<string>();
  if (verb === 'SELECT') {
    const selMatch = normalized.match(/^SELECT\s+(?:DISTINCT\s+)?([\s\S]+?)(?:\bFROM\b|$)/i);
    if (selMatch && selMatch[1]) {
      const cols = selMatch[1].split(',').map((c) =>
        c
          .replace(/\s+AS\s+[`"\wÀ-ú]+$/i, '')
          .replace(/[`\s]/g, '')
          .toLowerCase()
      );
      cols.forEach((c) => {
        if (c) selectItems.add(c);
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

  // Funções escalares/auxiliares (usadas apenas para afinidade semântica)
  const functions = new Set<string>();
  const fnRegex = /\b(UPPER|LOWER|ROUND|DATE_FORMAT|DATEDIFF|CURDATE|MONTH|YEAR|CONCAT|SUBSTRING|LEFT|RIGHT|COALESCE|IFNULL)\b/gi;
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

  return { verb, tables, joinCount, selectItems, aggregates, clauses, literals, functions };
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
  return Math.round(val * 10) / 10;
}

function formatDeductionTag(deductedPoints: number): string {
  if (deductedPoints <= 0) return '';
  const rounded = roundPoints(deductedPoints);
  if (rounded <= 0) return '';
  return ` (-${rounded.toFixed(1).replace('.', ',')} ${rounded === 1 ? 'pt' : 'pts'})`;
}

function formatBreakdownLineFromCriterion(c: AutoGradeCriterionItem): string {
  const prefix =
    c.status === 'ok'
      ? '✓'
      : c.status === 'partial'
      ? '⚠'
      : c.status === 'bonus'
      ? '+'
      : '✗';
  if (c.status === 'bonus' && c.earnedPoints > 0) {
    return `${prefix} ${c.label} (+${c.earnedPoints.toFixed(1).replace('.', ',')} ${
      c.earnedPoints === 1 ? 'pt' : 'pts'
    })`;
  }
  return `${prefix} ${c.label}${formatDeductionTag(c.deductedPoints)}`;
}

/**
 * Avalia proporcionalmente uma questão individual comparando a resposta do aluno com o gabarito
 * conforme o nível de exigência escolhido: Leve, Normal ou Rigoroso, registrando também
 * os descontos individuais exatos de cada erro.
 */
function evaluateQuestionProportional(
  label: string,
  exp: IsolatedExecutionItem,
  act: IsolatedExecutionItem | undefined,
  maxPoints: number,
  matchNote?: string,
  strictness: AutoGradeStrictness = 'normal'
): AutoGradeQueryDetail {
  const roundedMax = roundPoints(maxPoints);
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

  // Caso 100% equivalente no resultado da execução
  if (!exp.error && !act.error && areResultSetsEquivalent(exp.rows, act.rows)) {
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

  // Avaliação parcial proporcional por pedaços corretos conforme critério
  const expFeat = extractSqlFeatures(exp.statement);
  const actFeat = extractSqlFeatures(act.statement);

  // Regra especial do Modo Leve: se o aluno atendeu ao que o enunciado pediu (mesmas linhas, valores
  // e ordenação quando exigida), porém exibiu coluna(s) a mais, desconta apenas 0,5 ponto na questão.
  const hasExtraColumns =
    strictness === 'lenient' &&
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
      const penalty = AUTO_GRADE_WEIGHTS_BY_STRICTNESS.lenient.extraColumnsFixedPenalty ?? 0.5;
      const earnedPoints = roundPoints(Math.max(0, maxPoints - penalty));
      const actualPenalty = roundPoints(Math.max(0, roundedMax - earnedPoints));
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
          key: 'extra_columns_fixed',
          label: `Critério Leve: exibiu ${extraColProj.extraColumnCount} coluna(s) a mais${extraColsSuffix}`,
          status: 'partial',
          maxPoints: actualPenalty,
          earnedPoints: 0,
          deductedPoints: actualPenalty,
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
  }

  // Caso combinado no Modo Leve: colunas a mais + outro erro (ex.: WHERE/ORDER BY/LIMIT) ->
  // projeta as colunas esperadas para avaliar os demais erros normalmente sem zerar a sobreposição de linhas.
  const partialColMap = hasExtraColumns
    ? extraColProj?.columnIndices ??
      inferColumnMappingForPartialOverlap(exp.rows, act.rows, exp.columns, act.columns)
    : null;

  const weights = AUTO_GRADE_WEIGHTS_BY_STRICTNESS[strictness] || AUTO_GRADE_WEIGHTS_BY_STRICTNESS.normal;
  const rawCriteria: Array<{
    key: string;
    label: string;
    status: AutoGradeCriterionItem['status'];
    rawMax: number;
    rawEarned: number;
  }> = [];

  // Normaliza pesos de saída caso o gabarito possua erro (exp.error)
  const canEvalResultSet = !exp.error;
  const resultWeightPool = weights.cols + weights.rows;
  const weightScale = canEvalResultSet || resultWeightPool >= 1 ? 1 : 1 / (1 - resultWeightPool);

  // 1. Verbo SQL principal
  const verbMax = weights.verb * weightScale * maxPoints;
  const sameVerb = Boolean(expFeat.verb && expFeat.verb === actFeat.verb);
  rawCriteria.push({
    key: 'verb',
    label: sameVerb
      ? `Comando ${actFeat.verb} correto`
      : `Comando esperado: ${expFeat.verb || 'SQL'} (aluno usou ${actFeat.verb || 'desconhecido'})`,
    status: sameVerb ? 'ok' : 'error',
    rawMax: verbMax,
    rawEarned: sameVerb ? verbMax : 0,
  });

  // 2. Estrutura SQL (calculada antes para avaliar elegibilidade de bônus parcial de sintaxe no Modo Leve)
  const structureDefs: Array<{
    key: string;
    label: string;
    status: AutoGradeCriterionItem['status'];
    score: number;
  }> = [];

  let tblSim = 1;
  if (expFeat.tables.size > 0) {
    tblSim = jaccardSimilarity(expFeat.tables, actFeat.tables);
    structureDefs.push({
      key: 'tables',
      label:
        tblSim === 1
          ? `Tabela(s) correta(s): ${Array.from(expFeat.tables).join(', ')}`
          : tblSim > 0
          ? `Tabela(s) parcialmente corretas (${Math.round(tblSim * 100)}%)`
          : `Tabela(s) esperada(s): ${Array.from(expFeat.tables).join(', ')}`,
      status: tblSim === 1 ? 'ok' : tblSim > 0 ? 'partial' : 'error',
      score: tblSim,
    });
  }

  if (expFeat.selectItems.size > 0) {
    let colSim = jaccardSimilarity(expFeat.selectItems, actFeat.selectItems);
    let colLabel = '';
    let colStatus: AutoGradeCriterionItem['status'] = 'error';
    if (partialColMap && colSim < 0.85) {
      colSim = 0.85;
      colLabel = `Exibiu ${act.columns.length - exp.columns.length} coluna(s) a mais (colunas esperadas presentes)`;
      colStatus = 'partial';
    } else if (colSim >= 0.8) {
      colLabel = 'Colunas/expressões projetadas compatíveis';
      colStatus = 'ok';
    } else if (colSim > 0) {
      colLabel = `Colunas/expressões parcialmente compatíveis (${Math.round(colSim * 100)}%)`;
      colStatus = 'partial';
    } else {
      colLabel = 'Colunas projetadas diferem do gabarito';
      colStatus = 'error';
    }
    structureDefs.push({
      key: 'select_items',
      label: colLabel,
      status: colStatus,
      score: colSim,
    });
  }

  if (expFeat.joinCount > 0) {
    const joinScore =
      actFeat.joinCount > 0 ? Math.min(actFeat.joinCount, expFeat.joinCount) / expFeat.joinCount : 0;
    structureDefs.push({
      key: 'joins',
      label:
        joinScore === 1
          ? `Junção (JOIN) aplicada (${actFeat.joinCount})`
          : joinScore > 0
          ? `Faltou parte dos JOINs (${actFeat.joinCount}/${expFeat.joinCount})`
          : 'Faltou cláusula JOIN esperada',
      status: joinScore === 1 ? 'ok' : joinScore > 0 ? 'partial' : 'error',
      score: joinScore,
    });
  }

  if (expFeat.aggregates.size > 0) {
    const aggSim = jaccardSimilarity(expFeat.aggregates, actFeat.aggregates);
    structureDefs.push({
      key: 'aggregates',
      label:
        aggSim === 1
          ? `Agregação/Modificador (${Array.from(expFeat.aggregates).join(', ')}) correto`
          : aggSim > 0
          ? 'Agregações parcialmente corretas'
          : `Faltou função esperada (${Array.from(expFeat.aggregates).join(', ')})`,
      status: aggSim === 1 ? 'ok' : aggSim > 0 ? 'partial' : 'error',
      score: aggSim,
    });
  }

  expFeat.clauses.forEach((cl) => {
    const hasClause = actFeat.clauses.has(cl);
    structureDefs.push({
      key: `clause_${cl.toLowerCase().replace(/\s+/g, '_')}`,
      label: hasClause ? `Cláusula ${cl} presente` : `Faltou cláusula ${cl}`,
      status: hasClause ? 'ok' : 'error',
      score: hasClause ? 1 : 0,
    });
  });

  const avgStructure =
    structureDefs.length > 0
      ? structureDefs.reduce((acc, s) => acc + s.score, 0) / structureDefs.length
      : 0;

  // 2B. Execução sem erros de sintaxe (no Modo Leve, sintaxe inválida com lógica boa recebe pequeno crédito parcial,
  // sem jamais empatar com execução limpa)
  const syntaxMax = weights.noError * weightScale * maxPoints;
  const syntaxPartialBonus =
    act.error && strictness === 'lenient' && sameVerb && avgStructure >= 0.4
      ? weights.syntaxErrorBonus * weightScale * maxPoints
      : 0;
  rawCriteria.push({
    key: 'syntax',
    label: !act.error
      ? 'Executou sem erros de sintaxe'
      : syntaxPartialBonus > 0
      ? `Erro de sintaxe com crédito parcial pela lógica SQL (${act.error})`
      : `Erro de execução: ${act.error}`,
    status: !act.error ? 'ok' : syntaxPartialBonus > 0 ? 'partial' : 'error',
    rawMax: syntaxMax,
    rawEarned: !act.error ? syntaxMax : syntaxPartialBonus,
  });

  // Registra itens de estrutura SQL
  const structurePoolMax = weights.structure * weightScale * maxPoints;
  if (structureDefs.length > 0) {
    const eachStructMax = structurePoolMax / structureDefs.length;
    structureDefs.forEach((def) => {
      rawCriteria.push({
        key: def.key,
        label: def.label,
        status: def.status,
        rawMax: eachStructMax,
        rawEarned: eachStructMax * def.score,
      });
    });
  } else {
    const fallbackEarned = sameVerb ? weights.structureFallback * weightScale * maxPoints : 0;
    rawCriteria.push({
      key: 'structure_fallback',
      label: sameVerb ? 'Estrutura SQL básica compatível' : 'Estrutura SQL incompatível',
      status: fallbackEarned > 0 ? 'partial' : 'error',
      rawMax: structurePoolMax,
      rawEarned: fallbackEarned,
    });
  }

  // 3. Sobreposição de resultado (colunas + linhas coincidentes — sempre emite shapes explícitos!)
  let matchedRowsCount = 0;
  if (canEvalResultSet) {
    const colsMax = weights.cols * maxPoints;
    const rowsMax = weights.rows * maxPoints;

    if (!act.error) {
      const expCols = exp.columns.length;
      const actCols = act.columns.length;
      const colCountScore =
        expCols === 0 && actCols === 0
          ? 1
          : Math.max(0, 1 - Math.abs(expCols - actCols) / Math.max(expCols, actCols, 1));
      rawCriteria.push({
        key: 'col_count',
        label:
          expCols === actCols
            ? `Quantidade de colunas correta (${actCols})`
            : `Quantidade de colunas diferente (esperado ${expCols}, retornou ${actCols})`,
        status: expCols === actCols ? 'ok' : colCountScore > 0 ? 'partial' : 'error',
        rawMax: colsMax,
        rawEarned: colsMax * colCountScore,
      });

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

      rawCriteria.push({
        key: 'row_overlap',
        label: fullRowsMatch
          ? `Todas as ${overlap.expectedCount} linha(s) coincidem com o gabarito`
          : overlap.matchedCount > 0
          ? `${overlap.matchedCount} de ${overlap.expectedCount} linha(s) de saída coincidem com o gabarito`
          : `0 de ${overlap.expectedCount} linha(s) de saída coincidem com o gabarito`,
        status: fullRowsMatch ? 'ok' : overlap.matchedCount > 0 ? 'partial' : 'error',
        rawMax: rowsMax,
        rawEarned: rowsMax * overlap.ratio,
      });
    } else {
      rawCriteria.push({
        key: 'col_count',
        label: 'Colunas de saída não avaliadas (erro de sintaxe/execução)',
        status: 'error',
        rawMax: colsMax,
        rawEarned: 0,
      });
      rawCriteria.push({
        key: 'row_overlap',
        label: 'Saída / linhas não avaliadas (erro de sintaxe/execução)',
        status: 'error',
        rawMax: rowsMax,
        rawEarned: 0,
      });
    }
  }

  // Soma bruta dos critérios antes das travas
  const rawEarnedTotal = rawCriteria.reduce((acc, c) => acc + c.rawEarned, 0);
  let ratio = maxPoints > 0 ? rawEarnedTotal / maxPoints : 0;
  let capNote: string | null = null;
  let floorBonusPts = 0;

  // Trava 1: Teto de erro de sintaxe por nível (Rigoroso = 35%, Leve = 65%)
  if (act.error && weights.syntaxErrorCap !== null && ratio > weights.syntaxErrorCap) {
    ratio = weights.syntaxErrorCap;
    const capPct = Math.round(weights.syntaxErrorCap * 100);
    capNote = `Critério ${AUTO_GRADE_STRICTNESS_META[strictness].label}: teto de ${capPct}% devido a erro de sintaxe/execução`;
  }

  // Trava 2: Tabela esperada ausente E 0 linhas coincidentes -> teto de 15% (evita 3,5 pts em SELECT 1)
  if (
    expFeat.tables.size > 0 &&
    tblSim === 0 &&
    (Boolean(act.error) || matchedRowsCount === 0) &&
    ratio > weights.wrongTableZeroRowsCap
  ) {
    ratio = weights.wrongTableZeroRowsCap;
    capNote = `Teto de ${Math.round(weights.wrongTableZeroRowsCap * 100)}%: tabela incorreta e 0 linhas coincidentes`;
  }

  // Piso mínimo de tentativa no Modo Leve apenas quando não houve erro de tabela + 0 linhas
  const hitWrongTableCap =
    expFeat.tables.size > 0 && tblSim === 0 && (Boolean(act.error) || matchedRowsCount === 0);
  if (
    strictness === 'lenient' &&
    !hitWrongTableCap &&
    (sameVerb || avgStructure > 0) &&
    ratio < 0.15
  ) {
    floorBonusPts = roundPoints((0.15 - ratio) * maxPoints);
    ratio = 0.15;
  }

  const clampedRatio = Math.min(weights.maxPartial, Math.max(0, ratio));
  let earnedPoints = roundPoints(maxPoints * clampedRatio);

  // Se houve colunas extras combinadas com outro erro no Modo Leve, nunca ultrapassa o teto de caso puro (maxPoints - 0,5)
  if (hasExtraColumns && maxPoints >= 1) {
    const combinedCap = roundPoints(Math.max(0, maxPoints - 0.6));
    if (earnedPoints > combinedCap) {
      earnedPoints = combinedCap;
      if (!capNote) {
        capNote = 'Ajuste de teto por combinação de colunas extras e outro erro';
      }
    }
  }

  // Constrói criterionItems arredondados e reconcilia exatamente com (roundedMax - earnedPoints)
  const criterionItems: AutoGradeCriterionItem[] = rawCriteria.map((rc) => {
    const itemMax = roundPoints(rc.rawMax);
    const itemEarned = Math.min(itemMax, roundPoints(rc.rawEarned));
    const itemDeducted = roundPoints(Math.max(0, itemMax - itemEarned));
    return {
      key: rc.key,
      label: rc.label,
      status: rc.status,
      maxPoints: itemMax,
      earnedPoints: itemEarned,
      deductedPoints: itemDeducted,
    };
  });

  // Garante que a soma dos maxPoints individuais fecha com roundedMax sem punir itens 'ok'
  const sumMax = roundPoints(criterionItems.reduce((acc, it) => acc + it.maxPoints, 0));
  const maxDrift = roundPoints(roundedMax - sumMax);
  if (Math.abs(maxDrift) >= 0.05 && criterionItems.length > 0) {
    const largestMaxItem = criterionItems.reduce((best, cur) =>
      cur.maxPoints >= best.maxPoints ? cur : best
    );
    largestMaxItem.maxPoints = roundPoints(Math.max(0, largestMaxItem.maxPoints + maxDrift));
    if (largestMaxItem.status === 'ok') {
      largestMaxItem.earnedPoints = largestMaxItem.maxPoints;
      largestMaxItem.deductedPoints = 0;
    } else {
      largestMaxItem.deductedPoints = roundPoints(
        Math.max(0, largestMaxItem.maxPoints - largestMaxItem.earnedPoints)
      );
    }
  }

  if (floorBonusPts >= 0.1) {
    criterionItems.push({
      key: 'lenient_floor',
      label: 'Critério Leve: garantia mínima para tentativa SQL',
      status: 'bonus',
      maxPoints: 0,
      earnedPoints: floorBonusPts,
      deductedPoints: 0,
    });
  }

  const targetTotalDeduction = roundPoints(Math.max(0, roundedMax - earnedPoints));
  const currentTotalDeduction = roundPoints(
    criterionItems.reduce((acc, it) => acc + it.deductedPoints, 0)
  );
  const netDelta = roundPoints(targetTotalDeduction - currentTotalDeduction);

  if (netDelta >= 0.2 && capNote) {
    criterionItems.push({
      key: 'rule_cap',
      label: capNote,
      status: 'error',
      maxPoints: 0,
      earnedPoints: 0,
      deductedPoints: netDelta,
    });
  } else if (netDelta <= -0.2 && floorBonusPts < 0.1) {
    criterionItems.push({
      key: 'lenient_floor',
      label: 'Critério Leve: ajuste de garantia mínima',
      status: 'bonus',
      maxPoints: 0,
      earnedPoints: roundPoints(-netDelta),
      deductedPoints: 0,
    });
  } else if (Math.abs(netDelta) >= 0.05) {
    // Reconcilia pequeno resíduo de arredondamento exclusivamente em itens com erro/parcial (nunca em 'ok')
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
    }
  }

  const breakdown = criterionItems.map(formatBreakdownLineFromCriterion);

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
  promptText: string;
  cut: AutoGradeQuestionCut;
  matchNote?: string;
}): AutoGradeQueryDetail {
  const { label, exp, slotStmts, questionWeight, strictness, promptText, cut, matchNote } = params;

  let evaluated: AutoGradeQueryDetail;
  if (slotStmts.length === 0) {
    evaluated = evaluateQuestionProportional(label, exp, undefined, questionWeight, undefined, strictness);
  } else if (slotStmts.length === 1) {
    evaluated = evaluateQuestionProportional(label, exp, slotStmts[0], questionWeight, matchNote, strictness);
  } else {
    const candidates = slotStmts.map((st) =>
      evaluateQuestionProportional(label, exp, st, questionWeight, matchNote, strictness)
    );
    let best = candidates[0];
    for (let i = 1; i < candidates.length; i++) {
      const c = candidates[i];
      if (c.passed && !best.passed) {
        best = c;
      } else if (c.passed === best.passed && (c.earnedPoints ?? 0) >= (best.earnedPoints ?? 0)) {
        best = c;
      }
    }
    const combinedSql = slotStmts.map((s) => s.statement).join(';\n');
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
  const gradingOrigin = params.gradingOrigin;
  const rawStud = filterLegacyExampleTabBlocks(params.studentSql || '');
  const rawLines = rawStud.split('\n');
  const cleanKeySql = stripSqlComments(params.answerKeySql || '');
  const relevantSetupScripts = selectRelevantSetupScripts(params.setupDatabaseScripts, [
    params.answerKeySql || '',
    params.examTemplateSql || '',
    params.studentSql || '',
  ]);

  // Sem gabarito oficial: valida execução sem erro com escala 0–100 e pesos iguais por comando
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
        maxScore: 100,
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
            maxPoints: 100,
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

    const weight = 100 / studRes.length;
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
    const totalScore = Math.min(
      100,
      roundPoints(items.reduce((acc, it) => acc + (it.earnedPoints || 0), 0))
    );

    return {
      totalQueries: items.length,
      passedQueries: passedCount,
      partialQueries: partialCount,
      maxScore: 100,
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
      maxScore: 100,
      score: 0,
      strictness,
      ...(gradingOrigin ? { gradingOrigin } : {}),
      segmentationMode: 'semantic',
      questionCuts: [],
      items: [],
    };
  }

  const totalQuestions = expectedResults.length;
  const questionWeight = 100 / totalQuestions;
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
      promptText,
      cut: questionCuts[idx],
      matchNote: matchNotes[idx],
    });
  });

  const passedQueries = items.filter((i) => i.status === 'correct' || i.passed).length;
  const partialQueries = items.filter((i) => i.status === 'partial').length;
  const rawTotal = items.reduce((acc, item) => acc + (item.earnedPoints || 0), 0);
  // Se todas as questões passaram exatamente, garante exatos 100.0 (evita arredondamento 99.9 em dízimas tipo 100/3)
  const score =
    passedQueries === totalQuestions
      ? 100
      : Math.min(100, roundPoints(rawTotal));

  return {
    totalQueries: totalQuestions,
    passedQueries,
    partialQueries,
    maxScore: 100,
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
  examTemplateSql?: string;
}): AutoGradeDetails {
  return autoGradeStudentSubmission({
    ...params,
    gradingOrigin: 'individual',
  });
}
