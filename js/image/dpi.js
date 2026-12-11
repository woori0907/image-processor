/**
 * image/dpi.js — 이미지 파일 안에 적힌 dpi 읽기
 *
 * 브라우저는 이미지를 열어도 dpi를 알려주지 않아요. (화면에 그릴 때는 필요 없으니까요)
 * 그래서 파일의 바이트를 직접 열어서 dpi가 적힌 자리를 찾아 읽어요.
 *
 * ── 파일은 결국 바이트(0~255 숫자)의 줄이에요 ──
 * JPEG·PNG는 "여기서부터 어떤 정보가 몇 바이트"라는 규칙(형식, format)이 정해져 있어요.
 * 그 규칙대로 따라가면 원하는 정보를 꺼낼 수 있어요.
 *
 *   JPEG: [FF D8] [FF E0 길이 JFIF…] [FF E1 길이 Exif…] … [FF DA 그림 데이터…]
 *          시작    ↑ 표시(마커) + 길이 + 내용이 계속 이어져요
 *   PNG:  [89 50 4E 47 …] [길이 'IHDR' 내용 CRC] [길이 'pHYs' 내용 CRC] …
 *
 * DataView는 바이트 배열에서 "여기부터 2바이트를 숫자로" 같은 걸 읽게 해주는 도구예요.
 * 큰 숫자를 바이트에 나눠 적는 순서(엔디언)가 형식마다 달라서 littleEndian 인자로 정해요.
 */

/** dpi를 찾기 위해 읽을 파일 앞부분 크기. 정보는 보통 맨 앞에 있어요. */
const HEAD_BYTES = 256 * 1024;

/**
 * @param {Blob} file
 * @returns {Promise<number|null>} dpi (모르면 null)
 */
export async function readDpi(file) {
  const bytes = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  try {
    const dpi = isJpeg(bytes) ? jpegDpi(bytes) : isPng(bytes) ? pngDpi(bytes) : null;
    return tidy(dpi);
  } catch (_) {
    return null; // 형식이 조금 깨져 있어도 dpi만 모를 뿐, 변환은 계속해요
  }
}

const isJpeg = (b) => b[0] === 0xff && b[1] === 0xd8;
const isPng = (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

/** 72.009 → 72 처럼 거의 정수면 정수로, 말이 안 되는 값은 버려요 */
function tidy(dpi) {
  if (!dpi || !Number.isFinite(dpi) || dpi < 10 || dpi > 10000) return null;
  const r = Math.round(dpi);
  return Math.abs(dpi - r) < 0.1 ? r : Math.round(dpi * 10) / 10;
}

// ─────────────────────────────────────────────
// JPEG
// ─────────────────────────────────────────────

/**
 * JPEG에는 dpi가 세 군데에 적힐 수 있어요. 앞에서부터 믿을 만한 순서로 써요.
 *   APP0  JFIF       대부분의 JPEG
 *   APP1  Exif       카메라·휴대폰 사진
 *   APP13 Photoshop  포토샵에서 저장한 파일
 */
function jpegDpi(b) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const found = {};
  let p = 2; // FF D8 다음부터
  while (p + 4 <= b.length && b[p] === 0xff) {
    const marker = b[p + 1];
    if (marker === 0xda || marker === 0xd9) break; // 그림 데이터 시작(SOS) / 끝 → 더 볼 것 없음
    const len = view.getUint16(p + 2); // 길이에는 길이 칸 2바이트도 포함돼요 (JPEG는 큰 쪽부터: big-endian)
    const start = p + 4; // 내용 시작
    const end = Math.min(p + 2 + len, b.length);

    if (marker === 0xe0 && ascii(b, start, 5) === 'JFIF\0') found.jfif = jfifDpi(view, start);
    else if (marker === 0xe1 && ascii(b, start, 6) === 'Exif\0\0') found.exif = tiffDpi(view, start + 6, end);
    else if (marker === 0xed && ascii(b, start, 14) === 'Photoshop 3.0\0') found.ps = photoshopDpi(view, start + 14, end);

    p += 2 + len;
  }
  return found.jfif ?? found.exif ?? found.ps ?? null;
}

