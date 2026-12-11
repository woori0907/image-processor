/**
 * image/tiff.js — CMYK 픽셀을 TIFF 파일로 저장하기
 *
 * 브라우저의 canvas.toBlob()은 RGB로 된 JPEG·PNG·WebP만 만들 수 있어요.
 * CMYK TIFF는 직접 바이트를 하나하나 써서 만들어야 해요. 생각보다 단순해요!
 *
 * ── TIFF 파일의 생김새 ──
 *
 *   ┌ 머리말 8바이트 ─────────────────────────┐
 *   │ 'II' (작은 자리부터 쓰기) · 42 · 목록 위치 │
 *   ├ 목록(IFD) ─────────────────────────────┤
 *   │ 칸 개수                                  │
 *   │ [태그 번호, 자료형, 개수, 값/값의 위치] ×N │  ← 가로, 세로, 색 방식, 해상도…
 *   │ 다음 목록 위치(0 = 끝)                    │
 *   ├ 칸에 다 안 들어가는 긴 값들 ──────────────┤
 *   │ 해상도 분수, ICC 프로파일, 조각 위치 목록…  │
 *   ├ 그림 데이터 ───────────────────────────┤
 *   │ 조각(strip) 1, 조각 2, …  (각각 압축됨)    │
 *   └────────────────────────────────────────┘
 *
 * ── 압축: Deflate + 예측(predictor) ──
 * 그대로 저장하면 A4 300dpi가 약 35MB나 돼요. 그래서 ZIP과 같은 Deflate로 압축해요.
 * (브라우저 기본 기능 CompressionStream이 해줘요. 무손실이라 화질은 그대로예요)
 * 압축 전에 "옆 픽셀과의 차이"로 바꾸면 비슷한 값(0 근처)이 많아져 훨씬 잘 줄어요.
 *   원래:  200 201 201 203 203      차이:  200 1 0 2 0
 * 이게 TIFF의 '수평 예측(Predictor 2)'이에요. 여는 프로그램이 거꾸로 더해서 원래대로 돌려요.
 */

// TIFF 자료형 번호
const SHORT = 3; // 2바이트 정수
const LONG = 4; // 4바이트 정수
const RATIONAL = 5; // 분수 (4바이트 분자 + 4바이트 분모)
const UNDEFINED = 7; // 그냥 바이트 덩어리
const TYPE_SIZE = { [SHORT]: 2, [LONG]: 4, [RATIONAL]: 8, [UNDEFINED]: 1 };

/** 조각(strip) 하나의 목표 크기. 너무 크면 여는 프로그램이 힘들고, 너무 작으면 목록이 길어져요. */
const STRIP_BYTES = 512 * 1024;

/**
 * @param {Object} img
 * @param {number} img.width
 * @param {number} img.height
 * @param {Uint8Array} img.cmyk   [C,M,Y,K, …] 0 = 잉크 없음
 * @param {number} img.dpi
 * @param {Uint8Array} [img.icc]  함께 넣을 ICC 프로파일 (인쇄소가 어떤 기준의 CMYK인지 알 수 있게)
 * @param {(ratio:number) => void} [onProgress]
 * @returns {Promise<Blob>}
 */
