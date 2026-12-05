import type { ActiveView } from '../types';

export type TeacherModalKind = 'none' | 'analytics' | 'plagiarism' | 'grading' | 'original';

export interface PersistedTeacherNavigation {
  classId?: string | null;
  activeResourcePanel?: 'materials' | 'submissions' | 'chat' | 'alerts' | null;
  activeStudentTab?: 'members' | 'pending' | 'admit' | 'available';
  selectedExamSessionId?: string | null;
  openModal?: TeacherModalKind;
  modalSubmissionId?: string | null;
  plagiarismStudentUid?: string | null;
  analyticsTab?: 'table' | 'charts' | 'logs';
  analyticsSortMode?: 'alpha' | 'ranking';
  analyticsTableFilter?: 'all' | 'failed';
}

export interface PersistedNavigationState {
  activeView?: ActiveView;
  workspaceLayoutMode?: 'editor' | 'split' | 'der';
  profileTab?: 'details' | 'scripts' | 'exams';
  adminTab?: 'monitoring' | 'users' | 'audit' | 'grading';
  myClassTab?: 'chat' | 'grades';
  teacher?: PersistedTeacherNavigation;
}

const NAV_STORAGE_KEY = 'sqleditor_nav_state_v1';

function getSafeSessionStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Modo restrito sem sessionStorage
  }
  return null;
}

/**
 * Carrega o estado persistido de navegação/abas/modais da sessão atual (sobrevive a F5).
 */
export function loadPersistedNavigationState(): PersistedNavigationState {
  const storage = getSafeSessionStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(NAV_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as PersistedNavigationState) : {};
  } catch {
    return {};
  }
}

/**
 * Atualiza parcialmente o estado de navegação persistido em sessionStorage.
 */
export function savePersistedNavigationState(
  patch: Partial<PersistedNavigationState> & {
    teacher?: Partial<PersistedTeacherNavigation>;
  }
): void {
  const storage = getSafeSessionStorage();
  if (!storage) return;
  try {
    const current = loadPersistedNavigationState();
    const next: PersistedNavigationState = {
      ...current,
      ...patch,
      teacher: patch.teacher
        ? { ...(current.teacher || {}), ...patch.teacher }
        : current.teacher,
    };
    storage.setItem(NAV_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Silencioso em caso de quota excedida
  }
}

/**
 * Limpa apenas o estado de modal aberto no painel docente mantendo turma/aba selecionadas.
 */
export function clearTeacherModalPersistence(): void {
  savePersistedNavigationState({
    teacher: {
      openModal: 'none',
      modalSubmissionId: null,
      plagiarismStudentUid: null,
    },
  });
}
