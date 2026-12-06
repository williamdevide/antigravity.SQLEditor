/**
 * Bateria automatizada de testes de recursos e qualidade do SQLEditor SENAI.
 * Executa os módulos reais TypeScript (Node 24+ strip-types com hook ESM para imports relativos .ts)
 * e audita invariantes críticos de segurança e UI antes da semana de avaliações.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import module from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(FRONTEND_DIR, '..');

// Registra hook ESM leve para resolver imports TypeScript sem extensão (ex.: '../types') em Node.js
const tsResolverSource = `
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function resolve(specifier, context, nextResolve) {
  if (
    (specifier.startsWith('./') || specifier.startsWith('../')) &&
    context.parentURL &&
    !specifier.endsWith('.js') &&
    !specifier.endsWith('.ts') &&
    !specifier.endsWith('.mjs')
  ) {
    const parentPath = fileURLToPath(context.parentURL);
    const parentDir = parentPath.slice(0, parentPath.lastIndexOf(process.platform === 'win32' ? '\\\\' : '/') + 1);
    const candidateTs = parentDir + specifier + '.ts';
    const candidateIndexTs = parentDir + specifier + '/index.ts';
    if (fs.existsSync(candidateTs)) {
      return nextResolve(pathToFileURL(candidateTs).href, context);
    }
    if (fs.existsSync(candidateIndexTs)) {
      return nextResolve(pathToFileURL(candidateIndexTs).href, context);
    }
  }
  return nextResolve(specifier, context);
}
`;
module.register(
  `data:text/javascript;base64,${Buffer.from(tsResolverSource).toString('base64')}`,
  import.meta.url
);

const helpers = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/utils/classroomHelpers.ts')).href
);
const spellchecker = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/services/sqlSpellchecker.ts')).href
);
const clipboardGuard = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/services/examClipboardGuard.ts')).href
);
const autoGrader = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/services/autoGraderService.ts')).href
);
const parser = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/services/sqlStatementParser.ts')).href
);
const examAnalytics = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/utils/examAnalytics.ts')).href
);
const plagiarismDetector = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/utils/examPlagiarismDetector.ts')).href
);
const nameFormatter = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/utils/studentNameFormatter.ts')).href
);
const examProgress = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/utils/examProgress.ts')).href
);
const adminAlarmAudio = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/utils/adminAlarmAudio.ts')).href
);
const examBackupSeal = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/utils/examBackupSeal.ts')).href
);
const gradingConfigUtils = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/utils/gradingCriteriaConfig.ts')).href
);
const firebaseCostSimulator = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/utils/firebaseCostSimulator.ts')).href
);
const examPromptExtractor = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/utils/examPromptExtractor.ts')).href
);
const firestoreCache = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/utils/firestoreCache.ts')).href
);
const navPersistence = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/utils/navigationPersistence.ts')).href
);
const examCorrectionMode = await import(
  pathToFileURL(path.join(FRONTEND_DIR, 'src/utils/examCorrectionMode.ts')).href
);

let passedCount = 0;
let failedCount = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passedCount += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failedCount += 1;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err?.stack || err?.message || err}`);
  }
}

console.log('=== SQLEditor SENAI • Bateria de Testes de Qualidade e Avaliação ===\n');

// ---------------------------------------------------------------------------
// 1. Filtro de Scripts Pessoais (Carregar Scripts Salvos)
// ---------------------------------------------------------------------------
await runTest('1.1 filterPersonalSavedScripts exibe apenas category==="student_saved" e !isTemporary', () => {
  const input = [
    { id: '1', title: 'meu_script.sql', category: 'student_saved', isTemporary: false },
    { id: '2', title: 'backup_prova.sql', category: 'student_saved', isTemporary: true },
    { id: '3', title: 'exemplo_prof.sql', category: 'example', isTemporary: false },
    { id: '4', title: 'prova_p1.sql', category: 'exam', isTemporary: false },
    { id: '5', title: 'bd_aula.sql', category: 'class_database', isTemporary: false },
    { id: '6', title: 'solucao.sql', category: 'solution', isTemporary: false },
    { id: '7', title: 'entrega.sql', category: 'exam_submission', isTemporary: false },
  ];
  const filtered = helpers.filterPersonalSavedScripts(input);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, '1');
});

// ---------------------------------------------------------------------------
// 2. Presença Online no Chat (Clock Skew + TTL)
// ---------------------------------------------------------------------------
await runTest('2.1 computePresenceOnlineStatus mantém usuário online com skew de relógio (+5 min)', () => {
  const localNowMs = 1_700_000_000_000;
  // Cliente com offset calibrado de +300s frente ao relógio do servidor
  const res = helpers.computePresenceOnlineStatus(
    { isOnline: true },
    localNowMs - 300_000,
    localNowMs,
    300_000
  );
  assert.equal(res.isOnline, true);
});

await runTest('2.2 computePresenceOnlineStatus mantém online até 240s e marca offline quando TTL (300s) expira ou isOnline=false', () => {
  const nowMs = 1_700_000_000_000;
  assert.equal(
    helpers.computePresenceOnlineStatus({ isOnline: true }, nowMs - 240_000, nowMs).isOnline,
    true
  );
  assert.equal(
    helpers.computePresenceOnlineStatus({ isOnline: true }, nowMs - 320_000, nowMs).isOnline,
    false
  );
  assert.equal(
    helpers.computePresenceOnlineStatus({ isOnline: false }, nowMs - 1_000, nowMs).isOnline,
    false
  );
});

await runTest('2.3 extractTimestampMs suporta number, Timestamp.toMillis, seconds, Date e null', () => {
  assert.equal(helpers.extractTimestampMs(12345), 12345);
  assert.equal(helpers.extractTimestampMs({ toMillis: () => 54321 }), 54321);
  assert.equal(helpers.extractTimestampMs({ seconds: 100 }), 100000);
  assert.equal(helpers.extractTimestampMs(new Date(999)), 999);
  assert.equal(helpers.extractTimestampMs(null), null);
});

// ---------------------------------------------------------------------------
// 3. Fingerprint de BDs de Aula (Recarregamento condicional)
// ---------------------------------------------------------------------------
await runTest('3.1 computeDatabasesFingerprint permanece idêntico para mesmo conteúdo (independente da ordem)', () => {
  const fpA = helpers.computeDatabasesFingerprint([
    { title: 'universidade.sql', content: 'CREATE TABLE alunos (id INT);' },
    { title: 'loja.sql', content: 'CREATE TABLE pedidos (id INT);' },
  ]);
  const fpB = helpers.computeDatabasesFingerprint([
    { title: 'loja.sql', content: 'CREATE TABLE pedidos (id INT);' },
    { title: 'universidade.sql', content: 'CREATE TABLE alunos (id INT);' },
  ]);
  assert.equal(fpA, fpB);
});

await runTest('3.2 computeDatabasesFingerprint detecta alteração de script DDL nos BDs de aula', () => {
  const fpBefore = helpers.computeDatabasesFingerprint([
    { title: 'loja.sql', content: 'CREATE TABLE pedidos (id INT);' },
  ]);
  const fpAfter = helpers.computeDatabasesFingerprint([
    { title: 'loja.sql', content: 'CREATE TABLE pedidos (id INT, total DECIMAL(10,2));' },
  ]);
  assert.notEqual(fpBefore, fpAfter);
});

// ---------------------------------------------------------------------------
// 4. Encapsulamento de Alertas por Sessão de Avaliação
// ---------------------------------------------------------------------------
await runTest('4.1 groupExamAlertsBySession encapsula ocorrências separadas por examSessionId', () => {
  const groups = helpers.groupExamAlertsBySession([
    { id: 'a1', examSessionId: 'p1', examSessionLabel: 'Prova P1', createdAt: '2026-11-25T10:00:00Z', acknowledged: false },
    { id: 'a2', examSessionId: 'p1', examSessionLabel: 'Prova P1', createdAt: '2026-11-25T10:05:00Z', acknowledged: true },
    { id: 'a3', examSessionId: 'p2', examSessionLabel: 'Prova P2', createdAt: '2026-11-25T12:00:00Z', acknowledged: false },
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].sessionId, 'p2');
  assert.equal(groups[0].unackCount, 1);
  assert.equal(groups[1].sessionId, 'p1');
  assert.equal(groups[1].alerts.length, 2);
  assert.equal(groups[1].unackCount, 1);
});

// ---------------------------------------------------------------------------
// 5. Corretor Ortográfico SQL (Modo Normal/Sala vs Modo Avaliação)
// ---------------------------------------------------------------------------
const sampleSchemas = [
  {
    name: 'escola',
    tables: [
      {
        name: 'alunos',
        columns: [
          { name: 'id', type: 'INTEGER' },
          { name: 'nome', type: 'TEXT' },
          { name: 'email', type: 'TEXT' },
        ],
      },
      {
        name: 'cursos',
        columns: [
          { name: 'id', type: 'INTEGER' },
          { name: 'titulo', type: 'TEXT' },
        ],
      },
    ],
  },
];

await runTest('5.1 analyzeSqlDiagnostics não gera falsos positivos em SQL válido (SELECT/JOIN/alias)', () => {
  const sql = `
    USE escola;
    SELECT a.id, a.nome, c.titulo
    FROM alunos a
    INNER JOIN cursos c ON c.id = a.id
    WHERE a.email LIKE '%@senai.br%';
  `;
  const diags = spellchecker.analyzeSqlDiagnostics(sql, 'escola', sampleSchemas);
  assert.equal(diags.length, 0, `Diagnósticos inesperados: ${JSON.stringify(diags)}`);
});

await runTest('5.2 analyzeSqlDiagnostics detecta erro de digitação em palavra-chave (SELEC -> SELECT)', () => {
  const diags = spellchecker.analyzeSqlDiagnostics('SELEC nome FROM alunos;', 'escola', sampleSchemas);
  assert.ok(diags.some((d) => d.message.includes('SELECT')));
});

await runTest('5.3 analyzeSqlDiagnostics detecta tabela e coluna inexistentes no banco ativo', () => {
  const diagsTable = spellchecker.analyzeSqlDiagnostics(
    'SELECT * FROM matriculas;',
    'escola',
    sampleSchemas
  );
  assert.ok(diagsTable.some((d) => d.message.includes('matriculas')));

  const diagsCol = spellchecker.analyzeSqlDiagnostics(
    'SELECT a.cpf_invalido FROM alunos a;',
    'escola',
    sampleSchemas
  );
  assert.ok(diagsCol.some((d) => d.message.includes('cpf_invalido')));
});

await runTest('5.4 analyzeSqlDiagnostics detecta string não fechada e parêntese desbalanceado', () => {
  const diagsQuote = spellchecker.analyzeSqlDiagnostics(
    "SELECT * FROM alunos WHERE nome = 'Ana;",
    'escola',
    sampleSchemas
  );
  assert.ok(diagsQuote.some((d) => d.message.toLowerCase().includes('aspas')));

  const diagsParen = spellchecker.analyzeSqlDiagnostics(
    'SELECT COUNT(* FROM alunos;',
    'escola',
    sampleSchemas
  );
  assert.ok(diagsParen.some((d) => d.message.includes('(') || d.message.includes('Parêntese')));
});

await runTest('5.5 analyzeSqlDiagnostics reporta múltiplos erros simultâneos na mesma instrução SQL', () => {
  const diags = spellchecker.analyzeSqlDiagnostics(
    'SELEC nomme, emaill FRM alunoss WHER id = 1;',
    'escola',
    sampleSchemas
  );
  assert.ok(diags.length >= 4, `Esperado >= 4 diagnósticos simultâneos, obtido ${diags.length}: ${JSON.stringify(diags)}`);
  assert.ok(diags.some((d) => d.message.includes('SELECT')));
  assert.ok(diags.some((d) => d.message.includes('FROM')));
  assert.ok(diags.some((d) => d.message.includes('WHERE')));
  assert.ok(diags.some((d) => d.message.includes('alunoss')));
});

await runTest('5.6 analyzeSqlDiagnostics detecta vírgulas proibidas sem gerar falso positivo em vírgulas válidas', () => {
  const invalidSqlCases = [
    'SELECT , nome FROM alunos;',
    'SELECT nome, FROM alunos;',
    'SELECT nome,, email FROM alunos;',
    "SELECT * FROM alunos WHERE id = 1, nome = 'Ana';",
    'CREATE TABLE teste (id INT, nome TEXT,);',
    'SELECT nome FROM alunos,;',
  ];
  for (const sqlCase of invalidSqlCases) {
    const diags = spellchecker.analyzeSqlDiagnostics(sqlCase, 'escola', sampleSchemas);
    assert.ok(
      diags.some((d) => d.message.toLowerCase().includes('vírgula')),
      `Vírgula proibida não detectada em: ${sqlCase}`
    );
  }

  const validSql = "SELECT *, nome FROM alunos WHERE id IN (1, 2, 3) AND COALESCE(nome, 'x') <> '';";
  const validDiags = spellchecker.analyzeSqlDiagnostics(validSql, 'escola', sampleSchemas);
  assert.equal(validDiags.length, 0, `Falsos positivos em vírgula válida: ${JSON.stringify(validDiags)}`);
});

// ---------------------------------------------------------------------------
// 6. Cópia e Cola entre Abas no Modo Avaliação (examClipboardGuard)
// ---------------------------------------------------------------------------
await runTest('6.1 examClipboardGuard libera colagem interna entre abas e bloqueia origem externa', () => {
  clipboardGuard.clearInternalClipboard();
  clipboardGuard.recordInternalClipboard('SELECT nome FROM alunos WHERE id = 1;', 'tab-exemplo');

  assert.equal(
    clipboardGuard.isAllowedInternalPaste('SELECT nome FROM alunos WHERE id = 1;'),
    true
  );
  assert.equal(
    clipboardGuard.isAllowedInternalPaste('Prompt copiado do ChatGPT externo'),
    false
  );

  clipboardGuard.clearInternalClipboard();
  assert.equal(
    clipboardGuard.isAllowedInternalPaste('SELECT nome FROM alunos WHERE id = 1;'),
    false
  );
});

// ---------------------------------------------------------------------------
// 7. Auditoria Estática de Segurança, UI e Proteções de Avaliação
// ---------------------------------------------------------------------------
await runTest('7.1 firestore.rules permite content vazio em savedScripts e examAutoOpenScriptIds em classes', () => {
  const rules = fs.readFileSync(path.join(ROOT_DIR, 'firestore.rules'), 'utf8');
  assert.ok(rules.includes('data.content.size() <= 1000000'), 'savedScripts deve aceitar content vazio');
  assert.ok(rules.includes('examAutoOpenScriptIds'), 'classes deve aceitar examAutoOpenScriptIds');
  assert.ok(rules.includes('clientUpdatedAtMs'), 'class_presence deve aceitar clientUpdatedAtMs');
});

await runTest('7.2 SaveScriptModal usa "Script Pessoal" (sem "Rascunho Pessoal") e NewTabDropdown filtra só student_saved', () => {
  const saveModal = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/SaveScriptModal.tsx'),
    'utf8'
  );
  const newTabMenu = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/NewTabDropdown.tsx'),
    'utf8'
  );
  assert.ok(saveModal.includes('Script Pessoal'));
  assert.equal(saveModal.includes('Rascunho Pessoal'), false);
  assert.ok(newTabMenu.includes("category === 'student_saved'"));
});

await runTest('7.3 Corretor ortográfico é estritamente desligado em Modo Avaliação e colagem interna + IA em guia monitorada estão ativas', () => {
  const editorWs = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/EditorWorkspace.tsx'),
    'utf8'
  );
  const antiCheat = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/hooks/useExamAntiCheat.ts'),
    'utf8'
  );
  assert.ok(editorWs.includes('if (isExamModeActive)') && editorWs.includes('setModelMarkers'));
  assert.ok(editorWs.includes('isProtectedExamTab'));
  assert.ok(antiCheat.includes('isAllowedInternalPaste'));
  assert.ok(antiCheat.includes('extension_detected'));
});

// ---------------------------------------------------------------------------
// 8. Auto-Correção Proporcional (0 a 100), Comentários e Regras de exam_sessions
// ---------------------------------------------------------------------------
await runTest('8.1 stripSqlComments elimina comentários (--, #, /* */) preservando strings literais', () => {
  const input = `
    -- Comentário de linha inicial
    /* Bloco de
       enunciado da prova */
    SELECT '-- nao eh comentario', nome # comentário inline
    FROM alunos WHERE ativo = 1;
  `;
  const cleaned = autoGrader.stripSqlComments(input);
  assert.equal(cleaned.includes('Comentário de linha'), false);
  assert.equal(cleaned.includes('enunciado da prova'), false);
  assert.equal(cleaned.includes('comentário inline'), false);
  assert.ok(cleaned.includes("'-- nao eh comentario'"));
  assert.ok(cleaned.includes('SELECT'));
});

await runTest('8.2 autoGradeStudentSubmission usa escala 0-100, peso igual e pontuação parcial proporcional', () => {
  const setupDb = [
    `CREATE TABLE alunos (id INT, nome TEXT, nota INT);
     INSERT INTO alunos VALUES (1, 'Ana', 90), (2, 'Bruno', 50), (3, 'Carla', 80);`
  ];
  const answerKey = `
    /* Questão 1 */
    SELECT nome FROM alunos WHERE nota >= 80;
    -- Questão 2
    SELECT COUNT(*) AS total FROM alunos;
  `;

  // Caso A: aluno acertou tudo mesmo com comentários diferentes -> 100 pts (50 + 50)
  const perfectStudent = `
    -- Minha resposta Q1
    SELECT nome FROM alunos WHERE nota >= 80;
    # Minha resposta Q2
    SELECT COUNT(*) FROM alunos;
  `;
  const perfectRes = autoGrader.autoGradeStudentSubmission({
    studentSql: perfectStudent,
    answerKeySql: answerKey,
    setupDatabaseScripts: setupDb,
  });
  assert.equal(perfectRes.maxScore, 100);
  assert.equal(perfectRes.score, 100);
  assert.equal(perfectRes.items[0].maxPoints, 50);
  assert.equal(perfectRes.items[1].maxPoints, 50);

  // Caso B: Q1 sem WHERE (acerto parcial) e Q2 correta -> score entre 50 e 100
  const partialStudent = `
    SELECT nome FROM alunos;
    SELECT COUNT(*) FROM alunos;
  `;
  const partialRes = autoGrader.autoGradeStudentSubmission({
    studentSql: partialStudent,
    answerKeySql: answerKey,
    setupDatabaseScripts: setupDb,
  });
  assert.equal(partialRes.items[0].status, 'partial');
  assert.ok((partialRes.items[0].earnedPoints ?? 0) > 0 && (partialRes.items[0].earnedPoints ?? 0) < 50);
  assert.equal(partialRes.items[1].status, 'correct');
  assert.ok(partialRes.score > 50 && partialRes.score < 100);
});

