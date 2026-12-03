import { stripSqlComments } from '../services/autoGraderService';
import type { SavedScriptItem } from '../types';

export interface StudentExamProgress {
  answeredQuestions: number;
  remainingQuestions: number;
  totalQuestions: number;
  progressPercent: number;
}

/**
 * Divide comandos SQL válidos por `;` respeitando strings literais ('...' e "...").
 */
export function splitSqlStatementsSafe(sqlClean: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < sqlClean.length; i++) {
    const ch = sqlClean[i];
    const prev = i > 0 ? sqlClean[i - 1] : '';

    if (ch === "'" && !inDouble && prev !== '\\') {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle && prev !== '\\') {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (ch === ';' && !inSingle && !inDouble) {
      const trimmed = current.trim();
      if (trimmed.length >= 4 && /[a-zA-Z0-9_]/.test(trimmed)) {
        statements.push(trimmed);
      }
      current = '';
      continue;
    }
    current += ch;
  }

  const tail = current.trim();
  if (tail.length >= 4 && /[a-zA-Z0-9_]/.test(tail)) {
    statements.push(tail);
  }
  return statements;
}

/**
 * Conta quantas questões a avaliação possui combinando:
 * 1) Comandos SQL válidos no gabarito oficial (`answerKeySql`), quando informado;
 * 2) Marcadores explícitos (`-- Questão 1`, `-- Q1`, etc.) no enunciado da prova.
 */
export function countExpectedExamQuestions(
  examScripts: Array<Pick<SavedScriptItem, 'content' | 'answerKeySql' | 'category'>>
): number {
  const onlyExams = examScripts.filter((s) => !s.category || s.category === 'exam');
  const pool = onlyExams.length > 0 ? onlyExams : examScripts;

  let keyStatements = 0;
  for (const script of pool) {
    if (script.answerKeySql && script.answerKeySql.trim()) {
      const cleanedKey = stripSqlComments(script.answerKeySql);
      keyStatements += splitSqlStatementsSafe(cleanedKey).length;
    }
  }
  if (keyStatements > 0) {
    return keyStatements;
  }

  const questionNumbers = new Set<string>();
  for (const script of pool) {
    const content = script.content || '';
    const matches = content.match(/(?:quest[aã]o|exerc[ií]cio)\s*#?\s*(\d+)/gi) || [];
    for (const m of matches) {
      const numMatch = m.match(/(\d+)/);
      if (numMatch) questionNumbers.add(numMatch[1]);
    }
  }
  if (questionNumbers.size > 0) {
    return questionNumbers.size;
  }

  return 0;
}

/**
 * Calcula quantas questões válidas o aluno já respondeu (fora de comentários) e quantas faltam.
 */
export function computeStudentExamProgress(
  examSqlContent: string,
  totalQuestions: number
): StudentExamProgress {
  const safeTotal = Math.max(0, Math.round(totalQuestions || 0));
  const cleaned = stripSqlComments(examSqlContent || '');
  const answeredRaw = splitSqlStatementsSafe(cleaned).length;

  if (safeTotal <= 0) {
    return {
      answeredQuestions: answeredRaw,
      remainingQuestions: 0,
      totalQuestions: answeredRaw,
      progressPercent: answeredRaw > 0 ? 100 : 0,
    };
  }

  const answeredQuestions = Math.min(safeTotal, answeredRaw);
  const remainingQuestions = Math.max(0, safeTotal - answeredQuestions);
  const progressPercent = Math.min(100, Math.round((answeredQuestions / safeTotal) * 100));

  return {
    answeredQuestions,
    remainingQuestions,
    totalQuestions: safeTotal,
    progressPercent,
  };
}
