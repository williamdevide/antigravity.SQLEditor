import React, { useMemo, useState, useEffect } from 'react';
import {
  ShieldAlert,
  FileSearch,
  CopyCheck,
  Search,
  X,
  ArrowLeftRight,
  FileText,
  Printer,
  Plus,
  Users,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import {
  analyzeExamPlagiarism,
  computePairwisePlagiarismDiff,
  getPlagiarismRiskLevel,
  rankAllPeersForStudent,
  type PlagiarismRiskLevel,
  type StudentPlagiarismRow,
} from '../utils/examPlagiarismDetector';
import { compareNamesPtBr, formatStudentDisplayName } from '../utils/studentNameFormatter';
import type { ExamProcessForAnalytics } from '../utils/examAnalytics';
import type { SavedScriptItem } from '../types';

interface ExamPlagiarismModalProps {
  examProcess: ExamProcessForAnalytics;
  className: string;
  examTemplateSql?: string;
  initialStudentUid?: string | null;
  onClose: () => void;
}

type PlagiarismSortBy = 'peak_desc' | 'answers_desc' | 'full_desc' | 'alpha';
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
  examTemplateSql,
  initialStudentUid,
  onClose,
}) => {
  const [sortBy, setSortBy] = useState<PlagiarismSortBy>('peak_desc');
  const [filterMode, setFilterMode] = useState<PlagiarismFilterMode>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedPair, setSelectedPair] = useState<{
    studentAUid: string;
    studentBUid: string;
  } | null>(null);
  const [pinnedCompareUids, setPinnedCompareUids] = useState<string[]>([]);
  const [diffViewMode, setDiffViewMode] = useState<'answersOnly' | 'fullFile'>('answersOnly');

  const report = useMemo(
    () => analyzeExamPlagiarism(examProcess, examTemplateSql),
    [examProcess, examTemplateSql]
  );

  const submissionList = useMemo(
    () =>
      examProcess.studentGroups
        .map((grp) => ({
          uid: grp.studentUid,
          name: formatStudentDisplayName(grp.studentName, grp.studentEmail),
          email: grp.studentEmail || '',
          submission: grp.latest,
        }))
        .sort((a, b) => compareNamesPtBr(a.name, b.name)),
    [examProcess.studentGroups]
  );

  const submissionByUid = useMemo(() => {
    const map = new Map<string, { uid: string; name: string; email: string; submission: SavedScriptItem }>();
    submissionList.forEach((it) => map.set(it.uid, it));
    return map;
  }, [submissionList]);

  // Se o professor abriu diretamente a partir da prova de um aluno X, abre o comparador focado nele
  useEffect(() => {
    if (!initialStudentUid || submissionList.length < 2) return;
    const baseRow = report.rows.find((r) => r.studentUid === initialStudentUid);
    const fallbackPeer = submissionList.find((s) => s.uid !== initialStudentUid)?.uid || '';
    const bestPeerUid =
      baseRow?.answersOnlyBestMatch?.targetUid ||
      baseRow?.fullFileBestMatch?.targetUid ||
      fallbackPeer;
    if (bestPeerUid) {
      setSelectedPair({ studentAUid: initialStudentUid, studentBUid: bestPeerUid });
      setPinnedCompareUids([bestPeerUid]);
      setDiffViewMode('answersOnly');
    }
  }, [initialStudentUid, report.rows, submissionList]);

  // Lista todos os colegas ranqueados para o Aluno X selecionado no comparador livre
  const rankedPeersForX = useMemo(() => {
    if (!selectedPair?.studentAUid) return [];
    return rankAllPeersForStudent(examProcess, selectedPair.studentAUid, examTemplateSql);
  }, [examProcess, selectedPair?.studentAUid, examTemplateSql]);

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
    } else if (sortBy === 'answers_desc') {
      sorted.sort((a, b) => {
        const diff =
          (b.answersOnlyBestMatch?.answersOnlySimilarity ?? 0) -
          (a.answersOnlyBestMatch?.answersOnlySimilarity ?? 0);
        if (Math.abs(diff) > 0.05) return diff;
        return compareNamesPtBr(a.studentName, b.studentName);
      });
    } else {
      sorted.sort((a, b) => {
        const pb = Math.max(
          b.answersOnlyBestMatch?.answersOnlySimilarity ?? 0,
          b.fullFileBestMatch?.fullFileSimilarity ?? 0
        );
        const pa = Math.max(
          a.answersOnlyBestMatch?.answersOnlySimilarity ?? 0,
          a.fullFileBestMatch?.fullFileSimilarity ?? 0
        );
        if (Math.abs(pb - pa) > 0.05) return pb - pa;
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
      itemB.submission.content || '',
      {
        examTemplateSql,
        submissionA: itemA.submission,
        submissionB: itemB.submission,
      }
    );
    return { itemA, itemB, diff };
  }, [selectedPair, submissionByUid, examTemplateSql]);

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
    const extraPeer =
      preferredMode === 'fullFile'
        ? row.answersOnlyBestMatch?.targetUid
        : row.fullFileBestMatch?.targetUid;
    const pins = [match.targetUid];
    if (extraPeer && extraPeer !== match.targetUid) pins.push(extraPeer);
    setPinnedCompareUids(pins);
  };

  const handleOpenFreeComparator = () => {
    if (report.rows.length >= 2) {
      handleOpenCompare(report.rows[0], 'answersOnly');
    } else if (submissionList.length >= 2) {
      setSelectedPair({
        studentAUid: submissionList[0].uid,
        studentBUid: submissionList[1].uid,
      });
      setPinnedCompareUids([submissionList[1].uid]);
    }
  };

  const handleChangeStudentX = (newUidX: string) => {
    const rowX = report.rows.find((r) => r.studentUid === newUidX);
    const fallbackY = submissionList.find((s) => s.uid !== newUidX)?.uid || '';
    const bestY =
      rowX?.answersOnlyBestMatch?.targetUid ||
      rowX?.fullFileBestMatch?.targetUid ||
      fallbackY;
    setSelectedPair({ studentAUid: newUidX, studentBUid: bestY });
    setPinnedCompareUids(bestY ? [bestY] : []);
  };

  const handleSelectOrPinY = (newUidY: string) => {
    if (!selectedPair) return;
    setSelectedPair({ studentAUid: selectedPair.studentAUid, studentBUid: newUidY });
    setPinnedCompareUids((prev) => (prev.includes(newUidY) ? prev : [...prev, newUidY]));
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
        const fullMatch = r.fullFileBestMatch;
        const ansMatch = r.answersOnlyBestMatch;
        const fullScore = fullMatch?.fullFileSimilarity ?? 0;
        const ansScore = ansMatch?.answersOnlySimilarity ?? 0;
        const fullColor = fullScore >= 85 ? '#dc2626' : fullScore >= 70 ? '#d97706' : '#0f172a';
        const ansColor = ansScore >= 85 ? '#dc2626' : ansScore >= 70 ? '#d97706' : '#0f172a';
        const qList = (ansMatch?.exactMatchedQuestions || []).map((q) => `Q${q}`).join(', ');
        return `
          <tr>
            <td style="text-align:center;">${i + 1}</td>
            <td><strong>${esc(r.studentName)}</strong><br/><small style="color:#64748b;">${esc(r.studentEmail)}</small></td>
            <td style="color:${fullColor};font-weight:700;">
              ${fullScore.toFixed(1)}%
              <br/><small style="color:#475569;font-weight:400;">Mais próximo: ${esc(fullMatch?.targetName || '—')} (${fullMatch?.sameExactLineContentCount ?? 0} mesma linha / ${fullMatch?.structuralMatchesCount ?? 0} estrut.)</small>
            </td>
            <td style="color:${ansColor};font-weight:700;">
              ${r.hasAnswers ? `${ansScore.toFixed(1)}%` : 'Sem respostas'}
              <br/><small style="color:#475569;font-weight:400;">Mais próximo: ${esc(ansMatch?.targetName || '—')} (${ansMatch?.exactMatchCount ?? 0} exatas, ${ansMatch?.nearExactMatchCount ?? 0} quase${qList ? ` • ${qList}` : ''})</small>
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
      <h1>Auditoria de Plágio e Origem de Arquivo • ${esc(report.examLabel)}</h1>
      <div class="sub">Turma: <strong>${esc(className)}</strong> • Enunciados desconsiderados na % de Arquivo Completo • Emitido em: ${new Date().toLocaleString('pt-BR')}</div>
    </div>
    <button class="no-print" onclick="window.print()" style="padding:8px 14px;background:#e11d48;color:#fff;border:none;border-radius:8px;font-weight:700;cursor:pointer;">Imprimir / Salvar PDF</button>
  </div>
  <div class="kpis">
    <div class="kpi"><div class="kpi-l">Alunos Analisados</div><div class="kpi-v">${report.analyzedStudentsCount}</div></div>
    <div class="kpi"><div class="kpi-l">Crítico (≥85%)</div><div class="kpi-v" style="color:#dc2626;">${report.criticalCount}</div></div>
    <div class="kpi"><div class="kpi-l">Alto (70–84%)</div><div class="kpi-v" style="color:#d97706;">${report.highCount}</div></div>
    <div class="kpi"><div class="kpi-l">Média Resposta a Resposta</div><div class="kpi-v">${report.averageAnswersSimilarity.toFixed(1)}%</div></div>
    <div class="kpi"><div class="kpi-l">Média Origem de Arquivo</div><div class="kpi-v">${report.averageFullFileSimilarity.toFixed(1)}%</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="text-align:center;">#</th>
        <th>Aluno</th>
        <th>Origem / Arquivo Completo (sem enunciados na %)</th>
        <th>Somente Conteúdo — Resposta a Resposta</th>
        <th style="text-align:center;">Risco</th>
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
    <div className="teacher-theme-scope fixed inset-0 z-[100010] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 animate-in fade-in duration-150">
      <div className="bg-[var(--bg-surface)] border border-rose-500/40 rounded-3xl w-full max-w-6xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Cabeçalho */}
        <div className="px-6 py-4 border-b border-[var(--border-color)] flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-secondary)]/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-rose-500/15 text-rose-400 border border-rose-500/35 flex items-center justify-center shrink-0">
              <ShieldAlert size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-[var(--text-primary)] truncate">
                Detector de Plágio &amp; Origem de Arquivo • {report.examLabel}
              </h3>
              <p className="text-[11px] text-[var(--text-muted)]">
                Turma: <strong className="text-[var(--text-primary)]">{className}</strong> •{' '}
                <strong>Arquivo Completo</strong> desconsidera enunciados na % (rastreando linha/espaços) •{' '}
                <strong>Somente Conteúdo</strong> compara resposta a resposta
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!selectedPair && submissionList.length >= 2 && (
              <button
                type="button"
                onClick={handleOpenFreeComparator}
                className="px-3 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 shadow"
              >
                <Users size={14} />
                <span>Comparar Aluno X × Y / Z</span>
              </button>
            )}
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
            <div className="text-[10px] font-bold uppercase text-[var(--text-muted)]">Média Resp. a Resp.</div>
            <div className="text-base font-black text-sky-400 mt-0.5">
              {report.averageAnswersSimilarity.toFixed(1)}%
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)]">
            <div className="text-[10px] font-bold uppercase text-[var(--text-muted)]">Média Origem Arquivo</div>
            <div className="text-base font-black text-[var(--accent-yellow)] mt-0.5">
              {report.averageFullFileSimilarity.toFixed(1)}%
            </div>
          </div>
        </div>

        {/* Filtros e ordenação (na lista geral) */}
        {!selectedPair && (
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
                <option value="peak_desc">Ordenar: Maior Risco Geral</option>
                <option value="answers_desc">Ordenar: Maior % Resposta a Resposta</option>
                <option value="full_desc">Ordenar: Maior % Origem de Arquivo</option>
                <option value="alpha">Ordenar: Alfabética (A–Z)</option>
              </select>
            </div>
          </div>
        )}

        {/* Corpo: Comparador Livre X × Y/Z ou Lista Geral */}
        <div className="flex-1 min-h-0 overflow-y-auto p-6">
          {report.analyzedStudentsCount < 2 ? (
            <div className="p-10 text-center rounded-2xl border border-dashed border-[var(--border-color)] text-xs text-[var(--text-muted)]">
              São necessárias pelo menos 2 entregas de alunos diferentes para executar a verificação cruzada de plágio.
            </div>
          ) : pairComparisonData ? (
            <div className="space-y-4">
              {/* Seletores livres: Aluno X vs Aluno Y / Z */}
              <div className="p-4 rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-color)] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedPair(null)}
                      className="px-3 py-1.5 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-color)] text-xs font-bold text-[var(--text-primary)] cursor-pointer"
                    >
                      ← Lista Geral
                    </button>

                    <div className="flex items-center gap-1.5 text-xs">
                      <span className="font-bold text-[var(--text-muted)] uppercase text-[10px]">Aluno X:</span>
                      <select
                        value={pairComparisonData.itemA.uid}
                        onChange={(e) => handleChangeStudentX(e.target.value)}
                        className="px-2.5 py-1.5 rounded-xl border border-sky-500/40 bg-[var(--bg-surface)] text-xs font-bold text-[var(--text-primary)] cursor-pointer"
                      >
                        {submissionList.map((st) => (
                          <option key={st.uid} value={st.uid}>
                            {st.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <ArrowLeftRight size={15} className="text-rose-400 shrink-0" />

                    <div className="flex items-center gap-1.5 text-xs">
                      <span className="font-bold text-[var(--text-muted)] uppercase text-[10px]">Comparar com Y:</span>
                      <select
                        value={pairComparisonData.itemB.uid}
                        onChange={(e) => handleSelectOrPinY(e.target.value)}
                        className="px-2.5 py-1.5 rounded-xl border border-rose-500/40 bg-[var(--bg-surface)] text-xs font-bold text-[var(--text-primary)] cursor-pointer max-w-[320px]"
                      >
                        {rankedPeersForX.map((peer) => (
                          <option key={peer.targetUid} value={peer.targetUid}>
                            {peer.targetName} — Resp: {peer.answersOnlySimilarity.toFixed(1)}% ({peer.exactMatchCount}ex) | Arq: {peer.fullFileSimilarity.toFixed(1)}%
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Alternador dos 2 modos de visualização */}
                  <div className="inline-flex rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setDiffViewMode('answersOnly')}
                      className={`px-3 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                        diffViewMode === 'answersOnly'
                          ? 'bg-rose-600 text-white shadow'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      Somente Conteúdo (Resposta a Resposta)
                    </button>
                    <button
                      type="button"
                      onClick={() => setDiffViewMode('fullFile')}
                      className={`px-3 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                        diffViewMode === 'fullFile'
                          ? 'bg-purple-600 text-white shadow'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      Rastreio de Arquivo (Linha a Linha)
                    </button>
                  </div>
                </div>

                {/* Chips rápidos para alternar entre múltiplos suspeitos Y, Z... do Aluno X */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-color)]/60">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10.5px] font-bold text-[var(--text-muted)] mr-1">
                      Comparações rápidas de {pairComparisonData.itemA.name}:
                    </span>
                    {rankedPeersForX.slice(0, 5).map((peer) => {
                      const active = peer.targetUid === pairComparisonData.itemB.uid;
                      const pinned = pinnedCompareUids.includes(peer.targetUid);
                      const peak = Math.max(peer.answersOnlySimilarity, peer.fullFileSimilarity);
                      return (
                        <button
                          key={peer.targetUid}
                          type="button"
                          onClick={() => handleSelectOrPinY(peer.targetUid)}
                          className={`px-2 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer inline-flex items-center gap-1.5 transition ${
                            active
                              ? 'bg-rose-600 text-white border-rose-500 shadow-sm'
                              : pinned
                              ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                              : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-color)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <Plus size={10} className={active ? 'hidden' : 'opacity-70'} />
                          <span>{peer.targetName.split(' ').slice(0, 2).join(' ')}</span>
                          <span className="font-mono text-[10px] opacity-90">
                            {peak.toFixed(0)}%
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`px-2.5 py-0.5 rounded-lg border text-[11px] font-bold ${getSimilarityBadgeClass(
                        pairComparisonData.diff.fullFileSimilarity
                      )}`}
                    >
                      Origem Arquivo: {pairComparisonData.diff.fullFileSimilarity.toFixed(1)}% ({pairComparisonData.diff.sameExactLineContentCount} mesma linha)
                    </span>
                    <span
                      className={`px-2.5 py-0.5 rounded-lg border text-[11px] font-bold ${getSimilarityBadgeClass(
                        pairComparisonData.diff.answersOnlySimilarity
                      )}`}
                    >
                      Resp. a Resp.: {pairComparisonData.diff.answersOnlySimilarity.toFixed(1)}% ({pairComparisonData.diff.exactMatchCount} exata(s), {pairComparisonData.diff.nearExactMatchCount} quase)
                    </span>
                  </div>
                </div>
              </div>

              {/* Visão 1: Somente Conteúdo — Resposta a Resposta Q1..QN */}
              {diffViewMode === 'answersOnly' ? (
                <div className="space-y-2.5">
                  {pairComparisonData.diff.questionComparisons.length === 0 ? (
                    <div className="p-8 text-center rounded-2xl border border-dashed border-[var(--border-color)] text-xs text-[var(--text-muted)]">
                      Nenhuma resposta SQL estruturada encontrada para comparar entre estes dois alunos.
                    </div>
                  ) : (
                    pairComparisonData.diff.questionComparisons.map((qc) => {
                      const statusBadge =
                        qc.status === 'exact'
                          ? 'bg-rose-500/20 text-rose-300 border-rose-500/45'
                          : qc.status === 'near_exact'
                          ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                          : qc.status === 'different'
                          ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/35'
                          : 'bg-zinc-500/15 text-[var(--text-muted)] border-[var(--border-color)]';
                      const statusText =
                        qc.status === 'exact'
                          ? 'Idêntica (100%)'
                          : qc.status === 'near_exact'
                          ? `Quase Idêntica (${qc.similarity.toFixed(1)}%)`
                          : qc.status === 'different'
                          ? `Diferente (${qc.similarity.toFixed(1)}%)`
                          : 'Sem resposta em um dos alunos';

                      return (
                        <div
                          key={qc.questionNumber}
                          className={`p-3 rounded-2xl border ${
                            qc.status === 'exact'
                              ? 'border-rose-500/45 bg-rose-500/5'
                              : qc.status === 'near_exact'
                              ? 'border-amber-500/40 bg-amber-500/5'
                              : 'border-[var(--border-color)] bg-[var(--bg-primary)]/50'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                            <span className="text-xs font-black text-[var(--text-primary)]">
                              Questão #{qc.questionNumber}
                            </span>
                            <span className={`px-2.5 py-0.5 rounded-full border text-[10.5px] font-bold inline-flex items-center gap-1 ${statusBadge}`}>
                              {qc.status === 'exact' ? <AlertCircle size={11} /> : qc.status === 'different' ? <CheckCircle2 size={11} /> : null}
                              {statusText}
                            </span>
                          </div>
                          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                            {[
                              { who: pairComparisonData.itemA.name, sql: qc.sqlA },
                              { who: pairComparisonData.itemB.name, sql: qc.sqlB },
                            ].map((side, idx) => (
                              <div
                                key={idx}
                                className="rounded-xl border border-slate-800 bg-[#0d1117] text-slate-100 p-2.5 font-mono text-[11px]"
                              >
                                <div className="text-[10px] font-sans font-bold text-slate-400 mb-1 truncate">
                                  {side.who}
                                </div>
                                <pre className="whitespace-pre-wrap break-words">
                                  {side.sql || <span className="italic text-slate-500">(Em branco)</span>}
                                </pre>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              ) : (
                /* Visão 2: Rastreio de Arquivo Completo (sem contar enunciados na %) */
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center gap-3 px-3 py-2 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] text-[11px]">
                    <span className="font-bold text-[var(--text-secondary)]">Legenda de Rastreio:</span>
                    <span className="inline-flex items-center gap-1.5 text-rose-400 font-semibold">
                      <span className="w-2.5 h-2.5 rounded-sm bg-rose-500/60" /> Mesma linha exata
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-amber-400 font-semibold">
                      <span className="w-2.5 h-2.5 rounded-sm bg-amber-500/60" /> Mesmo código em outra linha
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-sky-400 font-semibold">
                      <span className="w-2.5 h-2.5 rounded-sm bg-sky-500/50" /> Espaço / linha em branco coincidente
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-[var(--text-muted)]">
                      <span className="w-2.5 h-2.5 rounded-sm bg-slate-700" /> Enunciado (ignorado na %)
                    </span>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    {[
                      {
                        label: pairComparisonData.itemA.name,
                        lines: pairComparisonData.diff.annotatedFullLinesA,
                      },
                      {
                        label: pairComparisonData.itemB.name,
                        lines: pairComparisonData.diff.annotatedFullLinesB,
                      },
                    ].map((side, sIdx) => (
                      <div
                        key={sIdx}
                        className="rounded-2xl border border-[var(--border-color)] overflow-hidden bg-[#0d1117] text-slate-100 flex flex-col max-h-[55vh]"
                      >
                        <div className="px-3.5 py-2 bg-slate-900 border-b border-slate-800 flex items-center justify-between text-xs">
                          <span className="font-bold truncate">{side.label}</span>
                          <span className="text-[10.5px] font-mono text-rose-300">
                            {side.lines.filter((l) => l.matchType === 'exact_same_line').length} na mesma linha
                          </span>
                        </div>
                        <div className="flex-1 overflow-y-auto p-2 font-mono text-[11px] leading-relaxed">
                          {side.lines.map((ln) => {
                            const rowBg =
                              ln.matchType === 'exact_same_line'
                                ? 'bg-rose-500/20 border-l-2 border-l-rose-400'
                                : ln.matchType === 'exact_shifted'
                                ? 'bg-amber-500/15 border-l-2 border-l-amber-400'
                                : ln.matchType === 'blank_same_pos'
                                ? 'bg-sky-500/10 border-l-2 border-l-sky-400/60'
                                : ln.matchType === 'prompt_ignored'
                                ? 'opacity-45'
                                : '';
                            return (
                              <div key={ln.lineNumber} className={`flex items-start px-1.5 rounded-sm ${rowBg}`}>
                                <span className="w-9 shrink-0 select-none text-right pr-2.5 text-slate-500 border-r border-slate-800/80">
                                  {ln.lineNumber}
                                </span>
                                <pre className="flex-1 pl-2.5 whitespace-pre-wrap break-words font-mono">
                                  {ln.kind === 'blank' ? (
                                    <span className="text-slate-600 text-[10px]">
                                      ↵ linha em branco {ln.matchType === 'blank_same_pos' ? '(mesma posição)' : ''}
                                    </span>
                                  ) : (
                                    ln.text
                                  )}
                                </pre>
                                {ln.counterpartLineNumber && ln.matchType === 'exact_shifted' && (
                                  <span className="text-[9.5px] text-amber-300 shrink-0 ml-1">
                                    ↔L{ln.counterpartLineNumber}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Lista Geral */
            <div className="overflow-x-auto rounded-2xl border border-[var(--border-color)] bg-[var(--bg-secondary)]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-primary)] text-[var(--text-primary)] uppercase text-[10px] font-bold border-b border-[var(--border-color)]">
                  <tr>
                    <th className="px-3 py-3 text-center">#</th>
                    <th className="px-4 py-3">Aluno</th>
                    <th className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <FileText size={13} className="text-purple-400" />
                        <span>Origem / Arquivo Completo (sem enunciados na %)</span>
                      </div>
                    </th>
                    <th className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <CopyCheck size={13} className="text-rose-400" />
                        <span>Somente Conteúdo (Resposta a Resposta)</span>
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
                              {row.studentEmail} • {row.totalContentLines} ln código / {row.totalAnswerQuestions} quest.
                            </div>
                          </td>
                          <td className="px-4 py-2.5">
                            {fullBest ? (
                              <button
                                type="button"
                                onClick={() => handleOpenCompare(row, 'fullFile')}
                                className="text-left group cursor-pointer"
                                title="Clique para rastrear posição de linhas e espaçamentos"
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
                                  {fullBest.sameExactLineContentCount} na mesma linha • {fullBest.structuralMatchesCount} marcação/espaço igual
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
                                title="Clique para comparar resposta a resposta (Q1..QN)"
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
                                  {ansBest.exactMatchCount} exata(s) + {ansBest.nearExactMatchCount} quase
                                  {ansBest.exactMatchedQuestions.length > 0
                                    ? ` (${ansBest.exactMatchedQuestions.map((q) => `Q${q}`).join(', ')})`
                                    : ''}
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