await runTest('8.3 firestore.rules inclui regras de exam_sessions para criação, edição de tag e exclusão', () => {
  const rules = fs.readFileSync(path.join(ROOT_DIR, 'firestore.rules'), 'utf8');
  assert.ok(rules.includes('isValidExamSession'));
  assert.ok(rules.includes('match /exam_sessions/{sessionId}'));
});

await runTest('8.4 Alinhamento ancorado mantém Q5 e Q6 vazias quando aluno entrega 1,2,3,4,7,8,9,10 sem deslocar respostas', () => {
  const setupDb = [
    `CREATE TABLE clientes (id INT, nome TEXT, cidade TEXT);
     INSERT INTO clientes VALUES (1, 'Ana', 'SP'), (2, 'Bruno', 'RJ');
     CREATE TABLE produtos (id INT, titulo TEXT, preco INT);
     INSERT INTO produtos VALUES (10, 'Mouse', 50), (11, 'Teclado', 150);`,
  ];
  const answerKey = `
    -- 1. Clientes SP
    SELECT nome FROM clientes WHERE cidade = 'SP';
    -- 2. Clientes RJ
    SELECT nome FROM clientes WHERE cidade = 'RJ';
    -- 3. Todos clientes
    SELECT COUNT(*) AS total FROM clientes;
    -- 4. Produtos baratos
    SELECT titulo FROM produtos WHERE preco < 100;
    -- 5. Soma precos
    SELECT SUM(preco) FROM produtos;
    -- 6. Max preco
    SELECT MAX(preco) FROM produtos;
    -- 7. Produtos caros
    SELECT titulo FROM produtos WHERE preco >= 100;
    -- 8. Total produtos
    SELECT COUNT(*) AS qtd FROM produtos;
    -- 9. Cliente id 1
    SELECT id FROM clientes WHERE id = 1;
    -- 10. Produto id 11
    SELECT id FROM produtos WHERE id = 11;
  `;

  // Caso A: aluno deixou cabeçalhos 5 e 6 em branco
  const skippedWithEmptyHeaders = `
-- 1. Clientes SP
SELECT nome FROM clientes WHERE cidade = 'SP';
-- 2. Clientes RJ
SELECT nome FROM clientes WHERE cidade = 'RJ';
-- 3. Todos clientes
SELECT COUNT(*) FROM clientes;
-- 4. Produtos baratos
SELECT titulo FROM produtos WHERE preco < 100;
-- 5. Soma precos
-- 6. Max preco
-- 7. Produtos caros
SELECT titulo FROM produtos WHERE preco >= 100;
-- 8. Total produtos
SELECT COUNT(*) FROM produtos;
-- 9. Cliente id 1
SELECT id FROM clientes WHERE id = 1;
-- 10. Produto id 11
SELECT id FROM produtos WHERE id = 11;
  `;
  const resA = autoGrader.autoGradeStudentSubmission({
    studentSql: skippedWithEmptyHeaders,
    answerKeySql: answerKey,
    setupDatabaseScripts: setupDb,
  });
  assert.equal(resA.segmentationMode, 'anchor');
  assert.equal(resA.items.length, 10);
  assert.equal(resA.items[4].earnedPoints, 0);
  assert.equal(resA.items[4].studentSqlClean, '');
  assert.equal(resA.items[5].earnedPoints, 0);
  assert.equal(resA.items[5].studentSqlClean, '');
  assert.equal(resA.items[6].passed, true);
  assert.equal(resA.items[9].passed, true);
  assert.equal(resA.score, 80);

  // Caso B: aluno apagou completamente os comentários -- 5. e -- 6.
  const skippedWithoutHeaders = `
-- 1. Clientes SP
SELECT nome FROM clientes WHERE cidade = 'SP';
-- 2. Clientes RJ
SELECT nome FROM clientes WHERE cidade = 'RJ';
-- 3. Todos clientes
SELECT COUNT(*) FROM clientes;
-- 4. Produtos baratos
SELECT titulo FROM produtos WHERE preco < 100;
-- 7. Produtos caros
SELECT titulo FROM produtos WHERE preco >= 100;
-- 8. Total produtos
SELECT COUNT(*) FROM produtos;
-- 9. Cliente id 1
SELECT id FROM clientes WHERE id = 1;
-- 10. Produto id 11
SELECT id FROM produtos WHERE id = 11;
  `;
  const resB = autoGrader.autoGradeStudentSubmission({
    studentSql: skippedWithoutHeaders,
    answerKeySql: answerKey,
    setupDatabaseScripts: setupDb,
  });
  assert.equal(resB.items[4].earnedPoints, 0);
  assert.equal(resB.items[5].earnedPoints, 0);
  assert.equal(resB.items[6].passed, true);
  assert.equal(resB.score, 80);
});

await runTest('8.5 Alinhamento semântico sem marcadores evita deslocamento de questões puladas via DP', () => {
  const setupDb = [
    `CREATE TABLE alunos (id INT, nome TEXT, nota INT);
     INSERT INTO alunos VALUES (1, 'Ana', 90), (2, 'Bruno', 50);
     CREATE TABLE cursos (id INT, titulo TEXT);
     INSERT INTO cursos VALUES (10, 'Banco'), (20, 'Redes');`,
  ];
  const answerKey = `
    SELECT nome FROM alunos WHERE nota >= 80;
    SELECT nome FROM alunos WHERE nota < 60;
    SELECT titulo FROM cursos WHERE id = 10;
    SELECT titulo FROM cursos WHERE id = 20;
    SELECT COUNT(*) FROM alunos;
  `;
  // Aluno respondeu apenas Q1, Q2, Q4 e Q5 (pulou Q3, sem comentários)
  const unanchoredSkipped = `
    SELECT nome FROM alunos WHERE nota >= 80;
    SELECT nome FROM alunos WHERE nota < 60;
    SELECT titulo FROM cursos WHERE id = 20;
    SELECT COUNT(*) FROM alunos;
  `;
  const res = autoGrader.autoGradeStudentSubmission({
    studentSql: unanchoredSkipped,
    answerKeySql: answerKey,
    setupDatabaseScripts: setupDb,
  });
  assert.equal(res.segmentationMode, 'semantic');
  assert.equal(res.items[0].passed, true);
  assert.equal(res.items[1].passed, true);
  assert.equal(res.items[2].studentSqlClean, '');
  assert.equal(res.items[2].earnedPoints, 0);
  assert.equal(res.items[3].passed, true);
  assert.equal(res.items[4].passed, true);
  assert.equal(res.score, 80);
});

await runTest('8.6 Parser não divide SELECT ... FROM SELECT ... em duas respostas e isola múltiplos SELECTs no mesmo bloco', () => {
  const malformedSameLine = parser.parseSqlStatementsWithRanges('SELECT CAMPOS FROM SELECT OUTROS CAMPOS');
  assert.equal(malformedSameLine.length, 1);

  const setupDb = [
    `CREATE TABLE alunos (id INT, nome TEXT, nota INT);
     INSERT INTO alunos VALUES (1, 'Ana', 90), (2, 'Bruno', 50);`,
  ];
  const answerKey = `
    -- 1. Listar todos
    SELECT * FROM alunos;
    -- 2. Selecionar notas >= 80
    SELECT nome FROM alunos WHERE nota >= 80;
    -- 3. Contar alunos
    SELECT COUNT(*) FROM alunos;
  `;
  const multiSelectInQ1 = `
-- 1. Listar todos
SELECT CAMPOS FROM SELECT OUTROS CAMPOS
-- 2. Selecionar notas >= 80
SELECT * FROM alunos;
SELECT nome FROM alunos WHERE nota >= 80;
-- 3. Contar alunos
SELECT COUNT(*) FROM alunos;
  `;
  const res = autoGrader.autoGradeStudentSubmission({
    studentSql: multiSelectInQ1,
    answerKeySql: answerKey,
    setupDatabaseScripts: setupDb,
    strictness: 'lenient',
  });
  assert.equal(res.items.length, 3);
  assert.equal(res.items[0].passed, false);
  assert.equal(res.items[1].passed, true);
  assert.equal(res.items[2].passed, true);
  assert.ok(res.items[1].breakdown?.some((b) => b.includes('2 instruções SQL')));
});

await runTest('8.7 Detecção de respostas agrupadas ao final (bottom-writer) e suporte a cortes manuais customQuestionCuts', () => {
  const setupDb = [
    `CREATE TABLE vendas (id INT, valor INT);
     INSERT INTO vendas VALUES (1, 100), (2, 200);`,
  ];
  const answerKey = `
    SELECT COUNT(*) FROM vendas;
    SELECT SUM(valor) FROM vendas;
    SELECT MAX(valor) FROM vendas;
  `;
  const bottomWriterStudent = `
-- 1. Contar vendas
-- 2. Somar valores
-- 3. Maior venda
SELECT COUNT(*) FROM vendas;
SELECT SUM(valor) FROM vendas;
SELECT MAX(valor) FROM vendas;
  `;
  const preview = autoGrader.previewSubmissionQuestionCuts({
    studentSql: bottomWriterStudent,
    answerKeySql: answerKey,
    setupDatabaseScripts: setupDb,
  });
  assert.equal(preview.score, 100);
  assert.equal(preview.questionCuts?.[0]?.source, 'bottom');
  assert.equal(preview.questionCuts?.[0]?.startLine, 5);

  // Sobrescrita manual marcando Q2 como vazia
  const customCuts = (preview.questionCuts || []).map((c) =>
    c.questionIndex === 1 ? { ...c, startLine: null, endLine: null, source: 'manual' } : c
  );
  const manualRes = autoGrader.autoGradeStudentSubmission({
    studentSql: bottomWriterStudent,
    answerKeySql: answerKey,
    setupDatabaseScripts: setupDb,
    customQuestionCuts: customCuts,
  });
  assert.equal(manualRes.hasManualCuts, true);
  assert.equal(manualRes.segmentationMode, 'manual');
  assert.equal(manualRes.items[1].earnedPoints, 0);
  assert.equal(manualRes.items[1].cutSource, 'manual');
  assert.ok(Math.abs(manualRes.score - 66.7) < 0.2);

  // Verifica integração na UI (botão Ver Original e modal dedicado)
  const teacherSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'),
    'utf8'
  );
  const viewerSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/SubmissionOriginalViewerModal.tsx'),
    'utf8'
  );
  assert.ok(teacherSrc.includes('Ver Original'));
  assert.ok(teacherSrc.includes('preserveManualCutsInBatch'));
  assert.ok(viewerSrc.includes('Exibir cortes das questões'));
  assert.ok(viewerSrc.includes('Aplicar Cortes & Recorrigir'));
});

// ---------------------------------------------------------------------------
// 9. Resiliência de Avaliação, Economia de Cota Firestore e Correção de Alt+Tab
// ---------------------------------------------------------------------------
await runTest('9.1 Economia de cota: live state 60s, throttle de presença e query de entregas filtrada por classIds', () => {
  const appSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/App.tsx'), 'utf8');
  const realtimeSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/services/classroomRealtimeService.ts'),
    'utf8'
  );
  const scriptSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/services/scriptService.ts'),
    'utf8'
  );

  assert.ok(appSrc.includes('const throttleMs = 60000;'), 'App.tsx deve usar throttle de 60s no espelhamento ao vivo');
  assert.ok(realtimeSrc.includes('PRESENCE_THROTTLE_MS'), 'classroomRealtimeService deve aplicar throttle em updateClassPresence');
  assert.ok(realtimeSrc.includes('withFirestoreTimeout') && realtimeSrc.includes('exam_alerts'), 'reportExamAlert deve usar timeout explícito');
  assert.ok(
    scriptSrc.includes("where('classIds', 'array-contains', classId)"),
    'getExamSubmissions deve filtrar por classIds no servidor'
  );
});

await runTest('9.2 Anti-trapaça: handleWindowBlur detecta Alt+Tab mesmo com foco no Monaco Editor', () => {
  const antiCheatSrc = fs
    .readFileSync(path.join(FRONTEND_DIR, 'src/hooks/useExamAntiCheat.ts'), 'utf8')
    .replace(/\s+/g, ' ');
  assert.equal(
    antiCheatSrc.includes("activeEl && (activeEl.closest('#root')"),
    false,
    'Não deve ignorar window_blur genericamente quando activeEl pertence a #root'
  );
  assert.ok(
    antiCheatSrc.includes("activeEl.tagName === 'IFRAME' && (activeEl.closest('#root')"),
    'Deve ignorar apenas foco em <iframe> interno da aplicação'
  );
});

await runTest('9.3 Entrega resiliente: submitExam com timeout/batch seguro e fallback offline ENTREGA_CONTINGENCIA', () => {
  const scriptSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/services/scriptService.ts'),
    'utf8'
  );
  const appSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/App.tsx'), 'utf8');

  assert.ok(scriptSrc.includes('pendingBatchUpdates > 0'), 'submitExam não deve commitar batch vazio');
  assert.ok(scriptSrc.includes("'entregar a avaliação'"), 'submitExam deve usar withFirestoreTimeout');
  assert.ok(appSrc.includes('const latestClass = activeClassItemRef.current;'), 'handleDeliverExam deve evitar stale closure');
  assert.ok(appSrc.includes('ENTREGA_CONTINGENCIA_'), 'handleDeliverExam deve gerar download de contingência .sql em falha');
  assert.ok(appSrc.includes('sqleditor_pending_exam_alerts_'), 'App.tsx deve enfileirar alertas anti-trapaça em falha');
});

// ---------------------------------------------------------------------------
// 10. Gestão Avançada de Provas, Presença Contínua, Backup & Resultados
// ---------------------------------------------------------------------------
await runTest('10.1 isSubmissionGraded e computeExamProcessStatus diferenciam "Em correção", "Corrigida" e grade=null', () => {
  assert.equal(examAnalytics.isSubmissionGraded({ grade: null }), false);
  assert.equal(examAnalytics.isSubmissionGraded({ grade: undefined }), false);
  assert.equal(examAnalytics.isSubmissionGraded({ grade: 0 }), true);
  assert.equal(examAnalytics.isSubmissionGraded({ grade: 87.5 }), true);

  assert.equal(
    examAnalytics.computeExamProcessStatus({
      status: 'active',
      uniqueStudentsCount: 10,
      gradedLatestCount: 0,
    }),
    'active'
  );
  assert.equal(
    examAnalytics.computeExamProcessStatus({
      status: 'ended',
      uniqueStudentsCount: 10,
      gradedLatestCount: 9,
    }),
    'in_grading'
  );
  assert.equal(
    examAnalytics.computeExamProcessStatus({
      status: 'ended',
      uniqueStudentsCount: 10,
      gradedLatestCount: 10,
    }),
    'graded'
  );
  assert.equal(
    examAnalytics.computeExamProcessStatus({
      status: 'ended',
      uniqueStudentsCount: 0,
      gradedLatestCount: 0,
    }),
    'no_submissions'
  );
});

await runTest('10.2 formatStudentDisplayName substitui "Aluno(a) SQLEditor" pelo nome derivado do e-mail', () => {
  assert.equal(
    nameFormatter.formatStudentDisplayName('Aluno(a) SQLEditor', 'maria.eduarda.silva@aluno.senai.br'),
    'Maria Eduarda Silva'
  );
  assert.equal(
    nameFormatter.formatStudentDisplayName('', 'joao_pedro123@gmail.com'),
    'Joao Pedro123'
  );
  assert.equal(
    nameFormatter.formatStudentDisplayName('CARLOS HENRIQUE', 'carlos@senai.br'),
    'Carlos Henrique'
  );
});

await runTest('10.3 computeExamAnalytics calcula tabela por aluno/questão e estatísticas da turma', () => {
  const members = [
    {
      id: 'm1',
      classId: 'c1',
      classCode: 'ABC123',
      className: 'Turma A',
      studentUid: 'u1',
      studentName: 'Aluno(a) SQLEditor',
      studentEmail: 'ana.paula@senai.br',
      status: 'approved',
      requestedAt: '2026-12-01T10:00:00Z',
    },
    {
      id: 'm2',
      classId: 'c1',
      classCode: 'ABC123',
      className: 'Turma A',
      studentUid: 'u2',
      studentName: 'Bruno Costa',
      studentEmail: 'bruno@senai.br',
      status: 'approved',
      requestedAt: '2026-12-01T10:00:00Z',
    },
  ];
  const sub1 = {
    id: 's1',
    title: 'Prova',
    content: 'SELECT 1;',
    authorUid: 'u1',
    authorName: 'Aluno(a) SQLEditor',
    authorEmail: 'ana.paula@senai.br',
    authorRole: 'aluno',
    category: 'exam_submission',
    classIds: ['c1'],
    grade: 80,
    gradePublished: true,
    createdAt: '2026-12-02T10:00:00Z',
    updatedAt: '2026-12-02T10:00:00Z',
    autoGradeDetails: {
      totalQueries: 2,
      passedQueries: 1,
      partialQueries: 1,
      score: 80,
      items: [
        { label: 'Questão 1', passed: true, status: 'correct', maxPoints: 50, earnedPoints: 50, expectedSummary: '', actualSummary: '' },
        { label: 'Questão 2', passed: false, status: 'partial', maxPoints: 50, earnedPoints: 30, expectedSummary: '', actualSummary: '' },
      ],
    },
  };
  const proc = {
    id: 'sess1',
    label: 'Avaliação P1',
    status: 'ended',
    startedAt: '2026-12-02T09:00:00Z',
    maxScore: 100,
    submissions: [sub1],
    studentGroups: [
      { studentUid: 'u1', studentName: 'Ana Paula', studentEmail: 'ana.paula@senai.br', latest: sub1, extras: [] },
    ],
  };

  const analytics = examAnalytics.computeExamAnalytics(proc, members);
  assert.equal(analytics.rows.length, 2);
  assert.equal(analytics.rows[0].studentName, 'Ana Paula');
  assert.equal(analytics.rows[0].totalScore, 80);
  assert.equal(analytics.rows[0].questionScores[0].earned, 50);
  assert.equal(analytics.rows[0].questionScores[1].earned, 30);
  assert.equal(analytics.rows[1].delivered, false);
  assert.equal(analytics.classSummary.averageScore, 80);
  assert.equal(analytics.classSummary.passRate, 100);
  assert.equal(analytics.questionStats.length, 2);
});

