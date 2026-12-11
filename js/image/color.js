/**
 * image/color.js — RGB → CMYK 색 변환 (ICC 프로파일 사용)
 *
 * ── 왜 공식 하나로 못 바꿀까요? ──
 * 모니터는 빛(RGB)을 더해서 색을 만들고, 인쇄기는 잉크(CMYK)로 빛을 가려서 색을 만들어요.
 * 같은 "C 50%"라도 종이·잉크·인쇄기마다 실제로 나오는 색이 달라요.
 * 그래서 "이 인쇄 환경에서는 이 색을 내려면 CMYK를 몇 %씩"을 측정해서 표로 만든 게
 * ICC 프로파일이에요. (예: Japan Color 2001 Coated = 일본·한국의 아트지 오프셋 인쇄 기준)
 *
 *   sRGB 색 ─(sRGB 프로파일)→ 사람 눈 기준 색(Lab) ─(CMYK 프로파일)→ 이 인쇄기에서의 CMYK
 *
 * 이 계산은 포토샵도 쓰는 LittleCMS(lcms)라는 C 라이브러리가 해줘요.
 * C로 만든 프로그램을 브라우저에서 돌릴 수 있게 바꾼 것이 WebAssembly(.wasm)예요.
 *
 * ── 렌더링 의도(intent) ──
 * 인쇄로 낼 수 없는 색(형광 같은 쨍한 RGB)을 어떻게 처리할지 정하는 방법이에요.
 *   상대 색도계(relative): 낼 수 있는 색은 그대로, 못 내는 색만 가장 가까운 색으로. 포토샵 기본값
 *   지각적(perceptual):   전체를 조금씩 눌러서 색 사이의 관계를 유지. 쨍한 사진에 유리
 * 검정점 보정(BPC)은 모니터의 가장 어두운 검정을 인쇄기의 가장 어두운 검정에 맞춰서
 * 어두운 부분이 뭉개지지 않게 해줘요. 포토샵처럼 항상 켜요.
 *
 * 이 파일은 화면을 모르고, Web Worker(print-worker.js) 안에서 쓰여요.
 */
import {
  instantiate, TYPE_RGBA_8, TYPE_CMYK_8,
  INTENT_PERCEPTUAL, INTENT_RELATIVE_COLORIMETRIC,
  cmsFLAGS_BLACKPOINTCOMPENSATION, cmsFLAGS_SOFTPROOFING,
} from '../vendor/lcms/lcms.js';

/** 설정 값 → lcms 숫자 */
const INTENTS = { relative: INTENT_RELATIVE_COLORIMETRIC, perceptual: INTENT_PERCEPTUAL };

/** 한 번에 변환할 픽셀 수. 큰 이미지를 통째로 넣으면 wasm 메모리가 크게 늘어나서 나눠요. */
const CHUNK = 1 << 20; // 약 100만 픽셀

/**
 * lcms는 처음 한 번만 불러오고 계속 써요. (wasm 파일을 내려받고 준비하는 데 시간이 걸려서)
 * Promise를 저장해두면 동시에 여러 번 불려도 한 번만 불러와요.
 */
let lcmsPromise = null;
const getLcms = () => (lcmsPromise ??= instantiate());

/** 열어둔 프로파일·변환기 보관 (같은 설정으로 여러 장을 바꿀 때 다시 만들지 않게) */
const profiles = new Map(); // key → 프로파일 핸들
const transforms = new Map(); // `${key}|${intent}|${kind}` → 변환기 핸들
let srgb = 0;

/**
 * CMYK 프로파일 열기
 * @param {string} key 프로파일 이름표 (캐시용)
 * @param {ArrayBuffer} bytes .icc 파일 내용
 */
async function openProfile(key, bytes) {
  const lcms = await getLcms();
  if (profiles.has(key)) return profiles.get(key);
  const data = new Uint8Array(bytes);
  const h = lcms.cmsOpenProfileFromMem(data, data.length);
  if (!h) throw userError('ICC 프로파일을 읽을 수 없어요. 파일이 손상됐을 수 있어요.');
  if (lcms.cmsGetColorSpaceASCII(h) !== 'CMYK') {
    lcms.cmsCloseProfile(h);
    throw userError('선택한 ICC 프로파일이 CMYK용이 아니에요.');
  }
  profiles.set(key, h);
  return h;
}

