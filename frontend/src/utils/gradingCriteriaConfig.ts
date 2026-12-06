import type {
  AutoGradeStrictness,
  GradingCriteriaConfigDoc,
  GradingCriterionId,
  GradingCriterionRule,
  GradingProfileConfig,
  PenaltyCountingMode,
} from '../types';

export const GRADING_CRITERIA_ORDER: GradingCriterionId[] = [
  'wrong_verb',
  'syntax_error',
  'missing_or_wrong_table',
  'extra_columns',
  'missing_columns',
  'reordered_columns',
  'missing_or_wrong_function',
  'missing_join',
  'missing_clause',
  'wrong_ordering',
  'divergent_rows',
  'divergent_alias',
];

export const PENALTY_COUNTING_MODE_LABELS: Record<PenaltyCountingMode, string> = {
  unique: 'Único',
  per_occurrence: 'Por Ocorrência',
  proportional: 'Proporcional',
};

interface CriterionCatalogMeta {
  id: GradingCriterionId;
  label: string;
  description: string;
  supportsProportional?: boolean;
}

export const GRADING_CRITERION_CATALOG: Record<GradingCriterionId, CriterionCatalogMeta> = {
  wrong_verb: {
    id: 'wrong_verb',
    label: 'Verbo / Comando SQL incorreto',
    description: 'Uso de comando principal diferente do gabarito (ex.: INSERT/UPDATE no lugar de SELECT).',
  },
  syntax_error: {
    id: 'syntax_error',
    label: 'Erro de sintaxe / execução SQL',
    description: 'Instrução falhou na execução do motor SQL por erro sintático ou identificador inexistente.',
  },
  missing_or_wrong_table: {
    id: 'missing_or_wrong_table',
    label: 'Tabela(s) incorreta(s) ou ausente(s)',
    description: 'Tabela esperada pelo gabarito não foi referenciada na consulta.',
  },
  extra_columns: {
    id: 'extra_columns',
    label: 'Coluna(s) excedente(s)',
    description: 'Aluno retornou mais colunas que o gabarito (ex.: SELECT * ou colunas adicionais).',
  },
  missing_columns: {
    id: 'missing_columns',
    label: 'Coluna(s) faltante(s)',
    description: 'Colunas solicitadas pelo enunciado/gabarito não foram retornadas.',
  },
  reordered_columns: {
    id: 'reordered_columns',
    label: 'Ordem das colunas diferente',
    description: 'Aluno selecionou as colunas corretas, porém em ordem diferente da solicitada (ex.: SELECT colB, colA). Não desconta em linhas divergentes.',
  },
  missing_or_wrong_function: {
    id: 'missing_or_wrong_function',
    label: 'Função / Agregação ausente ou incorreta',
    description: 'Faltou função agregadora ou escalar esperada (COUNT, SUM, AVG, UPPER, CONCAT, DATE_FORMAT, DISTINCT, etc.).',
  },
  missing_join: {
    id: 'missing_join',
    label: 'Junção (JOIN) faltante',
    description: 'Quantidade de junções entre tabelas inferior à esperada pelo gabarito.',
  },
  missing_clause: {
    id: 'missing_clause',
    label: 'Cláusula obrigatória ausente',
    description: 'Falta de cláusulas estruturais esperadas (WHERE, GROUP BY, HAVING, ORDER BY, LIMIT, UNION, IS NULL).',
  },
  wrong_ordering: {
    id: 'wrong_ordering',
    label: 'Ordenação (ORDER BY presente) incorreta',
    description: 'ORDER BY está presente na consulta, porém os registros retornaram em ordem diferente da exigida (ex.: ASC em vez de DESC). Se o ORDER BY faltar por inteiro, aplica-se Cláusula obrigatória ausente.',
  },
  divergent_rows: {
    id: 'divergent_rows',
    label: 'Linhas divergentes na saída',
    description: 'Após execução limpa, registros divergem por erro de lógica/condição (sem dupla penalização quando já há erro estrutural descontado).',
    supportsProportional: true,
  },
  divergent_alias: {
    id: 'divergent_alias',
    label: 'Alias (AS) divergente',
    description: 'Rótulos explícitos de colunas (AS nome_alias) diferem do esperado no gabarito.',
  },
};