await runTest('10.4 buildExamBackupPackage e validateExamBackupPackage validam integridade do backup JSON', () => {
  const pkg = examAnalytics.buildExamBackupPackage({
    exportedBy: { uid: 'prof1', name: 'Prof. William', email: 'william@senai.br' },
    classItem: {
      id: 'c1',
      name: 'I1DEV-A',
      course: 'TDS',
      code: 'ABC123',
      teacherId: 'prof1',
      teacherName: 'Prof. William',
      teacherEmail: 'william@senai.br',
      createdAt: '2026-12-01T00:00:00Z',
      active: true,
    },
    session: {
      id: 'sess1',
      classId: 'c1',
      label: 'Avaliação Oficial',
      status: 'ended',
      startedAt: '2026-12-02T09:00:00Z',
      maxScore: 100,
      createdBy: 'prof1',
      createdAt: '2026-12-02T09:00:00Z',
      updatedAt: '2026-12-02T11:00:00Z',
    },
    examMaterials: [],
    databaseMaterials: [],
    submissions: [],
  });
  const ok = examAnalytics.validateExamBackupPackage(pkg);
  assert.equal(ok.valid, true);
  const bad = examAnalytics.validateExamBackupPackage({ format: 'outro' });
  assert.equal(bad.valid, false);
});

await runTest('10.5 Regras de exam_logs, presença contínua em background e controles de prova estão ativos', () => {
  const rules = fs.readFileSync(path.join(ROOT_DIR, 'firestore.rules'), 'utf8');
  const appSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/App.tsx'), 'utf8');
  const panelSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'), 'utf8');
  assert.ok(rules.includes('match /exam_logs/{logId}'));
  assert.ok(rules.includes('isValidExamLog'));
  assert.ok(appSrc.includes('sendPresenceHeartbeat(true, classIdsList, true)'));
  assert.ok(panelSrc.includes('subscribeToExamSubmissions'));
  assert.ok(panelSrc.includes('Corrigir Todas'));
  assert.ok(panelSrc.includes('Editar Correção'));
  assert.ok(panelSrc.includes('Excluir Correção'));
  assert.ok(panelSrc.includes('Reimportar Backup'));
});

await runTest('10.6 Temas alternados claro/escuro: teacher-theme-scope aplicado em Minhas Turmas e seus modais', () => {
  const css = fs.readFileSync(path.join(FRONTEND_DIR, 'src/index.css'), 'utf8');
  assert.ok(css.includes('html.light .teacher-theme-scope'));
  assert.ok(css.includes('html.beige .teacher-theme-scope'));
  assert.ok(css.includes('.exam-cutoff-line'));

  const scopedFiles = [
    'src/components/TeacherPanelView.tsx',
    'src/components/StudentMonitorModal.tsx',
    'src/components/ExamGradingModal.tsx',
    'src/components/ExamResultsAnalyticsModal.tsx',
  ];
  for (const relPath of scopedFiles) {
    const content = fs.readFileSync(path.join(FRONTEND_DIR, relPath), 'utf8');
    assert.ok(content.includes('teacher-theme-scope'), `${relPath} deve aplicar teacher-theme-scope`);
  }
});

await runTest('10.7 Corrigir Todas exibe barra de progresso visual (role="progressbar") e aluno atual', () => {
  const panelSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'),
    'utf8'
  );
  assert.ok(panelSrc.includes('role="progressbar"'));
  assert.ok(panelSrc.includes('currentStudentName'));
});

await runTest('10.8 getGradeColorTier aplica verde >= 70, amarelo >= 50 e vermelho < 50 sem quebra no badge', () => {
  assert.equal(examAnalytics.getGradeColorTier(100), 'high');
  assert.equal(examAnalytics.getGradeColorTier(70), 'high');
  assert.equal(examAnalytics.getGradeColorTier(69.9), 'medium');
  assert.equal(examAnalytics.getGradeColorTier(50), 'medium');
  assert.equal(examAnalytics.getGradeColorTier(49.9), 'low');
  assert.equal(examAnalytics.getGradeColorTier(0), 'low');

  assert.ok(examAnalytics.getGradeBadgeClasses(85).includes('emerald'));
  assert.ok(examAnalytics.getGradeBadgeClasses(55).includes('amber'));
  assert.ok(examAnalytics.getGradeBadgeClasses(34.1).includes('rose'));

  const panelSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'),
    'utf8'
  );
  assert.ok(panelSrc.includes('getGradeBadgeClasses'));
  assert.ok(panelSrc.includes('Excluir Entrega'));
});

await runTest('10.9 filterFailedOrMissingRows seleciona nota < 50 e sem entrega, excluindo >= 50 e em correção', () => {
  const rows = [
    { studentUid: 'a1', studentName: 'Aprovado 85', studentEmail: 'a1@test.com', delivered: true, graded: true, gradePublished: true, totalScore: 85, submittedAt: null, submissionId: 's1', submissionVersion: 1, submission: null, questionScores: [] },
    { studentUid: 'a2', studentName: 'Limite 50', studentEmail: 'a2@test.com', delivered: true, graded: true, gradePublished: true, totalScore: 50, submittedAt: null, submissionId: 's2', submissionVersion: 1, submission: null, questionScores: [] },
    { studentUid: 'a3', studentName: 'Reprovado 49.9', studentEmail: 'a3@test.com', delivered: true, graded: true, gradePublished: false, totalScore: 49.9, submittedAt: null, submissionId: 's3', submissionVersion: 1, submission: null, questionScores: [] },
    { studentUid: 'a4', studentName: 'Reprovado 0', studentEmail: 'a4@test.com', delivered: true, graded: true, gradePublished: true, totalScore: 0, submittedAt: null, submissionId: 's4', submissionVersion: 1, submission: null, questionScores: [] },
    { studentUid: 'a5', studentName: 'Sem Entrega', studentEmail: 'a5@test.com', delivered: false, graded: false, gradePublished: false, totalScore: null, submittedAt: null, submissionId: null, submissionVersion: 0, submission: null, questionScores: [] },
    { studentUid: 'a6', studentName: 'Em Correção', studentEmail: 'a6@test.com', delivered: true, graded: false, gradePublished: false, totalScore: null, submittedAt: null, submissionId: 's6', submissionVersion: 1, submission: null, questionScores: [] },
  ];

  const filtered = examAnalytics.filterFailedOrMissingRows(rows, 50);
  assert.deepEqual(
    filtered.map((r) => r.studentUid),
    ['a3', 'a4', 'a5']
  );

  const modalSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamResultsAnalyticsModal.tsx'),
    'utf8'
  );
  assert.ok(modalSrc.includes('filterFailedOrMissingRows'));
  assert.ok(modalSrc.includes('Exportar PDF (Todos)'));
  assert.ok(modalSrc.includes('PDF Reprovados (< 50)') || modalSrc.includes('PDF Reprovados (&lt; 50)'));
});

await runTest('10.10 ExamGradingModal iguala a altura entre SQL do Aluno e Gabarito Oficial sem truncamento max-h-36', () => {
  const gradingSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamGradingModal.tsx'),
    'utf8'
  );
  assert.ok(!gradingSrc.includes('max-h-36'), 'Não deve limitar altura com max-h-36 na comparação');
  const startIdx = gradingSrc.indexOf('items-stretch');
  assert.ok(startIdx !== -1, 'Grid comparativo deve usar items-stretch');
  const snippet = gradingSrc.slice(startIdx, startIdx + 1400);
  assert.ok(snippet.includes('SQL do Aluno (sem comentários)'));
  assert.ok(snippet.includes('Gabarito Oficial (sem comentários)'));
  const colMatches = snippet.match(/flex flex-col gap-1 min-w-0 h-full/g) || [];
  assert.ok(colMatches.length >= 2, 'Ambas as colunas devem usar flex-col h-full');
  const preMatches = snippet.match(/<pre className="flex-1 /g) || [];
  assert.ok(preMatches.length >= 2, 'Ambos os blocos <pre> devem esticar com flex-1');
});

await runTest('11.1 examClipboardGuard normaliza NBSP/whitespace e evita falsos positivos em cópia interna', () => {
  clipboardGuard.clearInternalClipboard();
  clipboardGuard.recordInternalClipboard('SELECT   id,\u00A0nome FROM alunos;\r\n');
  assert.equal(clipboardGuard.isAllowedInternalPaste('SELECT id, nome FROM alunos;\n'), true);
  assert.equal(clipboardGuard.isAllowedInternalPaste('SELECT nome FROM alunos;'), false);
  clipboardGuard.recordInternalClipboard('SELECT a.id FROM tb_a a WHERE a.ativo = 1;');
  assert.equal(clipboardGuard.isAllowedInternalPaste('FROM tb_a a WHERE a.ativo = 1'), true);
  clipboardGuard.clearInternalClipboard();
});

await runTest('11.2 examProgress calcula questões esperadas, respondidas e faltantes sem comentários', () => {
  const fromKey = examProgress.countExpectedExamQuestions([
    {
      category: 'exam',
      content: '-- Questão 1\n-- Questão 2',
      answerKeySql: '-- Q1\nSELECT * FROM A;\n-- Q2\nSELECT * FROM B;\n/* Q3 */\nSELECT * FROM C;',
    },
  ]);
  assert.equal(fromKey, 3);

  const fromMarkers = examProgress.countExpectedExamQuestions([
    {
      category: 'exam',
      content: '-- Questão 1: liste tudo\n-- Questão 2: filtre\n-- Questão 3: ordene\n-- Questão 4: agrupe',
      answerKeySql: '',
    },
  ]);
  assert.equal(fromMarkers, 4);

  const prog = examProgress.computeStudentExamProgress(
    '-- Questão 1\nSELECT * FROM A;\n-- Questão 2 ainda só comentário\nSELECT nome FROM B;',
    4
  );
  assert.equal(prog.answeredQuestions, 2);
  assert.equal(prog.remainingQuestions, 2);
  assert.equal(prog.progressPercent, 50);
});

await runTest('11.3 adminAlarmAudio avalia corretamente estados ok, warning e critical de cota e saúde', () => {
  const okEval = adminAlarmAudio.evaluateMonitoringAlarms({
    todayReads: 10000,
    todayWrites: 2000,
    todayDeletes: 100,
    dailyReadLimit: 50000,
    dailyWriteLimit: 20000,
    dailyDeleteLimit: 20000,
    readsPerMin: 20,
    healthStatus: 'online',
  });
  assert.equal(okEval.level, 'ok');

  const warnEval = adminAlarmAudio.evaluateMonitoringAlarms({
    todayReads: 34000,
    todayWrites: 2000,
    todayDeletes: 0,
    dailyReadLimit: 50000,
    dailyWriteLimit: 20000,
    dailyDeleteLimit: 20000,
    readsPerMin: 40,
    healthStatus: 'online',
  });
  assert.equal(warnEval.level, 'warning');

  const critEval = adminAlarmAudio.evaluateMonitoringAlarms({
    todayReads: 44000,
    todayWrites: 2000,
    todayDeletes: 0,
    dailyReadLimit: 50000,
    dailyWriteLimit: 20000,
    dailyDeleteLimit: 20000,
    readsPerMin: 10,
    healthStatus: 'online',
  });
  assert.equal(critEval.level, 'critical');

  const offlineEval = adminAlarmAudio.evaluateMonitoringAlarms({
    todayReads: 100,
    todayWrites: 10,
    todayDeletes: 0,
    dailyReadLimit: 50000,
    dailyWriteLimit: 20000,
    dailyDeleteLimit: 20000,
    readsPerMin: 0,
    healthStatus: 'offline',
  });
  assert.equal(offlineEval.level, 'critical');
});

await runTest('11.4 Cota crítica P0: loop infinito em App.tsx removido e regras otimizadas antes de isAdmin()', () => {
  const appSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/App.tsx'), 'utf8');
  assert.ok(!appSrc.includes('willBeInExam ||'), 'Condição || willBeInExam não pode existir (causava loop infinito de leituras)');
  assert.ok(appSrc.includes('handleLoadPresetRef'), 'subscribeToClass deve usar handleLoadPresetRef sem reiniciar efeito');

  const monitorSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/StudentMonitorModal.tsx'),
    'utf8'
  );
  assert.ok(!monitorSrc.includes('}, [classId, studentUid, liveState]);'), 'StudentMonitorModal não deve depender de liveState para re-assinar');

  const rulesSrc = fs.readFileSync(path.join(ROOT_DIR, 'firestore.rules'), 'utf8');
  assert.ok(rulesSrc.includes('match /system_metrics_daily/{dateId}'));
  const presenceUpdateIdx = rulesSrc.indexOf('match /class_presence/{presenceId}');
  const presenceBlock = rulesSrc.slice(presenceUpdateIdx, presenceUpdateIdx + 900);
  assert.ok(
    presenceBlock.indexOf('resource.data.uid == request.auth.uid') < presenceBlock.indexOf('isAdmin()'),
    'class_presence allow update deve testar dono antes de isAdmin() para evitar leitura fantasma'
  );
});

await runTest('11.5 Política de tempo (extra_time/auto_close), saída/reabertura de prova e evidências configurados', () => {
  const appSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/App.tsx'), 'utf8');
  const teacherSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'),
    'utf8'
  );
  const realtimeSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/services/classroomRealtimeService.ts'),
    'utf8'
  );
  assert.ok(appSrc.includes('exitExamModeToNormal'));
  assert.ok(appSrc.includes('captureExamEvidenceScreenshot'));
  assert.ok(appSrc.includes("examStudentStatus === 'reopened'"));
  assert.ok(teacherSrc.includes('ExamLiveProgressPanel'));
  assert.ok(teacherSrc.includes('activeExamTimeoutPolicy'));
  assert.ok(teacherSrc.includes('clipboardContent'));
  assert.ok(teacherSrc.includes('screenshotDataUrl'));
  assert.ok(realtimeSrc.includes('reopenExamForStudent'));
});

await runTest('11.6 AdminMonitoringView (mobile-first, gráficos 24h e 15 dias) e ajuda OAuth Google SENAI presentes', () => {
  const adminPanelSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/AdminPanelView.tsx'),
    'utf8'
  );
  const adminMonSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/AdminMonitoringView.tsx'),
    'utf8'
  );
  const authModalSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/AuthModal.tsx'),
    'utf8'
  );
  assert.ok(adminPanelSrc.includes('AdminMonitoringView'));
  assert.ok(adminMonSrc.includes('Consumo Diário por Hora'));
  assert.ok(adminMonSrc.includes('Consumo dos Últimos 15 Dias'));
  assert.ok(adminMonSrc.includes('playAdminAlarmTone'));
  assert.ok(adminMonSrc.includes('Spark'));
  assert.ok(authModalSrc.includes('Acesso bloqueado'));
});

await runTest('12.1 examBackupSeal gera nome <turma>_<avaliacao>_<aluno>.sql, criptografa AES-GCM e detecta adulteração', async () => {
  const sealed = await examBackupSeal.sealExamSqlBackup({
    uid: 'uid-aluno-123',
    studentName: 'Maria Silva',
    studentEmail: 'maria@sp.senai.br',
    classId: 'cls-1',
    className: '2 TDS Noite',
    examSessionId: 'exam-01',
    examLabel: 'Prova P1',
    sqlContent: 'SELECT id, nome FROM alunos;\nSELECT COUNT(*) FROM turmas;',
  });

  assert.equal(sealed.fileName, '2_TDS_Noite_Prova_P1_Maria_Silva.sql');
  assert.ok(sealed.sealedSql.includes('[SQLEDITOR-SEAL-V1]'));
  assert.ok(sealed.sealedSql.includes('SELECT id, nome FROM alunos;'));

  const validRes = await examBackupSeal.verifyExamSqlBackup(sealed.sealedSql);
  assert.equal(validRes.status, 'valid');
  assert.equal(validRes.contentIntact, true);
  assert.equal(validRes.payload?.uid, 'uid-aluno-123');
  assert.equal(validRes.payload?.email, 'maria@sp.senai.br');

  // Adulteração de 1 caractere no SQL após exportar
  const tamperedSql = sealed.sealedSql.replace('SELECT id, nome', 'SELECT id, nota');
  const tamperedRes = await examBackupSeal.verifyExamSqlBackup(tamperedSql);
  assert.equal(tamperedRes.status, 'tampered');
  assert.equal(tamperedRes.contentIntact, false);
  assert.equal(tamperedRes.payload?.uid, 'uid-aluno-123');

  // Selo corrompido
  const corruptedRes = await examBackupSeal.verifyExamSqlBackup(
    sealed.sealedSql.replace('[SQLEDITOR-SEAL-V1] ', '[SQLEDITOR-SEAL-V1] xxx.')
  );
  assert.equal(corruptedRes.status, 'invalid_seal');

  // Arquivo comum sem selo
  const plainRes = await examBackupSeal.verifyExamSqlBackup('SELECT 1;');
  assert.equal(plainRes.status, 'no_seal');
});

await runTest('12.2 Ajuste ao vivo de tempo/prazo sem reload e botão Salvar/Exportar Backup (.sql)', () => {
  const classSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/services/classService.ts'),
    'utf8'
  );
  const appSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/App.tsx'), 'utf8');
  const editorSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/EditorWorkspace.tsx'),
    'utf8'
  );
  const teacherSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'),
    'utf8'
  );

  assert.ok(classSrc.includes('updateActiveExamRuntimeSettings'));
  assert.ok(appSrc.includes('handleExportExamBackup'));
  assert.ok(!appSrc.includes("const snapshotKey = `${classData.updatedAt || ''}|"));
  assert.ok(editorSrc.includes('Salvar / Exportar Backup (.sql)'));
  assert.ok(teacherSrc.includes('Ajustar Tempo / Prazo'));
  assert.ok(teacherSrc.includes('verifyExamSqlBackup'));
});

