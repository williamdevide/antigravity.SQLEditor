import React, { useMemo, useState } from 'react';
import type { FirestoreDailyMetricsDoc } from '../types';
import {
  DEFAULT_SIMULATOR_INPUT,
  FIRESTORE_NAM5_PRICING,
  SIMULATOR_PRESETS,
  SQLEDITOR_OPERATION_RATES,
  estimateRealUsageProjection,
  simulateFirebaseScenario,
  type PlanRecommendation,
  type SimulatorInput,
  type SimulatorPresetId,
} from '../utils/firebaseCostSimulator';

interface AdminFirebaseCostSimulatorProps {
  todayMetrics: FirestoreDailyMetricsDoc | null;
  last15Days: FirestoreDailyMetricsDoc[];
}

function formatNumberPt(value: number): string {
  return Math.round(value).toLocaleString('pt-BR');
}

function formatUsd(value: number): string {
  return `US$ ${value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatBrl(value: number): string {
  return `R$ ${value.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function getRecommendationMeta(recommendation: PlanRecommendation) {
  switch (recommendation) {
    case 'upgrade_blaze':
      return {
        badge: 'Migrar para Blaze recomendado',
        boxClass: 'border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300',
        pillClass: 'bg-rose-600 text-white',
      };
    case 'spark_watch':
      return {
        badge: 'Atenção no Plano Spark',
        boxClass: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
        pillClass: 'bg-amber-600 text-white',
      };
    default:
      return {
        badge: 'Spark atende com folga',
        boxClass: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
        pillClass: 'bg-emerald-600 text-white',
      };
  }
}

export const AdminFirebaseCostSimulator: React.FC<AdminFirebaseCostSimulatorProps> = ({
  todayMetrics,
  last15Days,
}) => {
  const [activePreset, setActivePreset] = useState<SimulatorPresetId | 'custom'>('single_exam');
  const [input, setInput] = useState<SimulatorInput>(DEFAULT_SIMULATOR_INPUT);
  const [showMethodology, setShowMethodology] = useState(false);

  const realProjection = useMemo(
    () => estimateRealUsageProjection(todayMetrics, last15Days, input.usdToBrl),
    [todayMetrics, last15Days, input.usdToBrl]
  );

  const simulation = useMemo(() => simulateFirebaseScenario(input), [input]);

  const handleSelectPreset = (presetId: SimulatorPresetId) => {
    setActivePreset(presetId);
    setInput((prev) => ({
      ...SIMULATOR_PRESETS[presetId].input,
      usdToBrl: prev.usdToBrl,
    }));
  };

  const updateField = (field: keyof SimulatorInput, rawValue: number) => {
    setActivePreset('custom');
    setInput((prev) => ({
      ...prev,
      [field]: Number.isFinite(rawValue) ? rawValue : prev[field],
    }));
  };

  const realRecMeta = getRecommendationMeta(realProjection.recommendedPlan);
  const simRecMeta = getRecommendationMeta(simulation.recommendation);

  const peakRiskLabel =
    simulation.peakHour.riskLevel === 'high'
      ? 'Alto risco de gargalo / cota'
      : simulation.peakHour.riskLevel === 'moderate'
      ? 'Carga moderada no pico'
      : 'Carga confortável no pico';

  const peakRiskColor =
    simulation.peakHour.riskLevel === 'high'
      ? 'text-rose-600 dark:text-rose-400 border-rose-500/40 bg-rose-500/10'
      : simulation.peakHour.riskLevel === 'moderate'
      ? 'text-amber-600 dark:text-amber-400 border-amber-500/40 bg-amber-500/10'
      : 'text-emerald-600 dark:text-emerald-400 border-emerald-500/40 bg-emerald-500/10';

  return (
    <section
      aria-label="Estimativa de Consumo, Horários de Pico e Simulador de Custos Firebase"
      className="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-3.5 sm:p-5 space-y-5 shadow-sm"
    >
      {/* Cabeçalho */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-base sm:text-lg font-bold text-[var(--text-primary)] flex items-center gap-2">
            <span aria-hidden="true">🧮</span>
            Estimativa Real, Pico Simultâneo &amp; Simulador Spark vs Blaze
          </h3>
          <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-0.5">
            Projeção automática com base na telemetria real + simulador calibrado para o consumo otimizado do SQLEditor (região{' '}
            <span className="font-semibold text-[var(--text-primary)]">{FIRESTORE_NAM5_PRICING.region}</span>).
          </p>
        </div>

        <label className="flex items-center gap-2 self-start sm:self-auto rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] px-3 py-1.5 text-xs">
          <span className="text-[var(--text-secondary)] font-medium">Cotação US$ 1 =</span>
          <span className="font-semibold text-[var(--text-primary)]">R$</span>
          <input
            type="number"
            min={1}
            max={20}
            step={0.05}
            value={input.usdToBrl}
            onChange={(e) => updateField('usdToBrl', parseFloat(e.target.value))}
            aria-label="Cotação do dólar em reais"
            className="w-16 rounded-md border border-[var(--border-color)] bg-[var(--bg-surface)] px-2 py-0.5 text-right font-mono font-bold text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-sky-500"
          />
        </label>
      </div>

      {/* Bloco 1: Estimativa baseada nos dados REAIS observados */}
      <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            1. Estimativa Automática (Dados Reais Coletados)
          </h4>
          <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${realRecMeta.pillClass}`}>
            {realRecMeta.badge}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-3">
            <div className="text-[11px] uppercase tracking-wide text-[var(--text-muted)] font-semibold">
              Hora de Pico Hoje
            </div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="text-lg font-extrabold font-mono text-[var(--text-primary)]">
                {realProjection.peakHourKey}
              </span>
              <span className="text-xs font-semibold text-sky-600 dark:text-sky-400">
                {formatNumberPt(realProjection.peakReadsPerMin)} leit/min
              </span>
            </div>
            <div className="mt-1 text-xs text-[var(--text-secondary)]">
              {formatNumberPt(realProjection.peakHourReads)} leit. / {formatNumberPt(realProjection.peakHourWrites)} grav. nessa hora
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-3">
            <div className="text-[11px] uppercase tracking-wide text-[var(--text-muted)] font-semibold">
              Média Diária ({realProjection.daysSampled || 0}d)
            </div>
            <div className="mt-1 text-lg font-extrabold font-mono text-[var(--text-primary)]">
              {formatNumberPt(realProjection.avgDailyReads)} <span className="text-xs font-normal text-[var(--text-secondary)]">leit/dia</span>
            </div>
            <div className="mt-1 text-xs text-[var(--text-secondary)]">
              {formatNumberPt(realProjection.avgDailyWrites)} grav/dia · Pico: {realProjection.peakDayDateKey || '--'} ({formatNumberPt(realProjection.peakDayReads)})
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-3">
            <div className="text-[11px] uppercase tracking-wide text-[var(--text-muted)] font-semibold">
              Custo Estimado Hoje (Blaze)
            </div>
            <div className="mt-1 text-lg font-extrabold font-mono text-[var(--text-primary)]">
              {formatBrl(realProjection.todayBlazeCost.totalBrl)}
            </div>
            <div className="mt-1 text-xs text-[var(--text-secondary)]">
              {formatUsd(realProjection.todayBlazeCost.totalUsd)} ·{' '}
              {realProjection.todayBlazeCost.exceedsSpark
                ? 'Acima da cota gratuita diária'
                : 'Dentro da cota gratuita Spark'}
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-3">
            <div className="text-[11px] uppercase tracking-wide text-[var(--text-muted)] font-semibold">
              Projeção Mensal Real (30d)
            </div>
            <div className="mt-1 text-lg font-extrabold font-mono text-[var(--text-primary)]">
              {formatBrl(realProjection.projectedMonthlyBrl)}
            </div>
            <div className="mt-1 text-xs text-[var(--text-secondary)]">
              {formatUsd(realProjection.projectedMonthlyUsd)}/mês ·{' '}
              {formatNumberPt(realProjection.projectedMonthlyReads)} leit. / {formatNumberPt(realProjection.projectedMonthlyWrites)} grav.
            </div>
          </div>
        </div>
      </div>

      {/* Bloco 2: Simulador Interativo com Presets SENAI */}
      <div className="space-y-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <h4 className="text-xs sm:text-sm font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            2. Simulador Interativo de Cenários &amp; Horário de Pico
          </h4>
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(SIMULATOR_PRESETS) as SimulatorPresetId[]).map((presetKey) => {
              const preset = SIMULATOR_PRESETS[presetKey];
              const isActive = activePreset === presetKey;
              return (
                <button
                  key={presetKey}
                  type="button"
                  onClick={() => handleSelectPreset(presetKey)}
                  title={preset.description}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                    isActive
                      ? 'bg-sky-600 text-white border-sky-600 shadow-sm'
                      : 'bg-[var(--bg-primary)] text-[var(--text-primary)] border-[var(--border-color)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Sliders e Controles */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] p-3.5">
          <SimulatorControl
            label="Alunos por turma"
            value={input.studentsPerClass}
            min={5}
            max={60}
            step={1}
            unit="alunos"
            onChange={(v) => updateField('studentsPerClass', v)}
          />
          <SimulatorControl
            label="Turmas em aula normal/dia"
            value={input.classesInLessonPerDay}
            min={0}
            max={12}
            step={1}
            unit="turmas"
            onChange={(v) => updateField('classesInLessonPerDay', v)}
          />
          <SimulatorControl
            label="Turmas em avaliação/dia"
            value={input.classesInExamPerDay}
            min={0}
            max={12}
            step={1}
            unit="turmas"
            onChange={(v) => updateField('classesInExamPerDay', v)}
          />
          <SimulatorControl
            label="Provas simultâneas no pico"
            value={input.simultaneousExamClassesAtPeak}
            min={0}
            max={10}
            step={1}
            unit="turmas"
            onChange={(v) => updateField('simultaneousExamClassesAtPeak', v)}
          />
          <SimulatorControl
            label="Duração média da prova"
            value={input.examDurationHours}
            min={0.5}
            max={4}
            step={0.5}
            unit="horas"
            onChange={(v) => updateField('examDurationHours', v)}
          />
          <SimulatorControl
            label="Alertas/prints por aluno"
            value={input.alertsPerStudent}
            min={0}
            max={15}
            step={1}
            unit="alertas"
            onChange={(v) => updateField('alertsPerStudent', v)}
          />
          <SimulatorControl
            label="Dias letivos no mês"
            value={input.schoolDaysPerMonth}
            min={1}
            max={30}
            step={1}
            unit="dias"
            onChange={(v) => updateField('schoolDaysPerMonth', v)}
          />
          <SimulatorControl
            label="Dias com prova no mês"
            value={input.examDaysPerMonth}
            min={0}
            max={input.schoolDaysPerMonth}
            step={1}
            unit="dias"
            onChange={(v) => updateField('examDaysPerMonth', v)}
          />
        </div>

        {/* Banner de recomendação do cenário simulado */}
        <div className={`rounded-xl border p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${simRecMeta.boxClass}`}>
          <div className="space-y-0.5">
            <div className="text-xs font-extrabold uppercase tracking-wider">
              Diagnóstico do Cenário Simulado: {simRecMeta.badge}
            </div>
            <p className="text-xs sm:text-sm">{simulation.recommendationReason}</p>
          </div>
          <span className={`self-start sm:self-center shrink-0 px-3 py-1 rounded-full text-xs font-bold ${simRecMeta.pillClass}`}>
            Máx Spark: {simulation.dailyPeak.maxSparkPct.toFixed(0)}%
          </span>
        </div>

        {/* Grid de Resultados: Dia de Pico vs Spark + Hora de Pico + Spark vs Blaze */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3.5">
          {/* Card A: Consumo no Dia de Pico vs Cota Spark */}
          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h5 className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                Dia de Pico vs Cota Spark
              </h5>
              <span className="text-[11px] font-mono text-[var(--text-muted)]">
                {simulation.dailyPeak.storageMb.toFixed(1)} MB/dia
              </span>
            </div>

            <QuotaBar
              label="Leituras/dia"
              current={simulation.dailyPeak.reads}
              limit={FIRESTORE_NAM5_PRICING.freeDailyReads}
              pct={simulation.dailyPeak.readsSparkPct}
            />
            <QuotaBar
              label="Gravações/dia"
              current={simulation.dailyPeak.writes}
              limit={FIRESTORE_NAM5_PRICING.freeDailyWrites}
              pct={simulation.dailyPeak.writesSparkPct}
            />
            <QuotaBar
              label="Exclusões/dia"
              current={simulation.dailyPeak.deletes}
              limit={FIRESTORE_NAM5_PRICING.freeDailyDeletes}
              pct={simulation.dailyPeak.deletesSparkPct}
            />
          </div>

          {/* Card B: Horário de Pico Simultâneo */}
          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h5 className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                Horário de Pico Simultâneo (1h)
              </h5>
              <span className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${peakRiskColor}`}>
                {peakRiskLabel}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] p-2.5">
                <div className="text-[var(--text-muted)]">Alunos em prova no pico</div>
                <div className="text-base font-extrabold font-mono text-[var(--text-primary)] mt-0.5">
                  {formatNumberPt(simulation.peakHour.concurrentExamStudents)}
                </div>
              </div>
              <div className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] p-2.5">
                <div className="text-[var(--text-muted)]">Taxa por minuto</div>
                <div className="text-base font-extrabold font-mono text-[var(--text-primary)] mt-0.5">
                  {formatNumberPt(simulation.peakHour.readsPerMin)} <span className="text-[11px] font-normal">L/min</span>
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  {formatNumberPt(simulation.peakHour.writesPerMin)} grav/min
                </div>
              </div>
              <div className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] p-2.5">
                <div className="text-[var(--text-muted)]">Leituras na hora de pico</div>
                <div className="text-sm font-bold font-mono text-sky-600 dark:text-sky-400 mt-0.5">
                  {formatNumberPt(simulation.peakHour.readsPerHour)}/h
                </div>
              </div>
              <div className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] p-2.5">
                <div className="text-[var(--text-muted)]">Gravações na hora de pico</div>
                <div className="text-sm font-bold font-mono text-amber-600 dark:text-amber-400 mt-0.5">
                  {formatNumberPt(simulation.peakHour.writesPerHour)}/h
                </div>
              </div>
            </div>
          </div>

          {/* Card C: Comparativo Spark vs Blaze */}
          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] p-4 space-y-3">
            <h5 className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Comparativo de Custo: Spark vs Blaze
            </h5>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] p-3">
                <div className="text-[11px] font-bold uppercase text-[var(--text-muted)]">Plano Spark</div>
                <div className="text-lg font-extrabold font-mono text-[var(--text-primary)] mt-0.5">
                  R$ 0,00
                </div>
                <div className={`mt-1 text-[11px] font-semibold ${simulation.monthly.sparkBlockedRisk ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                  {simulation.monthly.sparkBlockedRisk
                    ? 'Risco de bloqueio (cota excedida)'
                    : 'Sem bloqueios no cenário'}
                </div>
              </div>

              <div className="rounded-lg border border-sky-500/40 bg-sky-500/10 p-3">
                <div className="text-[11px] font-bold uppercase text-sky-700 dark:text-sky-300">Plano Blaze (Mês)</div>
                <div className="text-lg font-extrabold font-mono text-[var(--text-primary)] mt-0.5">
                  {formatBrl(simulation.monthly.blazeTotalBrl)}
                </div>
                <div className="mt-1 text-[11px] text-[var(--text-secondary)]">
                  {formatUsd(simulation.monthly.blazeTotalUsd)}/mês · Dia pico: {formatBrl(simulation.dailyPeak.blazeCost.totalBrl)}
                </div>
              </div>
            </div>

            <div className="text-xs text-[var(--text-secondary)] space-y-1 border-t border-[var(--border-color)] pt-2">
              <div className="flex justify-between">
                <span>Volume mensal estimado:</span>
                <span className="font-mono font-semibold text-[var(--text-primary)]">
                  {formatNumberPt(simulation.monthly.totalReads)} L · {formatNumberPt(simulation.monthly.totalWrites)} G
                </span>
              </div>
              <div className="flex justify-between">
                <span>Storage gerado no mês:</span>
                <span className="font-mono font-semibold text-[var(--text-primary)]">
                  {simulation.monthly.estimatedStorageMb.toFixed(1)} MB ({formatUsd(simulation.monthly.billableStorageUsd)})
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Transparência de preços e fórmulas */}
      <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)]">
        <button
          type="button"
          onClick={() => setShowMethodology((v) => !v)}
          className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <span>📐 Tabela Oficial Firestore (nam5) &amp; Parâmetros Calibrados do SQLEditor</span>
          <span>{showMethodology ? '▲ Ocultar' : '▼ Ver detalhes'}</span>
        </button>

        {showMethodology && (
          <div className="px-4 pb-4 pt-1 border-t border-[var(--border-color)] text-xs text-[var(--text-secondary)] grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1">
              <div className="font-bold text-[var(--text-primary)]">
                Preços Cloud Firestore ({FIRESTORE_NAM5_PRICING.region})
              </div>
              <ul className="list-disc pl-4 space-y-0.5">
                <li>
                  Leituras: US$ {FIRESTORE_NAM5_PRICING.readPer100kUsd.toFixed(2)} / 100 mil (grátis{' '}
                  {formatNumberPt(FIRESTORE_NAM5_PRICING.freeDailyReads)}/dia)
                </li>
                <li>
                  Gravações: US$ {FIRESTORE_NAM5_PRICING.writePer100kUsd.toFixed(2)} / 100 mil (grátis{' '}
                  {formatNumberPt(FIRESTORE_NAM5_PRICING.freeDailyWrites)}/dia)
                </li>
                <li>
                  Exclusões: US$ {FIRESTORE_NAM5_PRICING.deletePer100kUsd.toFixed(2)} / 100 mil (grátis{' '}
                  {formatNumberPt(FIRESTORE_NAM5_PRICING.freeDailyDeletes)}/dia)
                </li>
                <li>
                  Storage: US$ {FIRESTORE_NAM5_PRICING.storagePerGibMonthUsd.toFixed(2)} / GiB-mês (grátis{' '}
                  {FIRESTORE_NAM5_PRICING.freeStorageGib} GiB)
                </li>
              </ul>
            </div>

            <div className="space-y-1">
              <div className="font-bold text-[var(--text-primary)]">
                Taxas Reais SQLEditor (pós-otimização 60s/180s)
              </div>
              <ul className="list-disc pl-4 space-y-0.5">
                <li>
                  Aula ({SQLEDITOR_OPERATION_RATES.lessonHoursPerSession}h): ~{SQLEDITOR_OPERATION_RATES.lessonBootReads} leit. no boot +{' '}
                  {SQLEDITOR_OPERATION_RATES.lessonHourlyWrites} grav./h + fan-out leve de chat
                </li>
                <li>
                  Prova: {SQLEDITOR_OPERATION_RATES.examBootReads} leit. no boot + {SQLEDITOR_OPERATION_RATES.examHourlyReads} leit./h +{' '}
                  {SQLEDITOR_OPERATION_RATES.examHourlyWrites} grav./h (mirror 60s + heartbeat 180s)
                </li>
                <li>
                  Alertas/Prints: {SQLEDITOR_OPERATION_RATES.alertWriteCost} grav. + {SQLEDITOR_OPERATION_RATES.alertReadCost} leit. (~
                  {Math.round(SQLEDITOR_OPERATION_RATES.alertStorageMb * 1024)} KB por evento)
                </li>
                <li>
                  Entrega &amp; Correção: {SQLEDITOR_OPERATION_RATES.examSubmissionReads} leit. + {SQLEDITOR_OPERATION_RATES.examSubmissionWrites} grav. +{' '}
                  {SQLEDITOR_OPERATION_RATES.examSubmissionDeletes} excl. por aluno
                </li>
              </ul>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};

interface SimulatorControlProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (value: number) => void;
}

const SimulatorControl: React.FC<SimulatorControlProps> = ({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
}) => (
  <label className="block rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] p-2.5 space-y-1.5">
    <div className="flex items-center justify-between gap-2 text-xs">
      <span className="font-medium text-[var(--text-secondary)] truncate" title={label}>
        {label}
      </span>
      <span className="font-mono font-bold text-[var(--text-primary)] shrink-0">
        {value} <span className="font-normal text-[10px] text-[var(--text-muted)]">{unit}</span>
      </span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className="w-full accent-sky-600 cursor-pointer"
    />
  </label>
);

interface QuotaBarProps {
  label: string;
  current: number;
  limit: number;
  pct: number;
}

const QuotaBar: React.FC<QuotaBarProps> = ({ label, current, limit, pct }) => {
  const clampedPct = Math.min(100, Math.max(0, pct));
  const barColor =
    pct > 100
      ? 'bg-rose-500'
      : pct >= 75
      ? 'bg-amber-500'
      : 'bg-emerald-500';
  const textColor =
    pct > 100
      ? 'text-rose-600 dark:text-rose-400'
      : pct >= 75
      ? 'text-amber-600 dark:text-amber-400'
      : 'text-emerald-600 dark:text-emerald-400';

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-[var(--text-secondary)] font-medium">{label}</span>
        <span className={`font-mono font-bold ${textColor}`}>
          {formatNumberPt(current)} / {formatNumberPt(limit)} ({pct.toFixed(0)}%)
        </span>
      </div>
      <div className="h-2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-color)] overflow-hidden">
        <div
          className={`h-full transition-all duration-300 ${barColor}`}
          style={{ width: `${clampedPct}%` }}
        />
      </div>
    </div>
  );
};