/**
 * 변환기 만들기 (또는 만들어둔 것 꺼내기)
 * @param {'cmyk'|'proof'} kind
 *   cmyk:  sRGB → CMYK
 *   proof: sRGB → (CMYK로 인쇄했다고 치고) → sRGB  = "인쇄하면 이렇게 보여요" 미리보기
 */
async function getTransform(profile, intent, kind) {
  const lcms = await getLcms();
  const id = `${profile.key}|${intent}|${kind}`;
  if (transforms.has(id)) return transforms.get(id);

  const cmyk = await openProfile(profile.key, profile.bytes);
  srgb ||= lcms.cmsCreate_sRGBProfile();
  const flags = cmsFLAGS_BLACKPOINTCOMPENSATION;
  const t = kind === 'cmyk'
    ? lcms.cmsCreateTransform(srgb, TYPE_RGBA_8, cmyk, TYPE_CMYK_8, INTENTS[intent], flags)
    : lcms.cmsCreateProofingTransform(
      srgb, TYPE_RGBA_8, srgb, TYPE_RGBA_8, cmyk,
      INTENTS[intent], INTENT_RELATIVE_COLORIMETRIC, flags | cmsFLAGS_SOFTPROOFING,
    );
  if (!t) throw userError('이 프로파일로는 변환할 수 없어요.');
  transforms.set(id, t);
  return t;
}

/**
 * 픽셀 배열을 조각조각 wasm 메모리에 넣고 변환해서 꺼내요.
 *
 * wasm은 자기만의 메모리(HEAPU8, 커다란 바이트 배열 하나)만 볼 수 있어요.
 * 그래서 ① 그 안에 자리를 빌리고(_malloc) ② 픽셀을 복사해 넣고 ③ 변환시키고
 * ④ 결과를 복사해 꺼낸 뒤 ⑤ 빌린 자리를 돌려줘요(_free). C 언어의 메모리 관리 방식이에요.
 */
async function run(transform, input, inCh, outCh, pixels, onProgress) {
  const lcms = await getLcms();
  const output = new Uint8Array(pixels * outCh);
  const n = Math.min(CHUNK, pixels);
  const inPtr = lcms._malloc(n * inCh);
  const outPtr = lcms._malloc(n * outCh);
  try {
    for (let start = 0; start < pixels; start += CHUNK) {
      const count = Math.min(CHUNK, pixels - start);
      // HEAPU8은 메모리가 늘어나면 새 배열로 바뀔 수 있어서 매번 다시 읽어요
      lcms.HEAPU8.set(input.subarray(start * inCh, (start + count) * inCh), inPtr);
      lcms._cmsDoTransform(transform, inPtr, outPtr, count);
      output.set(lcms.HEAPU8.subarray(outPtr, outPtr + count * outCh), start * outCh);
      onProgress?.((start + count) / pixels);
    }
  } finally {
    lcms._free(inPtr);
    lcms._free(outPtr);
  }
  return output;
}

/**
 * sRGB 픽셀(RGBA, 투명도 없음) → CMYK 픽셀
 * @param {Uint8Array} rgba  [R,G,B,A, R,G,B,A, …]
 * @param {{key:string, bytes:ArrayBuffer}} profile
 * @param {'relative'|'perceptual'} intent
 * @returns {Promise<Uint8Array>} [C,M,Y,K, …]  0 = 잉크 없음, 255 = 잉크 100%
 */
export async function rgbaToCmyk(rgba, profile, intent, onProgress) {
  const t = await getTransform(profile, intent, 'cmyk');
  return run(t, rgba, 4, 4, rgba.length / 4, onProgress);
}

/**
 * 인쇄 색 미리보기: 인쇄 후 모습을 흉내 낸 sRGB 픽셀
 * @returns {Promise<Uint8Array>} RGBA
 */
export async function softProof(rgba, profile, intent) {
  const t = await getTransform(profile, intent, 'proof');
  const out = await run(t, rgba, 4, 4, rgba.length / 4);
  for (let i = 3; i < out.length; i += 4) out[i] = 255; // 투명도 칸은 lcms가 안 채워서 불투명으로
  return out;
}

/** 사용자에게 그대로 보여줄 문장이 담긴 에러 (workspace.js가 userMessage를 화면에 띄워요) */
function userError(msg) {
  const err = new Error(msg);
  err.userMessage = msg;
  return err;
}