await runTest('13.1 Simulador Firebase calcula custos Blaze nam5, picos reais e recomendação de plano', async () => {
  const withinSpark = firebaseCostSimulator.calculateBlazeDayCost(45_000, 18_000, 500, 5.8);
  assert.equal(withinSpark.exceedsSpark, false);
  assert.equal(withinSpark.totalUsd, 0);
  assert.equal(withinSpark.totalBrl, 0);

  // +100k leituras ($0.06) + 50k gravações ($0.09) = $0.15 USD
  const aboveSpark = firebaseCostSimulator.calculateBlazeDayCost(150_000, 70_000, 20_000, 5.8);
  assert.equal(aboveSpark.exceedsSpark, true);
  assert.ok(Math.abs(aboveSpark.totalUsd - 0.15) < 1e-6);
  assert.ok(Math.abs(aboveSpark.totalBrl - 0.87) < 1e-6);

  const realProj = firebaseCostSimulator.estimateRealUsageProjection(
    {
      dateKey: '2026-12-02',
      reads: 42_000,
      writes: 13_000,
      deletes: 120,
      hours: {
        '09': { reads: 12_000, writes: 4_000, deletes: 20 },
        '14': { reads: 30_000, writes: 9_000, deletes: 100 },
      },
      updatedAt: '2026-12-02T15:00:00Z',
    },
    [
      {
        dateKey: '2026-12-01',
        reads: 90_000,
        writes: 30_000,
        deletes: 200,
        hours: {},
        updatedAt: '2026-12-01T22:00:00Z',
      },
      {
        dateKey: '2026-12-02',
        reads: 42_000,
        writes: 13_000,
        deletes: 120,
        hours: {},
        updatedAt: '2026-12-02T15:00:00Z',
      },
    ],
    5.8
  );
  assert.equal(realProj.peakHourKey, '14h');
  assert.equal(realProj.peakHourReads, 30_000);
  assert.equal(realProj.peakReadsPerMin, 500);
  assert.ok(realProj.projectedMonthlyUsd > 0);
  assert.equal(realProj.recommendedPlan, 'upgrade_blaze');

  const lightSim = firebaseCostSimulator.simulateFirebaseScenario({
    ...firebaseCostSimulator.SIMULATOR_PRESETS.normal_day.input,
    studentsPerClass: 25,
    classesInLessonPerDay: 2,
  });
  const normalSim = firebaseCostSimulator.simulateFirebaseScenario(
    firebaseCostSimulator.SIMULATOR_PRESETS.normal_day.input
  );
  const watchSim = firebaseCostSimulator.simulateFirebaseScenario({
    ...firebaseCostSimulator.SIMULATOR_PRESETS.normal_day.input,
    classesInLessonPerDay: 5,
  });
  const peakSim = firebaseCostSimulator.simulateFirebaseScenario(
    firebaseCostSimulator.SIMULATOR_PRESETS.peak_simultaneous.input
  );
  assert.equal(lightSim.recommendation, 'spark_ok');
  assert.equal(normalSim.recommendation, 'spark_ok');
  assert.ok(normalSim.dailyPeak.maxSparkPct < 75);
  assert.equal(watchSim.recommendation, 'spark_watch');
  assert.ok(peakSim.peakHour.readsPerMin > normalSim.peakHour.readsPerMin);
  assert.equal(peakSim.recommendation, 'upgrade_blaze');
});

await runTest('13.2 AdminMonitoringView integra o simulador de consumo, horários de pico e Spark vs Blaze', async () => {
  const monitoringSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/AdminMonitoringView.tsx'),
    'utf8'
  );
  const simulatorSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/AdminFirebaseCostSimulator.tsx'),
    'utf8'
  );
  assert.ok(monitoringSrc.includes('AdminFirebaseCostSimulator'));
  assert.ok(simulatorSrc.includes('estimateRealUsageProjection'));
  assert.ok(simulatorSrc.includes('Horário de Pico Simultâneo'));
  assert.ok(simulatorSrc.includes('Comparativo de Custo: Spark vs Blaze'));
});

await runTest('13.3 Tabela de alunos organiza ações em linha única uniforme (h-8) com divisor e ícones em todos os botões', async () => {
  const teacherSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'),
    'utf8'
  );
  assert.ok(teacherSrc.includes('Matrícula / Entrada'));
  assert.ok(
    teacherSrc.includes('studentRowBtnBase') &&
      teacherSrc.includes('h-8 px-2.5 rounded-lg border text-[11px] font-bold leading-none whitespace-nowrap inline-flex items-center justify-center gap-1.5')
  );
  assert.ok(teacherSrc.includes('inline-flex items-center justify-end gap-1.5 flex-nowrap'));
  assert.ok(teacherSrc.includes('person_remove') && teacherSrc.includes('<span>Remover</span>'));
  assert.ok(teacherSrc.includes('close') && teacherSrc.includes('<span>Recusar</span>'));

  const membersStart = teacherSrc.indexOf('1. ABA DE MATRICULADOS');
  const membersEnd = teacherSrc.indexOf('2. ABA DE SOLICITAÇÕES PENDENTES');
  assert.ok(membersStart > 0 && membersEnd > membersStart);
  const membersSection = teacherSrc.slice(membersStart, membersEnd);
  assert.ok(!membersSection.includes('py-0.2'), 'Não deve haver classe inválida py-0.2 na tabela de alunos');
});

await runTest('13.4 ExamResultsAnalyticsModal impede quebra de linha em Nota Total, Situação, Ação e PDF', async () => {
  const analyticsModalSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamResultsAnalyticsModal.tsx'),
    'utf8'
  );
  assert.ok(analyticsModalSrc.includes('whitespace-nowrap min-w-[108px]'));
  assert.ok(analyticsModalSrc.includes('inline-flex items-center justify-center whitespace-nowrap shrink-0 tabular-nums'));
  assert.ok(analyticsModalSrc.includes('<th className="px-3 py-3 text-center whitespace-nowrap">Situação</th>'));
  assert.ok(analyticsModalSrc.includes('<th className="px-3 py-3 text-right whitespace-nowrap">Ação</th>'));
  assert.ok(analyticsModalSrc.includes('text-align:center;white-space:nowrap;'));
});

await runTest('13.5 computeExamAnalytics agrupa scoreBuckets nas faixas 0–29, 30–49, 50–69 e 70–100', () => {
  const grades = [0, 29.5, 30, 49.9, 50, 69.9, 70, 100];
  const members = grades.map((_, idx) => ({
    id: `m${idx}`,
    classId: 'c1',
    classCode: 'ABC123',
    className: 'Turma A',
    studentUid: `u${idx}`,
    studentName: `Aluno ${idx}`,
    studentEmail: `aluno${idx}@senai.br`,
    status: 'approved',
    requestedAt: '2026-12-01T10:00:00Z',
  }));
  const studentGroups = grades.map((grade, idx) => ({
    studentUid: `u${idx}`,
    studentName: `Aluno ${idx}`,
    studentEmail: `aluno${idx}@senai.br`,
    extras: [],
    latest: {
      id: `s${idx}`,
      title: 'Prova',
      content: 'SELECT 1;',
      authorUid: `u${idx}`,
      authorName: `Aluno ${idx}`,
      authorEmail: `aluno${idx}@senai.br`,
      authorRole: 'aluno',
      category: 'exam_submission',
      classIds: ['c1'],
      grade,
      gradePublished: true,
      createdAt: '2026-12-02T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
    },
  }));
  const analytics = examAnalytics.computeExamAnalytics(
    {
      id: 'sess-buckets',
      label: 'Avaliação Faixas',
      status: 'ended',
      startedAt: '2026-12-02T09:00:00Z',
      maxScore: 100,
      submissions: studentGroups.map((g) => g.latest),
      studentGroups,
    },
    members
  );
  assert.deepEqual(
    analytics.classSummary.scoreBuckets.map((b) => [b.label, b.count]),
    [
      ['0 – 29', 2],
      ['30 – 49', 2],
      ['50 – 69', 2],
      ['70 – 100', 2],
    ]
  );
});

await runTest('13.6 Contraste modo claro na tabela de resultados (WCAG AAA em index.css + pílulas por questão e fundo limpo)', async () => {
  const cssSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/index.css'), 'utf8');
  const analyticsModalSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamResultsAnalyticsModal.tsx'),
    'utf8'
  );
  assert.ok(cssSrc.includes('#78350F') && cssSrc.includes('#065F46') && cssSrc.includes('#9F1239'));
  assert.ok(analyticsModalSrc.includes('bg-[var(--bg-secondary)]'));
  assert.ok(analyticsModalSrc.includes('even:bg-[var(--bg-primary)]/45'));
  assert.ok(analyticsModalSrc.includes('min-w-[44px] px-1.5 py-0.5 rounded-md font-mono font-bold tabular-nums border'));
});

await runTest('14.1 Auto-correção suporta níveis Leve, Normal e Rigoroso, identificação de individual e resumo de critério', () => {
  const setupSql = [
    'CREATE TABLE alunos (id INT, nome VARCHAR(60), curso VARCHAR(40)); INSERT INTO alunos VALUES (1, "Ana", "SQL"), (2, "Bruno", "Java");',
  ];
  const answerKeySql = 'SELECT nome FROM alunos WHERE curso = "SQL";';

  // Acerto exato = 100 em todos os níveis
  for (const strictness of ['lenient', 'normal', 'strict']) {
    const exactRes = autoGrader.autoGradeStudentSubmission({
      studentSql: 'SELECT nome FROM alunos WHERE curso = "SQL";',
      answerKeySql,
      setupDatabaseScripts: setupSql,
      strictness,
      gradingOrigin: 'batch',
    });
    assert.equal(exactRes.score, 100);
    assert.equal(exactRes.strictness, strictness);
    assert.equal(exactRes.gradingOrigin, 'batch');
  }

  // Erro de sintaxe com estrutura SQL desenvolvida: Leve > Normal > Rigoroso (e Rigoroso <= 35)
  const brokenButStructuredSql = 'SELECT nome FROM alunos WHER curso = "SQL";';
  const lenientRes = autoGrader.autoGradeStudentSubmission({
    studentSql: brokenButStructuredSql,
    answerKeySql,
    setupDatabaseScripts: setupSql,
    strictness: 'lenient',
  });
  const normalRes = autoGrader.autoGradeStudentSubmission({
    studentSql: brokenButStructuredSql,
    answerKeySql,
    setupDatabaseScripts: setupSql,
    strictness: 'normal',
  });
  const strictRes = autoGrader.autoGradeStudentSubmission({
    studentSql: brokenButStructuredSql,
    answerKeySql,
    setupDatabaseScripts: setupSql,
    strictness: 'strict',
  });
  assert.ok(
    lenientRes.score > normalRes.score && normalRes.score >= strictRes.score,
    `Esperado Leve (${lenientRes.score}) > Normal (${normalRes.score}) >= Rigoroso (${strictRes.score})`
  );
  assert.ok(strictRes.score <= 35, `Rigoroso com erro de sintaxe deve respeitar teto <= 35 (recebido ${strictRes.score})`);

  // Identificação de correção individual vs lote + resumo do critério
  assert.equal(
    autoGrader.isIndividualGradedSubmission({
      grade: 80,
      autoGradeDetails: { totalQueries: 1, passedQueries: 1, score: 80, strictness: 'normal', gradingOrigin: 'batch', items: [] },
    }),
    false
  );
  assert.equal(
    autoGrader.isIndividualGradedSubmission({
      grade: 85,
      autoGradeDetails: { totalQueries: 1, passedQueries: 1, score: 85, strictness: 'strict', gradingOrigin: 'individual', items: [] },
    }),
    true
  );
  assert.equal(
    autoGrader.isIndividualGradedSubmission({
      grade: 90,
      teacherFeedback: 'Ajuste manual do professor',
    }),
    true
  );

  const summaryLenient = autoGrader.summarizeExamGradingStrictness([
    { grade: 75, autoGradeDetails: { totalQueries: 1, passedQueries: 0, score: 75, strictness: 'lenient', items: [] } },
  ]);
  const summaryMixed = autoGrader.summarizeExamGradingStrictness([
    { grade: 75, autoGradeDetails: { totalQueries: 1, passedQueries: 0, score: 75, strictness: 'lenient', items: [] } },
    { grade: 50, autoGradeDetails: { totalQueries: 1, passedQueries: 0, score: 50, strictness: 'strict', items: [] } },
  ]);
  assert.equal(summaryLenient?.label, 'Critério: Leve');
  assert.equal(summaryMixed?.label, 'Critério: Misto');
});

await runTest('14.2 UI mantém Corrigir Todas Novamente, escopo individuais, 3 níveis e shape do critério', () => {
  const teacherSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'),
    'utf8'
  );
  const gradingModalSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamGradingModal.tsx'),
    'utf8'
  );
  assert.ok(teacherSrc.includes('Corrigir Todas Novamente'));
  assert.ok(teacherSrc.includes('regrade_keep_individual') && teacherSrc.includes('regrade_all'));
  assert.ok(teacherSrc.includes('gradingCriterionSummary'));
  assert.ok(teacherSrc.includes('AUTO_GRADE_STRICTNESS_META'));
  assert.ok(gradingModalSrc.includes('AUTO_GRADE_STRICTNESS_META') && gradingModalSrc.includes('selectedStrictness'));
});

await runTest('15.1 Cloud Function oficial consulta Cloud Monitoring v3, Cloud Billing e protege rota admin', () => {
  const fnSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'backend/functions/index.js'),
    'utf8'
  );
  const fnPkg = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'backend/functions/package.json'), 'utf8')
  );
  const firebaseCfg = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'firebase.json'), 'utf8')
  );
  assert.equal(fnPkg.engines?.node, '22');
  assert.ok(Array.isArray(firebaseCfg.functions) && firebaseCfg.functions[0]?.source === 'backend/functions');
  assert.ok(fnSrc.includes('verifyIdToken'));
  assert.ok(fnSrc.includes('firestore.googleapis.com/document/read_count'));
  assert.ok(fnSrc.includes('firestore.googleapis.com/document/write_count'));
  assert.ok(fnSrc.includes('firestore.googleapis.com/document/delete_count'));
  assert.ok(fnSrc.includes('cloudbilling.googleapis.com/v1/projects/'));
  assert.ok(fnSrc.includes('America/Sao_Paulo'));
});

await runTest('15.2 Painel Admin aplica alto contraste, plano real Blaze, Cloud Monitoring e gráficos 3 modos', () => {
  const adminPanelSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/AdminPanelView.tsx'),
    'utf8'
  );
  const adminMonSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/AdminMonitoringView.tsx'),
    'utf8'
  );
  const telemetrySrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/services/firestoreTelemetryService.ts'),
    'utf8'
  );
  const cssSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/index.css'),
    'utf8'
  );
  assert.ok(adminPanelSrc.includes('teacher-theme-scope'));
  assert.ok(cssSrc.includes('.admin-banner-ok') && cssSrc.includes('.admin-banner-critical'));
  assert.ok(telemetrySrc.includes('metricsEndpointUrl') && telemetrySrc.includes('Blaze (Pay-as-you-go)'));
  assert.ok(telemetrySrc.includes("metricsSource = 'cloud_monitoring'"));
  assert.ok(adminMonSrc.includes('InteractiveMetricsChart') && adminMonSrc.includes('Google Cloud Monitoring'));
  assert.ok(adminMonSrc.includes("displayMode === 'table'") && adminMonSrc.includes("displayMode === 'bars'") && adminMonSrc.includes("displayMode === 'line'"));
});

await runTest('15.3 Painel de turmas ampliado (max-w-[1780px]) e tabela de entregas compacta sem corte em Editar Correção', () => {
  const teacherSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'),
    'utf8'
  );
  assert.ok(teacherSrc.includes('max-w-[1780px]'));
  assert.ok(teacherSrc.includes('lg:grid-cols-[260px_minmax(0,1fr)]'));
  assert.ok(teacherSrc.includes('Entrega / Data'));
  assert.ok(
    teacherSrc.includes('Editar Correção') &&
      teacherSrc.includes('Excluir Correção') &&
      teacherSrc.includes('Excluir Entrega')
  );
});

await runTest('16.1 examPromptExtractor extrai enunciados em múltiplos formatos e agrupa última entrega por avaliação', () => {
  const sampleExamSql = `-- [SQLEDITOR-SEAL-V1] selo-criptografado
-- Nome: Aluno Teste
-- Turma: I1DEV-B

-- Questão 1: Liste os procedimentos entre 150 e 500 ordenados por preço.
SELECT nome_procedimento, preco FROM tb_procedimentos;

-- 2) Liste pacientes fora de Ourinhos com telefone formatado.
-- Atenção ao ORDER BY final.
SELECT nome_paciente FROM tb_pacientes;

/*
 * Questão #3: Conte o total de consultas por especialidade.
 */
SELECT COUNT(*) FROM tb_consultas;

-- Calcule a média dos exames realizados no mês.
SELECT AVG(valor) FROM tb_exames;
`;

  const parsed = examPromptExtractor.parseQuestionPromptsFromSql(sampleExamSql, 4);
  assert.equal(parsed.length, 4);
  assert.ok(parsed[0].includes('Liste os procedimentos entre 150 e 500'));
  assert.ok(parsed[1].includes('Liste pacientes fora de Ourinhos') && parsed[1].includes('ORDER BY final'));
  assert.ok(parsed[2].includes('Conte o total de consultas'));
  assert.ok(parsed[3].includes('Calcule a média dos exames'));
  assert.ok(!parsed.some((p) => p.includes('SQLEDITOR-SEAL') || p.includes('Nome: Aluno')));

  const cascaded = examPromptExtractor.extractExamQuestionPrompts({
    totalQuestions: 3,
    savedPrompts: ['', 'Enunciado já salvo #2', ''],
    examTemplateSql: sampleExamSql,
    studentSql: '-- Questão 3: Fallback do aluno',
  });
  assert.ok(cascaded[0].includes('Liste os procedimentos'));
  assert.equal(cascaded[1], 'Enunciado já salvo #2');
  assert.ok(cascaded[2].includes('Conte o total de consultas'));

  const grouped = examPromptExtractor.groupLatestStudentSubmissions([
    {
      id: 'sub-old',
      title: 'Prova P1',
      examSessionId: 'sess-1',
      submittedAt: '2026-12-02T10:00:00Z',
      createdAt: '2026-12-02T10:00:00Z',
    },
    {
      id: 'sub-new',
      title: 'Prova P1',
      examSessionId: 'sess-1',
      submittedAt: '2026-12-02T11:00:00Z',
      createdAt: '2026-12-02T11:00:00Z',
    },
    {
      id: 'sub-tmp',
      title: 'Backup Temp',
      examSessionId: 'sess-1',
      isTemporary: true,
      submittedAt: '2026-12-02T12:00:00Z',
      createdAt: '2026-12-02T12:00:00Z',
    },
  ]);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].id, 'sub-new');
});

