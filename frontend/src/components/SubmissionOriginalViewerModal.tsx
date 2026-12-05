import React, { useMemo, useState, useEffect } from 'react';
import {
  X,
  FileCode2,
  Scissors,
  Eye,
  EyeOff,
  Check,
  Copy,
  RotateCcw,
  Sparkles,
  Crosshair,
  Ban,
  PlusCircle,
  Loader2,
  AlertTriangle,
  Minus,
  Plus,
  ShieldAlert,
} from 'lucide-react';
import type {
  AutoGradeDetails,
  AutoGradeQuestionCut,
  AutoGradeStrictness,
  GradingCriteriaConfigDoc,
  SavedScriptItem,
} from '../types';
import {
  AUTO_GRADE_STRICTNESS_META,
  autoGradeStudentSubmission,
  previewSubmissionQuestionCuts,
  selectRelevantSetupScripts,
} from '../services/autoGraderService';
import {
  getCachedGradingCriteriaConfigSync,
  getGradingCriteriaConfig,
} from '../services/gradingConfigService';
import { formatScorePoints } from '../utils/gradingCriteriaConfig';

interface SubmissionOriginalViewerModalProps {
  submission: SavedScriptItem;
  classExams: SavedScriptItem[];
  classDatabaseScripts: SavedScriptItem[];
  examMaxScore?: number;
  criteriaConfig?: GradingCriteriaConfigDoc | null;
  onClose: () => void;
  onOpenPlagiarismForStudent?: (studentUid: string) => void;
  onApplyCutsAndRegrade?: (params: {
    submission: SavedScriptItem;
    cuts: AutoGradeQuestionCut[];
    answerKeySql: string;
    strictness: AutoGradeStrictness;
    result: AutoGradeDetails;
    hasManualCuts: boolean;
  }) => Promise<void>;
}

