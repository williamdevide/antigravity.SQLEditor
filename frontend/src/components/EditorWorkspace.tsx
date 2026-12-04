import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import { ZoomControl } from './ZoomControl';
import { NewTabDropdown } from './NewTabDropdown';
import { SaveScriptModal } from './SaveScriptModal';
import { saveScript, formatScriptFileName } from '../services/scriptService';
import { useAuth } from '../context/AuthContext';
import type {
  TabItem,
  ThemeMode,
  FontTheme,
  DatabaseSchema,
  QueryResult,
  ReviewTargetRange,
  UserProfile,
  SavedScriptItem,
  ClassItem,
  ClassroomMode,
  CorrectionMenuItem,
} from '../types';
import {
  isImmutableCorrectionTab,
  buildPersonalCopyFileNameFromTab,
} from '../utils/examCorrectionMode';
import type { SolutionItem } from '../services/scriptsLoader';
import { registerAllMonacoThemes, getMonacoThemeName } from '../services/monacoThemeHelper';
import { registerEnhancedSqlLanguage } from '../services/mysqlLanguageDefinition';
import { analyzeSqlDiagnostics } from '../services/sqlSpellchecker';
import { recordInternalClipboard, markInternalCopyGesture } from '../services/examClipboardGuard';
import {
  extractStatementAtCursor,
  detectMissingPreviousSemicolon,
  isOffsetInsideCommentOrString,
  AUTO_SEMICOLON_VERBS,
} from '../services/sqlStatementParser';
import {
  DEFAULT_APP_PREFERENCES,
  type AppPreferences,
} from '../types/preferences';

// Dicionário de auto-correção de palavras-chave para MAIÚSCULAS ao digitar (ex: 'from ' -> 'FROM ')
const SQL_KEYWORDS_MAP: Record<string, string> = {
  select: 'SELECT',
  from: 'FROM',
  where: 'WHERE',
  insert: 'INSERT',
  into: 'INTO',
  values: 'VALUES',
  update: 'UPDATE',
  set: 'SET',
  delete: 'DELETE',
  create: 'CREATE',
  table: 'TABLE',
  database: 'DATABASE',
  schema: 'SCHEMA',
  drop: 'DROP',
  alter: 'ALTER',
  add: 'ADD',
  column: 'COLUMN',
  use: 'USE',
  truncate: 'TRUNCATE',
  show: 'SHOW',
  describe: 'DESCRIBE',
  desc: 'DESC',
  asc: 'ASC',
  join: 'JOIN',
  inner: 'INNER',
  left: 'LEFT',
  right: 'RIGHT',
  outer: 'OUTER',
  cross: 'CROSS',
  on: 'ON',
  group: 'GROUP',
  order: 'ORDER',
  by: 'BY',
  having: 'HAVING',
  limit: 'LIMIT',
  offset: 'OFFSET',
  as: 'AS',
  distinct: 'DISTINCT',
  and: 'AND',
  or: 'OR',
  not: 'NOT',
  null: 'NULL',
  is: 'IS',
  in: 'IN',
  between: 'BETWEEN',
  like: 'LIKE',
  exists: 'EXISTS',
  case: 'CASE',
  when: 'WHEN',
  then: 'THEN',
  else: 'ELSE',
  end: 'END',
  union: 'UNION',
  all: 'ALL',
  primary: 'PRIMARY',
  key: 'KEY',
  foreign: 'FOREIGN',
  references: 'REFERENCES',
  auto_increment: 'AUTO_INCREMENT',
  autoincrement: 'AUTOINCREMENT',
  default: 'DEFAULT',
  check: 'CHECK',
  unique: 'UNIQUE',
  int: 'INT',
  integer: 'INTEGER',
  varchar: 'VARCHAR',
  char: 'CHAR',
  decimal: 'DECIMAL',
  numeric: 'NUMERIC',
  float: 'FLOAT',
  double: 'DOUBLE',
  date: 'DATE',
  datetime: 'DATETIME',
  time: 'TIME',
  timestamp: 'TIMESTAMP',
  text: 'TEXT',
  boolean: 'BOOLEAN',
  bool: 'BOOL',
  count: 'COUNT',
  sum: 'SUM',
  avg: 'AVG',
  min: 'MIN',
  max: 'MAX',
  concat: 'CONCAT',
  concat_ws: 'CONCAT_WS',
  length: 'LENGTH',
  char_length: 'CHAR_LENGTH',
  date_format: 'DATE_FORMAT',
  datediff: 'DATEDIFF',
  timediff: 'TIMEDIFF',
  now: 'NOW',
  curdate: 'CURDATE',
  curtime: 'CURTIME',
  upper: 'UPPER',
  lower: 'LOWER',
  round: 'ROUND',
  ceil: 'CEIL',
  ceiling: 'CEILING',
  floor: 'FLOOR',
  trim: 'TRIM',
  substring: 'SUBSTRING',
  replace: 'REPLACE',
  year: 'YEAR',
  month: 'MONTH',
  day: 'DAY',
  hour: 'HOUR',
  minute: 'MINUTE',
  second: 'SECOND',
  ifnull: 'IFNULL',
  coalesce: 'COALESCE',
  strftime: 'STRFTIME',
  julianday: 'JULIANDAY',
};

// Lista de palavras-chave SQL exibidas prioritariamente no autocompletar em MAIÚSCULAS
const SQL_KEYWORDS_LIST: string[] = [
  'SELECT', 'FROM', 'WHERE', 'INSERT INTO', 'VALUES', 'UPDATE', 'SET',
  'DELETE FROM', 'CREATE DATABASE', 'USE', 'CREATE TABLE', 'DROP TABLE',
  'DROP DATABASE', 'ALTER TABLE', 'ADD COLUMN', 'ORDER BY', 'GROUP BY',
  'HAVING', 'LIMIT', 'OFFSET', 'JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'INNER JOIN',
  'CROSS JOIN', 'ON', 'AS', 'DISTINCT', 'AND', 'OR', 'NOT', 'NULL', 'IS NULL',
  'IS NOT NULL', 'LIKE', 'BETWEEN', 'IN', 'NOT IN', 'PRIMARY KEY', 'FOREIGN KEY',
  'REFERENCES', 'AUTO_INCREMENT', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END',
  'UNION', 'UNION ALL', 'ASC', 'DESC', 'SHOW TABLES', 'SHOW DATABASES',
  'DESCRIBE', 'TRUNCATE TABLE', 'INT', 'VARCHAR', 'DECIMAL', 'DATE', 'DATETIME',
  'TEXT', 'BOOLEAN'
];

// Lista de funções SQL/MySQL enriquecidas com snippets interativos
const SQL_FUNCTIONS_LIST = [
  { name: 'CONCAT', snippet: 'CONCAT(${1:str1}, ${2:str2})', doc: 'Concatena dois ou mais textos ou colunas' },
  { name: 'CONCAT_WS', snippet: "CONCAT_WS('${1: }', ${2:val1}, ${3:val2})", doc: 'Concatena valores com separador definido' },
  { name: 'LENGTH', snippet: 'LENGTH(${1:campo})', doc: 'Retorna a quantidade de caracteres do texto' },
  { name: 'CHAR_LENGTH', snippet: 'CHAR_LENGTH(${1:campo})', doc: 'Retorna o número de caracteres do texto' },
  { name: 'DATE_FORMAT', snippet: "DATE_FORMAT(${1:campo}, '${2:%d/%m/%Y}')", doc: 'Formata data conforme padrão MySQL' },
  { name: 'DATEDIFF', snippet: 'DATEDIFF(${1:data1}, ${2:data2})', doc: 'Diferença em dias entre duas datas (data1 - data2)' },
  { name: 'TIMESTAMPDIFF', snippet: 'TIMESTAMPDIFF(${1:YEAR}, ${2:data_inicial}, ${3:data_final})', doc: 'Diferença entre duas datas na unidade especificada (YEAR, MONTH, DAY, HOUR, MINUTE, SECOND)' },
  { name: 'TIMEDIFF', snippet: 'TIMEDIFF(${1:hora1}, ${2:hora2})', doc: 'Diferença entre dois horários' },
  { name: 'NOW', snippet: 'NOW()', doc: 'Retorna a data e hora atual (YYYY-MM-DD HH:MM:SS)' },
  { name: 'CURDATE', snippet: 'CURDATE()', doc: 'Retorna a data atual (YYYY-MM-DD)' },
  { name: 'CURTIME', snippet: 'CURTIME()', doc: 'Retorna a hora atual (HH:MM:SS)' },
  { name: 'UPPER', snippet: 'UPPER(${1:campo})', doc: 'Converte texto para letras maiúsculas' },
  { name: 'LOWER', snippet: 'LOWER(${1:campo})', doc: 'Converte texto para letras minúsculas' },
  { name: 'ROUND', snippet: 'ROUND(${1:numero}, ${2:0})', doc: 'Arredonda valor numérico para N casas decimais' },
  { name: 'CEIL', snippet: 'CEIL(${1:numero})', doc: 'Arredonda valor numérico sempre para cima' },
  { name: 'FLOOR', snippet: 'FLOOR(${1:numero})', doc: 'Arredonda valor numérico sempre para baixo' },
  { name: 'TRIM', snippet: 'TRIM(${1:campo})', doc: 'Remove espaços em branco do início e fim do texto' },
  { name: 'SUBSTRING', snippet: 'SUBSTRING(${1:campo}, ${2:inicio}, ${3:tamanho})', doc: 'Extrai fatia do texto a partir da posição (1-based)' },
  { name: 'REPLACE', snippet: "REPLACE(${1:campo}, '${2:de}', '${3:para}')", doc: 'Substitui ocorrências de um trecho de texto' },
  { name: 'LEFT', snippet: 'LEFT(${1:campo}, ${2:tamanho})', doc: 'Extrai os primeiros N caracteres da esquerda' },
  { name: 'RIGHT', snippet: 'RIGHT(${1:campo}, ${2:tamanho})', doc: 'Extrai os últimos N caracteres da direita' },
  { name: 'YEAR', snippet: 'YEAR(${1:data})', doc: 'Extrai o ano (4 dígitos) de uma data' },
  { name: 'MONTH', snippet: 'MONTH(${1:data})', doc: 'Extrai o mês (1-12) de uma data' },
  { name: 'DAY', snippet: 'DAY(${1:data})', doc: 'Extrai o dia do mês (1-31) de uma data' },
  { name: 'IFNULL', snippet: 'IFNULL(${1:campo}, ${2:padrao})', doc: 'Retorna valor padrão se campo for nulo' },
  { name: 'COALESCE', snippet: 'COALESCE(${1:campo}, ${2:padrao})', doc: 'Retorna o primeiro valor não nulo da lista' },
  { name: 'COUNT', snippet: 'COUNT(${1:*})', doc: 'Contagem de linhas' },
  { name: 'SUM', snippet: 'SUM(${1:campo})', doc: 'Soma dos valores numéricos' },
  { name: 'AVG', snippet: 'AVG(${1:campo})', doc: 'Média aritmética dos valores' },
  { name: 'MIN', snippet: 'MIN(${1:campo})', doc: 'Valor mínimo' },
  { name: 'MAX', snippet: 'MAX(${1:campo})', doc: 'Valor máximo' },
  { name: 'STRFTIME', snippet: "STRFTIME('${1:%Y-%m-%d}', ${2:data})", doc: 'Formata data estilo SQLite/AlaSQL' },
  { name: 'JULIANDAY', snippet: 'JULIANDAY(${1:data})', doc: 'Número de dias julianos' },
  { name: 'DATETIME', snippet: "DATETIME(${1:'now'})", doc: 'Retorna data e hora' },
];

export { extractStatementAtCursor };

/**
 * Extrai a instrução SQL que envolve a posição atual do cursor,
 * funcionando perfeitamente apenas de o cursor estar na linha, sem precisar selecionar o trecho inteiro.
 */
export function extractStatementAtPosition(
  fullText: string,
  position: { lineNumber: number; column: number }
): string | null {
  const extracted = extractStatementAtCursor(fullText, position);
  return extracted ? extracted.statement : null;
}

/**
 * Detecta qual é o banco de dados ativo na posição do cursor dentro de um script,
 * inspecionando o comando USE mais recente que precede a linha atual.
 */