function buildRule(
  id: GradingCriterionId,
  enabled: boolean,
  weightPercent: number,
  countingMode: PenaltyCountingMode,
  maxDeductionPercent?: number | null
): GradingCriterionRule {
  const meta = GRADING_CRITERION_CATALOG[id];
  return {
    id,
    label: meta.label,
    description: meta.description,
    enabled,
    weightPercent,
    countingMode,
    maxDeductionPercent: maxDeductionPercent ?? null,
    supportsProportional: Boolean(meta.supportsProportional),
  };
}

export const DEFAULT_GRADING_CRITERIA_CONFIG: GradingCriteriaConfigDoc = {
  version: 2,
  profiles: {
    lenient: {
      id: 'lenient',
      label: 'Leve',
      description:
        'Valoriza o raciocínio SQL desenvolvido pelo aluno, aplica pedágios brandos (ex.: 1% único por colunas a mais) sem tetos ocultos e sem dupla penalização.',
      syntaxErrorCapPercent: null,
      wrongTableZeroRowsCapPercent: null,
      rules: [
        buildRule('wrong_verb', true, 25, 'unique'),
        buildRule('syntax_error', true, 35, 'unique'),
        buildRule('missing_or_wrong_table', true, 25, 'per_occurrence', 60),
        buildRule('extra_columns', true, 1, 'unique'),
        buildRule('missing_columns', true, 10, 'per_occurrence', 50),
        buildRule('reordered_columns', true, 0.5, 'unique'),
        buildRule('missing_or_wrong_function', true, 12, 'per_occurrence', 40),
        buildRule('missing_join', true, 15, 'per_occurrence', 45),
        buildRule('missing_clause', true, 10, 'per_occurrence', 45),
        buildRule('wrong_ordering', true, 8, 'unique'),
        buildRule('divergent_rows', true, 25, 'proportional'),
        buildRule('divergent_alias', false, 0, 'per_occurrence', 15),
      ],
    },
    normal: {
      id: 'normal',
      label: 'Normal',
      description:
        'Perfil padrão equilibrado entre estrutura SQL e fidelidade de saída, descontando exclusivamente os pedágios configurados por critério.',
      syntaxErrorCapPercent: null,
      wrongTableZeroRowsCapPercent: null,
      rules: [
        buildRule('wrong_verb', true, 35, 'unique'),
        buildRule('syntax_error', true, 45, 'unique'),
        buildRule('missing_or_wrong_table', true, 35, 'per_occurrence', 75),
        buildRule('extra_columns', true, 5, 'unique'),
        buildRule('missing_columns', true, 15, 'per_occurrence', 60),
        buildRule('reordered_columns', true, 0.5, 'unique'),
        buildRule('missing_or_wrong_function', true, 18, 'per_occurrence', 50),
        buildRule('missing_join', true, 20, 'per_occurrence', 60),
        buildRule('missing_clause', true, 15, 'per_occurrence', 60),
        buildRule('wrong_ordering', true, 12, 'unique'),
        buildRule('divergent_rows', true, 35, 'proportional'),
        buildRule('divergent_alias', false, 0, 'per_occurrence', 25),
      ],
    },
    strict: {
      id: 'strict',
      label: 'Rigoroso',
      description:
        'Exige execução limpa e saída fiel ao gabarito, aplicando pedágios mais severos por ocorrência conforme os pesos definidos.',
      syntaxErrorCapPercent: null,
      wrongTableZeroRowsCapPercent: null,
      rules: [
        buildRule('wrong_verb', true, 50, 'unique'),
        buildRule('syntax_error', true, 55, 'unique'),
        buildRule('missing_or_wrong_table', true, 45, 'per_occurrence', 85),
        buildRule('extra_columns', true, 10, 'per_occurrence', 40),
        buildRule('missing_columns', true, 25, 'per_occurrence', 75),
        buildRule('reordered_columns', true, 0.5, 'unique'),
        buildRule('missing_or_wrong_function', true, 25, 'per_occurrence', 60),
        buildRule('missing_join', true, 30, 'per_occurrence', 75),
        buildRule('missing_clause', true, 20, 'per_occurrence', 70),
        buildRule('wrong_ordering', true, 20, 'unique'),
        buildRule('divergent_rows', true, 50, 'proportional'),
        buildRule('divergent_alias', false, 0, 'per_occurrence', 35),
      ],
    },
  },
};

