import React, { useState, useMemo, useEffect } from 'react';
import type { AutoGradeStrictness, GradingCriteriaConfigDoc } from '../types';
import {
  DEFAULT_GRADING_CRITERIA_CONFIG,
  GRADING_CRITERIA_ORDER,
  GRADING_CRITERION_CATALOG,
  PENALTY_COUNTING_MODE_LABELS,
  computeQuestionWeight,
  computeRulePenaltyPercent,
  formatPenaltyPercent,
  formatScorePoints,
  getRuleFromProfile,
} from '../utils/gradingCriteriaConfig';
import {
  getCachedGradingCriteriaConfigSync,
  getGradingCriteriaConfig,
} from '../services/gradingConfigService';

interface GradingCriteriaModalProps {
  initialStrictness?: AutoGradeStrictness;
  questionWeight?: number;
  examMaxScore?: number;
  totalQuestions?: number;
  criteriaConfig?: GradingCriteriaConfigDoc | null;
  onClose: () => void;
}

const PRESET_EXAM_TOTALS = [10, 20, 50, 100];

const PROFILE_BADGE_META: Record<
  AutoGradeStrictness,
  {
    title: string;
    activeClass: string;
    pillClass: string;
  }
> = {
  lenient: {
    title: 'Leve',
    activeClass: 'bg-sky-600 text-white border-sky-500 shadow',
    pillClass: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
  },
  normal: {
    title: 'Normal',
    activeClass: 'bg-purple-600 text-white border-purple-500 shadow',
    pillClass: 'bg-purple-500/15 text-purple-300 border-purple-500/35',
  },
  strict: {
    title: 'Rigoroso',
    activeClass: 'bg-rose-600 text-white border-rose-500 shadow',
    pillClass: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
  },
};

/**
 * Modal somente leitura de transparência para Professores e Alunos.
 * Exibe os critérios e pedágios globais configurados pelo Administrador (peso % e contabilização único/ocorrência),
 * além do cálculo proporcional da prova (Total ÷ Nº de Questões).
 */
