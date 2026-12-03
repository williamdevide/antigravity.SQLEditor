import React, { useEffect, useMemo, useState } from 'react';
import { formatStudentDisplayName } from '../utils/studentNameFormatter';
import { computeStudentExamProgress } from '../utils/examProgress';
import type {
  ClassMemberItem,
  ClassPresenceItem,
  ExamAlertItem,
  SavedScriptItem,
  StudentLiveStateItem,
} from '../types';

interface ExamLiveProgressPanelProps {
  classId: string;
  examSessionId: string;
  examLabel: string;
  startedAt?: string | null;
  durationMinutes?: number | null;
  timeoutPolicy?: 'extra_time' | 'auto_close' | null;
  totalQuestions: number;
  approvedMembers: ClassMemberItem[];
  presences: ClassPresenceItem[];
  liveStates: StudentLiveStateItem[];
  submissions: SavedScriptItem[];
  alerts: ExamAlertItem[];
  onOpenMonitor: (student: { uid: string; name: string; email: string }) => void;
  onReopenForStudent: (student: { uid: string; name: string; email: string }) => Promise<void>;
  onToggleFreeze: (studentUid: string, shouldFreeze: boolean) => Promise<void>;
  onEditExamTiming?: () => void;
}

function formatSecondsCompact(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Painel ao vivo de andamento da avaliação em curso:
 * mostra quantos alunos estão fazendo a prova, quantas questões responderam,
 * quantas faltam, status de entrega/tempo extra e botão de reabertura individual.
 */
export const ExamLiveProgressPanel: React.FC<ExamLiveProgressPanelProps> = ({
  examSessionId,
  examLabel,
  startedAt,
  durationMinutes,
  timeoutPolicy = 'extra_time',
  totalQuestions,
  approvedMembers,
  presences,
  liveStates,
  submissions,
  alerts,
  onOpenMonitor,
  onReopenForStudent,
  onToggleFreeze,
  onEditExamTiming,
}) => {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [reopeningUid, setReopeningUid] = useState<string | null>(null);
  const [freezingUid, setFreezingUid] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<'all' | 'in_progress' | 'submitted' | 'not_started'>('all');

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const timerInfo = useMemo(() => {
    if (!startedAt || !durationMinutes || durationMinutes <= 0) {
      return { remainingSec: null as number | null, extraSec: 0 };
    }
    const startMs = new Date(startedAt).getTime();
    const elapsedSec = Math.floor((nowMs - startMs) / 1000);
    const diff = durationMinutes * 60 - elapsedSec;
    if (diff >= 0) {
      return { remainingSec: diff, extraSec: 0 };
    }
    return { remainingSec: 0, extraSec: Math.abs(diff) };
  }, [startedAt, durationMinutes, nowMs]);

  const studentRows = useMemo(() => {
    const presenceByUid = new Map(presences.map((p) => [p.uid, p]));
    const liveByUid = new Map(liveStates.map((l) => [l.studentUid, l]));
    const sessionSubs = submissions.filter(
      (s) => s.category === 'exam_submission' && !s.isTemporary && s.examSessionId === examSessionId
    );
    const latestSubByUid = new Map<string, SavedScriptItem>();
    for (const sub of sessionSubs) {
      const existing = latestSubByUid.get(sub.authorUid);
      if (
        !existing ||
        (sub.submittedAt || sub.createdAt).localeCompare(existing.submittedAt || existing.createdAt) > 0
      ) {
        latestSubByUid.set(sub.authorUid, sub);
      }
    }

    const alertsByUid = new Map<string, number>();
    for (const al of alerts) {
      if (al.examSessionId === examSessionId) {
        alertsByUid.set(al.studentUid, (alertsByUid.get(al.studentUid) || 0) + 1);
      }
    }

    return approvedMembers.map((member) => {
      const uid = member.studentUid;
      const name = formatStudentDisplayName(member.studentName, member.studentEmail);
      const presence = presenceByUid.get(uid);
      const live = liveByUid.get(uid);
      const latestSub = latestSubByUid.get(uid);
      const alertCount = alertsByUid.get(uid) || 0;

      const isReopened =
        live?.examSessionId === examSessionId &&
        live?.examStudentStatus === 'reopened' &&
        Boolean(live.examReopenedAt) &&
        (!latestSub || (live.examReopenedAt || '') > (latestSub.submittedAt || latestSub.createdAt));

      const hasDelivered = Boolean(latestSub) && !isReopened;
      const isOnline = Boolean(presence?.isOnline);
      const hasLiveActivity = Boolean(live && (live.activeTabContent || live.tabs?.length));

      let stateKey: 'submitted' | 'in_progress' | 'not_started' = 'not_started';
      if (hasDelivered) stateKey = 'submitted';
      else if (live || isOnline) stateKey = 'in_progress';

      // Questões respondidas: usa métrica sincronizada do cliente ou calcula sobre código vivo/entregue
      const effectiveTotal = Math.max(
        0,
        totalQuestions || live?.totalQuestions || 0
      );
      let answered = 0;
      if (hasDelivered && latestSub) {
        answered = computeStudentExamProgress(latestSub.content, effectiveTotal).answeredQuestions;
      } else if (typeof live?.answeredQuestions === 'number' && live.examSessionId === examSessionId) {
        answered = live.answeredQuestions;
      } else if (live?.activeTabContent) {
        answered = computeStudentExamProgress(live.activeTabContent, effectiveTotal).answeredQuestions;
      }

      const safeAnswered =
        effectiveTotal > 0 ? Math.min(effectiveTotal, Math.max(0, answered)) : Math.max(0, answered);
      const remaining =
        effectiveTotal > 0 ? Math.max(0, effectiveTotal - safeAnswered) : 0;
      const pct =
        effectiveTotal > 0
          ? Math.min(100, Math.round((safeAnswered / effectiveTotal) * 100))
          : hasDelivered
          ? 100
          : 0;

      return {
        uid,
        name,
        email: member.studentEmail,
        isOnline,
        hasLiveActivity,
        isFrozen: Boolean(live?.isFrozen),
        isReopened,
        hasDelivered,
        latestSub,
        stateKey,
        answered: safeAnswered,
        remaining,
        total: effectiveTotal,
        progressPct: pct,
        alertCount,
      };
    });
  }, [approvedMembers, presences, liveStates, submissions, alerts, examSessionId, totalQuestions]);

  const summary = useMemo(() => {
    const inProgress = studentRows.filter((r) => r.stateKey === 'in_progress').length;
    const delivered = studentRows.filter((r) => r.stateKey === 'submitted');
    const extraDelivered = delivered.filter((r) => r.latestSub?.submittedInExtraTime).length;
    const forcedDelivered = delivered.filter((r) => r.latestSub?.forcedSubmission).length;
    const notStarted = studentRows.filter((r) => r.stateKey === 'not_started').length;
    const avgAnswered =
      studentRows.length > 0
        ? studentRows.reduce((acc, r) => acc + r.answered, 0) / studentRows.length
        : 0;
    const refTotal = studentRows.find((r) => r.total > 0)?.total || totalQuestions || 0;
    const avgPct =
      refTotal > 0
        ? Math.min(100, Math.round((avgAnswered / refTotal) * 100))
        : 0;

    return {
      inProgress,
      deliveredCount: delivered.length,
      extraDelivered,
      forcedDelivered,
      notStarted,
      avgAnswered,
      refTotal,
      avgPct,
    };
  }, [studentRows, totalQuestions]);

  const filteredRows = useMemo(() => {
    if (filterStatus === 'all') return studentRows;
    return studentRows.filter((r) => r.stateKey === filterStatus);
  }, [studentRows, filterStatus]);

  return (
    <div className="p-4 rounded-2xl bg-purple-950/20 border border-purple-500/40 space-y-3">
      {/* Cabeçalho ao vivo + cronômetro */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-ping shrink-0" />
          <div className="min-w-0">
            <h4 className="text-xs font-bold text-[var(--text-primary)] truncate">
              Andamento ao Vivo • {examLabel}
            </h4>
            <p className="text-[10.5px] text-[var(--text-muted)]">
              Política ao zerar o tempo:{' '}
              <strong className="text-purple-300">
                {timeoutPolicy === 'auto_close'
                  ? 'Fechar automaticamente & forçar entrega'
                  : 'Continuar em Tempo Extra até encerramento manual'}
              </strong>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onEditExamTiming && (
            <button
              type="button"
              onClick={onEditExamTiming}
              className="px-2.5 py-1 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-[11px] font-bold cursor-pointer flex items-center gap-1"
              title="Alterar tempo limite ou comportamento ao fim do prazo sem afetar o restante da avaliação"
            >
              <span className="material-symbols-outlined text-[14px]">tune</span>
              <span>Ajustar Tempo / Prazo</span>
            </button>
          )}
          {timerInfo.remainingSec !== null && (
            <span
              className={`px-3 py-1 rounded-xl border text-xs font-mono font-bold flex items-center gap-1.5 ${
                timerInfo.extraSec > 0
                  ? 'bg-rose-500/20 border-rose-500/45 text-rose-300 animate-pulse'
                  : timerInfo.remainingSec < 300
                  ? 'bg-amber-500/20 border-amber-500/45 text-amber-300'
                  : 'bg-purple-500/15 border-purple-500/35 text-purple-200'
              }`}
            >
              <span className="material-symbols-outlined text-[15px]">timer</span>
              <span>
                {timerInfo.extraSec > 0
                  ? timeoutPolicy === 'auto_close'
                    ? 'Tempo Esgotado (Encerrando)'
                    : `TEMPO EXTRA +${formatSecondsCompact(timerInfo.extraSec)}`
                  : `Restam ${formatSecondsCompact(timerInfo.remainingSec)}`}
              </span>
            </span>
          )}
        </div>
      </div>

      {/* Cards de resumo ao vivo */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <div className="p-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-color)]">
          <span className="text-[10px] font-bold uppercase text-[var(--text-muted)]">Fazendo Prova</span>
          <div className="text-lg font-black text-sky-400">{summary.inProgress}</div>
        </div>
        <div className="p-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-color)]">
          <span className="text-[10px] font-bold uppercase text-[var(--text-muted)]">Entregaram</span>
          <div className="text-lg font-black text-emerald-400">
            {summary.deliveredCount}
            {(summary.extraDelivered > 0 || summary.forcedDelivered > 0) && (
              <span className="ml-1.5 text-[10px] font-semibold text-amber-300">
                ({summary.extraDelivered} extra • {summary.forcedDelivered} forç.)
              </span>
            )}
          </div>
        </div>
        <div className="p-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-color)]">
          <span className="text-[10px] font-bold uppercase text-[var(--text-muted)]">Sem Acesso</span>
          <div className="text-lg font-black text-[var(--text-secondary)]">{summary.notStarted}</div>
        </div>
        <div className="p-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-color)]">
          <span className="text-[10px] font-bold uppercase text-[var(--text-muted)]">Progresso Médio</span>
          <div className="text-lg font-black text-purple-300">
            {summary.refTotal > 0
              ? `${summary.avgAnswered.toFixed(1)}/${summary.refTotal} (${summary.avgPct}%)`
              : `${summary.avgAnswered.toFixed(1)} cmds`}
          </div>
        </div>
      </div>

      {/* Filtro rápido */}
      <div className="flex flex-wrap items-center gap-1.5">
        {[
          { key: 'all' as const, label: `Todos (${studentRows.length})` },
          { key: 'in_progress' as const, label: `Fazendo (${summary.inProgress})` },
          { key: 'submitted' as const, label: `Entregues (${summary.deliveredCount})` },
          { key: 'not_started' as const, label: `Sem acesso (${summary.notStarted})` },
        ].map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilterStatus(f.key)}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
              filterStatus === f.key
                ? 'bg-purple-600 text-white shadow'
                : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* Lista de Progresso por Aluno */}
      <div className="overflow-x-auto rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] max-h-80 overflow-y-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-[var(--bg-primary)] text-[var(--text-secondary)] uppercase text-[10px] font-bold border-b border-[var(--border-color)] sticky top-0 z-10">
            <tr>
              <th className="px-3 py-2">Aluno</th>
              <th className="px-3 py-2">Situação</th>
              <th className="px-3 py-2">Questões (Resp. / Faltam)</th>
              <th className="px-3 py-2 text-center">Alertas</th>
              <th className="px-3 py-2 text-right">Ações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-color)]">
            {filteredRows.map((row) => (
              <tr key={row.uid} className="hover:bg-[var(--bg-hover)]">
                <td className="px-3 py-2">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        row.isOnline ? 'bg-emerald-400' : 'bg-zinc-500'
                      }`}
                    />
                    <span className="font-semibold text-[var(--text-primary)] truncate max-w-[180px]">
                      {row.name}
                    </span>
                  </div>
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {row.hasDelivered ? (
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/35 text-[10px] font-bold">
                        Entregue
                      </span>
                      {row.latestSub?.submittedInExtraTime && (
                        <span className="px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/35 text-[9.5px] font-bold">
                          Tempo Extra +{row.latestSub.extraTimeMinutes || 1}m
                        </span>
                      )}
                      {row.latestSub?.forcedSubmission && (
                        <span className="px-1.5 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/35 text-[9.5px] font-bold">
                          Forçada
                        </span>
                      )}
                    </div>
                  ) : row.isReopened ? (
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/35 text-[10px] font-bold">
                      Reaberta
                    </span>
                  ) : row.stateKey === 'in_progress' ? (
                    <span className="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/35 text-[10px] font-bold">
                      Fazendo Prova
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-zinc-500/15 text-[var(--text-muted)] text-[10px] font-bold">
                      Não acessou
                    </span>
                  )}
                </td>
                <td className="px-3 py-2 min-w-[170px]">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10.5px] font-mono">
                      <span className="text-[var(--text-primary)] font-bold">
                        {row.total > 0
                          ? `${row.answered} resp. • faltam ${row.remaining} (de ${row.total})`
                          : `${row.answered} comando(s)`}
                      </span>
                      {row.total > 0 && (
                        <span className="text-[var(--accent-yellow)] font-bold">{row.progressPct}%</span>
                      )}
                    </div>
                    {row.total > 0 && (
                      <div className="w-full h-1.5 rounded-full bg-[var(--bg-primary)] overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 ${
                            row.hasDelivered
                              ? 'bg-emerald-500'
                              : row.progressPct >= 50
                              ? 'bg-sky-500'
                              : 'bg-amber-400'
                          }`}
                          style={{ width: `${row.progressPct}%` }}
                        />
                      </div>
                    )}
                  </div>
                </td>
                <td className="px-3 py-2 text-center font-mono">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      row.alertCount > 0
                        ? 'bg-rose-500/15 text-rose-400 border border-rose-500/35'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {row.alertCount}
                  </span>
                </td>
                <td className="px-3 py-2 text-right whitespace-nowrap">
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        onOpenMonitor({ uid: row.uid, name: row.name, email: row.email })
                      }
                      className="px-2 py-1 rounded-lg bg-[#0288D1]/15 hover:bg-[#0288D1] text-[#29B6F6] hover:text-white border border-[#0288D1]/35 text-[10.5px] font-bold cursor-pointer"
                    >
                      Ver Tela
                    </button>
                    {row.hasDelivered && (
                      <button
                        type="button"
                        disabled={reopeningUid === row.uid}
                        onClick={async () => {
                          setReopeningUid(row.uid);
                          try {
                            await onReopenForStudent({
                              uid: row.uid,
                              name: row.name,
                              email: row.email,
                            });
                          } finally {
                            setReopeningUid(null);
                          }
                        }}
                        className="px-2 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500 text-amber-300 hover:text-black border border-amber-500/40 text-[10.5px] font-bold cursor-pointer disabled:opacity-50"
                      >
                        {reopeningUid === row.uid ? 'Reabrindo...' : 'Reabrir Prova'}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={freezingUid === row.uid}
                      onClick={async () => {
                        setFreezingUid(row.uid);
                        try {
                          await onToggleFreeze(row.uid, !row.isFrozen);
                        } finally {
                          setFreezingUid(null);
                        }
                      }}
                      className={`px-2 py-1 rounded-lg border text-[10.5px] font-bold cursor-pointer ${
                        row.isFrozen
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                          : 'bg-rose-500/15 border-rose-500/35 text-rose-400'
                      }`}
                    >
                      {row.isFrozen ? 'Desbloquear' : 'Congelar'}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
