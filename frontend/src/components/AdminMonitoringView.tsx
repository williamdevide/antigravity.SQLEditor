import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CLIENT_TELEMETRY_FIRESTORE_FLUSH_ENABLED,
  FIREBASE_MONITOR_METADATA,
  fetchAdminMonitoringSnapshot,
  type AdminMonitoringSnapshot,
} from '../services/firestoreTelemetryService';
import {
  evaluateMonitoringAlarms,
  playAdminAlarmTone,
} from '../utils/adminAlarmAudio';
import { calculateBlazeDayCost } from '../utils/firebaseCostSimulator';
import { AdminFirebaseCostSimulator } from './AdminFirebaseCostSimulator';

interface LineSeriesSpec {
  key: 'reads' | 'writes' | 'deletes';
  label: string;
  color: string;
  values: number[];
}

interface InteractiveMetricsChartProps {
  title: string;
  subtitle: string;
  labels: string[];
  series: LineSeriesSpec[];
  referenceLimit?: { value: number; label: string; color: string } | null;
}

type ChartDisplayMode = 'bars' | 'line' | 'table';

const FEATURE_LABELS: Record<string, string> = {
  presence: 'Presença em Tempo Real',
  live_state: 'Espelhamento ao Vivo (Prova)',
  scripts: 'Scripts Pessoais & Materiais',
  class_scripts: 'Materiais da Turma',
  normal_global: 'Catálogo Modo Normal',
  chat: 'Chat da Turma',
  exam_alerts: 'Alertas Anti-Trapaça',
  exam_submission: 'Entregas de Avaliação',
  exam_submissions: 'Listener de Entregas',
  exam_sessions: 'Sessões de Prova',
  exam_logs: 'Logs de Avaliação',
  exam_reopen: 'Reabertura de Prova',
  classes: 'Turmas & Modos',
  user_profile: 'Perfis de Usuários',
  audit: 'Auditoria do Sistema',
};

