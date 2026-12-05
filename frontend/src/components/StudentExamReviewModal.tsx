import React, { useMemo, useState } from 'react';
import { AUTO_GRADE_STRICTNESS_META } from '../services/autoGraderService';
import { getGradeBadgeClasses } from '../utils/examAnalytics';
import { formatScorePoints } from '../utils/gradingCriteriaConfig';
import { extractExamQuestionPrompts } from '../utils/examPromptExtractor';
import { GradingCriteriaModal } from './GradingCriteriaModal';
import { QuestionCriteriaBadges } from './QuestionCriteriaBadges';
import type { SavedScriptItem } from '../types';

interface StudentExamReviewModalProps {
  submission: SavedScriptItem;
  examTemplateSql?: string;
  onClose: () => void;
}

/**
 * Visualização somente leitura da correção publicada para o aluno,
 * reproduzindo o layout da correção docente com adição do Enunciado de cada questão.
 */
export const StudentExamReviewModal: React.FC<StudentExamReviewModalProps> = ({
  submission,
  examTemplateSql,
  onClose,
}) => {
  const autoDetails = submission.autoGradeDetails || null;
  const isPublished = Boolean(submission.gradePublished);
  const [isCriteriaModalOpen, setIsCriteriaModalOpen] = useState(false);
  const numericGrade =
    typeof submission.grade === 'number' && Number.isFinite(submission.grade)
      ? submission.grade
      : 0;
  const effectiveMaxScore = useMemo(() => {
    const raw = autoDetails?.maxScore ?? submission.examMaxScore;
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
      ? Math.round(raw * 100) / 100
      : 100;
  }, [autoDetails?.maxScore, submission.examMaxScore]);

  const questionPrompts = useMemo(() => {
    if (!isPublished || !autoDetails || !autoDetails.items.length) return [];
    return extractExamQuestionPrompts({
      totalQuestions: autoDetails.items.length,
      savedPrompts: autoDetails.items.map((it) => it.promptText),
      examTemplateSql,
      studentSql: submission.content,
    });
  }, [isPublished, autoDetails, examTemplateSql, submission.content]);

  return (
    <div className="teacher-theme-scope fixed inset-0 z-[99999] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 animate-in fade-in duration-150">
      <div className="bg-[var(--bg-surface)] border border-purple-500/40 rounded-3xl w-full max-w-6xl max-h-[94vh] flex flex-col shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Cabeçalho */}
        <div className="px-6 py-4 border-b border-[var(--border-color)] flex flex-wrap items-center justify-between gap-3 shrink-0 bg-[var(--bg-primary)]/40">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-2">
                <span className="material-symbols-outlined text-purple-400">assignment_turned_in</span>
                <span>{submission.examSessionLabel || submission.title}</span>
              </h3>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/15 text-sky-300 border border-sky-500/35">
                Visualização somente leitura
              </span>
              {submission.submissionVersion && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-purple-500/15 text-purple-300 border border-purple-500/30">
                  v{submission.submissionVersion}
                </span>
              )}
            </div>
            <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
              Entregue em {new Date(submission.submittedAt || submission.createdAt).toLocaleString('pt-BR')}
              {submission.gradedAt
                ? ` • Corrigida em ${new Date(submission.gradedAt).toLocaleString('pt-BR')}`
                : ''}
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {isPublished && (
              <button
                type="button"
                onClick={() => setIsCriteriaModalOpen(true)}
                title="Consultar pesos e quanto cada erro desconta na auto-correção"
                className="px-3 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">rule</span>
                <span>Critérios &amp; Pedágios</span>
              </button>
            )}
            {isPublished ? (
              <div
                className={`px-3.5 py-1.5 rounded-2xl border font-black text-sm inline-flex items-center gap-1.5 whitespace-nowrap ${getGradeBadgeClasses(
                  numericGrade,
                  effectiveMaxScore
                )}`}
              >
                <span>{formatScorePoints(numericGrade)}</span>
                <span className="text-[11px] font-semibold opacity-80">/ {effectiveMaxScore} pts</span>
              </div>
            ) : (
              <span className="px-3 py-1 rounded-xl bg-amber-500/15 text-amber-300 border border-amber-500/35 text-xs font-bold">
                Em correção / Aguardando publicação
              </span>
            )}

            <button
              onClick={onClose}
              type="button"
              title="Fechar visualização"
              className="w-8 h-8 flex items-center justify-center rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <span className="material-symbols-outlined text-[18px]">close</span>
            </button>
          </div>
        </div>

        {/* Corpo */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {!isPublished ? (
            <div className="p-8 text-center rounded-2xl bg-[var(--bg-primary)] border border-amber-500/35 space-y-2.5">
              <span className="material-symbols-outlined text-[38px] text-amber-400">
                hourglass_top
              </span>
              <h4 className="text-sm font-bold text-[var(--text-primary)]">
                Avaliação em Correção pelo Professor
              </h4>
              <p className="text-xs text-[var(--text-secondary)] max-w-lg mx-auto leading-relaxed">
                Sua entrega foi recebida com sucesso. Assim que o professor finalizar a revisão e publicar as notas, você poderá conferir aqui a pontuação de cada questão, os enunciados, o gabarito oficial e todos os critérios alcançados.
              </p>
            </div>
          ) : (
            <>
              {/* Comentário do Professor (se houver) */}
              {submission.teacherFeedback && (
                <div className="p-4 rounded-2xl bg-[var(--bg-primary)] border border-purple-500/30 space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-purple-300">
                    <span className="material-symbols-outlined text-[16px]">chat</span>
                    <span>Comentário do Professor</span>
                  </div>
                  <p className="text-xs text-[var(--text-primary)] leading-relaxed whitespace-pre-wrap">
                    {submission.teacherFeedback}
                  </p>
                </div>
              )}

              {/* Análise Questão a Questão (idêntica à correção docente + Enunciado) */}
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
                      Resultado detalhado publicado pelo professor
                    </span>
                  </div>

                  <div className="space-y-3">
                    {autoDetails.items.map((item, idx) => {
                      const status = item.status || (item.passed ? 'correct' : 'wrong');
                      const maxPts =
                        item.maxPoints ??
                        Math.round((effectiveMaxScore / Math.max(1, autoDetails.totalQueries)) * 100) / 100;
                      const currentPts =
                        item.manualPoints ?? item.earnedPoints ?? (item.passed ? maxPts : 0);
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
                          {/* Cabeçalho da Questão com Pontuação Somente Leitura */}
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
                            </div>

                            <div className="flex items-center gap-1.5 bg-[var(--bg-primary)] px-3 py-1 rounded-xl border border-[var(--border-color)]">
                              <span className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                                Pontos:
                              </span>
                              <span className="text-xs font-black text-[var(--accent-yellow)] tabular-nums">
                                {formatScorePoints(Number(currentPts))}
                              </span>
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

                          {/* Comparação lado a lado sem comentários com mesma altura */}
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

                          {/* Resumo de Execução */}
                          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-secondary)]">
                            <span>
                              <strong>Esperado:</strong> {item.expectedSummary}
                            </span>
                            <span>•</span>
                            <span>
                              <strong>Aluno:</strong> {item.actualSummary}
                            </span>
                          </div>

                          {/* Shapes de critérios com descontos individuais por erro */}
                          <QuestionCriteriaBadges item={item} maxPts={maxPts} currentPts={currentPts} />
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                /* Visualização somente leitura para avaliação corrigida manualmente sem autoGradeDetails */
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-bold text-[var(--text-primary)]">
                    <span>Código SQL Entregue</span>
                    <span className="text-[10px] font-mono text-[var(--text-muted)]">
                      {submission.content.split('\n').length} linhas
                    </span>
                  </div>
                  <div className="bg-[var(--bg-primary)] border border-[var(--border-color)] rounded-xl p-3.5 max-h-80 overflow-y-auto">
                    <pre className="font-mono text-xs text-[var(--text-primary)] whitespace-pre-wrap leading-relaxed">
                      {submission.content}
                    </pre>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Rodapé */}
        <div className="px-6 py-3.5 border-t border-[var(--border-color)] bg-[var(--bg-primary)]/40 flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer shadow"
          >
            Fechar
          </button>
        </div>
      </div>

      {isCriteriaModalOpen && (
        <GradingCriteriaModal
          initialStrictness={autoDetails?.strictness || 'normal'}
          examMaxScore={effectiveMaxScore}
          totalQuestions={autoDetails?.totalQueries || 10}
          questionWeight={
            autoDetails?.totalQueries
              ? effectiveMaxScore / Math.max(1, autoDetails.totalQueries)
              : effectiveMaxScore / 10
          }
          onClose={() => setIsCriteriaModalOpen(false)}
        />
      )}
    </div>
  );
};
