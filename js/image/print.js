/**
 * image/print.js — 인쇄용 변환의 전체 흐름 (화면은 몰라요)
 *
 *   ① 원본 열기 + 파일에 적힌 dpi 읽기          canvas.js · dpi.js
 *   ② 결과 크기 정하기                           print-size.js
 *   ③ 그 크기로 그리기 (투명한 곳은 흰색으로)     canvas.js
 *   ④ 픽셀을 일꾼(Worker)에게 보내기              → print-worker.js
 *        RGB → CMYK → TIFF/JPG 저장 + 인쇄 색 미리보기
 *   ⑤ 결과를 Output 모양으로 정리                (store.js의 Output 참고)
 *
 * canvas는 Worker 안에서 쓰기 번거로워서 ①~③은 여기서, 무거운 ④만 Worker에서 해요.
 */
import { loadBitmap, draw, resize, toBlob } from './canvas.js';
import { readDpi } from './dpi.js';
import { planPrint, sizeProblem, formatCm } from '../print-size.js';

/** 인쇄 색 미리보기의 최대 크기 (화면에서 볼 용도라 작아도 충분해요) */
const PREVIEW_MAX = 2000;

const FORMAT = {
  tiff: { type: 'image/tiff', ext: 'tif' },
  jpeg: { type: 'image/jpeg', ext: 'jpg' },
};

// ─────────────────────────────────────────────
// Worker와 대화하기
// ─────────────────────────────────────────────

/**
 * Worker는 처음 필요할 때 한 번만 만들어서 계속 써요. (만들 때마다 lcms를 다시 불러오면 느려요)
 * 편지마다 번호(id)를 붙여서, 돌아온 답장이 어느 작업 것인지 찾아요.
 */
let worker = null;
let nextId = 1;
const pending = new Map(); // id → { resolve, reject, onProgress }

function getWorker() {
  if (worker) return worker;
  // new URL(…, import.meta.url): "이 파일 기준 상대 경로"를 완전한 주소로 바꿔줘요
  worker = new Worker(new URL('./print-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const { id, progress, error, userMessage, ...result } = e.data;
    const job = pending.get(id);
    if (!job) return;
    if (progress) return job.onProgress(progress);
    pending.delete(id);
    if (error) job.reject(Object.assign(new Error(error), { userMessage }));
    else job.resolve(result);
  };
  // Worker 파일 자체를 못 불러온 경우 (오래된 브라우저 등): 기다리던 작업을 모두 실패 처리
  worker.onerror = (e) => {
    e.preventDefault();
    const err = Object.assign(new Error(e.message || 'worker failed'), {
      userMessage: '변환 엔진을 불러오지 못했어요. 새로고침하거나 최신 브라우저로 열어 주세요.',
    });
    pending.forEach((job) => job.reject(err));
    pending.clear();
    worker = null; // 다음에 다시 만들어 보게
  };
  return worker;
}

/** 작업 하나를 보내고 결과를 Promise로 받아요 */
function runInWorker(job, transfer, onProgress) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    getWorker().postMessage({ ...job, id }, transfer);
  });
}

// ─────────────────────────────────────────────
// 프로파일 파일 불러오기
// ─────────────────────────────────────────────

/** 내장 프로파일은 한 번 내려받으면 기억해요 */
const profileCache = new Map();

/**
 * @param {import('../ui/print-settings.js').ProfileChoice} p
 * @returns {Promise<ArrayBuffer>}
 */
async function profileBytes(p) {
  if (p.bytes) return p.bytes; // 사용자가 직접 넣은 파일
  if (!profileCache.has(p.url)) {
    const res = await fetch(p.url);
    if (!res.ok) throw userError('ICC 프로파일 파일을 불러오지 못했어요.');
    profileCache.set(p.url, await res.arrayBuffer());
  }
  return profileCache.get(p.url);
}

// ─────────────────────────────────────────────
// 전체 흐름
// ─────────────────────────────────────────────

/**
 * @param {File} file
 * @param {import('../ui/print-settings.js').PrintSettings} settings
 * @param {{signal: AbortSignal, report: (msg:string) => void}} ctx
 * @returns {Promise<{outputs: Omit<import('../store.js').Output,'url'|'previewUrl'>[], info: string}>}
 */
