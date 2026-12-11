/**
 * image/jpeg-cmyk.js — CMYK 픽셀을 JPEG 파일로 저장하기
 *
 * 브라우저는 RGB JPEG만 만들 수 있어서, JPEG 압축 과정을 직접 구현했어요.
 * 보통의 JPEG 인코더와 같고, 채널이 3개(YCbCr) 대신 4개(CMYK)인 것만 달라요.
 *
 * ── JPEG가 용량을 줄이는 4단계 ──
 *   ① 8×8 블록으로 나누기
 *   ② DCT: 블록을 "밝기 변화가 느린 성분 ~ 빠른 성분" 64개 숫자로 바꾸기
 *      (사진은 대부분 느린 성분에 정보가 몰려 있어요)
 *   ③ 양자화: 각 숫자를 표의 값으로 나누고 반올림 → 빠른 성분은 대부분 0이 돼요
 *      ← 여기서 정보를 버려요(손실). 품질(quality)이 이 표의 값을 정해요
 *   ④ 허프만 부호화: 자주 나오는 값은 짧은 비트로, 드문 값은 긴 비트로 적기 (무손실)
 *
 * ── CMYK JPEG의 약속 (Adobe 방식) ──
 * - APP14 'Adobe' 표시: "색 변환 없이 CMYK 그대로 넣었어요" (transform = 0)
 * - 값을 뒤집어 저장: 255 - 잉크량. 포토샵이 그렇게 저장해서 모든 프로그램이 이걸 기대해요
 * - APP2 ICC_PROFILE: 어떤 기준의 CMYK인지
 * - APP13 Photoshop · APP1 Exif: 해상도(dpi). CMYK에는 보통의 JFIF 머리말을 못 써서 이 두 곳에 적어요
 */

// ─────────────────────────────────────────────
// 표준 표들 (JPEG 규격서 부록 K에 나오는 값 그대로)
// ─────────────────────────────────────────────

/** 지그재그 순서: 8×8 블록을 왼쪽 위(느린 성분)부터 대각선으로 훑는 순서 */
const ZIGZAG = [
  0, 1, 5, 6, 14, 15, 27, 28,
  2, 4, 7, 13, 16, 26, 29, 42,
  3, 8, 12, 17, 25, 30, 41, 43,
  9, 11, 18, 24, 31, 40, 44, 53,
  10, 19, 23, 32, 39, 45, 52, 54,
  20, 22, 33, 38, 46, 51, 55, 60,
  21, 34, 37, 47, 50, 56, 59, 61,
  35, 36, 48, 49, 57, 58, 62, 63,
];

/** 기본 양자화 표 (밝기용). 오른쪽 아래(빠른 성분)일수록 크게 나눠서 많이 버려요. */
const BASE_QT = [
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
];

// 허프만 표: [길이 1~16비트인 부호가 각각 몇 개] + [그 부호들이 뜻하는 값]
const DC_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_VALS = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

/**
 * 허프만 부호 만들기: 짧은 길이부터 차례로 0, 1, 10, 11, 110 … 처럼 번호를 매겨요.
 * @returns {{code: Uint16Array, len: Uint8Array}} 값 → 부호와 비트 길이
 */
function buildHuffman(bits, vals) {
  const code = new Uint16Array(256);
  const len = new Uint8Array(256);
  let c = 0;
  let k = 0;
  for (let l = 1; l <= 16; l++) {
    for (let i = 0; i < bits[l - 1]; i++) {
      code[vals[k]] = c++;
      len[vals[k]] = l;
      k++;
    }
    c <<= 1;
  }
  return { code, len };
}
const DC = buildHuffman(DC_BITS, DC_VALS);
const AC = buildHuffman(AC_BITS, AC_VALS);