await runTest('16.2 Perfil do aluno possui aba Minhas Avaliações e StudentExamReviewModal somente leitura com enunciado', () => {
  const profileSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/UserProfileView.tsx'),
    'utf8'
  );
  const reviewSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/StudentExamReviewModal.tsx'),
    'utf8'
  );
  const myClassSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/MyClassView.tsx'),
    'utf8'
  );

  assert.ok(profileSrc.includes('Minhas Avaliações'));
  assert.ok(profileSrc.includes('StudentExamReviewModal'));
  assert.ok(profileSrc.includes('Em correção / Aguardando publicação'));
  assert.ok(reviewSrc.includes('Enunciado da Questão'));
  assert.ok(reviewSrc.includes('SQL do Aluno (sem comentários)'));
  assert.ok(reviewSrc.includes('Gabarito Oficial (sem comentários)'));
  assert.ok(reviewSrc.includes('Visualização somente leitura'));
  assert.ok(!reviewSrc.includes('<input'), 'Modal do aluno não pode conter inputs editáveis de nota');
  assert.ok(myClassSrc.includes('StudentExamReviewModal') && myClassSrc.includes('Ver Correção Completa'));
});

await runTest('17.1 firestoreCache fornece cache TTL, deduplicação in-flight e multiplexação de listeners com carência', async () => {
  const cache = firestoreCache.createTtlCache(60);
  let fetchCount = 0;
  const fetcher = async () => {
    fetchCount += 1;
    await new Promise((r) => setTimeout(r, 10));
    return [`item-${fetchCount}`];
  };

  // Chamadas concorrentes devem compartilhar a mesma Promise (1 execução apenas)
  const [resA, resB] = await Promise.all([
    cache.getOrFetch('class_A::materials', fetcher),
    cache.getOrFetch('class_A::materials', fetcher),
  ]);
  assert.equal(fetchCount, 1);
  assert.deepEqual(resA, ['item-1']);
  assert.deepEqual(resB, ['item-1']);

  // Leitura dentro do TTL retorna do cache sem chamar fetcher
  const resCached = await cache.getOrFetch('class_A::materials', fetcher);
  assert.equal(fetchCount, 1);
  assert.deepEqual(resCached, ['item-1']);

  // Expiração após TTL curto
  const shortCache = firestoreCache.createTtlCache(25);
  let shortCount = 0;
  await shortCache.getOrFetch('k', async () => ++shortCount);
  assert.equal(shortCount, 1);
  await new Promise((r) => setTimeout(r, 40));
  await shortCache.getOrFetch('k', async () => ++shortCount);
  assert.equal(shortCount, 2);

  // Invalidação por prefixo
  cache.set('class_B::exam', ['b1']);
  cache.invalidatePrefix('class_A::');
  assert.equal(cache.get('class_A::materials'), undefined);
  assert.deepEqual(cache.get('class_B::exam'), ['b1']);

  // SubscriptionHub: 3 ouvintes compartilham 1 upstream e toleram carência antes de desligar
  const hub = firestoreCache.createSubscriptionHub(45);
  let upstreamStarts = 0;
  let upstreamDisposals = 0;
  let emitFn = null;
  const startUpstream = (emit) => {
    upstreamStarts += 1;
    emitFn = emit;
    return () => {
      upstreamDisposals += 1;
    };
  };

  const received1 = [];
  const received2 = [];
  const received3 = [];
  const unsub1 = hub.subscribe('turma-1', startUpstream, (v) => received1.push(v));
  const unsub2 = hub.subscribe('turma-1', startUpstream, (v) => received2.push(v));
  assert.equal(upstreamStarts, 1);
  assert.equal(hub.getActiveCount(), 1);

  emitFn('snap-1');
  assert.deepEqual(received1, ['snap-1']);
  assert.deepEqual(received2, ['snap-1']);

  // 3º inscrito tardio recebe imediatamente o último snapshot sem novo listener
  const unsub3 = hub.subscribe('turma-1', startUpstream, (v) => received3.push(v));
  assert.equal(upstreamStarts, 1);
  assert.deepEqual(received3, ['snap-1']);

  // Desinscreve tudo e reinscreve dentro da janela de carência -> não recria upstream
  unsub1();
  unsub2();
  unsub3();
  assert.equal(upstreamDisposals, 0);
  const received4 = [];
  const unsub4 = hub.subscribe('turma-1', startUpstream, (v) => received4.push(v));
  assert.equal(upstreamStarts, 1);
  assert.deepEqual(received4, ['snap-1']);

  // Após encerrar e aguardar a carência, upstream é descartado
  unsub4();
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(upstreamDisposals, 1);
  assert.equal(hub.getActiveCount(), 0);
});

await runTest('17.2 Otimizações de consumo Firebase (índices, IndexedDB, filtro de entregas, lazy listeners e curto-circuito)', () => {
  const indexesJson = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'firestore.indexes.json'), 'utf8')
  );
  const firebaseCfg = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'firebase.json'), 'utf8')
  );
  const firebaseSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/services/firebase.ts'),
    'utf8'
  );
  const scriptServiceSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/services/scriptService.ts'),
    'utf8'
  );
  const telemetrySrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/services/firestoreTelemetryService.ts'),
    'utf8'
  );
  const teacherSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'),
    'utf8'
  );
  const appSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/App.tsx'),
    'utf8'
  );
  const authCtxSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/context/AuthContext.tsx'),
    'utf8'
  );
  const rulesSrc = fs.readFileSync(path.join(ROOT_DIR, 'firestore.rules'), 'utf8');

  const collectionsIndexed = new Set((indexesJson.indexes || []).map((i) => i.collectionGroup));
  assert.ok(
    collectionsIndexed.has('savedScripts') &&
      collectionsIndexed.has('class_messages') &&
      collectionsIndexed.has('exam_alerts') &&
      collectionsIndexed.has('exam_logs')
  );
  assert.equal(firebaseCfg.firestore?.indexes, 'firestore.indexes.json');

  assert.ok(
    firebaseSrc.includes('persistentLocalCache') &&
      firebaseSrc.includes('persistentMultipleTabManager')
  );
  assert.ok(
    scriptServiceSrc.includes('CLASS_MATERIAL_CATEGORIES') &&
      scriptServiceSrc.includes("where('category', '==', 'exam_submission')") &&
      scriptServiceSrc.includes('failed-precondition') &&
      scriptServiceSrc.includes('invalidateScriptCaches')
  );
  assert.ok(
    telemetrySrc.includes('CLIENT_TELEMETRY_FIRESTORE_FLUSH_ENABLED = false') &&
      telemetrySrc.includes('getCountFromServer')
  );
  assert.ok(
    teacherSrc.includes('!isExamLogsModalOpen && !analyticsSessionId') &&
      teacherSrc.includes("activeResourcePanel === 'alerts'")
  );
  assert.ok(
    appSrc.includes('sentOfflineUnloadRef') &&
      appSrc.includes('document.hidden && !isExamModeActiveRef.current') &&
      appSrc.includes('shouldListenLiveState')
  );
  const authBootEffect = authCtxSrc.slice(authCtxSrc.indexOf('useEffect(() =>'));
  assert.ok(
    authBootEffect.includes('onSnapshot(') &&
      authBootEffect.indexOf('onSnapshot(') < authBootEffect.indexOf('await syncUserProfile(')
  );

  const usersSection = rulesSrc.slice(
    rulesSrc.indexOf('match /users/{userId}'),
    rulesSrc.indexOf('match /classes/{classId}')
  );
  assert.ok(
    usersSection.indexOf('isOwner(userId)') < usersSection.indexOf('isDocAdmin()')
  );

  const classesSection = rulesSrc.slice(
    rulesSrc.indexOf('match /classes/{classId}'),
    rulesSrc.indexOf('match /class_members/{memberId}')
  );
  const classesUpdateBlock = classesSection.slice(classesSection.indexOf('allow update:'));
  assert.ok(
    classesUpdateBlock.indexOf('resource.data.teacherId == request.auth.uid') <
      classesUpdateBlock.indexOf('isAdmin()')
  );
});

// ---------------------------------------------------------------------------
// 18. Visualizador Original/Cortes, Detector de Plágio Dual e Ranking Individual
// ---------------------------------------------------------------------------
await runTest('18.1 selectRelevantSetupScripts isola BD da prova e SubmissionOriginalViewerModal usa z-[100000] e classExams', () => {
  const dbEstetica = 'CREATE DATABASE db_estetica;\nUSE db_estetica;\nCREATE TABLE t1 (id INT);';
  const dbRh = 'CREATE DATABASE db_rh;\nUSE db_rh;\nCREATE TABLE rh (id INT);';
  const dbEcom = 'CREATE DATABASE db_ecommerce;\nUSE db_ecommerce;\nCREATE TABLE ped (id INT);';

  const selected = autoGrader.selectRelevantSetupScripts(
    [dbRh, dbEstetica, dbEstetica, dbEcom],
    ['USE db_estetica;\nSELECT * FROM t1;']
  );
  assert.equal(selected.length, 1);
  assert.ok(selected[0].includes('db_estetica'));

  const viewerSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/SubmissionOriginalViewerModal.tsx'),
    'utf8'
  );
  assert.ok(viewerSrc.includes('z-[100000]'));
  assert.ok(viewerSrc.includes('teacher-theme-scope'));
  assert.ok(viewerSrc.includes('classExams'));
  assert.ok(viewerSrc.includes('classDatabaseScripts'));
  assert.ok(viewerSrc.includes('Aplicar Cortes & Recorrigir'));
});

await runTest('18.2 examPlagiarismDetector compara Arquivo Completo vs Somente Respostas SQL e gera diff linha a linha', () => {
  const templateHeader = `-- === ABA: prova ===\nUSE db_estetica;\n-- 1. Listar clientes\n\n\n-- 2. Contar pedidos\n`;
  const sqlA = `${templateHeader}SELECT nome FROM clientes ORDER BY nome;\n\nSELECT COUNT(*) FROM pedidos;`;
  // B copiou o arquivo completo quase idêntico de A
  const sqlB = `${templateHeader}SELECT nome FROM clientes ORDER BY nome;\n\nSELECT COUNT(*) FROM pedidos;`;
  // C mudou comentários e quebras de linha, mas escreveu respostas idênticas às de A e B
  const sqlC = `-- Meu arquivo modificado\nSELECT nome FROM clientes ORDER BY nome;\nSELECT COUNT(*) FROM pedidos;`;
  // D deixou prova praticamente em branco (sem respostas)
  const sqlD = templateHeader;

  const examProc = {
    id: 'sess_plag_1',
    label: 'Prova Teste Plágio',
    status: 'ended',
    startedAt: '2026-12-03T10:00:00Z',
    maxScore: 100,
    submissions: [],
    studentGroups: [
      { studentUid: 'uA', studentName: 'Alice', studentEmail: 'a@senai.br', latest: { id: 'sA', content: sqlA }, extras: [] },
      { studentUid: 'uB', studentName: 'Bruno', studentEmail: 'b@senai.br', latest: { id: 'sB', content: sqlB }, extras: [] },
      { studentUid: 'uC', studentName: 'Carla', studentEmail: 'c@senai.br', latest: { id: 'sC', content: sqlC }, extras: [] },
      { studentUid: 'uD', studentName: 'Diego', studentEmail: 'd@senai.br', latest: { id: 'sD', content: sqlD }, extras: [] },
    ],
  };

  const report = plagiarismDetector.analyzeExamPlagiarism(examProc, templateHeader);
  assert.equal(report.analyzedStudentsCount, 4);

  const rowA = report.rows.find((r) => r.studentUid === 'uA');
  const rowC = report.rows.find((r) => r.studentUid === 'uC');
  const rowD = report.rows.find((r) => r.studentUid === 'uD');

  // Alice e Bruno são idênticos no arquivo e nas respostas (excluindo enunciados)
  assert.ok((rowA?.fullFileBestMatch?.fullFileSimilarity ?? 0) >= 85);
  assert.equal(rowA?.answersOnlyBestMatch?.answersOnlySimilarity, 100);
  assert.deepEqual(rowA?.answersOnlyBestMatch?.exactMatchedQuestions, [1, 2]);

  // Carla alterou linhas/comentários (origem diferente), mas manteve respostas idênticas (100%)
  assert.equal(rowC?.answersOnlyBestMatch?.answersOnlySimilarity, 100);
  assert.ok((rowC?.fullFileBestMatch?.fullFileSimilarity ?? 100) < 90);

  // Diego não escreveu respostas SQL -> hasAnswers=false e 0% em ambos os modos
  assert.equal(rowD?.hasAnswers, false);
  assert.equal(rowD?.answersOnlyBestMatch?.answersOnlySimilarity, 0);
  assert.equal(rowD?.fullFileBestMatch?.fullFileSimilarity, 0);

  const diffAC = plagiarismDetector.computePairwisePlagiarismDiff(sqlA, sqlC, {
    examTemplateSql: templateHeader,
  });
  assert.equal(diffAC.answersOnlySimilarity, 100);
  assert.equal(diffAC.exactMatchCount, 2);
  assert.ok(diffAC.annotatedFullLinesA.some((l) => l.kind === 'prompt' && l.matchType === 'prompt_ignored'));

  const peersForA = plagiarismDetector.rankAllPeersForStudent(examProc, 'uA', templateHeader);
  assert.equal(peersForA.length, 3);
  assert.equal(peersForA[0].targetUid, 'uB');
});

await runTest('18.3 sortStudentResultRows ordena Alfabética vs Ranking e telas integram Ranking + Verificar Plágios', () => {
  const mkRow = (uid, name, score, delivered = true, graded = true) => ({
    studentUid: uid,
    studentName: name,
    studentEmail: `${uid}@senai.br`,
    delivered,
    graded,
    gradePublished: graded,
    totalScore: graded ? score : null,
    submittedAt: delivered ? '2026-12-03T10:00:00Z' : null,
    submissionId: delivered ? `sub_${uid}` : null,
    submissionVersion: delivered ? 1 : 0,
    submission: null,
    questionScores: [],
  });

  const mixed = [
    mkRow('1', 'Carlos', 60),
    mkRow('2', 'Ana', 95),
    mkRow('3', 'Diego', null, false, false),
    mkRow('4', 'Bruno', 95),
    mkRow('5', 'Eduardo', null, true, false),
  ];

  const alpha = examAnalytics.sortStudentResultRows(mixed, 'alpha');
  assert.deepEqual(alpha.map((r) => r.studentName), ['Ana', 'Bruno', 'Carlos', 'Diego', 'Eduardo']);

  const ranking = examAnalytics.sortStudentResultRows(mixed, 'ranking');
  assert.deepEqual(ranking.map((r) => r.studentName), ['Ana', 'Bruno', 'Carlos', 'Eduardo', 'Diego']);

  const analyticsSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamResultsAnalyticsModal.tsx'),
    'utf8'
  );
  const teacherSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'),
    'utf8'
  );
  const plagiarismSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamPlagiarismModal.tsx'),
    'utf8'
  );
  assert.ok(analyticsSrc.includes('Ordem Alfabética (A–Z)'));
  assert.ok(analyticsSrc.includes('Ranking (Maior → Menor)'));
  assert.ok(analyticsSrc.includes('Verificar Plágios'));
  assert.ok(teacherSrc.includes('Verificar Plágios'));
  assert.ok(teacherSrc.includes('ExamPlagiarismModal'));
  assert.ok(
    plagiarismSrc.includes('Somente Conteúdo') &&
      plagiarismSrc.includes('Arquivo Completo')
  );
});

await runTest('18.5 Ranking #2 mantém alto contraste no modo claro e Comparar Plágio X × Y/Z funciona nos modais', () => {
  const cssSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/index.css'), 'utf8');
  const analyticsSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamResultsAnalyticsModal.tsx'),
    'utf8'
  );
  const plagiarismSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamPlagiarismModal.tsx'),
    'utf8'
  );
  const gradingSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamGradingModal.tsx'),
    'utf8'
  );
  const origSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/SubmissionOriginalViewerModal.tsx'),
    'utf8'
  );

  assert.ok(cssSrc.includes('.ranking-silver-badge'));
  assert.ok(analyticsSrc.includes('ranking-silver-badge'));
  assert.ok(plagiarismSrc.includes('rankAllPeersForStudent') && plagiarismSrc.includes('Aluno X:') && plagiarismSrc.includes('Comparar com Y:'));
  assert.ok(gradingSrc.includes('onOpenPlagiarismForStudent') && gradingSrc.includes('Comparar Plágio'));
  assert.ok(origSrc.includes('onOpenPlagiarismForStudent') && origSrc.includes('Comparar Plágio'));
});

