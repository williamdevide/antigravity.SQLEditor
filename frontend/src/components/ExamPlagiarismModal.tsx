import React, { useMemo, useState } from 'react';
import {
  ShieldAlert,
  FileSearch,
  CopyCheck,
  Search,
  X,
  ArrowLeftRight,
  FileText,
  Printer,
} from 'lucide-react';
import {
  analyzeExamPlagiarism,
  computePairwisePlagiarismDiff,
  getPlagiarismRiskLevel,
  type PlagiarismRiskLevel,
  type StudentPlagiarismRow,
} from '../utils/examPlagiarismDetector';
import { compareNamesPtBr, formatStudentDisplayName } from '../utils/studentNameFormatter';
import type { ExamProcessForAnalytics } from '../utils/examAnalytics';
import type { SavedScriptItem } from '../types';

interface ExamPlagiarismModalProps {
  examProcess: ExamProcessForAnalytics;
  className: string;
  onClose: () => void;
}

type PlagiarismSortBy = 'answers_desc' | 'full_desc' | 'alpha';
type PlagiarismFilterMode = 'all' | 'suspect' | 'critical';

function getSimilarityBadgeClass(score: number): string {
  const risk: PlagiarismRiskLevel = getPlagiarismRiskLevel(score);
  if (risk === 'critical') {
    return 'bg-rose-500/20 text-rose-300 border-rose-500/45';
  }
  if (risk === 'high') {
    return 'bg-amber-500/20 text-amber-300 border-amber-500/45';
  }
  if (risk === 'moderate') {
    return 'bg-sky-500/15 text-sky-300 border-sky-500/35';
  }
  return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/35';
}

function getSimilarityRiskLabel(risk: PlagiarismRiskLevel): string {
  switch (risk) {
    case 'critical':
      return 'Crítico (≥85%)';
    case 'high':
      return 'Alto (70–84%)';
    case 'moderate':
      return 'Moderado';
    default:
      return 'Baixo';
  }
}

