/**
 * ui/print-settings.js — 인쇄용 변환 탭의 설정 패널
 *
 * settings.js와 "쓰는 법"이 같아요: read(file)을 부르면 처리에 쓸 설정 객체를 돌려줘요.
 * 그래서 workspace.js는 이게 압축 설정인지 인쇄 설정인지 몰라도 똑같이 쓸 수 있어요. (덕 타이핑)
 *
 * 압축 탭보다 설정이 많고, "ICC 파일 직접 넣기"처럼 특별한 동작이 있어서 파일을 따로 만들었어요.
 */

/**
 * @typedef {Object} ProfileChoice
 * @property {string} key    캐시용 이름표
 * @property {string} label  화면·결과 설명에 보여줄 이름
 * @property {string} [url]  내장 프로파일 주소
 * @property {ArrayBuffer} [bytes] 직접 넣은 파일 내용
 *
 * @typedef {Object} PrintSettings
 * @property {'pixels'|'print'} mode   해상도 바꾸는 방식 (print-size.js 참고)
 * @property {number} dpi              목표 해상도
 * @property {ProfileChoice} profile   CMYK 프로파일
 * @property {'relative'|'perceptual'} intent  색 변환 방식 (color.js 참고)
 * @property {('tiff'|'jpeg')[]} formats
 * @property {number} quality          JPG 품질 1~100
 */

/** 함께 들어 있는 프로파일 (profiles/ 폴더). 키는 HTML <option value>와 같아요. */
const BUILT_IN = {
  'jc-coated': { label: 'Japan Color 2001 Coated', url: 'profiles/JapanColor2001Coated.icc' },
  'jc-uncoated': { label: 'Japan Color 2001 Uncoated', url: 'profiles/JapanColor2001Uncoated.icc' },
  fogra39: { label: 'Coated FOGRA39', url: 'profiles/CoatedFOGRA39.icc' },
};

const HINTS = {
  mode: {
    pixels: '이미지는 그대로 두고 "몇 dpi로 인쇄할지" 정보만 바꿔요. 화질 손실은 없지만 인쇄 크기가 작아져요. (예: 가로 1000px · 72dpi → 35.3cm에서 300dpi → 8.5cm)',
    print: '인쇄 크기가 그대로 유지되도록 픽셀을 늘려요. (예: 가로 1000px · 72dpi → 4167px · 300dpi, 35.3cm 그대로) 없던 디테일이 생기지는 않아서 확대한 것처럼 부드러워져요.',
  },
  profile: {
    'jc-coated': '국내 인쇄소 대부분이 쓰는 기준이에요. 아트지·스노우지처럼 코팅된 종이용.',
    'jc-uncoated': '모조지·미색지처럼 코팅 안 된 종이용. 잉크가 스며들어 색이 더 차분하게 나와요.',
    fogra39: '유럽 표준(코팅지). 해외 인쇄소에서 요청할 때 써요.',
    custom: '인쇄소에서 받은 프로파일을 써요. 새로고침하면 다시 넣어야 해요.',
  },
  intent: {
    relative: '인쇄로 낼 수 있는 색은 최대한 그대로 두고, 낼 수 없는 색만 가장 가까운 색으로 바꿔요. 포토샵 기본값이에요.',
    perceptual: '전체 색을 조금씩 눌러서 색 사이의 관계를 지켜요. 형광처럼 쨍한 색이 많은 이미지에서 뭉개짐이 덜해요.',
  },
  format: {
    tiff: '인쇄소에서 가장 많이 받는 형식이에요. 화질 손실이 없는 대신 용량이 커요.',
    jpeg: '용량이 작아요. 품질 95 이상이면 인쇄물에서 차이를 느끼기 어려워요.',
    both: 'TIFF와 JPG를 둘 다 만들어요.',
  },
};

const FORMATS = { tiff: ['tiff'], jpeg: ['jpeg'], both: ['tiff', 'jpeg'] };

/**
 * @param {HTMLElement} root 탭 패널 요소
 * @param {string} storageKey 설정을 기억할 이름
 * @returns {{read: (file: File) => PrintSettings}}
 */