export async function convertForPrint(file, settings, { signal, report }) {
  // ① 열기 + dpi 읽기 (두 작업은 서로 상관없어서 Promise.all로 동시에)
  report('원본 읽는 중…');
  const [bitmap, sourceDpi] = await Promise.all([loadBitmap(file), readDpi(file)]);

  // ② 크기 계획
  const plan = planPrint({ width: bitmap.width, height: bitmap.height, sourceDpi }, settings);
  const problem = sizeProblem(plan);
  if (problem) { bitmap.close?.(); throw userError(problem); }

  // ③ 그리기. 줄일 때는 고품질 축소(resize), 늘릴 때는 한 번에 그려요.
  //    opaque = true: CMYK에는 투명이 없어서 투명한 곳을 흰 종이색으로 채워요
  report(plan.scale > 1 ? `픽셀 늘리는 중… (×${plan.scale.toFixed(2)})` : '준비 중…');
  const { width: w, height: h } = plan;
  const source = plan.scale < 1 ? resize(bitmap, w, h) : bitmap;
  const canvas = draw(source, w, h, true);
  bitmap.close?.();

  const rgba = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  const pScale = Math.min(1, PREVIEW_MAX / Math.max(w, h));
  const pw = Math.max(1, Math.round(w * pScale));
  const ph = Math.max(1, Math.round(h * pScale));
  const small = pScale < 1 ? resize(canvas, pw, ph) : canvas;
  const previewRgba = small.getContext('2d').getImageData(0, 0, pw, ph).data;
  canvas.width = canvas.height = 0; // 큰 canvas 메모리를 바로 돌려줘요

  if (signal.aborted) throw new DOMException('삭제됨', 'AbortError');

  // ④ Worker에게 맡기기. rgba.buffer를 transfer 목록에 넣으면 복사 없이 넘어가요.
  report('색 변환 엔진 준비 중…');
  const bytes = await profileBytes(settings.profile);
  const { files, proof } = await runInWorker({
    width: w,
    height: h,
    rgba: rgba.buffer,
    preview: { width: pw, height: ph, rgba: previewRgba.buffer },
    dpi: plan.dpi,
    profile: { key: settings.profile.key, bytes },
    intent: settings.intent,
    formats: settings.formats,
    quality: settings.quality,
  }, [rgba.buffer, previewRgba.buffer], report);

  // ⑤ 인쇄 색 미리보기를 이미지 파일로 (CMYK 파일은 브라우저가 못 보여주는 경우가 많아서)
  const pc = document.createElement('canvas');
  pc.width = pw;
  pc.height = ph;
  pc.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(proof), pw, ph), 0, 0);
  const previewBlob = await toBlob(pc, 'image/jpeg', 0.92);

  const base = file.name.replace(/\.[^.]+$/, '') || 'image';
  const outputs = files.map(({ format, blob }) => ({
    type: FORMAT[format].type,
    blob,
    name: `${base}_${plan.dpi}dpi_CMYK.${FORMAT[format].ext}`,
    width: w,
    height: h,
    fellBack: false,
    previewBlob,
  }));
  return { outputs, info: describe(plan, settings) };
}

/**
 * 결과 설명 한 줄
 * 예) '300dpi · 인쇄 크기 35.3×26.5cm · Japan Color 2001 Coated · 원본 72dpi(정보 없음) → 픽셀 4.17배'
 */
function describe(plan, settings) {
  const src = `원본 ${plan.sourceDpi}dpi${plan.assumed ? '(정보 없어 72로 봄)' : ''}`;
  const change = plan.scale === 1 ? `${src} → 픽셀 그대로` : `${src} → 픽셀 ${plan.scale.toFixed(2)}배`;
  return [
    `${plan.dpi}dpi`,
    `인쇄 크기 ${formatCm(plan.widthCm)}×${formatCm(plan.heightCm)}cm`,
    settings.profile.label,
    change,
  ].join(' · ');
}

function userError(msg) {
  return Object.assign(new Error(msg), { userMessage: msg });
}
