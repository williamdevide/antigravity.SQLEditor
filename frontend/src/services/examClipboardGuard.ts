// Guarda de área de transferência interna durante o Modo Avaliação:
// permite copiar e colar livremente entre as abas abertas do SQLEditor,
// bloqueando apenas colagens vindas de fontes externas.

const internalCopiedSet = new Set<string>();
const MAX_INTERNAL_CLIPBOARD_ENTRIES = 120;
const SESSION_STORAGE_CLIPBOARD_KEY = 'sqleditor_internal_clipboard_v1';
let lastInternalCopyGestureAtMs = 0;

function normalizeClipboardText(text: string): string {
  return (text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00A0/g, ' ');
}

function normalizeWhitespaceForFallback(text: string): string {
  return normalizeClipboardText(text)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

function persistInternalClipboard(): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.setItem(
      SESSION_STORAGE_CLIPBOARD_KEY,
      JSON.stringify(Array.from(internalCopiedSet).slice(-MAX_INTERNAL_CLIPBOARD_ENTRIES))
    );
  } catch {}
}

function hydrateInternalClipboardIfEmpty(): void {
  if (internalCopiedSet.size > 0) return;
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_CLIPBOARD_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (typeof entry === 'string' && entry) {
          internalCopiedSet.add(entry);
        }
      }
    }
  } catch {}
}

/**
 * Marca que o usuário acabou de acionar Ctrl+C / Ctrl+X dentro do editor.
 */
export function markInternalCopyGesture(): void {
  lastInternalCopyGestureAtMs = Date.now();
}

export function hasRecentInternalCopyGesture(windowMs = 2000): boolean {
  return lastInternalCopyGestureAtMs > 0 && Date.now() - lastInternalCopyGestureAtMs <= windowMs;
}

/**
 * Registra um trecho copiado/recortado dentro do editor durante a avaliação.
 */
export function recordInternalClipboard(rawText: string): void {
  hydrateInternalClipboardIfEmpty();
  const normalized = normalizeClipboardText(rawText);
  if (!normalized) return;

  lastInternalCopyGestureAtMs = Date.now();

  if (internalCopiedSet.has(normalized)) {
    internalCopiedSet.delete(normalized);
  }
  internalCopiedSet.add(normalized);

  while (internalCopiedSet.size > MAX_INTERNAL_CLIPBOARD_ENTRIES) {
    const oldest = internalCopiedSet.values().next().value;
    if (oldest === undefined) break;
    internalCopiedSet.delete(oldest);
  }
  persistInternalClipboard();
}

/**
 * Verifica se o texto sendo colado originou-se de uma cópia interna entre abas do SQLEditor.
 */
export function isAllowedInternalPaste(rawText: string): boolean {
  hydrateInternalClipboardIfEmpty();
  const normalized = normalizeClipboardText(rawText);
  if (!normalized) return false;
  if (internalCopiedSet.has(normalized)) return true;

  const trimmed = normalized.trim();
  if (!trimmed) return false;
  for (const saved of internalCopiedSet) {
    if (saved.trim() === trimmed) return true;
  }

  const wsNormalized = normalizeWhitespaceForFallback(normalized);
  if (!wsNormalized) return false;
  for (const saved of internalCopiedSet) {
    const savedWs = normalizeWhitespaceForFallback(saved);
    if (savedWs === wsNormalized) return true;
    // Se o trecho colado for uma subparte exata de um bloco copiado internamente (comprimento >= 4)
    if (wsNormalized.length >= 4 && savedWs.includes(wsNormalized)) return true;
  }

  return false;
}

/**
 * Limpa o histórico interno de cópias (ex.: ao encerrar ou reiniciar a avaliação).
 */
export function clearInternalClipboard(): void {
  internalCopiedSet.clear();
  lastInternalCopyGestureAtMs = 0;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(SESSION_STORAGE_CLIPBOARD_KEY);
    }
  } catch {}
}