await runTest('18.4 Gráfico de Rendimento Individual exibe 4 linhas pontilhadas (30, 50, 70 e Média da Sala) com legenda e rótulos', () => {
  const analyticsSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamResultsAnalyticsModal.tsx'),
    'utf8'
  );
  assert.equal(analyticsSrc.includes('Linha de Corte: 60 pts'), false);
  assert.ok(analyticsSrc.includes('30 pts (Crítico)'));
  assert.ok(analyticsSrc.includes('50 pts (Atenção)'));
  assert.ok(analyticsSrc.includes('70 pts (Bom)'));
  assert.ok(analyticsSrc.includes('Média da Sala:'));
  assert.ok(analyticsSrc.includes('analytics.classSummary.averageScore'));
  assert.ok(analyticsSrc.includes('Linhas de Referência:'));
  assert.ok(analyticsSrc.includes('border-dashed'));
});

// ---------------------------------------------------------------------------
// 19. Persistência F5, Padronização em 2 Modos e Edição de Nomes pelo Admin
// ---------------------------------------------------------------------------
await runTest('19.1 Persistência de navegação no F5 (App aguarda authLoading e restaura abas/turma/avaliação/modal)', () => {
  // Testa helper navigationPersistence com mock simples de window.sessionStorage
  const backing = new Map();
  const prevWin = globalThis.window;
  globalThis.window = {
    sessionStorage: {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => backing.set(k, String(v)),
    },
  };
  try {
    navPersistence.savePersistedNavigationState({
      activeView: 'teacher-panel',
      workspaceLayoutMode: 'split',
      teacher: {
        classId: 'cls_1',
        activeResourcePanel: 'submissions',
        selectedExamSessionId: 'exam_1',
        openModal: 'analytics',
        analyticsTab: 'charts',
        analyticsSortMode: 'ranking',
      },
    });
    const loaded = navPersistence.loadPersistedNavigationState();
    assert.equal(loaded.activeView, 'teacher-panel');
    assert.equal(loaded.workspaceLayoutMode, 'split');
    assert.equal(loaded.teacher?.classId, 'cls_1');
    assert.equal(loaded.teacher?.selectedExamSessionId, 'exam_1');
    assert.equal(loaded.teacher?.analyticsSortMode, 'ranking');
  } finally {
    globalThis.window = prevWin;
  }

  const appSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/App.tsx'), 'utf8');
  const teacherSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'), 'utf8');
  const profileSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/components/UserProfileView.tsx'), 'utf8');
  const adminSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/components/AdminPanelView.tsx'), 'utf8');
  const myClassSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/components/MyClassView.tsx'), 'utf8');

  assert.ok(appSrc.includes('loading: authLoading'));
  assert.ok(appSrc.includes('if (authLoading) return;'));
  assert.ok(appSrc.includes('loadPersistedNavigationState'));
  assert.ok(teacherSrc.includes('pendingModalRestoreRef') && teacherSrc.includes('prevSelectedClassIdRef'));
  assert.ok(profileSrc.includes('savePersistedNavigationState({ profileTab: activeProfileTab })'));
  assert.ok(adminSrc.includes('savePersistedNavigationState({ adminTab })'));
  assert.ok(myClassSrc.includes('savePersistedNavigationState({ myClassTab: activeSubTab })'));
});

await runTest('19.2 Padronizar Nomes oferece opções "Somente Aluno(a) SQLEditor" e "Todos pelo E-mail"', () => {
  assert.equal(nameFormatter.isGenericStudentName('Aluno(a) SQLEditor'), true);
  assert.equal(nameFormatter.isGenericStudentName(''), true);
  assert.equal(nameFormatter.isGenericStudentName('João Olímpio'), false);

  const classSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/services/classService.ts'), 'utf8');
  const teacherSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'), 'utf8');

  assert.ok(classSrc.includes("export type StandardizeNamesMode = 'generic_only' | 'all_from_email'"));
  assert.ok(classSrc.includes('isGenericStudentName(trimmed)'));
  assert.ok(teacherSrc.includes("handleStandardizeNames('generic_only')"));
  assert.ok(teacherSrc.includes("handleStandardizeNames('all_from_email')"));
  assert.ok(teacherSrc.includes('Todos pelo E-mail'));
});

await runTest('19.3 Administrador pode editar nome de perfis de alunos no Painel Admin e na Turma com propagação', () => {
  const authSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/services/authService.ts'), 'utf8');
  const adminSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/components/AdminPanelView.tsx'), 'utf8');
  const teacherSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'), 'utf8');

  assert.ok(authSrc.includes('export async function adminUpdateUserDisplayName'));
  assert.ok(authSrc.includes("collection(db, 'class_members')") && authSrc.includes("collection(db, 'savedScripts')"));
  assert.ok(adminSrc.includes('adminUpdateUserDisplayName') && adminSrc.includes('handleSaveEditedUserName'));
  assert.ok(teacherSrc.includes('adminUpdateUserDisplayName') && teacherSrc.includes('handleAdminSaveMemberName'));
});

// ---------------------------------------------------------------------------
// 20. Modo Correção (BD + Gabarito + Entrega Final / Imutabilidade)
// ---------------------------------------------------------------------------
await runTest('20.1 buildStudentCorrectionMenuItems filtra estritamente gradePublished === true e pega entrega final', () => {
  const deliveries = [
    {
      id: 'sub_1_v1',
      title: '[Entrega] Prova P1 - Maria',
      content: 'USE loja_db; SELECT 1;',
      authorUid: 'u1',
      authorName: 'Maria',
      authorEmail: 'maria@senai.br',
      authorRole: 'aluno',
      category: 'exam_submission',
      classIds: ['cls_1'],
      examSessionId: 'sess_p1',
      examSessionLabel: 'Avaliação P1',
      grade: 55,
      gradePublished: true,
      isLatestSubmission: false,
      submittedAt: '2026-12-01T10:00:00Z',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    },
    {
      id: 'sub_1_v2',
      title: '[Entrega] Prova P1 - Maria (Versão 2)',
      content: 'USE loja_db; SELECT * FROM pedidos;',
      authorUid: 'u1',
      authorName: 'Maria',
      authorEmail: 'maria@senai.br',
      authorRole: 'aluno',
      category: 'exam_submission',
      classIds: ['cls_1'],
      examSessionId: 'sess_p1',
      examSessionLabel: 'Avaliação P1',
      grade: 88.5,
      gradePublished: true,
      isLatestSubmission: true,
      submittedAt: '2026-12-01T11:00:00Z',
      createdAt: '2026-12-01T11:00:00Z',
      updatedAt: '2026-12-01T11:00:00Z',
    },
    {
      id: 'sub_2_unpublished',
      title: '[Entrega] Prova P2 - Maria',
      content: 'SELECT 2;',
      authorUid: 'u1',
      authorName: 'Maria',
      authorEmail: 'maria@senai.br',
      authorRole: 'aluno',
      category: 'exam_submission',
      classIds: ['cls_1'],
      examSessionId: 'sess_p2',
      examSessionLabel: 'Avaliação P2',
      grade: 90,
      gradePublished: false,
      submittedAt: '2026-12-02T10:00:00Z',
      createdAt: '2026-12-02T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
    },
  ];
  const classScripts = [
    {
      id: 'exam_p1',
      title: 'Avaliação P1',
      content: '-- Q1',
      answerKeySql: 'USE loja_db;\nSELECT * FROM pedidos;',
      category: 'exam',
      classIds: ['cls_1'],
      authorUid: 'prof1',
      authorName: 'Prof',
      authorEmail: 'prof@senai.br',
      authorRole: 'professor',
      createdAt: '2026-12-01T08:00:00Z',
      updatedAt: '2026-12-01T08:00:00Z',
    },
  ];

  const items = examCorrectionMode.buildStudentCorrectionMenuItems(deliveries, classScripts, {
    cls_1: 'I1DEV-A',
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].submission?.id, 'sub_1_v2');
  assert.equal(items[0].grade, 88.5);
  assert.equal(items[0].className, 'I1DEV-A');
  assert.equal(items[0].hasAnswerKey, true);
});

await runTest('20.2 resolveCorrectionBundle seleciona BDs da prova, gabarito (com fallback) e entrega final', () => {
  const classScripts = [
    {
      id: 'db_loja',
      title: 'bd_loja.sql',
      content: 'CREATE DATABASE loja_db; USE loja_db; CREATE TABLE pedidos (id INT);',
      category: 'class_database',
      classIds: ['cls_1'],
      visibleInExam: true,
      authorUid: 'prof1',
      authorName: 'Prof',
      authorEmail: 'p@senai.br',
      authorRole: 'professor',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'db_outra_aula',
      title: 'bd_pizzaria.sql',
      content: 'CREATE DATABASE pizzaria_db; USE pizzaria_db; CREATE TABLE pizzas (id INT);',
      category: 'class_database',
      classIds: ['cls_1'],
      visibleInExam: false,
      authorUid: 'prof1',
      authorName: 'Prof',
      authorEmail: 'p@senai.br',
      authorRole: 'professor',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'exam_p1',
      title: 'Avaliação P1',
      content: '-- Q1: Liste pedidos',
      answerKeySql: 'USE loja_db;\nSELECT * FROM pedidos;',
      category: 'exam',
      classIds: ['cls_1'],
      authorUid: 'prof1',
      authorName: 'Prof',
      authorEmail: 'p@senai.br',
      authorRole: 'professor',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ];

  const items = examCorrectionMode.buildStudentCorrectionMenuItems(
    [
      {
        id: 'sub_1',
        title: '[Entrega] Avaliação P1 - Aluno',
        content: 'USE loja_db;\nSELECT id FROM pedidos;',
        category: 'exam_submission',
        classIds: ['cls_1'],
        examSessionLabel: 'Avaliação P1',
        grade: 75,
        gradePublished: true,
        authorUid: 'u1',
        authorName: 'Aluno',
        authorEmail: 'a@senai.br',
        authorRole: 'aluno',
        submittedAt: '2026-12-01T11:00:00Z',
        createdAt: '2026-12-01T11:00:00Z',
        updatedAt: '2026-12-01T11:00:00Z',
      },
    ],
    classScripts
  );

  const bundle = examCorrectionMode.resolveCorrectionBundle({ item: items[0], classScripts });
  assert.equal(bundle.databaseScripts.length, 1);
  assert.equal(bundle.databaseScripts[0].title, 'bd_loja.sql');
  assert.ok(bundle.answerKeyTab.content.includes('SELECT * FROM pedidos;'));
  assert.equal(bundle.submissionTab?.sourceSubmissionId, 'sub_1');
  assert.equal(bundle.submissionTab?.content, 'USE loja_db;\nSELECT id FROM pedidos;');
  assert.equal(bundle.examTemplateTab, null);

  // Professor também recebe BD + Avaliação + Gabarito
  const teacherItems = examCorrectionMode.buildTeacherCorrectionMenuItems(
    [{ id: 'cls_1', name: 'I1DEV-A' }],
    { cls_1: classScripts }
  );
  assert.equal(teacherItems.length, 1);
  const teacherBundle = examCorrectionMode.resolveCorrectionBundle({
    item: teacherItems[0],
    classScripts,
  });
  assert.equal(teacherBundle.databaseScripts.length, 1);
  assert.ok(teacherBundle.examTemplateTab?.content.includes('-- Q1: Liste pedidos'));
  assert.ok(teacherBundle.answerKeyTab.content.includes('SELECT * FROM pedidos;'));
  assert.equal(teacherBundle.submissionTab, null);
});

await runTest('20.3 Imutabilidade de entrega no frontend (isImmutableCorrectionTab) e firestore.rules', () => {
  assert.equal(
    examCorrectionMode.isImmutableCorrectionTab({
      id: 't1',
      title: '[Minha Entrega] P1.sql',
      content: 'SELECT 1;',
      correctionMeta: {
        sessionKey: 'corr_1',
        examLabel: 'P1',
        role: 'student_submission',
        sourceSubmissionId: 'sub_1',
        isImmutableSource: true,
      },
    }),
    true
  );
  assert.equal(
    examCorrectionMode.isImmutableCorrectionTab({
      id: 't2',
      title: 'meu-script.sql',
      content: 'SELECT 1;',
    }),
    false
  );
  assert.equal(
    examCorrectionMode.buildPersonalCopyFileNameFromTab('[Minha Entrega] Avaliação P1.sql'),
    'copia_Avaliação P1.sql'
  );

  const rulesSrc = fs.readFileSync(path.join(ROOT_DIR, 'firestore.rules'), 'utf8');
  const dropdownSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/NewTabDropdown.tsx'),
    'utf8'
  );
  const bannerSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/CorrectionModeBanner.tsx'),
    'utf8'
  );

  assert.ok(rulesSrc.includes("resource.data.category != 'exam_submission'"));
  assert.ok(rulesSrc.includes("hasOnly(['isLatestSubmission'])"));
  assert.ok(dropdownSrc.includes('Carregar Correções') && dropdownSrc.includes("'corrections'"));
  assert.ok(bannerSrc.includes('Modo Correção Ativo') && bannerSrc.includes('Sair do Modo Correção'));
});

await runTest('20.4 Edição de correção aceita passos decimais de 0.1 em 0.1 (sem trava de 0.5)', () => {
  const gradingSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamGradingModal.tsx'),
    'utf8'
  );
  const monitorSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/StudentMonitorModal.tsx'),
    'utf8'
  );

  assert.equal(gradingSrc.includes('step="0.5"'), false);
  assert.equal(monitorSrc.includes('step="0.5"'), false);
  assert.ok((gradingSrc.match(/step="(?:0\.1|0\.01|any)"/g) || []).length >= 2);
  assert.ok(monitorSrc.includes('step="0.1"'));
});

await runTest('20.5 Modo Leve desconta exatamente 0,5 pt quando aluno exibe coluna(s) a mais e analisa outros erros normalmente', () => {
  const setupSql = `
    CREATE DATABASE empresa_extra_test;
    USE empresa_extra_test;
    CREATE TABLE funcionarios (id INT, nome VARCHAR(50), cargo VARCHAR(50), salario DECIMAL(10,2), dept_id INT);
    INSERT INTO funcionarios VALUES (1, 'Ana', 'Dev', 5000, 10), (2, 'Bruno', 'QA', 4200, 10), (3, 'Carla', 'PM', 6500, 20);
  `;
  const answerKeySql = `
    USE empresa_extra_test;
    -- 1. Liste nome e salario dos funcionarios do dept 10 ordenados por nome
    SELECT nome, salario FROM funcionarios WHERE dept_id = 10 ORDER BY nome ASC;
    -- 2. Liste todos os cargos e salarios
    SELECT cargo, salario FROM funcionarios;
  `;

  // Caso A: aluno acertou WHERE e ORDER BY na Q1 com 1 coluna extra (id) e usou SELECT * na Q2 (múltiplas colunas extras)
  const studentExtraOnly = `
    -- 1.
    SELECT id, nome, salario FROM funcionarios WHERE dept_id = 10 ORDER BY nome ASC;
    -- 2.
    SELECT * FROM funcionarios;
  `;
  const lenientExtraOnly = autoGrader.autoGradeStudentSubmission({
    studentSql: studentExtraOnly,
    answerKeySql,
    setupDatabaseScripts: [setupSql],
    strictness: 'lenient',
  });
  assert.equal(lenientExtraOnly.items.length, 2);
  assert.equal(lenientExtraOnly.items[0].maxPoints, 50);
  assert.equal(lenientExtraOnly.items[0].earnedPoints, 49.5);
  assert.equal(lenientExtraOnly.items[0].status, 'partial');
  assert.ok((lenientExtraOnly.items[0].breakdown || []).some((b) => b.includes('-0,5 pt')));
  assert.equal(lenientExtraOnly.items[1].earnedPoints, 49.5);
  assert.equal(lenientExtraOnly.score, 99);

  // Caso B: aluno exibiu coluna(s) a mais MAS também errou WHERE (faltou filtro) na Q1 e faltou ORDER BY
  const studentCombinedError = `
    -- 1.
    SELECT * FROM funcionarios;
    -- 2.
    SELECT cargo, salario FROM funcionarios;
  `;
  const lenientCombined = autoGrader.autoGradeStudentSubmission({
    studentSql: studentCombinedError,
    answerKeySql,
    setupDatabaseScripts: [setupSql],
    strictness: 'lenient',
  });
  // Q1 não deve ganhar 49.5 porque errou WHERE e ORDER BY além das colunas extras
  assert.ok(lenientCombined.items[0].earnedPoints < 49.5);
  assert.ok((lenientCombined.items[0].breakdown || []).some((b) => b.includes('Faltou cláusula WHERE')));
  assert.ok((lenientCombined.items[0].breakdown || []).some((b) => b.includes('Faltou cláusula ORDER BY')));
  // Q2 acertou exato -> 50
  assert.equal(lenientCombined.items[1].earnedPoints, 50);

  // Caso C: Modos Normal e Rigoroso NÃO aplicam o bônus de -0,5 pt para SELECT *
  const normalExtra = autoGrader.autoGradeStudentSubmission({
    studentSql: studentExtraOnly,
    answerKeySql,
    setupDatabaseScripts: [setupSql],
    strictness: 'normal',
  });
  const strictExtra = autoGrader.autoGradeStudentSubmission({
    studentSql: studentExtraOnly,
    answerKeySql,
    setupDatabaseScripts: [setupSql],
    strictness: 'strict',
  });
  assert.ok(normalExtra.items[0].earnedPoints < 49.5);
  assert.ok(strictExtra.items[0].earnedPoints < 49.5);
});

// ---------------------------------------------------------------------------
// 21. Enunciados sem duplicação, Recalibração do Modo Leve, Pedágios e UI
// ---------------------------------------------------------------------------
await runTest('21.1 deduplicatePromptText e autoGrader eliminam enunciados duplicados 2x (prova + gabarito + salvos)', () => {
  assert.equal(
    examPromptExtractor.deduplicatePromptText('Liste os clientes ativos.\nListe os clientes ativos.'),
    'Liste os clientes ativos.'
  );
  assert.equal(
    examPromptExtractor.deduplicatePromptText('Linha A\nLinha B\nLinha A\nLinha B'),
    'Linha A\nLinha B'
  );

  const setupSql = 'CREATE TABLE clientes (id INT, nome VARCHAR(50), ativo INT); INSERT INTO clientes VALUES (1, "Ana", 1);';
  const examTemplate = '-- 1. Liste o nome dos clientes ativos.\nSELECT ____;';
  const answerKey = '-- 1. Liste o nome dos clientes ativos.\nSELECT nome FROM clientes WHERE ativo = 1;';
  const res = autoGrader.autoGradeStudentSubmission({
    studentSql: '-- 1. Liste o nome dos clientes ativos.\nSELECT nome FROM clientes WHERE ativo = 1;',
    answerKeySql: answerKey,
    examTemplateSql: examTemplate,
    setupDatabaseScripts: [setupSql],
    strictness: 'lenient',
  });
  assert.equal(res.items[0].promptText, 'Liste o nome dos clientes ativos.');

  const resolvedFromLegacySaved = examPromptExtractor.extractExamQuestionPrompts({
    totalQuestions: 1,
    savedPrompts: ['Liste os nomes.\nListe os nomes.'],
    examTemplateSql: examTemplate,
  });
  assert.equal(resolvedFromLegacySaved[0], 'Liste os nomes.');
});