function clampPercent(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n * 100) / 100));
}

export function cloneGradingCriteriaConfig(cfg: GradingCriteriaConfigDoc): GradingCriteriaConfigDoc {
  return JSON.parse(JSON.stringify(cfg)) as GradingCriteriaConfigDoc;
}

/**
 * Normaliza uma configuração vinda do Firestore/formulário fazendo merge seguro com o padrão,
 * garantindo a presença dos 3 perfis e de todos os 11 critérios com valores válidos [0..100].
 */
export function normalizeGradingCriteriaConfig(
  raw?: Partial<GradingCriteriaConfigDoc> | null
): GradingCriteriaConfigDoc {
  const base = cloneGradingCriteriaConfig(DEFAULT_GRADING_CRITERIA_CONFIG);
  if (!raw || typeof raw !== 'object') return base;

  // Configurações gravadas na v1 traziam tetos herdados por padrão (65/50/35 e 15/10).
  // Na migração v1 -> v2, removemos esses tetos legados uma única vez preservando 100% dos pesos editados.
  const incomingVersion = typeof raw.version === 'number' ? raw.version : 1;
  const shouldClearLegacyV1Caps = incomingVersion < 2;

  const profileIds: AutoGradeStrictness[] = ['lenient', 'normal', 'strict'];
  for (const pid of profileIds) {
    const defProfile = base.profiles[pid];
    const rawProfile = raw.profiles?.[pid];
    if (!rawProfile || typeof rawProfile !== 'object') continue;

    if (typeof rawProfile.label === 'string' && rawProfile.label.trim()) {
      defProfile.label = rawProfile.label.trim().slice(0, 40);
    }
    if (typeof rawProfile.description === 'string' && rawProfile.description.trim()) {
      defProfile.description = rawProfile.description.trim().slice(0, 400);
    }
    if (shouldClearLegacyV1Caps || rawProfile.syntaxErrorCapPercent === null) {
      defProfile.syntaxErrorCapPercent = null;
    } else if (rawProfile.syntaxErrorCapPercent !== undefined) {
      defProfile.syntaxErrorCapPercent = clampPercent(
        rawProfile.syntaxErrorCapPercent,
        defProfile.syntaxErrorCapPercent ?? 50
      );
    }
    if (shouldClearLegacyV1Caps || rawProfile.wrongTableZeroRowsCapPercent === null) {
      defProfile.wrongTableZeroRowsCapPercent = null;
    } else if (rawProfile.wrongTableZeroRowsCapPercent !== undefined) {
      defProfile.wrongTableZeroRowsCapPercent = clampPercent(
        rawProfile.wrongTableZeroRowsCapPercent,
        defProfile.wrongTableZeroRowsCapPercent ?? 15
      );
    }

    const rawRulesMap = new Map<GradingCriterionId, Partial<GradingCriterionRule>>();
    if (Array.isArray(rawProfile.rules)) {
      rawProfile.rules.forEach((r) => {
        if (r && r.id && GRADING_CRITERION_CATALOG[r.id]) {
          rawRulesMap.set(r.id, r);
        }
      });
    }

    defProfile.rules = GRADING_CRITERIA_ORDER.map((critId) => {
      const defRule = defProfile.rules.find((r) => r.id === critId)!;
      const incoming = rawRulesMap.get(critId);
      if (!incoming) return defRule;

      const meta = GRADING_CRITERION_CATALOG[critId];
      const allowedModes: PenaltyCountingMode[] = meta.supportsProportional
        ? ['unique', 'per_occurrence', 'proportional']
        : ['unique', 'per_occurrence'];
      const mode: PenaltyCountingMode =
        incoming.countingMode && allowedModes.includes(incoming.countingMode)
          ? incoming.countingMode
          : defRule.countingMode;

      const maxCap =
        incoming.maxDeductionPercent === null
          ? null
          : incoming.maxDeductionPercent !== undefined
          ? clampPercent(incoming.maxDeductionPercent, defRule.maxDeductionPercent ?? 100)
          : defRule.maxDeductionPercent ?? null;

      return {
        ...defRule,
        enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : defRule.enabled,
        weightPercent: clampPercent(incoming.weightPercent, defRule.weightPercent),
        countingMode: mode,
        maxDeductionPercent: maxCap,
      };
    });
  }

  return {
    version: Math.max(base.version, incomingVersion),
    ...(raw.updatedAt ? { updatedAt: String(raw.updatedAt) } : {}),
    ...(raw.updatedByUid ? { updatedByUid: String(raw.updatedByUid) } : {}),
    ...(raw.updatedByName ? { updatedByName: String(raw.updatedByName) } : {}),
    ...(raw.updatedByEmail ? { updatedByEmail: String(raw.updatedByEmail) } : {}),
    profiles: base.profiles,
  };
}