/**
 * 숫자를 "크기 등급 + 나머지 비트"로 나눠 적는 JPEG 방식
 *   등급 = 절댓값을 적는 데 필요한 비트 수. 음수는 비트를 뒤집어 적어요.
 *   예) 5 → 등급 3, 비트 101 / -5 → 등급 3, 비트 010
 * 매번 계산하면 느려서 -32767~32767 전부 미리 계산해 둬요.
 */
const CATEGORY = new Uint8Array(65535);
const BITCODE = new Uint16Array(65535);
for (let v = -32767; v <= 32767; v++) {
  const a = Math.abs(v);
  const cat = a === 0 ? 0 : 32 - Math.clz32(a); // clz32: 앞쪽 0 비트 개수 → 비트 길이 계산
  CATEGORY[v + 32767] = cat;
  BITCODE[v + 32767] = v < 0 ? v + (1 << cat) - 1 : v;
}

/**
 * 품질(1~100) → 양자화 표 (IJG libjpeg과 같은 계산)
 * @returns {{table: Uint8Array, scaled: Float32Array}}
 *   table: 파일에 적을 표 (지그재그 순서)
 *   scaled: 아래 빠른 DCT에 맞춰 미리 나눠 둔 값 (곱하기만 하면 되게)
 */
function quantTables(quality) {
  const q = Math.min(100, Math.max(1, Math.round(quality)));
  const sf = q < 50 ? Math.floor(5000 / q) : 200 - q * 2;
  const table = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    table[ZIGZAG[i]] = Math.min(255, Math.max(1, Math.floor((BASE_QT[i] * sf + 50) / 100)));
  }
  // AAN 빠른 DCT는 결과에 이 배율이 곱해져 나와서, 양자화할 때 함께 나눠줘요
  const aan = [1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.5411961, 0.275899379];
  const scaled = new Float32Array(64);
  for (let row = 0, k = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++, k++) {
      scaled[k] = 1 / (table[ZIGZAG[k]] * aan[row] * aan[col] * 8);
    }
  }
  return { table, scaled };
}

// ─────────────────────────────────────────────
// 바이트 쓰기 도구
// ─────────────────────────────────────────────

/** 필요할 때마다 두 배로 늘어나는 바이트 배열 */
function createWriter(initial) {
  let buf = new Uint8Array(initial);
  let pos = 0;
  const ensure = (n) => {
    if (pos + n <= buf.length) return;
    const next = new Uint8Array(Math.max(buf.length * 2, pos + n));
    next.set(buf);
    buf = next;
  };
  return {
    byte(b) { ensure(1); buf[pos++] = b; },
    u16(x) { ensure(2); buf[pos++] = x >> 8; buf[pos++] = x & 0xff; }, // JPEG는 big-endian
    bytes(arr) { ensure(arr.length); buf.set(arr, pos); pos += arr.length; },
    result: () => buf.subarray(0, pos),
  };
}

/**
 * @param {Object} img
 * @param {number} img.width
 * @param {number} img.height
 * @param {Uint8Array} img.cmyk   [C,M,Y,K, …] 0 = 잉크 없음
 * @param {number} img.dpi
 * @param {Uint8Array} [img.icc]
 * @param {number} [quality=95]   1~100
 * @param {(ratio:number) => void} [onProgress]
 * @returns {Blob}
 */