await runTest('21.2 Modo Leve recalibrado evita empate de erro de sintaxe, limita SELECT 1 (<=15%) e preserva -0,5 pt', () => {
  const setupSql = [
    'CREATE TABLE produtos (id INT, nome VARCHAR(60), preco INT); INSERT INTO produtos VALUES (1, "Mouse", 50), (2, "Teclado", 150);',
  ];
  const answerKeySql = 'SELECT nome, preco FROM produtos WHERE preco > 100;';

  // 1) Erro de sintaxe nunca empata nem supera execução limpa com a mesma estrutura (apenas WHERE errado)
  const syntaxBroken = autoGrader.autoGradeStudentSubmission({
    studentSql: 'SELECT nome, preco FROM produtos WHER preco > 100;',
    answerKeySql,
    setupDatabaseScripts: setupSql,
    strictness: 'lenient',
  });
  const cleanWrongWhere = autoGrader.autoGradeStudentSubmission({
    studentSql: 'SELECT nome, preco FROM produtos WHERE preco < 10;',
    answerKeySql,
    setupDatabaseScripts: setupSql,
    strictness: 'lenient',
  });
  assert.ok(
    syntaxBroken.score <= 65 && syntaxBroken.score < cleanWrongWhere.score,
    `Erro de sintaxe (${syntaxBroken.score}) deve ficar <= 65 e abaixo da execução limpa (${cleanWrongWhere.score})`
  );

  // 2) Consulta trivial / tabela errada com 0 linhas (SELECT 1;) respeita teto <= 15%
  const selectOne = autoGrader.autoGradeStudentSubmission({
    studentSql: 'SELECT 1;',
    answerKeySql,
    setupDatabaseScripts: setupSql,
    strictness: 'lenient',
  });
  assert.ok(selectOne.score <= 15, `SELECT 1 deveria ficar <= 15 (recebido ${selectOne.score})`);

  // 3) WHERE retornando 0 linhas em vez de 90 perde pelo menos 25% nas linhas
  assert.ok(
    cleanWrongWhere.score <= 80,
    `WHERE com 0 linhas certas deveria ficar <= 80 (recebido ${cleanWrongWhere.score})`
  );
});

await runTest('21.3 criterionItems sempre emite linhas/colunas e reconcilia maxPoints - soma(descontos) === earnedPoints', () => {
  const setupSql = [
    'CREATE TABLE vendas (id INT, vendedor VARCHAR(40), valor INT); INSERT INTO vendas VALUES (1, "Ana", 200), (2, "Bia", 80);',
  ];
  const answerKeySql = `
    -- 1. Vendedores com venda > 100
    SELECT vendedor, valor FROM vendas WHERE valor > 100;
    -- 2. Soma geral
    SELECT SUM(valor) FROM vendas;
  `;
  const studentSql = `
    -- 1. Vendedores (com WHERE errado -> 0 linhas)
    SELECT vendedor, valor FROM vendas WHERE valor < 10;
    -- 2. Sintaxe quebrada
    SELECT SUM(valor) FRM vendas;
  `;

  for (const strictness of ['lenient', 'normal', 'strict']) {
    const res = autoGrader.autoGradeStudentSubmission({
      studentSql,
      answerKeySql,
      setupDatabaseScripts: setupSql,
      strictness,
    });

    for (const item of res.items) {
      const cList = item.criterionItems || [];
      assert.ok(cList.length >= 4, `Esperados >= 4 critérios estruturados em ${strictness}`);
      assert.ok(
        cList.some((c) => c.key === 'row_overlap'),
        `Esperado shape explícito row_overlap mesmo com 0 linhas ou erro (${strictness})`
      );
      assert.ok(
        cList.some((c) => c.key === 'col_count'),
        `Esperado shape explícito col_count (${strictness})`
      );
      assert.ok(
        cList.every((c) => c.status !== 'ok' || c.deductedPoints === 0),
        `Critério marcado como ✓ (ok) não deve ter desconto > 0 (${strictness})`
      );
      const totalDeducted = cList.reduce((acc, c) => acc + (c.deductedPoints || 0), 0);
      const reconciled = Math.round(((item.maxPoints || 0) - totalDeducted) * 10) / 10;
      assert.equal(
        reconciled,
        item.earnedPoints,
        `Reconciliação divergente em ${strictness}: max(${item.maxPoints}) - desc(${totalDeducted}) = ${reconciled} !== earned(${item.earnedPoints})`
      );
    }
  }
});

await runTest('21.4 ExamGradingModal exibe enunciado, GradingCriteriaModal integra-se nas telas e index.css separa contraste', () => {
  const gradingSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamGradingModal.tsx'),
    'utf8'
  );
  const reviewSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/StudentExamReviewModal.tsx'),
    'utf8'
  );
  const teacherSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'),
    'utf8'
  );
  const criteriaSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/GradingCriteriaModal.tsx'),
    'utf8'
  );
  const badgesSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/QuestionCriteriaBadges.tsx'),
    'utf8'
  );
  const cssSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/index.css'), 'utf8');

  assert.ok(gradingSrc.includes('extractExamQuestionPrompts') && gradingSrc.includes('Enunciado da Questão'));
  assert.ok(gradingSrc.includes('GradingCriteriaModal') && gradingSrc.includes('QuestionCriteriaBadges'));
  assert.ok(reviewSrc.includes('GradingCriteriaModal') && reviewSrc.includes('QuestionCriteriaBadges'));
  assert.ok(teacherSrc.includes('GradingCriteriaModal') && teacherSrc.includes('Critérios &amp; Pedágios'));
  assert.ok(criteriaSrc.includes('GRADING_CRITERION_CATALOG') && criteriaSrc.includes('Configurado pelo Administrador (Somente Leitura)'));
  assert.ok(badgesSrc.includes('c.deductedPoints') && badgesSrc.includes('Desconto total na questão'));
  assert.ok(cssSrc.includes('[class*="bg-amber-950"]') && cssSrc.includes('#FDE68A'));
});

await runTest('22.1 Modelo dedutivo configurável, contagem único vs por ocorrência e maxScore proporcional', () => {
  const cfg = gradingConfigUtils.cloneGradingCriteriaConfig(
    gradingConfigUtils.DEFAULT_GRADING_CRITERIA_CONFIG
  );

  // Configura cenário exato pedido pelo usuário:
  // extra_columns = 0.5% único | missing_columns = 0.5% por ocorrência
  const normalRules = cfg.profiles.normal.rules.map((r) => {
    if (r.id === 'extra_columns') {
      return { ...r, enabled: true, weightPercent: 0.5, countingMode: 'unique', maxDeductionPercent: null };
    }
    if (r.id === 'missing_columns') {
      return { ...r, enabled: true, weightPercent: 0.5, countingMode: 'per_occurrence', maxDeductionPercent: null };
    }
    return r;
  });
  cfg.profiles.normal = { ...cfg.profiles.normal, rules: normalRules };

  const extraRule = normalRules.find((r) => r.id === 'extra_columns');
  const missRule = normalRules.find((r) => r.id === 'missing_columns');
  assert.equal(gradingConfigUtils.computeRulePenaltyPercent(extraRule, 2), 0.5);
  assert.equal(gradingConfigUtils.computeRulePenaltyPercent(missRule, 3), 1.5);

  const setup = [
    `CREATE TABLE tb_itens (id INT, nome VARCHAR(50), preco DECIMAL(10,2), estoque INT, categoria VARCHAR(30));`,
    `INSERT INTO tb_itens VALUES (1, 'Teclado', 100, 5, 'Perifericos'), (2, 'Mouse', 50, 8, 'Perifericos');`,
  ];

  // Gabarito com 2 colunas; aluno retorna 4 colunas (2 excedentes) mas linhas corretas -> perde 0.5% único
  const answerKeyExtra = `-- Questão 1\nSELECT id, nome FROM tb_itens ORDER BY id;\n`;
  const studentExtra = `-- Questão 1\nSELECT id, nome, preco, estoque FROM tb_itens ORDER BY id;\n`;
  const resExtra = autoGrader.autoGradeStudentSubmission({
    studentSql: studentExtra,
    answerKeySql: answerKeyExtra,
    setupDatabaseScripts: setup,
    strictness: 'normal',
    maxScore: 20, // Questão vale 20 -> 0.5% de 20 = 0.10 pt -> nota esperada 19.9
    criteriaConfig: cfg,
  });
  assert.equal(resExtra.maxScore, 20);
  assert.equal(resExtra.items[0].maxPoints, 20);
  assert.equal(resExtra.score, 19.9, `Esperado 19.9 (0.5% único sobre 20 pts), obteve ${resExtra.score}`);

  // Teste de missing_columns por ocorrência com 3 colunas faltando -> 3 × 0.5% = 1.5% de 100 = 1.50 pt
  // Alinha outros pesos a 0% para isolar missing_columns
  const isolatedCfg = gradingConfigUtils.cloneGradingCriteriaConfig(cfg);
  isolatedCfg.profiles.normal.rules = isolatedCfg.profiles.normal.rules.map((r) => {
    if (r.id === 'missing_columns') {
      return { ...r, enabled: true, weightPercent: 0.5, countingMode: 'per_occurrence', maxDeductionPercent: null };
    }
    return { ...r, enabled: false, weightPercent: 0 };
  });
  const answerKey4Cols = `-- Questão 1\nSELECT id, nome, preco, estoque FROM tb_itens ORDER BY id;\n`;
  const student1Col = `-- Questão 1\nSELECT id FROM tb_itens ORDER BY id;\n`;
  const resMissing3 = autoGrader.autoGradeStudentSubmission({
    studentSql: student1Col,
    answerKeySql: answerKey4Cols,
    setupDatabaseScripts: setup,
    strictness: 'normal',
    maxScore: 100,
    criteriaConfig: isolatedCfg,
  });
  assert.equal(resMissing3.score, 98.5, `Esperado 98.5 (3×0.5% sobre 100 pts), obteve ${resMissing3.score}`);

  // Peso igual por questão: prova de 10 pts com 4 questões => 2.5 pts/questão
  const key4Q = [
    '-- Q1\nSELECT id FROM tb_itens ORDER BY id;',
    '-- Q2\nSELECT nome FROM tb_itens ORDER BY id;',
    '-- Q3\nSELECT preco FROM tb_itens ORDER BY id;',
    '-- Q4\nSELECT estoque FROM tb_itens ORDER BY id;',
  ].join('\n');
  const res4Q = autoGrader.autoGradeStudentSubmission({
    studentSql: '-- Q1\nSELECT id FROM tb_itens ORDER BY id;\n-- Q2\nSELECT nome FROM tb_itens ORDER BY id;',
    answerKeySql: key4Q,
    setupDatabaseScripts: setup,
    strictness: 'normal',
    maxScore: 10,
    criteriaConfig: cfg,
  });
  assert.equal(res4Q.totalQueries, 4);
  assert.equal(res4Q.items[0].maxPoints, 2.5);
  assert.equal(res4Q.items[1].maxPoints, 2.5);

  // Acúmulo > 100% trava no piso de 0 pts (nunca negativo)
  const heavyCfg = gradingConfigUtils.cloneGradingCriteriaConfig(cfg);
  heavyCfg.profiles.strict.syntaxErrorCapPercent = null;
  heavyCfg.profiles.strict.wrongTableZeroRowsCapPercent = null;
  heavyCfg.profiles.strict.rules = heavyCfg.profiles.strict.rules.map((r) => ({
    ...r,
    enabled: true,
    weightPercent: 60,
    countingMode: 'per_occurrence',
    maxDeductionPercent: null,
  }));
  const resClamp = autoGrader.autoGradeStudentSubmission({
    studentSql: '-- Q1\nINSERT INTO tabela_errada VALUES (1);',
    answerKeySql: '-- Q1\nSELECT id, nome FROM tb_itens;',
    setupDatabaseScripts: setup,
    strictness: 'strict',
    maxScore: 20,
    criteriaConfig: heavyCfg,
  });
  assert.ok(resClamp.score >= 0 && resClamp.score <= 20, `Nota fora dos limites 0..20: ${resClamp.score}`);
  assert.equal(resClamp.score, 0, 'Soma de descontos > 100% deve limitar a questão ao piso de 0 pts');

  // divergent_alias desabilitado (0%) vs habilitado (2%)
  const resAliasOff = autoGrader.autoGradeStudentSubmission({
    studentSql: '-- Q1\nSELECT id AS codigo FROM tb_itens ORDER BY id;',
    answerKeySql: '-- Q1\nSELECT id AS identificador FROM tb_itens ORDER BY id;',
    setupDatabaseScripts: setup,
    strictness: 'normal',
    maxScore: 100,
    criteriaConfig: cfg,
  });
  assert.equal(resAliasOff.score, 100, 'Alias divergente desabilitado não deve descontar pontos');

  const aliasCfg = gradingConfigUtils.cloneGradingCriteriaConfig(cfg);
  aliasCfg.profiles.normal.rules = aliasCfg.profiles.normal.rules.map((r) =>
    r.id === 'divergent_alias' ? { ...r, enabled: true, weightPercent: 2, countingMode: 'unique' } : r
  );
  const resAliasOn = autoGrader.autoGradeStudentSubmission({
    studentSql: '-- Q1\nSELECT id AS codigo FROM tb_itens ORDER BY id;',
    answerKeySql: '-- Q1\nSELECT id AS identificador FROM tb_itens ORDER BY id;',
    setupDatabaseScripts: setup,
    strictness: 'normal',
    maxScore: 100,
    criteriaConfig: aliasCfg,
  });
  assert.equal(resAliasOn.score, 98, 'Alias divergente com peso 2% deve descontar 2 pts de 100');

  // Escala proporcional do analytics & cores para maxScore=20
  assert.equal(examAnalytics.getGradeColorTier(15, 20), 'high');   // 75%
  assert.equal(examAnalytics.getGradeColorTier(11, 20), 'medium'); // 55%
  assert.equal(examAnalytics.getGradeColorTier(8, 20), 'low');     // 40%
  const analytics20 = examAnalytics.computeExamAnalytics(
    {
      id: 'p20',
      label: 'Prova 20 pts',
      maxScore: 20,
      studentGroups: [
        {
          studentUid: 'u1',
          studentName: 'Aluno 1',
          studentEmail: 'a1@senai.br',
          latest: {
            id: 's1',
            title: 'Aluno 1',
            content: '',
            category: 'exam_submission',
            createdAt: '2026-12-05T10:00:00Z',
            grade: 16,
            authorUid: 'u1',
            authorName: 'Aluno 1',
          },
        },
        {
          studentUid: 'u2',
          studentName: 'Aluno 2',
          studentEmail: 'a2@senai.br',
          latest: {
            id: 's2',
            title: 'Aluno 2',
            content: '',
            category: 'exam_submission',
            createdAt: '2026-12-05T10:00:00Z',
            grade: 8,
            authorUid: 'u2',
            authorName: 'Aluno 2',
          },
        },
      ],
    },
    []
  );
  assert.equal(analytics20.classSummary.passRate, 50);
  assert.equal(analytics20.classSummary.averageScore, 12);
  assert.equal(analytics20.classSummary.scoreBuckets[3].count, 1); // 16/20 = 80%
  assert.equal(analytics20.classSummary.scoreBuckets[1].count, 1); // 8/20 = 40%
});

await runTest('22.2 Configurador Admin de Critérios, UI somente leitura e Pontuação da Prova nas telas e Firestore Rules', () => {
  const adminCriteriaSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/AdminGradingCriteriaView.tsx'),
    'utf8'
  );
  const adminPanelSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/AdminPanelView.tsx'),
    'utf8'
  );
  const configServiceSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/services/gradingConfigService.ts'),
    'utf8'
  );
  const teacherSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'),
    'utf8'
  );
  const gradingModalSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamGradingModal.tsx'),
    'utf8'
  );
  const reviewModalSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/StudentExamReviewModal.tsx'),
    'utf8'
  );
  const viewerModalSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/SubmissionOriginalViewerModal.tsx'),
    'utf8'
  );
  const classServiceSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/services/classService.ts'),
    'utf8'
  );
  const rulesSrc = fs.readFileSync(path.join(ROOT_DIR, 'firestore.rules'), 'utf8');

  assert.ok(adminCriteriaSrc.includes('saveGradingCriteriaConfig') && adminCriteriaSrc.includes('Simulador de Pedágios'));
  assert.ok(adminPanelSrc.includes('AdminGradingCriteriaView') && adminPanelSrc.includes("setAdminTab('grading')"));
  assert.ok(configServiceSrc.includes('system_config') && configServiceSrc.includes('GRADING_CRITERIA_UPDATED'));
  assert.ok(teacherSrc.includes('examMaxScoreInput') && teacherSrc.includes('updateExamSessionMaxScore'));
  assert.ok(gradingModalSrc.includes('effectiveMaxScore') && gradingModalSrc.includes('liveCriteriaConfig'));
  assert.ok(reviewModalSrc.includes('effectiveMaxScore') && reviewModalSrc.includes('formatScorePoints'));
  assert.ok(viewerModalSrc.includes('effectiveMaxScore') && viewerModalSrc.includes('liveCriteriaConfig'));
  assert.ok(classServiceSrc.includes('activeExamMaxScore') && classServiceSrc.includes('updateExamSessionMaxScore'));
  assert.ok(rulesSrc.includes('match /system_config/{configId}') && rulesSrc.includes('activeExamMaxScore'));
});