export const ExamPlagiarismModal: React.FC<ExamPlagiarismModalProps> = ({
  examProcess,
  className,
  onClose,
}) => {
  const [sortBy, setSortBy] = useState<PlagiarismSortBy>('answers_desc');
  const [filterMode, setFilterMode] = useState<PlagiarismFilterMode>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedPair, setSelectedPair] = useState<{
    studentAUid: string;
    studentBUid: string;
  } | null>(null);
  const [diffViewMode, setDiffViewMode] = useState<'answersOnly' | 'fullFile'>('answersOnly');

  const report = useMemo(() => analyzeExamPlagiarism(examProcess), [examProcess]);

  const submissionByUid = useMemo(() => {
    const map = new Map<
      string,
      { name: string; email: string; submission: SavedScriptItem }
    >();
    for (const grp of examProcess.studentGroups) {
      map.set(grp.studentUid, {
        name: formatStudentDisplayName(grp.studentName, grp.studentEmail),
        email: grp.studentEmail || '',
        submission: grp.latest,
      });
    }
    return map;
  }, [examProcess.studentGroups]);

  const filteredAndSortedRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const list = report.rows.filter((r) => {
      if (filterMode === 'critical' && r.highestRisk !== 'critical') return false;
      if (filterMode === 'suspect' && r.highestRisk !== 'critical' && r.highestRisk !== 'high') {
        return false;
      }
      if (q) {
        const hay = `${r.studentName} ${r.studentEmail} ${r.fullFileBestMatch?.targetName || ''} ${r.answersOnlyBestMatch?.targetName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...list];
    if (sortBy === 'alpha') {
      sorted.sort((a, b) => compareNamesPtBr(a.studentName, b.studentName));
    } else if (sortBy === 'full_desc') {
      sorted.sort((a, b) => {
        const diff =
          (b.fullFileBestMatch?.fullFileSimilarity ?? 0) -
          (a.fullFileBestMatch?.fullFileSimilarity ?? 0);
        if (Math.abs(diff) > 0.05) return diff;
        return compareNamesPtBr(a.studentName, b.studentName);
      });
    } else {
      sorted.sort((a, b) => {
        const diff =
          (b.answersOnlyBestMatch?.answersOnlySimilarity ?? 0) -
          (a.answersOnlyBestMatch?.answersOnlySimilarity ?? 0);
        if (Math.abs(diff) > 0.05) return diff;
        return compareNamesPtBr(a.studentName, b.studentName);
      });
    }
    return sorted;
  }, [report.rows, filterMode, searchTerm, sortBy]);

  const pairComparisonData = useMemo(() => {
    if (!selectedPair) return null;
    const itemA = submissionByUid.get(selectedPair.studentAUid);
    const itemB = submissionByUid.get(selectedPair.studentBUid);
    if (!itemA || !itemB) return null;
    const diff = computePairwisePlagiarismDiff(
      itemA.submission.content || '',
      itemB.submission.content || ''
    );
    return { itemA, itemB, diff };
  }, [selectedPair, submissionByUid]);

  const handleOpenCompare = (row: StudentPlagiarismRow, preferredMode: 'answersOnly' | 'fullFile') => {
    const match =
      preferredMode === 'fullFile'
        ? row.fullFileBestMatch || row.answersOnlyBestMatch
        : row.answersOnlyBestMatch || row.fullFileBestMatch;
    if (!match) return;
    setDiffViewMode(preferredMode);
    setSelectedPair({
      studentAUid: row.studentUid,
      studentBUid: match.targetUid,
    });
  };

  const handleExportPdf = () => {
    const printWin = window.open('', '_blank', 'width=1200,height=850');
    if (!printWin) {
      alert('Permita pop-ups no navegador para gerar o relatório PDF de plágio.');
      return;
    }

    const esc = (s: string) =>
      (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    const rowsHtml = filteredAndSortedRows
      .map((r, i) => {
        const fullScore = r.fullFileBestMatch?.fullFileSimilarity ?? 0;
        const ansScore = r.answersOnlyBestMatch?.answersOnlySimilarity ?? 0;
        const fullColor = fullScore >= 85 ? '#dc2626' : fullScore >= 70 ? '#d97706' : '#0f172a';
        const ansColor = ansScore >= 85 ? '#dc2626' : ansScore >= 70 ? '#d97706' : '#0f172a';
        return `
          <tr>
            <td style="text-align:center;">${i + 1}</td>
            <td><strong>${esc(r.studentName)}</strong><br/><small style="color:#64748b;">${esc(r.studentEmail)}</small></td>
            <td style="color:${fullColor};font-weight:700;">
              ${fullScore.toFixed(1)}%
              <br/><small style="color:#475569;font-weight:400;">Mais próximo: ${esc(r.fullFileBestMatch?.targetName || '—')} (${r.fullFileBestMatch?.identicalFullLinesCount ?? 0} linhas iguais)</small>
            </td>
            <td style="color:${ansColor};font-weight:700;">
              ${r.hasAnswers ? `${ansScore.toFixed(1)}%` : 'Sem respostas'}
              <br/><small style="color:#475569;font-weight:400;">Mais próximo: ${esc(r.answersOnlyBestMatch?.targetName || '—')} (${r.answersOnlyBestMatch?.identicalAnswerLinesCount ?? 0} linhas iguais)</small>
            </td>
            <td style="text-align:center;">${esc(getSimilarityRiskLabel(r.highestRisk))}</td>
          </tr>
        `;
      })
      .join('');

    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <title>Auditoria de Plágio - ${esc(report.examLabel)}</title>
  <style>
    @page { size: A4 landscape; margin: 12mm; }
    body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; padding: 12px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #e11d48; padding-bottom: 10px; margin-bottom: 12px; }
    h1 { font-size: 18px; margin: 0; color: #881337; }
    .sub { font-size: 12px; color: #475569; margin-top: 4px; }
    .kpis { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; margin-bottom: 12px; }
    .kpi { border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px; background: #f8fafc; }
    .kpi-l { font-size: 10px; color: #64748b; font-weight: 700; text-transform: uppercase; }
    .kpi-v { font-size: 15px; font-weight: 800; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px; vertical-align: top; }
    th { background: #f1f5f9; text-align: left; }
    tr:nth-child(even) { background: #f8fafc; }
    @media print { .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1>Auditoria de Plágio e Similaridade • ${esc(report.examLabel)}</h1>
      <div class="sub">Turma: <strong>${esc(className)}</strong> • Emitido em: ${new Date().toLocaleString('pt-BR')}</div>
    </div>
    <button class="no-print" onclick="window.print()" style="padding:8px 14px;background:#e11d48;color:#fff;border:none;border-radius:8px;font-weight:700;cursor:pointer;">Imprimir / Salvar PDF</button>
  </div>
  <div class="kpis">
    <div class="kpi"><div class="kpi-l">Alunos Analisados</div><div class="kpi-v">${report.analyzedStudentsCount}</div></div>
    <div class="kpi"><div class="kpi-l">Risco Crítico (≥85%)</div><div class="kpi-v" style="color:#dc2626;">${report.criticalCount}</div></div>
    <div class="kpi"><div class="kpi-l">Risco Alto (70–84%)</div><div class="kpi-v" style="color:#d97706;">${report.highCount}</div></div>
    <div class="kpi"><div class="kpi-l">Média Só Respostas</div><div class="kpi-v">${report.averageAnswersSimilarity.toFixed(1)}%</div></div>
    <div class="kpi"><div class="kpi-l">Média Arquivo Completo</div><div class="kpi-v">${report.averageFullFileSimilarity.toFixed(1)}%</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="text-align:center;">#</th>
        <th>Aluno</th>
        <th>Arquivo Completo (Enunciados + Linhas em Branco + Respostas)</th>
        <th>Somente Conteúdo das Respostas SQL</th>
        <th style="text-align:center;">Classificação</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <script>setTimeout(() => window.print(), 350);</script>
</body>
</html>`;

    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
  };

  return (
    <div className="teacher-theme-scope fixed inset-0 z-[99999] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 animate-in fade-in duration-150">
      <div className="bg-[var(--bg-surface)] border border-rose-500/40 rounded-3xl w-full max-w-6xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Cabeçalho */}
        <div className="px-6 py-4 border-b border-[var(--border-color)] flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-secondary)]/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-rose-500/15 text-rose-400 border border-rose-500/35 flex items-center justify-center shrink-0">
              <ShieldAlert size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-[var(--text-primary)] truncate">
                Detector de Plágio e Similaridade • {report.examLabel}
              </h3>
              <p className="text-[11px] text-[var(--text-muted)]">
                Turma: <strong className="text-[var(--text-primary)]">{className}</strong> •{' '}
                Comparação cruzada simultânea em <strong>Arquivo Completo</strong> e{' '}
                <strong>Somente Respostas SQL</strong>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportPdf}
              disabled={report.analyzedStudentsCount < 2}
              className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-45 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 shadow"
            >
              <Printer size={14} />
              <span>Exportar PDF Plágios</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              title="Fechar"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* KPIs Resumo */}
        <div className="px-6 pt-4 pb-2 grid grid-cols-2 sm:grid-cols-5 gap-2.5 shrink-0">
          <div className="p-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[10px] font-bold uppercase text-[var(--text-muted)]">Alunos Analisados</div>
            <div className="text-base font-black text-[var(--text-primary)] mt-0.5">
              {report.analyzedStudentsCount}
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-[var(--bg-primary)] border border-rose-500/30">
            <div className="text-[10px] font-bold uppercase text-rose-400">Crítico (≥ 85%)</div>
            <div className="text-base font-black text-rose-400 mt-0.5">{report.criticalCount}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-[var(--bg-primary)] border border-amber-500/30">
            <div className="text-[10px] font-bold uppercase text-amber-400">Alto (70–84%)</div>
            <div className="text-base font-black text-amber-300 mt-0.5">{report.highCount}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[10px] font-bold uppercase text-[var(--text-muted)]">Média Só Respostas</div>
            <div className="text-base font-black text-sky-400 mt-0.5">
              {report.averageAnswersSimilarity.toFixed(1)}%
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[10px] font-bold uppercase text-[var(--text-muted)]">Média Arquivo Completo</div>
            <div className="text-base font-black text-[var(--accent-yellow)] mt-0.5">
              {report.averageFullFileSimilarity.toFixed(1)}%
            </div>
          </div>
        </div>

        {/* Barra de filtros & ordenação */}
        <div className="px-6 py-2.5 border-b border-[var(--border-color)] flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: `Todos (${report.rows.length})` },
                {
                  id: 'suspect',
                  label: `Suspeitos ≥ 70% (${report.criticalCount + report.highCount})`,
                },
                { id: 'critical', label: `Críticos ≥ 85% (${report.criticalCount})` },
              ] as Array<{ id: PlagiarismFilterMode; label: string }>
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilterMode(f.id)}
                className={`px-3 py-1 rounded-xl text-xs font-bold cursor-pointer transition ${
                  filterMode === f.id
                    ? 'bg-rose-600 text-white shadow'
                    : 'bg-[var(--bg-primary)] text-[var(--text-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar aluno ou par..."
                className="pl-7 pr-2.5 py-1 rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] text-xs text-[var(--text-primary)] w-48"
              />
            </div>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as PlagiarismSortBy)}
              className="px-2.5 py-1 rounded-xl border border-[var(--border-color)] bg-[var(--bg-primary)] text-xs text-[var(--text-primary)] font-semibold cursor-pointer"
            >
              <option value="answers_desc">Ordenar: Maior Similaridade (Só Respostas)</option>
              <option value="full_desc">Ordenar: Maior Similaridade (Arquivo Completo)</option>
              <option value="alpha">Ordenar: Alfabética (A–Z)</option>
            </select>
          </div>
        </div>

        {/* Corpo: Comparador lado a lado (quando par selecionado) ou Tabela */}
        <div className="flex-1 min-h-0 overflow-y-auto p-6">
          {report.analyzedStudentsCount < 2 ? (
            <div className="p-10 text-center rounded-2xl border border-dashed border-[var(--border-color)] text-xs text-[var(--text-muted)]">
              São necessárias pelo menos 2 entregas de alunos diferentes para executar a verificação cruzada de plágio.
            </div>
          ) : pairComparisonData ? (
            <div className="space-y-4">
              {/* Barra superior do comparador lado a lado */}
              <div className="p-3.5 rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)] flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setSelectedPair(null)}
                    className="px-3 py-1.5 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-color)] text-xs font-bold text-[var(--text-primary)] cursor-pointer"
                  >
                    ← Voltar à lista
                  </button>
                  <div className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-2">
                    <span>{pairComparisonData.itemA.name}</span>
                    <ArrowLeftRight size={14} className="text-rose-400" />
                    <span>{pairComparisonData.itemB.name}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold ${getSimilarityBadgeClass(
                      pairComparisonData.diff.fullFileSimilarity
                    )}`}
                  >
                    Arquivo Completo: {pairComparisonData.diff.fullFileSimilarity.toFixed(1)}%
                  </span>
                  <span
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold ${getSimilarityBadgeClass(
                      pairComparisonData.diff.answersOnlySimilarity
                    )}`}
                  >
                    Somente Respostas: {pairComparisonData.diff.answersOnlySimilarity.toFixed(1)}%
                  </span>

                  <div className="inline-flex rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setDiffViewMode('answersOnly')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                        diffViewMode === 'answersOnly'
                          ? 'bg-rose-600 text-white'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      Somente Respostas SQL
                    </button>
                    <button
                      type="button"
                      onClick={() => setDiffViewMode('fullFile')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                        diffViewMode === 'fullFile'
                          ? 'bg-purple-600 text-white'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      Arquivo Completo (c/ Enunciados &amp; Brancos)
                    </button>
                  </div>
                </div>
              </div>

              {/* Comparação visual lado a lado */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {[
                  {
                    label: pairComparisonData.itemA.name,
                    email: pairComparisonData.itemA.email,
                    lines:
                      diffViewMode === 'fullFile'
                        ? pairComparisonData.diff.fullLinesA
                        : pairComparisonData.diff.answerLinesA,
                    matched:
                      diffViewMode === 'fullFile'
                        ? pairComparisonData.diff.matchedFullLinesA
                        : pairComparisonData.diff.matchedAnswerLinesA,
                  },
                  {
                    label: pairComparisonData.itemB.name,
                    email: pairComparisonData.itemB.email,
                    lines:
                      diffViewMode === 'fullFile'
                        ? pairComparisonData.diff.fullLinesB
                        : pairComparisonData.diff.answerLinesB,
                    matched:
                      diffViewMode === 'fullFile'
                        ? pairComparisonData.diff.matchedFullLinesB
                        : pairComparisonData.diff.matchedAnswerLinesB,
                  },
                ].map((side, sIdx) => (
                  <div
                    key={sIdx}
                    className="rounded-2xl border border-[var(--border-color)] overflow-hidden bg-[#0d1117] text-slate-100 flex flex-col max-h-[55vh]"
                  >
                    <div className="px-3.5 py-2 bg-slate-900 border-b border-slate-800 flex items-center justify-between text-xs">
                      <span className="font-bold truncate">{side.label}</span>
                      <span className="text-[10.5px] font-mono text-rose-300">
                        {side.matched.size}/{side.lines.length} linha(s) idêntica(s)
                      </span>
                    </div>
                    <div className="flex-1 overflow-y-auto p-2 font-mono text-[11px] leading-relaxed">
                      {side.lines.length === 0 ? (
                        <div className="p-4 text-slate-500 italic text-center">
                          Nenhuma instrução SQL respondida encontrada.
                        </div>
                      ) : (
                        side.lines.map((ln, idx) => {
                          const isSame = side.matched.has(idx);
                          const isBlank = ln.trim() === '';
                          return (
                            <div
                              key={idx}
                              className={`flex items-start px-1.5 rounded-sm ${
                                isSame ? 'bg-rose-500/20 border-l-2 border-l-rose-400' : ''
                              }`}
                            >
                              <span className="w-9 shrink-0 select-none text-right pr-2.5 text-slate-500 border-r border-slate-800/80">
                                {idx + 1}
                              </span>
                              <pre className="flex-1 pl-2.5 whitespace-pre-wrap break-words font-mono">
                                {isBlank ? (
                                  <span className="text-slate-600 text-[10px]">↵ linha em branco</span>
                                ) : (
                                  ln
                                )}
                              </pre>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-[var(--border-color)] bg-[var(--bg-secondary)]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-primary)] text-[var(--text-primary)] uppercase text-[10px] font-bold border-b border-[var(--border-color)]">
                  <tr>
                    <th className="px-3 py-3 text-center">#</th>
                    <th className="px-4 py-3">Aluno</th>
                    <th className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <FileText size={13} className="text-purple-400" />
                        <span>Arquivo Completo (Enunciados + Brancos + Respostas)</span>
                      </div>
                    </th>
                    <th className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <CopyCheck size={13} className="text-rose-400" />
                        <span>Somente Conteúdo das Respostas SQL</span>
                      </div>
                    </th>
                    <th className="px-3 py-3 text-right whitespace-nowrap">Comparar</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-color)]">
                  {filteredAndSortedRows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-xs text-[var(--text-muted)]">
                        Nenhum aluno encontrado para o filtro aplicado.
                      </td>
                    </tr>
                  ) : (
                    filteredAndSortedRows.map((row, idx) => {
                      const fullBest = row.fullFileBestMatch;
                      const ansBest = row.answersOnlyBestMatch;
                      const fullScore = fullBest?.fullFileSimilarity ?? 0;
                      const ansScore = ansBest?.answersOnlySimilarity ?? 0;

                      return (
                        <tr
                          key={row.studentUid}
                          className="even:bg-[var(--bg-primary)]/40 hover:bg-[var(--bg-hover)] transition-colors"
                        >
                          <td className="px-3 py-2.5 text-center font-mono text-[var(--text-muted)]">
                            {idx + 1}
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="font-semibold text-[var(--text-primary)]">{row.studentName}</div>
                            <div className="font-mono text-[10px] text-[var(--text-muted)]">
                              {row.studentEmail} • {row.totalFullLines} ln arquivo / {row.totalAnswerLines} ln SQL
                            </div>
                          </td>
                          <td className="px-4 py-2.5">
                            {fullBest ? (
                              <button
                                type="button"
                                onClick={() => handleOpenCompare(row, 'fullFile')}
                                className="text-left group cursor-pointer"
                                title="Clique para comparar o arquivo completo lado a lado"
                              >
                                <div className="flex items-center gap-2">
                                  <span
                                    className={`px-2 py-0.5 rounded-md border font-mono font-bold text-[11px] ${getSimilarityBadgeClass(
                                      fullScore
                                    )}`}
                                  >
                                    {fullScore.toFixed(1)}%
                                  </span>
                                  <span className="font-semibold text-[var(--text-primary)] group-hover:underline">
                                    {fullBest.targetName}
                                  </span>
                                </div>
                                <div className="text-[10px] text-[var(--text-muted)] mt-0.5">
                                  {fullBest.identicalFullLinesCount} linha(s) idêntica(s) no arquivo completo
                                </div>
                              </button>
                            ) : (
                              <span className="text-[var(--text-muted)]">—</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5">
                            {!row.hasAnswers ? (
                              <span className="px-2 py-0.5 rounded-md bg-zinc-500/15 text-[var(--text-muted)] text-[10.5px] font-semibold">
                                Sem respostas SQL
                              </span>
                            ) : ansBest ? (
                              <button
                                type="button"
                                onClick={() => handleOpenCompare(row, 'answersOnly')}
                                className="text-left group cursor-pointer"
                                title="Clique para comparar somente as respostas SQL lado a lado"
                              >
                                <div className="flex items-center gap-2">
                                  <span
                                    className={`px-2 py-0.5 rounded-md border font-mono font-bold text-[11px] ${getSimilarityBadgeClass(
                                      ansScore
                                    )}`}
                                  >
                                    {ansScore.toFixed(1)}%
                                  </span>
                                  <span className="font-semibold text-[var(--text-primary)] group-hover:underline">
                                    {ansBest.targetName}
                                  </span>
                                </div>
                                <div className="text-[10px] text-[var(--text-muted)] mt-0.5">
                                  {ansBest.identicalAnswerLinesCount} linha(s) de resposta idêntica(s)
                                </div>
                              </button>
                            ) : (
                              <span className="text-[var(--text-muted)]">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleOpenCompare(row, 'answersOnly')}
                              disabled={!ansBest && !fullBest}
                              className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/35 text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 transition-colors disabled:opacity-40"
                            >
                              <FileSearch size={12} />
                              <span>Comparar</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