export async function encodeCmykTiff({ width, height, cmyk, dpi, icc }, onProgress) {
  const rowBytes = width * 4;
  const rowsPerStrip = Math.max(1, Math.floor(STRIP_BYTES / rowBytes));

  // ① 그림 데이터를 조각마다 압축
  const strips = [];
  for (let y = 0; y < height; y += rowsPerStrip) {
    const rows = Math.min(rowsPerStrip, height - y);
    const raw = cmyk.slice(y * rowBytes, (y + rows) * rowBytes); // slice: 복사본 (원본은 건드리지 않게)
    predict(raw, rowBytes);
    strips.push(await deflate(raw));
    onProgress?.((y + rows) / height);
  }

  // ② 목록(IFD)에 들어갈 칸들. TIFF 규칙상 태그 번호 순서대로 써야 해요.
  const stripCounts = strips.map((s) => s.length);
  const entries = [
    [256, LONG, [width]], // 가로
    [257, LONG, [height]], // 세로
    [258, SHORT, [8, 8, 8, 8]], // 채널마다 8비트
    [259, SHORT, [8]], // 압축: Deflate
    [262, SHORT, [5]], // 색 방식: 5 = 분판(Separated) = CMYK
    [273, LONG, stripCounts.map(() => 0)], // 조각 위치 (아래에서 채움)
    [277, SHORT, [4]], // 채널 수 (C, M, Y, K)
    [278, LONG, [rowsPerStrip]], // 조각 하나의 줄 수
    [279, LONG, stripCounts], // 조각마다 바이트 수
    [282, RATIONAL, [dpi, 1]], // 가로 해상도 = dpi/1
    [283, RATIONAL, [dpi, 1]], // 세로 해상도
    [284, SHORT, [1]], // 픽셀마다 CMYK를 붙여서 저장 (CMYKCMYK…)
    [296, SHORT, [2]], // 해상도 단위: 2 = 인치 → dpi
    [317, SHORT, [2]], // 수평 예측 사용
    [332, SHORT, [1]], // 잉크 종류: 1 = CMYK
  ];
  if (icc) entries.push([34675, UNDEFINED, icc]); // ICC 프로파일 (Adobe가 정한 번호)

  // ③ 위치 계산: 머리말 → 목록 → 긴 값들 → 그림 데이터
  const ifdSize = 2 + entries.length * 12 + 4;
  let cursor = 8 + ifdSize;
  const layout = entries.map(([tag, type, values]) => {
    const bytes = TYPE_SIZE[type] * (type === RATIONAL ? values.length / 2 : values.length);
    if (bytes <= 4) return { tag, type, values, offset: null }; // 4바이트 이하면 칸 안에 바로
    const offset = cursor;
    cursor += bytes + (bytes & 1); // 짝수 위치에 맞추기 (TIFF 권장)
    return { tag, type, values, offset };
  });
  // 조각 위치 채우기
  const stripOffsets = layout.find((e) => e.tag === 273).values;
  for (let i = 0; i < strips.length; i++) {
    stripOffsets[i] = cursor;
    cursor += strips[i].length;
  }
  // 조각이 1개면 위치가 칸 안에 들어가는데, 위에서 값을 바꿨으니 그대로 쓰면 돼요

  // ④ 머리말 + 목록 + 긴 값들을 한 버퍼에 쓰기
  const headLen = stripOffsets[0];
  const head = new ArrayBuffer(headLen);
  const v = new DataView(head);
  const LE = true; // little-endian ('II')
  v.setUint16(0, 0x4949); // 'II'
  v.setUint16(2, 42, LE); // TIFF 표시 숫자
  v.setUint32(4, 8, LE); // 목록은 8번 바이트에서 시작

  let p = 8;
  v.setUint16(p, layout.length, LE);
  p += 2;
  for (const e of layout) {
    const count = e.type === RATIONAL ? e.values.length / 2 : e.values.length;
    v.setUint16(p, e.tag, LE);
    v.setUint16(p + 2, e.type, LE);
    v.setUint32(p + 4, count, LE);
    if (e.offset === null) writeValues(v, p + 8, e.type, e.values);
    else {
      v.setUint32(p + 8, e.offset, LE);
      writeValues(v, e.offset, e.type, e.values);
    }
    p += 12;
  }
  v.setUint32(p, 0, LE); // 다음 목록 없음

  // Blob은 여러 조각을 이어 붙여 하나의 파일로 만들어줘요 (큰 배열로 다시 복사하지 않아도 돼요)
  return new Blob([head, ...strips], { type: 'image/tiff' });
}

/** 자료형에 맞게 값을 써요 (little-endian) */
function writeValues(v, at, type, values) {
  if (type === UNDEFINED) {
    new Uint8Array(v.buffer, at, values.length).set(values);
    return;
  }
  const size = type === RATIONAL ? 4 : TYPE_SIZE[type]; // 분수는 4바이트씩 두 번
  values.forEach((x, i) => {
    if (size === 2) v.setUint16(at + i * 2, x, true);
    else v.setUint32(at + i * 4, x, true);
  });
}

/**
 * 수평 예측: 각 줄에서 "4칸 앞(= 같은 잉크의 왼쪽 픽셀)과의 차이"로 바꿔요.
 * 뒤에서부터 계산해야 아직 안 바뀐 왼쪽 값을 쓸 수 있어요.
 * (& 0xff: 음수가 되면 256을 더한 값으로. 여는 쪽에서 더할 때 다시 원래대로 돌아와요)
 */
function predict(raw, rowBytes) {
  for (let row = 0; row < raw.length; row += rowBytes) {
    for (let i = row + rowBytes - 1; i >= row + 4; i--) raw[i] = (raw[i] - raw[i - 4]) & 0xff;
  }
}

/** 브라우저 기본 Deflate 압축 (결과는 TIFF가 원하는 zlib 형식) */
async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
