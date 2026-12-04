import React, { useState, useMemo } from 'react';
import {
  AUTO_GRADE_STRICTNESS_META,
  AUTO_GRADE_WEIGHTS_BY_STRICTNESS,
} from '../services/autoGraderService';
import type { AutoGradeStrictness } from '../types';

interface GradingCriteriaModalProps {
  initialStrictness?: AutoGradeStrictness;
  questionWeight?: number;
  onClose: () => void;
}

const PRESET_QUESTION_WEIGHTS = [5, 10, 12.5, 20, 25];

/**
 * Tela de transparência da auto-correção exibindo pesos, critérios avaliados,
 * pedágios (quanto se perde em cada erro) e travas especiais dos modos Leve, Normal e Rigoroso.
 */
export const GradingCriteriaModal: React.FC<GradingCriteriaModalProps> = ({
  initialStrictness = 'lenient',
  questionWeight = 10,
  onClose,
}) => {
  const [selectedLevel, setSelectedLevel] = useState<AutoGradeStrictness>(initialStrictness);
  const initialWeight =
    Number.isFinite(questionWeight) && questionWeight > 0
      ? Math.round(questionWeight * 10) / 10
      : 10;
  const [simWeight, setSimWeight] = useState<number>(initialWeight);

  const weights = AUTO_GRADE_WEIGHTS_BY_STRICTNESS[selectedLevel];
  const meta = AUTO_GRADE_STRICTNESS_META[selectedLevel];

  const rows = useMemo(() => {
    const calcPts = (pct: number) => (Math.round(simWeight * pct * 10) / 10).toFixed(1).replace('.', ',');
    return [
      {
        title: '1. Comando / Verbo SQL Principal',
        pct: Math.round(weights.verb * 100),
        maxPts: calcPts(weights.verb),
        fullLoss: `-${calcPts(weights.verb)} pts`,
        partialRule: 'Tudo ou nada: SELECT, INSERT, UPDATE ou DELETE igual ao gabarito.',
        icon: 'terminal',
        accent: 'text-sky-400',
      },
      {
        title: '2. Execução Limpa (Sem Erro de Sintaxe)',
        pct: Math.round(weights.noError * 100),
        maxPts: calcPts(weights.noError),
        fullLoss:
          selectedLevel === 'lenient'
            ? `-${calcPts(weights.noError)} pts (ou -${calcPts(
                weights.noError - weights.syntaxErrorBonus
              )} pts c/ lógica boa)`
            : `-${calcPts(weights.noError)} pts`,
        partialRule:
          selectedLevel === 'lenient'
            ? `No Modo Leve, se o verbo bater e a estrutura ≥ 40%, mantém +${Math.round(
                weights.syntaxErrorBonus * 100
              )}% (${calcPts(weights.syntaxErrorBonus)} pts), mas nunca empata com quem executou sem erro (teto ${Math.round(
                (weights.syntaxErrorCap || 0.65) * 100
              )}%).`
            : selectedLevel === 'strict'
            ? `Erro de sintaxe zera este critério e impõe teto máximo de ${Math.round(
                (weights.syntaxErrorCap || 0.35) * 100
              )}% na questão.`
            : 'Erro de sintaxe zera este critério e impede pontuação de colunas/linhas.',
        icon: 'play_circle',
        accent: 'text-emerald-400',
      },
      {
        title: '3. Estrutura SQL (Tabelas, Colunas, JOIN, Agregação e Cláusulas)',
        pct: Math.round(weights.structure * 100),
        maxPts: calcPts(weights.structure),
        fullLoss: `-${calcPts(weights.structure)} pts (dividido pelos itens da questão)`,
        partialRule: `Os ${Math.round(
          weights.structure * 100
        )}% são divididos igualmente entre os componentes esperados no gabarito (Tabelas, Colunas projetadas, JOINs, Agregações e cada cláusula WHERE, GROUP BY, HAVING, ORDER BY, LIMIT, UNION, IS NULL).`,
        icon: 'account_tree',
        accent: 'text-purple-400',
      },
      {
        title: '4. Quantidade de Colunas Retornadas',
        pct: Math.round(weights.cols * 100),
        maxPts: calcPts(weights.cols),
        fullLoss: `-${calcPts(weights.cols)} pts`,
        partialRule:
          'Comparação proporcional entre o número de colunas exibidas e o gabarito (não avaliado se houver erro de sintaxe).',
        icon: 'view_column',
        accent: 'text-amber-400',
      },
      {
        title: '5. Saída Real (Linhas Coincidentes com o Gabarito)',
        pct: Math.round(weights.rows * 100),
        maxPts: calcPts(weights.rows),
        fullLoss: `-${calcPts(weights.rows)} pts`,
        partialRule:
          'Mede quantas linhas reais do aluno batem com o gabarito. Evita notas altas quando o filtro WHERE ou JOIN retorna 0 linhas corretas.',
        icon: 'table_rows',
        accent: 'text-rose-400',
      },
    ];
  }, [weights, simWeight, selectedLevel]);

  return (
    <div className="teacher-theme-scope fixed inset-0 z-[100020] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 animate-in fade-in duration-150">
      <div className="bg-[var(--bg-surface)] border border-sky-500/40 rounded-3xl w-full max-w-4xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Cabeçalho */}
        <div className="px-6 py-4 border-b border-[var(--border-color)] flex flex-wrap items-center justify-between gap-3 shrink-0 bg-[var(--bg-primary)]/40">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-2">
              <span className="material-symbols-outlined text-sky-400">rule</span>
              <span>Critérios &amp; Pedágios de Pontuação da Auto-Correção</span>
            </h3>
            <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
              Transparência completa dos pesos e de quanto se perde por cada erro em cada modo de correção
            </p>
          </div>

          <button
            onClick={onClose}
            type="button"
            title="Fechar critérios e pedágios"
            className="w-8 h-8 flex items-center justify-center rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        {/* Corpo */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Seletor de Modo + Peso Simulado */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 items-stretch">
            <div className="lg:col-span-2 p-3.5 rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)] space-y-2">
              <span className="block text-[11px] font-bold text-[var(--text-secondary)] uppercase tracking-wider">
                Escolha o Nível de Correção para Inspecionar
              </span>
              <div className="grid grid-cols-3 gap-2">
                {(['lenient', 'normal', 'strict'] as AutoGradeStrictness[]).map((lvl) => {
                  const m = AUTO_GRADE_STRICTNESS_META[lvl];
                  const active = selectedLevel === lvl;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setSelectedLevel(lvl)}
                      className={`px-3 py-2 rounded-xl border text-left transition-all cursor-pointer ${
                        active
                          ? lvl === 'lenient'
                            ? 'bg-sky-500/20 border-sky-500 text-[var(--text-primary)]'
                            : lvl === 'strict'
                            ? 'bg-rose-500/20 border-rose-500 text-[var(--text-primary)]'
                            : 'bg-purple-500/20 border-purple-500 text-[var(--text-primary)]'
                          : 'bg-[var(--bg-surface)] border-[var(--border-color)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <div className="text-xs font-extrabold flex items-center justify-between">
                        <span>{m.label}</span>
                        {active && (
                          <span className="material-symbols-outlined text-[15px] text-emerald-400">
                            check_circle
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                {meta.description}
              </p>
            </div>

            <div className="p-3.5 rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)] space-y-2 flex flex-col justify-between">
              <div>
                <span className="block text-[11px] font-bold text-[var(--text-secondary)] uppercase tracking-wider">
                  Simular Peso da Questão
                </span>
                <p className="text-[10.5px] text-[var(--text-muted)] mt-0.5">
                  Exemplo de quanto vale cada critério e pedágio na questão
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {Array.from(new Set([initialWeight, ...PRESET_QUESTION_WEIGHTS]))
                  .sort((a, b) => a - b)
                  .map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setSimWeight(w)}
                      className={`px-2 py-1 rounded-lg text-[11px] font-mono font-bold border cursor-pointer ${
                        simWeight === w
                          ? 'bg-purple-600 text-white border-purple-500'
                          : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-color)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      {w.toFixed(1).replace('.', ',')} pts
                    </button>
                  ))}
              </div>
            </div>
          </div>

          {/* Tabela de Pesos & Pedágios */}
          <div className="rounded-2xl border border-[var(--border-color)] overflow-hidden bg-[var(--bg-primary)]">
            <div className="px-4 py-2.5 bg-[var(--bg-secondary)] border-b border-[var(--border-color)] flex items-center justify-between text-xs font-bold text-[var(--text-primary)]">
              <span>
                Composição dos {simWeight.toFixed(1).replace('.', ',')} pts por Questão — Critério{' '}
                {meta.label}
              </span>
              <span className="text-[10.5px] font-mono text-[var(--text-muted)]">
                Total = 100% ({simWeight.toFixed(1).replace('.', ',')} pts)
              </span>
            </div>

            <div className="divide-y divide-[var(--border-color)]">
              {rows.map((r, i) => (
                <div
                  key={i}
                  className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`material-symbols-outlined text-[16px] ${r.accent}`}>
                        {r.icon}
                      </span>
                      <span className="text-xs font-bold text-[var(--text-primary)]">
                        {r.title}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/15 text-sky-300 border border-sky-500/30">
                        {r.pct}% ({r.maxPts} pts)
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed pl-6">
                      {r.partialRule}
                    </p>
                  </div>

                  <div className="shrink-0 sm:text-right pl-6 sm:pl-0">
                    <span className="block text-[9.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Pedágio se errar 100%
                    </span>
                    <span className="inline-block mt-0.5 px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-300 font-mono text-xs font-bold">
                      {r.fullLoss}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Regras Especiais & Travas */}
          <div className="space-y-2.5">
            <h4 className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[16px] text-amber-400">
                gavel
              </span>
              <span>Regras Especiais, Pedágios Fixos e Travas de Coerência</span>
            </h4>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <div className="p-3.5 rounded-2xl border border-emerald-500/35 bg-emerald-950/15 space-y-1">
                <span className="text-xs font-bold text-emerald-300 block">
                  ✓ Resultado Exato (100%)
                </span>
                <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                  Se as linhas e colunas executadas coincidirem semanticamente com o gabarito (mesmo com alias ou ordem equivalente sem <code>ORDER BY</code>), a questão recebe <strong>100% ({simWeight.toFixed(1).replace('.', ',')} pts)</strong> sem descontos.
                </p>
              </div>

              <div className="p-3.5 rounded-2xl border border-sky-500/35 bg-sky-500/10 space-y-1">
                <span className="text-xs font-bold text-sky-300 block">
                  ⚠ Coluna(s) a Mais no Modo Leve (-0,5 pt fixo)
                </span>
                <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                  No <strong>Modo Leve</strong>, se o aluno atendeu ao enunciado (mesmas linhas, valores e ordenação quando exigida), mas exibiu 1 ou mais colunas extras (ex.: <code>SELECT *</code>), perde apenas <strong>-0,5 pt fixo</strong> na questão. Se houver outro erro junto (ex.: <code>WHERE</code> errado), os outros erros seguem sendo descontados normalmente.
                </p>
              </div>

              <div className="p-3.5 rounded-2xl border border-amber-500/35 bg-amber-950/15 space-y-1">
                <span className="text-xs font-bold text-amber-300 block">
                  ⚠ Tetos por Erro de Sintaxe
                </span>
                <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                  • <strong>Modo Leve:</strong> erro de sintaxe com estrutura sólida mantém até +5% de crédito parcial, mas respeita <strong>teto de 65%</strong> (nunca empata com execução limpa).<br />
                  • <strong>Modo Rigoroso:</strong> erro de sintaxe aplica <strong>teto rígido de 35%</strong>.
                </p>
              </div>

              <div className="p-3.5 rounded-2xl border border-rose-500/35 bg-rose-950/15 space-y-1">
                <span className="text-xs font-bold text-rose-300 block">
                  ✗ Trava de Coerência (Tabela Errada + 0 Linhas = Teto 15%)
                </span>
                <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                  Consultas genéricas (ex.: <code>SELECT 1;</code>) ou usando tabela incorreta e sem nenhuma linha coincidente sofrem <strong>teto máximo de 15%</strong>, evitando notas infladas apenas pelo verbo SQL. Todos os critérios parciais têm teto de <strong>{Math.round(weights.maxPartial * 100)}%</strong>.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Rodapé */}
        <div className="px-6 py-3.5 border-t border-[var(--border-color)] bg-[var(--bg-primary)]/40 flex items-center justify-between gap-2 shrink-0">
          <span className="text-[10.5px] text-[var(--text-muted)]">
            Em cada questão, Nota = Peso Máximo − Soma dos Descontos Individuais.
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