export function encodeCmykJpeg({ width, height, cmyk, dpi, icc }, quality = 95, onProgress) {
  const out = createWriter(Math.max(1 << 16, width * height)); // 대충 픽셀당 1바이트로 시작
  const { table, scaled } = quantTables(quality);

  // ── 머리 부분 (마커들) ──
  out.u16(0xffd8); // SOI: JPEG 시작

  // APP14 Adobe: CMYK를 변환 없이 저장했다는 표시
  out.u16(0xffee); out.u16(14);
  out.bytes(text('Adobe')); out.u16(100); out.u16(0); out.u16(0); out.byte(0);

  writeExifDpi(out, dpi);
  writePhotoshopDpi(out, dpi);
  if (icc) writeIcc(out, icc);

  // DQT: 양자화 표 하나를 네 채널이 같이 써요 (CMYK는 모두 중요해서 고화질 표를 똑같이)
  out.u16(0xffdb); out.u16(2 + 65);
  out.byte(0); out.bytes(table);

  // SOF0: 기본(baseline) JPEG, 8비트, 크기, 채널 4개
  out.u16(0xffc0); out.u16(8 + 4 * 3);
  out.byte(8); out.u16(height); out.u16(width); out.byte(4);
  for (let c = 1; c <= 4; c++) { out.byte(c); out.byte(0x11); out.byte(0); } // 채널 번호, 축소 없음(1×1), 표 0번

  // DHT: 허프만 표 (DC 0번, AC 0번)
  out.u16(0xffc4); out.u16(2 + 17 + DC_VALS.length + 17 + AC_VALS.length);
  out.byte(0x00); out.bytes(DC_BITS); out.bytes(DC_VALS);
  out.byte(0x10); out.bytes(AC_BITS); out.bytes(AC_VALS);

  // SOS: 그림 데이터 시작. 채널 4개 모두 0번 표 사용
  out.u16(0xffda); out.u16(6 + 4 * 2);
  out.byte(4);
  for (let c = 1; c <= 4; c++) { out.byte(c); out.byte(0x00); }
  out.byte(0); out.byte(63); out.byte(0);

  // ── 그림 데이터 ──
  // 비트 단위로 이어 쓰다가 8비트가 모이면 바이트로 내보내요.
  let bitBuf = 0;
  let bitCnt = 0;
  const writeBits = (code, len) => {
    bitBuf = (bitBuf << len) | code;
    bitCnt += len;
    while (bitCnt >= 8) {
      const b = (bitBuf >>> (bitCnt - 8)) & 0xff;
      out.byte(b);
      if (b === 0xff) out.byte(0); // FF는 마커 시작이라, 그림 데이터 안의 FF 뒤에는 00을 붙여 구분해요
      bitCnt -= 8;
    }
    bitBuf &= (1 << bitCnt) - 1; // 내보낸 비트는 지워요
  };

  const block = new Float32Array(64);
  const coef = new Int32Array(64); // 지그재그 순서로 정리한 결과
  const prevDC = [0, 0, 0, 0]; // DC(블록 평균)는 앞 블록과의 차이만 적어요. 채널마다 따로
  const rowStride = width * 4;

  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      // 블록 하나(MCU)에서 C, M, Y, K 순서로 8×8씩 처리
      for (let ch = 0; ch < 4; ch++) {
        // ① 8×8 블록 꺼내기. 이미지 끝을 넘어가면 가장자리 픽셀을 반복해서 채워요
        for (let y = 0, k = 0; y < 8; y++) {
          const row = Math.min(by + y, height - 1) * rowStride;
          for (let x = 0; x < 8; x++, k++) {
            const px = Math.min(bx + x, width - 1);
            // 255 - 값: Adobe 방식 뒤집기 / - 128: 0을 가운데로 (DCT가 그 편이 정확해요)
            block[k] = 255 - cmyk[row + px * 4 + ch] - 128;
          }
        }
        // ②③ DCT + 양자화
        fdct(block);
        for (let i = 0; i < 64; i++) {
          const v = block[i] * scaled[i];
          let r = v > 0 ? (v + 0.5) | 0 : (v - 0.5) | 0; // 반올림
          // 기본 JPEG의 AC 값은 ±1023까지만 적을 수 있어요 (품질 100에서 드물게 넘을 수 있어서)
          if (i > 0) r = r > 1023 ? 1023 : r < -1023 ? -1023 : r;
          coef[ZIGZAG[i]] = r;
        }
        // ④ 허프만 부호화
        prevDC[ch] = encodeBlock(coef, prevDC[ch], writeBits);
      }
    }
    onProgress?.(Math.min(1, (by + 8) / height));
  }

  if (bitCnt > 0) writeBits((1 << (8 - bitCnt)) - 1, 8 - bitCnt); // 남은 칸은 1로 채우기 (규격)
  out.u16(0xffd9); // EOI: 끝
  return new Blob([out.result()], { type: 'image/jpeg' });
}

