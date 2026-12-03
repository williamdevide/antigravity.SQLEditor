import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FIREBASE_MONITOR_METADATA,
  fetchAdminMonitoringSnapshot,
  type AdminMonitoringSnapshot,
} from '../services/firestoreTelemetryService';
import {
  evaluateMonitoringAlarms,
  playAdminAlarmTone,
} from '../utils/adminAlarmAudio';
import { AdminFirebaseCostSimulator } from './AdminFirebaseCostSimulator';

interface LineSeriesSpec {
  key: 'reads' | 'writes' | 'deletes';
  label: string;
  color: string;
  values: number[];
}

interface ResponsiveSvgLineChartProps {
  title: string;
  subtitle: string;
  labels: string[];
  series: LineSeriesSpec[];
  referenceLimit?: { value: number; label: string; color: string } | null;
}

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

const ResponsiveSvgLineChart: React.FC<ResponsiveSvgLineChartProps> = ({
  title,
  subtitle,
  labels,
  series,
  referenceLimit,
}) => {
  const [visibleSeries, setVisibleSeries] = useState<Record<string, boolean>>({
    reads: true,
    writes: true,
    deletes: true,
  });
  const [selectedIndex, setSelectedIndex] = useState<number>(Math.max(0, labels.length - 1));

  useEffect(() => {
    setSelectedIndex(Math.max(0, labels.length - 1));
  }, [labels.length]);

  const width = 680;
  const height = 220;
  const padL = 44;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const activeSeries = series.filter((s) => visibleSeries[s.key] !== false);
  const rawMax = Math.max(
    10,
    ...activeSeries.flatMap((s) => s.values),
    referenceLimit?.value ? Math.min(referenceLimit.value * 0.2, 0) : 0
  );
  const maxY = Math.ceil(rawMax * 1.15);

  const getX = (idx: number) =>
    labels.length <= 1 ? padL + plotW / 2 : padL + (idx / (labels.length - 1)) * plotW;
  const getY = (val: number) =>
    padT + plotH - (Math.min(maxY, Math.max(0, val)) / Math.max(1, maxY)) * plotH;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(maxY * f));
  const safeSelectedIdx = Math.min(Math.max(0, selectedIndex), Math.max(0, labels.length - 1));

  return (
    <div className="p-3.5 sm:p-5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-color)] space-y-3 shadow-lg">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h4 className="text-xs sm:text-sm font-bold text-[var(--text-primary)]">{title}</h4>
          <p className="text-[11px] text-[var(--text-muted)]">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {series.map((s) => {
            const on = visibleSeries[s.key] !== false;
            return (
              <button
                key={s.key}
                type="button"
                onClick={() =>
                  setVisibleSeries((prev) => ({ ...prev, [s.key]: !(prev[s.key] !== false) }))
                }
                className={`px-2.5 py-1 rounded-lg border text-[10.5px] font-bold flex items-center gap-1.5 cursor-pointer transition-opacity ${
                  on
                    ? 'bg-[var(--bg-primary)] border-[var(--border-color)] text-[var(--text-primary)]'
                    : 'bg-[var(--bg-primary)]/40 border-[var(--border-color)] text-[var(--text-muted)] opacity-50'
                }`}
              >
                <span
                  className="w-2.5 h-2.5 rounded-full inline-block"
                  style={{ backgroundColor: s.color }}
                />
                <span>{s.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full min-w-[300px] h-auto select-none"
          role="img"
          aria-label={title}
        >
          {/* Grade horizontal */}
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
                  strokeOpacity={0.1}
                  strokeDasharray="3 3"
                />
                <text
                  x={padL - 6}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="9"
                  fill="currentColor"
                  opacity={0.55}
                >
                  {tick >= 1000 ? `${(tick / 1000).toFixed(1)}k` : tick}
                </text>
              </g>
            );
          })}

          {/* Linha de referência do limite do plano (se visível na escala) */}
          {referenceLimit && referenceLimit.value <= maxY && (
            <g>
              <line
                x1={padL}
                y1={getY(referenceLimit.value)}
                x2={width - padR}
                y2={getY(referenceLimit.value)}
                stroke={referenceLimit.color}
                strokeWidth={1.5}
                strokeDasharray="5 4"
              />
              <text
                x={width - padR}
                y={Math.max(12, getY(referenceLimit.value) - 4)}
                textAnchor="end"
                fontSize="9"
                fontWeight="bold"
                fill={referenceLimit.color}
              >
                {referenceLimit.label}
              </text>
            </g>
          )}

          {/* Marcador vertical do ponto selecionado */}
          {labels.length > 0 && (
            <line
              x1={getX(safeSelectedIdx)}
              y1={padT}
              x2={getX(safeSelectedIdx)}
              y2={padT + plotH}
              stroke="#a855f7"
              strokeWidth={1}
              strokeOpacity={0.45}
            />
          )}

          {/* Séries em linha */}
          {activeSeries.map((s) => {
            const points = s.values
              .map((v, i) => `${getX(i).toFixed(1)},${getY(v).toFixed(1)}`)
              .join(' ');
            return (
              <g key={s.key}>
                <polyline
                  fill="none"
                  stroke={s.color}
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={points}
                />
                {s.values.map((v, i) => (
                  <circle
                    key={i}
                    cx={getX(i)}
                    cy={getY(v)}
                    r={i === safeSelectedIdx ? 4.2 : 2.3}
                    fill={s.color}
                    className="cursor-pointer"
                    onMouseEnter={() => setSelectedIndex(i)}
                    onClick={() => setSelectedIndex(i)}
                  />
                ))}
              </g>
            );
          })}

          {/* Rótulos do eixo X + hit targets largos para toque no celular */}
          {labels.map((lbl, idx) => {
            const step = labels.length > 16 ? 3 : labels.length > 10 ? 2 : 1;
            const showLabel = idx % step === 0 || idx === labels.length - 1;
            const slotW = plotW / Math.max(1, labels.length);
            return (
              <g key={idx}>
                <rect
                  x={getX(idx) - slotW / 2}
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
                    x={getX(idx)}
                    y={height - 8}
                    textAnchor="middle"
                    fontSize="9"
                    fill="currentColor"
                    opacity={idx === safeSelectedIdx ? 0.95 : 0.55}
                    fontWeight={idx === safeSelectedIdx ? 'bold' : 'normal'}
                  >
                    {lbl}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      {/* Resumo do ponto tocado / selecionado (Mobile & Desktop friendly) */}
      {labels.length > 0 && (
        <div className="px-3 py-2 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="font-bold text-purple-300">
            Período selecionado: {labels[safeSelectedIdx]}
          </span>
          <div className="flex flex-wrap items-center gap-3 font-mono">
            {series.map((s) => (
              <span key={s.key} style={{ color: s.color }} className="font-bold">
                {s.label}: {(s.values[safeSelectedIdx] ?? 0).toLocaleString('pt-BR')}
              </span>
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
      refreshMonitoring();
    }, 60_000);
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

  // Estimativa conservadora após otimizações P0/P1: ~4.500 reads por prova (30 alunos x 2h)
  const remainingReads = Math.max(0, FIREBASE_MONITOR_METADATA.dailyLimits.reads - todayReads);
  const estimatedRemainingExams = Math.floor(remainingReads / 4500);

  const healthStatus = snapshot?.health.status || 'online';

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Banner de Alarmes Visuais e Sonoros */}
      <div
        className={`p-3.5 sm:p-4 rounded-2xl border flex flex-col lg:flex-row lg:items-center justify-between gap-3 transition-colors ${
          alarmEvaluation.level === 'critical'
            ? 'bg-rose-500/15 border-rose-500/60 text-rose-200 animate-pulse'
            : alarmEvaluation.level === 'warning'
            ? 'bg-amber-500/15 border-amber-500/50 text-amber-200'
            : 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
        }`}
      >
        <div className="flex items-start gap-3">
          <span
            className={`material-symbols-outlined text-[24px] shrink-0 mt-0.5 ${
              alarmEvaluation.level === 'critical'
                ? 'text-rose-400'
                : alarmEvaluation.level === 'warning'
                ? 'text-amber-400'
                : 'text-emerald-400'
            }`}
          >
            {alarmEvaluation.level === 'critical'
              ? 'notifications_active'
              : alarmEvaluation.level === 'warning'
              ? 'warning'
              : 'verified'}
          </span>
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs sm:text-sm font-black uppercase tracking-wide">
                {alarmEvaluation.level === 'critical'
                  ? 'ALARME CRÍTICO DE COTA / BANCO'
                  : alarmEvaluation.level === 'warning'
                  ? 'ATENÇÃO: CONSUMO ELEVADO NO FIREBASE'
                  : 'SISTEMA ESTÁVEL • CONSUMO SOB CONTROLE'}
              </span>
              {snapshot && (
                <span className="text-[10.5px] font-mono px-2 py-0.5 rounded-full bg-black/25">
                  Taxa atual: {snapshot.recentOpsPerMin.readsPerMin} leituras/min
                </span>
              )}
            </div>
            {alarmEvaluation.reasons.length > 0 ? (
              <ul className="text-[11px] list-disc list-inside space-y-0.5">
                {alarmEvaluation.reasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            ) : (
              <p className="text-[11px] opacity-85">
                Nenhum limiar excedido (Atenção ≥ {warningThresholdPct}% • Crítico ≥ {criticalThresholdPct}%).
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
                ? 'bg-[var(--bg-surface)] border-[var(--border-color)] text-[var(--text-primary)]'
                : 'bg-zinc-800 border-zinc-600 text-zinc-300'
            }`}
          >
            <span className="material-symbols-outlined text-[15px]">
              {soundEnabled ? 'volume_up' : 'volume_off'}
            </span>
            <span>{soundEnabled ? 'Som Ativo' : 'Silenciado'}</span>
          </button>

          <button
            type="button"
            onClick={() => playAdminAlarmTone('warning')}
            className="px-2.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-black text-xs font-bold cursor-pointer"
          >
            Testar Atenção
          </button>
          <button
            type="button"
            onClick={() => playAdminAlarmTone('critical')}
            className="px-2.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer"
          >
            Testar Crítico
          </button>
        </div>
      </div>

      {/* Cabeçalho de Infraestrutura: Nome, Servidor, Status, Plano & Reset */}
      <div className="p-4 sm:p-5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-color)] shadow-lg space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-[var(--border-color)] pb-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-black uppercase tracking-wider text-purple-300">
                Infraestrutura Firebase &amp; Cloud Firestore
              </span>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-black border ${
                  healthStatus === 'online'
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                    : healthStatus === 'degraded'
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                    : 'bg-rose-500/15 border-rose-500/40 text-rose-400'
                }`}
              >
                {healthStatus === 'online'
                  ? `● ONLINE (${snapshot?.health.latencyMs ?? '--'} ms)`
                  : healthStatus === 'degraded'
                  ? `◐ LENTIDÃO (${snapshot?.health.latencyMs ?? '--'} ms)`
                  : '✕ OFFLINE'}
              </span>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Projeto: <strong className="text-[var(--text-primary)]">{FIREBASE_MONITOR_METADATA.projectId}</strong> • Banco:{' '}
              <strong className="text-[var(--text-primary)]">{FIREBASE_MONITOR_METADATA.databaseName}</strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)] cursor-pointer px-2.5 py-1.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
                className="accent-purple-500"
              />
              <span>Auto 60s</span>
            </label>

            <button
              type="button"
              disabled={isLoading}
              onClick={refreshMonitoring}
              className="px-3 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
            >
              <span className={`material-symbols-outlined text-[15px] ${isLoading ? 'animate-spin' : ''}`}>
                refresh
              </span>
              <span>{isLoading ? 'Atualizando...' : 'Atualizar Agora'}</span>
            </button>

            <a
              href={FIREBASE_MONITOR_METADATA.consoleUsageUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 rounded-xl bg-[var(--bg-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-color)] text-xs font-bold text-sky-300 flex items-center gap-1.5"
            >
              <span className="material-symbols-outlined text-[15px]">open_in_new</span>
              <span>Console Firebase</span>
            </a>
          </div>
        </div>

        {/* Grade de Metadados do Banco & Plano */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
          <div className="p-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[10px] uppercase font-bold text-[var(--text-muted)]">Servidor / Região</div>
            <div className="font-bold text-[var(--text-primary)] mt-0.5 truncate">{FIREBASE_MONITOR_METADATA.serverRegion}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[10px] uppercase font-bold text-[var(--text-muted)]">Tipo do Banco</div>
            <div className="font-bold text-[var(--text-primary)] mt-0.5 truncate">{FIREBASE_MONITOR_METADATA.databaseType}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[10px] uppercase font-bold text-[var(--text-muted)]">Plano Atual</div>
            <div className="font-bold text-amber-300 mt-0.5">{FIREBASE_MONITOR_METADATA.planName}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[10px] uppercase font-bold text-[var(--text-muted)]">Limites Diários</div>
            <div className="font-bold text-[var(--text-primary)] mt-0.5">50k R • 20k W • 20k D</div>
          </div>
          <div className="p-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[10px] uppercase font-bold text-[var(--text-muted)]">Reset da Cota</div>
            <div className="font-bold text-[var(--text-primary)] mt-0.5">05:00 BRT (00:00 PT)</div>
          </div>
          <div className="p-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[10px] uppercase font-bold text-[var(--text-muted)]">Provas Ativas Agora</div>
            <div className="font-bold text-purple-300 mt-0.5">
              {snapshot?.activeExamClasses.length || 0} turma(s)
            </div>
          </div>
        </div>
      </div>

      {/* 4 Cards Principais do Dia (Mobile-First: 1 col -> 2 cols -> 4 cols) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {/* Card 1: Leituras */}
        <div className="p-4 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-color)] shadow-lg space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[var(--text-secondary)]">Leituras Hoje</span>
            <span className="material-symbols-outlined text-sky-400 text-[20px]">visibility</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-black text-[var(--text-primary)]">
              {todayReads.toLocaleString('pt-BR')}
            </span>
            <span className="text-xs font-mono text-[var(--text-muted)]">
              / {FIREBASE_MONITOR_METADATA.dailyLimits.reads.toLocaleString('pt-BR')}
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-[var(--bg-primary)] overflow-hidden">
            <div
              className={`h-full transition-all ${
                readsPct >= criticalThresholdPct
                  ? 'bg-rose-500'
                  : readsPct >= warningThresholdPct
                  ? 'bg-amber-400'
                  : 'bg-sky-500'
              }`}
              style={{ width: `${Math.min(100, Math.max(2, readsPct))}%` }}
            />
          </div>
          <p className="text-[10.5px] font-mono text-[var(--text-muted)]">
            {readsPct.toFixed(1)}% da cota diária
          </p>
        </div>

        {/* Card 2: Gravações */}
        <div className="p-4 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-color)] shadow-lg space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[var(--text-secondary)]">Gravações Hoje</span>
            <span className="material-symbols-outlined text-emerald-400 text-[20px]">edit_document</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-black text-[var(--text-primary)]">
              {todayWrites.toLocaleString('pt-BR')}
            </span>
            <span className="text-xs font-mono text-[var(--text-muted)]">
              / {FIREBASE_MONITOR_METADATA.dailyLimits.writes.toLocaleString('pt-BR')}
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-[var(--bg-primary)] overflow-hidden">
            <div
              className={`h-full transition-all ${
                writesPct >= criticalThresholdPct
                  ? 'bg-rose-500'
                  : writesPct >= warningThresholdPct
                  ? 'bg-amber-400'
                  : 'bg-emerald-500'
              }`}
              style={{ width: `${Math.min(100, Math.max(2, writesPct))}%` }}
            />
          </div>
          <p className="text-[10.5px] font-mono text-[var(--text-muted)]">
            {writesPct.toFixed(1)}% da cota diária
          </p>
        </div>

        {/* Card 3: Exclusões */}
        <div className="p-4 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-color)] shadow-lg space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[var(--text-secondary)]">Exclusões Hoje</span>
            <span className="material-symbols-outlined text-rose-400 text-[20px]">delete_forever</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-black text-[var(--text-primary)]">
              {todayDeletes.toLocaleString('pt-BR')}
            </span>
            <span className="text-xs font-mono text-[var(--text-muted)]">
              / {FIREBASE_MONITOR_METADATA.dailyLimits.deletes.toLocaleString('pt-BR')}
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-[var(--bg-primary)] overflow-hidden">
            <div
              className={`h-full transition-all ${
                deletesPct >= criticalThresholdPct
                  ? 'bg-rose-500'
                  : deletesPct >= warningThresholdPct
                  ? 'bg-amber-400'
                  : 'bg-purple-500'
              }`}
              style={{ width: `${Math.min(100, Math.max(2, deletesPct))}%` }}
            />
          </div>
          <p className="text-[10.5px] font-mono text-[var(--text-muted)]">
            {deletesPct.toFixed(1)}% da cota diária
          </p>
        </div>

        {/* Card 4: Alunos Conectados / Total */}
        <div className="p-4 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-color)] shadow-lg space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[var(--text-secondary)]">Alunos Conectados</span>
            <span className="material-symbols-outlined text-amber-400 text-[20px]">groups</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-black text-[var(--text-primary)]">
              {snapshot?.onlineStudentsCount ?? 0}
            </span>
            <span className="text-xs font-mono text-[var(--text-muted)]">
              / {snapshot?.totalStudents ?? 0} alunos
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-[var(--bg-primary)] overflow-hidden">
            <div
              className="h-full bg-amber-400 transition-all"
              style={{
                width: `${
                  snapshot && snapshot.totalStudents > 0
                    ? Math.min(100, Math.round((snapshot.onlineStudentsCount / snapshot.totalStudents) * 100))
                    : 0
                }%`,
              }}
            />
          </div>
          <p className="text-[10.5px] font-mono text-[var(--text-muted)]">
            {snapshot?.onlineUsersCount ?? 0} usuário(s) online no total (de {snapshot?.totalRegisteredUsers ?? 0})
          </p>
        </div>
      </div>

      {/* Gráficos de Linha: Diário por Hora (24h) e Últimos 15 Dias */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <ResponsiveSvgLineChart
          title="Consumo Diário por Hora (00h às 23h)"
          subtitle="Operações registradas ao longo do dia atual (clique ou toque nos pontos)"
          labels={hourlyData.labels}
          series={[
            { key: 'reads', label: 'Leituras', color: '#38bdf8', values: hourlyData.reads },
            { key: 'writes', label: 'Gravações', color: '#10b981', values: hourlyData.writes },
            { key: 'deletes', label: 'Exclusões', color: '#f43f5e', values: hourlyData.deletes },
          ]}
        />

        <ResponsiveSvgLineChart
          title="Consumo dos Últimos 15 Dias"
          subtitle="Histórico diário consolidado vs. limites do Plano Spark Gratuito"
          labels={daily15Data.labels}
          series={[
            { key: 'reads', label: 'Leituras', color: '#38bdf8', values: daily15Data.reads },
            { key: 'writes', label: 'Gravações', color: '#10b981', values: daily15Data.writes },
            { key: 'deletes', label: 'Exclusões', color: '#f43f5e', values: daily15Data.deletes },
          ]}
          referenceLimit={{
            value: FIREBASE_MONITOR_METADATA.dailyLimits.reads,
            label: 'Limite Spark (50k leituras/dia)',
            color: '#f59e0b',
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
        <div className="lg:col-span-2 p-4 sm:p-5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-color)] space-y-3 shadow-lg">
          <h4 className="text-xs sm:text-sm font-bold text-[var(--text-primary)] flex items-center gap-2">
            <span className="material-symbols-outlined text-purple-400 text-[18px]">analytics</span>
            <span>Consumo por Módulo Hoje &amp; Capacidade para Avaliações</span>
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {featureBreakdown.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)] col-span-2">
                Telemetria ativa: as próximas operações de leitura/gravação aparecerão discriminadas aqui.
              </p>
            ) : (
              featureBreakdown.map(([feat, total]) => (
                <div
                  key={feat}
                  className="px-3 py-2 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] flex items-center justify-between text-xs"
                >
                  <span className="text-[var(--text-secondary)] truncate">
                    {FEATURE_LABELS[feat] || feat}
                  </span>
                  <span className="font-mono font-bold text-[var(--text-primary)] ml-2">
                    {total.toLocaleString('pt-BR')} ops
                  </span>
                </div>
              ))
            )}
          </div>
          <div className="p-3 rounded-xl bg-purple-500/10 border border-purple-500/30 text-xs text-purple-200 space-y-1">
            <p className="font-bold">
              Capacidade estimada restante hoje (Plano Spark): ~{estimatedRemainingExams} avaliação(ões) completa(s) de 30 alunos (2h)
            </p>
            <p className="text-[11px] opacity-85">
              Com o loop infinito de Modo Avaliação corrigido e os branches de dono priorizados nas regras do Firestore, o consumo cai de centenas de milhares de leituras para poucos milhares por prova.
            </p>
          </div>
        </div>

        <div className="p-4 sm:p-5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-color)] space-y-3 shadow-lg">
          <h4 className="text-xs sm:text-sm font-bold text-[var(--text-primary)] flex items-center gap-2">
            <span className="material-symbols-outlined text-amber-400 text-[18px]">tune</span>
            <span>Configuração de Alarmes &amp; Atalhos</span>
          </h4>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div>
              <label className="text-[10.5px] font-semibold text-[var(--text-secondary)] block mb-1">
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
                className="w-full px-2.5 py-1.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] font-bold text-amber-300"
              />
            </div>
            <div>
              <label className="text-[10.5px] font-semibold text-[var(--text-secondary)] block mb-1">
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
                className="w-full px-2.5 py-1.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] font-bold text-rose-400"
              />
            </div>
          </div>

          <div className="space-y-1.5 pt-1 text-[11px]">
            <a
              href={FIREBASE_MONITOR_METADATA.cloudOAuthConsentUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="block w-full px-3 py-2 rounded-xl bg-[var(--bg-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-color)] text-sky-300 font-semibold text-center"
            >
              Verificar Tela OAuth Google (SENAI) ↗
            </a>
            <a
              href={FIREBASE_MONITOR_METADATA.consoleAuthUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="block w-full px-3 py-2 rounded-xl bg-[var(--bg-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-color)] text-purple-300 font-semibold text-center"
            >
              Abrir Authentication Firebase ↗
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};