export function getRuleFromProfile(
  profile: GradingProfileConfig,
  id: GradingCriterionId
): GradingCriterionRule {
  const found = profile.rules.find((r) => r.id === id);
  if (found) return found;
  return DEFAULT_GRADING_CRITERIA_CONFIG.profiles[profile.id].rules.find((r) => r.id === id)!;
}

/**
 * Calcula o percentual de desconto (0..100%) de uma regra conforme seu modo:
 * - unique: weightPercent (1x independente da quantidade de ocorrências >= 1)
 * - per_occurrence: occurrences * weightPercent (respeitando maxDeductionPercent se definido)
 * - proportional: errorRatio * weightPercent (usado para linhas divergentes)
 */
export function computeRulePenaltyPercent(
  rule: GradingCriterionRule,
  occurrences: number,
  errorRatio = 1
): number {
  if (!rule.enabled || rule.weightPercent <= 0 || occurrences <= 0) return 0;

  let rawPct = 0;
  if (rule.countingMode === 'unique') {
    rawPct = rule.weightPercent;
  } else if (rule.countingMode === 'proportional') {
    const safeRatio = Math.max(0, Math.min(1, Number.isFinite(errorRatio) ? errorRatio : 1));
    rawPct = rule.weightPercent * safeRatio;
  } else {
    rawPct = rule.weightPercent * Math.max(1, Math.round(occurrences));
  }

  if (
    rule.countingMode !== 'unique' &&
    typeof rule.maxDeductionPercent === 'number' &&
    rule.maxDeductionPercent > 0
  ) {
    rawPct = Math.min(rawPct, rule.maxDeductionPercent);
  }

  return Math.max(0, Math.min(100, Math.round(rawPct * 1000) / 1000));
}

/**
 * Calcula o valor exato de cada questão: Total da Avaliação ÷ Nº de Questões.
 */
export function computeQuestionWeight(examMaxScore: number, totalQuestions: number): number {
  const safeMax = Number.isFinite(examMaxScore) && examMaxScore > 0 ? examMaxScore : 100;
  const safeQ = Number.isFinite(totalQuestions) && totalQuestions > 0 ? totalQuestions : 1;
  return safeMax / safeQ;
}

/**
 * Formata pontuação com 1 casa decimal padrão ou 2 casas quando houver frações centesimais (ex.: 0,05 pt).
 */
export function formatScorePoints(val: number): string {
  const rounded2 = Math.round((Number.isFinite(val) ? val : 0) * 100) / 100;
  const hasHundredths = Math.round(rounded2 * 100) % 10 !== 0;
  return rounded2.toFixed(hasHundredths ? 2 : 1).replace('.', ',');
}

/**
 * Formata percentual de pedágio de forma compacta (ex.: 0,5% ou 15%).
 */
export function formatPenaltyPercent(val: number): string {
  const rounded2 = Math.round((Number.isFinite(val) ? val : 0) * 100) / 100;
  if (Number.isInteger(rounded2)) return `${rounded2}%`;
  const hasHundredths = Math.round(rounded2 * 100) % 10 !== 0;
  return `${rounded2.toFixed(hasHundredths ? 2 : 1).replace('.', ',')}%`;
}