/**
 * 블록 하나를 허프만 부호로 쓰기
 *   DC(첫 값): 앞 블록과의 차이
 *   AC(나머지 63개): "앞에 0이 몇 개 + 이 값" 쌍으로. 끝까지 0이면 EOB(블록 끝) 하나로 끝
 * @returns {number} 이번 블록의 DC (다음 블록 계산용)
 */
function encodeBlock(coef, prevDC, writeBits) {
  const diff = coef[0] - prevDC;
  const d = diff + 32767;
  writeBits(DC.code[CATEGORY[d]], DC.len[CATEGORY[d]]);
  if (CATEGORY[d]) writeBits(BITCODE[d], CATEGORY[d]);

  let last = 63;
  while (last > 0 && coef[last] === 0) last--;

  let zeros = 0;
  for (let i = 1; i <= last; i++) {
    const v = coef[i];
    if (v === 0) { zeros++; continue; }
    while (zeros >= 16) { // 0이 16개 이상이면 'ZRL(0이 16개)' 부호를 먼저
      writeBits(AC.code[0xf0], AC.len[0xf0]);
      zeros -= 16;
    }
    const a = v + 32767;
    const sym = (zeros << 4) | CATEGORY[a];
    writeBits(AC.code[sym], AC.len[sym]);
    writeBits(BITCODE[a], CATEGORY[a]);
    zeros = 0;
  }
  if (last < 63) writeBits(AC.code[0x00], AC.len[0x00]); // EOB
  return coef[0];
}

/**
 * 8×8 DCT (AAN 빠른 알고리즘: 곱셈을 최소로 줄인 방법. libjpeg의 jfdctflt.c와 같아요)
 * 가로 8줄을 먼저 변환하고, 그 결과를 세로 8줄로 다시 변환해요.
 * 결과에는 배율이 남아 있는데, quantTables()의 scaled가 그걸 상쇄해요.
 */
function fdct(d) {
  for (let pass = 0; pass < 2; pass++) {
    const step = pass === 0 ? 1 : 8; // 첫 번째: 가로(옆 칸), 두 번째: 세로(8칸 아래)
    const next = pass === 0 ? 8 : 1;
    for (let line = 0, o = 0; line < 8; line++, o += next) {
      const d0 = d[o], d1 = d[o + step], d2 = d[o + 2 * step], d3 = d[o + 3 * step];
      const d4 = d[o + 4 * step], d5 = d[o + 5 * step], d6 = d[o + 6 * step], d7 = d[o + 7 * step];

      const t0 = d0 + d7, t7 = d0 - d7;
      const t1 = d1 + d6, t6 = d1 - d6;
      const t2 = d2 + d5, t5 = d2 - d5;
      const t3 = d3 + d4, t4 = d3 - d4;

      // 짝수 성분
      let t10 = t0 + t3;
      const t13 = t0 - t3;
      let t11 = t1 + t2;
      let t12 = t1 - t2;
      d[o] = t10 + t11;
      d[o + 4 * step] = t10 - t11;
      const z1 = (t12 + t13) * 0.707106781;
      d[o + 2 * step] = t13 + z1;
      d[o + 6 * step] = t13 - z1;

      // 홀수 성분
      t10 = t4 + t5;
      t11 = t5 + t6;
      t12 = t6 + t7;
      const z5 = (t10 - t12) * 0.382683433;
      const z2 = 0.5411961 * t10 + z5;
      const z4 = 1.306562965 * t12 + z5;
      const z3 = t11 * 0.707106781;
      const z11 = t7 + z3;
      const z13 = t7 - z3;
      d[o + 5 * step] = z13 + z2;
      d[o + 3 * step] = z13 - z2;
      d[o + step] = z11 + z4;
      d[o + 7 * step] = z11 - z4;
    }
  }
}