export const GradingCriteriaModal: React.FC<GradingCriteriaModalProps> = ({
  initialStrictness = 'normal',
  questionWeight,
  examMaxScore,
  totalQuestions,
  criteriaConfig: providedConfig,
  onClose,
}) => {
  const [selectedLevel, setSelectedLevel] = useState<AutoGradeStrictness>(initialStrictness);
  const [liveConfig, setLiveConfig] = useState<GradingCriteriaConfigDoc>(
    () => providedConfig || getCachedGradingCriteriaConfigSync() || DEFAULT_GRADING_CRITERIA_CONFIG
  );

  // Calcula parâmetros iniciais de simulação respeitando props recebidas
  const initialTotalQ =
    typeof totalQuestions === 'number' && totalQuestions > 0 ? Math.round(totalQuestions) : 10;
  const initialMaxScore =
    typeof examMaxScore === 'number' && examMaxScore > 0
      ? Math.round(examMaxScore * 100) / 100
      : typeof questionWeight === 'number' && questionWeight > 0
      ? Math.round(questionWeight * initialTotalQ * 100) / 100
      : 100;

  const [simExamMaxScore, setSimExamMaxScore] = useState<number>(initialMaxScore);
  const [simTotalQuestions, setSimTotalQuestions] = useState<number>(initialTotalQ);

  useEffect(() => {
    if (providedConfig) {
      setLiveConfig(providedConfig);
      return;
    }
    let mounted = true;
    getGradingCriteriaConfig()
      .then((cfg) => {
        if (mounted) setLiveConfig(cfg);
      })
      .catch(() => {
        // Fallback para cache/default local
      });
    return () => {
      mounted = false;
    };
  }, [providedConfig]);

  const simWeight = useMemo(() => {
    if (
      typeof questionWeight === 'number' &&
      questionWeight > 0 &&
      examMaxScore === undefined &&
      totalQuestions === undefined
    ) {
      return questionWeight;
    }
    return computeQuestionWeight(simExamMaxScore, simTotalQuestions);
  }, [questionWeight, examMaxScore, totalQuestions, simExamMaxScore, simTotalQuestions]);

  const profile =
    liveConfig.profiles[selectedLevel] || DEFAULT_GRADING_CRITERIA_CONFIG.profiles[selectedLevel];

  const rows = useMemo(() => {
    return GRADING_CRITERIA_ORDER.map((id) => {
      const rule = getRuleFromProfile(profile, id);
      const catalog = GRADING_CRITERION_CATALOG[id];
      const pct1 = computeRulePenaltyPercent(rule, 1, 1);
      const pct3 = computeRulePenaltyPercent(rule, 3, 0.5);
      const pts1 = (simWeight * pct1) / 100;
      const pts3 = (simWeight * pct3) / 100;

      return {
        rule,
        catalog,
        pct1,
        pct3,
        pts1,
        pts3,
      };
    });
  }, [profile, simWeight]);

  return (
    <div className="teacher-theme-scope fixed inset-0 z-[130] flex items-center justify-center bg-black/75 backdrop-blur-sm p-3 sm:p-6">
      <div className="bg-[var(--bg-surface)] border border-purple-500/35 rounded-3xl w-full max-w-5xl max-h-[92vh] overflow-hidden shadow-2xl flex flex-col animate-fadeIn">
        {/* Cabeçalho */}
        <div className="px-6 py-4 border-b border-[var(--border-color)] bg-gradient-to-r from-purple-500/10 via-sky-500/10 to-transparent flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2.5 rounded-2xl bg-sky-500/15 text-sky-300 border border-sky-500/35 shrink-0">
              <span className="material-symbols-outlined text-[24px]">rule</span>
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)] tracking-tight">
                  Critérios e Pedágios de Correção Automática
                </h3>
                <span className="px-2.5 py-0.5 rounded-full text-[10.5px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/35">
                  Configurado pelo Administrador (Somente Leitura)
                </span>
              </div>
              <p className="text-[11px] sm:text-xs text-[var(--text-secondary)] mt-0.5">
                Modelo dedutivo transparente: toda questão inicia com 100% do seu peso (Total da Prova ÷ Nº de Questões) e subtrai os pedágios abaixo conforme o perfil aplicado.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
            aria-label="Fechar critérios de correção"
          >
            <span className="material-symbols-outlined text-[22px]">close</span>
          </button>
        </div>

        {/* Corpo rolável */}
        <div className="p-5 sm:p-6 overflow-y-auto custom-scrollbar space-y-5 flex-1">
          {/* Barra Superior: Seletor de Nível em linha única + Simulador de Peso */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-[var(--bg-primary)]/60 border border-[var(--border-color)] rounded-2xl p-3.5">
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 shrink-0">
              <span className="text-[11px] font-bold text-[var(--text-secondary)] whitespace-nowrap">
                Nível da Correção:
              </span>
              <div className="inline-flex flex-nowrap items-center rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-1 gap-1 shrink-0">
                {(['lenient', 'normal', 'strict'] as AutoGradeStrictness[]).map((level) => {
                  const badge = PROFILE_BADGE_META[level];
                  const isSelected = selectedLevel === level;
                  return (
                    <button
                      key={level}
                      type="button"
                      onClick={() => setSelectedLevel(level)}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-bold border whitespace-nowrap transition-all cursor-pointer ${
                        isSelected
                          ? badge.activeClass
                          : 'bg-transparent border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {badge.title}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-[11px] font-bold text-[var(--text-secondary)] whitespace-nowrap">
                Total da prova:
              </span>
              <div className="inline-flex flex-nowrap items-center gap-1 shrink-0">
                {PRESET_EXAM_TOTALS.map((totalVal) => (
                  <button
                    key={totalVal}
                    type="button"
                    onClick={() => setSimExamMaxScore(totalVal)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-mono font-bold border whitespace-nowrap cursor-pointer transition-all ${
                      Math.abs(simExamMaxScore - totalVal) < 0.01
                        ? 'bg-sky-600 border-sky-500 text-white shadow-sm'
                        : 'bg-[var(--bg-surface)] border-[var(--border-color)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {totalVal} pts
                  </button>
                ))}
              </div>
              <span className="text-[11px] font-bold text-[var(--text-secondary)]">÷</span>
              <label className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)] whitespace-nowrap shrink-0">
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={simTotalQuestions}
                  onChange={(e) => setSimTotalQuestions(Math.max(1, Number(e.target.value) || 1))}
                  className="w-12 px-1.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-color)] text-[11px] font-mono font-bold text-[var(--text-primary)] text-center"
                />
                <span>questões</span>
              </label>
              <span className="px-2.5 py-1 rounded-lg bg-purple-500/15 border border-purple-500/35 text-purple-300 font-mono text-[11px] font-bold whitespace-nowrap shrink-0">
                = {formatScorePoints(simWeight)} pts/questão
              </span>
            </div>
          </div>

          {/* Descrição do Perfil Ativo */}
          <div className="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-primary)]/50 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <span className="text-xs font-extrabold text-[var(--text-primary)]">
                  Perfil {PROFILE_BADGE_META[selectedLevel].title}
                </span>
                <span
                  className={`px-2 py-0.2 rounded-full text-[10px] font-bold border ${PROFILE_BADGE_META[selectedLevel].pillClass}`}
                >
                  Ativo na visualização
                </span>
              </div>
              <p className="text-xs text-[var(--text-secondary)]">{profile.description}</p>
            </div>
            <div className="text-[11px] font-bold text-emerald-300 bg-emerald-500/15 border border-emerald-500/35 px-3 py-1 rounded-xl whitespace-nowrap shrink-0">
              Valor máximo: {formatScorePoints(simWeight)} pts (100%)
            </div>
          </div>

          {/* Tabela de Regras & Pedágios */}
          <div className="space-y-2.5">
            <h4 className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[16px] text-sky-400">
                fact_check
              </span>
              <span>
                Critérios Avaliados e Pedágios Aplicados (Questão = {formatScorePoints(simWeight)} pts)
              </span>
            </h4>

            <div className="grid grid-cols-1 gap-2.5">
              {rows.map(({ rule, catalog, pct1, pct3, pts1, pts3 }) => {
                const isDisabled = !rule.enabled || rule.weightPercent <= 0;
                const modeLabel = PENALTY_COUNTING_MODE_LABELS[rule.countingMode];

                return (
                  <div
                    key={rule.id}
                    className={`rounded-2xl border p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      isDisabled
                        ? 'border-[var(--border-color)] bg-[var(--bg-primary)]/35 opacity-70'
                        : 'border-[var(--border-color)] bg-[var(--bg-primary)]/45'
                    }`}
                  >
                    <div className="space-y-1 flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-[var(--text-primary)]">
                          {catalog.label}
                        </span>
                        {isDisabled ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-zinc-500/15 text-[var(--text-secondary)] border border-[var(--border-color)]">
                            Desativado (Sem desconto)
                          </span>
                        ) : (
                          <>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/15 text-sky-300 border border-sky-500/35 font-mono">
                              Peso: {formatPenaltyPercent(rule.weightPercent)}
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-500/15 text-purple-300 border border-purple-500/35">
                              {modeLabel}
                            </span>
                            {rule.countingMode !== 'unique' &&
                              typeof rule.maxDeductionPercent === 'number' &&
                              rule.maxDeductionPercent > 0 && (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/35 font-mono">
                                  Teto: {formatPenaltyPercent(rule.maxDeductionPercent)}
                                </span>
                              )}
                          </>
                        )}
                      </div>
                      <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                        {catalog.description}
                      </p>
                    </div>

                    <div className="shrink-0 sm:text-right">
                      <span className="block text-[9.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                        Pedágio nesta questão
                      </span>
                      {isDisabled ? (
                        <span className="inline-block mt-0.5 px-2.5 py-1 rounded-lg bg-zinc-500/15 border border-[var(--border-color)] text-[var(--text-secondary)] font-mono text-xs font-bold">
                          0,0 pt (0%)
                        </span>
                      ) : rule.countingMode === 'unique' ? (
                        <span className="inline-block mt-0.5 px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-300 font-mono text-xs font-bold">
                          -{formatScorePoints(pts1)} pt (-{formatPenaltyPercent(pct1)} fixo)
                        </span>
                      ) : rule.countingMode === 'proportional' ? (
                        <div className="inline-flex flex-col sm:items-end mt-0.5 gap-0.5">
                          <span className="px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-300 font-mono text-xs font-bold">
                            Até -{formatScorePoints(pts1)} pts (-{formatPenaltyPercent(pct1)})
                          </span>
                          <span className="text-[10px] text-[var(--text-secondary)] font-mono font-semibold">
                            50% divergência: -{formatScorePoints(pts3)} pt
                          </span>
                        </div>
                      ) : (
                        <div className="inline-flex flex-col sm:items-end mt-0.5 gap-0.5">
                          <span className="px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-300 font-mono text-xs font-bold">
                            -{formatScorePoints(pts1)} pt / erro (-{formatPenaltyPercent(pct1)})
                          </span>
                          <span className="text-[10px] text-amber-300 font-mono font-semibold">
                            Ex.: 3 erros = -{formatScorePoints(pts3)} pts (-{formatPenaltyPercent(pct3)})
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Regras Especiais & Tetos do Perfil */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <div className="p-3.5 rounded-2xl border border-emerald-500/35 bg-emerald-950/15 space-y-1">
              <span className="text-xs font-bold text-emerald-300 block">
                ✓ Resultado Exato (100%)
              </span>
              <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                Quando a saída coincide integralmente com o gabarito e nenhum critério penalizável dispara, a questão recebe <strong>{formatScorePoints(simWeight)} pts (100%)</strong>.
              </p>
            </div>

            <div className="p-3.5 rounded-2xl border border-amber-500/35 bg-amber-950/15 space-y-1">
              <span className="text-xs font-bold text-amber-300 block">
                ⚠ Erros de Execução e Sintaxe
              </span>
              <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                {profile.syntaxErrorCapPercent !== null
                  ? `Neste nível, erros reais de sintaxe ficam limitados ao teto máximo de ${formatPenaltyPercent(profile.syntaxErrorCapPercent)} (${formatScorePoints((simWeight * profile.syntaxErrorCapPercent) / 100)} pts). Falhas de nome de tabela/coluna cobram apenas o critério correspondente.`
                  : 'Sem teto extra: desconta apenas o peso configurado para erro de sintaxe real. Nomes de tabela/coluna inexistentes cobram apenas Tabela ou Coluna (sem dupla penalização).'}
              </p>
            </div>

            <div className="p-3.5 rounded-2xl border border-rose-500/35 bg-rose-950/15 space-y-1">
              <span className="text-xs font-bold text-rose-300 block">
                ✗ Consultas Sem Tabela (Anti-abuso)
              </span>
              <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                {profile.wrongTableZeroRowsCapPercent !== null
                  ? `Consultas com tabela incorreta e 0 linhas coincidentes ficam limitadas ao teto de ${formatPenaltyPercent(profile.wrongTableZeroRowsCapPercent)} (${formatScorePoints((simWeight * profile.wrongTableZeroRowsCapPercent) / 100)} pts).`
                  : 'Erros no nome da tabela descontam apenas o peso configurado para Tabela. Apenas consultas vazias sem tabela alguma (ex.: SELECT 1;) sofrem trava anti-abuso de 15%.'}
              </p>
            </div>
          </div>
        </div>

        {/* Rodapé */}
        <div className="px-6 py-3.5 border-t border-[var(--border-color)] bg-[var(--bg-primary)]/40 flex items-center justify-between gap-2 shrink-0">
          <span className="text-[10.5px] text-[var(--text-muted)]">
            Fórmula da questão: Nota = Peso Máximo − Pedágios (mínimo 0,0 pt).
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold cursor-pointer shadow"
          >
            Entendi / Fechar
          </button>
        </div>
      </div>
    </div>
  );
};
