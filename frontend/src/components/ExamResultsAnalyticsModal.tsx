import { useMemo, useState, useEffect } from 'react';
import {
  loadPersistedNavigationState,
  savePersistedNavigationState,
} from '../utils/navigationPersistence';
import {
  computeClassAcrossExamsAnalytics,
  computeExamAnalytics,
  filterFailedOrMissingRows,
  getGradeBadgeClasses,
  getGradeColorTier,
  sortStudentResultRows,
  type ExamProcessForAnalytics,
  type StudentSortMode,
} from '../utils/examAnalytics';
import { EXAM_AUDIT_ACTION_LABELS } from '../services/examAuditService';
import type {
  ClassMemberItem,
  ExamAuditLogItem,
  SavedScriptItem,
} from '../types';

interface ExamResultsAnalyticsModalProps {
  examProcess: ExamProcessForAnalytics;
  allExamProcesses: ExamProcessForAnalytics[];
  approvedMembers: ClassMemberItem[];
  examLogs: ExamAuditLogItem[];
  className: string;
  onClose: () => void;
  onOpenSubmission: (submission: SavedScriptItem) => void;
  onPublishAllGrades?: (submissionIds: string[]) => Promise<void>;
  onOpenPlagiarism?: () => void;
}

/**
 * Modal completo de Resultados Consolidados, Gráficos de Rendimento (Aluno, Turma e Questão),
 * Exportação em PDF vetorial e Auditoria de Operações da Avaliação.
 */
