// Utilitário criptográfico de selo de autenticidade para arquivos .sql de contingência/backup do Modo Avaliação.
// Usa AES-GCM (256 bits) + SHA-256 via Web Crypto API nativa (navegador e Node 24+).

export interface ExamBackupSealPayload {
  v: 1;
  uid: string;
  name: string;
  email: string;
  classId: string;
  className: string;
  examSessionId: string | null;
  examLabel: string;
  exportedAt: string;
  contentHash: string;
}

export interface ExamSealVerificationResult {
  status: 'valid' | 'tampered' | 'invalid_seal' | 'no_seal';
  payload?: ExamBackupSealPayload;
  contentIntact: boolean;
  cleanSql: string;
  message: string;
}

const SEAL_LINE_PREFIX = '-- [SQLEDITOR-SEAL-V1] ';
const HEADER_END_MARKER = '-- =====================================================================';
const APP_SEAL_SECRET = 'SQLEditor::SENAI-Ourinhos::ExamContingency::AES256-GCM::2026';

let cachedAesKeyPromise: Promise<CryptoKey> | null = null;

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API (crypto.subtle) indisponível neste ambiente.');
  }
  return subtle;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const binary = atob(b64 + pad);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function getAesGcmKey(): Promise<CryptoKey> {
  if (!cachedAesKeyPromise) {
    cachedAesKeyPromise = (async () => {
      const subtle = getSubtleCrypto();
      const rawSecret = new TextEncoder().encode(APP_SEAL_SECRET);
      const digest = await subtle.digest('SHA-256', rawSecret);
      return subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    })();
  }
  return cachedAesKeyPromise;
}

export async function computeSha256Hex(text: string): Promise<string> {
  const subtle = getSubtleCrypto();
  const normalized = (text || '').replace(/\r\n/g, '\n');
  const bytes = new TextEncoder().encode(normalized);
  const digest = await subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function sanitizeFileSegment(raw: string, fallback: string): string {
  const clean = (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 42);
  return clean || fallback;
}

/**
 * Gera nome padronizado <turma>_<avaliacao>_<aluno>.sql
 */
export function buildExamBackupFileName(params: {
  className: string;
  examLabel: string;
  studentName: string;
}): string {
  const turma = sanitizeFileSegment(params.className, 'Turma');
  const prova = sanitizeFileSegment(params.examLabel, 'Avaliacao');
  const aluno = sanitizeFileSegment(params.studentName, 'Aluno');
  return `${turma}_${prova}_${aluno}.sql`;
}

/**
 * Gera um arquivo .sql legível e executável contendo cabeçalho informativo e selo criptográfico AES-GCM
 * amarrando aluno, turma, avaliação e hash SHA-256 do conteúdo SQL.
 */
export async function sealExamSqlBackup(params: {
  uid: string;
  studentName: string;
  studentEmail: string;
  classId: string;
  className: string;
  examSessionId: string | null;
  examLabel: string;
  sqlContent: string;
}): Promise<{ fileName: string; sealedSql: string; contentHash: string }> {
  const normalizedSql = (params.sqlContent || '').replace(/\r\n/g, '\n');
  const exportedAt = new Date().toISOString();
  const contentHash = await computeSha256Hex(normalizedSql);

  const payload: ExamBackupSealPayload = {
    v: 1,
    uid: params.uid,
    name: params.studentName,
    email: params.studentEmail,
    classId: params.classId,
    className: params.className,
    examSessionId: params.examSessionId || null,
    examLabel: params.examLabel,
    exportedAt,
    contentHash,
  };

  const subtle = getSubtleCrypto();
  const key = await getAesGcmKey();
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plainBytes = new TextEncoder().encode(JSON.stringify(payload));
  const cipherBuffer = await subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    plainBytes as BufferSource
  );
  const envelope = `${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(cipherBuffer))}`;

  const headerLines = [
    HEADER_END_MARKER,
    `-- BACKUP DE AVALIAÇÃO - SQLEditor SENAI (Autenticado)`,
    `-- Turma: ${params.className} | Avaliação: ${params.examLabel}`,
    `-- Aluno: ${params.studentName} (${params.studentEmail})`,
    `-- Exportado em: ${new Date(exportedAt).toLocaleString('pt-BR')} (${exportedAt})`,
    `${SEAL_LINE_PREFIX}${envelope}`,
    HEADER_END_MARKER,
    '',
  ].join('\n');

  const fileName = buildExamBackupFileName({
    className: params.className,
    examLabel: params.examLabel,
    studentName: params.studentName,
  });

  return {
    fileName,
    sealedSql: `${headerLines}${normalizedSql}`,
    contentHash,
  };
}

/**
 * Descriptografa o selo de autenticidade e valida o hash SHA-256 do SQL para detectar troca de autoria ou adulteração.
 */
export async function verifyExamSqlBackup(
  rawText: string
): Promise<ExamSealVerificationResult> {
  const normalized = (rawText || '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const sealLineIndex = lines.findIndex((l) => l.startsWith(SEAL_LINE_PREFIX));

  if (sealLineIndex === -1) {
    return {
      status: 'no_seal',
      contentIntact: true,
      cleanSql: normalized,
      message: 'Arquivo sem selo criptográfico do SQLEditor.',
    };
  }

  const envelope = lines[sealLineIndex].slice(SEAL_LINE_PREFIX.length).trim();
  const endMarkerIndex = lines.findIndex(
    (l, idx) => idx > sealLineIndex && l.trim() === HEADER_END_MARKER
  );
  const bodyStartIndex = endMarkerIndex !== -1 ? endMarkerIndex + 1 : sealLineIndex + 1;
  // Remove a linha vazia imediatamente após o segundo marcador de cabeçalho (inserida na geração)
  const bodyLines = lines.slice(bodyStartIndex);
  if (bodyLines[0] === '') bodyLines.shift();
  const cleanSql = bodyLines.join('\n');

  try {
    const parts = envelope.split('.');
    if (parts.length !== 2) {
      throw new Error('Formato de envelope inválido.');
    }
    const iv = base64UrlToBytes(parts[0]);
    const cipherBytes = base64UrlToBytes(parts[1]);
    const subtle = getSubtleCrypto();
    const key = await getAesGcmKey();
    const decryptedBuffer = await subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      cipherBytes as BufferSource
    );
    const parsed = JSON.parse(new TextDecoder().decode(decryptedBuffer)) as ExamBackupSealPayload;
    if (!parsed || parsed.v !== 1 || !parsed.contentHash || !parsed.uid) {
      throw new Error('Payload do selo incompleto.');
    }

    const actualHash = await computeSha256Hex(cleanSql);
    if (actualHash !== parsed.contentHash) {
      return {
        status: 'tampered',
        payload: parsed,
        contentIntact: false,
        cleanSql,
        message: `Selo pertence a ${parsed.name} (${parsed.email}), porém o conteúdo SQL foi alterado após a exportação!`,
      };
    }

    return {
      status: 'valid',
      payload: parsed,
      contentIntact: true,
      cleanSql,
      message: `Arquivo autêntico e íntegro emitido para ${parsed.name} (${parsed.email}).`,
    };
  } catch {
    return {
      status: 'invalid_seal',
      contentIntact: false,
      cleanSql,
      message: 'Selo criptográfico inválido ou corrompido — não foi possível confirmar a autoria.',
    };
  }
}