await runTest('22.3 Tema adaptativo em Critérios/Pedágios (sem dark: vs OS, teacher-theme-scope e botões em linha)', () => {
  const indexCssSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/index.css'), 'utf8');
  const modalSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/GradingCriteriaModal.tsx'),
    'utf8'
  );
  const adminCriteriaSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/AdminGradingCriteriaView.tsx'),
    'utf8'
  );
  const badgesSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/QuestionCriteriaBadges.tsx'),
    'utf8'
  );
  const myClassSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/MyClassView.tsx'),
    'utf8'
  );

  assert.ok(indexCssSrc.includes('@custom-variant dark (&:where(html:not(.light):not(.beige)'));
  assert.ok(indexCssSrc.includes('.text-indigo-200') && indexCssSrc.includes('bg-indigo-500/1'));
  assert.ok(modalSrc.includes('teacher-theme-scope') && modalSrc.includes('inline-flex flex-nowrap items-center rounded-xl'));
  assert.ok(myClassSrc.includes('teacher-theme-scope'));
  assert.ok(badgesSrc.includes('bg-rose-600 border border-rose-500 text-white'));
  assert.equal(modalSrc.includes('dark:text-'), false, 'GradingCriteriaModal não deve depender de dark:text-*');
  assert.equal(adminCriteriaSrc.includes('dark:text-'), false, 'AdminGradingCriteriaView não deve depender de dark:text-*');
  assert.equal(badgesSrc.includes('dark:text-'), false, 'QuestionCriteriaBadges não deve depender de dark:text-*');
});

await runTest('22.4 Colunas corretas em ordem diferente desconta 0,5% único (sem perder em linhas divergentes) e evita dupla penalização', () => {
  const setupSql = [
    'CREATE TABLE clientes (id INT, nome VARCHAR(50), cidade VARCHAR(50));',
    "INSERT INTO clientes VALUES (1, 'Ana', 'Ourinhos'), (2, 'Bruno', 'Bauru');",
  ];
  const answerKeySql = 'SELECT nome, cidade FROM clientes ORDER BY nome ASC;';
  const swappedStudentSql = 'SELECT cidade, nome FROM clientes ORDER BY nome ASC;';

  // 1) Colunas corretas em ordem trocada: desconta apenas 0,5% único e 0 pts em row_overlap
  for (const strictness of ['lenient', 'normal', 'strict']) {
    const resSwap = autoGrader.autoGradeStudentSubmission({
      studentSql: swappedStudentSql,
      answerKeySql,
      setupDatabaseScripts: setupSql,
      strictness,
      maxScore: 10, // Questão = 10 pts -> 0,5% = 0,05 pt -> nota = 9,95
    });
    assert.equal(resSwap.score, 9.95, `Esperado 9.95 em ${strictness}, obteve ${resSwap.score}`);
    const criteria = resSwap.items[0].criterionItems || [];
    const reorderItem = criteria.find((c) => c.key === 'reordered_columns');
    const rowItem = criteria.find((c) => c.key === 'row_overlap');
    assert.ok(reorderItem && reorderItem.deductedPoints === 0.05 && reorderItem.deductedPercent === 0.5);
    assert.ok(rowItem && rowItem.status === 'ok' && rowItem.deductedPoints === 0);
  }

  // 2) Mesmos nomes em ordem trocada com valores simétricos (ex.: 10, 10) também detecta reordered_columns
  const symSetup = [
    'CREATE TABLE medidas (colA INT, colB INT); INSERT INTO medidas VALUES (10, 10);',
  ];
  const resSym = autoGrader.autoGradeStudentSubmission({
    studentSql: 'SELECT colB, colA FROM medidas;',
    answerKeySql: 'SELECT colA, colB FROM medidas;',
    setupDatabaseScripts: symSetup,
    strictness: 'normal',
    maxScore: 100,
  });
  assert.equal(resSym.score, 99.5, `Valores simétricos com colunas invertidas devem descontar 0.5%, obteve ${resSym.score}`);

  // 3) Sem dupla penalização: quando faltou cláusula WHERE, row_overlap não acumula desconto em dobro
  const resNoWhere = autoGrader.autoGradeStudentSubmission({
    studentSql: 'SELECT nome, cidade FROM clientes;',
    answerKeySql: "SELECT nome, cidade FROM clientes WHERE cidade = 'Ourinhos';",
    setupDatabaseScripts: setupSql,
    strictness: 'normal',
    maxScore: 100,
  });
  const noWhereItems = resNoWhere.items[0].criterionItems || [];
  const clauseItem = noWhereItems.find((c) => c.key === 'clause_where');
  const rowNoWhere = noWhereItems.find((c) => c.key === 'row_overlap');
  assert.ok(clauseItem && clauseItem.deductedPoints > 0, 'Deve descontar cláusula WHERE ausente');
  assert.ok(rowNoWhere && rowNoWhere.deductedPoints === 0, 'Não deve acumular desconto de linhas divergentes após erro estrutural');
  assert.equal(resNoWhere.score, 85, 'Normal (WHERE = 15%) sem dupla penalização deve resultar 85 pts');

  // 4) Erro exclusivo de lógica/filtro (WHERE presente com condição errada) dispara divergent_rows normalmente
  const resWrongCond = autoGrader.autoGradeStudentSubmission({
    studentSql: "SELECT nome, cidade FROM clientes WHERE cidade = 'Campinas';",
    answerKeySql: "SELECT nome, cidade FROM clientes WHERE cidade = 'Ourinhos';",
    setupDatabaseScripts: setupSql,
    strictness: 'normal',
    maxScore: 100,
  });
  const wrongCondRow = (resWrongCond.items[0].criterionItems || []).find((c) => c.key === 'row_overlap');
  assert.ok(wrongCondRow && wrongCondRow.deductedPoints === 35, 'Erro lógico exclusivo com WHERE errado deve aplicar divergent_rows (35%)');
  assert.equal(resWrongCond.score, 65);
});

await runTest('22.5 Migração v1->v2 limpa tetos legados, Tabela/Coluna inexistente evita dupla punição e anti-abuso mantém SELECT 1 <= 15%', () => {
  // 1) Config v1 vinda do Firestore (como na imagem: syntax=10%, table=5%, capSyntax=65, capTable=10)
  // deve limpar os tetos herdados da v1 na migração para v2, preservando 100% os pesos configurados.
  const v1Raw = gradingConfigUtils.cloneGradingCriteriaConfig(
    gradingConfigUtils.DEFAULT_GRADING_CRITERIA_CONFIG
  );
  v1Raw.version = 1;
  v1Raw.profiles.lenient.syntaxErrorCapPercent = 65;
  v1Raw.profiles.lenient.wrongTableZeroRowsCapPercent = 10;
  v1Raw.profiles.lenient.rules = v1Raw.profiles.lenient.rules.map((r) => {
    if (r.id === 'syntax_error') return { ...r, weightPercent: 10, countingMode: 'unique' };
    if (r.id === 'missing_or_wrong_table') return { ...r, weightPercent: 5, countingMode: 'per_occurrence' };
    return r;
  });

  const migrated = gradingConfigUtils.normalizeGradingCriteriaConfig(v1Raw);
  assert.equal(migrated.version, 2);
  assert.equal(migrated.profiles.lenient.syntaxErrorCapPercent, null);
  assert.equal(migrated.profiles.lenient.wrongTableZeroRowsCapPercent, null);
  const synRule = gradingConfigUtils.getRuleFromProfile(migrated.profiles.lenient, 'syntax_error');
  const tblRule = gradingConfigUtils.getRuleFromProfile(migrated.profiles.lenient, 'missing_or_wrong_table');
  assert.equal(synRule.weightPercent, 10);
  assert.equal(tblRule.weightPercent, 5);

  // Teto explicitamente salvo já na v2 deve ser respeitado
  const v2Explicit = gradingConfigUtils.cloneGradingCriteriaConfig(migrated);
  v2Explicit.version = 2;
  v2Explicit.profiles.lenient.syntaxErrorCapPercent = 70;
  const keptV2 = gradingConfigUtils.normalizeGradingCriteriaConfig(v2Explicit);
  assert.equal(keptV2.profiles.lenient.syntaxErrorCapPercent, 70);

  // 2) Reprodução exata da Questão #1 da imagem: aluno digitou tb_parciente (em vez de tb_pacientes)
  const setupSql = [
    'CREATE TABLE tb_pacientes (id INT, nome_paciente VARCHAR(60), telefone VARCHAR(20), cidade VARCHAR(40));',
    "INSERT INTO tb_pacientes VALUES (1, 'Ana', '1111', 'Ourinhos'), (2, 'Bruno', '2222', 'Assis');",
  ];
  const answerKeySql = `
    SELECT nome_paciente, telefone, cidade
    FROM tb_pacientes
    WHERE cidade IN ('Ourinhos', 'Assis')
    ORDER BY nome_paciente ASC;
  `;
  const studentTypoTableSql = `
    SELECT nome_paciente, telefone, cidade
    FROM tb_parciente
    WHERE cidade IN ('OURINHOS','ASSIS')
    ORDER BY nome_paciente ASC;
  `;

  const resTypoTable = autoGrader.autoGradeStudentSubmission({
    studentSql: studentTypoTableSql,
    answerKeySql,
    setupDatabaseScripts: setupSql,
    strictness: 'lenient',
    maxScore: 10,
    criteriaConfig: migrated,
  });
  // Deve descontar APENAS 5% da tabela (-0.5 pt), sem cobrar syntax_error e sem tetos ocultos!
  assert.equal(resTypoTable.score, 9.5, `Esperado 9.5 (apenas -5% de tabela), obteve ${resTypoTable.score}`);
  const typoItems = resTypoTable.items[0].criterionItems || [];
  const synEntry = typoItems.find((c) => c.key === 'syntax');
  const tblEntry = typoItems.find((c) => c.key === 'tables');
  assert.ok(synEntry && synEntry.deductedPoints === 0, 'Table does not exist não deve cobrar syntax_error em dobro');
  assert.ok(tblEntry && tblEntry.deductedPoints === 0.5, 'Deve cobrar exclusivamente missing_or_wrong_table (0.5 pt)');
  assert.equal(typoItems.some((c) => c.key === 'rule_cap'), false, 'Não deve aplicar nenhum rule_cap oculto');

  // 3) Coluna inexistente ("Column does not exist") cobra APENAS Colunas (sem syntax_error)
  const resTypoCol = autoGrader.autoGradeStudentSubmission({
    studentSql: `
      SELECT nom_paciente, telefone, cidade
      FROM tb_pacientes
      WHERE cidade IN ('Ourinhos', 'Assis')
      ORDER BY nome_paciente ASC;
    `,
    answerKeySql,
    setupDatabaseScripts: setupSql,
    strictness: 'lenient',
    maxScore: 10,
    criteriaConfig: migrated,
  });
  const colItems = resTypoCol.items[0].criterionItems || [];
  const colSynEntry = colItems.find((c) => c.key === 'syntax');
  const colCountEntry = colItems.find((c) => c.key === 'col_count');
  assert.ok(colSynEntry && colSynEntry.deductedPoints === 0, 'Column does not exist não deve cobrar syntax_error em dobro');
  assert.ok(colCountEntry && colCountEntry.deductedPoints === 1, 'Deve cobrar 10% (1.0 pt) de missing_columns no Leve');
  assert.equal(resTypoCol.score, 9.0);

  // 4) Erro real de sintaxe (FRM em vez de FROM) cobra syntax_error normalmente
  const resRealSyntax = autoGrader.autoGradeStudentSubmission({
    studentSql: "SELECT nome_paciente FRM tb_pacientes WHERE cidade IN ('Ourinhos');",
    answerKeySql,
    setupDatabaseScripts: setupSql,
    strictness: 'lenient',
    maxScore: 10,
    criteriaConfig: migrated,
  });
  const realSynEntry = (resRealSyntax.items[0].criterionItems || []).find((c) => c.key === 'syntax');
  assert.ok(realSynEntry && realSynEntry.deductedPoints === 1, 'Erro real de sintaxe deve cobrar syntax_error (10% = 1.0 pt)');

  // 5) Anti-abuso mantido apenas para consulta vazia sem tabela (SELECT 1; <= 15%)
  const resTrivial = autoGrader.autoGradeStudentSubmission({
    studentSql: 'SELECT 1;',
    answerKeySql,
    setupDatabaseScripts: setupSql,
    strictness: 'lenient',
    maxScore: 100,
    criteriaConfig: migrated,
  });
  assert.ok(resTrivial.score <= 15, `SELECT 1 sem tabela deve manter trava anti-abuso <= 15 (obteve ${resTrivial.score})`);
});

await runTest('22.6 Bloco com ;; consolida funções/cláusulas da questão e padroniza shapes (perda=vermelho, aviso=amarelo)', () => {
  const setupSql = [
    'CREATE TABLE tb_procedimentos (id INT, nome_procedimento VARCHAR(60), categoria VARCHAR(30), preco DECIMAL(10,2));',
    "INSERT INTO tb_procedimentos VALUES (1, 'Limpeza', 'Facial', 120.00), (2, 'Drenagem', 'Corporal', 200.00);",
  ];
  const answerKeySql = `
    -- 1. Lista simples
    SELECT nome_procedimento FROM tb_procedimentos;
    -- 2. Padronização e reajuste
    SELECT UPPER(nome_procedimento) AS procedimento_maiusculo, categoria, preco, ROUND(preco * 1.15, 2) AS preco_reajustado
    FROM tb_procedimentos
    WHERE categoria IN ('Facial', 'Corporal')
    ORDER BY preco DESC;
  `;
  const studentSql = `
    -- 1.
    SELECT nome_procedimento FROM tb_procedimentos;
    -- 2.
    SELECT UPPER(nome_procedimento) FROM tb_procedimentos, categoria AND preco, (preco * 1.15) AS preco_reajustado FROM tb_procedimentos;;
    ROUND(preco, 2) FROM tb_procedimentos;;
    WHERE categoria IN ('Facial', 'Corporal'), ORDER BY preco DESC;
  `;

  const cfg = gradingConfigUtils.cloneGradingCriteriaConfig(
    gradingConfigUtils.DEFAULT_GRADING_CRITERIA_CONFIG
  );
  cfg.profiles.lenient.rules = cfg.profiles.lenient.rules.map((r) => {
    if (r.id === 'syntax_error') return { ...r, weightPercent: 15, countingMode: 'unique' };
    if (r.id === 'missing_or_wrong_function') return { ...r, weightPercent: 30, countingMode: 'per_occurrence', maxDeductionPercent: 40 };
    if (r.id === 'missing_clause') return { ...r, weightPercent: 10, countingMode: 'per_occurrence', maxDeductionPercent: 45 };
    if (r.id === 'wrong_ordering') return { ...r, weightPercent: 5, countingMode: 'unique' };
    return r;
  });

  const res = autoGrader.autoGradeStudentSubmission({
    studentSql,
    answerKeySql,
    setupDatabaseScripts: setupSql,
    strictness: 'lenient',
    maxScore: 20, // Q1 = 10 pts, Q2 = 10 pts
    criteriaConfig: cfg,
  });

  const q2 = res.items[1];
  assert.equal(q2.maxPoints, 10);
  // Mesmo com ;; no meio da Questão 2, ROUND, WHERE e ORDER BY presentes no bloco devem ser reconhecidos!
  assert.equal(q2.earnedPoints, 8.5, `Esperado 8.5 (apenas -15% syntax), obteve ${q2.earnedPoints}`);
  const q2Criteria = q2.criterionItems || [];
  assert.equal(q2Criteria.some((c) => c.key === 'clause_where' && c.deductedPoints > 0), false);
  assert.equal(q2Criteria.some((c) => c.key === 'clause_order_by' && c.deductedPoints > 0), false);
  assert.equal(q2Criteria.some((c) => c.key === 'aggregates' && c.deductedPoints > 0), false);

  // Regra visual uniforme: todo critério com desconto > 0 tem status 'error' (vermelho)
  for (const item of res.items) {
    assert.ok(
      (item.criterionItems || []).every((c) => c.deductedPoints <= 0 || c.status === 'error'),
      'Todo critério com desconto > 0 deve ter status error (vermelho)'
    );
  }

  // ORDER BY presente em direção errada aplica wrong_ordering (5% único) e NÃO missing_clause (10%)
  const resWrongOrder = autoGrader.autoGradeStudentSubmission({
    studentSql: `
      -- 1.
      SELECT nome_procedimento FROM tb_procedimentos;
      -- 2.
      SELECT UPPER(nome_procedimento) AS procedimento_maiusculo, categoria, preco, ROUND(preco * 1.15, 2) AS preco_reajustado
      FROM tb_procedimentos
      WHERE categoria IN ('Facial', 'Corporal')
      ORDER BY preco ASC;
    `,
    answerKeySql,
    setupDatabaseScripts: setupSql,
    strictness: 'lenient',
    maxScore: 20,
    criteriaConfig: cfg,
  });
  const q2Order = resWrongOrder.items[1];
  const orderEntry = (q2Order.criterionItems || []).find((c) => c.key === 'wrong_ordering');
  assert.ok(orderEntry && orderEntry.deductedPercent === 5 && orderEntry.deductedPoints === 0.5 && orderEntry.status === 'error');
  assert.equal(q2Order.earnedPoints, 9.5);

  // Badges + refresh automático antes da correção
  const badgesSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/QuestionCriteriaBadges.tsx'),
    'utf8'
  );
  const teacherSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/TeacherPanelView.tsx'),
    'utf8'
  );
  const gradingModalSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/ExamGradingModal.tsx'),
    'utf8'
  );
  assert.ok(badgesSrc.includes('hasDeduction\n                ? \'error\'\n                : c.status === \'partial\'') || badgesSrc.includes("const visualStatus: 'ok' | 'partial' | 'error' | 'bonus'"));
  assert.ok(teacherSrc.includes('const freshConfig = await getGradingCriteriaConfig()'));
  assert.ok(gradingModalSrc.includes('activeCfg = await getGradingCriteriaConfig()'));
});

console.log(`\nResumo da Bateria: ${passedCount} passou(aram), ${failedCount} falhou(aram).`);
if (failedCount > 0) {
  process.exit(1);
}
