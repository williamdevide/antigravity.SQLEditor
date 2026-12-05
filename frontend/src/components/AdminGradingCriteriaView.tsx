import React, { useState, useEffect, useMemo, useCallback } from 'react';
import type {
  AutoGradeStrictness,
  GradingCriteriaConfigDoc,
  GradingCriterionId,
  GradingCriterionRule,
  PenaltyCountingMode,
  UserProfile,
} from '../types';
import {
  DEFAULT_GRADING_CRITERIA_CONFIG,
  GRADING_CRITERIA_ORDER,
  GRADING_CRITERION_CATALOG,
  PENALTY_COUNTING_MODE_LABELS,
  cloneGradingCriteriaConfig,
  computeQuestionWeight,
  computeRulePenaltyPercent,
  formatPenaltyPercent,
  formatScorePoints,
} from '../utils/gradingCriteriaConfig';
import {
  getGradingCriteriaConfig,
  resetGradingCriteriaConfig,
  saveGradingCriteriaConfig,
} from '../services/gradingConfigService';

interface AdminGradingCriteriaViewProps {
  adminUser: UserProfile | null;
  onConfigSaved?: () => void;
}

const PROFILE_META: Record<
  AutoGradeStrictness,
  {
    title: string;
    subtitle: string;
    icon: string;
    activeClass: string;
    badgeClass: string;
  }
> = {
  lenient: {
    title: 'Leve',
    subtitle: 'Bonifica esforço e aplica descontos suaves por falhas pontuais',
    icon: 'sentiment_satisfied',
    activeClass: 'bg-emerald-600 text-white border-emerald-500 shadow-[0_0_15px_rgba(16,185,129,0.25)]',
    badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  },
  normal: {
    title: 'Normal (Padrão)',
    subtitle: 'Equilíbrio acadêmico entre sintaxe, estrutura SQL e resultado esperado',
    icon: 'balance',
    activeClass: 'bg-indigo-600 text-white border-indigo-500 shadow-[0_0_15px_rgba(99,102,241,0.25)]',
    badgeClass: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
  },
  strict: {
    title: 'Rigoroso',
    subtitle: 'Cobrança estrita por ocorrências e precisão técnica do gabarito',
    icon: 'gavel',
    activeClass: 'bg-rose-600 text-white border-rose-500 shadow-[0_0_15px_rgba(244,63,94,0.25)]',
    badgeClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  },
};

