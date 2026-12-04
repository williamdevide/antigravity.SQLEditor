import React from 'react';
import type { ActiveCorrectionSession } from '../types';

interface CorrectionModeBannerProps {
  session: ActiveCorrectionSession;
  onExitCorrectionMode: () => void;
}

/**
 * Faixa superior exibida enquanto o Modo Correção está ativo, indicando os BDs da prova
 * carregados no motor SQL, proteção contra sobrescrita da entrega e ação de saída segura.
 */
export const CorrectionModeBanner: React.FC<CorrectionModeBannerProps> = ({
  session,
  onExitCorrectionMode,
}) => {
  const isStudent = session.kind === 'student';

  return (
    <div className="shrink-0 w-full bg-[var(--bg-surface)] border-b border-emerald-500/40 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs shadow-sm z-20">
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-500 border border-emerald-500/40 font-bold text-[10px] tracking-wide uppercase shrink-0">
          <span className="material-symbols-outlined text-[13px]">fact_check</span>
          <span>Modo Correção Ativo</span>
        </span>

        <span className="font-semibold text-[var(--text-primary)] truncate max-w-[260px]" title={session.examLabel}>
          {session.examLabel}
        </span>

        {session.className && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--text-secondary)] font-mono shrink-0">
            {session.className}
          </span>
        )}

        {isStudent && typeof session.grade === 'number' && (
          <span
            className={`text-[10px] font-bold px-2 py-0.5 rounded border shrink-0 ${
              session.grade >= 60
                ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/35'
                : 'bg-rose-500/15 text-rose-500 border-rose-500/35'
            }`}
          >
            Nota: {session.grade.toFixed(1)} / 100
          </span>
        )}

        {session.databaseNames.length > 0 && (
          <div className="hidden md:flex items-center gap-1">
            <span className="text-[10px] text-[var(--text-muted)]">BD da prova:</span>
            {session.databaseNames.map((dbName) => (
              <span
                key={dbName}
                className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-500 border border-cyan-500/30"
              >
                {dbName}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2.5 ml-auto">
        <span className="hidden lg:inline-flex items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
          <span className="material-symbols-outlined text-[13px] text-purple-400">lock</span>
          <span>
            {isStudent
              ? 'Entrega original protegida • Ctrl+S salva como nova cópia em Scripts Salvos'
              : 'Correção comentada • Ctrl+S salva como cópia pessoal'}
          </span>
        </span>

        <button
          onClick={onExitCorrectionMode}
          type="button"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-rose-500/15 hover:bg-rose-500/25 text-rose-500 border border-rose-500/40 font-semibold text-[11px] transition-colors cursor-pointer shrink-0"
          title="Fecha as guias da correção não salvas e restaura os bancos de dados anteriores"
        >
          <span className="material-symbols-outlined text-[14px]">logout</span>
          <span>Sair do Modo Correção</span>
        </button>
      </div>
    </div>
  );
};