export function createPrintSettings(root, storageKey) {
  const q = (name) => root.querySelector(`[data-setting="${name}"]`);
  const radios = (name) => [...q(name).querySelectorAll('input[type="radio"]')];
  const el = {
    mode: radios('mode'),
    intent: radios('intent'),
    format: radios('format'),
    dpi: q('dpi').querySelector('select'),
    profile: q('profile').querySelector('select'),
    profileFile: q('profile').querySelector('input[type="file"]'),
    customOption: null, // 파일을 넣으면 그때 만들어요 (<option hidden>은 Safari에서 안 숨겨져서)
    quality: q('quality').querySelector('input'),
    qualityOut: q('quality').querySelector('output'),
  };
  const checked = (list) => list.find((r) => r.checked)?.value;
  const check = (list, value) => { const r = list.find((x) => x.value === value); if (r) r.checked = true; };

  /** 직접 넣은 프로파일 (메모리에만 있어요) */
  let custom = null;
  /** 'pick'을 골랐다가 취소하면 되돌아갈 값 */
  let lastProfile = el.profile.value;

  // ── 기억해둔 설정 불러오기 / 저장하기 ──
  // 여러 값을 JSON 문자열 하나로 묶어서 저장해요
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
    check(el.mode, saved.mode);
    check(el.intent, saved.intent);
    check(el.format, saved.format);
    if (saved.dpi) el.dpi.value = saved.dpi;
    if (BUILT_IN[saved.profile]) el.profile.value = lastProfile = saved.profile;
    if (saved.quality) el.quality.value = saved.quality;
  } catch (_) { /* 저장소를 못 쓰면 기본값 */ }

  function save() {
    const value = {
      mode: checked(el.mode),
      intent: checked(el.intent),
      format: checked(el.format),
      dpi: el.dpi.value,
      profile: BUILT_IN[el.profile.value] ? el.profile.value : undefined, // 직접 넣은 파일은 기억 못 해요
      quality: el.quality.value,
    };
    try { localStorage.setItem(storageKey, JSON.stringify(value)); } catch (_) { /* 무시 */ }
  }

  // ── 화면 갱신: 안내 문구, JPG 품질 칸 켜고 끄기 ──
  const hint = (name) => root.querySelector(`[data-hint-for="${name}"]`);
  function update() {
    hint('mode').textContent = HINTS.mode[checked(el.mode)];
    hint('intent').textContent = HINTS.intent[checked(el.intent)];
    hint('format').textContent = HINTS.format[checked(el.format)];
    const p = el.profile.value;
    hint('profile').textContent = HINTS.profile[p] ?? '';
    el.qualityOut.textContent = el.quality.value;
    el.quality.disabled = checked(el.format) === 'tiff'; // TIFF는 무손실이라 품질이 필요 없어요
  }

  [...el.mode, ...el.intent, ...el.format].forEach((r) => r.addEventListener('change', () => { update(); save(); }));
  el.dpi.addEventListener('change', save);
  el.quality.addEventListener('input', update);
  el.quality.addEventListener('change', save);

  // ── 프로파일 고르기 ──
  el.profile.addEventListener('change', () => {
    if (el.profile.value === 'pick') {
      el.profileFile.click(); // 숨겨둔 파일 선택 창 열기
      return;
    }
    lastProfile = el.profile.value;
    update();
    save();
  });

  // 파일 선택 창을 닫았는데 파일이 없으면 원래 선택으로 되돌려요
  const revert = () => { el.profile.value = lastProfile; update(); };
  el.profileFile.addEventListener('cancel', revert);
  el.profileFile.addEventListener('change', async () => {
    const file = el.profileFile.files[0];
    el.profileFile.value = '';
    if (!file) return revert();
    const bytes = await file.arrayBuffer();
    const problem = checkIcc(bytes);
    if (problem) {
      alert(problem);
      return revert();
    }
    const label = file.name.replace(/\.(icc|icm)$/i, '');
    custom = { key: `custom:${file.name}:${file.size}:${file.lastModified}`, label, bytes };
    if (!el.customOption) {
      el.customOption = new Option('', 'custom');
      el.profile.querySelector('option[value="pick"]').before(el.customOption); // '직접 넣기…' 바로 위에
    }
    el.customOption.textContent = `직접 넣은 파일: ${label}`; // textContent: 파일 이름이 HTML로 해석되지 않게
    el.profile.value = lastProfile = 'custom';
    update();
  });

  update();

  return {
    /** @returns {PrintSettings} */
    read() {
      const p = el.profile.value;
      const profile = p === 'custom' && custom ? custom : { key: p, ...(BUILT_IN[p] ?? BUILT_IN['jc-coated']) };
      return {
        mode: checked(el.mode),
        dpi: Number(el.dpi.value),
        profile,
        intent: checked(el.intent),
        formats: FORMATS[checked(el.format)],
        quality: Number(el.quality.value),
      };
    },
  };
}

/**
 * ICC 파일 머리말(128바이트)만 보고 쓸 수 있는 파일인지 확인해요.
 *   36번째 바이트부터 'acsp' = ICC 프로파일이라는 표시
 *   16번째 바이트부터 'CMYK' = 이 프로파일의 색 공간
 * @returns {string|null} 문제가 있으면 이유
 */
function checkIcc(bytes) {
  if (bytes.byteLength < 128) return 'ICC 프로파일 파일이 아니에요.';
  const b = new Uint8Array(bytes);
  const tag = (at) => String.fromCharCode(...b.subarray(at, at + 4));
  if (tag(36) !== 'acsp') return 'ICC 프로파일 파일이 아니에요.';
  if (tag(16) !== 'CMYK') return `CMYK용 프로파일이 아니에요. (이 파일은 ${tag(16).trim()}용이에요)`;
  return null;
}
