/**
 * print-size.js — 인쇄 해상도(dpi) 계산 규칙
 *
 * 화면도, 이미지 처리도 모르는 "숫자 규칙"만 모았어요. (crop.js, region.js와 같은 역할)
 *
 * ── dpi가 뭔가요? ──
 * dpi(dots per inch) = "1인치(2.54cm) 안에 픽셀을 몇 개 찍을지".
 * 이미지 파일 안에는 픽셀만 있고 "실제 몇 cm인지"는 없어요. dpi는 그걸 정하는 메모일 뿐이에요.
 *
 *   인쇄 크기(인치) = 픽셀 수 ÷ dpi
 *
 *   예) 가로 1000px
 *       72dpi로 인쇄하면  1000 ÷ 72  ≈ 13.9인치 ≈ 35.3cm
 *       300dpi로 인쇄하면 1000 ÷ 300 ≈  3.3인치 ≈  8.5cm
 *
 * 그래서 "72dpi → 300dpi"는 두 가지 뜻이 될 수 있어요:
 *
 *   ① 'pixels' 픽셀 그대로: 픽셀은 손대지 않고 dpi 메모만 300으로 → 인쇄 크기가 작아짐
 *      (포토샵에서 '리샘플링' 체크를 끄고 해상도를 바꾸는 것과 같아요. 화질 손실 0)
 *   ② 'print'  인쇄 크기 그대로: 35.3cm를 유지하려면 300dpi × 13.9인치 ≈ 4167px가 필요 → 픽셀을 늘림
 *      (늘린 픽셀은 주변 색을 섞어 "만든" 것이라 디테일이 생기지는 않아요. 부드럽게 커질 뿐)
 */

/** 파일에 dpi 정보가 없을 때 가정하는 값. 웹·휴대폰 이미지는 대부분 72예요. */
export const ASSUMED_DPI = 72;

/**
 * 결과가 이보다 크면 만들지 않아요. (브라우저 메모리가 부족해져요)
 * 4000만 픽셀 ≈ A2(42×59.4cm)를 300dpi로 뽑는 크기
 */
export const MAX_PIXELS = 40_000_000;
/** 브라우저 canvas 한 변의 최대 길이 (브라우저마다 다르지만 16384는 대부분 안전) */
export const MAX_SIDE = 16384;

const CM_PER_INCH = 2.54;

/**
 * 원본 정보 + 설정 → 결과를 어떤 크기로 만들지 계획
 *
 * @param {{width:number, height:number, sourceDpi:number|null}} src
 *   sourceDpi: 파일에서 읽은 dpi (없으면 null)
 * @param {{mode:'pixels'|'print', dpi:number}} opts
 * @returns {PrintPlan}
 *
 * @typedef {Object} PrintPlan
 * @property {number}  width      결과 가로 픽셀
 * @property {number}  height     결과 세로 픽셀
 * @property {number}  dpi        결과에 적을 dpi
 * @property {number}  sourceDpi  계산에 쓴 원본 dpi
 * @property {boolean} assumed    원본 dpi를 몰라서 ASSUMED_DPI로 가정했는지
 * @property {number}  scale      픽셀을 몇 배 했는지 (1이면 그대로)
 * @property {number}  widthCm    인쇄 가로 크기(cm)
 * @property {number}  heightCm   인쇄 세로 크기(cm)
 */
export function planPrint({ width, height, sourceDpi }, { mode, dpi }) {
  const assumed = !sourceDpi;
  const srcDpi = sourceDpi || ASSUMED_DPI;

  // 'print'일 때만 픽셀 수가 바뀌어요. 300 ÷ 72 ≈ 4.17배
  const scale = mode === 'print' ? dpi / srcDpi : 1;
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));

  return {
    width: w,
    height: h,
    dpi,
    sourceDpi: srcDpi,
    assumed,
    scale,
    widthCm: (w / dpi) * CM_PER_INCH,
    heightCm: (h / dpi) * CM_PER_INCH,
  };
}

/**
 * 계획한 크기가 너무 크면 이유를 문장으로 돌려줘요. 괜찮으면 null.
 * @param {PrintPlan} plan
 */
export function sizeProblem(plan) {
  const { width: w, height: h } = plan;
  if (w <= MAX_SIDE && h <= MAX_SIDE && w * h <= MAX_PIXELS) return null;
  return `결과가 너무 커요 (${w}×${h}px). '픽셀 그대로' 방식을 쓰거나 목표 해상도를 낮춰 주세요.`;
}

/** 소수점 한 자리 cm 표시: 35.27 → '35.3' */
export function formatCm(cm) {
  return cm.toFixed(1);
}