const CUT_PALETTE = [
  { border: 'border-l-cyan-400', bg: 'bg-cyan-500/10', badge: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40' },
  { border: 'border-l-emerald-400', bg: 'bg-emerald-500/10', badge: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' },
  { border: 'border-l-amber-400', bg: 'bg-amber-500/10', badge: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  { border: 'border-l-sky-400', bg: 'bg-sky-500/10', badge: 'bg-sky-500/20 text-sky-300 border-sky-500/40' },
  { border: 'border-l-rose-400', bg: 'bg-rose-500/10', badge: 'bg-rose-500/20 text-rose-300 border-rose-500/40' },
  { border: 'border-l-indigo-400', bg: 'bg-indigo-500/10', badge: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40' },
  { border: 'border-l-teal-400', bg: 'bg-teal-500/10', badge: 'bg-teal-500/20 text-teal-300 border-teal-500/40' },
  { border: 'border-l-orange-400', bg: 'bg-orange-500/10', badge: 'bg-orange-500/20 text-orange-300 border-orange-500/40' },
  { border: 'border-l-lime-400', bg: 'bg-lime-500/10', badge: 'bg-lime-500/20 text-lime-300 border-lime-500/40' },
  { border: 'border-l-pink-400', bg: 'bg-pink-500/10', badge: 'bg-pink-500/20 text-pink-300 border-pink-500/40' },
];

const CUT_SOURCE_LABELS: Record<string, string> = {
  manual: 'Manual',
  anchor: 'Âncora',
  semantic: 'Semântica',
  bottom: 'Bloco Final',
  positional: 'Posicional',
  empty: 'Vazia',
};

export const SubmissionOriginalViewerModal: React.FC<SubmissionOriginalViewerModalProps> = ({
  submission,
  classExams,
  classDatabaseScripts,
  examMaxScore,
  criteriaConfig: providedCriteriaConfig,
  onClose,
  onOpenPlagiarismForStudent,
  onApplyCutsAndRegrade,
}) => {
  const normalizedContent = useMemo(
    () => (submission.content || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n'),
    [submission.content]
  );
  const lines = useMemo(() => normalizedContent.split('\n'), [normalizedContent]);
  const totalLines = Math.max(1, lines.length);

  // Seleciona automaticamente a prova/gabarito correspondente à entrega
  const defaultExamId = useMemo(() => {
    if (!classExams || classExams.length === 0) return '';
    const cleanTitle = (submission.title || '').replace(/^\[Entrega(?:\s+Manual)?\]\s*/i, '').trim().toLowerCase();
    const byExact = classExams.find((e) => e.title.trim().toLowerCase() === cleanTitle);
    if (byExact) return byExact.id;
    const byPartial = classExams.find((e) => {
      const et = e.title.trim().toLowerCase();
      return et && cleanTitle && (cleanTitle.includes(et) || et.includes(cleanTitle));
    });
    if (byPartial) return byPartial.id;
    const withKey = classExams.find((e) => (e.answerKeySql || '').trim().length > 0);
    return withKey?.id || classExams[0].id;
  }, [classExams, submission.title]);

  const [selectedExamId, setSelectedExamId] = useState<string>(defaultExamId);
  const [strictness, setStrictness] = useState<AutoGradeStrictness>(
    submission.autoGradeDetails?.strictness || 'normal'
  );
  // Por padrão inicia DESLIGADO para exibir a entrega original inteira sem separações
  const [showCuts, setShowCuts] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [isApplying, setIsApplying] = useState<boolean>(false);
  const [applyError, setApplyError] = useState<string>('');

  const selectedExam = useMemo(
    () => classExams.find((e) => e.id === selectedExamId) || null,
    [classExams, selectedExamId]
  );

  const fallbackAnswerKeyFromDetails = useMemo(() => {
    const items = submission.autoGradeDetails?.items || [];
    const expectedList = items.map((it) => (it.expectedSqlClean || '').trim()).filter(Boolean);
    return expectedList.join(';\n');
  }, [submission.autoGradeDetails]);

  const activeAnswerKeySql = useMemo(() => {
    const fromExam = (selectedExam?.answerKeySql || '').trim();
    return fromExam || fallbackAnswerKeyFromDetails;
  }, [selectedExam, fallbackAnswerKeyFromDetails]);

  const activeTemplateSql = selectedExam?.content || '';

  const relevantSetupScripts = useMemo(
    () =>
      selectRelevantSetupScripts(
        classDatabaseScripts.map((m) => m.content),
        [activeAnswerKeySql, activeTemplateSql, normalizedContent]
      ),
    [classDatabaseScripts, activeAnswerKeySql, activeTemplateSql, normalizedContent]
  );

  // Calcula os cortes automáticos de forma preguiçosa (apenas quando o flag showCuts estiver ligado)
  const initialAutoDetails = useMemo(() => {
    if (!showCuts) return null;
    try {
      return previewSubmissionQuestionCuts({
        studentSql: normalizedContent,
        answerKeySql: activeAnswerKeySql,
        setupDatabaseScripts: relevantSetupScripts,
        strictness,
        examTemplateSql: activeTemplateSql,
      });
    } catch (err) {
      console.error('[SubmissionOriginalViewer] Erro ao pré-visualizar cortes:', err);
      return null;
    }
  }, [showCuts, normalizedContent, activeAnswerKeySql, relevantSetupScripts, strictness, activeTemplateSql]);

  const savedCutsFallback = useMemo<AutoGradeQuestionCut[]>(() => {
    if (
      submission.autoGradeDetails?.questionCuts &&
      submission.autoGradeDetails.questionCuts.length > 0
    ) {
      return submission.autoGradeDetails.questionCuts.map((c) => ({ ...c }));
    }
    if (submission.autoGradeDetails?.items && submission.autoGradeDetails.items.length > 0) {
      return submission.autoGradeDetails.items.map((it, idx) => ({
        questionIndex: idx,
        questionNumber: idx + 1,
        label: it.label || `Questão #${idx + 1}`,
        startLine: it.sourceStartLine ?? null,
        endLine: it.sourceEndLine ?? null,
        source: it.cutSource || 'empty',
      }));
    }
    return [];
  }, [submission.autoGradeDetails]);

  const [draftCuts, setDraftCuts] = useState<AutoGradeQuestionCut[]>(() =>
    submission.autoGradeDetails?.hasManualCuts ? savedCutsFallback : []
  );
  const [cutsWereEditedManually, setCutsWereEditedManually] = useState<boolean>(
    Boolean(submission.autoGradeDetails?.hasManualCuts)
  );
  const [activePickQuestionIdx, setActivePickQuestionIdx] = useState<number | null>(null);
  const [pickStartLine, setPickStartLine] = useState<number | null>(null);
  const [focusedQuestionIdx, setFocusedQuestionIdx] = useState<number | null>(null);

  // Popula os cortes automaticamente ao ligar o flag (ou ao trocar prova sem cortes manuais ativos)
  useEffect(() => {
    if (!showCuts) return;
    if (cutsWereEditedManually && draftCuts.length > 0) return;
    if (initialAutoDetails?.questionCuts && initialAutoDetails.questionCuts.length > 0) {
      setDraftCuts(initialAutoDetails.questionCuts.map((c) => ({ ...c })));
      return;
    }
    if (draftCuts.length === 0 && savedCutsFallback.length > 0) {
      setDraftCuts(savedCutsFallback.map((c) => ({ ...c })));
    }
  }, [showCuts, initialAutoDetails, cutsWereEditedManually, draftCuts.length, savedCutsFallback]);

  const effectiveMaxScore = useMemo(() => {
    if (typeof examMaxScore === 'number' && Number.isFinite(examMaxScore) && examMaxScore > 0) {
      return Math.round(examMaxScore * 100) / 100;
    }
    const stored = submission.autoGradeDetails?.maxScore ?? submission.examMaxScore;
    return typeof stored === 'number' && Number.isFinite(stored) && stored > 0
      ? Math.round(stored * 100) / 100
      : 100;
  }, [examMaxScore, submission.autoGradeDetails?.maxScore, submission.examMaxScore]);

  const [liveCriteriaConfig, setLiveCriteriaConfig] = useState<GradingCriteriaConfigDoc>(
    () => providedCriteriaConfig || getCachedGradingCriteriaConfigSync()
  );

  useEffect(() => {
    if (providedCriteriaConfig) {
      setLiveCriteriaConfig(providedCriteriaConfig);
      return;
    }
    let mounted = true;
    getGradingCriteriaConfig()
      .then((cfg) => {
        if (mounted) setLiveCriteriaConfig(cfg);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [providedCriteriaConfig]);

  const livePreviewDetails = useMemo<AutoGradeDetails | null>(() => {
    if (!showCuts || draftCuts.length === 0) return null;
    try {
      return autoGradeStudentSubmission({
        studentSql: normalizedContent,
        answerKeySql: activeAnswerKeySql,
        setupDatabaseScripts: relevantSetupScripts,
        strictness,
        maxScore: effectiveMaxScore,
        criteriaConfig: liveCriteriaConfig,
        gradingOrigin: 'individual',
        customQuestionCuts: draftCuts,
        examTemplateSql: activeTemplateSql,
      });
    } catch {
      return null;
    }
  }, [
    showCuts,
    activeAnswerKeySql,
    draftCuts,
    normalizedContent,
    relevantSetupScripts,
    strictness,
    effectiveMaxScore,
    liveCriteriaConfig,
    activeTemplateSql,
  ]);

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(normalizedContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Silencioso caso clipboard esteja bloqueado
    }
  };

  const handleRestoreAutomaticCuts = () => {
    if (!initialAutoDetails?.questionCuts) return;
    setDraftCuts(initialAutoDetails.questionCuts.map((c) => ({ ...c })));
    setCutsWereEditedManually(false);
    setActivePickQuestionIdx(null);
    setPickStartLine(null);
  };

  const updateCutBounds = (qIdx: number, newStart: number | null, newEnd: number | null) => {
    setDraftCuts((prev) =>
      prev.map((c) => {
        if (c.questionIndex !== qIdx) return c;
        if (newStart === null || newEnd === null) {
          return { ...c, startLine: null, endLine: null, source: 'manual' };
        }
        const clampedStart = Math.max(1, Math.min(totalLines, Math.round(newStart)));
        const clampedEnd = Math.max(clampedStart, Math.min(totalLines, Math.round(newEnd)));
        return {
          ...c,
          startLine: clampedStart,
          endLine: clampedEnd,
          source: 'manual',
        };
      })
    );
    setCutsWereEditedManually(true);
  };

  const handleAssignDefaultLines = (qIdx: number) => {
    let suggested = 1;
    for (let i = qIdx - 1; i >= 0; i--) {
      const prevCut = draftCuts.find((c) => c.questionIndex === i);
      if (prevCut?.endLine) {
        suggested = Math.min(totalLines, prevCut.endLine + 1);
        break;
      }
    }
    updateCutBounds(qIdx, suggested, suggested);
    setFocusedQuestionIdx(qIdx);
    setActivePickQuestionIdx(qIdx);
    setPickStartLine(null);
  };

  const handleLineClick = (lineNumber: number) => {
    if (!showCuts || activePickQuestionIdx === null) return;
    if (pickStartLine === null) {
      setPickStartLine(lineNumber);
      return;
    }
    const start = Math.min(pickStartLine, lineNumber);
    const end = Math.max(pickStartLine, lineNumber);
    updateCutBounds(activePickQuestionIdx, start, end);
    setFocusedQuestionIdx(activePickQuestionIdx);
    setActivePickQuestionIdx(null);
    setPickStartLine(null);
  };

  const handleApplyAndRegrade = async () => {
    if (!onApplyCutsAndRegrade) return;
    setIsApplying(true);
    setApplyError('');
    try {
      const finalResult = autoGradeStudentSubmission({
        studentSql: normalizedContent,
        answerKeySql: activeAnswerKeySql,
        setupDatabaseScripts: relevantSetupScripts,
        strictness,
        maxScore: effectiveMaxScore,
        criteriaConfig: liveCriteriaConfig,
        gradingOrigin: 'individual',
        ...(cutsWereEditedManually && draftCuts.length > 0 ? { customQuestionCuts: draftCuts } : {}),
        examTemplateSql: activeTemplateSql,
      });
      await onApplyCutsAndRegrade({
        submission,
        cuts: finalResult.questionCuts || draftCuts,
        answerKeySql: activeAnswerKeySql,
        strictness,
        result: {
          ...finalResult,
          hasManualCuts: cutsWereEditedManually,
        },
        hasManualCuts: cutsWereEditedManually,
      });
      onClose();
    } catch (err: any) {
      setApplyError(err?.message || 'Erro ao aplicar cortes e salvar recorreção.');
    } finally {
      setIsApplying(false);
    }
  };

  // Indexa quais cortes começam ou cobrem cada linha (1-based)
  const cutsByLine = useMemo(() => {
    const startMap = new Map<number, AutoGradeQuestionCut[]>();
    const lineOwnerMap = new Map<number, AutoGradeQuestionCut[]>();
    if (!showCuts) return { startMap, lineOwnerMap };

    for (const cut of draftCuts) {
      if (cut.startLine && cut.endLine) {
        const starts = startMap.get(cut.startLine) || [];
        starts.push(cut);
        startMap.set(cut.startLine, starts);

        for (let ln = cut.startLine; ln <= Math.min(totalLines, cut.endLine); ln++) {
          const owners = lineOwnerMap.get(ln) || [];
          owners.push(cut);
          lineOwnerMap.set(ln, owners);
        }
      }
    }
    return { startMap, lineOwnerMap };
  }, [showCuts, draftCuts, totalLines]);

  const scrollToQuestionLine = (cut: AutoGradeQuestionCut) => {
    setFocusedQuestionIdx(cut.questionIndex);
    if (!cut.startLine) return;
    const el = document.getElementById(`orig-viewer-line-${cut.startLine}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  return (
    <div className="teacher-theme-scope fixed inset-0 z-[100000] flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-5 animate-in fade-in duration-150">
      <div className="w-full max-w-6xl max-h-[92vh] flex flex-col rounded-2xl border border-[var(--border-color)] bg-[var(--bg-secondary)] shadow-2xl overflow-hidden">
        {/* Cabeçalho */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-[var(--border-color)] bg-[var(--bg-primary)]/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 shrink-0">
              <FileCode2 size={18} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm sm:text-base font-bold text-[var(--text-primary)] truncate">
                  Entrega Original — {submission.authorName || submission.authorEmail || 'Aluno'}
                </h2>
                {submission.autoGradeDetails?.hasManualCuts && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/35">
                    Cortes Manuais Salvos
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[var(--text-muted)] truncate">
                {submission.title} • {totalLines} linha(s) •{' '}
                {submission.submittedAt
                  ? new Date(submission.submittedAt).toLocaleString('pt-BR')
                  : 'Data não registrada'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onOpenPlagiarismForStudent && submission.authorUid && (
              <button
                type="button"
                onClick={() => onOpenPlagiarismForStudent(submission.authorUid!)}
                title="Comparar este aluno com outros colegas para verificar plágio"
                className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-rose-500/35 bg-rose-500/15 hover:bg-rose-600 text-rose-300 hover:text-white cursor-pointer flex items-center gap-1.5 transition"
              >
                <ShieldAlert size={13} />
                <span>Comparar Plágio</span>
              </button>
            )}

            {/* Flag principal para exibir/ocultar e editar cortes */}
            <button
              type="button"
              onClick={() => {
                setShowCuts((v) => !v);
                setActivePickQuestionIdx(null);
                setPickStartLine(null);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition cursor-pointer flex items-center gap-1.5 ${
                showCuts
                  ? 'bg-cyan-600 text-white border-cyan-500 shadow-sm'
                  : 'bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border-color)] hover:border-cyan-500/50'
              }`}
              title="Alterna entre a visualização limpa da entrega inteira e os cortes de separação por questão"
            >
              {showCuts ? <Eye size={14} /> : <EyeOff size={14} />}
              <Scissors size={13} />
              <span>Exibir cortes das questões</span>
              <span
                className={`ml-1 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                  showCuts ? 'bg-white text-cyan-700' : 'bg-[var(--bg-primary)] text-[var(--text-muted)]'
                }`}
              >
                {showCuts ? 'ON' : 'OFF'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleCopySql}
              className="px-2.5 py-1.5 rounded-lg text-xs font-medium border border-[var(--border-color)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer flex items-center gap-1.5 transition"
              title="Copiar texto original completo"
            >
              {copied ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
              {copied ? 'Copiado' : 'Copiar SQL'}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition"
              title="Fechar"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Barra de controles dos cortes (visível apenas quando flag está ON) */}
        {showCuts && (
          <div className="px-5 py-2.5 border-b border-[var(--border-color)] bg-[var(--bg-primary)]/40 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {classExams.length > 0 && (
                <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                  <span>Gabarito:</span>
                  <select
                    value={selectedExamId}
                    onChange={(e) => setSelectedExamId(e.target.value)}
                    className="px-2 py-1 rounded-md border border-[var(--border-color)] bg-[var(--bg-secondary)] text-[var(--text-primary)] text-xs"
                  >
                    {classExams.map((ex) => (
                      <option key={ex.id} value={ex.id}>
                        {ex.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="flex items-center gap-1 bg-[var(--bg-secondary)] p-0.5 rounded-lg border border-[var(--border-color)]">
                {(['lenient', 'normal', 'strict'] as AutoGradeStrictness[]).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setStrictness(lvl)}
                    className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer transition ${
                      strictness === lvl
                        ? 'bg-sky-500 text-slate-950'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {AUTO_GRADE_STRICTNESS_META[lvl].label}
                  </button>
                ))}
              </div>

              {initialAutoDetails && (
                <button
                  type="button"
                  onClick={handleRestoreAutomaticCuts}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-medium border border-[var(--border-color)] bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer flex items-center gap-1 transition"
                  title="Recalcula os cortes automáticos descartando ajustes manuais não aplicados"
                >
                  <RotateCcw size={12} />
                  Restaurar Automático
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {livePreviewDetails && (
                <div className="px-2.5 py-1 rounded-lg border border-emerald-500/35 bg-emerald-500/15 text-xs font-semibold text-emerald-400">
                  Prévia da Nota: {formatScorePoints(livePreviewDetails.score)} / {effectiveMaxScore} •{' '}
                  {livePreviewDetails.passedQueries}/{livePreviewDetails.totalQueries} exata(s)
                </div>
              )}

              {onApplyCutsAndRegrade && draftCuts.length > 0 && (
                <button
                  type="button"
                  onClick={handleApplyAndRegrade}
                  disabled={isApplying}
                  className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white cursor-pointer flex items-center gap-1.5 transition shadow-sm"
                >
                  {isApplying ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                  Aplicar Cortes & Recorrigir
                </button>
              )}
            </div>
          </div>
        )}

        {activePickQuestionIdx !== null && showCuts && (
          <div className="px-5 py-2 bg-cyan-600/20 border-b border-cyan-500/40 text-xs text-cyan-200 flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-medium">
              <Crosshair size={14} className="text-cyan-300" />
              {pickStartLine === null
                ? `Selecionando Questão #${activePickQuestionIdx + 1}: clique na linha INICIAL no código abaixo.`
                : `Questão #${activePickQuestionIdx + 1} iniciando na linha ${pickStartLine}. Agora clique na linha FINAL.`}
            </span>
            <button
              type="button"
              onClick={() => {
                setActivePickQuestionIdx(null);
                setPickStartLine(null);
              }}
              className="px-2 py-0.5 rounded bg-black/30 text-[11px] hover:bg-black/50 cursor-pointer transition"
            >
              Cancelar seleção
            </button>
          </div>
        )}

        {applyError && (
          <div className="px-5 py-2 bg-rose-500/15 border-b border-rose-500/35 text-xs text-rose-300 flex items-center gap-2">
            <AlertTriangle size={14} />
            {applyError}
          </div>
        )}

        {/* Área principal: editor original + painel lateral de cortes (quando flag ON) */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {/* Código Original Completo */}
          <div className="flex-1 min-h-0 overflow-y-auto bg-[#0d1117] text-slate-100 font-mono text-xs leading-relaxed p-3">
            {lines.map((lineText, idx) => {
              const lineNum = idx + 1;
              const startingCuts = cutsByLine.startMap.get(lineNum) || [];
              const owners = cutsByLine.lineOwnerMap.get(lineNum) || [];
              const primaryOwner = owners[0];
              const palette = primaryOwner
                ? CUT_PALETTE[primaryOwner.questionIndex % CUT_PALETTE.length]
                : null;
              const isFocusedLine =
                focusedQuestionIdx !== null && owners.some((o) => o.questionIndex === focusedQuestionIdx);
              const isPickHighlight = pickStartLine === lineNum;

              return (
                <React.Fragment key={lineNum}>
                  {showCuts &&
                    startingCuts.map((cut) => {
                      const p = CUT_PALETTE[cut.questionIndex % CUT_PALETTE.length];
                      const previewItem = livePreviewDetails?.items[cut.questionIndex];
                      return (
                        <div
                          key={`banner-${cut.questionIndex}`}
                          className={`my-1.5 px-3 py-1 rounded-md border flex flex-wrap items-center justify-between gap-2 font-sans text-[11px] ${p.badge}`}
                        >
                          <div className="flex items-center gap-2 font-semibold">
                            <Scissors size={12} />
                            <span>
                              {cut.label} • L{cut.startLine}–L{cut.endLine}
                            </span>
                            <span className="px-1.5 py-0.2 rounded bg-black/25 text-[10px] font-normal">
                              {CUT_SOURCE_LABELS[cut.source] || cut.source}
                            </span>
                          </div>
                          {previewItem && (
                            <span className="font-semibold">
                              {(previewItem.earnedPoints ?? 0).toFixed(1)} /{' '}
                              {(previewItem.maxPoints ?? 0).toFixed(1)} pts
                            </span>
                          )}
                        </div>
                      );
                    })}

                  <div
                    id={`orig-viewer-line-${lineNum}`}
                    onClick={() => handleLineClick(lineNum)}
                    className={`flex items-start rounded-sm transition-colors ${
                      activePickQuestionIdx !== null ? 'cursor-crosshair hover:bg-cyan-500/20' : ''
                    } ${
                      isPickHighlight
                        ? 'bg-cyan-500/25 ring-1 ring-cyan-400'
                        : palette
                        ? `border-l-2 ${palette.border} ${palette.bg} ${
                            isFocusedLine ? 'ring-1 ring-white/25' : ''
                          }`
                        : ''
                    }`}
                  >
                    <span className="w-11 shrink-0 select-none text-right pr-3 py-0.5 text-slate-500 border-r border-slate-800/80">
                      {lineNum}
                    </span>
                    <pre className="flex-1 pl-3 pr-2 py-0.5 whitespace-pre-wrap break-words font-mono">
                      {lineText.length > 0 ? lineText : ' '}
                    </pre>
                  </div>
                </React.Fragment>
              );
            })}
          </div>

          {/* Painel lateral de edição dos cortes (visível quando showCuts = ON) */}
          {showCuts && (
            <div className="w-full lg:w-[375px] xl:w-[405px] shrink-0 border-t lg:border-t-0 lg:border-l border-[var(--border-color)] bg-[var(--bg-secondary)] flex flex-col max-h-[45vh] lg:max-h-none">
              <div className="px-4 py-2.5 border-b border-[var(--border-color)] bg-[var(--bg-primary)]/40">
                <div className="text-xs font-bold text-[var(--text-primary)] flex items-center justify-between">
                  <span>Separação por Questão ({draftCuts.length})</span>
                  {cutsWereEditedManually && (
                    <span className="text-[10px] font-semibold text-amber-400">Ajuste manual</span>
                  )}
                </div>
                <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                  Use - / +, digite as linhas ou clique na mira para marcar direto no código.
                </p>
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-2">
                {draftCuts.length === 0 ? (
                  <div className="p-4 rounded-xl border border-dashed border-[var(--border-color)] text-center text-xs text-[var(--text-muted)]">
                    Nenhum corte detectado para esta entrega.
                  </div>
                ) : (
                  draftCuts.map((cut) => {
                    const p = CUT_PALETTE[cut.questionIndex % CUT_PALETTE.length];
                    const hasRange = cut.startLine !== null && cut.endLine !== null;
                    const previewItem = livePreviewDetails?.items[cut.questionIndex];
                    const isPickingThis = activePickQuestionIdx === cut.questionIndex;
                    const sLine = cut.startLine ?? 1;
                    const eLine = cut.endLine ?? sLine;

                    return (
                      <div
                        key={cut.questionIndex}
                        className={`p-2.5 rounded-xl border transition ${
                          isPickingThis
                            ? 'border-cyan-400 bg-cyan-500/10'
                            : focusedQuestionIdx === cut.questionIndex
                            ? 'border-[var(--accent-primary)] bg-[var(--bg-surface)]'
                            : 'border-[var(--border-color)] bg-[var(--bg-primary)]/50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => scrollToQuestionLine(cut)}
                            className="flex items-center gap-1.5 text-left min-w-0 cursor-pointer"
                          >
                            <span className={`px-2 py-0.5 rounded text-[11px] font-bold border ${p.badge}`}>
                              Q{cut.questionNumber}
                            </span>
                            <span className="text-[10px] text-[var(--text-muted)] truncate">
                              {CUT_SOURCE_LABELS[cut.source] || cut.source}
                            </span>
                          </button>

                          {previewItem && (
                            <span
                              className={`text-[11px] font-bold ${
                                previewItem.status === 'correct'
                                  ? 'text-emerald-400'
                                  : previewItem.status === 'partial'
                                  ? 'text-amber-400'
                                  : 'text-rose-400'
                              }`}
                            >
                              {(previewItem.earnedPoints ?? 0).toFixed(1)}/{(previewItem.maxPoints ?? 0).toFixed(1)}
                            </span>
                          )}
                        </div>

                        {hasRange ? (
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            {/* Stepper Início */}
                            <div className="flex items-center gap-0.5 text-[11px] text-[var(--text-secondary)]">
                              <span className="mr-1">Início:</span>
                              <button
                                type="button"
                                onClick={() => updateCutBounds(cut.questionIndex, sLine - 1, eLine)}
                                className="p-0.5 rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                                title="Recuar linha inicial (-1)"
                              >
                                <Minus size={11} />
                              </button>
                              <input
                                type="number"
                                min={1}
                                max={totalLines}
                                value={sLine}
                                onChange={(e) => {
                                  const raw = parseInt(e.target.value, 10);
                                  if (!Number.isNaN(raw)) {
                                    updateCutBounds(cut.questionIndex, raw, Math.max(raw, eLine));
                                  }
                                }}
                                className="w-12 px-1 py-0.5 rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] text-[var(--text-primary)] text-xs font-mono text-center"
                              />
                              <button
                                type="button"
                                onClick={() => updateCutBounds(cut.questionIndex, sLine + 1, Math.max(sLine + 1, eLine))}
                                className="p-0.5 rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                                title="Avançar linha inicial (+1)"
                              >
                                <Plus size={11} />
                              </button>
                            </div>

                            {/* Stepper Fim */}
                            <div className="flex items-center gap-0.5 text-[11px] text-[var(--text-secondary)]">
                              <span className="mr-1">Fim:</span>
                              <button
                                type="button"
                                onClick={() => updateCutBounds(cut.questionIndex, sLine, Math.max(sLine, eLine - 1))}
                                className="p-0.5 rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                                title="Recuar linha final (-1)"
                              >
                                <Minus size={11} />
                              </button>
                              <input
                                type="number"
                                min={sLine}
                                max={totalLines}
                                value={eLine}
                                onChange={(e) => {
                                  const raw = parseInt(e.target.value, 10);
                                  if (!Number.isNaN(raw)) {
                                    updateCutBounds(cut.questionIndex, sLine, raw);
                                  }
                                }}
                                className="w-12 px-1 py-0.5 rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] text-[var(--text-primary)] text-xs font-mono text-center"
                              />
                              <button
                                type="button"
                                onClick={() => updateCutBounds(cut.questionIndex, sLine, eLine + 1)}
                                className="p-0.5 rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                                title="Avançar linha final (+1)"
                              >
                                <Plus size={11} />
                              </button>
                            </div>

                            <div className="ml-auto flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setActivePickQuestionIdx(isPickingThis ? null : cut.questionIndex);
                                  setPickStartLine(null);
                                }}
                                className={`p-1 rounded border text-[11px] cursor-pointer transition ${
                                  isPickingThis
                                    ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                                    : 'border-[var(--border-color)] text-[var(--text-secondary)] hover:text-cyan-400'
                                }`}
                                title="Selecionar linhas clicando no código"
                              >
                                <Crosshair size={12} />
                              </button>

                              <button
                                type="button"
                                onClick={() => updateCutBounds(cut.questionIndex, null, null)}
                                className="p-1 rounded border border-[var(--border-color)] text-[var(--text-muted)] hover:text-rose-400 hover:border-rose-500/40 cursor-pointer transition"
                                title="Marcar questão como vazia / não respondida"
                              >
                                <Ban size={12} />
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="mt-2 flex items-center justify-between gap-2">
                            <span className="text-[11px] italic text-[var(--text-muted)]">
                              Questão vazia (não respondida)
                            </span>
                            <button
                              type="button"
                              onClick={() => handleAssignDefaultLines(cut.questionIndex)}
                              className="px-2 py-0.5 rounded border border-sky-500/40 bg-sky-500/10 text-sky-400 hover:bg-sky-500/20 text-[11px] font-medium cursor-pointer flex items-center gap-1 transition"
                            >
                              <PlusCircle size={11} />
                              Atribuir linhas
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