export const AdminGradingCriteriaView: React.FC<AdminGradingCriteriaViewProps> = ({
  adminUser,
  onConfigSaved,
}) => {
  const [config, setConfig] = useState<GradingCriteriaConfigDoc>(() =>
    cloneGradingCriteriaConfig(DEFAULT_GRADING_CRITERIA_CONFIG)
  );
  const [savedSnapshot, setSavedSnapshot] = useState<string>('');
  const [selectedProfile, setSelectedProfile] = useState<AutoGradeStrictness>('normal');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Simulador em tempo real para o Admin visualizar quanto cada % desconta em pontos
  const [simExamMaxScore, setSimExamMaxScore] = useState<number>(100);
  const [simTotalQuestions, setSimTotalQuestions] = useState<number>(10);

  const loadConfig = useCallback(async (forceRefresh = false) => {
    setIsLoading(true);
    try {
      const loaded = await getGradingCriteriaConfig({ forceRefresh });
      const cloned = cloneGradingCriteriaConfig(loaded);
      setConfig(cloned);
      setSavedSnapshot(JSON.stringify(cloned.profiles));
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Erro ao carregar configurações de critérios.',
      });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadConfig(false);
  }, [loadConfig]);

  const isDirty = useMemo(() => {
    if (!savedSnapshot) return false;
    return JSON.stringify(config.profiles) !== savedSnapshot;
  }, [config.profiles, savedSnapshot]);

  const activeProfile = config.profiles[selectedProfile];
  const simQuestionWeight = useMemo(
    () => computeQuestionWeight(simExamMaxScore, simTotalQuestions),
    [simExamMaxScore, simTotalQuestions]
  );

  // Garante ordenação consistente seguindo GRADING_CRITERIA_ORDER
  const orderedRules = useMemo(() => {
    const byId = new Map<GradingCriterionId, GradingCriterionRule>();
    for (const r of activeProfile.rules) {
      byId.set(r.id, r);
    }
    return GRADING_CRITERIA_ORDER.map((id) => {
      return (
        byId.get(id) ||
        DEFAULT_GRADING_CRITERIA_CONFIG.profiles[selectedProfile].rules.find((d) => d.id === id)!
      );
    });
  }, [activeProfile.rules, selectedProfile]);

  const updateProfileField = (
    field: 'description' | 'syntaxErrorCapPercent' | 'wrongTableZeroRowsCapPercent',
    value: string | number | null
  ) => {
    setConfig((prev) => {
      const next = cloneGradingCriteriaConfig(prev);
      if (field === 'description') {
        next.profiles[selectedProfile].description = String(value ?? '');
      } else {
        next.profiles[selectedProfile][field] =
          typeof value === 'number' && Number.isFinite(value)
            ? Math.max(0, Math.min(100, Math.round(value * 10) / 10))
            : null;
      }
      return next;
    });
  };

  const updateRule = (
    ruleId: GradingCriterionId,
    patch: Partial<GradingCriterionRule>
  ) => {
    setConfig((prev) => {
      const next = cloneGradingCriteriaConfig(prev);
      const profile = next.profiles[selectedProfile];
      profile.rules = profile.rules.map((r) => {
        if (r.id !== ruleId) return r;
        const updated = { ...r, ...patch };
        if (updated.countingMode === 'unique') {
          updated.maxDeductionPercent = null;
        }
        return updated;
      });
      return next;
    });
  };

  const handleSave = async () => {
    if (!adminUser) {
      setStatusMessage({ type: 'error', text: 'Usuário administrador não autenticado.' });
      return;
    }
    setIsSaving(true);
    setStatusMessage(null);
    try {
      const saved = await saveGradingCriteriaConfig(config, {
        uid: adminUser.uid,
        displayName: adminUser.displayName,
        email: adminUser.email,
      });
      const cloned = cloneGradingCriteriaConfig(saved);
      setConfig(cloned);
      setSavedSnapshot(JSON.stringify(cloned.profiles));
      setStatusMessage({
        type: 'success',
        text: 'Critérios e pedágios globais salvos no Firebase! Professores e alunos já visualizam as novas regras.',
      });
      onConfigSaved?.();
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Falha ao salvar critérios no Firebase.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = async () => {
    if (!adminUser) {
      setStatusMessage({ type: 'error', text: 'Usuário administrador não autenticado.' });
      return;
    }
    setIsSaving(true);
    setConfirmReset(false);
    setStatusMessage(null);
    try {
      const restored = await resetGradingCriteriaConfig({
        uid: adminUser.uid,
        displayName: adminUser.displayName,
        email: adminUser.email,
      });
      const cloned = cloneGradingCriteriaConfig(restored);
      setConfig(cloned);
      setSavedSnapshot(JSON.stringify(cloned.profiles));
      setStatusMessage({
        type: 'success',
        text: 'Critérios restaurados aos valores padrão de fábrica e gravados no Firebase.',
      });
      onConfigSaved?.();
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Erro ao restaurar padrões de fábrica.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const enabledCount = orderedRules.filter((r) => r.enabled).length;

  return (
    <div className="space-y-6 animate-fadeIn">
      {/* Cabeçalho Explicativo */}
      <div className="bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-3xl p-5 sm:p-6 shadow-xl flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="p-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-500 flex items-center justify-center">
              <span className="material-symbols-outlined text-[20px]">tune</span>
            </span>
            <h2 className="text-lg font-extrabold text-[var(--text-primary)] tracking-tight">
              Configuração Global de Critérios e Pedágios de Correção
            </h2>
            {isDirty && (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                Alterações não salvas
              </span>
            )}
          </div>
          <p className="text-xs text-[var(--text-secondary)] max-w-3xl leading-relaxed">
            Modelo dedutivo: toda questão começa valendo <strong>100% do seu peso</strong> (
            <code>Total da Avaliação ÷ Nº de Questões</code>) e sofre descontos conforme os pedágios ativos abaixo, limitados ao piso de 0 pts. Professores e alunos visualizam estas regras em modo somente leitura.
          </p>
          {config.updatedAt && (
            <p className="text-[11px] text-[var(--text-secondary)]">
              Última atualização em{' '}
              <span className="font-semibold text-[var(--text-primary)]">
                {new Date(config.updatedAt).toLocaleString('pt-BR')}
              </span>
              {config.updatedByName ? ` por ${config.updatedByName}` : ''}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => loadConfig(true)}
            disabled={isLoading || isSaving}
            className="px-3.5 py-2 rounded-xl bg-[var(--bg-primary)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-color)] text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
            title="Recarregar do Firestore"
          >
            <span className={`material-symbols-outlined text-[16px] ${isLoading ? 'animate-spin' : ''}`}>
              refresh
            </span>
            <span>Recarregar</span>
          </button>

          {!confirmReset ? (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              disabled={isLoading || isSaving}
              className="px-3.5 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/30 text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-[16px]">restart_alt</span>
              <span>Restaurar Padrões</span>
            </button>
          ) : (
            <div className="flex items-center gap-1.5 bg-rose-500/15 border border-rose-500/40 rounded-xl px-2.5 py-1.5">
              <span className="text-[11px] font-bold text-rose-700 dark:text-rose-200">Confirmar?</span>
              <button
                type="button"
                onClick={handleReset}
                disabled={isSaving}
                className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-bold cursor-pointer"
              >
                Sim, restaurar
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="px-2 py-1 rounded-lg bg-[var(--bg-surface)] text-[var(--text-secondary)] text-[11px] font-bold cursor-pointer"
              >
                Cancelar
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={handleSave}
            disabled={isLoading || isSaving}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#FF6B00] to-[#FF8533] hover:brightness-110 text-white text-xs font-bold shadow-[0_0_15px_rgba(255,107,0,0.3)] transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-[17px]">
              {isSaving ? 'hourglass_top' : 'save'}
            </span>
            <span>{isSaving ? 'Salvando...' : 'Salvar Critérios'}</span>
          </button>
        </div>
      </div>

      {/* Feedback de Ação */}
      {statusMessage && (
        <div
          className={`px-4 py-3 rounded-2xl border text-xs font-semibold flex items-center gap-2 ${
            statusMessage.type === 'success'
              ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
              : 'bg-rose-500/15 border-rose-500/30 text-rose-700 dark:text-rose-300'
          }`}
        >
          <span className="material-symbols-outlined text-[18px]">
            {statusMessage.type === 'success' ? 'check_circle' : 'error'}
          </span>
          <span>{statusMessage.text}</span>
        </div>
      )}

      {/* Seletor dos 3 Níveis de Rigor */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {(['lenient', 'normal', 'strict'] as AutoGradeStrictness[]).map((level) => {
          const meta = PROFILE_META[level];
          const isSelected = selectedProfile === level;
          const profileData = config.profiles[level];
          const activeRulesCount = profileData.rules.filter((r) => r.enabled).length;

          return (
            <button
              key={level}
              type="button"
              onClick={() => setSelectedProfile(level)}
              className={`text-left p-4 rounded-2xl border transition-all cursor-pointer flex flex-col justify-between gap-2 ${
                isSelected
                  ? meta.activeClass
                  : 'bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] border-[var(--border-color)]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[20px]">{meta.icon}</span>
                  <span className="text-sm font-extrabold">{meta.title}</span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                    isSelected
                      ? 'bg-white/20 text-white border-white/30'
                      : meta.badgeClass
                  }`}
                >
                  {activeRulesCount}/11 ativos
                </span>
              </div>
              <p
                className={`text-[11px] leading-snug ${
                  isSelected ? 'text-white/90' : 'text-[var(--text-secondary)]'
                }`}
              >
                {meta.subtitle}
              </p>
            </button>
          );
        })}
      </div>

      {/* Painel do Perfil Ativo + Simulador */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        {/* Configurações Gerais do Perfil */}
        <div className="xl:col-span-2 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-2">
              <span className="material-symbols-outlined text-[18px] text-indigo-500">settings</span>
              Parâmetros do Nível: {PROFILE_META[selectedProfile].title}
            </h3>
            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
              {enabledCount} regra(s) ativa(s)
            </span>
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Descrição exibida para Professores e Alunos
            </label>
            <input
              type="text"
              value={activeProfile.description}
              onChange={(e) => updateProfileField('description', e.target.value)}
              maxLength={240}
              className="w-full px-3.5 py-2 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] space-y-1.5">
              <label className="text-[11px] font-bold text-[var(--text-primary)] flex items-center justify-between">
                <span>Teto máximo com Erro de Sintaxe (%)</span>
                <span className="text-[10px] font-normal text-[var(--text-secondary)]">Opcional</span>
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  placeholder="Sem teto"
                  value={activeProfile.syntaxErrorCapPercent ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    updateProfileField('syntaxErrorCapPercent', raw === '' ? null : Number(raw));
                  }}
                  className="w-28 px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-color)] text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:border-indigo-500"
                />
                <span className="text-[11px] text-[var(--text-secondary)]">
                  Limita a nota da questão a este % caso a query falhe na execução SQL.
                </span>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] space-y-1.5">
              <label className="text-[11px] font-bold text-[var(--text-primary)] flex items-center justify-between">
                <span>Teto c/ Tabela Errada e 0 Linhas (%)</span>
                <span className="text-[10px] font-normal text-[var(--text-secondary)]">Opcional</span>
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  placeholder="Sem teto"
                  value={activeProfile.wrongTableZeroRowsCapPercent ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    updateProfileField(
                      'wrongTableZeroRowsCapPercent',
                      raw === '' ? null : Number(raw)
                    );
                  }}
                  className="w-28 px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-color)] text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:border-indigo-500"
                />
                <span className="text-[11px] text-[var(--text-secondary)]">
                  Trava pontuação alta acidental quando tabela errada retorna 0 registros.
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Simulador Prático em Tempo Real */}
        <div className="bg-[var(--bg-surface)] border border-indigo-500/30 rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-[18px] text-indigo-500">calculate</span>
            <h3 className="text-sm font-bold text-[var(--text-primary)]">
              Simulador de Pedágios
            </h3>
          </div>
          <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
            Simule como cada peso percentual se converte em pontos reais conforme o total da avaliação e o número de questões:
          </p>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="text-[10px] font-bold uppercase text-[var(--text-secondary)] block mb-1">
                Total da Prova (pts)
              </label>
              <input
                type="number"
                min={1}
                max={10000}
                step={1}
                value={simExamMaxScore}
                onChange={(e) => setSimExamMaxScore(Math.max(1, Number(e.target.value) || 100))}
                className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-primary)] border border-[var(--border-color)] text-xs font-mono text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="text-[10px] font-bold uppercase text-[var(--text-secondary)] block mb-1">
                Nº de Questões
              </label>
              <input
                type="number"
                min={1}
                max={100}
                step={1}
                value={simTotalQuestions}
                onChange={(e) => setSimTotalQuestions(Math.max(1, Number(e.target.value) || 1))}
                className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-primary)] border border-[var(--border-color)] text-xs font-mono text-[var(--text-primary)]"
              />
            </div>
          </div>
          <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/25 flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              Valor de cada questão:
            </span>
            <span className="text-sm font-extrabold font-mono text-indigo-600 dark:text-indigo-300">
              {formatScorePoints(simQuestionWeight)} pts
            </span>
          </div>
          <p className="text-[10px] text-[var(--text-secondary)]">
            A coluna <strong>Simulação</strong> da tabela abaixo mostra exatamente quantos pontos seriam descontados em 1 erro e em 3 erros nessa prova.
          </p>
        </div>
      </div>

      {/* Tabela dos 11 Critérios / Pedágios */}
      <div className="bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-2xl overflow-hidden shadow-xl">
        <div className="px-5 py-3.5 border-b border-[var(--border-color)] flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-primary)]/40">
          <div className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-2">
            <span className="material-symbols-outlined text-[17px] text-[#FF6B00]">rule</span>
            <span>Regras e Pedágios de Desconto ({PROFILE_META[selectedProfile].title})</span>
          </div>
          <span className="text-[11px] text-[var(--text-secondary)]">
            Ex.: Peso <strong>0,5%</strong> <em>Único</em> perde 0,5% mesmo com 2 ocorrências • Peso <strong>0,5%</strong> <em>Por Ocorrência</em> em 3 falhas perde 1,5%
          </span>
        </div>

        {isLoading ? (
          <div className="p-10 text-center text-xs text-[var(--text-secondary)]">
            Carregando critérios configurados...
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--border-color)] bg-[var(--bg-primary)]/50 text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                  <th className="py-3 px-4 w-16 text-center">Ativo</th>
                  <th className="py-3 px-4 min-w-[240px]">Critério / Pedágio</th>
                  <th className="py-3 px-4 w-36">Peso (% da questão)</th>
                  <th className="py-3 px-4 w-44">Contabilização</th>
                  <th className="py-3 px-4 w-36">Teto Máx (%)</th>
                  <th className="py-3 px-4 min-w-[180px]">
                    Simulação ({formatScorePoints(simQuestionWeight)} pts/q)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-color)] text-xs">
                {orderedRules.map((rule) => {
                  const catalog = GRADING_CRITERION_CATALOG[rule.id];
                  const pct1 = computeRulePenaltyPercent(rule, 1, 1);
                  const pct3 = computeRulePenaltyPercent(rule, 3, 0.5);
                  const pts1 = (simQuestionWeight * pct1) / 100;
                  const pts3 = (simQuestionWeight * pct3) / 100;

                  return (
                    <tr
                      key={rule.id}
                      className={`transition-colors ${
                        rule.enabled
                          ? 'hover:bg-[var(--bg-hover)]/40'
                          : 'opacity-55 bg-[var(--bg-primary)]/20'
                      }`}
                    >
                      <td className="py-3 px-4 text-center align-middle">
                        <input
                          type="checkbox"
                          checked={rule.enabled}
                          onChange={(e) => updateRule(rule.id, { enabled: e.target.checked })}
                          className="w-4 h-4 accent-[#FF6B00] cursor-pointer rounded"
                          aria-label={`Ativar critério ${catalog.label}`}
                        />
                      </td>

                      <td className="py-3 px-4 align-middle">
                        <div className="font-bold text-[var(--text-primary)]">{catalog.label}</div>
                        <div className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                          {catalog.description}
                        </div>
                      </td>

                      <td className="py-3 px-4 align-middle">
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step={0.1}
                            disabled={!rule.enabled}
                            value={rule.weightPercent}
                            onChange={(e) => {
                              const parsed = Number(e.target.value);
                              updateRule(rule.id, {
                                weightPercent: Number.isFinite(parsed)
                                  ? Math.max(0, Math.min(100, Math.round(parsed * 100) / 100))
                                  : 0,
                              });
                            }}
                            className="w-20 px-2.5 py-1.5 rounded-lg bg-[var(--bg-primary)] border border-[var(--border-color)] font-mono text-xs text-[var(--text-primary)] disabled:opacity-50"
                          />
                          <span className="text-[11px] font-bold text-[var(--text-secondary)]">%</span>
                        </div>
                      </td>

                      <td className="py-3 px-4 align-middle">
                        <select
                          disabled={!rule.enabled}
                          value={rule.countingMode}
                          onChange={(e) =>
                            updateRule(rule.id, {
                              countingMode: e.target.value as PenaltyCountingMode,
                            })
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-primary)] border border-[var(--border-color)] text-xs font-semibold text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
                        >
                          <option value="unique">{PENALTY_COUNTING_MODE_LABELS.unique}</option>
                          <option value="per_occurrence">
                            {PENALTY_COUNTING_MODE_LABELS.per_occurrence}
                          </option>
                          {catalog.supportsProportional && (
                            <option value="proportional">
                              {PENALTY_COUNTING_MODE_LABELS.proportional}
                            </option>
                          )}
                        </select>
                      </td>

                      <td className="py-3 px-4 align-middle">
                        {rule.countingMode === 'unique' ? (
                          <span className="text-[11px] text-[var(--text-secondary)] italic">
                            N/A (único)
                          </span>
                        ) : (
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step={0.5}
                              disabled={!rule.enabled}
                              placeholder="Sem teto"
                              value={rule.maxDeductionPercent ?? ''}
                              onChange={(e) => {
                                const raw = e.target.value.trim();
                                updateRule(rule.id, {
                                  maxDeductionPercent:
                                    raw === ''
                                      ? null
                                      : Math.max(0, Math.min(100, Math.round(Number(raw) * 100) / 100)),
                                });
                              }}
                              className="w-24 px-2 py-1.5 rounded-lg bg-[var(--bg-primary)] border border-[var(--border-color)] font-mono text-xs text-[var(--text-primary)] disabled:opacity-50"
                            />
                            <span className="text-[11px] text-[var(--text-secondary)]">%</span>
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4 align-middle">
                        {!rule.enabled || rule.weightPercent <= 0 ? (
                          <span className="text-[11px] text-[var(--text-secondary)]">
                            Sem desconto (0%)
                          </span>
                        ) : rule.countingMode === 'unique' ? (
                          <div className="text-[11px] font-mono text-[var(--text-primary)]">
                            -{formatPenaltyPercent(pct1)} (<strong>-{formatScorePoints(pts1)} pt</strong>)
                            <div className="text-[10px] text-[var(--text-secondary)]">
                              Fixo mesmo c/ 3+ ocorrências
                            </div>
                          </div>
                        ) : rule.countingMode === 'proportional' ? (
                          <div className="text-[11px] font-mono text-[var(--text-primary)]">
                            50% erro: -{formatPenaltyPercent(pct3)} (-{formatScorePoints(pts3)} pt)
                            <div className="text-[10px] text-[var(--text-secondary)]">
                              100% erro: -{formatPenaltyPercent(pct1)} (-{formatScorePoints(pts1)} pt)
                            </div>
                          </div>
                        ) : (
                          <div className="text-[11px] font-mono text-[var(--text-primary)]">
                            1x: -{formatPenaltyPercent(pct1)} (-{formatScorePoints(pts1)} pt)
                            <div className="text-[10px] text-amber-600 dark:text-amber-300 font-semibold">
                              3x: -{formatPenaltyPercent(pct3)} (-{formatScorePoints(pts3)} pts)
                            </div>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
