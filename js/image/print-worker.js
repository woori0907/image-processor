/**
 * image/print-worker.js — 인쇄용 변환의 무거운 계산을 맡는 일꾼(Web Worker)
 *
 * ── Web Worker가 뭔가요? ──
 * 자바스크립트는 기본적으로 한 줄(스레드)로 실행돼요. 큰 계산을 하면 그동안
 * 버튼도 안 눌리고 화면이 멈춰요. Worker는 "뒤에서 따로 일하는 두 번째 줄"이에요.
 * 화면(DOM)은 못 만지지만 계산은 마음껏 할 수 있어요.
 *
 * 화면 쪽(print.js)과는 편지(postMessage)로만 대화해요:
 *
 *   print.js ──{ id, rgba, … }──────────► worker
 *            ◄──{ id, progress: '…' }──── (진행 상황, 여러 번)
 *            ◄──{ id, files, proof }───── (완료)
 *            ◄──{ id, error }──────────── (실패)
 *
 * 큰 픽셀 배열은 "transfer"로 보내서 복사하지 않고 소유권만 넘겨요. (수백 MB도 순식간)
 */
import { rgbaToCmyk, softProof } from './color.js';
import { encodeCmykTiff } from './tiff.js';
import { encodeCmykJpeg } from './jpeg-cmyk.js';

/**
 * @typedef {Object} PrintJob
 * @property {number} id
 * @property {number} width
 * @property {number} height
 * @property {ArrayBuffer} rgba     sRGB 픽셀 (흰 배경으로 채운 것)
 * @property {{width:number, height:number, rgba:ArrayBuffer}} preview  미리보기용 작은 픽셀
 * @property {number} dpi
 * @property {{key:string, bytes:ArrayBuffer}} profile
 * @property {'relative'|'perceptual'} intent
 * @property {('tiff'|'jpeg')[]} formats
 * @property {number} quality       JPEG 품질 1~100
 */

self.onmessage = async (e) => {
  /** @type {PrintJob} */
  const job = e.data;
  const say = (progress) => self.postMessage({ id: job.id, progress });
  // 진행률은 1% 바뀔 때마다만 알려요 (편지를 너무 많이 보내면 오히려 느려져요)
  const percent = (label) => {
    let last = -1;
    return (ratio) => {
      const p = Math.floor(ratio * 100);
      if (p !== last) { last = p; say(`${label} ${p}%`); }
    };
  };

  try {
    const { width, height, dpi, profile, intent, formats, quality } = job;

    // ① RGB → CMYK
    const cmyk = await rgbaToCmyk(new Uint8Array(job.rgba), profile, intent, percent('CMYK로 바꾸는 중…'));
    const img = { width, height, cmyk, dpi, icc: new Uint8Array(profile.bytes) };

    // ② 형식마다 저장
    const files = [];
    for (const format of formats) {
      if (format === 'tiff') {
        files.push({ format, blob: await encodeCmykTiff(img, percent('TIFF 만드는 중…')) });
      } else {
        files.push({ format, blob: encodeCmykJpeg(img, quality, percent('JPG 만드는 중…')) });
      }
    }

    // ③ 인쇄 색 미리보기 (작은 이미지로)
    say('미리보기 만드는 중…');
    const proof = await softProof(new Uint8Array(job.preview.rgba), profile, intent);

    // Blob은 복사 없이 넘어가고, proof 배열은 transfer로 넘겨요
    self.postMessage({ id: job.id, files, proof: proof.buffer }, [proof.buffer]);
  } catch (err) {
    self.postMessage({ id: job.id, error: err.message, userMessage: err.userMessage });
  }
};