/**
 * JFIF: 'JFIF\0' 버전(2) 단위(1) 가로밀도(2) 세로밀도(2)
 * 단위 0 = 단위 없음(비율만), 1 = 인치당, 2 = cm당
 */
function jfifDpi(view, s) {
  const unit = view.getUint8(s + 7);
  const x = view.getUint16(s + 8);
  if (unit === 1) return x;
  if (unit === 2) return x * 2.54;
  return null; // 단위가 없으면 dpi가 아니에요
}

/**
 * Exif 안쪽은 TIFF 형식이에요. (tiff.js에서 직접 써보는 바로 그 형식!)
 *   'II'(little-endian) 또는 'MM'(big-endian) → 42 → 첫 목록(IFD) 위치
 *   목록의 칸 하나 = 태그번호(2) 자료형(2) 개수(4) 값 또는 값의 위치(4) = 12바이트
 * 0x011A XResolution(분수), 0x0128 ResolutionUnit(2 = 인치, 3 = cm)
 */
function tiffDpi(view, base, end) {
  const little = view.getUint16(base) === 0x4949; // 'II'
  const u16 = (o) => view.getUint16(base + o, little);
  const u32 = (o) => view.getUint32(base + o, little);
  const ifd = u32(4);
  const count = u16(ifd);
  let res = null;
  let unit = 2; // 기본값은 인치
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    if (base + e + 12 > end) break;
    const tag = u16(e);
    if (tag === 0x011a) {
      const at = u32(e + 8); // 분수(RATIONAL)는 8바이트라 칸에 안 들어가서 위치가 적혀 있어요
      res = u32(at) / u32(at + 4);
    } else if (tag === 0x0128) {
      unit = u16(e + 8);
    }
  }
  if (!res) return null;
  if (unit === 3) return res * 2.54;
  if (unit === 2) return res;
  return null;
}

/**
 * 포토샵 정보(8BIM 블록들) 중 0x03ED ResolutionInfo
 *   '8BIM' 번호(2) 이름(짝수 길이 파스칼 문자열) 크기(4) 내용
 *   내용의 첫 4바이트가 가로 해상도. 16.16 고정소수점(앞 16비트 정수, 뒤 16비트 소수)
 */
function photoshopDpi(view, s, end) {
  let p = s;
  while (p + 12 <= end) {
    if (view.getUint32(p) !== 0x3842494d) break; // '8BIM'
    const id = view.getUint16(p + 4);
    const nameLen = view.getUint8(p + 6);
    p += 6 + ((nameLen + 2) & ~1); // 이름 길이 칸 1 + 이름 → 짝수로 맞춤
    const size = view.getUint32(p);
    p += 4;
    if (id === 0x03ed) return view.getUint32(p) / 65536;
    p += (size + 1) & ~1; // 내용도 짝수로 맞춰 저장돼요
  }
  return null;
}

// ─────────────────────────────────────────────
// PNG
// ─────────────────────────────────────────────

/**
 * PNG는 '조각(chunk)'의 줄: 길이(4) 이름(4) 내용 CRC(4)
 * pHYs 조각: 가로 픽셀수(4) 세로 픽셀수(4) 단위(1, 1 = 미터당)
 * 72dpi는 미터당 2835픽셀로 적혀요. (72 ÷ 0.0254 ≈ 2834.6)
 */
function pngDpi(b) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 8; // PNG 서명 8바이트 다음부터
  while (p + 12 <= b.length) {
    const len = view.getUint32(p);
    const type = ascii(b, p + 4, 4);
    if (type === 'pHYs') {
      const ppu = view.getUint32(p + 8);
      return view.getUint8(p + 16) === 1 ? ppu * 0.0254 : null;
    }
    if (type === 'IDAT' || type === 'IEND') break; // 그림 데이터가 나오면 그 뒤엔 없어요
    p += 12 + len;
  }
  return null;
}

/** 바이트를 글자로 (마커 이름 확인용) */
function ascii(b, start, len) {
  return String.fromCharCode(...b.subarray(start, start + len));
}
