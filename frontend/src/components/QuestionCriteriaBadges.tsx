import React from 'react';
import type { AutoGradeQueryDetail } from '../types';
import {
  PENALTY_COUNTING_MODE_LABELS,
  formatPenaltyPercent,
  formatScorePoints,
} from '../utils/gradingCriteriaConfig';

interface QuestionCriteriaBadgesProps {
  item: AutoGradeQueryDetail;
  maxPts: number;
  currentPts: number;
}

function fmtPts(val: number): string {
  const rounded2 = Math.round((Number.isFinite(val) ? val : 0) * 100) / 100;
  return `${formatScorePoints(rounded2)} ${Math.abs(rounded2 - 1) < 0.005 ? 'pt' : 'pts'}`;
}

/**
 * Renderiza os shapes de critérios avaliados em cada questão com destaque explícito
 * para o desconto individual (-X,X pt / %), ocorrências e contabilização (Único vs Por Ocorrência).
 */
export const QuestionCriteriaBadges: React.FC<QuestionCriteriaBadgesProps> = ({
  item,
  maxPts,
  currentPts,
}) => {
  const criteria = item.criterionItems;
  const totalLost = Math.max(0, Math.round((maxPts - currentPts) * 100) / 100);

  if (criteria && criteria.length > 0) {
    return (
      <div className="space-y-2">
        <div className="flex flex-wrap gap-1.5">
          {criteria.map((c, idx) => {
            const hasDeduction = c.deductedPoints > 0;
            // Padrão uniforme de cores:
            // Perdeu pontos (> 0) -> Vermelho (✗) | Aviso/parcial sem perda -> Amarelo (⚠) | Bônus -> Azul (+) | Correto/sem perda -> Verde (✓)
            const visualStatus: 'ok' | 'partial' | 'error' | 'bonus' =
              c.status === 'bonus'
                ? 'bonus'
                : hasDeduction
                ? 'error'
                : c.status === 'partial'
                ? 'partial'
                : 'ok';

            const chipClasses =
              visualStatus === 'ok'
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : visualStatus === 'partial'
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                : visualStatus === 'bonus'
                ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                : 'bg-rose-500/15 border-rose-500/40 text-rose-300';

            const prefix =
              visualStatus === 'ok'
                ? '✓'
                : visualStatus === 'partial'
                ? '⚠'
                : visualStatus === 'bonus'
                ? '+'
                : '✗';

            const hasPercentMeta =
              typeof c.deductedPercent === 'number' && c.deductedPercent > 0;

            let modeDetail = '';
            if (hasPercentMeta) {
              if (c.countingMode === 'per_occurrence' && c.occurrences && c.occurrences > 1 && c.weightPercent) {
                modeDetail = `${c.occurrences}× ${formatPenaltyPercent(c.weightPercent)} = ${formatPenaltyPercent(c.deductedPercent!)}`;
              } else if (c.countingMode) {
                const modeLabel = PENALTY_COUNTING_MODE_LABELS[c.countingMode]?.toLowerCase() || '';
                modeDetail = `${formatPenaltyPercent(c.deductedPercent!)} ${modeLabel}`.trim();
              } else {
                modeDetail = formatPenaltyPercent(c.deductedPercent!);
              }
            }

            return (
              <span
                key={`${c.key}-${idx}`}
                className={`inline-flex flex-wrap items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10.5px] border font-medium ${chipClasses}`}
              >
                <span className="font-bold">{prefix}</span>
                <span>{c.label}</span>
                {hasDeduction && (
                  <span className="px-1.5 py-0.2 rounded bg-rose-600 border border-rose-500 text-white font-mono text-[10px] font-bold shadow-xs">
                    -{fmtPts(c.deductedPoints)}
                    {modeDetail ? ` (${modeDetail})` : ''}
                  </span>
                )}
                {c.status === 'bonus' && c.earnedPoints > 0 && (
                  <span className="px-1.5 py-0.2 rounded bg-sky-600 border border-sky-500 text-white font-mono text-[10px] font-bold shadow-xs">
                    +{fmtPts(c.earnedPoints)}
                  </span>
                )}
              </span>
            );
          })}
        </div>

        {totalLost > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-[10.5px]">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/35 text-rose-300 font-mono font-bold">
              Desconto total na questão: -{fmtPts(totalLost)}
            </span>
          </div>
        )}
      </div>
    );
  }

  const breakdown = item.breakdown || [];
  if (breakdown.length === 0 && totalLost <= 0) return null;

  return (
    <div className="space-y-2">
      {breakdown.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {breakdown.map((b, bIdx) => {
            const hasLineDeduction = /\(-[\d.,]+\s*pt/i.test(b);
            const displayLine =
              hasLineDeduction && b.startsWith('⚠') ? `✗${b.slice(1)}` : b;
            return (
              <span
                key={bIdx}
                className={`px-2.5 py-1 rounded-lg text-[10.5px] border font-medium ${
                  hasLineDeduction
                    ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                    : b.startsWith('✓')
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : b.startsWith('⚠')
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                    : b.startsWith('+')
                    ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                    : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                }`}
              >
                {displayLine}
              </span>
            );
          })}
        </div>
      )}

      {totalLost > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-[10.5px]">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/35 text-rose-300 font-mono font-bold">
            Desconto total na questão: -{fmtPts(totalLost)}
          </span>
          <span className="text-[10px] text-[var(--text-muted)]">
            (Recorrija para exibir o desconto detalhado por erro)
          </span>
        </div>
      )}
    </div>
  );
};
