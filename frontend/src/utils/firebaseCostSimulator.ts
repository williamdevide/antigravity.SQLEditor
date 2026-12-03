import type { FirestoreDailyMetricsDoc } from '../types';

/**
 * Tabela oficial de preços do Cloud Firestore Standard Edition (região nam5 - US Multi-Region).
 * Valores em USD e cotas gratuitas diárias do plano Spark (reset às 05:00 BRT / meia-noite Pacific).
 */
export const FIRESTORE_NAM5_PRICING = {
  region: 'nam5 (US Multi-Region)',
  edition: 'Cloud Firestore Standard',
  readPer100kUsd: 0.06,
  writePer100kUsd: 0.18,
  deletePer100kUsd: 0.02,
  storagePerGibMonthUsd: 0.18,
  freeDailyReads: 50_000,
  freeDailyWrites: 20_000,
  freeDailyDeletes: 20_000,
  freeStorageGib: 1,
} as const;

/** Taxas calibradas de consumo real do SQLEditor após otimizações de Prompt 70 (índices, cache TTL, multiplexer e 0 telemetria). */
export const SQLEDITOR_OPERATION_RATES = {
  lessonHoursPerSession: 3,
  lessonBootReads: 22, // índice filtrado em savedScripts + boot único em AuthContext + cache TTL
  lessonHourlyWrites: 22, // 20 presença (180s) + 2 scripts/chat (0 gravações de telemetria em alunos)
  lessonHourlyBaseReads: 12, // multiplexer de listeners + alertas/logs sob demanda
  lessonChatMsgsPerHour: 2,
  examBootReads: 16, // consulta filtrada sem baixar entregas antigas
  examBootWrites: 2,
  examHourlyReads: 96, // presença multiplexada + mirror 60s
  examHourlyWrites: 65, // 20 presença + 45 mirror 60s (0 gravações de telemetria)
  examSubmissionReads: 8, // listener de entregas filtrado por category == 'exam_submission'
  examSubmissionWrites: 6,
  examSubmissionDeletes: 2,
  examSubmissionStorageMb: 0.008, // ~8 KB
  alertReadCost: 1,
  alertWriteCost: 1,
  alertStorageMb: 0.045, // ~45 KB (print/payload)
} as const;

export type SimulatorPresetId =
  | 'normal_day'
  | 'single_exam'
  | 'exam_week'
  | 'peak_simultaneous';

export type PlanRecommendation = 'spark_ok' | 'spark_watch' | 'upgrade_blaze';

export type PeakRiskLevel = 'low' | 'moderate' | 'high';

export interface BlazeDayCostBreakdown {
  reads: number;
  writes: number;
  deletes: number;
  billableReads: number;
  billableWrites: number;
  billableDeletes: number;
  readsUsd: number;
  writesUsd: number;
  deletesUsd: number;
  totalUsd: number;
  totalBrl: number;
  exceedsSpark: boolean;
}

export interface RealUsageProjection {
  hasData: boolean;
  daysSampled: number;
  todayReads: number;
  todayWrites: number;
  todayDeletes: number;
  peakHourKey: string;
  peakHourReads: number;
  peakHourWrites: number;
  peakReadsPerMin: number;
  peakWritesPerMin: number;
  avgDailyReads: number;
  avgDailyWrites: number;
  avgDailyDeletes: number;
  peakDayDateKey: string | null;
  peakDayReads: number;
  peakDayWrites: number;
  todayBlazeCost: BlazeDayCostBreakdown;
  projectedMonthlyReads: number;
  projectedMonthlyWrites: number;
  projectedMonthlyDeletes: number;
  projectedMonthlyUsd: number;
  projectedMonthlyBrl: number;
  recommendedPlan: PlanRecommendation;
}

export interface SimulatorInput {
  studentsPerClass: number;
  classesInLessonPerDay: number;
  classesInExamPerDay: number;
  simultaneousExamClassesAtPeak: number;
  examDurationHours: number;
  alertsPerStudent: number;
  schoolDaysPerMonth: number;
  examDaysPerMonth: number;
  usdToBrl: number;
}

