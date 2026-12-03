// Serviço híbrido de captura de evidências visuais durante o Modo Avaliação:
// 1) Se o aluno compartilhou a tela (getDisplayMedia), captura frame real (inclui outras abas/janelas).
// 2) Fallback silencioso: gera snapshot visual em Canvas com o estado do SQLEditor, dimensões da janela
//    e eventuais overlays de extensões de IA detectados fora do #root.

let activeScreenStream: MediaStream | null = null;
let lastScreenshotAtMs = 0;
const SCREENSHOT_MIN_INTERVAL_MS = 20_000;
const MAX_DATA_URL_LENGTH = 150_000;

export function isExamScreenCaptureActive(): boolean {
  if (!activeScreenStream) return false;
  const tracks = activeScreenStream.getVideoTracks();
  return tracks.some((t) => t.readyState === 'live' && t.enabled);
}

export async function requestExamScreenCapture(): Promise<boolean> {
  try {
    if (isExamScreenCaptureActive()) return true;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
      return false;
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: 1, max: 5 },
        width: { ideal: 1280, max: 1600 },
      },
      audio: false,
    });
    activeScreenStream = stream;
    stream.getVideoTracks().forEach((track) => {
      track.addEventListener('ended', () => {
        if (activeScreenStream === stream) {
          activeScreenStream = null;
        }
      });
    });
    return isExamScreenCaptureActive();
  } catch {
    return false;
  }
}

export function stopExamScreenCapture(): void {
  if (!activeScreenStream) return;
  try {
    activeScreenStream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {}
    });
  } finally {
    activeScreenStream = null;
  }
}

function findExternalOverlaySummary(): string[] {
  if (typeof document === 'undefined') return [];
  const findings: string[] = [];
  const children = Array.from(document.body?.children || []);
  for (const el of children) {
    if (
      el.id === 'root' ||
      el.getAttribute('data-sql-app-portal') === 'true' ||
      el.tagName === 'SCRIPT' ||
      el.tagName === 'STYLE'
    ) {
      continue;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width > 40 || rect.height > 40 || el.id || el.className) {
      findings.push(
        `<${el.tagName.toLowerCase()}> ${el.id ? '#' + el.id : ''} (${Math.round(rect.width)}x${Math.round(rect.height)})`
      );
    }
  }
  return findings.slice(0, 6);
}

async function captureFromDisplayStream(): Promise<string | null> {
  if (!activeScreenStream || !isExamScreenCaptureActive()) return null;
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = activeScreenStream;

  try {
    await video.play();
    const srcW = video.videoWidth || 1280;
    const srcH = video.videoHeight || 720;
    const targetW = Math.min(880, srcW);
    const targetH = Math.max(240, Math.round((srcH * targetW) / Math.max(1, srcW)));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, targetW, targetH);

    let quality = 0.52;
    let dataUrl = canvas.toDataURL('image/jpeg', quality);
    while (dataUrl.length > MAX_DATA_URL_LENGTH && quality > 0.22) {
      quality -= 0.1;
      dataUrl = canvas.toDataURL('image/jpeg', quality);
    }
    return dataUrl.length <= MAX_DATA_URL_LENGTH ? dataUrl : null;
  } catch {
    return null;
  } finally {
    try {
      video.pause();
      video.srcObject = null;
    } catch {}
  }
}

function captureDomEvidenceCanvas(input: {
  alertType: string;
  alertDetails: string;
  studentName: string;
  activeTabTitle: string;
  activeTabContent: string;
}): string | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 920;
    canvas.height = 520;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    // Fundo escuro de captura técnica
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 920, 520);

    // Barra superior de alerta
    ctx.fillStyle = '#7f1d1d';
    ctx.fillRect(0, 0, 920, 62);
    ctx.fillStyle = '#fecaca';
    ctx.font = 'bold 16px Arial, sans-serif';
    ctx.fillText(
      `EVIDÊNCIA ANTI-TRAPAÇA • ${input.alertType.toUpperCase()} • ${new Date().toLocaleString('pt-BR')}`,
      18,
      26
    );
    ctx.fillStyle = '#fde68a';
    ctx.font = '12px Arial, sans-serif';
    ctx.fillText(
      `Aluno: ${input.studentName || 'Aluno'} | Aba ativa: ${input.activeTabTitle || 'Script'} | Janela: ${window.innerWidth}x${window.innerHeight} (tela externa ${window.outerWidth}x${window.outerHeight})`,
      18,
      48
    );

    // Motivo do alerta
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(16, 76, 888, 52);
    ctx.strokeStyle = '#ef4444';
    ctx.strokeRect(16, 76, 888, 52);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 12px Arial, sans-serif';
    ctx.fillText('Ocorrência:', 26, 97);
    ctx.font = '12px Arial, sans-serif';
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText((input.alertDetails || '').slice(0, 118), 102, 97);

    const overlays = findExternalOverlaySummary();
    ctx.fillStyle = overlays.length > 0 ? '#fca5a5' : '#94a3b8';
    ctx.font = '11px monospace';
    ctx.fillText(
      overlays.length > 0
        ? `Elementos externos no DOM: ${overlays.join(' | ').slice(0, 105)}`
        : `Foco documento: ${document.hasFocus() ? 'SIM' : 'NÃO'} | Guia oculta: ${document.hidden ? 'SIM' : 'NÃO'}`,
      26,
      117
    );

    // Painel com snapshot visual do código SQL na tela
    ctx.fillStyle = '#020617';
    ctx.fillRect(16, 142, 888, 360);
    ctx.strokeStyle = '#334155';
    ctx.strokeRect(16, 142, 888, 360);

    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 11px monospace';
    ctx.fillText(`ESTADO DO CÓDIGO NA ABA (${input.activeTabTitle || 'Prova'})`, 28, 162);

    const lines = (input.activeTabContent || '-- (vazio)').split('\n').slice(0, 20);
    ctx.font = '12px monospace';
    lines.forEach((line, i) => {
      const y = 186 + i * 16;
      ctx.fillStyle = '#475569';
      ctx.fillText(String(i + 1).padStart(2, '0'), 28, y);
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(line.slice(0, 110), 56, y);
    });

    const dataUrl = canvas.toDataURL('image/jpeg', 0.58);
    return dataUrl.length <= MAX_DATA_URL_LENGTH ? dataUrl : null;
  } catch {
    return null;
  }
}

export async function captureExamEvidenceScreenshot(input: {
  alertType: string;
  alertDetails: string;
  studentName: string;
  activeTabTitle: string;
  activeTabContent: string;
  force?: boolean;
}): Promise<{
  screenshotDataUrl: string | null;
  screenshotSource: 'screen_share' | 'dom_canvas' | null;
}> {
  if (typeof document === 'undefined') {
    return { screenshotDataUrl: null, screenshotSource: null };
  }

  const now = Date.now();
  if (!input.force && now - lastScreenshotAtMs < SCREENSHOT_MIN_INTERVAL_MS) {
    return { screenshotDataUrl: null, screenshotSource: null };
  }
  lastScreenshotAtMs = now;

  if (isExamScreenCaptureActive()) {
    const screenImg = await captureFromDisplayStream();
    if (screenImg) {
      return { screenshotDataUrl: screenImg, screenshotSource: 'screen_share' };
    }
  }

  const domImg = captureDomEvidenceCanvas(input);
  if (domImg) {
    return { screenshotDataUrl: domImg, screenshotSource: 'dom_canvas' };
  }
  return { screenshotDataUrl: null, screenshotSource: null };
}