export function findActiveDatabaseAtPosition(
  fullText: string,
  position?: { lineNumber: number; column: number }
): string | null {
  if (!fullText || !fullText.trim()) return null;

  const lines = fullText.split('\n');
  const maxLine = position && position.lineNumber ? Math.min(position.lineNumber, lines.length) : lines.length;

  let activeDb: string | null = null;
  let inBlockComment = false;

  for (let i = 0; i < maxLine; i++) {
    const line = lines[i];

    // Trata comentários de bloco multilinha e de linha (-- ou #)
    let processedLine = '';
    let j = 0;
    while (j < line.length) {
      if (inBlockComment) {
        const endBlock = line.indexOf('*/', j);
        if (endBlock === -1) {
          j = line.length;
        } else {
          inBlockComment = false;
          j = endBlock + 2;
        }
      } else {
        const startBlock = line.indexOf('/*', j);
        const lineComment = line.indexOf('--', j);
        const hashComment = line.indexOf('#', j);

        let firstComment = -1;
        let commentType = '';
        if (startBlock !== -1) {
          firstComment = startBlock;
          commentType = '/*';
        }
        if (lineComment !== -1 && (firstComment === -1 || lineComment < firstComment)) {
          firstComment = lineComment;
          commentType = '--';
        }
        if (hashComment !== -1 && (firstComment === -1 || hashComment < firstComment)) {
          firstComment = hashComment;
          commentType = '#';
        }

        if (firstComment === -1) {
          processedLine += line.substring(j);
          break;
        } else if (commentType === '/*') {
          processedLine += line.substring(j, firstComment);
          inBlockComment = true;
          j = firstComment + 2;
        } else {
          processedLine += line.substring(j, firstComment);
          break;
        }
      }
    }

    const trimmed = processedLine.trim();
    if (!trimmed) continue;

    // Detecta comandos USE na linha
    const useMatches = trimmed.matchAll(/\bUSE\s+([`'"]?[\w-]+[`'"]?)/gi);
    for (const match of useMatches) {
      if (match && match[1]) {
        activeDb = match[1].replace(/[`'"]/g, '');
      }
    }
  }

  return activeDb;
}

interface EditorWorkspaceProps {
  tabs: TabItem[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onCloseAllTabs?: () => void;
  onCloseOtherTabs?: (id: string) => void;
  onNewBlankTab: () => void;
  onOpenSolution: (solution: SolutionItem) => void;
  solutions: SolutionItem[];
  onUpdateContent: (id: string, content: string) => void;
  onRunQuery: () => void;
  onRunSnippet: (snippet: string, baseStartLine?: number) => void;
  onReviewSnippet: (snippet: string, runtimeError?: string, targetRange?: ReviewTargetRange) => void;
  zoomLevel: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  theme: ThemeMode;
  fontTheme: FontTheme;
  onRenameTab: (id: string, newTitle: string) => void;
  onExportScript?: () => void;
  onToggleTheme?: () => void;
  onToggleFontTheme?: () => void;
  schemas: DatabaseSchema[];
  activeDatabase: string;
  editorRefOut?: React.MutableRefObject<any>;
  onSelectDatabase?: (dbName: string) => void;
  results?: QueryResult[];
  executedTabId?: string;
  selectedResultIndex?: number;
  onSelectResultIndex?: (index: number, fromGutterClick?: boolean) => void;
  preferences?: AppPreferences;
  user?: any;
  userProfile?: UserProfile | null;
  teacherClasses?: ClassItem[];
  classroomMode?: ClassroomMode;
  isExamModeActive?: boolean;
  isEditorFrozen?: boolean;
  classroomName?: string;
  examStartedAt?: string | null;
  examDurationMinutes?: number | null;
  examSessionId?: string | null;
  examTimeoutPolicy?: 'extra_time' | 'auto_close' | null;
  examRequireScreenCapture?: boolean | null;
  isScreenCaptureActive?: boolean;
  onRequestScreenCapture?: () => void;
  onExamTimeExpiredAutoSubmit?: () => void;
  savedScripts?: SavedScriptItem[];
  onSelectSavedScript?: (script: SavedScriptItem) => void;
  classExamples?: SavedScriptItem[];
  classExercises?: SavedScriptItem[];
  classSolutions?: SavedScriptItem[];
  classExams?: SavedScriptItem[];
  deliveredExams?: SavedScriptItem[];
  correctionItems?: CorrectionMenuItem[];
  onSelectCorrectionItem?: (item: CorrectionMenuItem) => void;
  activeCorrectionId?: string | null;
  onDeliverExam?: () => void;
  onExportExamBackup?: () => void;
  onScriptSaved?: (savedScript?: SavedScriptItem) => void;
  onBindTabSavedScript?: (tabId: string, savedScriptId: string, newTitle?: string) => void;
  onToggleStudentMirrorLive?: (tabId: string) => void;
  onReturnToTeacherPanel?: () => void;
}

// Registro global de provedores de autocompletar do Monaco para evitar duplicação em re-renderizações e troca de abas
let globalMonacoCompletionDisposables: { dispose: () => void }[] = [];

export const EditorWorkspace: React.FC<EditorWorkspaceProps> = ({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onCloseAllTabs,
  onCloseOtherTabs,
  onNewBlankTab,
  onOpenSolution,
  solutions,
  onUpdateContent,
  onRunQuery,
  onRunSnippet,
  onReviewSnippet,
  zoomLevel,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  theme,
  fontTheme,
  onRenameTab,
  onExportScript,
  onToggleTheme,
  onToggleFontTheme,
  schemas,
  activeDatabase,
  editorRefOut,
  onSelectDatabase,
  results = [],
  executedTabId = '',
  selectedResultIndex = 0,
  onSelectResultIndex,
  preferences = DEFAULT_APP_PREFERENCES,
  user,
  userProfile,
  teacherClasses = [],
  classroomMode = 'normal',
  isExamModeActive = false,
  isEditorFrozen = false,
  classroomName,
  examStartedAt,
  examDurationMinutes,
  examSessionId,
  examTimeoutPolicy = 'extra_time',
  examRequireScreenCapture = false,
  isScreenCaptureActive = false,
  onRequestScreenCapture,
  onExamTimeExpiredAutoSubmit,
  savedScripts = [],
  onSelectSavedScript,
  classExamples = [],
  classExercises = [],
  classSolutions = [],
  classExams = [],
  deliveredExams = [],
  correctionItems = [],
  onSelectCorrectionItem,
  activeCorrectionId = null,
  onDeliverExam,
  onExportExamBackup,
  onScriptSaved,
  onBindTabSavedScript,
  onToggleStudentMirrorLive,
  onReturnToTeacherPanel,
}) => {
  const preferencesRef = useRef<AppPreferences>(preferences);
  preferencesRef.current = preferences;
  const editorRef = useRef<any>(null);
  const monacoInstanceRef = useRef<any>(null);
  const tabsContainerRef = useRef<HTMLDivElement>(null);
  const onSelectDatabaseRef = useRef(onSelectDatabase);
  onSelectDatabaseRef.current = onSelectDatabase;
  const onRunQueryRef = useRef(onRunQuery);
  onRunQueryRef.current = onRunQuery;
  const onRunSnippetRef = useRef(onRunSnippet);
  onRunSnippetRef.current = onRunSnippet;
  const onReviewSnippetRef = useRef(onReviewSnippet);
  onReviewSnippetRef.current = onReviewSnippet;
  const onExportScriptRef = useRef(onExportScript);
  onExportScriptRef.current = onExportScript;
  const resultsRef = useRef<QueryResult[]>(results);
  resultsRef.current = results;
  const executedTabIdRef = useRef<string>(executedTabId);
  executedTabIdRef.current = executedTabId;
  const selectedResultIndexRef = useRef<number>(selectedResultIndex);
  selectedResultIndexRef.current = selectedResultIndex;
  const onSelectResultIndexRef = useRef(onSelectResultIndex);
  onSelectResultIndexRef.current = onSelectResultIndex;

  // Decorações do Monaco para marcadores ✓/✖ no gutter e rastreamento de intervalos dos comandos executados
  const visualDecorationIdsRef = useRef<string[]>([]);
  const trackedRangeDecorationIdsRef = useRef<string[]>([]);

  // Estado e métodos para renomeação de abas (duplo clique ou F2)
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState<string>('');
  const editInputRef = useRef<HTMLInputElement>(null);

  // Modal de salvar script no perfil ("Salvar Como no Perfil")
  const [isSaveScriptModalOpen, setIsSaveScriptModalOpen] = useState<boolean>(false);
  const [saveToastMessage, setSaveToastMessage] = useState<string | null>(null);

  const { openAuthModal } = useAuth();

  // Menu de contexto suspenso customizado do Editor de Script (elimina 100% de itens indesejados)
  const [editorContextMenu, setEditorContextMenu] = useState<{
    visible: boolean;
    x: number;
    y: number;
  }>({ visible: false, x: 0, y: 0 });
  const editorContextMenuRef = useRef<HTMLDivElement>(null);

  const handleOpenContextMenu = useCallback((clientX: number, clientY: number) => {
    const x = Math.max(10, Math.min(clientX, window.innerWidth - 300));
    const y = Math.max(10, Math.min(clientY, window.innerHeight - 240));
    setEditorContextMenu({ visible: true, x, y });
  }, []);

  const handleCloseContextMenu = useCallback(() => {
    setEditorContextMenu(prev => prev.visible ? { ...prev, visible: false } : prev);
  }, []);

  // Cronômetro da Avaliação (suporta modo Tempo Extra ou Fechamento Automático)
  const [examRemainingSeconds, setExamRemainingSeconds] = useState<number | null>(null);
  const [examExtraSeconds, setExamExtraSeconds] = useState<number>(0);
  const autoExpiredSessionTriggeredRef = useRef<string | null>(null);
  const onExamTimeExpiredRef = useRef(onExamTimeExpiredAutoSubmit);

  useEffect(() => {
    onExamTimeExpiredRef.current = onExamTimeExpiredAutoSubmit;
  }, [onExamTimeExpiredAutoSubmit]);

  useEffect(() => {
    if (!isExamModeActive || !examStartedAt || !examDurationMinutes || examDurationMinutes <= 0) {
      setExamRemainingSeconds(null);
      setExamExtraSeconds(0);
      return;
    }

    const updateTimer = () => {
      const startMs = new Date(examStartedAt).getTime();
      const totalSec = examDurationMinutes * 60;
      const elapsedSec = Math.floor((Date.now() - startMs) / 1000);
      const diff = totalSec - elapsedSec;
      if (diff >= 0) {
        setExamRemainingSeconds(diff);
        setExamExtraSeconds(0);
        if (diff > 0) {
          autoExpiredSessionTriggeredRef.current = null;
        }
      } else {
        setExamRemainingSeconds(0);
        setExamExtraSeconds(Math.abs(diff));
        const sessionKey = examSessionId || examStartedAt;
        if (
          examTimeoutPolicy === 'auto_close' &&
          sessionKey &&
          autoExpiredSessionTriggeredRef.current !== sessionKey
        ) {
          autoExpiredSessionTriggeredRef.current = sessionKey;
          onExamTimeExpiredRef.current?.();
        }
      }
    };

    updateTimer();
    const timer = setInterval(updateTimer, 1000);
    return () => clearInterval(timer);
  }, [isExamModeActive, examStartedAt, examDurationMinutes, examSessionId, examTimeoutPolicy]);

  const formatTimerDuration = (totalSeconds: number): string => {
    const safe = Math.max(0, totalSeconds);
    const hours = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    if (hours > 0) {
      return `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
    }
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  const formattedExamTimer = useMemo(() => {
    if (examRemainingSeconds === null) return null;
    if (examRemainingSeconds === 0 && examExtraSeconds > 0 && examTimeoutPolicy === 'extra_time') {
      return `+${formatTimerDuration(examExtraSeconds)}`;
    }
    return formatTimerDuration(examRemainingSeconds);
  }, [examRemainingSeconds, examExtraSeconds, examTimeoutPolicy]);

  useEffect(() => {
    const handleGlobalClick = (e: MouseEvent) => {
      if (editorContextMenuRef.current && !editorContextMenuRef.current.contains(e.target as Node)) {
        handleCloseContextMenu();
      }
    };
    const handleGlobalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCloseContextMenu();
      }
    };
    if (editorContextMenu.visible) {
      window.addEventListener('mousedown', handleGlobalClick);
      window.addEventListener('keydown', handleGlobalKey);
      return () => {
        window.removeEventListener('mousedown', handleGlobalClick);
        window.removeEventListener('keydown', handleGlobalKey);
      };
    }
  }, [editorContextMenu.visible, handleCloseContextMenu]);

  const startRenaming = useCallback((tabId: string, currentTitle: string) => {
    setEditingTabId(tabId);
    setEditingTitle(currentTitle);
  }, []);

  const commitRename = useCallback(() => {
    if (editingTabId) {
      let trimmed = editingTitle.trim();
      if (trimmed) {
        const currentTab = tabs.find(t => t.id === editingTabId);
        const originalExt = currentTab?.title && currentTab.title.includes('.')
          ? currentTab.title.substring(currentTab.title.lastIndexOf('.'))
          : '';
        if (originalExt && !trimmed.includes('.')) {
          trimmed = `${trimmed}${originalExt}`;
        }
        onRenameTab(editingTabId, trimmed);
      }
      setEditingTabId(null);
    }
  }, [editingTabId, editingTitle, onRenameTab, tabs]);

  const cancelRename = useCallback(() => {
    setEditingTabId(null);
  }, []);

  // Ao iniciar a renomeação, foca no input e seleciona somente o nome do arquivo, sem a extensão
  useEffect(() => {
    if (editingTabId && editInputRef.current) {
      const input = editInputRef.current;
      input.focus();
      const dotIndex = input.value.lastIndexOf('.');
      if (dotIndex > 0) {
        input.setSelectionRange(0, dotIndex);
      } else {
        input.select();
      }
    }
  }, [editingTabId]);

  // Sincroniza dinamicamente o tema de sintaxe e cores no Monaco quando theme ou fontTheme mudam
  useEffect(() => {
    if (monacoInstanceRef.current) {
      const themeId = getMonacoThemeName(theme, fontTheme);
      monacoInstanceRef.current.editor.setTheme(themeId);
    }
  }, [theme, fontTheme]);

  const currentTabIdRef = useRef<string>(activeTabId);
  currentTabIdRef.current = activeTabId;
  const isAutoCapitalizingRef = useRef<boolean>(false);
  const completionProviderRef = useRef<any>(null);

  // Limpa disposables globais de autocompletar ao desmontar o componente
  useEffect(() => {
    return () => {
      globalMonacoCompletionDisposables.forEach((d) => {
        try {
          d.dispose();
        } catch (_) {}
      });
      globalMonacoCompletionDisposables = [];
    };
  }, []);

  // Sistema de buffer e debounce de digitação para garantir 120 FPS e eliminar 100% do atraso do cursor
  const contentDebounceTimerRef = useRef<any>(null);
  const pendingContentRef = useRef<Record<string, string>>({});

  const flushPendingContent = useCallback(() => {
    if (contentDebounceTimerRef.current) {
      clearTimeout(contentDebounceTimerRef.current);
      contentDebounceTimerRef.current = null;
    }
    const currentId = currentTabIdRef.current;
    if (currentId && pendingContentRef.current[currentId] !== undefined) {
      const content = pendingContentRef.current[currentId];
      delete pendingContentRef.current[currentId];
      onUpdateContent(currentId, content);
    }
  }, [onUpdateContent]);

  const handleEditorContentChange = useCallback((val: string | undefined) => {
    const text = val || '';
    const tabId = currentTabIdRef.current;
    if (!tabId) return;

    pendingContentRef.current[tabId] = text;

    if (contentDebounceTimerRef.current) {
      clearTimeout(contentDebounceTimerRef.current);
    }
    contentDebounceTimerRef.current = setTimeout(() => {
      contentDebounceTimerRef.current = null;
      if (pendingContentRef.current[tabId] !== undefined) {
        const toSave = pendingContentRef.current[tabId];
        delete pendingContentRef.current[tabId];
        onUpdateContent(tabId, toSave);
      }
    }, 350);
  }, [onUpdateContent]);

  // Limpa o timer de debounce no unmount e descarrega qualquer texto pendente
  useEffect(() => {
    return () => {
      if (contentDebounceTimerRef.current) {
        clearTimeout(contentDebounceTimerRef.current);
        const currentId = currentTabIdRef.current;
        if (currentId && pendingContentRef.current[currentId] !== undefined) {
          const content = pendingContentRef.current[currentId];
          delete pendingContentRef.current[currentId];
          onUpdateContent(currentId, content);
        }
      }
    };
  }, [onUpdateContent]);

  // Menu de contexto com clique com botão direito na aba
  const [tabContextMenu, setTabContextMenu] = useState<{
    visible: boolean;
    x: number;
    y: number;
    tabId: string;
    tabTitle: string;
  }>({
    visible: false,
    x: 0,
    y: 0,
    tabId: '',
    tabTitle: '',
  });
  const tabContextMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (tabContextMenuRef.current && !tabContextMenuRef.current.contains(e.target as Node)) {
        setTabContextMenu(prev => ({ ...prev, visible: false }));
      }
    };
    if (tabContextMenu.visible) {
      window.addEventListener('mousedown', handleClickOutside);
      return () => window.removeEventListener('mousedown', handleClickOutside);
    }
  }, [tabContextMenu.visible]);

  // Rola automaticamente a barra de abas até o final (exibindo a última aba e o botão +)
  useEffect(() => {
    if (tabsContainerRef.current) {
      tabsContainerRef.current.scrollTo({
        left: tabsContainerRef.current.scrollWidth,
        behavior: 'smooth',
      });
    }
  }, [tabs.length, activeTabId]);
  const schemasRef = useRef(schemas);
  schemasRef.current = schemas;
  const activeDatabaseRef = useRef(activeDatabase);
  activeDatabaseRef.current = activeDatabase;
  const isExamModeActiveRef = useRef(isExamModeActive);
  isExamModeActiveRef.current = isExamModeActive;
  const classroomModeRef = useRef(classroomMode);
  classroomModeRef.current = classroomMode;
  const spellcheckTimerRef = useRef<number | null>(null);

  const scheduleSpellcheck = useCallback((delayMs = 280) => {
    if (spellcheckTimerRef.current) {
      window.clearTimeout(spellcheckTimerRef.current);
      spellcheckTimerRef.current = null;
    }

    const runCheck = () => {
      const ed = editorRef.current;
      const monaco = monacoInstanceRef.current;
      const currentModel = ed?.getModel?.();
      if (!monaco || !currentModel || currentModel.isDisposed?.()) return;

      if (isExamModeActiveRef.current || classroomModeRef.current === 'exam') {
        monaco.editor.setModelMarkers(currentModel, 'sql-spellchecker', []);
        return;
      }

      const sqlText = currentModel.getValue();
      const diagnostics = analyzeSqlDiagnostics(sqlText, activeDatabaseRef.current, schemasRef.current);
      const monacoMarkers = diagnostics.map((d) => ({
        startLineNumber: d.startLineNumber,
        startColumn: d.startColumn,
        endLineNumber: d.endLineNumber,
        endColumn: d.endColumn,
        message: d.message,
        severity:
          d.severity === 'error'
            ? monaco.MarkerSeverity.Error
            : monaco.MarkerSeverity.Warning,
        source: 'Corretor SQL',
      }));
      monaco.editor.setModelMarkers(currentModel, 'sql-spellchecker', monacoMarkers);
    };

    if (delayMs <= 0) {
      runCheck();
    } else {
      spellcheckTimerRef.current = window.setTimeout(() => {
        spellcheckTimerRef.current = null;
        runCheck();
      }, delayMs);
    }
  }, []);

  const activeTab = tabs.find(t => t.id === activeTabId) || tabs[0];

  // Sincroniza alterações externas de conteúdo no modelo do editor Monaco quando a aba não está sendo ativamente digitada
  useEffect(() => {
    if (!editorRef.current || !activeTab) return;
    const currentVal = editorRef.current.getValue();
    if (activeTab.content !== currentVal && !pendingContentRef.current[activeTab.id]) {
      const prevScrollTop = editorRef.current.getScrollTop?.() ?? 0;
      editorRef.current.setValue(activeTab.content);
      if (activeTab.studentMirror?.isLiveSync && prevScrollTop > 0) {
        requestAnimationFrame(() => {
          editorRef.current?.setScrollTop?.(prevScrollTop);
        });
      }
    }
    if (monacoInstanceRef.current) {
      try {
        monacoInstanceRef.current.editor.remeasureFonts();
        editorRef.current.layout();
      } catch (_) {}
    }
  }, [activeTab?.id, activeTab?.content]);

  // Dispara toast temporário de confirmação de salvamento
  const triggerSaveToast = useCallback((msg: string) => {
    setSaveToastMessage(msg);
    setTimeout(() => {
      setSaveToastMessage(null);
    }, 3000);
  }, []);

  // Salvar no Perfil (Ctrl+S):
  // - Se já for uma guia salva do próprio usuário: atualiza diretamente no Firestore e notifica.
  // - Se for o primeiro salvamento: salva como Script Pessoal ('student_saved') para aparecer em Carregar Scripts Salvos.
  const handleDirectSaveToProfile = useCallback(async (tabToSaveOverride?: TabItem) => {
    flushPendingContent();
    const tabToSave = tabToSaveOverride || tabs.find(t => t.id === currentTabIdRef.current) || activeTab;
    if (!tabToSave) return;

    if (!user) {
      if (window.confirm('Você precisa estar conectado à sua conta para salvar scripts no seu perfil. Deseja entrar agora?')) {
        openAuthModal('login');
      }
      return;
    }

    const content = editorRef.current && tabToSave.id === currentTabIdRef.current
      ? editorRef.current.getValue()
      : tabToSave.content;

    const authorName = userProfile?.displayName || user.displayName || user.email?.split('@')[0] || 'Usuário';
    const authorEmail = userProfile?.email || user.email || '';
    const authorRole = userProfile?.role || 'aluno';

    // Verifica se o script vinculado pertence realmente ao usuário logado
    const ownedSavedScript = tabToSave.savedScriptId
      ? savedScripts.find((s) => s.id === tabToSave.savedScriptId && s.authorUid === user.uid)
      : undefined;

    // Regra estrita: scripts da categoria 'exam_submission' e guias do Modo Correção
    // são imutáveis e nunca podem sobrescrever o registro original da avaliação
    const isImmutableSource = isImmutableCorrectionTab(tabToSave, ownedSavedScript);

    try {
      if (isImmutableSource) {
        // Aluno pode editar/testar no editor e salvar como uma NOVA cópia pessoal em Scripts Salvos,
        // mas a entrega original e os arquivos oficiais da avaliação nunca são sobrescritos.
        const cleanTitle = formatScriptFileName(buildPersonalCopyFileNameFromTab(tabToSave.title));
        const saved = await saveScript({
          title: cleanTitle,
          description: `Cópia pessoal de estudo criada a partir do Modo Correção/Entrega em ${new Date().toLocaleString('pt-BR')}`,
          content: content ?? '',
          authorUid: user.uid,
          authorName,
          authorEmail,
          authorRole,
          category: 'student_saved',
          classIds: ['all'],
          isTemporary: false,
        });

        onBindTabSavedScript?.(tabToSave.id, saved.id, cleanTitle);
        onScriptSaved?.(saved);
        triggerSaveToast(`Salvo como nova cópia pessoal "${cleanTitle}" em Scripts Salvos (original protegido).`);
        return;
      }

      if (tabToSave.savedScriptId && ownedSavedScript) {
        // Guia já salva pelo próprio usuário: atualiza mantendo sua categoria original
        const cleanTitle = formatScriptFileName(tabToSave.title);
        const updated = await saveScript(
          {
            title: cleanTitle,
            description: ownedSavedScript.description || '',
            content: content ?? '',
            authorUid: user.uid,
            authorName,
            authorEmail,
            authorRole,
            category: ownedSavedScript.category || 'student_saved',
            classIds: ownedSavedScript.classIds && ownedSavedScript.classIds.length > 0 ? ownedSavedScript.classIds : ['all'],
          },
          tabToSave.savedScriptId
        );
        onScriptSaved?.(updated);
        triggerSaveToast(`Script "${updated.title}" atualizado com sucesso!`);
      } else {
        // Primeiro salvamento (ou cópia pessoal de script externo): salva com categoria padrão 'student_saved' (Script Pessoal)
        const cleanTitle = formatScriptFileName(tabToSave.title || 'script.sql');
        const saved = await saveScript({
          title: cleanTitle,
          description: '',
          content: content ?? '',
          authorUid: user.uid,
          authorName,
          authorEmail,
          authorRole,
          category: 'student_saved',
          classIds: ['all'],
          isTemporary: false,
        });

        onBindTabSavedScript?.(tabToSave.id, saved.id, cleanTitle);
        onScriptSaved?.(saved);
        triggerSaveToast(`Script Pessoal "${cleanTitle}" salvo no seu perfil!`);
      }
    } catch (err: any) {
      console.error('[handleDirectSaveToProfile error]', err);
      alert('Erro ao salvar script no perfil: ' + (err?.message || 'Tente novamente.'));
    }
  }, [
    flushPendingContent,
    tabs,
    activeTab,
    user,
    userProfile,
    savedScripts,
    openAuthModal,
    onScriptSaved,
    onBindTabSavedScript,
    triggerSaveToast,
  ]);

  // Exportar script da aba ativa como arquivo .sql para download
  const handleExportCurrentScript = useCallback(() => {
    flushPendingContent();
    const tabToExport = tabs.find(t => t.id === currentTabIdRef.current) || activeTab;
    if (!tabToExport) return;
    const content = editorRef.current ? editorRef.current.getValue() : tabToExport.content;
    const rawTitle = tabToExport.title || 'script';
    const filename = rawTitle.endsWith('.sql') ? rawTitle : `${rawTitle}.sql`;

    const blob = new Blob([content || ''], { type: 'text/sql;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, [tabs, activeTab]);

  // Executa de forma unificada o trecho selecionado ou o comando na linha do cursor (Alt+E / Menu de Contexto)
  const runCurrentSnippetFromEditor = useCallback(() => {
    flushPendingContent();
    const ed = editorRef.current;
    if (ed) {
      const selection = ed.getSelection();
      const model = ed.getModel();
      const pos = ed.getPosition();

      // Sincroniza banco ativo caso haja comando USE precedente no script
      if (model && pos && onSelectDatabaseRef.current) {
        const detectedDb = findActiveDatabaseAtPosition(model.getValue(), pos);
        if (detectedDb) {
          const matchedDb = (schemasRef.current || []).find(
            s => s.name.toLowerCase() === detectedDb.toLowerCase()
          );
          const finalDbName = matchedDb ? matchedDb.name : detectedDb;
          if (finalDbName !== activeDatabaseRef.current) {
            onSelectDatabaseRef.current(finalDbName);
          }
        }
      }

      if (selection && !selection.isEmpty()) {
        const text = model?.getValueInRange(selection);
        if (text && text.trim()) {
          onRunSnippetRef.current(text.trim(), selection.startLineNumber);
          return;
        }
      }

      if (model && pos) {
        const extracted = extractStatementAtCursor(model.getValue(), pos);
        if (extracted && extracted.statement.trim()) {
          onRunSnippetRef.current(extracted.statement.trim(), extracted.startLine);
          return;
        }
      }
    }
    onRunQueryRef.current();
  }, [flushPendingContent]);

  // Revisa de forma unificada o trecho selecionado ou o comando na linha do cursor (Alt+R / Menu de Contexto)
  const reviewCurrentSnippetFromEditor = useCallback(() => {
    flushPendingContent();
    const ed = editorRef.current;
    let codeToReview = '';
    let targetRange: ReviewTargetRange | undefined;
    if (ed) {
      const selection = ed.getSelection();
      const model = ed.getModel();
      const pos = ed.getPosition();

      // Sincroniza banco ativo caso haja comando USE precedente no script
      if (model && pos && onSelectDatabaseRef.current) {
        const detectedDb = findActiveDatabaseAtPosition(model.getValue(), pos);
        if (detectedDb) {
          const matchedDb = (schemasRef.current || []).find(
            s => s.name.toLowerCase() === detectedDb.toLowerCase()
          );
          const finalDbName = matchedDb ? matchedDb.name : detectedDb;
          if (finalDbName !== activeDatabaseRef.current) {
            onSelectDatabaseRef.current(finalDbName);
          }
        }
      }

      if (selection && !selection.isEmpty() && model) {
        const fullVal = model.getValue();
        const startOffset = model.getOffsetAt({
          lineNumber: selection.startLineNumber,
          column: selection.startColumn,
        });
        const endOffset = model.getOffsetAt({
          lineNumber: selection.endLineNumber,
          column: selection.endColumn,
        });
        const rawSel = fullVal.slice(startOffset, endOffset);
        const leadLen = rawSel.length - rawSel.trimStart().length;
        const trailLen = rawSel.length - rawSel.trimEnd().length;
        const trimmedStart = startOffset + leadLen;
        const trimmedEnd = Math.max(trimmedStart, endOffset - trailLen);
        const startPos = model.getPositionAt(trimmedStart);
        const endPos = model.getPositionAt(trimmedEnd);

        codeToReview = rawSel.slice(leadLen, rawSel.length - trailLen);
        if (codeToReview) {
          targetRange = {
            tabId: currentTabIdRef.current,
            startLine: startPos.lineNumber,
            startColumn: startPos.column,
            endLine: endPos.lineNumber,
            endColumn: endPos.column,
          };
        }
      } else if (model && pos) {
        const extracted = extractStatementAtCursor(model.getValue(), pos);
        if (extracted && extracted.statement.trim()) {
          codeToReview = extracted.statement;
          targetRange = {
            tabId: currentTabIdRef.current,
            startLine: extracted.startLine,
            startColumn: extracted.startColumn,
            endLine: extracted.endLine,
            endColumn: extracted.endColumn,
          };
        }
      }
      if (!codeToReview.trim() && model) {
        const fullVal = model.getValue();
        if (fullVal.trim()) {
          const leadLen = fullVal.length - fullVal.trimStart().length;
          const trailLen = fullVal.length - fullVal.trimEnd().length;
          const startPos = model.getPositionAt(leadLen);
          const endPos = model.getPositionAt(Math.max(leadLen, fullVal.length - trailLen));
          codeToReview = fullVal.trim();
          targetRange = {
            tabId: currentTabIdRef.current,
            startLine: startPos.lineNumber,
            startColumn: startPos.column,
            endLine: endPos.lineNumber,
            endColumn: endPos.column,
          };
        }
      }
    }
    if (codeToReview.trim()) {
      onReviewSnippetRef.current(codeToReview.trim(), undefined, targetRange);
    }
  }, [flushPendingContent]);

  // Localiza qual resultado executado corresponde a uma linha do editor (usando ranges rastreados pelo Monaco)
  const findExecutedResultAtLine = useCallback((lineNumber: number): number => {
    const ed = editorRef.current;
    const model = ed?.getModel();
    const currentResults = resultsRef.current || [];
    if (!model || currentTabIdRef.current !== executedTabIdRef.current || currentResults.length === 0) {
      return -1;
    }

    const trackedIds = trackedRangeDecorationIdsRef.current;
    for (let i = 0; i < currentResults.length; i++) {
      const decId = trackedIds[i];
      const trackedRange = decId ? model.getDecorationRange(decId) : null;
      const startL = trackedRange ? trackedRange.startLineNumber : currentResults[i].startLine;
      const endL = trackedRange ? trackedRange.endLineNumber : (currentResults[i].endLine || startL);
      if (startL && endL && lineNumber >= startL && lineNumber <= endL) {
        return i;
      }
    }
    return -1;
  }, []);

  // 1. Cria decorações invisíveis de rastreamento de range sempre que uma nova execução (results) ocorre
  useEffect(() => {
    const ed = editorRef.current;
    const monaco = monacoInstanceRef.current;
    if (!ed || !monaco) return;
    const model = ed.getModel();
    if (!model) return;

    if (!executedTabId || activeTabId !== executedTabId || results.length === 0) {
      trackedRangeDecorationIdsRef.current = ed.deltaDecorations(trackedRangeDecorationIdsRef.current, []);
      return;
    }

    const lineCount = model.getLineCount();
    const rangeDecs = results.map(res => {
      const sLine = Math.max(1, Math.min(res.startLine || 1, lineCount));
      const eLine = Math.max(sLine, Math.min(res.endLine || sLine, lineCount));
      const eCol = model.getLineMaxColumn(eLine);
      return {
        range: new monaco.Range(sLine, 1, eLine, eCol),
        options: {
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      };
    });

    trackedRangeDecorationIdsRef.current = ed.deltaDecorations(trackedRangeDecorationIdsRef.current, rangeDecs);
  }, [results, executedTabId, activeTabId]);

  // 2. Renderiza os ícones ✓/✖ no gutter e o destaque visual do comando atualmente inspecionado na aba Retorno
  useEffect(() => {
    const ed = editorRef.current;
    const monaco = monacoInstanceRef.current;
    if (!ed || !monaco) return;
    const model = ed.getModel();
    if (!model) return;

    if (!executedTabId || activeTabId !== executedTabId || results.length === 0) {
      visualDecorationIdsRef.current = ed.deltaDecorations(visualDecorationIdsRef.current, []);
      return;
    }

    const lineCount = model.getLineCount();
    const newVisualDecs: any[] = [];
    const trackedIds = trackedRangeDecorationIdsRef.current;

    results.forEach((res, idx) => {
      const trackedRange = trackedIds[idx] ? model.getDecorationRange(trackedIds[idx]) : null;
      const sLine = Math.max(
        1,
        Math.min(trackedRange ? trackedRange.startLineNumber : (res.startLine || 1), lineCount)
      );
      const eLine = Math.max(
        sLine,
        Math.min(trackedRange ? trackedRange.endLineNumber : (res.endLine || sLine), lineCount)
      );

      const isSuccess = res.status === 'success';
      const summaryLabel = isSuccess
        ? `${res.rows.length} registro(s) • ${res.executionTimeMs}ms`
        : `Erro: ${res.errorMessage || 'Falha na execução'}`;

      newVisualDecs.push({
        range: new monaco.Range(sLine, 1, sLine, 1),
        options: {
          glyphMarginClassName: isSuccess
            ? 'sql-gutter-marker sql-gutter-success'
            : 'sql-gutter-marker sql-gutter-error',
          glyphMarginHoverMessage: {
            value: `**Comando #${idx + 1}** (${isSuccess ? 'Sucesso' : 'Falha'}) — ${summaryLabel}${
              results.length > 1 ? '\n\n*Clique para inspecionar este retorno*' : ''
            }`,
          },
        },
      });

      if (results.length > 1 && idx === selectedResultIndex) {
        newVisualDecs.push({
          range: new monaco.Range(sLine, 1, eLine, 1),
          options: {
            isWholeLine: true,
            className: 'sql-active-result-block',
            linesDecorationsClassName: 'sql-active-result-bar',
          },
        });
      }
    });

    visualDecorationIdsRef.current = ed.deltaDecorations(visualDecorationIdsRef.current, newVisualDecs);
  }, [results, executedTabId, activeTabId, selectedResultIndex]);

  // Corretor ortográfico SQL em tempo real (múltiplos erros + vírgulas proibidas):
  // ativo apenas nos modos Normal e Sala de Aula; estritamente desligado no Modo Avaliação.
  useEffect(() => {
    const spellcheckDisabled = isExamModeActive || classroomMode === 'exam';
    scheduleSpellcheck(spellcheckDisabled ? 0 : 250);
    return () => {
      if (spellcheckTimerRef.current) {
        window.clearTimeout(spellcheckTimerRef.current);
        spellcheckTimerRef.current = null;
      }
    };
  }, [activeTabId, activeTab?.content, activeDatabase, schemas, isExamModeActive, classroomMode, scheduleSpellcheck]);

  const handleEditorDidMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoInstanceRef.current = monaco;
    registerAllMonacoThemes(monaco);
    registerEnhancedSqlLanguage(monaco);
    monaco.editor.setTheme(getMonacoThemeName(theme, fontTheme));

    if (editorRefOut) {
      editorRefOut.current = editor;
    }

    // Sincronização contínua e recálculo de métricas de fontes no Monaco para eliminar 100% do drift de cursor
    const triggerFontRemeasure = () => {
      try {
        monaco.editor.remeasureFonts();
        editor.layout();
      } catch (_) {}
    };

    if (typeof document !== 'undefined' && 'fonts' in document) {
      document.fonts.ready.then(triggerFontRemeasure);
      document.fonts.addEventListener('loadingdone', triggerFontRemeasure);
    }

    // Disparos automáticos pós-montagem cobrindo o ciclo de download e renderização de fontes
    [30, 100, 250, 600, 1200, 2500].forEach((delay) => {
      setTimeout(() => {
        if (!editor.getDomNode()) return;
        triggerFontRemeasure();
      }, delay);
    });

    // Atalho F2 dentro do editor Monaco para renomear o script ativo
    editor.addCommand(monaco.KeyCode.F2, () => {
      const targetId = currentTabIdRef.current;
      const tabToRename = tabs.find(t => t.id === targetId) || activeTab;
      if (tabToRename) {
        startRenaming(tabToRename.id, tabToRename.title);
      }
    });

    // Atalhos para alternar cores do tema e cores das letras direto do editor
    if (onToggleTheme) {
      editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.KeyT, () => {
        onToggleTheme();
      });
    }
    if (onToggleFontTheme) {
      editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.KeyL, () => {
        onToggleFontTheme();
      });
    }

    // Diagnóstico inicial após montagem do Monaco Editor
    scheduleSpellcheck(80);

    // Auto-capitalização em tempo real + Auto-inserção inteligente de ';' no comando anterior não finalizado
    editor.onDidChangeModelContent((e) => {
      scheduleSpellcheck(280);
      if (isAutoCapitalizingRef.current) return;
      if (!e.changes || e.changes.length === 0) return;

      const model = editor.getModel();
      if (!model) return;

      const autoUpperEnabled = preferencesRef.current?.editor?.autoUppercaseKeywords ?? true;
      const autoSemiEnabled = preferencesRef.current?.editor?.autoInsertSemicolon ?? true;

      for (const change of e.changes) {
        const lineNumber = change.range.startLineNumber;

        // Caso A: Autocomplete de palavra-chave composta (ex: 'INSERT INTO', 'DELETE FROM', 'CREATE TABLE')
        const multiWordAutocompleteMatch = change.text.match(
          /^(SELECT|INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|USE|TRUNCATE|SHOW|DESCRIBE)\s+[A-Z_]+$/i
        );
        if (autoSemiEnabled && multiWordAutocompleteMatch && change.text.length <= 25) {
          const verbUpper = multiWordAutocompleteMatch[1].toUpperCase();
          const sqlBefore = model.getValueInRange(
            new monaco.Range(1, 1, lineNumber, change.range.startColumn)
          );
          if (!isOffsetInsideCommentOrString(sqlBefore)) {
            const semiOffset = detectMissingPreviousSemicolon(sqlBefore, verbUpper, lineNumber);
            if (semiOffset !== null) {
              const semiPos = model.getPositionAt(semiOffset);
              queueMicrotask(() => {
                if (model.isDisposed()) return;
                const charAfter = model.getValueInRange(
                  new monaco.Range(semiPos.lineNumber, semiPos.column, semiPos.lineNumber, semiPos.column + 1)
                );
                if (charAfter === ';') return;
                const currentSelections = editor.getSelections() || [];
                isAutoCapitalizingRef.current = true;
                try {
                  model.pushEditOperations(
                    currentSelections,
                    [
                      {
                        range: new monaco.Range(
                          semiPos.lineNumber,
                          semiPos.column,
                          semiPos.lineNumber,
                          semiPos.column
                        ),
                        text: ';',
                      },
                    ],
                    () => {
                      if (currentSelections.length === 0) return null;
                      return currentSelections.map((sel: any) => {
                        let sCol = sel.startColumn;
                        let eCol = sel.endColumn;
                        if (semiPos.lineNumber === sel.startLineNumber && semiPos.column <= sel.startColumn) sCol += 1;
                        if (semiPos.lineNumber === sel.endLineNumber && semiPos.column <= sel.endColumn) eCol += 1;
                        return new monaco.Selection(sel.startLineNumber, sCol, sel.endLineNumber, eCol);
                      });
                    }
                  );
                } finally {
                  isAutoCapitalizingRef.current = false;
                }
              });
            }
          }
          continue;
        }

        // Caso B: Digitação tecla por tecla (ignora colagens grandes)
        if (change.text.length > 5) continue;

        // Dispara quando o usuário digita delimitadores como espaço, quebra de linha, parênteses, vírgula ou ponto-e-vírgula
        if (!/[\s\(\,\;\)\n\t]/.test(change.text)) continue;

        const lineContent = model.getLineContent(lineNumber);
        const textBeforeChange = lineContent.substring(0, change.range.startColumn - 1);

        // Extrai a palavra imediatamente anterior ao delimitador digitado
        const match = textBeforeChange.match(/([a-zA-Z_][a-zA-Z0-9_]*)$/);
        if (!match) continue;

        const rawWord = match[1];
        const lowerWord = rawWord.toLowerCase();

        // Se for acesso de propriedade/coluna precedido por ponto (ex: tb.from ou tabela.campo), ignora
        const charBeforeWord = textBeforeChange.charAt(textBeforeChange.length - rawWord.length - 1);
        if (charBeforeWord === '.') continue;

        const wordStartCol = (change.range.startColumn - 1) - rawWord.length + 1;
        const wordEndCol = change.range.startColumn;

        // Verifica o prefixo completo desde o início do arquivo para ignorar comentários /* ... */, --, # e strings
        const sqlBeforeWord = model.getValueInRange(
          new monaco.Range(1, 1, lineNumber, wordStartCol)
        );
        if (isOffsetInsideCommentOrString(sqlBeforeWord)) continue;

        const mappedKeyword = SQL_KEYWORDS_MAP[lowerWord];
        const needsCapitalize = Boolean(autoUpperEnabled && mappedKeyword && rawWord !== mappedKeyword);
        const candidateVerbUpper = mappedKeyword || rawWord.toUpperCase();

        // Auto-inserção de ';' dispara apenas quando o delimitador digitado após o verbo primário é espaço/Enter/Tab
        const isWhitespaceDelimiter = /\s/.test(change.text);
        let semiPos: { lineNumber: number; column: number } | null = null;
        if (autoSemiEnabled && isWhitespaceDelimiter && AUTO_SEMICOLON_VERBS.has(candidateVerbUpper)) {
          const semiOffset = detectMissingPreviousSemicolon(
            sqlBeforeWord,
            candidateVerbUpper,
            lineNumber
          );
          if (semiOffset !== null) {
            semiPos = model.getPositionAt(semiOffset);
          }
        }

        if (!needsCapitalize && !semiPos) continue;

        const wordRange = new monaco.Range(lineNumber, wordStartCol, lineNumber, wordEndCol);

        // Executa as edições de forma atômica em microtask sem interromper a digitação nem deslocar o cursor
        queueMicrotask(() => {
          if (model.isDisposed()) return;
          const edits: Array<{ range: any; text: string }> = [];
          let resolvedSemiPos: { lineNumber: number; column: number } | null = null;

          if (semiPos) {
            const charAfter = model.getValueInRange(
              new monaco.Range(
                semiPos.lineNumber,
                semiPos.column,
                semiPos.lineNumber,
                semiPos.column + 1
              )
            );
            if (charAfter !== ';') {
              resolvedSemiPos = semiPos;
              edits.push({
                range: new monaco.Range(
                  semiPos.lineNumber,
                  semiPos.column,
                  semiPos.lineNumber,
                  semiPos.column
                ),
                text: ';',
              });
            }
          }

          if (needsCapitalize && mappedKeyword) {
            const currentWord = model.getValueInRange(wordRange);
            if (currentWord === rawWord) {
              edits.push({
                range: wordRange,
                text: mappedKeyword,
              });
            }
          }

          if (edits.length === 0) return;

          const currentSelections = editor.getSelections() || [];
          isAutoCapitalizingRef.current = true;
          try {
            model.pushEditOperations(
              currentSelections,
              edits,
              () => {
                if (currentSelections.length === 0) return null;
                return currentSelections.map((sel: any) => {
                  let sCol = sel.startColumn;
                  let eCol = sel.endColumn;
                  if (
                    resolvedSemiPos &&
                    resolvedSemiPos.lineNumber === sel.startLineNumber &&
                    resolvedSemiPos.column <= sel.startColumn
                  ) {
                    sCol += 1;
                  }
                  if (
                    resolvedSemiPos &&
                    resolvedSemiPos.lineNumber === sel.endLineNumber &&
                    resolvedSemiPos.column <= sel.endColumn
                  ) {
                    eCol += 1;
                  }
                  return new monaco.Selection(sel.startLineNumber, sCol, sel.endLineNumber, eCol);
                });
              }
            );
          } finally {
            isAutoCapitalizingRef.current = false;
          }
        });
      }
    });

    // Clique do mouse em qualquer comando executado (ou no ícone ✓/✖ do gutter) exibe seu resultado na aba Retorno
    editor.onMouseDown((e: any) => {
      if (e.event?.rightButton) return;
      const clickedLine = e.target?.position?.lineNumber;
      if (!clickedLine) return;

      const currentResults = resultsRef.current || [];
      if (currentTabIdRef.current !== executedTabIdRef.current || currentResults.length === 0) return;

      const matchedIdx = findExecutedResultAtLine(clickedLine);
      if (matchedIdx === -1) return;

      const isGutterClick =
        e.target?.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN ||
        e.target?.type === monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS;

      if (isGutterClick || (currentResults.length > 1 && matchedIdx !== selectedResultIndexRef.current)) {
        onSelectResultIndexRef.current?.(matchedIdx, isGutterClick);
      }
    });

    // Sincronização automática do Banco de Dados Ativo e navegação por teclado entre comandos executados
    let cursorDbTimer: any = null;
    editor.onDidChangeCursorPosition((e) => {
      // Se o aluno navegou com as setas do teclado entre comandos já executados, sincroniza o comando ativo no Retorno
      if (
        e.source === 'keyboard' &&
        currentTabIdRef.current === executedTabIdRef.current &&
        (resultsRef.current?.length || 0) > 1
      ) {
        const matchedIdx = findExecutedResultAtLine(e.position.lineNumber);
        if (matchedIdx !== -1 && matchedIdx !== selectedResultIndexRef.current) {
          onSelectResultIndexRef.current?.(matchedIdx, false);
        }
      }

      if (cursorDbTimer) clearTimeout(cursorDbTimer);
      cursorDbTimer = setTimeout(() => {
        const syncCursorUse = preferencesRef.current?.editor?.syncDatabaseWithCursorUse ?? true;
        if (!syncCursorUse) return;
        const model = editor.getModel();
        if (!model) return;
        const detectedDb = findActiveDatabaseAtPosition(model.getValue(), e.position);
        if (detectedDb && onSelectDatabaseRef.current) {
          const matchedDb = (schemasRef.current || []).find(s => s.name.toLowerCase() === detectedDb.toLowerCase());
          const finalDbName = matchedDb ? matchedDb.name : detectedDb;
          if (finalDbName !== activeDatabaseRef.current) {
            onSelectDatabaseRef.current(finalDbName);
          }
        }
      }, 120);
    });

    // Atalho global do editor: Ctrl+Enter / Cmd+Enter (Executar tudo)
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      flushPendingContent();
      onRunQueryRef.current();
    });

    // 1. Executar esse trecho (Alt+E)
    editor.addAction({
      id: 'sql-run-selection',
      label: 'Executar esse trecho (Alt+E)',
      keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.KeyE],
      contextMenuGroupId: '1_sql_actions',
      contextMenuOrder: 1,
      run: () => {
        runCurrentSnippetFromEditor();
      },
    });

    // 2. Revisar trecho (Alt+R)
    editor.addAction({
      id: 'sql-review-selection',
      label: 'Revisar trecho (Alt+R)',
      keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.KeyR],
      contextMenuGroupId: '1_sql_actions',
      contextMenuOrder: 2,
      run: () => {
        reviewCurrentSnippetFromEditor();
      },
    });

    // 3. Salvar no Perfil (Ctrl+S) com tecla de atalho
    editor.addAction({
      id: 'sql-save-profile',
      label: 'Salvar no Perfil (Ctrl+S)',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      contextMenuGroupId: '1_sql_actions',
      contextMenuOrder: 3,
      run: () => {
        handleDirectSaveToProfile();
      },
    });

    // 4. Salvar Como no Perfil (Ctrl+Alt+S)
    editor.addAction({
      id: 'sql-save-as-profile',
      label: 'Salvar Como no Perfil...',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyS],
      contextMenuGroupId: '1_sql_actions',
      contextMenuOrder: 4,
      run: () => {
        setIsSaveScriptModalOpen(true);
      },
    });

    // 5. Exportar Script .sql (Ctrl+Shift+S)
    editor.addAction({
      id: 'sql-export-script',
      label: 'Exportar Script .sql (Ctrl+Shift+S)',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyS],
      contextMenuGroupId: '1_sql_actions',
      contextMenuOrder: 5,
      run: () => {
        if (onExportScriptRef.current) {
          onExportScriptRef.current();
        } else {
          handleExportCurrentScript();
        }
      },
    });

    // 5. Alterar todas as ocorrências (Substituir) (Ctrl+F2 / Ctrl+H)
    editor.addAction({
      id: 'sql-find-and-replace',
      label: 'Alterar todas as ocorrências (Substituir)',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyH, monaco.KeyMod.CtrlCmd | monaco.KeyCode.F2],
      contextMenuGroupId: '1_sql_actions',
      contextMenuOrder: 5,
      run: (ed) => {
        ed.getAction('editor.action.startFindReplaceAction')?.run();
      },
    });

    // Ações de recortar/copiar via atalho suportam multi-cursor e linha inteira (seleção vazia)
    // registrando sincronamente no buffer interno para impedir falsos positivos no Ctrl+V.
    const extractMonacoCopyText = (isCut: boolean): string => {
      const model = editor.getModel();
      if (!model) return '';
      const selections = editor.getSelections();
      const selList = selections && selections.length > 0 ? selections : [];
      if (selList.length === 0) {
        const single = editor.getSelection();
        if (single) selList.push(single);
      }

      const chunks: string[] = [];
      for (const sel of selList) {
        if (!sel.isEmpty()) {
          chunks.push(model.getValueInRange(sel));
        } else {
          // Comportamento padrão VS Code / Monaco: seleção vazia copia/recorta a linha inteira
          chunks.push(`${model.getLineContent(sel.startLineNumber)}\n`);
        }
      }
      const joined = chunks.join('\n');
      if (isCut && selList.length > 0) {
        const edits = selList.map((sel) => {
          if (!sel.isEmpty()) {
            return { range: sel, text: '' };
          }
          const lineCount = model.getLineCount();
          if (sel.startLineNumber < lineCount) {
            return {
              range: {
                startLineNumber: sel.startLineNumber,
                startColumn: 1,
                endLineNumber: sel.startLineNumber + 1,
                endColumn: 1,
              },
              text: '',
            };
          }
          return {
            range: {
              startLineNumber: sel.startLineNumber,
              startColumn: 1,
              endLineNumber: sel.startLineNumber,
              endColumn: model.getLineMaxColumn(sel.startLineNumber),
            },
            text: '',
          };
        });
        editor.executeEdits('cut', edits);
      }
      return joined;
    };

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyC, () => {
      markInternalCopyGesture();
      const text = extractMonacoCopyText(false);
      if (text) {
        recordInternalClipboard(text);
        try {
          editor.trigger('examClipboard', 'editor.action.clipboardCopyAction', null);
        } catch {}
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(text).catch(() => {});
        }
      }
    });

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyX, () => {
      markInternalCopyGesture();
      const text = extractMonacoCopyText(true);
      if (text) {
        recordInternalClipboard(text);
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(text).catch(() => {});
        }
      }
    });

    // Intercepta e abre o menu de contexto customizado, garantindo posicionamento do cursor na linha clicada
    editor.onContextMenu((e: any) => {
      e.event?.preventDefault();
      e.event?.stopPropagation();
      if (e.target && e.target.position) {
        const sel = editor.getSelection();
        if (!sel || sel.isEmpty()) {
          editor.setPosition(e.target.position);
        }
      }
      handleOpenContextMenu(e.event?.posx || 120, e.event?.posy || 120);
    });

    const domNode = editor.getDomNode();
    if (domNode) {
      domNode.addEventListener('contextmenu', (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const sel = editor.getSelection();
        if (!sel || sel.isEmpty()) {
          const target = editor.getTargetAtClientPoint(e.clientX, e.clientY);
          if (target?.position) {
            editor.setPosition(target.position);
          }
        }
        handleOpenContextMenu(e.clientX, e.clientY);
      }, true);
    }

    // Provedor de autocompletar dinâmico estrito ao BANCO ATIVO e com filtro pelo INÍCIO digitado
    globalMonacoCompletionDisposables.forEach((d: any) => {
      try {
        d?.dispose();
      } catch (_) {}
    });
    globalMonacoCompletionDisposables = [];
    if (completionProviderRef.current) {
      if (Array.isArray(completionProviderRef.current)) {
        completionProviderRef.current.forEach((d: any) => d?.dispose());
      } else {
        completionProviderRef.current?.dispose();
      }
    }
    const completionProviderConfig = {
      triggerCharacters: ['.', '`'],
      provideCompletionItems: (model: any, position: any) => {
        const lineContentBefore = model.getValueInRange({
          startLineNumber: position.lineNumber,
          startColumn: 1,
          endLineNumber: position.lineNumber,
          endColumn: position.column,
        });

        const word = model.getWordUntilPosition(position);
        const query = (word?.word || '').trim().toLowerCase();

        // 1. Obtenção estrita do Banco Ativo Atual
        const currentSchemas = schemasRef.current || [];
        const rawActiveDb = (activeDatabaseRef.current || '').trim().replace(/[`'"]/g, '');
        let activeDbSchema = currentSchemas.find(
          d => d.name.toLowerCase() === rawActiveDb.toLowerCase()
        );
        if (!activeDbSchema && currentSchemas.length === 1) {
          activeDbSchema = currentSchemas[0];
        }

        const suggestions: any[] = [];

        // 2. SUPORTE A AUTOCOMPLETAR APÓS PONTO (.) -> Ex: tb_alunos. ou alias.
        const dotMatch = lineContentBefore.match(/([a-zA-Z0-9_`]+)\.([a-zA-Z0-9_]*)$/);
        if (dotMatch) {
          const qualifier = dotMatch[1].replace(/[`'"]/g, '').toLowerCase();
          const colQuery = dotMatch[2].toLowerCase();

          // Procura a tabela correspondente no banco ativo
          let targetTable = activeDbSchema?.tables.find(
            t => t.name.toLowerCase() === qualifier
          );

          // Se não encontrou pelo nome direto da tabela, procura se é um alias no script (ex: FROM tb_alunos a / tb_alunos AS a)
          if (!targetTable && activeDbSchema) {
            const scriptText = model.getValue();
            const aliasRegex = new RegExp(`(?:FROM|JOIN)\\s+[\`']?([a-zA-Z0-9_]+)[\`']?\\s+(?:AS\\s+)?${qualifier}\\b`, 'i');
            const aliasMatch = scriptText.match(aliasRegex);
            if (aliasMatch) {
              const actualTableName = aliasMatch[1].toLowerCase();
              targetTable = activeDbSchema.tables.find(t => t.name.toLowerCase() === actualTableName);
            }
          }

          if (targetTable) {
            const colRange = {
              startLineNumber: position.lineNumber,
              endLineNumber: position.lineNumber,
              startColumn: position.column - colQuery.length,
              endColumn: position.column,
            };

            for (const col of targetTable.columns) {
              if (!colQuery || col.name.toLowerCase().startsWith(colQuery)) {
                suggestions.push({
                  label: {
                    label: col.name,
                    description: `${targetTable.name}.${col.name}`,
                    detail: ` [${col.type}]`,
                  },
                  kind: monaco.languages.CompletionItemKind.Field,
                  insertText: col.name,
                  sortText: `00_${col.name}`,
                  documentation: `Coluna '${col.name}' (${col.type}) da tabela '${targetTable.name}' no banco ativo '${activeDbSchema?.name}'.`,
                  range: colRange,
                });
              }
            }
            return { suggestions };
          }
        }

        // Se não for autocompletar de ponto e não tiver nada digitado, não abre popup desnecessário
        if (!query || query.length === 0) {
          return { suggestions: [] };
        }

        const range = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        };

        // 3. PALAVRAS-CHAVE SQL (SEMPRE EM MAIÚSCULAS) - Prioridade alta (00_) ao digitar iniciais
        for (const kw of SQL_KEYWORDS_LIST) {
          if (kw.toLowerCase().startsWith(query)) {
            suggestions.push({
              label: kw,
              kind: monaco.languages.CompletionItemKind.Keyword,
              insertText: kw,
              sortText: `00_${kw}`,
              documentation: `Comando SQL: ${kw}`,
              range,
            });
          }
        }

        // 4. TABELAS PERTINENTES EXCLUSIVAMENTE AO BANCO SELECIONADO
        if (activeDbSchema) {
          for (const tbl of activeDbSchema.tables) {
            if (tbl.name.toLowerCase().startsWith(query)) {
              suggestions.push({
                label: {
                  label: tbl.name,
                  description: `Tabela (${activeDbSchema.name})`,
                  detail: ` • ${tbl.rowCount} linhas`,
                },
                kind: monaco.languages.CompletionItemKind.Class,
                insertText: tbl.name,
                sortText: `01_${tbl.name}`,
                documentation: `Tabela '${tbl.name}' no banco ativo '${activeDbSchema.name}'.\nColunas:\n${tbl.columns.map(c => ` - ${c.name} (${c.type})`).join('\n')}`,
                range,
              });
            }
          }

          // 5. COLUNAS DO BANCO SELECIONADO
          for (const tbl of activeDbSchema.tables) {
            for (const col of tbl.columns) {
              if (col.name.toLowerCase().startsWith(query)) {
                suggestions.push({
                  label: {
                    label: col.name,
                    description: `${tbl.name}.${col.name}`,
                    detail: ` [${col.type}]`,
                  },
                  kind: monaco.languages.CompletionItemKind.Field,
                  insertText: col.name,
                  sortText: `02_${col.name}`,
                  documentation: `Coluna '${col.name}' (${col.type}) na tabela '${tbl.name}' do banco ativo '${activeDbSchema.name}'.`,
                  range,
                });
              }
            }
          }
        }

        // 6. FUNÇÕES SQL / MYSQL (EM MAIÚSCULAS COM SNIPPET)
        for (const fn of SQL_FUNCTIONS_LIST) {
          if (fn.name.toLowerCase().startsWith(query)) {
            suggestions.push({
              label: fn.name,
              kind: monaco.languages.CompletionItemKind.Function,
              insertText: fn.snippet,
              insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
              sortText: `03_${fn.name}`,
              documentation: fn.doc,
              range,
            });
          }
        }

        // Deduplicação estrita de sugestões para impedir repetições de autocompletar
        const seenSuggestionKeys = new Set<string>();
        const uniqueSuggestions: any[] = [];
        for (const item of suggestions) {
          const rawLabel = typeof item.label === 'string' ? item.label : item.label?.label || '';
          const dedupeKey = `${item.kind}_${rawLabel.trim().toLowerCase()}`;
          if (!seenSuggestionKeys.has(dedupeKey)) {
            seenSuggestionKeys.add(dedupeKey);
            uniqueSuggestions.push(item);
          }
        }

        return { suggestions: uniqueSuggestions };
      },
    };

    const registeredDisposable = monaco.languages.registerCompletionItemProvider('sql', completionProviderConfig);
    globalMonacoCompletionDisposables = [registeredDisposable];
    completionProviderRef.current = [registeredDisposable];
  };

  const baseFontSize = preferences?.ui?.editorFontSize || 14;
  const currentFontSize = Math.round(baseFontSize * (zoomLevel / 100));

  return (
    <div className="flex-1 flex flex-col min-h-[160px] bg-[var(--bg-secondary)] overflow-hidden transition-colors">
      {/* Banner de Modo Avaliação Ativo */}
      {isExamModeActive && (
        <div className="bg-gradient-to-r from-purple-950 via-purple-900 to-indigo-950 border-b border-purple-500/40 px-3 py-1.5 flex items-center justify-between text-xs select-none shadow-md shrink-0">
          <div className="flex items-center gap-2 text-purple-200">
            <span className="material-symbols-outlined text-[16px] text-purple-400 animate-pulse">lock</span>
            <span className="font-semibold text-white tracking-wide">MODO AVALIAÇÃO ATIVO</span>
            {classroomName && (
              <span className="text-purple-200 text-[11px] bg-purple-900/60 px-2 py-0.5 rounded border border-purple-500/30">
                Turma: {classroomName}
              </span>
            )}
            {formattedExamTimer && (
              <span
                className={`flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded font-bold border ${
                  examExtraSeconds > 0 && examTimeoutPolicy === 'extra_time'
                    ? 'bg-amber-500/25 text-amber-200 border-amber-400/50 animate-pulse'
                    : examRemainingSeconds !== null && examRemainingSeconds < 300
                    ? 'bg-red-500/20 text-red-300 border-red-500/40 animate-pulse'
                    : 'bg-purple-800/60 text-purple-200 border-purple-400/30'
                }`}
                title={
                  examTimeoutPolicy === 'auto_close'
                    ? 'Ao zerar, a avaliação será entregue e encerrada automaticamente.'
                    : 'Ao zerar, continua em tempo extra até o professor encerrar.'
                }
              >
                <span className="material-symbols-outlined text-[13px]">timer</span>
                <span>
                  {examExtraSeconds > 0 && examTimeoutPolicy === 'extra_time'
                    ? `TEMPO EXTRA: ${formattedExamTimer}`
                    : `Tempo restante: ${formattedExamTimer}`}
                </span>
              </span>
            )}
            {examRequireScreenCapture && !isScreenCaptureActive && onRequestScreenCapture && (
              <button
                type="button"
                onClick={onRequestScreenCapture}
                className="px-2 py-0.5 rounded bg-amber-500 hover:bg-amber-400 text-black text-[10.5px] font-bold cursor-pointer flex items-center gap-1 shadow"
              >
                <span className="material-symbols-outlined text-[13px]">screen_share</span>
                <span>Autorizar Captura de Tela</span>
              </button>
            )}
            <span className="hidden md:inline text-[11px] text-purple-300/80">
              — Abas avulsas bloqueadas. Salve suas respostas e entregue ao professor ao finalizar.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onExportExamBackup && (
              <button
                onClick={onExportExamBackup}
                className="px-2.5 py-1 bg-sky-600/85 hover:bg-sky-500 text-white font-semibold rounded shadow flex items-center gap-1 cursor-pointer transition-colors text-[11px] border border-sky-400/40 whitespace-nowrap"
                type="button"
                title="Salvar cópia local e baixar arquivo .sql autenticado com seus dados criptografados"
              >
                <span className="material-symbols-outlined text-[14px]">download</span>
                <span className="hidden sm:inline">Salvar / Exportar Backup (.sql)</span>
                <span className="sm:hidden">Backup .sql</span>
              </button>
            )}
            {onDeliverExam && (
              <button
                onClick={onDeliverExam}
                className="px-3 py-1 bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-500 hover:to-pink-500 text-white font-semibold rounded shadow flex items-center gap-1.5 cursor-pointer transition-all hover:scale-105 active:scale-95 text-xs border border-purple-400/40 whitespace-nowrap"
                type="button"
              >
                <span className="material-symbols-outlined text-[15px]">send</span>
                <span>Entregar Avaliação</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Barra de Abas e Controle de Zoom */}
      <div className="h-9 bg-[var(--bg-primary)] flex items-center justify-between border-b border-[var(--border-color)] px-2 select-none shrink-0">
        <div
          ref={tabsContainerRef}
          className="flex items-center overflow-x-auto no-scrollbar gap-1 max-w-[calc(100%-140px)] scroll-smooth py-0.5"
        >
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const isEditing = tab.id === editingTabId;
            const mirror = tab.studentMirror;
            const corrMeta = tab.correctionMeta;
            const corrRoleIcon =
              corrMeta?.role === 'database'
                ? 'database'
                : corrMeta?.role === 'answer_key'
                ? 'fact_check'
                : corrMeta?.role === 'exam'
                ? 'quiz'
                : corrMeta?.role === 'student_submission'
                ? 'lock'
                : null;
            const corrIconColor =
              corrMeta?.role === 'database'
                ? 'text-cyan-400'
                : corrMeta?.role === 'answer_key'
                ? 'text-emerald-400'
                : corrMeta?.role === 'exam'
                ? 'text-amber-400'
                : corrMeta?.role === 'student_submission'
                ? 'text-purple-400'
                : 'text-[#FF8533]';

            return (
              <div
                key={tab.id}
                onClick={() => {
                  if (!isEditing) {
                    flushPendingContent();
                    onSelectTab(tab.id);
                  }
                }}
                onDoubleClick={(e) => {
                  if (mirror) return;
                  e.stopPropagation();
                  startRenaming(tab.id, tab.title);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setTabContextMenu({
                    visible: true,
                    x: e.clientX,
                    y: e.clientY,
                    tabId: tab.id,
                    tabTitle: tab.title,
                  });
                }}
                className={`group h-8 px-3 flex items-center gap-2 text-xs font-mono cursor-pointer border-r border-[var(--border-color)] transition-colors shrink-0 ${
                  mirror
                    ? isActive
                      ? 'bg-cyan-950/50 text-cyan-200 border-t-2 border-t-cyan-400 font-semibold'
                      : 'bg-cyan-950/20 text-cyan-300/80 hover:text-cyan-200 hover:bg-cyan-950/35'
                    : isActive
                    ? corrMeta
                      ? 'bg-[var(--bg-surface)] text-emerald-400 border-t-2 border-t-emerald-400 font-semibold'
                      : 'bg-[var(--bg-surface)] text-[var(--accent-yellow)] border-t-2 border-t-[var(--accent-yellow)] font-semibold'
                    : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
                title={
                  mirror
                    ? `Tela do Aluno: ${mirror.studentName} (${mirror.studentEmail})`
                    : corrMeta
                    ? `${tab.title} • Modo Correção (original protegido — Ctrl+S salva cópia pessoal)`
                    : isEditing
                    ? 'Pressione Enter para salvar, Esc para cancelar'
                    : `${tab.title} (Duplo clique ou F2 para renomear, botão direito para opções)`
                }
              >
                <span
                  className={`material-symbols-outlined text-[13px] ${
                    mirror ? 'text-cyan-400' : corrMeta ? corrIconColor : 'text-[#FF8533]'
                  }`}
                >
                  {mirror ? 'desktop_windows' : corrRoleIcon || 'description'}
                </span>
                {isEditing ? (
                  <input
                    ref={editInputRef}
                    type="text"
                    value={editingTitle}
                    onChange={(e) => setEditingTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.stopPropagation();
                        e.preventDefault();
                        commitRename();
                      } else if (e.key === 'Escape') {
                        e.stopPropagation();
                        e.preventDefault();
                        cancelRename();
                      }
                    }}
                    onBlur={commitRename}
                    onClick={(e) => e.stopPropagation()}
                    className="w-28 px-1.5 py-0.5 text-xs font-mono bg-[var(--bg-primary)] text-[var(--accent-yellow)] border border-[#FF6B00] rounded outline-none shadow-[0_0_8px_rgba(255,107,0,0.3)]"
                  />
                ) : (
                  <span className="truncate max-w-[180px] select-none">{tab.title}</span>
                )}
                {mirror && !isEditing && (
                  <span
                    className={`px-1.5 py-0.5 rounded text-[9px] font-bold tracking-wide shrink-0 ${
                      mirror.isLiveSync
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    }`}
                  >
                    {mirror.isLiveSync ? 'AO VIVO' : 'TESTE'}
                  </span>
                )}
                {!isEditing && (
                  isExamModeActive && tab.isProtectedExamTab ? (
                    <span
                      title="Aba oficial da avaliação (protegida contra fechamento)"
                      className="w-4 h-4 flex items-center justify-center text-purple-400/80 ml-1 shrink-0"
                    >
                      <span className="material-symbols-outlined text-[12px]">lock</span>
                    </span>
                  ) : (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        flushPendingContent();
                        if (monacoInstanceRef.current) {
                          try {
                            const uri = monacoInstanceRef.current.Uri.parse(`tab_${tab.id}.sql`);
                            monacoInstanceRef.current.editor.getModel(uri)?.dispose();
                          } catch (_) {}
                        }
                        onCloseTab(tab.id);
                      }}
                      title="Fechar Aba"
                      className="w-4 h-4 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[#FF3366] hover:bg-[#FF3366]/20 transition-colors ml-1"
                      type="button"
                    >
                      ×
                    </button>
                  )
                )}
              </div>
            );
          })}

          {/* Botão de Adicionar Aba em Branco Direto (+) com Menu Suspenso de Soluções */}
          <div className="flex items-center ml-1 shrink-0 bg-[var(--bg-secondary)] rounded border border-[var(--border-color)]/60 p-0.5 shadow-sm">
            <button
              onClick={() => {
                if (isExamModeActive) {
                  alert('Criação de abas em branco bloqueada durante o Modo Avaliação.');
                  return;
                }
                flushPendingContent();
                onNewBlankTab();
              }}
              title="Nova Aba em Branco (+)"
              className="w-6 h-6 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--accent-yellow)] hover:bg-[var(--bg-hover)] rounded transition-colors cursor-pointer"
              type="button"
            >
              <span className="material-symbols-outlined text-[16px]">add</span>
            </button>

            <NewTabDropdown
              onNewBlankTab={() => {
                if (isExamModeActive) {
                  alert('Criação de abas em branco bloqueada durante o Modo Avaliação.');
                  return;
                }
                flushPendingContent();
                onNewBlankTab();
              }}
              onSelectSolution={(sol) => {
                flushPendingContent();
                onOpenSolution(sol);
              }}
              solutions={solutions}
              savedScripts={savedScripts}
              onSelectSavedScript={onSelectSavedScript}
              classExamples={classExamples}
              classExercises={classExercises}
              classSolutions={classSolutions}
              classExams={classExams}
              deliveredExams={deliveredExams}
              correctionItems={correctionItems}
              onSelectCorrectionItem={onSelectCorrectionItem}
              activeCorrectionId={activeCorrectionId}
              isTeacherOrAdmin={userProfile?.role === 'professor' || userProfile?.role === 'admin'}
              classroomMode={classroomMode}
              isExamModeActive={isExamModeActive}
              align="left"
              triggerButton={({ isOpen, toggle }) => (
                <button
                  onClick={toggle}
                  title="Mais Opções (Carregar Scripts Salvos, Exemplos, Exercícios)"
                  className={`w-4 h-6 flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] rounded transition-colors cursor-pointer ${
                    isOpen ? 'text-[var(--accent-yellow)] bg-[var(--bg-hover)]' : ''
                  }`}
                  type="button"
                >
                  <span className="material-symbols-outlined text-[13px]">arrow_drop_down</span>
                </button>
              )}
            />
          </div>

          {/* Botão Fechar Todas as Abas se houver abas abertas */}
          {tabs.length > 0 && onCloseAllTabs && (
            <button
              onClick={() => {
                const needsConfirm = preferencesRef.current?.editor?.confirmBeforeCloseAllTabs ?? true;
                if (!needsConfirm || window.confirm('Tem certeza que deseja fechar todas as guias de scripts abertas?')) {
                  flushPendingContent();
                  if (monacoInstanceRef.current) {
                    tabs.forEach(t => {
                      try {
                        const uri = monacoInstanceRef.current.Uri.parse(`tab_${t.id}.sql`);
                        monacoInstanceRef.current.editor.getModel(uri)?.dispose();
                      } catch (_) {}
                    });
                  }
                  onCloseAllTabs();
                }
              }}
              title="Fechar Todas as Abas (com confirmação)"
              className="ml-1 px-1.5 h-6 flex items-center gap-1 text-[11px] font-mono text-[var(--text-muted)] hover:text-[#FF3366] hover:bg-[#FF3366]/15 rounded transition-colors cursor-pointer shrink-0 border border-transparent hover:border-[#FF3366]/30"
              type="button"
            >
              <span className="material-symbols-outlined text-[13px]">close</span>
              <span className="hidden sm:inline">Fechar Todas</span>
            </button>
          )}
        </div>

        {/* Zoom do Editor */}
        <div className="flex items-center gap-1.5 shrink-0">
          <ZoomControl
            level={zoomLevel}
            onZoomIn={onZoomIn}
            onZoomOut={onZoomOut}
            onReset={onZoomReset}
          />
        </div>
      </div>

      {/* Barra de Contexto da Tela do Aluno Espelhada no SQLEditor */}
      {activeTab?.studentMirror && (
        <div className="px-3 py-1.5 bg-cyan-950/35 border-b border-cyan-500/30 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                activeTab.studentMirror.isLiveSync
                  ? 'bg-emerald-400 animate-pulse shadow-[0_0_8px_#34d399]'
                  : 'bg-amber-400'
              }`}
            />
            <span className="font-bold text-cyan-200 truncate">
              Tela do Aluno: {activeTab.studentMirror.studentName}
            </span>
            <span className="hidden md:inline font-mono text-[11px] text-cyan-300/75 truncate">
              ({activeTab.studentMirror.studentEmail})
            </span>
            {activeTab.studentMirror.activeDatabase && (
              <span className="px-2 py-0.5 rounded bg-black/30 border border-cyan-500/25 font-mono text-[10px] text-[#FFE600]">
                BD: {activeTab.studentMirror.activeDatabase}
              </span>
            )}
            {activeTab.studentMirror.lastUpdatedAt && (
              <span className="hidden sm:inline font-mono text-[10px] text-[var(--text-muted)]">
                • Sincronizado às{' '}
                {new Date(activeTab.studentMirror.lastUpdatedAt).toLocaleTimeString('pt-BR')}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[10px] text-cyan-200/80 hidden lg:inline">
              {activeTab.studentMirror.isLiveSync
                ? 'Espelho em tempo real (edite para pausar e testar)'
                : 'Sincronização pausada (modo teste local)'}
            </span>
            {onToggleStudentMirrorLive && (
              <button
                type="button"
                onClick={() => onToggleStudentMirrorLive(activeTab.id)}
                className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors ${
                  activeTab.studentMirror.isLiveSync
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
                    : 'bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25'
                }`}
              >
                <span className="material-symbols-outlined text-[14px]">
                  {activeTab.studentMirror.isLiveSync ? 'pause_circle' : 'sync'}
                </span>
                <span>
                  {activeTab.studentMirror.isLiveSync ? 'Pausar Ao Vivo' : 'Retomar Ao Vivo'}
                </span>
              </button>
            )}
            {onReturnToTeacherPanel && (
              <button
                type="button"
                onClick={onReturnToTeacherPanel}
                className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-color)] text-[11px] font-semibold text-[var(--text-primary)] flex items-center gap-1 cursor-pointer transition-colors"
              >
                <span className="material-symbols-outlined text-[14px]">school</span>
                <span>Voltar às Turmas</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Editor Monaco */}
      <div className="flex-1 w-full h-full relative overflow-hidden">
        {activeTab ? (
          <Editor
            height="100%"
            language="sql"
            path={`tab_${activeTab.id}.sql`}
            saveViewState={false}
            defaultValue={activeTab.content}
            theme={getMonacoThemeName(theme, fontTheme)}
            beforeMount={(monaco) => {
              monacoInstanceRef.current = monaco;
              registerAllMonacoThemes(monaco);
              registerEnhancedSqlLanguage(monaco);
            }}
            onChange={handleEditorContentChange}
            onMount={handleEditorDidMount}
            options={{
              readOnly: isEditorFrozen,
              dragAndDrop: !isExamModeActive,
              contextmenu: false,
              glyphMargin: true,
              fontSize: currentFontSize,
              fontFamily: "'JetBrains Mono', 'Fira Code', Consolas, monospace",
              fontLigatures: false,
              letterSpacing: 0,
              cursorSmoothCaretAnimation: 'off',
              cursorBlinking: 'blink',
              cursorStyle: 'line',
              cursorWidth: 2,
              renderWhitespace: 'none',
              minimap: { enabled: false },
              automaticLayout: true,
              scrollBeyondLastLine: false,
              wordWrap: 'on',
              lineNumbers: 'on',
              renderLineHighlight: 'all',
              tabSize: 2,
              padding: { top: 8, bottom: 8 },
              scrollbar: {
                verticalScrollbarSize: 8,
                horizontalScrollbarSize: 8,
              },
              // Configurações de precisão do autocompletar (sem poluição de palavras aleatórias)
              wordBasedSuggestions: 'off',
              quickSuggestions: {
                other: true,
                comments: false,
                strings: false,
              },
              suggestOnTriggerCharacters: true,
              acceptSuggestionOnEnter: 'on',
              tabCompletion: 'on',
              suggest: {
                showWords: false,
                showClasses: true,
                showFields: true,
                showFunctions: true,
                showKeywords: true,
                snippetsPreventQuickSuggestions: false,
              },
            }}
          />
        ) : (
          <div className="flex flex-col items-center justify-center h-full text-center px-4 select-none bg-[var(--bg-primary)]/40">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#FF6B00]/20 to-[#FFE600]/10 border border-[#FF6B00]/30 flex items-center justify-center mb-3 shadow-[0_0_20px_rgba(255,107,0,0.15)]">
              <span className="material-symbols-outlined text-[28px] text-[var(--accent-yellow)]">
                post_add
              </span>
            </div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)] mb-1">
              Nenhuma aba de script aberta
            </h3>
            <p className="text-xs text-[var(--text-muted)] max-w-sm mb-4">
              Todas as abas foram fechadas. Crie um novo script em branco ou carregue um exercício para continuar praticando SQL.
            </p>
            <div className="flex items-center gap-2">
              <button
                onClick={() => onNewBlankTab()}
                className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-gradient-to-r from-[#FF6B00] to-[#FFAA00] text-black font-semibold hover:brightness-110 shadow-md shadow-[#FF6B00]/20 flex items-center gap-1.5 transition-all cursor-pointer"
                type="button"
              >
                <span className="material-symbols-outlined text-[15px]">add</span>
                Novo Script
              </button>
            </div>
          </div>
        )}

        {/* Menu Suspenso Customizado do Editor (100% livre de opções indesejadas) */}
        {editorContextMenu.visible && (
          <div
            ref={editorContextMenuRef}
            data-allow-exam-context="true"
            data-sql-app-portal="true"
            style={{
              position: 'fixed',
              left: `${editorContextMenu.x}px`,
              top: `${editorContextMenu.y}px`,
              zIndex: 999999,
            }}
            className="w-72 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-lg shadow-[0_12px_36px_rgba(0,0,0,0.45)] py-1.5 text-xs select-none backdrop-blur-md animate-in fade-in zoom-in-95 duration-100"
          >
            <div className="px-3 py-1 text-[10px] font-mono text-[var(--accent-yellow)] uppercase tracking-wider border-b border-[var(--border-color)] flex items-center justify-between font-semibold">
              <span>Opções do Script</span>
              <span className="text-[9px] text-[var(--text-muted)] font-normal">SQL Editor</span>
            </div>

            {/* 1. Executar esse trecho (Alt+E) */}
            <button
              onClick={() => {
                handleCloseContextMenu();
                runCurrentSnippetFromEditor();
              }}
              className="w-full px-3 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-between transition-colors cursor-pointer group"
              type="button"
            >
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[16px] text-[var(--status-success)] group-hover:scale-110 transition-transform">
                  play_arrow
                </span>
                <span className="font-medium">Executar esse trecho</span>
              </div>
              <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--accent-yellow)]">
                Alt+E
              </kbd>
            </button>

            {/* 2. Revisar trecho (Alt+R) */}
            <button
              onClick={() => {
                handleCloseContextMenu();
                reviewCurrentSnippetFromEditor();
              }}
              className="w-full px-3 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-between transition-colors cursor-pointer group"
              type="button"
            >
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[16px] text-[var(--accent-yellow)] group-hover:scale-110 transition-transform">
                  auto_fix_high
                </span>
                <span className="font-medium">Revisar trecho</span>
              </div>
              <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--accent-yellow)]">
                Alt+R
              </kbd>
            </button>

            <div className="h-px bg-[var(--border-color)] my-1" />

            {/* 3. Salvar no Perfil (Ctrl+S) */}
            <button
              onClick={() => {
                handleCloseContextMenu();
                handleDirectSaveToProfile();
              }}
              className="w-full px-3 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-between transition-colors cursor-pointer group"
              type="button"
            >
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[16px] text-[var(--accent-yellow)] group-hover:scale-110 transition-transform">
                  save
                </span>
                <span className="font-medium">Salvar no Perfil</span>
              </div>
              <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--accent-yellow)]">
                Ctrl+S
              </kbd>
            </button>

            {/* 4. Salvar Como no Perfil... (Ctrl+Alt+S) */}
            <button
              onClick={() => {
                handleCloseContextMenu();
                setIsSaveScriptModalOpen(true);
              }}
              className="w-full px-3 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-between transition-colors cursor-pointer group"
              type="button"
            >
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[16px] text-[#FF6B00] group-hover:scale-110 transition-transform">
                  save_as
                </span>
                <span className="font-medium">Salvar Como no Perfil...</span>
              </div>
              <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[#FF6B00]">
                Ctrl+Alt+S
              </kbd>
            </button>

            {/* Linha separadora obrigatória após os 2 itens de salvamento */}
            <div className="h-px bg-[var(--border-color)] my-1" />

            {/* 5. Exportar Script .sql (Ctrl+Shift+S) */}
            <button
              onClick={() => {
                handleCloseContextMenu();
                if (onExportScript) {
                  onExportScript();
                } else {
                  handleExportCurrentScript();
                }
              }}
              className="w-full px-3 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-between transition-colors cursor-pointer group"
              type="button"
            >
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[16px] text-[#00E676] group-hover:scale-110 transition-transform">
                  download
                </span>
                <span className="font-medium">Exportar Script .sql</span>
              </div>
              <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--accent-orange)]">
                Ctrl+Shift+S
              </kbd>
            </button>

            {/* 5. Alterar todas as ocorrências (Substituir) (Ctrl+F2) */}
            <button
              onClick={() => {
                handleCloseContextMenu();
                editorRef.current?.getAction('editor.action.startFindReplaceAction')?.run();
              }}
              className="w-full px-3 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-between transition-colors cursor-pointer group"
              type="button"
            >
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[16px] text-[#29B6F6] group-hover:scale-110 transition-transform">
                  find_replace
                </span>
                <span className="font-medium">Alterar todas as ocorrências (Substituir)</span>
              </div>
              <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[#29B6F6]">
                Ctrl+F2
              </kbd>
            </button>
          </div>
        )}

        {/* Menu de Contexto ao Clicar com Botão Direito na Aba */}
        {tabContextMenu.visible && (
          <div
            ref={tabContextMenuRef}
            data-allow-exam-context="true"
            data-sql-app-portal="true"
            style={{
              position: 'fixed',
              left: `${tabContextMenu.x}px`,
              top: `${tabContextMenu.y}px`,
              zIndex: 999999,
            }}
            className="w-56 bg-[var(--bg-surface)] border border-[var(--border-color)] rounded-lg shadow-[0_12px_36px_rgba(0,0,0,0.45)] py-1.5 text-xs select-none backdrop-blur-md animate-in fade-in zoom-in-95 duration-100"
          >
            <div className="px-3 py-1 text-[10px] font-mono text-[var(--accent-yellow)] uppercase tracking-wider border-b border-[var(--border-color)] flex items-center justify-between font-semibold">
              <span className="truncate max-w-[130px]">{tabContextMenu.tabTitle}</span>
              <span className="text-[9px] text-[var(--text-muted)] font-normal">Aba</span>
            </div>

            {/* Salvar no Perfil */}
            <button
              onClick={() => {
                const targetId = tabContextMenu.tabId;
                const tabTarget = tabs.find(t => t.id === targetId);
                setTabContextMenu(prev => ({ ...prev, visible: false }));
                handleDirectSaveToProfile(tabTarget);
              }}
              className="w-full px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-between transition-colors cursor-pointer group"
              type="button"
            >
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[15px] text-[var(--accent-yellow)]">save</span>
                <span>Salvar no Perfil</span>
              </div>
              <kbd className="text-[10px] font-mono px-1 rounded bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--accent-yellow)]">Ctrl+S</kbd>
            </button>

            {/* Salvar Como no Perfil... */}
            <button
              onClick={() => {
                setTabContextMenu(prev => ({ ...prev, visible: false }));
                setIsSaveScriptModalOpen(true);
              }}
              className="w-full px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-between transition-colors cursor-pointer group"
              type="button"
            >
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[15px] text-[#FF6B00]">save_as</span>
                <span>Salvar Como no Perfil...</span>
              </div>
              <kbd className="text-[10px] font-mono px-1 rounded bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[#FF6B00]">Ctrl+Alt+S</kbd>
            </button>

            {/* Linha separadora após os 2 itens de salvamento */}
            <div className="h-px bg-[var(--border-color)] my-1" />

            {/* Renomear Aba */}
            <button
              onClick={() => {
                const targetId = tabContextMenu.tabId;
                const targetTitle = tabContextMenu.tabTitle;
                setTabContextMenu(prev => ({ ...prev, visible: false }));
                startRenaming(targetId, targetTitle);
              }}
              className="w-full px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-between transition-colors cursor-pointer group"
              type="button"
            >
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[15px] text-[var(--accent-yellow)]">edit</span>
                <span>Renomear</span>
              </div>
              <kbd className="text-[10px] font-mono px-1 rounded bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--text-muted)]">F2</kbd>
            </button>

            {/* Fechar esta Aba */}
            {!(isExamModeActive && tabs.find((t) => t.id === tabContextMenu.tabId)?.isProtectedExamTab) && (
              <button
                onClick={() => {
                  const targetId = tabContextMenu.tabId;
                  setTabContextMenu(prev => ({ ...prev, visible: false }));
                  flushPendingContent();
                  if (monacoInstanceRef.current) {
                    try {
                      const uri = monacoInstanceRef.current.Uri.parse(`tab_${targetId}.sql`);
                      monacoInstanceRef.current.editor.getModel(uri)?.dispose();
                    } catch (_) {}
                  }
                  onCloseTab(targetId);
                }}
                className="w-full px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 transition-colors cursor-pointer"
                type="button"
              >
                <span className="material-symbols-outlined text-[15px] text-[#FF3366]">close</span>
                <span>Fechar</span>
              </button>
            )}

            {/* Fechar Outras Abas */}
            {tabs.length > 1 && onCloseOtherTabs && (
              <button
                onClick={() => {
                  const targetId = tabContextMenu.tabId;
                  setTabContextMenu(prev => ({ ...prev, visible: false }));
                  flushPendingContent();
                  if (monacoInstanceRef.current) {
                    tabs
                      .filter(t => t.id !== targetId && !(isExamModeActive && t.isProtectedExamTab))
                      .forEach(t => {
                        try {
                          const uri = monacoInstanceRef.current.Uri.parse(`tab_${t.id}.sql`);
                          monacoInstanceRef.current.editor.getModel(uri)?.dispose();
                        } catch (_) {}
                      });
                  }
                  onCloseOtherTabs(targetId);
                }}
                className="w-full px-3 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 transition-colors cursor-pointer"
                type="button"
              >
                <span className="material-symbols-outlined text-[15px] text-[var(--text-muted)]">tab_close</span>
                <span>Fechar Outras</span>
              </button>
            )}

            {/* Fechar Todas as Abas */}
            {onCloseAllTabs && !isExamModeActive && (
              <button
                onClick={() => {
                  setTabContextMenu(prev => ({ ...prev, visible: false }));
                  if (window.confirm('Tem certeza que deseja fechar todas as guias de scripts abertas?')) {
                    flushPendingContent();
                    if (monacoInstanceRef.current) {
                      tabs.forEach(t => {
                        try {
                          const uri = monacoInstanceRef.current.Uri.parse(`tab_${t.id}.sql`);
                          monacoInstanceRef.current.editor.getModel(uri)?.dispose();
                        } catch (_) {}
                      });
                    }
                    onCloseAllTabs();
                  }
                }}
                className="w-full px-3 py-1.5 text-left text-[#FF3366] hover:bg-[#FF3366]/10 flex items-center gap-2 transition-colors cursor-pointer border-t border-[var(--border-color)] mt-1"
                type="button"
              >
                <span className="material-symbols-outlined text-[15px]">clear_all</span>
                <span>Fechar Todas</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Modal de Salvar Script no Perfil */}
      <SaveScriptModal
        isOpen={isSaveScriptModalOpen}
        onClose={() => setIsSaveScriptModalOpen(false)}
        activeTabTitle={
          isImmutableCorrectionTab(activeTab)
            ? buildPersonalCopyFileNameFromTab(activeTab?.title || 'script.sql')
            : activeTab?.title || 'script.sql'
        }
        activeTabContent={activeTab?.content || ''}
        getLiveContent={() => {
          flushPendingContent();
          if (editorRef.current && activeTab?.id === currentTabIdRef.current) {
            return editorRef.current.getValue() ?? activeTab?.content ?? '';
          }
          return activeTab?.content ?? '';
        }}
        user={user}
        userProfile={userProfile || null}
        teacherClasses={teacherClasses}
        currentClassId={userProfile?.classId}
        isExamModeActive={isExamModeActive}
        onSaveSuccess={(savedScript) => {
          setIsSaveScriptModalOpen(false);
          if (activeTab && savedScript) {
            onBindTabSavedScript?.(activeTab.id, savedScript.id, savedScript.title);
          }
          onScriptSaved?.(savedScript);
          triggerSaveToast(`Script "${savedScript?.title || 'script.sql'}" salvo com sucesso!`);
        }}
      />

      {/* Toast de Notificação de Salvamento */}
      {saveToastMessage && (
        <div className="fixed bottom-6 right-6 z-[999999] flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-[var(--bg-surface)] border border-[#00E676]/50 text-[#00E676] shadow-2xl backdrop-blur-md text-xs font-medium animate-in fade-in slide-in-from-bottom-2 duration-200">
          <span className="material-symbols-outlined text-[18px]">check_circle</span>
          <span className="text-[var(--text-primary)]">{saveToastMessage}</span>
        </div>
      )}
    </div>
  );
};
