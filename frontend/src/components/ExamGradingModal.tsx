import React, { useState, useEffect, useMemo } from 'react';
import {
  autoGradeStudentSubmission,
  AUTO_GRADE_STRICTNESS_META,
} from '../services/autoGraderService';
import { gradeExamSubmission } from '../services/scriptService';
import {
  getCachedGradingCriteriaConfigSync,
  getGradingCriteriaConfig,
} from '../services/gradingConfigService';
import { formatScorePoints } from '../utils/gradingCriteriaConfig';
import { formatStudentDisplayName } from '../utils/studentNameFormatter';
import { getGradeBadgeClasses } from '../utils/examAnalytics';
import {
  extractExamQuestionPrompts,
  findMatchingExamTemplateSql,
} from '../utils/examPromptExtractor';
import { GradingCriteriaModal } from './GradingCriteriaModal';
import { QuestionCriteriaBadges } from './QuestionCriteriaBadges';
import type {
  SavedScriptItem,
  AutoGradeDetails,
  AutoGradeQueryDetail,
  AutoGradeStrictness,
  GradingCriteriaConfigDoc,
} from '../types';

interface ExamGradingModalProps {
  submission: SavedScriptItem;
  allStudentSubmissions?: SavedScriptItem[];
  classExams: SavedScriptItem[];
  classDatabaseScripts: SavedScriptItem[];
  examMaxScore?: number;
  criteriaConfig?: GradingCriteriaConfigDoc | null;
  teacherUid: string;
  onClose: () => void;
  onSaved: (updated: {
    submissionId: string;
    grade: number;
    gradePublished: boolean;
    teacherFeedback: string;
    autoGradeDetails?: AutoGradeDetails;
  }) => void;
  onClearGrade?: (submissionId: string) => Promise<void>;
  onDeleteSubmission?: (submissionId: string) => void;
  onViewOriginal?: (submission: SavedScriptItem) => void;
  onOpenPlagiarismForStudent?: (studentUid: string) => void;
}

/**
 * Tela dedicada de Visualização e Correção Automática/Manual de Avaliações (Pontuação máxima configurável)
 */