export interface SimulatorResult {
  presetUsed?: SimulatorPresetId;
  dailyPeak: {
    reads: number;
    writes: number;
    deletes: number;
    storageMb: number;
    readsSparkPct: number;
    writesSparkPct: number;
    deletesSparkPct: number;
    maxSparkPct: number;
    blazeCost: BlazeDayCostBreakdown;
  };
  normalDay: {
    reads: number;
    writes: number;
    deletes: number;
    blazeCost: BlazeDayCostBreakdown;
  };
  peakHour: {
    concurrentExamStudents: number;
    readsPerHour: number;
    writesPerHour: number;
    readsPerMin: number;
    writesPerMin: number;
    riskLevel: PeakRiskLevel;
  };
  monthly: {
    totalReads: number;
    totalWrites: number;
    totalDeletes: number;
    estimatedStorageMb: number;
    billableStorageUsd: number;
    blazeTotalUsd: number;
    blazeTotalBrl: number;
    sparkCostUsd: number;
    sparkBlockedRisk: boolean;
  };
  recommendation: PlanRecommendation;
  recommendationReason: string;
}

export const SIMULATOR_PRESETS: Record<
  SimulatorPresetId,
  { label: string; description: string; input: SimulatorInput }
> = {
  normal_day: {
    label: 'Dia Comum (Aulas)',
    description: '4 turmas em aula prática normal sem avaliação ativa.',
    input: {
      studentsPerClass: 32,
      classesInLessonPerDay: 4,
      classesInExamPerDay: 0,
      simultaneousExamClassesAtPeak: 0,
      examDurationHours: 2,
      alertsPerStudent: 0,
      schoolDaysPerMonth: 22,
      examDaysPerMonth: 0,
      usdToBrl: 5.8,
    },
  },
  single_exam: {
    label: '1 Prova na Turma',
    description: '1 turma realizando avaliação + 3 turmas em aula no dia.',
    input: {
      studentsPerClass: 32,
      classesInLessonPerDay: 3,
      classesInExamPerDay: 1,
      simultaneousExamClassesAtPeak: 1,
      examDurationHours: 2,
      alertsPerStudent: 2,
      schoolDaysPerMonth: 22,
      examDaysPerMonth: 4,
      usdToBrl: 5.8,
    },
  },
  exam_week: {
    label: 'Semana de Provas',
    description: '3 provas no dia (2 simultâneas no pico) + 2 turmas em aula.',
    input: {
      studentsPerClass: 34,
      classesInLessonPerDay: 2,
      classesInExamPerDay: 3,
      simultaneousExamClassesAtPeak: 2,
      examDurationHours: 2,
      alertsPerStudent: 3,
      schoolDaysPerMonth: 22,
      examDaysPerMonth: 8,
      usdToBrl: 5.8,
    },
  },
  peak_simultaneous: {
    label: 'Pico Máximo (Simulado)',
    description: '4 turmas fazendo avaliação exatamente no mesmo horário de pico.',
    input: {
      studentsPerClass: 36,
      classesInLessonPerDay: 2,
      classesInExamPerDay: 4,
      simultaneousExamClassesAtPeak: 4,
      examDurationHours: 2.5,
      alertsPerStudent: 4,
      schoolDaysPerMonth: 22,
      examDaysPerMonth: 6,
      usdToBrl: 5.8,
    },
  },
};

export const DEFAULT_SIMULATOR_INPUT: SimulatorInput = {
  ...SIMULATOR_PRESETS.single_exam.input,
};