export const ExamResultsAnalyticsModal: React.FC<ExamResultsAnalyticsModalProps> = ({
  examProcess,
  allExamProcesses,
  approvedMembers,
  examLogs,
  className,
  onClose,
  onOpenSubmission,
  onPublishAllGrades,
  onOpenPlagiarism,
}) => {
  const [activeTab, setActiveTab] = useState<'table' | 'charts' | 'logs'>(() => {
    const saved = loadPersistedNavigationState().teacher?.analyticsTab;
    return saved === 'charts' || saved === 'logs' ? saved : 'table';
  });
  const [tableFilter, setTableFilter] = useState<'all' | 'failed'>(() => {
    const saved = loadPersistedNavigationState().teacher?.analyticsTableFilter;
    return saved === 'failed' ? 'failed' : 'all';
  });
  const [studentSortMode, setStudentSortMode] = useState<StudentSortMode>(() => {
    const saved = loadPersistedNavigationState().teacher?.analyticsSortMode;
    return saved === 'ranking' ? 'ranking' : 'alpha';
  });
  const [isPublishingAll, setIsPublishingAll] = useState(false);

  useEffect(() => {
    savePersistedNavigationState({
      teacher: {
        analyticsTab: activeTab,
        analyticsTableFilter: tableFilter,
        analyticsSortMode: studentSortMode,
      },
    });
  }, [activeTab, tableFilter, studentSortMode]);

  const analytics = useMemo(
    () => computeExamAnalytics(examProcess, approvedMembers),
    [examProcess, approvedMembers]
  );

  const sortedAllRows = useMemo(
    () => sortStudentResultRows(analytics.rows, studentSortMode),
    [analytics.rows, studentSortMode]
  );

  const examMaxScore = examProcess.maxScore > 0 ? examProcess.maxScore : 100;
  const recoveryThreshold = Math.round(examMaxScore * 0.5 * 10) / 10;
  const isScale100 = Math.abs(examMaxScore - 100) < 0.01;

  const failedOrMissingRows = useMemo(
    () => filterFailedOrMissingRows(sortedAllRows, recoveryThreshold),
    [sortedAllRows, recoveryThreshold]
  );

  const displayedTableRows = useMemo(
    () => (tableFilter === 'failed' ? failedOrMissingRows : sortedAllRows),
    [tableFilter, failedOrMissingRows, sortedAllRows]
  );

  const acrossExams = useMemo(
    () => computeClassAcrossExamsAnalytics(allExamProcesses, approvedMembers),
    [allExamProcesses, approvedMembers]
  );

  const filteredLogs = useMemo(() => {
    const own = examLogs.filter((l) => l.examSessionId === examProcess.id);
    return own.length > 0 ? own : examLogs;
  }, [examLogs, examProcess.id]);

  const draftSubmissionIds = useMemo(
    () =>
      analytics.rows
        .filter((r) => r.graded && !r.gradePublished && r.submissionId)
        .map((r) => r.submissionId as string),
    [analytics.rows]
  );

  const escapeHtml = (str: string) =>
    (str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const handleExportPdf = (mode: 'all' | 'failed' = 'all') => {
    const isFailedOnly = mode === 'failed';
    const targetRows = isFailedOnly ? failedOrMissingRows : sortedAllRows;

    if (isFailedOnly && targetRows.length === 0) {
      alert(`Nenhum aluno ficou abaixo de ${recoveryThreshold} pontos ou sem entrega nesta avaliação.`);
      return;
    }

    const printWin = window.open('', '_blank', 'width=1200,height=850');
    if (!printWin) {
      alert('Permita pop-ups no navegador para gerar e imprimir o relatório em PDF.');
      return;
    }

    const gradedBelow50Count = targetRows.filter(
      (r) => r.delivered && r.graded && r.totalScore !== null && r.totalScore < recoveryThreshold
    ).length;
    const missingCount = targetRows.filter((r) => !r.delivered).length;

    const qHeadersHtml = analytics.questionHeaders
      .map((q) => `<th>${escapeHtml(q.label)}<br/><small>(máx ${q.maxPoints})</small></th>`)
      .join('');

    const rowsHtml = targetRows
      .map((r, idx) => {
        const qCells = r.questionScores
          .map((qs) => {
            if (qs.status === 'pending' || qs.earned === null) {
              return `<td style="color:#64748b;text-align:center;">—</td>`;
            }
            const color =
              qs.status === 'correct'
                ? '#059669'
                : qs.status === 'partial'
                ? '#d97706'
                : '#dc2626';
            return `<td style="color:${color};font-weight:700;text-align:center;">${qs.earned.toFixed(1)}</td>`;
          })
          .join('');

        const pctScore =
          r.totalScore === null ? 0 : (r.totalScore / examMaxScore) * 100;
        const totalColor =
          r.totalScore === null
            ? '#d97706'
            : pctScore >= 70
            ? '#059669'
            : pctScore >= 50
            ? '#d97706'
            : '#dc2626';

        const totalHtml = !r.delivered
          ? '<span style="color:#94a3b8;">Não entregou</span>'
          : !r.graded || r.totalScore === null
          ? '<span style="color:#d97706;font-weight:700;">Em correção</span>'
          : `<strong style="color:${totalColor};">${r.totalScore.toFixed(1)} / ${examMaxScore}</strong>`;

        const statusLabel = !r.delivered
          ? 'Sem entrega'
          : !r.graded
          ? 'Em correção'
          : r.gradePublished
          ? 'Publicada'
          : 'Rascunho';

        return `
          <tr>
            <td style="text-align:center;color:#64748b;">${idx + 1}</td>
            <td><strong>${escapeHtml(r.studentName)}</strong><br/><small style="color:#64748b;">${escapeHtml(r.studentEmail)}</small></td>
            <td style="text-align:center;white-space:nowrap;">${totalHtml}</td>
            ${qCells}
            <td style="text-align:center;white-space:nowrap;">${statusLabel}</td>
          </tr>
        `;
      })
      .join('');

    const questionChartBars = analytics.questionStats
      .map(
        (qs) => `
          <div style="margin-bottom:6px;">
            <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:2px;">
              <span><strong>${escapeHtml(qs.label)}</strong> (Média: ${qs.averagePoints.toFixed(1)} / ${qs.maxPoints.toFixed(1)} pts)</span>
              <span><strong>${qs.averagePercent.toFixed(1)}%</strong> (${qs.correctCount}✓ / ${qs.partialCount}◐ / ${qs.wrongCount}✖)</span>
            </div>
            <div style="background:#e2e8f0;height:10px;border-radius:5px;overflow:hidden;">
              <div style="background:${qs.averagePercent >= 60 ? '#10b981' : '#f59e0b'};width:${Math.min(100, qs.averagePercent)}%;height:100%;"></div>
            </div>
          </div>
        `
      )
      .join('');

    const passCutoffLabel = isScale100 ? '60' : `${Math.round(examMaxScore * 0.6 * 10) / 10}`;
    const kpisHtml = isFailedOnly
      ? `
  <div class="kpis" style="grid-template-columns: repeat(4, 1fr);">
    <div class="kpi"><div class="kpi-label">Total Recuperação</div><div class="kpi-val">${targetRows.length} / ${analytics.classSummary.enrolledCount}</div></div>
    <div class="kpi"><div class="kpi-label">Nota &lt; ${recoveryThreshold}</div><div class="kpi-val">${gradedBelow50Count}</div></div>
    <div class="kpi"><div class="kpi-label">Sem Entrega</div><div class="kpi-val">${missingCount}</div></div>
    <div class="kpi"><div class="kpi-label">Média da Turma</div><div class="kpi-val">${analytics.classSummary.averageScore.toFixed(1)} pts</div></div>
  </div>`
      : `
  <div class="kpis">
    <div class="kpi"><div class="kpi-label">Entregas</div><div class="kpi-val">${analytics.classSummary.deliveredCount} / ${analytics.classSummary.enrolledCount}</div></div>
    <div class="kpi"><div class="kpi-label">Corrigidas</div><div class="kpi-val">${analytics.classSummary.gradedCount}</div></div>
    <div class="kpi"><div class="kpi-label">Média da Turma</div><div class="kpi-val">${analytics.classSummary.averageScore.toFixed(1)} pts</div></div>
    <div class="kpi"><div class="kpi-label">Mediana</div><div class="kpi-val">${analytics.classSummary.medianScore.toFixed(1)} pts</div></div>
    <div class="kpi"><div class="kpi-label">Aprovação (≥ ${passCutoffLabel})</div><div class="kpi-val">${analytics.classSummary.passRate.toFixed(1)}%</div></div>
    <div class="kpi"><div class="kpi-label">Menor / Maior</div><div class="kpi-val">${analytics.classSummary.minScore.toFixed(1)} – ${analytics.classSummary.maxScore.toFixed(1)}</div></div>
  </div>`;

    const pdfTitle = isFailedOnly
      ? `Relatório de Reprovados (< ${recoveryThreshold}) - ${escapeHtml(examProcess.label)}`
      : `Relatório - ${escapeHtml(examProcess.label)}`;
    const headingText = isFailedOnly
      ? `Relatório de Reprovados (&lt; ${recoveryThreshold} pts) • ${escapeHtml(examProcess.label)}`
      : `Relatório de Resultados • ${escapeHtml(examProcess.label)}`;
    const orderNote =
      studentSortMode === 'ranking' ? ' • Ordem: Ranking (Maior → Menor)' : ' • Ordem: Alfabética (A–Z)';
    const filterSubtitleNote = isFailedOnly
      ? ` • Filtro: Nota &lt; ${recoveryThreshold} (${gradedBelow50Count}) + Sem entrega (${missingCount}) = ${targetRows.length} aluno(s)${orderNote}`
      : orderNote;
    const tableSectionTitle = isFailedOnly
      ? `Alunos em Recuperação / Reprovados (&lt; ${recoveryThreshold} pts ou Sem entrega)`
      : `Notas por Aluno e por Questão (Escala 0–${examMaxScore})`;

    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <title>${pdfTitle}</title>
  <style>
    @page { size: A4 landscape; margin: 12mm; }
    body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; padding: 12px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid ${isFailedOnly ? '#dc2626' : '#7c3aed'}; padding-bottom: 10px; margin-bottom: 14px; }
    .title { font-size: 18px; font-weight: 800; color: #1e1b4b; margin: 0; }
    .subtitle { font-size: 12px; color: #475569; margin-top: 4px; }
    .kpis { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; margin-bottom: 14px; }
    .kpi { border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px; background: #f8fafc; }
    .kpi-label { font-size: 10px; text-transform: uppercase; color: #64748b; font-weight: 700; }
    .kpi-val { font-size: 16px; font-weight: 800; color: #0f172a; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; margin-bottom: 16px; }
    th, td { border: 1px solid #cbd5e1; padding: 5px 6px; }
    th { background: #f1f5f9; font-weight: 700; text-align: center; }
    tr:nth-child(even) { background: #f8fafc; }
    .section-title { font-size: 13px; font-weight: 800; color: #334155; margin: 12px 0 8px; }
    @media print { .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1 class="title">${headingText}</h1>
      <div class="subtitle">
        Turma: <strong>${escapeHtml(className)}</strong> • Data da Prova: ${new Date(examProcess.startedAt).toLocaleString('pt-BR')} • Emitido em: ${new Date().toLocaleString('pt-BR')}${filterSubtitleNote}
      </div>
    </div>
    <button class="no-print" onclick="window.print()" style="padding:8px 14px;background:${isFailedOnly ? '#dc2626' : '#7c3aed'};color:#fff;border:none;border-radius:8px;font-weight:700;cursor:pointer;">
      Imprimir / Salvar PDF
    </button>
  </div>

  ${kpisHtml}

  <div class="section-title">${tableSectionTitle}</div>
  <table>
    <thead>
      <tr>
        <th>#</th>
        <th style="text-align:left;">Aluno</th>
        <th>Nota Total</th>
        ${qHeadersHtml}
        <th>Status</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>

  ${
    !isFailedOnly && analytics.questionStats.length > 0
      ? `<div class="section-title">Desempenho da Turma por Questão</div><div>${questionChartBars}</div>`
      : ''
  }

  <script>
    setTimeout(() => { window.print(); }, 350);
  </script>
</body>
</html>`;

    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
  };

  const maxBucketCount = Math.max(
    1,
    ...analytics.classSummary.scoreBuckets.map((b) => b.count)
  );

  return (
    <div className="teacher-theme-scope fixed inset-0 z-[99999] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150">
      <div className="bg-[var(--bg-surface)] border border-purple-500/40 rounded-3xl w-full max-w-6xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Cabeçalho */}
        <div className="px-6 py-4 border-b border-[var(--border-color)] flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-secondary)]/60">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-purple-500/15 text-purple-400 flex items-center justify-center border border-purple-500/30">
              <span className="material-symbols-outlined text-[22px]">analytics</span>
            </div>
            <div>
              <h3 className="text-sm font-bold text-[var(--text-primary)]">
                Resultados, Gráficos &amp; PDF • {examProcess.label}
              </h3>
              <p className="text-[11px] text-[var(--text-muted)]">
                Turma: <strong className="text-[var(--text-primary)]">{className}</strong> •{' '}
                {analytics.classSummary.deliveredCount}/{analytics.classSummary.enrolledCount} entregas •{' '}
                Média: <strong className="text-[var(--accent-yellow)]">{analytics.classSummary.averageScore.toFixed(1)} pts</strong>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onPublishAllGrades && draftSubmissionIds.length > 0 && (
              <button
                type="button"
                disabled={isPublishingAll}
                onClick={async () => {
                  try {
                    setIsPublishingAll(true);
                    await onPublishAllGrades(draftSubmissionIds);
                  } finally {
                    setIsPublishingAll(false);
                  }
                }}
                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 shadow disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[15px]">publish</span>
                <span>
                  {isPublishingAll
                    ? 'Publicando...'
                    : `Publicar Notas (${draftSubmissionIds.length})`}
                </span>
              </button>
            )}

            {onOpenPlagiarism && (
              <button
                type="button"
                onClick={onOpenPlagiarism}
                title="Abrir auditoria cruzada de plágio e similaridade entre os alunos"
                className="px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/35 text-xs font-bold cursor-pointer flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <span className="material-symbols-outlined text-[15px]">plagiarism</span>
                <span>Verificar Plágios</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => handleExportPdf('all')}
              className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 shadow whitespace-nowrap"
            >
              <span className="material-symbols-outlined text-[15px]">picture_as_pdf</span>
              <span>Exportar PDF (Todos)</span>
            </button>

            <button
              type="button"
              disabled={failedOrMissingRows.length === 0}
              onClick={() => handleExportPdf('failed')}
              title="Exportar PDF apenas com alunos abaixo de 50 pontos e quem não entregou"
              className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 shadow whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <span className="material-symbols-outlined text-[15px]">warning</span>
              <span>PDF Reprovados (&lt; 50) ({failedOrMissingRows.length})</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              title="Fechar janela"
            >
              <span className="material-symbols-outlined text-[20px]">close</span>
            </button>
          </div>
        </div>

        {/* Navegação de Abas */}
        <div className="px-6 py-2.5 border-b border-[var(--border-color)] bg-[var(--bg-primary)]/40 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('table')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer flex items-center gap-1.5 transition-colors ${
              activeTab === 'table'
                ? 'bg-purple-600 text-white shadow'
                : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span className="material-symbols-outlined text-[15px]">table_chart</span>
            <span>Tabela de Notas (Total + por Questão)</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('charts')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer flex items-center gap-1.5 transition-colors ${
              activeTab === 'charts'
                ? 'bg-purple-600 text-white shadow'
                : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span className="material-symbols-outlined text-[15px]">bar_chart</span>
            <span>Gráficos (Aluno • Turma • Questão)</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('logs')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer flex items-center gap-1.5 transition-colors ${
              activeTab === 'logs'
                ? 'bg-purple-600 text-white shadow'
                : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span className="material-symbols-outlined text-[15px]">history</span>
            <span>Logs de Operações ({filteredLogs.length})</span>
          </button>
        </div>

        {/* Conteúdo Scrollável */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Cards de KPIs Resumidos */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="p-3 rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
              <div className="text-[10px] uppercase font-bold text-[var(--text-muted)]">Entregas</div>
              <div className="text-lg font-black text-[var(--text-primary)] mt-0.5">
                {analytics.classSummary.deliveredCount} / {analytics.classSummary.enrolledCount}
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
              <div className="text-[10px] uppercase font-bold text-[var(--text-muted)]">Corrigidas</div>
              <div className="text-lg font-black text-emerald-400 mt-0.5">
                {analytics.classSummary.gradedCount}
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
              <div className="text-[10px] uppercase font-bold text-[var(--text-muted)]">Média Turma</div>
              <div className="text-lg font-black text-[var(--accent-yellow)] mt-0.5">
                {analytics.classSummary.averageScore.toFixed(1)}
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
              <div className="text-[10px] uppercase font-bold text-[var(--text-muted)]">Mediana</div>
              <div className="text-lg font-black text-sky-400 mt-0.5">
                {analytics.classSummary.medianScore.toFixed(1)}
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
              <div className="text-[10px] uppercase font-bold text-[var(--text-muted)]">
                Aprovação (≥{isScale100 ? '60' : `${Math.round(examMaxScore * 0.6 * 10) / 10}`})
              </div>
              <div className="text-lg font-black text-emerald-400 mt-0.5">
                {analytics.classSummary.passRate.toFixed(1)}%
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
              <div className="text-[10px] uppercase font-bold text-[var(--text-muted)]">Menor / Maior</div>
              <div className="text-lg font-black text-[var(--text-primary)] mt-0.5">
                {analytics.classSummary.minScore.toFixed(0)} – {analytics.classSummary.maxScore.toFixed(0)}
              </div>
            </div>
          </div>

          {activeTab === 'table' && (
            <div className="space-y-3">
              {/* Filtro rápido entre Todos e Lista de Recuperação (< 50 / Sem entrega) */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTableFilter('all')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors ${
                      tableFilter === 'all'
                        ? 'bg-purple-600 text-white shadow'
                        : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    Todos ({analytics.rows.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setTableFilter('failed')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors flex items-center gap-1.5 ${
                      tableFilter === 'failed'
                        ? 'bg-rose-600 text-white shadow'
                        : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span>
                      Reprovados &lt; {recoveryThreshold} / Sem entrega ({failedOrMissingRows.length})
                    </span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {tableFilter === 'failed' && (
                    <span className="text-[11px] text-[var(--text-muted)]">
                      Exibindo apenas nota &lt; {recoveryThreshold} ou sem entrega.
                    </span>
                  )}
                  <div className="inline-flex items-center rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] p-0.5 gap-0.5">
                    <button
                      type="button"
                      onClick={() => setStudentSortMode('alpha')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                        studentSortMode === 'alpha'
                          ? 'bg-purple-600 text-white shadow'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      Ordem Alfabética (A–Z)
                    </button>
                    <button
                      type="button"
                      onClick={() => setStudentSortMode('ranking')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                        studentSortMode === 'ranking'
                          ? 'bg-amber-500 text-slate-950 shadow'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      Ranking (Maior → Menor)
                    </button>
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-[var(--border-color)] bg-[var(--bg-secondary)]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--bg-primary)] text-[var(--text-primary)] uppercase text-[10px] font-bold border-b border-[var(--border-color)]">
                    <tr>
                      <th className="px-3 py-3 text-center">#</th>
                      <th className="px-4 py-3">Aluno</th>
                      <th className="px-3 py-3 text-center whitespace-nowrap min-w-[108px]">Nota Total</th>
                      {analytics.questionHeaders.map((qh) => (
                        <th key={qh.label} className="px-3 py-3 text-center whitespace-nowrap">
                          {qh.label}
                          <span className="block text-[9px] font-normal text-[var(--text-muted)]">
                            /{qh.maxPoints.toFixed(1)}
                          </span>
                        </th>
                      ))}
                      <th className="px-3 py-3 text-center whitespace-nowrap">Situação</th>
                      <th className="px-3 py-3 text-right whitespace-nowrap">Ação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-color)]">
                    {displayedTableRows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={analytics.questionHeaders.length + 5}
                          className="px-4 py-8 text-center text-xs text-[var(--text-muted)]"
                        >
                          Nenhum aluno abaixo de 50 pontos ou sem entrega nesta avaliação.
                        </td>
                      </tr>
                    ) : (
                      displayedTableRows.map((row, idx) => (
                    <tr key={row.studentUid} className="even:bg-[var(--bg-primary)]/45 hover:bg-[var(--bg-hover)] transition-colors">
                      <td className="px-3 py-2.5 text-center font-mono text-[var(--text-muted)]">
                        {idx + 1}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-[var(--text-primary)]">
                          {row.studentName}
                        </div>
                        <div className="font-mono text-[10px] text-[var(--text-muted)]">
                          {row.studentEmail}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-center whitespace-nowrap min-w-[108px]">
                        {!row.delivered ? (
                          <span className="text-[11px] text-[var(--text-muted)]">—</span>
                        ) : !row.graded || row.totalScore === null ? (
                          <span className="inline-flex items-center justify-center whitespace-nowrap shrink-0 px-2.5 py-0.5 rounded-lg bg-amber-500/15 text-amber-300 border border-amber-500/35 text-[10.5px] font-bold">
                            Em correção
                          </span>
                        ) : (
                          <span
                            className={`inline-flex items-center justify-center whitespace-nowrap shrink-0 tabular-nums px-2.5 py-0.5 rounded-lg text-[11px] font-black border ${getGradeBadgeClasses(
                              row.totalScore,
                              examMaxScore
                            )}`}
                          >
                            {row.totalScore.toFixed(1)} / {examMaxScore}
                          </span>
                        )}
                      </td>
                      {row.questionScores.map((qs) => (
                        <td key={qs.label} className="px-3 py-2.5 text-center font-mono">
                          {qs.status === 'pending' || qs.earned === null ? (
                            <span className="text-[var(--text-muted)]">—</span>
                          ) : (
                            <span
                              className={`inline-flex items-center justify-center min-w-[44px] px-1.5 py-0.5 rounded-md font-mono font-bold tabular-nums border ${
                                qs.status === 'correct'
                                  ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                                  : qs.status === 'partial'
                                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                  : 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                              }`}
                            >
                              {qs.earned.toFixed(1)}
                            </span>
                          )}
                        </td>
                      ))}
                      <td className="px-3 py-2.5 text-center whitespace-nowrap">
                        {!row.delivered ? (
                          <span className="inline-flex items-center justify-center whitespace-nowrap shrink-0 px-2.5 py-0.5 rounded-full bg-zinc-500/15 text-[var(--text-muted)] text-[10px] font-bold">
                            Não entregou
                          </span>
                        ) : !row.graded ? (
                          <span className="inline-flex items-center justify-center whitespace-nowrap shrink-0 px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 text-[10px] font-bold">
                            Em correção
                          </span>
                        ) : row.gradePublished ? (
                          <span className="inline-flex items-center justify-center whitespace-nowrap shrink-0 px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 text-[10px] font-bold">
                            Publicada
                          </span>
                        ) : (
                          <span className="inline-flex items-center justify-center whitespace-nowrap shrink-0 px-2.5 py-0.5 rounded-full bg-sky-500/15 text-sky-300 text-[10px] font-bold">
                            Rascunho
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        {row.submission ? (
                          <button
                            type="button"
                            onClick={() => onOpenSubmission(row.submission!)}
                            className="inline-flex items-center justify-center whitespace-nowrap shrink-0 h-7 px-2.5 rounded-lg bg-purple-600/20 hover:bg-purple-600 text-purple-300 hover:text-white border border-purple-500/30 text-[11px] font-bold cursor-pointer transition-colors"
                          >
                            {row.graded ? 'Editar Correção' : 'Corrigir'}
                          </button>
                        ) : (
                          <span className="text-[10px] text-[var(--text-muted)] whitespace-nowrap">Sem arquivo</span>
                        )}
                      </td>
                    </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activeTab === 'charts' && (
            <div className="space-y-6">
              {/* Gráfico 1 e 2 lado a lado: Turma (Faixas de Nota) + Comparativo entre Avaliações */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="p-4 rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)] space-y-3">
                  <h4 className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[16px] text-emerald-400">
                      groups
                    </span>
                    <span>Rendimento da Turma por Faixa de Nota</span>
                  </h4>
                  <div className="space-y-2.5">
                    {analytics.classSummary.scoreBuckets.map((bucket) => {
                      const pct = Math.round((bucket.count / maxBucketCount) * 100);
                      return (
                        <div key={bucket.label} className="space-y-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-semibold text-[var(--text-secondary)]">
                              {bucket.label} pts
                            </span>
                            <span className="font-bold text-[var(--text-primary)]">
                              {bucket.count} aluno(s)
                            </span>
                          </div>
                          <div className="w-full h-3 rounded-full bg-[var(--bg-surface)] border border-[var(--border-color)] overflow-hidden">
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{
                                width: `${bucket.count === 0 ? 0 : Math.max(4, pct)}%`,
                                backgroundColor: bucket.color,
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="p-4 rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)] space-y-3">
                  <h4 className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[16px] text-purple-400">
                      trending_up
                    </span>
                    <span>Rendimento Comparativo entre Avaliações da Turma</span>
                  </h4>
                  {acrossExams.length === 0 ? (
                    <p className="text-xs text-[var(--text-muted)]">Sem dados suficientes.</p>
                  ) : (
                    <div className="space-y-2.5">
                      {acrossExams.map((item) => (
                        <div key={item.sessionId} className="space-y-1">
                          <div className="flex items-center justify-between text-[11px] gap-2">
                            <span className="font-semibold text-[var(--text-primary)] truncate">
                              {item.label}
                            </span>
                            <span className="font-mono text-[10.5px] text-[var(--accent-yellow)] shrink-0">
                              Média {item.averageScore.toFixed(1)} • Aprov. {item.passRate.toFixed(0)}%
                            </span>
                          </div>
                          <div className="w-full h-3 rounded-full bg-[var(--bg-surface)] border border-[var(--border-color)] overflow-hidden">
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{
                                width: `${Math.min(100, (item.averageScore / Math.max(1, item.maxScore)) * 100)}%`,
                                backgroundColor:
                                  (item.averageScore / Math.max(1, item.maxScore)) >= 0.6 ? '#10b981' : '#f59e0b',
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Gráfico 3: Rendimento por Questão */}
              <div className="p-4 rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)] space-y-3">
                <h4 className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[16px] text-sky-400">
                    checklist
                  </span>
                  <span>Rendimento por Questão (% Média de Acerto da Turma)</span>
                </h4>
                {analytics.questionStats.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">
                    Execute a correção automática em pelo menos uma entrega para visualizar o gráfico detalhado por questão.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {analytics.questionStats.map((qs) => (
                      <div
                        key={qs.label}
                        className="p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-color)] space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-bold text-[var(--text-primary)]">{qs.label}</span>
                          <span className="font-black text-[var(--accent-yellow)]">
                            {qs.averagePercent.toFixed(1)}%
                          </span>
                        </div>
                        <div className="w-full h-2.5 rounded-full bg-[var(--bg-primary)] overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.min(100, qs.averagePercent)}%`,
                              backgroundColor:
                                qs.averagePercent >= 70
                                  ? '#10b981'
                                  : qs.averagePercent >= 45
                                  ? '#f59e0b'
                                  : '#ef4444',
                            }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                          <span>
                            Média: {qs.averagePoints.toFixed(1)} / {qs.maxPoints.toFixed(1)} pts
                          </span>
                          <span>
                            ✅ {qs.correctCount} • ◐ {qs.partialCount} • ✖ {qs.wrongCount}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Gráfico 4: Rendimento Individual por Aluno */}
              {(() => {
                const hasClassAverage = analytics.classSummary.gradedCount > 0;
                const classAvgScore = Math.max(
                  0,
                  Math.min(examMaxScore, analytics.classSummary.averageScore)
                );
                const classAvgPct = Math.max(
                  0,
                  Math.min(100, (classAvgScore / Math.max(1, examMaxScore)) * 100)
                );
                const val30 = Math.round(examMaxScore * 0.3 * 10) / 10;
                const val50 = Math.round(examMaxScore * 0.5 * 10) / 10;
                const val70 = Math.round(examMaxScore * 0.7 * 10) / 10;
                const referenceLines = [
                  {
                    id: 'ref-30',
                    value: 30,
                    shortLabel: isScale100 ? '30' : String(val30),
                    legendLabel: isScale100 ? '30 pts (Crítico)' : `${val30} pts (30% Crítico)`,
                    lineClass: 'border-l border-dashed border-rose-500/80',
                    swatchClass: 'border-t-2 border-dashed border-rose-500',
                    textClass: 'text-rose-500',
                  },
                  {
                    id: 'ref-50',
                    value: 50,
                    shortLabel: isScale100 ? '50' : String(val50),
                    legendLabel: isScale100 ? '50 pts (Atenção)' : `${val50} pts (50% Atenção)`,
                    lineClass: 'border-l border-dashed border-amber-500/85',
                    swatchClass: 'border-t-2 border-dashed border-amber-500',
                    textClass: 'text-amber-500',
                  },
                  {
                    id: 'ref-70',
                    value: 70,
                    shortLabel: isScale100 ? '70' : String(val70),
                    legendLabel: isScale100 ? '70 pts (Bom)' : `${val70} pts (70% Bom)`,
                    lineClass: 'border-l border-dashed border-emerald-500/80',
                    swatchClass: 'border-t-2 border-dashed border-emerald-500',
                    textClass: 'text-emerald-500',
                  },
                ];

                return (
                  <div className="p-4 rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)] space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-[16px] text-amber-400">
                          person_analytics
                        </span>
                        <span>Rendimento Individual por Aluno</span>
                      </h4>
                      <div className="inline-flex items-center rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-0.5 gap-0.5">
                        <button
                          type="button"
                          onClick={() => setStudentSortMode('alpha')}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                            studentSortMode === 'alpha'
                              ? 'bg-purple-600 text-white shadow'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          Ordem Alfabética (A–Z)
                        </button>
                        <button
                          type="button"
                          onClick={() => setStudentSortMode('ranking')}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                            studentSortMode === 'ranking'
                              ? 'bg-amber-500 text-slate-950 shadow'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          Ranking (Maior → Menor)
                        </button>
                      </div>
                    </div>

                    {/* Legenda das 4 linhas verticais pontilhadas de referência */}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-color)] text-[11px]">
                      <span className="font-bold text-[var(--text-secondary)] uppercase text-[10px]">
                        Linhas de Referência:
                      </span>
                      {referenceLines.map((ref) => (
                        <span key={ref.id} className="inline-flex items-center gap-1.5 font-semibold">
                          <span className={`inline-block w-4 h-0 ${ref.swatchClass}`} />
                          <span className={ref.textClass}>{ref.legendLabel}</span>
                        </span>
                      ))}
                      <span className="inline-flex items-center gap-1.5 font-bold">
                        <span className="inline-block w-4 h-0 border-t-[3px] border-dashed border-sky-500" />
                        <span className="text-sky-500">
                          Média da Sala:{' '}
                          {hasClassAverage ? `${classAvgScore.toFixed(1)} pts` : 'Sem notas'}
                        </span>
                      </span>
                    </div>

                    {/* Cabeçalho alinhado da escala com rótulos nas 4 linhas verticais */}
                    <div className="grid grid-cols-12 items-end gap-2 text-[10px] font-mono pt-1">
                      <div className="col-span-4 sm:col-span-3 font-sans font-bold text-[var(--text-muted)] uppercase pb-0.5">
                        Aluno
                      </div>
                      <div className="col-span-6 sm:col-span-7 relative h-10 border-b border-[var(--border-color)]">
                        {hasClassAverage && (
                          <div
                            className="absolute top-0 -translate-x-1/2 whitespace-nowrap px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/40 text-sky-500 font-bold text-[9.5px] leading-none"
                            style={{ left: `clamp(8%, ${classAvgPct}%, 92%)` }}
                            title={`Média real da turma: ${classAvgScore.toFixed(1)} pts`}
                          >
                            Média {classAvgScore.toFixed(1)}
                          </div>
                        )}
                        <span className="absolute bottom-0.5 left-0 text-[var(--text-muted)]">0</span>
                        {referenceLines.map((ref) => (
                          <span
                            key={`lbl-${ref.id}`}
                            className={`absolute bottom-0.5 -translate-x-1/2 font-bold ${ref.textClass}`}
                            style={{ left: `${ref.value}%` }}
                          >
                            {ref.shortLabel}
                          </span>
                        ))}
                        <span className="absolute bottom-0.5 right-0 text-[var(--text-muted)]">{examMaxScore}</span>
                      </div>
                      <div className="col-span-2 text-right font-sans font-bold text-[var(--text-muted)] uppercase pb-0.5">
                        Nota
                      </div>
                    </div>

                    {/* Barras + sobreposição contínua das 4 linhas verticais pontilhadas */}
                    <div className="relative space-y-2">
                      <div
                        className="pointer-events-none absolute inset-0 grid grid-cols-12 gap-2 z-20"
                        aria-hidden="true"
                      >
                        <div className="col-span-4 sm:col-span-3" />
                        <div className="col-span-6 sm:col-span-7 relative">
                          {referenceLines.map((ref) => (
                            <div
                              key={`line-${ref.id}`}
                              className={`absolute top-0 bottom-0 w-0 ${ref.lineClass}`}
                              style={{ left: `${ref.value}%` }}
                            />
                          ))}
                          {hasClassAverage && (
                            <div
                              className="absolute top-0 bottom-0 w-0 border-l-2 border-dashed border-sky-500"
                              style={{ left: `${classAvgPct}%` }}
                            />
                          )}
                        </div>
                        <div className="col-span-2" />
                      </div>

                      {sortedAllRows.map((row, idx) => {
                        const score = row.totalScore ?? 0;
                        const scorePct = (score / Math.max(1, examMaxScore)) * 100;
                        const tier = getGradeColorTier(score, examMaxScore);
                        const barColor = !row.delivered
                          ? '#52525b'
                          : !row.graded
                          ? '#f59e0b'
                          : tier === 'high'
                          ? '#10b981'
                          : tier === 'medium'
                          ? '#f59e0b'
                          : '#ef4444';
                        const scoreTextColorClass =
                          tier === 'high'
                            ? 'text-emerald-400'
                            : tier === 'medium'
                            ? 'text-amber-300'
                            : 'text-rose-400';
                        return (
                          <div key={row.studentUid} className="grid grid-cols-12 items-center gap-2 text-xs relative z-10">
                            <div className="col-span-4 sm:col-span-3 truncate font-medium text-[var(--text-primary)] flex items-center gap-1.5">
                              {studentSortMode === 'ranking' && (
                                <span
                                  className={`inline-flex items-center justify-center min-w-[26px] px-1 py-0.5 rounded text-[10px] font-black shrink-0 ${
                                  row.delivered && row.graded && idx === 0
                                    ? 'bg-amber-400/20 text-amber-300 border border-amber-400/50'
                                    : row.delivered && row.graded && idx === 1
                                    ? 'ranking-silver-badge bg-slate-500/20 text-slate-100 border border-slate-400/60'
                                    : row.delivered && row.graded && idx === 2
                                    ? 'bg-orange-500/20 text-orange-300 border border-orange-500/50'
                                    : 'bg-[var(--bg-surface)] text-[var(--text-muted)] border border-[var(--border-color)]'
                                  }`}
                                >
                                  #{idx + 1}
                                </span>
                              )}
                              <span className="truncate">{row.studentName}</span>
                            </div>
                            <div className="col-span-6 sm:col-span-7 relative h-4 rounded-full bg-[var(--bg-surface)] border border-[var(--border-color)] overflow-hidden">
                              <div
                                className="h-full rounded-full transition-all duration-300"
                                style={{
                                  width: `${row.graded ? Math.min(100, Math.max(2, scorePct)) : 0}%`,
                                  backgroundColor: barColor,
                                }}
                              />
                            </div>
                            <div className="col-span-2 text-right font-mono font-bold text-[11px] whitespace-nowrap">
                              {!row.delivered ? (
                                <span className="text-[var(--text-muted)]">N/E</span>
                              ) : !row.graded ? (
                                <span className="text-amber-300">Pendente</span>
                              ) : (
                                <span className={scoreTextColorClass}>
                                  {score.toFixed(1)} pts
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {activeTab === 'logs' && (
            <div className="space-y-2">
              {filteredLogs.length === 0 ? (
                <div className="p-8 text-center rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)] text-xs text-[var(--text-muted)]">
                  Nenhuma operação registrada para esta avaliação ainda.
                </div>
              ) : (
                filteredLogs.map((log) => (
                  <div
                    key={log.id}
                    className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] flex flex-wrap items-start justify-between gap-2 text-xs"
                  >
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2 py-0.5 rounded-full bg-purple-500/15 border border-purple-500/30 text-purple-300 text-[10px] font-bold">
                          {EXAM_AUDIT_ACTION_LABELS[log.action] || log.action}
                        </span>
                        {log.studentName && (
                          <span className="text-[11px] font-bold text-[var(--text-primary)]">
                            Aluno: {log.studentName}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                        {log.details}
                      </p>
                    </div>
                    <div className="text-right text-[10px] text-[var(--text-muted)] font-mono shrink-0">
                      <div>{new Date(log.timestamp).toLocaleString('pt-BR')}</div>
                      <div>Por: {log.actorName}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