// ─────────────────────────────────────────────
// 해상도 · ICC 마커
// ─────────────────────────────────────────────

/** 글자 → 바이트 (마커 이름용, 영문만) */
function text(s) {
  return Uint8Array.from(s, (ch) => ch.charCodeAt(0));
}

/**
 * APP1 Exif: 안쪽은 작은 TIFF 파일이에요 (tiff.js와 같은 구조, 여기선 big-endian 'MM')
 * 칸 3개: XResolution, YResolution, ResolutionUnit(2 = 인치)
 */
function writeExifDpi(out, dpi) {
  const t = createWriter(64);
  t.bytes(text('MM')); t.u16(42); t.u16(0); t.u16(8); // 머리말: 목록은 8번 바이트
  t.u16(3); // 칸 3개
  const valuesAt = 8 + 2 + 3 * 12 + 4; // 목록 바로 뒤에 분수 두 개
  t.u16(0x011a); t.u16(5); t.u16(0); t.u16(1); t.u16(0); t.u16(valuesAt);
  t.u16(0x011b); t.u16(5); t.u16(0); t.u16(1); t.u16(0); t.u16(valuesAt + 8);
  t.u16(0x0128); t.u16(3); t.u16(0); t.u16(1); t.u16(2); t.u16(0);
  t.u16(0); t.u16(0); // 다음 목록 없음
  for (let i = 0; i < 2; i++) { t.u16(0); t.u16(dpi); t.u16(0); t.u16(1); } // dpi/1
  const body = t.result();
  out.u16(0xffe1); out.u16(2 + 6 + body.length);
  out.bytes(text('Exif\0\0')); out.bytes(body);
}

/**
 * APP13 Photoshop: 포토샵·인디자인이 가장 먼저 보는 해상도 정보 (8BIM 0x03ED)
 * 해상도는 16.16 고정소수점 → dpi × 65536
 */
function writePhotoshopDpi(out, dpi) {
  const fixed = Math.round(dpi * 65536);
  const res = createWriter(16);
  res.u16(fixed >>> 16); res.u16(fixed & 0xffff); res.u16(1); res.u16(1); // 가로: 값, 인치당, 인치로 표시
  res.u16(fixed >>> 16); res.u16(fixed & 0xffff); res.u16(1); res.u16(1); // 세로
  const body = res.result();
  const sig = text('Photoshop 3.0\0');
  out.u16(0xffed); out.u16(2 + sig.length + 4 + 2 + 2 + 4 + body.length);
  out.bytes(sig);
  out.bytes(text('8BIM')); out.u16(0x03ed);
  out.u16(0); // 이름: 빈 문자열(길이 0) + 짝수 맞춤 1바이트
  out.u16(0); out.u16(body.length); // 내용 크기 (4바이트)
  out.bytes(body);
}

/**
 * APP2 ICC_PROFILE: 마커 하나에는 64KB까지만 담을 수 있어서 나눠 담고 번호를 붙여요.
 *   'ICC_PROFILE\0' 순번(1부터) 전체개수 데이터…
 */
function writeIcc(out, icc) {
  const MAX = 65535 - 2 - 14; // 마커 길이 한도 - 길이 칸 - 머리글
  const count = Math.ceil(icc.length / MAX);
  for (let i = 0; i < count; i++) {
    const part = icc.subarray(i * MAX, (i + 1) * MAX);
    out.u16(0xffe2); out.u16(2 + 14 + part.length);
    out.bytes(text('ICC_PROFILE\0')); out.byte(i + 1); out.byte(count);
    out.bytes(part);
  }
}