function sanitizeNonNegative(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

/**
 * Calcula o custo diário excedente no plano Blaze com base na tabela nam5 (em USD e BRL).
 */
export function calculateBlazeDayCost(
  reads: number,
  writes: number,
  deletes: number,
  usdToBrl = 5.8
): BlazeDayCostBreakdown {
  const safeReads = Math.round(sanitizeNonNegative(reads));
  const safeWrites = Math.round(sanitizeNonNegative(writes));
  const safeDeletes = Math.round(sanitizeNonNegative(deletes));
  const rate = Math.max(0.1, sanitizeNonNegative(usdToBrl, 5.8));

  const billableReads = Math.max(0, safeReads - FIRESTORE_NAM5_PRICING.freeDailyReads);
  const billableWrites = Math.max(0, safeWrites - FIRESTORE_NAM5_PRICING.freeDailyWrites);
  const billableDeletes = Math.max(0, safeDeletes - FIRESTORE_NAM5_PRICING.freeDailyDeletes);

  const readsUsd = (billableReads / 100_000) * FIRESTORE_NAM5_PRICING.readPer100kUsd;
  const writesUsd = (billableWrites / 100_000) * FIRESTORE_NAM5_PRICING.writePer100kUsd;
  const deletesUsd = (billableDeletes / 100_000) * FIRESTORE_NAM5_PRICING.deletePer100kUsd;

  const totalUsd = readsUsd + writesUsd + deletesUsd;
  const totalBrl = totalUsd * rate;

  return {
    reads: safeReads,
    writes: safeWrites,
    deletes: safeDeletes,
    billableReads,
    billableWrites,
    billableDeletes,
    readsUsd,
    writesUsd,
    deletesUsd,
    totalUsd,
    totalBrl,
    exceedsSpark:
      safeReads > FIRESTORE_NAM5_PRICING.freeDailyReads ||
      safeWrites > FIRESTORE_NAM5_PRICING.freeDailyWrites ||
      safeDeletes > FIRESTORE_NAM5_PRICING.freeDailyDeletes,
  };
}

/**
 * Estima pico horário atual, médias dos últimos 15 dias e projeção mensal real no Blaze.
 */
export function estimateRealUsageProjection(
  todayMetrics: FirestoreDailyMetricsDoc | null,
  last15Days: FirestoreDailyMetricsDoc[],
  usdToBrl = 5.8
): RealUsageProjection {
  const todayReads = Math.round(sanitizeNonNegative(todayMetrics?.reads ?? 0));
  const todayWrites = Math.round(sanitizeNonNegative(todayMetrics?.writes ?? 0));
  const todayDeletes = Math.round(sanitizeNonNegative(todayMetrics?.deletes ?? 0));

  // Localiza a hora de maior consumo do dia atual
  let peakHourKey = '--';
  let peakHourReads = 0;
  let peakHourWrites = 0;

  if (todayMetrics?.hours) {
    for (const [hourKey, bucket] of Object.entries(todayMetrics.hours)) {
      const hReads = sanitizeNonNegative(bucket?.reads ?? 0);
      const hWrites = sanitizeNonNegative(bucket?.writes ?? 0);
      if (
        hReads > peakHourReads ||
        (hReads === peakHourReads && hWrites > peakHourWrites)
      ) {
        peakHourKey = `${hourKey}h`;
        peakHourReads = Math.round(hReads);
        peakHourWrites = Math.round(hWrites);
      }
    }
  }

  const validDays = (last15Days || []).filter(
    (d) =>
      sanitizeNonNegative(d.reads) > 0 ||
      sanitizeNonNegative(d.writes) > 0 ||
      sanitizeNonNegative(d.deletes) > 0
  );

  const sampleSource =
    validDays.length > 0
      ? validDays
      : todayMetrics && (todayReads > 0 || todayWrites > 0 || todayDeletes > 0)
      ? [todayMetrics]
      : [];

  const daysSampled = sampleSource.length;
  const sumReads = sampleSource.reduce((acc, d) => acc + sanitizeNonNegative(d.reads), 0);
  const sumWrites = sampleSource.reduce((acc, d) => acc + sanitizeNonNegative(d.writes), 0);
  const sumDeletes = sampleSource.reduce((acc, d) => acc + sanitizeNonNegative(d.deletes), 0);

  const avgDailyReads = daysSampled > 0 ? Math.round(sumReads / daysSampled) : 0;
  const avgDailyWrites = daysSampled > 0 ? Math.round(sumWrites / daysSampled) : 0;
  const avgDailyDeletes = daysSampled > 0 ? Math.round(sumDeletes / daysSampled) : 0;

  let peakDayDateKey: string | null = null;
  let peakDayReads = 0;
  let peakDayWrites = 0;
  for (const day of sampleSource) {
    const r = sanitizeNonNegative(day.reads);
    const w = sanitizeNonNegative(day.writes);
    if (r + w * 2 > peakDayReads + peakDayWrites * 2) {
      peakDayDateKey = day.dateKey;
      peakDayReads = Math.round(r);
      peakDayWrites = Math.round(w);
    }
  }

  const todayBlazeCost = calculateBlazeDayCost(
    todayReads,
    todayWrites,
    todayDeletes,
    usdToBrl
  );

  // Soma o custo real excedente dia a dia e projeta para um ciclo de 30 dias
  let sampleBlazeUsd = 0;
  for (const day of sampleSource) {
    sampleBlazeUsd += calculateBlazeDayCost(
      day.reads,
      day.writes,
      day.deletes,
      usdToBrl
    ).totalUsd;
  }

  const projectedMonthlyUsd =
    daysSampled > 0 ? (sampleBlazeUsd / daysSampled) * 30 : 0;
  const rate = Math.max(0.1, sanitizeNonNegative(usdToBrl, 5.8));
  const projectedMonthlyBrl = projectedMonthlyUsd * rate;

  const peakPct = Math.max(
    (Math.max(todayReads, peakDayReads) / FIRESTORE_NAM5_PRICING.freeDailyReads) * 100,
    (Math.max(todayWrites, peakDayWrites) / FIRESTORE_NAM5_PRICING.freeDailyWrites) * 100
  );

  let recommendedPlan: PlanRecommendation = 'spark_ok';
  if (
    todayBlazeCost.exceedsSpark ||
    peakDayReads > FIRESTORE_NAM5_PRICING.freeDailyReads ||
    peakDayWrites > FIRESTORE_NAM5_PRICING.freeDailyWrites
  ) {
    recommendedPlan = 'upgrade_blaze';
  } else if (peakPct >= 75) {
    recommendedPlan = 'spark_watch';
  }

  return {
    hasData: daysSampled > 0 || todayReads > 0 || todayWrites > 0,
    daysSampled,
    todayReads,
    todayWrites,
    todayDeletes,
    peakHourKey,
    peakHourReads,
    peakHourWrites,
    peakReadsPerMin: Math.round(peakHourReads / 60),
    peakWritesPerMin: Math.round(peakHourWrites / 60),
    avgDailyReads,
    avgDailyWrites,
    avgDailyDeletes,
    peakDayDateKey,
    peakDayReads,
    peakDayWrites,
    todayBlazeCost,
    projectedMonthlyReads: avgDailyReads * 30,
    projectedMonthlyWrites: avgDailyWrites * 30,
    projectedMonthlyDeletes: avgDailyDeletes * 30,
    projectedMonthlyUsd,
    projectedMonthlyBrl,
    recommendedPlan,
  };
}

function calculateLessonClassOperations(studentsPerClass: number) {
  const hours = SQLEDITOR_OPERATION_RATES.lessonHoursPerSession;
  const chatReadsPerHour =
    SQLEDITOR_OPERATION_RATES.lessonChatMsgsPerHour * (studentsPerClass + 1);
  const readsPerStudent =
    SQLEDITOR_OPERATION_RATES.lessonBootReads +
    hours * (SQLEDITOR_OPERATION_RATES.lessonHourlyBaseReads + chatReadsPerHour);
  const writesPerStudent = hours * SQLEDITOR_OPERATION_RATES.lessonHourlyWrites;
  return {
    reads: Math.round(studentsPerClass * readsPerStudent),
    writes: Math.round(studentsPerClass * writesPerStudent),
    deletes: 0,
  };
}

function calculateExamClassOperations(
  studentsPerClass: number,
  examDurationHours: number,
  alertsPerStudent: number
) {
  const readsPerStudent =
    SQLEDITOR_OPERATION_RATES.examBootReads +
    examDurationHours * SQLEDITOR_OPERATION_RATES.examHourlyReads +
    alertsPerStudent * SQLEDITOR_OPERATION_RATES.alertReadCost +
    SQLEDITOR_OPERATION_RATES.examSubmissionReads;

  const writesPerStudent =
    SQLEDITOR_OPERATION_RATES.examBootWrites +
    examDurationHours * SQLEDITOR_OPERATION_RATES.examHourlyWrites +
    alertsPerStudent * SQLEDITOR_OPERATION_RATES.alertWriteCost +
    SQLEDITOR_OPERATION_RATES.examSubmissionWrites;

  const deletesPerStudent = SQLEDITOR_OPERATION_RATES.examSubmissionDeletes;

  const storageMbPerStudent =
    SQLEDITOR_OPERATION_RATES.examSubmissionStorageMb +
    alertsPerStudent * SQLEDITOR_OPERATION_RATES.alertStorageMb;

  return {
    reads: Math.round(studentsPerClass * readsPerStudent),
    writes: Math.round(studentsPerClass * writesPerStudent),
    deletes: Math.round(studentsPerClass * deletesPerStudent),
    storageMb: studentsPerClass * storageMbPerStudent,
  };
}

/**
 * Executa a simulação completa do cenário escolar (dia comum, dia de prova, hora de pico simultâneo e mês).
 */
export function simulateFirebaseScenario(input: SimulatorInput): SimulatorResult {
  const studentsPerClass = Math.max(1, Math.round(sanitizeNonNegative(input.studentsPerClass, 30)));
  const classesInLessonPerDay = Math.round(sanitizeNonNegative(input.classesInLessonPerDay, 0));
  const classesInExamPerDay = Math.round(sanitizeNonNegative(input.classesInExamPerDay, 0));
  const simultaneousExamClassesAtPeak = Math.min(
    Math.max(0, Math.round(sanitizeNonNegative(input.simultaneousExamClassesAtPeak, 0))),
    Math.max(classesInExamPerDay, Math.round(sanitizeNonNegative(input.simultaneousExamClassesAtPeak, 0)))
  );
  const examDurationHours = Math.max(0.5, sanitizeNonNegative(input.examDurationHours, 2));
  const alertsPerStudent = sanitizeNonNegative(input.alertsPerStudent, 0);
  const schoolDaysPerMonth = Math.min(31, Math.max(1, Math.round(sanitizeNonNegative(input.schoolDaysPerMonth, 22))));
  const examDaysPerMonth = Math.min(
    schoolDaysPerMonth,
    Math.round(sanitizeNonNegative(input.examDaysPerMonth, 0))
  );
  const usdToBrl = Math.max(0.1, sanitizeNonNegative(input.usdToBrl, 5.8));

  const lessonOps = calculateLessonClassOperations(studentsPerClass);
  const examOps = calculateExamClassOperations(
    studentsPerClass,
    examDurationHours,
    alertsPerStudent
  );

  // Dia normal (somente aulas regulares)
  const normalReads = classesInLessonPerDay * lessonOps.reads;
  const normalWrites = classesInLessonPerDay * lessonOps.writes;
  const normalDeletes = 0;
  const normalCost = calculateBlazeDayCost(normalReads, normalWrites, normalDeletes, usdToBrl);

  // Dia de pico (aulas regulares + provas do dia)
  const peakReads = normalReads + classesInExamPerDay * examOps.reads;
  const peakWrites = normalWrites + classesInExamPerDay * examOps.writes;
  const peakDeletes = classesInExamPerDay * examOps.deletes;
  const peakStorageMb = classesInExamPerDay * examOps.storageMb;

  const readsSparkPct = (peakReads / FIRESTORE_NAM5_PRICING.freeDailyReads) * 100;
  const writesSparkPct = (peakWrites / FIRESTORE_NAM5_PRICING.freeDailyWrites) * 100;
  const deletesSparkPct = (peakDeletes / FIRESTORE_NAM5_PRICING.freeDailyDeletes) * 100;
  const maxSparkPct = Math.max(readsSparkPct, writesSparkPct, deletesSparkPct);
  const peakBlazeCost = calculateBlazeDayCost(peakReads, peakWrites, peakDeletes, usdToBrl);

  // Análise de hora de pico simultâneo (pior janela de 60 minutos: abertura + 1h ativa + submissões)
  const concurrentExamStudents = simultaneousExamClassesAtPeak * studentsPerClass;
  const activeLessonClassesAtSameHour = Math.min(classesInLessonPerDay, 1);
  const concurrentLessonStudents = activeLessonClassesAtSameHour * studentsPerClass;

  const peakHourExamReads =
    concurrentExamStudents *
    (SQLEDITOR_OPERATION_RATES.examBootReads +
      SQLEDITOR_OPERATION_RATES.examHourlyReads +
      alertsPerStudent * 0.5 +
      SQLEDITOR_OPERATION_RATES.examSubmissionReads * 0.5);
  const peakHourExamWrites =
    concurrentExamStudents *
    (SQLEDITOR_OPERATION_RATES.examBootWrites +
      SQLEDITOR_OPERATION_RATES.examHourlyWrites +
      alertsPerStudent * 0.5 +
      SQLEDITOR_OPERATION_RATES.examSubmissionWrites * 0.5);

  const peakHourLessonReads =
    concurrentLessonStudents *
    (SQLEDITOR_OPERATION_RATES.lessonHourlyBaseReads +
      SQLEDITOR_OPERATION_RATES.lessonChatMsgsPerHour * (studentsPerClass + 1));
  const peakHourLessonWrites =
    concurrentLessonStudents * SQLEDITOR_OPERATION_RATES.lessonHourlyWrites;

  const peakHourReads = Math.round(peakHourExamReads + peakHourLessonReads);
  const peakHourWrites = Math.round(peakHourExamWrites + peakHourLessonWrites);
  const peakReadsPerMin = Math.round(peakHourReads / 60);
  const peakWritesPerMin = Math.round(peakHourWrites / 60);

  let peakRiskLevel: PeakRiskLevel = 'low';
  if (peakReadsPerMin >= 450 || maxSparkPct >= 90) {
    peakRiskLevel = 'high';
  } else if (peakReadsPerMin >= 200 || maxSparkPct >= 65) {
    peakRiskLevel = 'moderate';
  }

  // Consolidação mensal
  const regularDaysPerMonth = Math.max(0, schoolDaysPerMonth - examDaysPerMonth);
  const monthlyReads = regularDaysPerMonth * normalReads + examDaysPerMonth * peakReads;
  const monthlyWrites = regularDaysPerMonth * normalWrites + examDaysPerMonth * peakWrites;
  const monthlyDeletes = regularDaysPerMonth * normalDeletes + examDaysPerMonth * peakDeletes;
  const estimatedStorageMb = examDaysPerMonth * peakStorageMb;
  const billableStorageGib = Math.max(
    0,
    estimatedStorageMb / 1024 - FIRESTORE_NAM5_PRICING.freeStorageGib
  );
  const billableStorageUsd =
    billableStorageGib * FIRESTORE_NAM5_PRICING.storagePerGibMonthUsd;

  const blazeTotalUsd =
    regularDaysPerMonth * normalCost.totalUsd +
    examDaysPerMonth * peakBlazeCost.totalUsd +
    billableStorageUsd;
  const blazeTotalBrl = blazeTotalUsd * usdToBrl;
  const sparkBlockedRisk = peakBlazeCost.exceedsSpark || normalCost.exceedsSpark;

  let recommendation: PlanRecommendation = 'spark_ok';
  let recommendationReason =
    'Cenário folgado dentro das cotas gratuitas diárias do Spark (50k leituras / 20k gravações).';

  if (sparkBlockedRisk) {
    recommendation = 'upgrade_blaze';
    recommendationReason =
      'O pico diário ultrapassa o limite gratuito do Spark e pode bloquear alunos na prova. Migre para Blaze com alerta de orçamento.';
  } else if (maxSparkPct >= 75 || peakRiskLevel === 'high') {
    recommendation = 'spark_watch';
    recommendationReason =
      'Uso acima de 75% da cota gratuita nos dias de prova. Recomenda-se configurar alerta ou ativar Blaze como margem de segurança.';
  }

  return {
    dailyPeak: {
      reads: peakReads,
      writes: peakWrites,
      deletes: peakDeletes,
      storageMb: peakStorageMb,
      readsSparkPct,
      writesSparkPct,
      deletesSparkPct,
      maxSparkPct,
      blazeCost: peakBlazeCost,
    },
    normalDay: {
      reads: normalReads,
      writes: normalWrites,
      deletes: normalDeletes,
      blazeCost: normalCost,
    },
    peakHour: {
      concurrentExamStudents,
      readsPerHour: peakHourReads,
      writesPerHour: peakHourWrites,
      readsPerMin: peakReadsPerMin,
      writesPerMin: peakWritesPerMin,
      riskLevel: peakRiskLevel,
    },
    monthly: {
      totalReads: monthlyReads,
      totalWrites: monthlyWrites,
      totalDeletes: monthlyDeletes,
      estimatedStorageMb,
      billableStorageUsd,
      blazeTotalUsd,
      blazeTotalBrl,
      sparkCostUsd: 0,
      sparkBlockedRisk,
    },
    recommendation,
    recommendationReason,
  };
}