function formatCompactCount(val: number): string {
  const n = Math.round(val || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace('.', ',')}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace('.', ',')}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace('.', ',')}k`;
  return String(n);
}

const InteractiveMetricsChart: React.FC<InteractiveMetricsChartProps> = ({
  title,
  subtitle,
  labels,
  series,
  referenceLimit,
}) => {
  const [displayMode, setDisplayMode] = useState<ChartDisplayMode>('bars');
  const [visibleSeries, setVisibleSeries] = useState<Record<string, boolean>>({
    reads: true,
    writes: true,
    deletes: true,
  });

  // Seleciona automaticamente o período com maior consumo (ou o último com atividade)
  const peakIndex = useMemo(() => {
    if (labels.length === 0) return 0;
    const readsValues = series[0]?.values || [];
    let bestIdx = -1;
    let bestVal = 0;
    for (let i = 0; i < labels.length; i++) {
      const totalAtIdx = series.reduce((acc, s) => acc + (s.values[i] ?? 0), 0);
      const primary = readsValues[i] ?? totalAtIdx;
      if (primary > bestVal || (primary === bestVal && totalAtIdx > 0 && bestIdx === -1)) {
        bestVal = primary;
        bestIdx = i;
      }
    }
    return bestIdx >= 0 ? bestIdx : Math.max(0, labels.length - 1);
  }, [labels, series]);

  const [selectedIndex, setSelectedIndex] = useState<number>(peakIndex);

  useEffect(() => {
    setSelectedIndex(peakIndex);
  }, [peakIndex]);

  const width = 720;
  const height = 275;
  const padL = 56;
  const padR = 20;
  const padT = 32;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const activeSeries = series.filter((s) => visibleSeries[s.key] !== false);
  const rawMax = Math.max(10, ...activeSeries.flatMap((s) => s.values));
  const maxY = Math.ceil(rawMax * 1.18);

  const getSlotCenter = (idx: number) => {
    const slotW = plotW / Math.max(1, labels.length);
    return padL + idx * slotW + slotW / 2;
  };
  const getLineX = (idx: number) =>
    labels.length <= 1 ? padL + plotW / 2 : padL + (idx / (labels.length - 1)) * plotW;
  const getY = (val: number) =>
    padT + plotH - (Math.min(maxY, Math.max(0, val)) / Math.max(1, maxY)) * plotH;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(maxY * f));
  const safeSelectedIdx = Math.min(Math.max(0, selectedIndex), Math.max(0, labels.length - 1));

  // Total acumulado da janela no cabeçalho de resumo
  const seriesTotals = useMemo(
    () =>
      series.map((s) => ({
        ...s,
        sum: s.values.reduce((acc, v) => acc + (v || 0), 0),
        max: Math.max(0, ...s.values),
      })),
    [series]
  );

  return (
    <div className="p-4 sm:p-5 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-color)] space-y-4 shadow-md">
      {/* Cabeçalho com Título + Alternador Barras / Linha / Tabela */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
          <div className="space-y-0.5">
            <h4 className="text-sm sm:text-base font-extrabold text-[var(--text-primary)]">
              {title}
            </h4>
            <p className="text-xs text-[var(--text-secondary)]">{subtitle}</p>
          </div>

          <div
            role="tablist"
            aria-label={`Modo de exibição de ${title}`}
            className="inline-flex items-center self-start rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] p-0.5 gap-0.5 shrink-0"
          >
            {(
              [
                { id: 'bars', label: 'Barras', icon: 'bar_chart' },
                { id: 'line', label: 'Linha', icon: 'show_chart' },
                { id: 'table', label: 'Tabela', icon: 'table_rows' },
              ] as const
            ).map((mode) => {
              const active = displayMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setDisplayMode(mode.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                    active
                      ? 'bg-purple-600 text-white shadow-sm'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[15px]">{mode.icon}</span>
                  <span>{mode.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Séries toggleáveis + totais do período */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {seriesTotals.map((s) => {
              const on = visibleSeries[s.key] !== false;
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={() =>
                    setVisibleSeries((prev) => ({ ...prev, [s.key]: !(prev[s.key] !== false) }))
                  }
                  className={`px-3 py-1 rounded-lg border text-xs font-bold inline-flex items-center gap-2 cursor-pointer transition-opacity ${
                    on
                      ? 'bg-[var(--bg-primary)] border-[var(--border-color)] text-[var(--text-primary)]'
                      : 'bg-[var(--bg-primary)]/40 border-[var(--border-color)] text-[var(--text-muted)] opacity-55'
                  }`}
                >
                  <span
                    className="w-3 h-3 rounded-full inline-block shrink-0"
                    style={{ backgroundColor: s.color }}
                  />
                  <span>{s.label}:</span>
                  <span className="font-mono">{s.sum.toLocaleString('pt-BR')}</span>
                </button>
              );
            })}
          </div>

          {labels.length > 0 && seriesTotals[0] && seriesTotals[0].max > 0 && (
            <span className="text-xs font-bold text-[var(--text-secondary)]">
              Pico:{' '}
              <strong className="font-mono text-[var(--text-primary)]">
                {labels[peakIndex]} ({seriesTotals[0].max.toLocaleString('pt-BR')} leit.)
              </strong>
            </span>
          )}
        </div>
      </div>

      {/* Área do Gráfico ou Tabela */}
      {displayMode === 'table' ? (
        <div className="max-h-[280px] overflow-y-auto rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)]">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[var(--bg-surface)] text-[var(--text-primary)] uppercase text-[10.5px] font-bold border-b border-[var(--border-color)]">
              <tr>
                <th className="px-3 py-2.5">Período</th>
                <th className="px-3 py-2.5 text-right">Leituras</th>
                <th className="px-3 py-2.5 text-right">Gravações</th>
                <th className="px-3 py-2.5 text-right">Exclusões</th>
                <th className="px-3 py-2.5 text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-color)]">
              {labels.map((lbl, idx) => {
                const r = series.find((s) => s.key === 'reads')?.values[idx] ?? 0;
                const w = series.find((s) => s.key === 'writes')?.values[idx] ?? 0;
                const d = series.find((s) => s.key === 'deletes')?.values[idx] ?? 0;
                const sum = r + w + d;
                const isPeakRow = idx === peakIndex && sum > 0;
                const isSelectedRow = idx === safeSelectedIdx;
                return (
                  <tr
                    key={lbl}
                    onClick={() => setSelectedIndex(idx)}
                    className={`cursor-pointer transition-colors ${
                      isSelectedRow
                        ? 'bg-purple-500/15'
                        : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <td className="px-3 py-2 font-mono font-bold text-[var(--text-primary)] whitespace-nowrap">
                      {lbl}
                      {isPeakRow && (
                        <span className="ml-2 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[9.5px] font-bold">
                          PICO
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-bold text-sky-400 tabular-nums">
                      {r.toLocaleString('pt-BR')}
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-bold text-emerald-400 tabular-nums">
                      {w.toLocaleString('pt-BR')}
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-bold text-rose-400 tabular-nums">
                      {d.toLocaleString('pt-BR')}
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-semibold text-[var(--text-secondary)] tabular-nums">
                      {sum.toLocaleString('pt-BR')}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="w-full overflow-x-auto">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full min-w-[340px] h-auto select-none text-[var(--text-secondary)]"
            role="img"
            aria-label={title}
          >
            {/* Grade horizontal + eixo Y legível */}
            {yTicks.map((tick, idx) => {
              const y = getY(tick);
              return (
                <g key={idx}>
                  <line
                    x1={padL}
                    y1={y}
                    x2={width - padR}
                    y2={y}
                    stroke="currentColor"
                    strokeOpacity={0.18}
                    strokeDasharray="3 3"
                  />
                  <text
                    x={padL - 8}
                    y={y + 4}
                    textAnchor="end"
                    fontSize="11.5"
                    fontWeight="600"
                    fill="currentColor"
                  >
                    {formatCompactCount(tick)}
                  </text>
                </g>
              );
            })}

            {/* Linha de referência da cota gratuita diária */}
            {referenceLimit && referenceLimit.value <= maxY && (
              <g>
                <line
                  x1={padL}
                  y1={getY(referenceLimit.value)}
                  x2={width - padR}
                  y2={getY(referenceLimit.value)}
                  stroke={referenceLimit.color}
                  strokeWidth={2}
                  strokeDasharray="6 4"
                />
                <text
                  x={width - padR}
                  y={Math.max(14, getY(referenceLimit.value) - 6)}
                  textAnchor="end"
                  fontSize="11"
                  fontWeight="bold"
                  fill={referenceLimit.color}
                >
                  {referenceLimit.label}
                </text>
              </g>
            )}

            {/* Modo Barras Agrupadas */}
            {displayMode === 'bars' &&
              labels.map((lbl, idx) => {
                const slotW = plotW / Math.max(1, labels.length);
                const seriesCount = Math.max(1, activeSeries.length);
                const innerPad = Math.max(3, slotW * 0.14);
                const usableW = Math.max(6, slotW - innerPad * 2);
                const barW = Math.max(3, Math.min(18, usableW / seriesCount - 1));
                const groupW = barW * seriesCount + Math.max(0, seriesCount - 1);
                const startX = getSlotCenter(idx) - groupW / 2;
                const isSelected = idx === safeSelectedIdx;
                const isPeak = idx === peakIndex;
                const primaryVal = activeSeries[0]?.values[idx] ?? 0;

                return (
                  <g key={lbl}>
                    {isSelected && (
                      <rect
                        x={padL + idx * slotW + 1}
                        y={padT}
                        width={Math.max(4, slotW - 2)}
                        height={plotH}
                        rx={4}
                        fill="#7c3aed"
                        fillOpacity={0.11}
                      />
                    )}
                    {activeSeries.map((s, sIdx) => {
                      const val = s.values[idx] ?? 0;
                      const barY = getY(val);
                      const barH = Math.max(val > 0 ? 3 : 0, padT + plotH - barY);
                      return (
                        <rect
                          key={s.key}
                          x={startX + sIdx * (barW + 1)}
                          y={barY}
                          width={barW}
                          height={barH}
                          rx={2.5}
                          fill={s.color}
                          fillOpacity={isSelected ? 1 : 0.88}
                        />
                      );
                    })}

                    {/* Valor numérico direto acima das barras relevantes (pico, selecionado ou >12% da escala) */}
                    {primaryVal > 0 && (isSelected || isPeak || primaryVal >= maxY * 0.12) && (
                      <text
                        x={getSlotCenter(idx)}
                        y={Math.max(14, getY(Math.max(...activeSeries.map((s) => s.values[idx] ?? 0))) - 6)}
                        textAnchor="middle"
                        fontSize={isSelected || isPeak ? '11.5' : '10'}
                        fontWeight="800"
                        fill={isSelected ? '#7c3aed' : 'currentColor'}
                      >
                        {formatCompactCount(primaryVal)}
                      </text>
                    )}

                    {/* Área de clique ampla + Rótulo do eixo X */}
                    <rect
                      x={padL + idx * slotW}
                      y={padT}
                      width={slotW}
                      height={plotH + padB}
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => setSelectedIndex(idx)}
                    />
                    {(labels.length <= 16 || idx % 2 === 0 || idx === labels.length - 1 || isSelected) && (
                      <text
                        x={getSlotCenter(idx)}
                        y={height - 10}
                        textAnchor="middle"
                        fontSize="11"
                        fill="currentColor"
                        fontWeight={isSelected ? '800' : '600'}
                        opacity={isSelected ? 1 : 0.78}
                      >
                        {lbl}
                      </text>
                    )}
                  </g>
                );
              })}

            {/* Modo Linha */}
            {displayMode === 'line' && (
              <>
                {labels.length > 0 && (
                  <line
                    x1={getLineX(safeSelectedIdx)}
                    y1={padT}
                    x2={getLineX(safeSelectedIdx)}
                    y2={padT + plotH}
                    stroke="#7c3aed"
                    strokeWidth={1.6}
                    strokeOpacity={0.55}
                    strokeDasharray="4 3"
                  />
                )}

                {activeSeries.map((s, sIdx) => {
                  const points = s.values
                    .map((v, i) => `${getLineX(i).toFixed(1)},${getY(v).toFixed(1)}`)
                    .join(' ');
                  const areaPoints =
                    labels.length > 1
                      ? `${getLineX(0).toFixed(1)},${(padT + plotH).toFixed(1)} ${points} ${getLineX(
                          labels.length - 1
                        ).toFixed(1)},${(padT + plotH).toFixed(1)}`
                      : '';
                  return (
                    <g key={s.key}>
                      {sIdx === 0 && areaPoints && (
                        <polygon points={areaPoints} fill={s.color} fillOpacity={0.12} />
                      )}
                      <polyline
                        fill="none"
                        stroke={s.color}
                        strokeWidth={2.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={points}
                      />
                      {s.values.map((v, i) => {
                        const isSel = i === safeSelectedIdx;
                        const isPk = i === peakIndex && v > 0;
                        return (
                          <g key={i}>
                            <circle
                              cx={getLineX(i)}
                              cy={getY(v)}
                              r={isSel ? 6 : isPk ? 4.8 : v > 0 ? 3.2 : 2}
                              fill={s.color}
                              stroke="var(--bg-secondary)"
                              strokeWidth={isSel ? 2 : 1}
                              className="cursor-pointer"
                              onMouseEnter={() => setSelectedIndex(i)}
                              onClick={() => setSelectedIndex(i)}
                            />
                            {sIdx === 0 && v > 0 && (isSel || isPk) && (
                              <text
                                x={getLineX(i)}
                                y={Math.max(14, getY(v) - 10)}
                                textAnchor="middle"
                                fontSize="11.5"
                                fontWeight="800"
                                fill={s.color}
                              >
                                {formatCompactCount(v)}
                              </text>
                            )}
                          </g>
                        );
                      })}
                    </g>
                  );
                })}

                {labels.map((lbl, idx) => {
                  const step = labels.length > 16 ? 3 : labels.length > 10 ? 2 : 1;
                  const showLabel = idx % step === 0 || idx === labels.length - 1 || idx === safeSelectedIdx;
                  const slotW = plotW / Math.max(1, labels.length);
                  return (
                    <g key={lbl}>
                      <rect
                        x={getLineX(idx) - slotW / 2}
                        y={padT}
                        width={slotW}
                        height={plotH + padB}
                        fill="transparent"
                        className="cursor-pointer"
                        onMouseEnter={() => setSelectedIndex(idx)}
                        onClick={() => setSelectedIndex(idx)}
                      />
                      {showLabel && (
                        <text
                          x={getLineX(idx)}
                          y={height - 10}
                          textAnchor="middle"
                          fontSize="11"
                          fill="currentColor"
                          fontWeight={idx === safeSelectedIdx ? '800' : '600'}
                          opacity={idx === safeSelectedIdx ? 1 : 0.78}
                        >
                          {lbl}
                        </text>
                      )}
                    </g>
                  );
                })}
              </>
            )}
          </svg>
        </div>
      )}

      {/* Resumo Detalhado do Período Selecionado com Navegação ◀ ▶ */}
      {labels.length > 0 && (
        <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safeSelectedIdx <= 0}
              onClick={() => setSelectedIndex((prev) => Math.max(0, prev - 1))}
              aria-label="Período anterior"
              className="w-7 h-7 rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-bold flex items-center justify-center cursor-pointer disabled:opacity-40"
            >
              ‹
            </button>
            <span className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)]">
              Período: <span className="text-purple-400 font-mono">{labels[safeSelectedIdx]}</span>
            </span>
            <button
              type="button"
              disabled={safeSelectedIdx >= labels.length - 1}
              onClick={() => setSelectedIndex((prev) => Math.min(labels.length - 1, prev + 1))}
              aria-label="Próximo período"
              className="w-7 h-7 rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-bold flex items-center justify-center cursor-pointer disabled:opacity-40"
            >
              ›
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2 text-xs font-mono">
            {series.map((s) => (
              <div
                key={s.key}
                className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-color)] flex items-center justify-between gap-2"
              >
                <span className="font-sans font-bold text-[var(--text-secondary)]">{s.label}:</span>
                <strong className="text-sm text-[var(--text-primary)] tabular-nums">
                  {(s.values[safeSelectedIdx] ?? 0).toLocaleString('pt-BR')}
                </strong>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export const AdminMonitoringView: React.FC = () => {
  const [snapshot, setSnapshot] = useState<AdminMonitoringSnapshot | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [warningThresholdPct, setWarningThresholdPct] = useState<number>(65);
  const [criticalThresholdPct, setCriticalThresholdPct] = useState<number>(85);
  const lastSoundPlayedAtRef = useRef<{ level: string; ts: number }>({ level: 'ok', ts: 0 });

  const refreshMonitoring = useCallback(async () => {
    try {
      setIsLoading(true);
      const next = await fetchAdminMonitoringSnapshot();
      setSnapshot(next);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshMonitoring();
  }, [refreshMonitoring]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      refreshMonitoring();
    }, 120_000);
    return () => window.clearInterval(id);
  }, [autoRefresh, refreshMonitoring]);

  const alarmEvaluation = useMemo(() => {
    if (!snapshot) {
      return { level: 'ok' as const, reasons: [], maxPercent: 0 };
    }
    return evaluateMonitoringAlarms({
      todayReads: snapshot.todayMetrics.reads,
      todayWrites: snapshot.todayMetrics.writes,
      todayDeletes: snapshot.todayMetrics.deletes,
      dailyReadLimit: FIREBASE_MONITOR_METADATA.dailyLimits.reads,
      dailyWriteLimit: FIREBASE_MONITOR_METADATA.dailyLimits.writes,
      dailyDeleteLimit: FIREBASE_MONITOR_METADATA.dailyLimits.deletes,
      readsPerMin: snapshot.recentOpsPerMin.readsPerMin,
      healthStatus: snapshot.health.status,
      warningPct: warningThresholdPct,
      criticalPct: criticalThresholdPct,
    });
  }, [snapshot, warningThresholdPct, criticalThresholdPct]);

  // Dispara alarme sonoro automaticamente quando o estado entra em warning/critical (cooldown 60s)
  useEffect(() => {
    if (!soundEnabled || alarmEvaluation.level === 'ok') return;
    const now = Date.now();
    const prev = lastSoundPlayedAtRef.current;
    if (prev.level !== alarmEvaluation.level || now - prev.ts > 60_000) {
      lastSoundPlayedAtRef.current = { level: alarmEvaluation.level, ts: now };
      playAdminAlarmTone(alarmEvaluation.level);
    }
  }, [alarmEvaluation.level, soundEnabled]);

  const hourlyData = useMemo(() => {
    const labels: string[] = [];
    const reads: number[] = [];
    const writes: number[] = [];
    const deletes: number[] = [];
    const hoursMap = snapshot?.todayMetrics.hours || {};

    for (let h = 0; h < 24; h++) {
      const hh = String(h).padStart(2, '0');
      labels.push(`${hh}h`);
      const bucket = hoursMap[hh];
      reads.push(bucket?.reads || 0);
      writes.push(bucket?.writes || 0);
      deletes.push(bucket?.deletes || 0);
    }
    return { labels, reads, writes, deletes };
  }, [snapshot?.todayMetrics]);

  const daily15Data = useMemo(() => {
    const list = snapshot?.last15Days || [];
    return {
      labels: list.map((d) => {
        const [, mm, dd] = d.dateKey.split('-');
        return dd && mm ? `${dd}/${mm}` : d.dateKey;
      }),
      reads: list.map((d) => d.reads || 0),
      writes: list.map((d) => d.writes || 0),
      deletes: list.map((d) => d.deletes || 0),
    };
  }, [snapshot?.last15Days]);

  const featureBreakdown = useMemo(() => {
    const entries = Object.entries(snapshot?.todayMetrics.byFeature || {});
    return entries.sort((a, b) => b[1] - a[1]).slice(0, 8);
  }, [snapshot?.todayMetrics.byFeature]);

  const todayReads = snapshot?.todayMetrics.reads || 0;
  const todayWrites = snapshot?.todayMetrics.writes || 0;
  const todayDeletes = snapshot?.todayMetrics.deletes || 0;
  const readsPct = (todayReads / FIREBASE_MONITOR_METADATA.dailyLimits.reads) * 100;
  const writesPct = (todayWrites / FIREBASE_MONITOR_METADATA.dailyLimits.writes) * 100;
  const deletesPct = (todayDeletes / FIREBASE_MONITOR_METADATA.dailyLimits.deletes) * 100;

  const isBlazePlan = (snapshot?.billing?.planId || FIREBASE_MONITOR_METADATA.planId) === 'blaze';
  const todayBlazeCost = useMemo(
    () => calculateBlazeDayCost(todayReads, todayWrites, todayDeletes, 5.8),
    [todayReads, todayWrites, todayDeletes]
  );

  // Estimativa conservadora após otimizações P0/P1: ~4.500 reads por prova (30 alunos x 2h)
  const remainingFreeReads = Math.max(0, FIREBASE_MONITOR_METADATA.dailyLimits.reads - todayReads);
  const estimatedRemainingFreeExams = Math.floor(remainingFreeReads / 4500);

  const healthStatus = snapshot?.health.status || 'online';
  const isOfficialSource = snapshot?.metricsSource === 'cloud_monitoring';

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Banner de Alarmes Visuais e Sonoros com Alto Contraste */}
      <div
        className={`p-4 rounded-2xl border-2 flex flex-col lg:flex-row lg:items-center justify-between gap-3 transition-colors shadow-sm ${
          alarmEvaluation.level === 'critical'
            ? 'admin-banner-critical animate-pulse'
            : alarmEvaluation.level === 'warning'
            ? 'admin-banner-warning'
            : 'admin-banner-ok'
        }`}
      >
        <div className="flex items-start gap-3">
          <span className="material-symbols-outlined text-[26px] shrink-0 mt-0.5">
            {alarmEvaluation.level === 'critical'
              ? 'notifications_active'
              : alarmEvaluation.level === 'warning'
              ? 'warning'
              : 'verified'}
          </span>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm sm:text-base font-black uppercase tracking-wide">
                {alarmEvaluation.level === 'critical'
                  ? 'ATENÇÃO MÁXIMA: CONSUMO ELEVADO NO FIRESTORE'
                  : alarmEvaluation.level === 'warning'
                  ? 'ALERTA: CONSUMO ACIMA DO LIMIAR DE ATENÇÃO'
                  : 'SISTEMA ESTÁVEL • CONSUMO SOB CONTROLE'}
              </span>
              {snapshot && (
                <span className="text-xs font-mono font-extrabold px-2.5 py-0.5 rounded-full border border-current/30 bg-[var(--bg-secondary)] text-[var(--text-primary)]">
                  Taxa atual: {snapshot.recentOpsPerMin.readsPerMin.toLocaleString('pt-BR')} leituras/min
                </span>
              )}
            </div>
            {alarmEvaluation.reasons.length > 0 ? (
              <ul className="text-xs sm:text-[13px] font-semibold list-disc list-inside space-y-0.5">
                {alarmEvaluation.reasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            ) : (
              <p className="text-xs sm:text-[13px] font-semibold">
                Nenhum limiar excedido (Atenção ≥ {warningThresholdPct}% • Crítico ≥ {criticalThresholdPct}% da cota gratuita diária inclusa).
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setSoundEnabled((v) => !v)}
            className={`px-3 py-1.5 rounded-xl border text-xs font-bold cursor-pointer flex items-center gap-1.5 ${
              soundEnabled
                ? 'bg-[var(--bg-secondary)] border-[var(--border-color)] text-[var(--text-primary)]'
                : 'bg-zinc-800 border-zinc-600 text-zinc-200'
            }`}
          >
            <span className="material-symbols-outlined text-[16px]">
              {soundEnabled ? 'volume_up' : 'volume_off'}
            </span>
            <span>{soundEnabled ? 'Som Ativo' : 'Silenciado'}</span>
          </button>

          <button
            type="button"
            onClick={() => playAdminAlarmTone('warning')}
            className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-white text-xs font-bold cursor-pointer shadow-sm"
          >
            Testar Atenção
          </button>
          <button
            type="button"
            onClick={() => playAdminAlarmTone('critical')}
            className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer shadow-sm"
          >
            Testar Crítico
          </button>
        </div>
      </div>

      {/* Cabeçalho de Infraestrutura: Fonte Oficial, Nome, Servidor, Status, Plano real & Reset */}
      <div className="p-4 sm:p-5 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-color)] shadow-md space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-[var(--border-color)] pb-3.5">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm sm:text-base font-black uppercase tracking-wide text-[var(--text-primary)]">
                Infraestrutura Firebase &amp; Cloud Firestore
              </span>
              <span
                className={`px-2.5 py-0.5 rounded-full text-xs font-extrabold border ${
                  healthStatus === 'online'
                    ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-400'
                    : healthStatus === 'degraded'
                    ? 'bg-amber-500/15 border-amber-500/45 text-amber-300'
                    : 'bg-rose-500/15 border-rose-500/45 text-rose-400'
                }`}
              >
                {healthStatus === 'online'
                  ? `● ONLINE (${snapshot?.health.latencyMs ?? '--'} ms)`
                  : healthStatus === 'degraded'
                  ? `◐ LENTIDÃO (${snapshot?.health.latencyMs ?? '--'} ms)`
                  : '✕ OFFLINE'}
              </span>
              <span
                className={`px-2.5 py-0.5 rounded-full text-xs font-extrabold border ${
                  isOfficialSource
                    ? 'bg-sky-500/15 border-sky-500/45 text-sky-400'
                    : 'bg-amber-500/15 border-amber-500/45 text-amber-300'
                }`}
                title={snapshot?.metricsSourceNote || ''}
              >
                {isOfficialSource
                  ? '✓ Dados Oficiais • Google Cloud Monitoring'
                  : '⚠ Fallback • Telemetria Local do App'}
              </span>
            </div>
            <p className="text-xs sm:text-[13px] text-[var(--text-secondary)]">
              Projeto:{' '}
              <strong className="text-[var(--text-primary)] font-mono">
                {snapshot?.database.projectId || FIREBASE_MONITOR_METADATA.projectId}
              </strong>{' '}
              • Banco:{' '}
              <strong className="text-[var(--text-primary)] font-mono">
                {snapshot?.database.databaseName || FIREBASE_MONITOR_METADATA.databaseName}
              </strong>
              {snapshot && !isOfficialSource && snapshot.officialError && (
                <span className="ml-2 text-rose-400 font-semibold">
                  ({snapshot.officialError})
                </span>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs font-bold text-[var(--text-primary)] cursor-pointer px-3 py-1.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
                className="accent-purple-600 w-4 h-4"
              />
              <span>Auto 2m</span>
            </label>

            <button
              type="button"
              disabled={isLoading}
              onClick={refreshMonitoring}
              className="px-3.5 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 disabled:opacity-50 shadow-sm"
            >
              <span className={`material-symbols-outlined text-[16px] ${isLoading ? 'animate-spin' : ''}`}>
                refresh
              </span>
              <span>{isLoading ? 'Atualizando...' : 'Atualizar Agora'}</span>
            </button>

            <a
              href={FIREBASE_MONITOR_METADATA.consoleUsageUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3.5 py-1.5 rounded-xl bg-[var(--bg-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-color)] text-xs font-bold text-sky-400 flex items-center gap-1.5"
            >
              <span className="material-symbols-outlined text-[16px]">open_in_new</span>
              <span>Console Firebase</span>
            </a>
          </div>
        </div>

        {/* Grade de Metadados do Banco & Plano Real */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs">
          <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[11px] uppercase font-bold text-[var(--text-secondary)]">
              Servidor / Região
            </div>
            <div className="text-sm font-extrabold text-[var(--text-primary)] mt-1 truncate">
              {snapshot?.database.locationId || 'nam5'} (Multi-Region US)
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[11px] uppercase font-bold text-[var(--text-secondary)]">
              Tipo do Banco
            </div>
            <div className="text-sm font-extrabold text-[var(--text-primary)] mt-1 truncate">
              Firestore Native • {snapshot?.database.edition || 'STANDARD'}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[11px] uppercase font-bold text-[var(--text-secondary)]">
              Plano Atual
            </div>
            <div
              className={`text-sm font-black mt-1 ${
                isBlazePlan ? 'text-sky-400' : 'text-amber-300'
              }`}
            >
              {snapshot?.billing.planName || FIREBASE_MONITOR_METADATA.planName}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[11px] uppercase font-bold text-[var(--text-secondary)]">
              {isBlazePlan ? 'Cota Grátis / Dia' : 'Limites Diários'}
            </div>
            <div className="text-sm font-extrabold text-[var(--text-primary)] mt-1 font-mono">
              50k R • 20k W • 20k D
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[11px] uppercase font-bold text-[var(--text-secondary)]">
              Listeners &amp; Reset
            </div>
            <div className="text-sm font-extrabold text-[var(--text-primary)] mt-1">
              {snapshot?.activeListeners !== null && snapshot?.activeListeners !== undefined
                ? `${snapshot.activeListeners} ativos • 05:00 BRT`
                : 'Reset 05:00 BRT'}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[11px] uppercase font-bold text-[var(--text-secondary)]">
              Provas Ativas Agora
            </div>
            <div className="text-sm font-black text-purple-300 mt-1">
              {snapshot?.activeExamClasses.length || 0} turma(s)
            </div>
          </div>
        </div>
      </div>

      {/* 4 Cards Principais do Dia com Alto Contraste */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {/* Card 1: Leituras */}
        <div className="p-4 sm:p-5 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-color)] shadow-md space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)]">
              Leituras Hoje
            </span>
            <span className="material-symbols-outlined text-sky-400 text-[22px]">visibility</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-3xl font-black tabular-nums text-[var(--text-primary)]">
              {todayReads.toLocaleString('pt-BR')}
            </span>
            <span className="text-xs font-mono font-bold text-[var(--text-secondary)]">
              / {FIREBASE_MONITOR_METADATA.dailyLimits.reads.toLocaleString('pt-BR')} grátis
            </span>
          </div>
          <div className="w-full h-2.5 rounded-full bg-[var(--bg-primary)] border border-[var(--border-color)] overflow-hidden">
            <div
              className={`h-full transition-all ${
                readsPct >= criticalThresholdPct
                  ? 'bg-rose-500'
                  : readsPct >= warningThresholdPct
                  ? 'bg-amber-500'
                  : 'bg-sky-500'
              }`}
              style={{ width: `${Math.min(100, Math.max(todayReads > 0 ? 3 : 0, readsPct))}%` }}
            />
          </div>
          <p className="text-xs font-mono font-semibold text-[var(--text-secondary)]">
            {isBlazePlan && todayBlazeCost.billableReads > 0
              ? `+${todayBlazeCost.billableReads.toLocaleString('pt-BR')} faturáveis (R$ ${todayBlazeCost.totalBrl.toFixed(2).replace('.', ',')})`
              : `${readsPct.toFixed(1)}% da faixa gratuita diária`}
          </p>
        </div>

        {/* Card 2: Gravações */}
        <div className="p-4 sm:p-5 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-color)] shadow-md space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)]">
              Gravações Hoje
            </span>
            <span className="material-symbols-outlined text-emerald-400 text-[22px]">edit_document</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-3xl font-black tabular-nums text-[var(--text-primary)]">
              {todayWrites.toLocaleString('pt-BR')}
            </span>
            <span className="text-xs font-mono font-bold text-[var(--text-secondary)]">
              / {FIREBASE_MONITOR_METADATA.dailyLimits.writes.toLocaleString('pt-BR')} grátis
            </span>
          </div>
          <div className="w-full h-2.5 rounded-full bg-[var(--bg-primary)] border border-[var(--border-color)] overflow-hidden">
            <div
              className={`h-full transition-all ${
                writesPct >= criticalThresholdPct
                  ? 'bg-rose-500'
                  : writesPct >= warningThresholdPct
                  ? 'bg-amber-500'
                  : 'bg-emerald-500'
              }`}
              style={{ width: `${Math.min(100, Math.max(todayWrites > 0 ? 3 : 0, writesPct))}%` }}
            />
          </div>
          <p className="text-xs font-mono font-semibold text-[var(--text-secondary)]">
            {isBlazePlan && todayBlazeCost.billableWrites > 0
              ? `+${todayBlazeCost.billableWrites.toLocaleString('pt-BR')} faturáveis hoje`
              : `${writesPct.toFixed(1)}% da faixa gratuita diária`}
          </p>
        </div>

        {/* Card 3: Exclusões */}
        <div className="p-4 sm:p-5 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-color)] shadow-md space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)]">
              Exclusões Hoje
            </span>
            <span className="material-symbols-outlined text-rose-400 text-[22px]">delete_forever</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-3xl font-black tabular-nums text-[var(--text-primary)]">
              {todayDeletes.toLocaleString('pt-BR')}
            </span>
            <span className="text-xs font-mono font-bold text-[var(--text-secondary)]">
              / {FIREBASE_MONITOR_METADATA.dailyLimits.deletes.toLocaleString('pt-BR')} grátis
            </span>
          </div>
          <div className="w-full h-2.5 rounded-full bg-[var(--bg-primary)] border border-[var(--border-color)] overflow-hidden">
            <div
              className={`h-full transition-all ${
                deletesPct >= criticalThresholdPct
                  ? 'bg-rose-500'
                  : deletesPct >= warningThresholdPct
                  ? 'bg-amber-500'
                  : 'bg-purple-500'
              }`}
              style={{ width: `${Math.min(100, Math.max(todayDeletes > 0 ? 3 : 0, deletesPct))}%` }}
            />
          </div>
          <p className="text-xs font-mono font-semibold text-[var(--text-secondary)]">
            {deletesPct.toFixed(1)}% da faixa gratuita diária
          </p>
        </div>

        {/* Card 4: Alunos Conectados / Total */}
        <div className="p-4 sm:p-5 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-color)] shadow-md space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs sm:text-sm font-extrabold text-[var(--text-primary)]">
              Alunos Conectados
            </span>
            <span className="material-symbols-outlined text-amber-400 text-[22px]">groups</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-3xl font-black tabular-nums text-[var(--text-primary)]">
              {snapshot?.onlineStudentsCount ?? 0}
            </span>
            <span className="text-xs font-mono font-bold text-[var(--text-secondary)]">
              / {snapshot?.totalStudents ?? 0} alunos
            </span>
          </div>
          <div className="w-full h-2.5 rounded-full bg-[var(--bg-primary)] border border-[var(--border-color)] overflow-hidden">
            <div
              className="h-full bg-amber-500 transition-all"
              style={{
                width: `${
                  snapshot && snapshot.totalStudents > 0
                    ? Math.min(100, Math.round((snapshot.onlineStudentsCount / snapshot.totalStudents) * 100))
                    : 0
                }%`,
              }}
            />
          </div>
          <p className="text-xs font-mono font-semibold text-[var(--text-secondary)]">
            {snapshot?.onlineUsersCount ?? 0} usuário(s) online (de {snapshot?.totalRegisteredUsers ?? 0})
          </p>
        </div>
      </div>

      {/* Gráficos Interativos (Barras / Linha / Tabela): Diário por Hora (24h) e Últimos 15 Dias */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <InteractiveMetricsChart
          title="Consumo Diário por Hora (00h às 23h • BRT)"
          subtitle={
            isOfficialSource
              ? 'Operações oficiais registradas pelo Google Cloud Monitoring no fuso de Brasília'
              : 'Operações da telemetria local ao longo do dia atual'
          }
          labels={hourlyData.labels}
          series={[
            { key: 'reads', label: 'Leituras', color: '#0284C7', values: hourlyData.reads },
            { key: 'writes', label: 'Gravações', color: '#059669', values: hourlyData.writes },
            { key: 'deletes', label: 'Exclusões', color: '#E11D48', values: hourlyData.deletes },
          ]}
        />

        <InteractiveMetricsChart
          title="Consumo dos Últimos 15 Dias"
          subtitle="Histórico diário consolidado vs. faixa gratuita diária (50k leituras)"
          labels={daily15Data.labels}
          series={[
            { key: 'reads', label: 'Leituras', color: '#0284C7', values: daily15Data.reads },
            { key: 'writes', label: 'Gravações', color: '#059669', values: daily15Data.writes },
            { key: 'deletes', label: 'Exclusões', color: '#E11D48', values: daily15Data.deletes },
          ]}
          referenceLimit={{
            value: FIREBASE_MONITOR_METADATA.dailyLimits.reads,
            label: 'Faixa grátis diária (50k)',
            color: '#D97706',
          }}
        />
      </div>

      {/* Estimativa de Consumo, Horários de Pico & Simulador Spark vs Blaze */}
      <AdminFirebaseCostSimulator
        todayMetrics={snapshot?.todayMetrics || null}
        last15Days={snapshot?.last15Days || []}
      />

      {/* Painel Prático para Prevenção em Dia de Avaliação + Limiares */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 p-4 sm:p-5 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-color)] space-y-3 shadow-md">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm sm:text-base font-extrabold text-[var(--text-primary)] flex items-center gap-2">
              <span className="material-symbols-outlined text-purple-400 text-[20px]">analytics</span>
              <span>Consumo por Módulo do App Hoje &amp; Capacidade Gratuita</span>
            </h4>
            {snapshot && isOfficialSource && (
              <span className="text-[11px] font-mono font-bold text-[var(--text-secondary)]">
                Telemetria interna do cliente: {snapshot.appTelemetryTodayReads.toLocaleString('pt-BR')} leit.
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {featureBreakdown.length === 0 ? (
              <p className="text-xs font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-3 py-2.5 col-span-2">
                {!CLIENT_TELEMETRY_FIRESTORE_FLUSH_ENABLED
                  ? 'Modo Economia Ativo: gravações de telemetria por cliente desativadas (métricas 100% oficiais via Google Cloud Monitoring API v3 — 0 gravações extras no Firestore).'
                  : 'Telemetria por módulo ativa: os detalhamentos por funcionalidade aparecem conforme o uso no navegador.'}
              </p>
            ) : (
              featureBreakdown.map(([feat, total]) => (
                <div
                  key={feat}
                  className="px-3 py-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] flex items-center justify-between text-xs"
                >
                  <span className="font-semibold text-[var(--text-secondary)] truncate">
                    {FEATURE_LABELS[feat] || feat}
                  </span>
                  <span className="font-mono font-extrabold text-[var(--text-primary)] ml-2">
                    {total.toLocaleString('pt-BR')} ops
                  </span>
                </div>
              ))
            )}
          </div>
          <div className="p-3.5 rounded-xl bg-purple-500/10 border border-purple-500/35 text-xs text-purple-300 space-y-1">
            <p className="font-extrabold">
              Margem restante na faixa gratuita hoje: ~{estimatedRemainingFreeExams} avaliação(ões) completa(s) de 30 alunos (2h)
            </p>
            <p className="text-xs font-medium opacity-95">
              {isBlazePlan
                ? 'Como o projeto está no plano Blaze (Pay-as-you-go), provas simultâneas acima de 50k leituras/dia não sofrem bloqueio — o excedente é cobrado conforme a tabela nam5 do simulador acima.'
                : 'Abaixo de 50k leituras/dia não há custo. Fique atento ao alarme durante provas simultâneas.'}
            </p>
          </div>
        </div>

        <div className="p-4 sm:p-5 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-color)] space-y-3 shadow-md">
          <h4 className="text-sm sm:text-base font-extrabold text-[var(--text-primary)] flex items-center gap-2">
            <span className="material-symbols-outlined text-amber-400 text-[20px]">tune</span>
            <span>Configuração de Alarmes &amp; Atalhos</span>
          </h4>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div>
              <label className="text-xs font-bold text-[var(--text-secondary)] block mb-1">
                Alarme Atenção (%)
              </label>
              <input
                type="number"
                min={20}
                max={95}
                value={warningThresholdPct}
                onChange={(e) =>
                  setWarningThresholdPct(Math.max(20, Math.min(95, Number(e.target.value) || 65)))
                }
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] font-extrabold text-amber-300 text-sm"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-[var(--text-secondary)] block mb-1">
                Alarme Crítico (%)
              </label>
              <input
                type="number"
                min={30}
                max={100}
                value={criticalThresholdPct}
                onChange={(e) =>
                  setCriticalThresholdPct(Math.max(30, Math.min(100, Number(e.target.value) || 85)))
                }
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] font-extrabold text-rose-400 text-sm"
              />
            </div>
          </div>

          <div className="space-y-2 pt-1 text-xs">
            <a
              href={FIREBASE_MONITOR_METADATA.cloudOAuthConsentUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="block w-full px-3 py-2 rounded-xl bg-[var(--bg-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-color)] text-sky-400 font-bold text-center"
            >
              Verificar Tela OAuth Google (SENAI) ↗
            </a>
            <a
              href={FIREBASE_MONITOR_METADATA.consoleAuthUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="block w-full px-3 py-2 rounded-xl bg-[var(--bg-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-color)] text-purple-300 font-bold text-center"
            >
              Abrir Authentication Firebase ↗
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};