export const ExamGradingModal: React.FC<ExamGradingModalProps> = ({
  submission: initialSubmission,
  allStudentSubmissions = [],
  classExams,
  classDatabaseScripts,
  examMaxScore,
  criteriaConfig: providedCriteriaConfig,
  teacherUid,
  onClose,
  onSaved,
  onClearGrade,
  onDeleteSubmission,
  onViewOriginal,
  onOpenPlagiarismForStudent,
}) => {
  const [currentSubmission, setCurrentSubmission] = useState<SavedScriptItem>(initialSubmission);
  const [selectedExamId, setSelectedExamId] = useState<string>(classExams[0]?.id || '');
  const [answerKeySql, setAnswerKeySql] = useState<string>(classExams[0]?.answerKeySql || '');
  const [showAnswerKeyEditor, setShowAnswerKeyEditor] = useState<boolean>(!initialSubmission.autoGradeDetails);
  const [grade, setGrade] = useState<string>(
    typeof initialSubmission.grade === 'number' ? String(initialSubmission.grade) : '0'
  );
  const [feedback, setFeedback] = useState<string>(initialSubmission.teacherFeedback || '');
  const [gradePublished, setGradePublished] = useState<boolean>(
    initialSubmission.gradePublished ?? true
  );
  const [autoDetails, setAutoDetails] = useState<AutoGradeDetails | undefined>(
    initialSubmission.autoGradeDetails || undefined
  );
  const [selectedStrictness, setSelectedStrictness] = useState<AutoGradeStrictness>(
    initialSubmission.autoGradeDetails?.strictness || 'normal'
  );
  const [isSaving, setIsSaving] = useState(false);
  const [isCriteriaModalOpen, setIsCriteriaModalOpen] = useState(false);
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

  const effectiveMaxScore = useMemo(() => {
    if (typeof examMaxScore === 'number' && Number.isFinite(examMaxScore) && examMaxScore > 0) {
      return Math.round(examMaxScore * 100) / 100;
    }
    const stored = autoDetails?.maxScore ?? currentSubmission.autoGradeDetails?.maxScore ?? currentSubmission.examMaxScore;
    if (typeof stored === 'number' && Number.isFinite(stored) && stored > 0) {
      return Math.round(stored * 100) / 100;
    }
    return 100;
  }, [examMaxScore, autoDetails?.maxScore, currentSubmission.autoGradeDetails?.maxScore, currentSubmission.examMaxScore]);

  const matchedExamTemplateSql = useMemo(() => {
    const selectedExamObj = classExams.find((e) => e.id === selectedExamId);
    return selectedExamObj?.content || findMatchingExamTemplateSql(currentSubmission, classExams);
  }, [classExams, selectedExamId, currentSubmission]);

  const questionPrompts = useMemo(() => {
    if (!autoDetails || !autoDetails.items.length) return [];
    return extractExamQuestionPrompts({
      totalQuestions: autoDetails.items.length,
      savedPrompts: autoDetails.items.map((it) => it.promptText),
      examTemplateSql: matchedExamTemplateSql,
      answerKeySql,
      studentSql: currentSubmission.content,
    });
  }, [autoDetails, matchedExamTemplateSql, answerKeySql, currentSubmission.content]);

  const isCurrentlyGraded = typeof currentSubmission.grade === 'number' && Number.isFinite(currentSubmission.grade);
  const formattedStudentName = formatStudentDisplayName(
    currentSubmission.authorName,
    currentSubmission.authorEmail
  );

  // Filtra outras versões do mesmo aluno para esta avaliação/sessão
  const studentVersions = allStudentSubmissions.filter(
    (s) =>
      s.authorUid === currentSubmission.authorUid &&
      (s.examSessionId || null) === (currentSubmission.examSessionId || null)
  );

  useEffect(() => {
    setGrade(typeof currentSubmission.grade === 'number' ? String(currentSubmission.grade) : '0');
    setFeedback(currentSubmission.teacherFeedback || '');
    setGradePublished(currentSubmission.gradePublished ?? true);
    setAutoDetails(currentSubmission.autoGradeDetails || undefined);
    setSelectedStrictness(currentSubmission.autoGradeDetails?.strictness || 'normal');
    setShowAnswerKeyEditor(!currentSubmission.autoGradeDetails);
  }, [currentSubmission]);

  useEffect(() => {
    const found = classExams.find((e) => e.id === selectedExamId);
    if (found?.answerKeySql !== undefined) {
      setAnswerKeySql(found.answerKeySql || '');
    }
  }, [selectedExamId, classExams]);

  // Sincroniza quando a entrega é atualizada externamente (ex: após aplicar cortes na tela Ver Original)
  useEffect(() => {
    if (initialSubmission.id !== currentSubmission.id) return;
    setCurrentSubmission(initialSubmission);
    setAutoDetails(initialSubmission.autoGradeDetails || undefined);
    if (typeof initialSubmission.grade === 'number') {
      setGrade(String(initialSubmission.grade));
    }
    if (initialSubmission.autoGradeDetails?.strictness) {
      setSelectedStrictness(initialSubmission.autoGradeDetails.strictness);
    }
  }, [initialSubmission]);

  const handleRunAutoGrade = async (ignoreManualCuts = false) => {
    const selectedExamObj = classExams.find((e) => e.id === selectedExamId);
    const keepCuts =
      !ignoreManualCuts &&
      autoDetails?.hasManualCuts &&
      autoDetails.questionCuts &&
      autoDetails.questionCuts.length > 0
        ? autoDetails.questionCuts
        : undefined;

    let activeCfg = liveCriteriaConfig;
    try {
      activeCfg = await getGradingCriteriaConfig();
      setLiveCriteriaConfig(activeCfg);
    } catch {
      // Fallback para config já carregada
    }

    const details = autoGradeStudentSubmission({
      studentSql: currentSubmission.content,
      answerKeySql,
      setupDatabaseScripts: classDatabaseScripts.map((d) => d.content),
      strictness: selectedStrictness,
      maxScore: effectiveMaxScore,
      criteriaConfig: activeCfg,
      gradingOrigin: 'individual',
      ...(keepCuts ? { customQuestionCuts: keepCuts } : {}),
      examTemplateSql: selectedExamObj?.content || '',
    });
    setAutoDetails(details);
    setGrade(String(details.score));
    setShowAnswerKeyEditor(false);
  };

  // Permite ao professor ajustar a pontuação individual de uma questão e recalcular o total automaticamente
  const handleQuestionPointsChange = (idx: number, rawVal: string) => {
    if (!autoDetails) return;
    const item = autoDetails.items[idx];
    if (!item) return;
    const maxPts =
      item.maxPoints ??
      (autoDetails.totalQueries > 0 ? effectiveMaxScore / autoDetails.totalQueries : effectiveMaxScore);
    const parsed = Math.max(0, Math.min(maxPts, Number(rawVal) || 0));

    const updatedItems: AutoGradeQueryDetail[] = autoDetails.items.map((it, i) => {
      if (i !== idx) return it;
      const rounded = Math.round(parsed * 100) / 100;
      const newStatus: 'correct' | 'partial' | 'wrong' =
        rounded >= (it.maxPoints ?? maxPts) - 0.02
          ? 'correct'
          : rounded > 0
          ? 'partial'
          : 'wrong';
      return {
        ...it,
        manualPoints: rounded,
        earnedPoints: rounded,
        passed: newStatus === 'correct',
        status: newStatus,
      };
    });

    const newTotalRaw = updatedItems.reduce(
      (acc, it) => acc + (it.manualPoints ?? it.earnedPoints ?? 0),
      0
    );
    const allCorrect = updatedItems.every((it) => it.status === 'correct');
    const newScore = allCorrect
      ? effectiveMaxScore
      : Math.min(effectiveMaxScore, Math.round(newTotalRaw * 100) / 100);

    setAutoDetails({
      ...autoDetails,
      maxScore: effectiveMaxScore,
      passedQueries: updatedItems.filter((it) => it.status === 'correct' || it.passed).length,
      partialQueries: updatedItems.filter((it) => it.status === 'partial').length,
      score: newScore,
      items: updatedItems,
    });
    setGrade(String(newScore));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setIsSaving(true);
      const numericGrade = Math.round(Math.max(0, Math.min(effectiveMaxScore, Number(grade) || 0)) * 100) / 100;
      const finalAutoDetails: AutoGradeDetails | undefined = autoDetails
        ? {
            ...autoDetails,
            maxScore: effectiveMaxScore,
            strictness: autoDetails.strictness || selectedStrictness,
            gradingOrigin: 'individual',
          }
        : undefined;
      await gradeExamSubmission(currentSubmission.id, {
        grade: numericGrade,
        examMaxScore: effectiveMaxScore,
        teacherFeedback: feedback,
        gradedBy: teacherUid,
        gradePublished,
        autoGradeDetails: finalAutoDetails,
      });
      onSaved({
        submissionId: currentSubmission.id,
        grade: numericGrade,
        gradePublished,
        teacherFeedback: feedback,
        autoGradeDetails: finalAutoDetails,
      });
    } catch (err: any) {
      alert('Erro ao salvar avaliação e nota: ' + (err?.message || 'Tente novamente'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteCurrent = async () => {
    if (!onDeleteSubmission) return;
    const confirm = window.confirm(
      `Deseja realmente EXCLUIR esta entrega do aluno "${currentSubmission.authorName}" (${currentSubmission.title})?\n\nEsta ação removerá a resposta e as notas atribuídas permanentemente.`
    );
    if (!confirm) return;
    onDeleteSubmission(currentSubmission.id);
  };

  const numericGradePreview = Math.max(0, Math.min(effectiveMaxScore, Number(grade) || 0));

  return (
    <div className="teacher-theme-scope fixed inset-0 z-[99999] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 animate-in fade-in duration-150">
      <div className="bg-[var(--bg-surface)] border border-purple-500/40 rounded-3xl w-full max-w-6xl max-h-[94vh] flex flex-col shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[var(--border-color)] flex flex-wrap items-center justify-between gap-3 shrink-0 bg-[var(--bg-primary)]/40">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-2">
                <span className="material-symbols-outlined text-purple-400">assignment_turned_in</span>
                <span>{currentSubmission.title}</span>
              </h3>
              {studentVersions.length > 1 && (
                <div className="flex items-center gap-1 bg-purple-500/15 border border-purple-500/30 px-2 py-0.5 rounded-lg">
                  <span className="text-[10px] font-bold text-purple-300">Versões do aluno:</span>
                  {[...studentVersions]
                    .sort((a, b) => (a.submissionVersion || 1) - (b.submissionVersion || 1))
                    .map((ver) => (
                      <button
                        key={ver.id}
                        type="button"
                        onClick={() => setCurrentSubmission(ver)}
                        className={`px-1.5 py-0.2 rounded text-[10px] font-mono cursor-pointer transition-colors ${
                          ver.id === currentSubmission.id
                            ? 'bg-purple-600 text-white font-bold'
                            : 'text-[var(--text-muted)] hover:text-purple-300'
                        }`}
                      >
                        v{ver.submissionVersion || 1}
                      </button>
                    ))}
                </div>
              )}
            </div>
            <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
              Aluno: <strong>{formattedStudentName}</strong> ({currentSubmission.authorEmail}) • Enviado em{' '}
              {new Date(currentSubmission.submittedAt || currentSubmission.createdAt).toLocaleString('pt-BR')}
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap justify-end">
            <button
              type="button"
              onClick={() => setIsCriteriaModalOpen(true)}
              title="Ver tabela de critérios e pedágios de pontuação (Leve, Normal e Rigoroso)"
              className="px-3 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <span className="material-symbols-outlined text-[15px]">rule</span>
              <span>Critérios &amp; Pedágios</span>
            </button>

            {onOpenPlagiarismForStudent && currentSubmission.authorUid && (
              <button
                type="button"
                onClick={() => onOpenPlagiarismForStudent(currentSubmission.authorUid!)}
                title="Comparar este aluno com outros colegas da prova para verificar plágio"
                className="px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-600 border border-rose-500/35 text-rose-300 hover:text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">plagiarism</span>
                <span>Comparar Plágio</span>
              </button>
            )}

            {onViewOriginal && (
              <button
                type="button"
                onClick={() => onViewOriginal(currentSubmission)}
                title="Abrir script original completo e visualizar/ajustar os cortes das questões"
                className="px-3 py-1.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-300 text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">description</span>
                <span>Ver Original / Cortes</span>
              </button>
            )}

            <div
              className={`px-3.5 py-1.5 rounded-2xl border font-black text-sm inline-flex items-center gap-1.5 whitespace-nowrap ${getGradeBadgeClasses(
                numericGradePreview,
                effectiveMaxScore
              )}`}
            >
              <span>{formatScorePoints(numericGradePreview)}</span>
              <span className="text-[11px] font-semibold opacity-80">/ {effectiveMaxScore} pts</span>
            </div>

            {onClearGrade && isCurrentlyGraded && (
              <button
                type="button"
                onClick={async () => {
                  const ok = window.confirm(
                    `Deseja EXCLUIR apenas a correção/nota de "${formattedStudentName}"?\n\nO script SQL entregue pelo aluno será preservado integralmente e voltará para "Em correção".`
                  );
                  if (!ok) return;
                  try {
                    setIsSaving(true);
                    await onClearGrade(currentSubmission.id);
                    setCurrentSubmission((prev) => ({
                      ...prev,
                      grade: null,
                      teacherFeedback: null,
                      gradedAt: null,
                      gradedBy: null,
                      gradePublished: null,
                      autoGradeDetails: null,
                    }));
                  } finally {
                    setIsSaving(false);
                  }
                }}
                disabled={isSaving}
                title="Excluir apenas a correção e nota (mantém o script entregue intacto)"
                className="px-2.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-300 text-[11px] font-bold cursor-pointer flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-[15px]">ink_eraser</span>
                <span>Excluir Correção</span>
              </button>
            )}

            {onDeleteSubmission && (
              <button
                type="button"
                onClick={handleDeleteCurrent}
                title="Excluir esta entrega permanentemente"
                className="w-8 h-8 flex items-center justify-center text-rose-400 hover:text-white hover:bg-rose-600 rounded-lg transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">delete</span>
              </button>
            )}
            <button
              onClick={onClose}
              type="button"
              className="w-8 h-8 flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <span className="material-symbols-outlined text-[18px]">close</span>
            </button>
          </div>
        </div>

        {/* Corpo */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Painel de Configuração do Gabarito & Disparo da Auto-Correção */}
          <div className="p-4 rounded-2xl bg-[var(--bg-primary)] border border-purple-500/30 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-purple-400 text-[18px]">auto_awesome</span>
                <div>
                  <h4 className="text-xs font-bold text-[var(--text-primary)]">
                    Gabarito SQL &amp; Auto-Correção Dedutiva (0 a {effectiveMaxScore} pts)
                  </h4>
                  <p className="text-[10px] text-[var(--text-muted)]">
                    Remove automaticamente todos os comentários da prova e do gabarito, atribui peso igual por questão e avalia acertos parciais.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-0.5 gap-0.5">
                  {(['lenient', 'normal', 'strict'] as AutoGradeStrictness[]).map((level) => {
                    const meta = AUTO_GRADE_STRICTNESS_META[level];
                    const active = selectedStrictness === level;
                    return (
                      <button
                        key={level}
                        type="button"
                        onClick={() => setSelectedStrictness(level)}
                        title={meta.description}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                          active
                            ? level === 'lenient'
                              ? 'bg-sky-600 text-white shadow'
                              : level === 'strict'
                              ? 'bg-rose-600 text-white shadow'
                              : 'bg-purple-600 text-white shadow'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        {meta.label}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => setShowAnswerKeyEditor((p) => !p)}
                  className="px-3 py-1.5 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-color)] text-[11px] font-semibold text-[var(--text-secondary)] cursor-pointer"
                >
                  {showAnswerKeyEditor ? 'Ocultar Gabarito' : 'Editar Gabarito'}
                </button>
                <button
                  type="button"
                  onClick={() => handleRunAutoGrade(false)}
                  className="px-4 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer shadow-lg transition-all"
                >
                  <span className="material-symbols-outlined text-[15px]">bolt</span>
                  <span>Executar Auto-Correção (0–{effectiveMaxScore})</span>
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[10.5px] text-[var(--text-secondary)]">
                <strong>Critério selecionado ({AUTO_GRADE_STRICTNESS_META[selectedStrictness].label}):</strong>{' '}
                {liveCriteriaConfig.profiles[selectedStrictness]?.description || AUTO_GRADE_STRICTNESS_META[selectedStrictness].description}
              </p>
              {autoDetails?.hasManualCuts && (
                <div className="flex items-center gap-2 text-[10.5px] text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2.5 py-1 rounded-lg">
                  <span>Cortes manuais preservados nesta entrega.</span>
                  <button
                    type="button"
                    onClick={() => handleRunAutoGrade(true)}
                    className="underline font-bold hover:text-amber-200 cursor-pointer"
                  >
                    Recalcular cortes automáticos
                  </button>
                </div>
              )}
            </div>

            {showAnswerKeyEditor && (
              <div className="space-y-2 pt-2 border-t border-[var(--border-color)]/60">
                {classExams.length > 0 && (
                  <select
                    value={selectedExamId}
                    onChange={(e) => setSelectedExamId(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-color)] text-xs text-[var(--text-primary)]"
                  >
                    <option value="">-- Sem gabarito vinculado (validar execução dos comandos) --</option>
                    {classExams.map((ex) => (
                      <option key={ex.id} value={ex.id}>
                        Gabarito de: {ex.title}
                      </option>
                    ))}
                  </select>
                )}

                <textarea
                  rows={5}
                  value={answerKeySql}
                  onChange={(e) => setAnswerKeySql(e.target.value)}
                  placeholder="Cole aqui os comandos SQL esperados do gabarito. Comentários (/* */, --, #) serão ignorados automaticamente na comparação."
                  className="w-full p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-color)] font-mono text-xs text-[var(--text-primary)] focus:outline-none focus:border-purple-500"
                />
              </div>
            )}
          </div>

          {/* Análise Questão a Questão (quando a auto-correção foi executada) */}
          {autoDetails && autoDetails.items.length > 0 ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-bold text-purple-300 inline-flex items-center gap-2 flex-wrap">
                    <span>
                      Análise por Questão ({autoDetails.totalQueries}{' '}
                      {autoDetails.totalQueries === 1 ? 'questão' : 'questões'} • Peso:{' '}
                      {formatScorePoints(effectiveMaxScore / Math.max(1, autoDetails.totalQueries))} pts/questão)
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                        AUTO_GRADE_STRICTNESS_META[autoDetails.strictness || 'normal'].badgeClass
                      }`}
                    >
                      Critério: {AUTO_GRADE_STRICTNESS_META[autoDetails.strictness || 'normal'].label}
                    </span>
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 text-[10.5px] font-bold">
                    ✓ {autoDetails.passedQueries} correta(s)
                  </span>
                  {(autoDetails.partialQueries || 0) > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 text-[10.5px] font-bold">
                      ◐ {autoDetails.partialQueries} parcial(is)
                    </span>
                  )}
                </div>
                <span className="text-[11px] text-[var(--text-muted)]">
                  Você pode confirmar ou editar os pontos de cada questão abaixo:
                </span>
              </div>

              <div className="space-y-3">
                {autoDetails.items.map((item, idx) => {
                  const status = item.status || (item.passed ? 'correct' : 'wrong');
                  const rawMaxPts =
                    item.maxPoints ??
                    effectiveMaxScore / Math.max(1, autoDetails.totalQueries);
                  const maxPts = Math.round(rawMaxPts * 100) / 100;
                  const rawCurrentPts =
                    item.manualPoints ?? item.earnedPoints ?? (item.passed ? maxPts : 0);
                  const currentPts = Math.min(
                    maxPts,
                    Math.max(0, Math.round(rawCurrentPts * 100) / 100)
                  );
                  const promptText = (questionPrompts[idx] || item.promptText || '').trim();

                  const cardStyle =
                    status === 'correct'
                      ? 'border-emerald-500/40 bg-emerald-950/10'
                      : status === 'partial'
                      ? 'border-amber-500/40 bg-amber-950/10'
                      : 'border-rose-500/40 bg-rose-950/10';

                  return (
                    <div
                      key={idx}
                      className={`p-4 rounded-2xl border space-y-3 ${cardStyle}`}
                    >
                      {/* Cabeçalho da Questão com Editor de Pontuação Manual */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`material-symbols-outlined text-[18px] ${
                              status === 'correct'
                                ? 'text-emerald-400'
                                : status === 'partial'
                                ? 'text-amber-400'
                                : 'text-rose-400'
                            }`}
                          >
                            {status === 'correct'
                              ? 'check_circle'
                              : status === 'partial'
                              ? 'contrast'
                              : 'cancel'}
                          </span>
                          <span className="font-bold text-xs text-[var(--text-primary)]">
                            {item.label}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              status === 'correct'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : status === 'partial'
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-rose-500/20 text-rose-300'
                            }`}
                          >
                            {status === 'correct'
                              ? 'Correta'
                              : status === 'partial'
                              ? 'Acerto Parcial'
                              : 'Incorreta'}
                          </span>
                          {(item.sourceStartLine || item.cutSource) && (
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                                item.cutSource === 'manual'
                                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                  : 'bg-sky-500/10 text-sky-300 border-sky-500/25'
                              }`}
                            >
                              {item.sourceStartLine
                                ? `L${item.sourceStartLine}–L${item.sourceEndLine ?? item.sourceStartLine}`
                                : 'Sem linhas'}{' '}
                              •{' '}
                              {item.cutSource === 'manual'
                                ? 'Corte Manual'
                                : item.cutSource === 'anchor'
                                ? 'Âncora'
                                : item.cutSource === 'semantic'
                                ? 'Semântica'
                                : item.cutSource === 'bottom'
                                ? 'Bloco Final'
                                : item.cutSource === 'positional'
                                ? 'Posicional'
                                : 'Vazia'}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 bg-[var(--bg-primary)] px-2.5 py-1 rounded-xl border border-[var(--border-color)]">
                          <label className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                            Pontos:
                          </label>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            max={maxPts}
                            value={currentPts}
                            onChange={(e) => handleQuestionPointsChange(idx, e.target.value)}
                            className="w-16 px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-color)] text-xs font-black text-[var(--accent-yellow)] text-center"
                          />
                          <span className="text-[10.5px] font-mono text-[var(--text-muted)]">
                            / {formatScorePoints(maxPts)}
                          </span>
                        </div>
                      </div>

                      {/* Enunciado da Questão */}
                      {promptText && (
                        <div className="p-3 rounded-xl bg-[var(--bg-primary)]/85 border border-[var(--border-color)] space-y-1">
                          <span className="block text-[10px] font-bold uppercase tracking-wider text-purple-300">
                            Enunciado da Questão
                          </span>
                          <p className="text-xs text-[var(--text-primary)] leading-relaxed whitespace-pre-wrap">
                            {promptText}
                          </p>
                        </div>
                      )}

                      {/* Comparação lado a lado sem comentários com altura automaticamente igualada */}
                      {(item.studentSqlClean !== undefined || item.expectedSqlClean) && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-stretch">
                          <div className="flex flex-col gap-1 min-w-0 h-full">
                            <span className="block text-[10px] font-bold uppercase tracking-wider text-sky-300 shrink-0 leading-4">
                              SQL do Aluno (sem comentários)
                            </span>
                            <pre className="flex-1 m-0 p-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] font-mono text-[11px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words overflow-x-auto min-h-[3.25rem]">
                              {item.studentSqlClean || '-- (Sem resposta para esta questão)'}
                            </pre>
                          </div>
                          <div className="flex flex-col gap-1 min-w-0 h-full">
                            <span className="block text-[10px] font-bold uppercase tracking-wider text-purple-300 shrink-0 leading-4">
                              Gabarito Oficial (sem comentários)
                            </span>
                            <pre className="flex-1 m-0 p-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] font-mono text-[11px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words overflow-x-auto min-h-[3.25rem]">
                              {item.expectedSqlClean || '-- (Avaliação livre sem gabarito vinculado)'}
                            </pre>
                          </div>
                        </div>
                      )}

                      {/* Resumo de Execução e Diagnóstico Detalhado */}
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-secondary)]">
                        <span>
                          <strong>Esperado:</strong> {item.expectedSummary}
                        </span>
                        <span>•</span>
                        <span>
                          <strong>Aluno:</strong> {item.actualSummary}
                        </span>
                      </div>

                      <QuestionCriteriaBadges item={item} maxPts={maxPts} currentPts={currentPts} />
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            /* Visualização Bruta quando ainda não foi executada a auto-correção */
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[var(--text-primary)] flex items-center justify-between">
                <span>Código SQL Entregue pelo Aluno</span>
                <span className="text-[10px] font-mono text-[var(--text-muted)]">
                  {currentSubmission.content.split('\n').length} linhas
                </span>
              </label>
              <div className="bg-[var(--bg-primary)] border border-[var(--border-color)] rounded-xl p-3 h-72 overflow-y-auto">
                <pre className="font-mono text-xs text-[var(--text-primary)] whitespace-pre-wrap leading-relaxed">
                  {currentSubmission.content}
                </pre>
              </div>
            </div>
          )}

          {/* Nota Final, Feedback e Publicação */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-3 border-t border-[var(--border-color)]">
            <div>
              <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                Nota Final (0 a {effectiveMaxScore})
              </label>
              <input
                type="number"
                step="any"
                min="0"
                max={effectiveMaxScore}
                required
                value={grade}
                onChange={(e) => setGrade(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] text-sm font-black text-[var(--accent-yellow)]"
              />
            </div>

            <div className="sm:col-span-3">
              <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                Feedback / Observações ao Aluno
              </label>
              <input
                type="text"
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder="Comentário construtivo sobre a resolução da prova..."
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] text-xs text-[var(--text-primary)]"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--border-color)]">
            <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={gradePublished}
                onChange={() => setGradePublished(!gradePublished)}
                className="accent-emerald-500 rounded"
              />
              <span>✅ Disponibilizar / Publicar nota e feedback imediatamente para o aluno</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Fechar
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="px-5 py-2 rounded-xl bg-gradient-to-r from-purple-600 to-emerald-600 text-white font-bold text-xs shadow cursor-pointer"
              >
                {isSaving ? 'Salvando...' : 'Confirmar & Salvar Nota'}
              </button>
            </div>
          </div>
        </form>
      </div>

      {isCriteriaModalOpen && (
        <GradingCriteriaModal
          initialStrictness={autoDetails?.strictness || selectedStrictness}
          examMaxScore={effectiveMaxScore}
          totalQuestions={autoDetails?.totalQueries || 10}
          questionWeight={
            autoDetails?.totalQueries
              ? effectiveMaxScore / Math.max(1, autoDetails.totalQueries)
              : effectiveMaxScore / 10
          }
          criteriaConfig={liveCriteriaConfig}
          onClose={() => setIsCriteriaModalOpen(false)}
        />
      )}
    </div>
  );
};
