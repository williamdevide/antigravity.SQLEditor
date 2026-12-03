// Motor puro de avaliação de alarmes e geração de alertas sonoros via Web Audio API (Admin)

export interface MonitoringAlarmInput {
  todayReads: number;
  todayWrites: number;
  todayDeletes: number;
  dailyReadLimit: number;
  dailyWriteLimit: number;
  dailyDeleteLimit: number;
  readsPerMin: number;
  healthStatus: 'online' | 'degraded' | 'offline';
  warningPct?: number; // padrão 65%
  criticalPct?: number; // padrão 85%
}

export interface MonitoringAlarmEvaluation {
  level: 'ok' | 'warning' | 'critical';
  reasons: string[];
  maxPercent: number;
}

/**
 * Avalia o nível de alarme (ok / warning / critical) com base no consumo diário,
 * taxa de pico por minuto e saúde da conexão com o Firestore.
 */
export function evaluateMonitoringAlarms(
  input: MonitoringAlarmInput
): MonitoringAlarmEvaluation {
  const warnPct = input.warningPct ?? 65;
  const critPct = input.criticalPct ?? 85;
  const reasons: string[] = [];

  const readPct = input.dailyReadLimit > 0 ? (input.todayReads / input.dailyReadLimit) * 100 : 0;
  const writePct = input.dailyWriteLimit > 0 ? (input.todayWrites / input.dailyWriteLimit) * 100 : 0;
  const deletePct = input.dailyDeleteLimit > 0 ? (input.todayDeletes / input.dailyDeleteLimit) * 100 : 0;
  const maxPercent = Math.max(readPct, writePct, deletePct);

  let level: 'ok' | 'warning' | 'critical' = 'ok';

  const escalate = (next: 'warning' | 'critical') => {
    if (next === 'critical') level = 'critical';
    else if (level === 'ok') level = 'warning';
  };

  if (input.healthStatus === 'offline') {
    escalate('critical');
    reasons.push('Banco Firestore inacessível ou desconectado (OFFLINE).');
  } else if (input.healthStatus === 'degraded') {
    escalate('warning');
    reasons.push('Latência elevada ou instabilidade detectada no Firestore.');
  }

  if (readPct >= critPct) {
    escalate('critical');
    reasons.push(`Leituras atingiram ${readPct.toFixed(1)}% da cota diária (${input.todayReads.toLocaleString('pt-BR')} / ${input.dailyReadLimit.toLocaleString('pt-BR')}).`);
  } else if (readPct >= warnPct) {
    escalate('warning');
    reasons.push(`Leituras em atenção: ${readPct.toFixed(1)}% da cota diária.`);
  }

  if (writePct >= critPct) {
    escalate('critical');
    reasons.push(`Gravações atingiram ${writePct.toFixed(1)}% da cota diária (${input.todayWrites.toLocaleString('pt-BR')} / ${input.dailyWriteLimit.toLocaleString('pt-BR')}).`);
  } else if (writePct >= warnPct) {
    escalate('warning');
    reasons.push(`Gravações em atenção: ${writePct.toFixed(1)}% da cota diária.`);
  }

  if (deletePct >= critPct) {
    escalate('critical');
    reasons.push(`Exclusões atingiram ${deletePct.toFixed(1)}% da cota diária.`);
  } else if (deletePct >= warnPct) {
    escalate('warning');
    reasons.push(`Exclusões em atenção: ${deletePct.toFixed(1)}% da cota diária.`);
  }

  if (input.readsPerMin >= 1200) {
    escalate('critical');
    reasons.push(`Pico anômalo de leituras detectado nesta sessão (${input.readsPerMin}/min).`);
  } else if (input.readsPerMin >= 450) {
    escalate('warning');
    reasons.push(`Taxa elevada de leituras recentes (${input.readsPerMin}/min).`);
  }

  return { level, reasons, maxPercent };
}

/**
 * Emite alerta sonoro via Web Audio API sem necessidade de arquivos de áudio externos.
 */
export function playAdminAlarmTone(severity: 'warning' | 'critical'): void {
  try {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const playBeep = (startOffset: number, freq: number, duration: number, gainPeak: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = severity === 'critical' ? 'sawtooth' : 'sine';
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(gainPeak, now + startOffset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    if (severity === 'critical') {
      playBeep(0.0, 880, 0.18, 0.16);
      playBeep(0.24, 988, 0.18, 0.16);
      playBeep(0.48, 880, 0.24, 0.18);
      window.setTimeout(() => {
        ctx.close().catch(() => {});
      }, 950);
    } else {
      playBeep(0.0, 660, 0.14, 0.11);
      playBeep(0.2, 740, 0.16, 0.11);
      window.setTimeout(() => {
        ctx.close().catch(() => {});
      }, 600);
    }
  } catch {
    // Navegador pode bloquear áudio antes da primeira interação do usuário
  }
}
