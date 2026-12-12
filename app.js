/* 우리집 AI — 태블릿 음성 AI (PWA)
 * 호출어: sherpa-onnx 한국어 스트리밍 모델 (기본) 또는 Vosk 소형 모델 (브라우저 안, 오프라인)
 * 대화:   Gemini Live API (호출어가 인식된 뒤에만 연결·전송)
 */
'use strict';

const APP_VERSION = '1.27.0';
// 태블릿 앱(APK) 안에서 열렸을 때: 호출어 듣기와 화면 밝기는 앱이 맡음
const APP = window.HomeAIApp || null;
const MODEL_SRC = 'https://huggingface.co/rhasspy/vosk-models/resolve/main/ko/vosk-model-small-ko-0.22.zip';
const MODEL_CACHE = 'voice-ai-model';
// 정확한 한국어 모델 (sherpa-onnx streaming zipformer korean 2024-06-16, int8). 이 앱 주소에서 받음 (큰 파일은 나눠 올림)
const KO_CACHE = 'voice-ai-ko';
const KO_FILES = [
  { key: 'encoder', name: 'encoder.onnx', parts: ['encoder.onnx.part0', 'encoder.onnx.part1', 'encoder.onnx.part2'], size: 126968852 },
  { key: 'decoder', name: 'decoder.onnx', parts: ['decoder.onnx'], size: 2844692 },
  { key: 'joiner', name: 'joiner.onnx', parts: ['joiner.onnx'], size: 2581421 },
  { key: 'tokens', name: 'tokens.txt', parts: ['tokens.txt'], size: 60246 },
];
const koUrl = (n) => new URL('ko-model/' + n, location.href).href;
const LIVE_WS = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const LIVE_MODELS = [
  ['gemini-3.1-flash-live-preview', 'Gemini 3.1 Flash Live (무료 등급 확인됨, 기본)'],
  ['gemini-3.8-live', 'Gemini 3.8 Live (최신, 무료 여부 확인 필요)'],
  ['gemini-2.5-flash-native-audio-preview-12-2025', 'Gemini 2.5 Flash Native Audio (구형)'],
  ['custom', '직접 입력'],
];
const VOICES = [
  ['Leda', 'Leda (밝고 젊은 목소리)'], ['Aoede', 'Aoede (산뜻함)'], ['Kore', 'Kore (또렷함)'],
  ['Zephyr', 'Zephyr (밝음)'], ['Puck', 'Puck (활기참)'], ['Charon', 'Charon (차분함)'],
  ['Fenrir', 'Fenrir (힘참)'], ['Orus', 'Orus (단단함)'],
];
const DEFAULTS = {
  // 부모 모드 호출어는 아이에게 숨기는 값이라 공개 저장소 기본값에 넣지 않음 (설정에서 직접 입력)
  wakeKid: '딱지', wakeKidAlt: '딱쥐, 딱이, 딱치', wakeAdult: '', wakeAdultAlt: '',
  grammar: true, aiName: '딱지', tone: '다정하고 밝은 존댓말', voice: 'Leda', kidInfo: '초등학생', extra: '',
  apiKey: '', model: 'gemini-3.1-flash-live-preview', modelCustom: '',
  silence: 12, night: '', pin: '', modelId: '', koReady: false, lite: false, wakeSens: 'mid', trigger: 'clap', clapSens: 'mid',
  micSource: '0', appClap: true, micGain: '1', weatherPlace: '경기도 화성시 병점구', weatherLat: 37.2069, weatherLon: 127.0331, phones: [], homeUrl: '', homeToken: '', homeDevices: '보일러, 거실 히터, 주방 히터', homeRenewed: '',
  kakaoUrl: '', kakaoToken: '', kakaoReport: true,
  presenceOn: false, presenceAway: '10', kid1Name: '', kid1Ip: '', kid2Name: '', kid2Ip: '',
};

/* ------------------------------------------------------------------ 저장 */
const store = {
  get() {
    let s = {};
    try { s = JSON.parse(localStorage.getItem('voiceai.settings') || '{}'); } catch (e) {}
    return Object.assign({}, DEFAULTS, s);
  },
  set(s) { try { localStorage.setItem('voiceai.settings', JSON.stringify(s)); } catch (e) { toast('설정을 저장하지 못했어요: ' + e.message); } },
};
let S = store.get();
if (!S.micGain1) { S.micGain = '1'; S.micGain1 = true; try { store.set(S); } catch (e) {} } // 진짜 원인(통화 모드 고착)을 고쳐서 키우기는 1배로
if (!S.micFixed2) { S.micSource = '0'; S.micGain = '1'; S.micFixed2 = true; try { store.set(S); } catch (e) {} } // 11/30~12/1 잘 되던 음성 인식용 마이크·키우기 없음으로 되돌림 (2026-12-06)

/* ------------------------------------------------------------------ 화면 */
const $ = (id) => document.getElementById(id);
let current = 'start';
// 대기 화면은 잠시 뒤 스스로 어두워지고, 호출되면 대화 화면은 항상 최대 밝기 (안드로이드 밝기는 웹앱이 바꿀 수 없어서 화면 안에서 조절)
let dimTimer = null;
function show(name) {
  clearTimeout(dimTimer); document.body.classList.remove('idledim');
  if (name === 'idle') dimTimer = setTimeout(() => { if (current === 'idle' && !timers.timer()) { if (APP) brightness(0.08); else document.body.classList.add('idledim'); } }, 20000);
  for (const el of document.querySelectorAll('.screen')) el.classList.toggle('on', el.id === name);
  current = name; document.body.dataset.screen = name;
  $('gear').style.display = (name === 'idle') ? '' : 'none';
  $('corner').style.display = (name === 'idle') ? '' : 'none'; // 대화 중에는 얼굴만
  $('miniClock').style.display = (name === 'idle') ? '' : 'none';
  $('verLabel').style.display = (name === 'idle' || name === 'start') ? '' : 'none';
}
let toastTimer;
function toast(msg, ms = 4000) {
  const t = $('toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}
function corner(state, text) { $('micDot').className = 'dot ' + state; $('cornerText').textContent = text || ''; }

function tickClock() {
  const d = new Date();
  $('clock').textContent = d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit', hour12: true }).replace(/^(오전|오후)\s*/, '');
  $('date').textContent = d.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' }) + ' · ' + (d.getHours() < 12 ? '오전' : '오후');
  let night = false;
  const m = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(S.night || '');
  if (m) { const a = +m[1], b = +m[2], h = d.getHours(); night = a > b ? (h >= a || h < b) : (h >= a && h < b); }
  document.body.classList.toggle('night', night);
}
setInterval(tickClock, 10000); tickClock();
function idleHint() {
}

/* ------------------------------------------------------------------ 오디오 입력 */
// 마이크 → AudioWorklet → (sink) : 'vosk' | 'gemini' | 'test' | null
const audio = { ctx: null, outCtx: null, stream: null, node: null, sink: null, inLevel: 0, outLevel: 0, analyser: null };
const WORKLET = `
class Cap extends AudioWorkletProcessor {
  constructor(){ super(); this.buf = new Float32Array(1024); this.n = 0; }
  process(inputs){
    const ch = inputs[0] && inputs[0][0];
    if (ch) { for (let i=0;i<ch.length;i++){ this.buf[this.n++] = ch[i]; if (this.n===this.buf.length){ this.port.postMessage(this.buf.slice(0)); this.n=0; } } }
    return true;
  }
}
registerProcessor('cap', Cap);`;

async function startAudio() {
  if (audio.ctx) { await audio.ctx.resume(); await audio.outCtx.resume(); return; }
  try { audio.ctx = new AudioContext({ sampleRate: 16000 }); } catch (e) { audio.ctx = new AudioContext(); }
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
  await audio.ctx.audioWorklet.addModule(url);
  audio.node = new AudioWorkletNode(audio.ctx, 'cap');
  audio.node.port.onmessage = (e) => onMic(resampleTo16k(e.data, audio.ctx.sampleRate));
  if (!APP) await openMic(false); // 앱에서는 대기 중 마이크를 앱이 직접 씀
  // 워클릿이 멈추지 않도록 무음으로 출력에 연결
  const mute = audio.ctx.createGain(); mute.gain.value = 0; audio.node.connect(mute).connect(audio.ctx.destination);

  // 출력은 태블릿 기본 주파수로 (24kHz 로 고정하면 통화/일반 모드가 바뀔 때 소리가 깨짐), 크기는 조금 낮춰 작은 스피커에서 찢어지지 않게
  audio.outCtx = new AudioContext();
  audio.outGain = audio.outCtx.createGain(); audio.outGain.gain.value = 0.7;
  audio.analyser = audio.outCtx.createAnalyser(); audio.analyser.fftSize = 512;
  audio.analyser.connect(audio.outGain).connect(audio.outCtx.destination);
}

// 마이크 처리 방식 바꾸기
// 호출어 대기: 안드로이드의 통화용 소리 처리(에코 제거)를 끈 원래 소리. 통화용 처리는 조용한 부분을 0으로 잘라 내고
//   말소리를 뭉개서 호출어 인식기가 거의 못 알아들음 (2026-11-29 태블릿 녹음으로 확인)
// 대화 중: AI 목소리가 다시 마이크로 들어가지 않도록 에코 제거를 켬
let micBusy = Promise.resolve();
function closeMic() {
  if (audio.src) { try { audio.src.disconnect(); } catch (e) {} audio.src = null; }
  if (audio.stream) for (const t of audio.stream.getTracks()) t.stop();
  audio.stream = null; audio.aec = null;
}
function setMic(aec) {
  micBusy = micBusy.then(() => (audio.ctx && audio.aec !== aec ? openMic(aec) : null)).catch((e) => console.warn('mic', e));
  return micBusy;
}
async function openMic(aec) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: aec, noiseSuppression: false, autoGainControl: aec },
  });
  if (audio.src) { try { audio.src.disconnect(); } catch (e) {} }
  if (audio.stream) for (const t of audio.stream.getTracks()) t.stop();
  audio.stream = stream; audio.aec = aec;
  audio.src = audio.ctx.createMediaStreamSource(stream);
  audio.src.connect(audio.node);
  stream.getAudioTracks()[0].addEventListener('ended', () => { if (audio.stream === stream) corner('bad', '마이크가 꺼졌어요'); });
}

function resampleTo16k(f32, rate) {
  if (rate === 16000) return f32;
  const ratio = rate / 16000, n = Math.floor(f32.length / ratio), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i * ratio, i0 = Math.floor(x), t = x - i0;
    out[i] = f32[i0] * (1 - t) + (f32[Math.min(i0 + 1, f32.length - 1)]) * t;
  }
  return out;
}

let voskBuf = [], voskLen = 0;
// 진단용 녹음: 인식기가 받는 소리를 6초 동안 그대로 WAV 파일로 저장 (태블릿에 저장만 하고 어디에도 보내지 않음)
let rec5 = null, rec5n = 0;
function finishRec5() {
  const chunks = rec5; rec5 = null;
  const n = chunks.reduce((a, c) => a + c.length, 0), buf = new ArrayBuffer(44 + n * 2), dv = new DataView(buf);
  const w = (o, t) => { for (let i = 0; i < t.length; i++) dv.setUint8(o + i, t.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, n * 2, true);
  let o = 44; for (const c of chunks) for (let i = 0; i < c.length; i++, o += 2) dv.setInt16(o, Math.max(-1, Math.min(1, c[i])) * 32767, true);
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  a.download = 'hoclueo-test-' + Date.now() + '.wav'; document.body.appendChild(a); a.click(); a.remove();
  $('recBtn').disabled = false; $('recBtn').textContent = '6초 녹음해서 파일로 저장';
  toast('녹음 파일을 저장했어요 (다운로드 폴더).');
}
function onMic(f32) {
  // 설정의 '마이크 소리 키우기' (대화 중 Gemini 로 보내는 소리도 키움)
  const mg = +S.micGain || 1;
  if (mg > 1.01) for (let i = 0; i < f32.length; i++) { const v = f32[i] * mg; f32[i] = v > 1 ? 1 : v < -1 ? -1 : v; }
  let sum = 0; for (let i = 0; i < f32.length; i++) sum += f32[i] * f32[i];
  audio.inLevel = audio.inLevel * 0.6 + Math.sqrt(sum / f32.length) * 0.4;
  const sink = audio.sink;
  if (rec5) { rec5.push(f32.slice(0)); rec5n += f32.length; if (rec5n >= 16000 * 6) finishRec5(); }
  if (sink === 'clap') { if (clapDet) clapDet.push(f32); return; }
  if (sink === 'vosk' || sink === 'test') {
    // 호출어 감지: 태블릿 안의 인식기로만 전달됩니다 (네트워크 전송 없음)
    if (wake.worker) { if (wake.rec) wake.worker.postMessage({ cmd: 'audio', pcm: f32, t: Date.now() }, [f32.buffer]); return; }
    voskBuf.push(f32); voskLen += f32.length;
    if (voskLen >= 4096 && wake.rec) {
      const all = new Float32Array(voskLen); let o = 0;
      for (const b of voskBuf) { all.set(b, o); o += b.length; }
      voskBuf = []; voskLen = 0;
      try { wake.rec.acceptWaveformFloat(all, 16000); } catch (e) { console.warn(e); }
    }
  } else if (sink === 'gemini') {
    live.sendAudio(f32);
  }
}

function chime(up = true) {
  const c = audio.outCtx; if (!c) return;
  const t = c.currentTime;
  [[up ? 660 : 880, 0], [up ? 990 : 590, 0.12]].forEach(([f, d]) => {
    const o = c.createOscillator(), g = c.createGain();
    o.frequency.value = f; o.type = 'sine';
    g.gain.setValueAtTime(0, t + d); g.gain.linearRampToValueAtTime(0.18, t + d + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t + d + 0.35);
    o.connect(g).connect(c.destination); o.start(t + d); o.stop(t + d + 0.4);
  });
}

/* ------------------------------------------------------------------ 모델 설치 (zip → tar.gz, 브라우저 안에서 변환) */
const modelUrl = () => new URL('model/ko-small-' + (S.modelId || 'none') + '.tar.gz', location.href).href;
const wordsUrl = () => new URL('model/words-' + (S.modelId || 'none') + '.txt', location.href).href;

async function modelInstalled() {
  if (!S.modelId || !('caches' in window)) return false;
  try { const c = await caches.open(MODEL_CACHE); return !!(await c.match(modelUrl())); } catch (e) { return false; }
}

function u16(dv, o) { return dv.getUint16(o, true); }
function u32(dv, o) { return dv.getUint32(o, true); }

function tarHeader(name, size, dir = false) {
  const enc = new TextEncoder(), h = new Uint8Array(512);
  let nm = enc.encode(name), prefix = new Uint8Array(0);
  if (nm.length > 100) { // ustar: prefix(155) + name(100)
    const cut = name.lastIndexOf('/', name.length - 1);
    let i = cut; while (i > 0 && enc.encode(name.slice(i + 1)).length > 100) i = name.lastIndexOf('/', i - 1);
    prefix = enc.encode(name.slice(0, i)); nm = enc.encode(name.slice(i + 1));
  }
  const put = (str, off, len) => { const b = typeof str === 'string' ? enc.encode(str) : str; h.set(b.subarray(0, len), off); };
  const oct = (n, len) => n.toString(8).padStart(len - 1, '0') + '\0';
  put(nm, 0, 100); put(oct(dir ? 0o755 : 0o644, 8), 100, 8); put(oct(0, 8), 108, 8); put(oct(0, 8), 116, 8);
  put(oct(size, 12), 124, 12); put(oct(Math.floor(Date.now() / 1000), 12), 136, 12);
  put('        ', 148, 8); put(dir ? '5' : '0', 156, 1); put('ustar\0', 257, 6); put('00', 263, 2); put(prefix, 345, 155);
  let sum = 0; for (let i = 0; i < 512; i++) sum += h[i];
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return h;
}

async function zipToTarGz(zip, onProgress) {
  const tailStart = Math.max(0, zip.size - 65557);
  const tail = new DataView(await zip.slice(tailStart).arrayBuffer());
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (u32(tail, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('zip 파일이 아니거나 손상됐어요');
  const count = u16(tail, eocd + 10), cdSize = u32(tail, eocd + 12), cdOff = u32(tail, eocd + 16);
  const cd = new DataView(await zip.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const dec = new TextDecoder();
  const entries = [];
  for (let p = 0, k = 0; k < count; k++) {
    if (u32(cd, p) !== 0x02014b50) throw new Error('zip 목록을 읽지 못했어요');
    const method = u16(cd, p + 10), csize = u32(cd, p + 20), usize = u32(cd, p + 24);
    const nlen = u16(cd, p + 28), xlen = u16(cd, p + 30), clen = u16(cd, p + 32), loff = u32(cd, p + 42);
    const name = dec.decode(new Uint8Array(cd.buffer, p + 46, nlen));
    entries.push({ name, method, csize, usize, loff });
    p += 46 + nlen + xlen + clen;
  }
  const files = entries.filter((e) => !e.name.endsWith('/'));
  if (!files.some((e) => /(^|\/)am\/final\.mdl$/.test(e.name))) throw new Error('Vosk 모델 zip이 아닌 것 같아요 (am/final.mdl 없음)');
  const tops = new Set(files.map((e) => e.name.split('/')[0]));
  const needTop = !(tops.size === 1 && files.every((e) => e.name.includes('/')));
  const total = files.reduce((a, e) => a + e.csize, 0);
  let done = 0, words = '';
  const parts = [];
  // 폴더 항목을 먼저 넣어야 Vosk 저장소(IDBFS) 동기화가 실패하지 않습니다
  const dirs = new Set();
  for (const e of files) {
    const segs = ((needTop ? 'model/' : '') + e.name).split('/');
    for (let i = 1; i < segs.length; i++) dirs.add(segs.slice(0, i).join('/') + '/');
  }
  for (const d of [...dirs].sort((a, b) => a.split('/').length - b.split('/').length)) parts.push(tarHeader(d, 0, true));
  for (const e of files) {
    const lh = new DataView(await zip.slice(e.loff, e.loff + 30).arrayBuffer());
    if (u32(lh, 0) !== 0x04034b50) throw new Error('zip 항목을 읽지 못했어요: ' + e.name);
    const start = e.loff + 30 + u16(lh, 26) + u16(lh, 28);
    let data = zip.slice(start, start + e.csize);
    if (e.method === 8) data = await new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
    else if (e.method !== 0) throw new Error('지원하지 않는 압축 방식: ' + e.method);
    if (data.size !== e.usize) throw new Error('압축 해제 크기가 맞지 않아요: ' + e.name);
    const name = (needTop ? 'model/' : '') + e.name;
    parts.push(tarHeader(name, data.size), data);
    const pad = (512 - (data.size % 512)) % 512; if (pad) parts.push(new Uint8Array(pad));
    if (/(^|\/)graph\/words\.txt$/.test(e.name) || (!words && /(^|\/)words\.txt$/.test(e.name))) words = await data.text();
    done += e.csize; onProgress && onProgress(done / total);
  }
  parts.push(new Uint8Array(1024));
  const tarGz = new Blob(parts).stream().pipeThrough(new CompressionStream('gzip'));
  return { tarGz, words };
}

async function fetchWithProgress(url, onProgress) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('내려받기 실패 (HTTP ' + r.status + ')');
  const total = +r.headers.get('Content-Length') || 86.9e6;
  const reader = r.body.getReader(); const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    chunks.push(value); got += value.length; onProgress(Math.min(got / total, 1));
  }
  return new Blob(chunks, { type: 'application/zip' });
}

async function installModel(zipBlob) {
  const bar = $('modelBar'), st = $('modelStatus');
  st.className = 'note'; st.textContent = '모델 변환 중… (1~3분, 화면을 끄지 마세요)';
  const { tarGz, words } = await zipToTarGz(zipBlob, (p) => { bar.style.width = (p * 100).toFixed(0) + '%'; });
  // 이전 모델 정리
  await wake.unload();
  if (S.modelId) await new Promise((res) => { // 이전 모델의 압축 해제본 삭제
    try { const r = indexedDB.deleteDatabase('/vosk'); r.onsuccess = r.onerror = () => res(); r.onblocked = () => setTimeout(res, 3000); } catch (e) { res(); }
  });
  const cache = await caches.open(MODEL_CACHE);
  for (const req of await cache.keys()) await cache.delete(req);
  S.modelId = Date.now().toString(36); store.set(S);
  st.textContent = '저장 중…';
  await cache.put(modelUrl(), new Response(tarGz, { headers: { 'Content-Type': 'application/gzip' } }));
  await cache.put(wordsUrl(), new Response(words || '', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) {}
  st.textContent = '모델 불러오는 중…';
  await wake.load();
  st.className = 'note ok'; st.textContent = '설치 완료! 호출어 인식 모델이 태블릿에 저장됐어요.';
  bar.style.width = '100%';
  refreshVocabNote();
}

/* ------------------------------------------------------------------ 손뼉 두 번으로 부르기 (태블릿 안에서 소리 크기만 봄) */
// 손뼉 감지기: 10ms 단위 소리 크기로 '갑자기 커졌다가 금방 작아지는 소리'를 찾고, 두 번이 0.15~0.9초 간격이면 신호
function makeClap(opts = {}) {
  const F = 160; // 10ms
  const k = opts.k || 5, minAbs = opts.minAbs || 0.01, jump = opts.jump || 2.5, hfMin = opts.hfMin || 0.6;
  let bg = 0.002, prev = 0, frame = 0, buf = new Float32Array(F), n = 0, last = 0;
  let cand = null;           // {t, peak, frames}
  let lastClap = -1e9, firstClap = null;
  const out = [];
  function onFrame(e, hf) {
    frame++;
    const t = frame * 10;
    if (cand) {
      cand.frames++;
      if (e > cand.peak) cand.peak = e;
      // 손뼉: 120ms 안에 최고점의 25% 아래로 떨어져야 함
      if (e < cand.peak * 0.3) { const c = cand; cand = null; if (c.frames <= 20) clap(c.t); }
      else if (cand.frames > 20) cand = null;
    } else if (e > Math.max(minAbs, bg * k) && e > prev * jump && hf > hfMin && t - lastClap > 120) {
      cand = { t, peak: e, frames: 0 };
    }
    if (!cand) bg = e < bg ? bg * 0.8 + e * 0.2 : bg * 0.995 + e * 0.005;
    prev = e;
  }
  function clap(t) {
    lastClap = t;
    if (firstClap != null && t - firstClap >= 150 && t - firstClap <= 900) { firstClap = null; out.push(t); if (opts.onDouble) opts.onDouble(t); }
    else firstClap = t;
  }
  return {
    push(pcm) { for (let i = 0; i < pcm.length; i++) { buf[n++] = pcm[i]; if (n === F) { let s = 0, d = 0; for (let j = 0; j < F; j++) { s += buf[j] * buf[j]; const x = buf[j] - (j ? buf[j - 1] : last); d += x * x; } last = buf[F - 1]; onFrame(Math.sqrt(s / F), d / (s + 1e-12)); n = 0; } } },
    out, get bg() { return bg; },
  };
}
const CLAP_SENS = { low: { k: 8, minAbs: 0.03 }, mid: { k: 5, minAbs: 0.01 }, high: { k: 4, minAbs: 0.005 } };
let clapDet = null, clapCb = null;
function startClap(cb) { clapCb = cb; clapDet = makeClap(Object.assign({}, CLAP_SENS[S.clapSens] || CLAP_SENS.mid, { onDouble: () => { if (clapCb) clapCb(); } })); }
function stopClap() { clapDet = null; clapCb = null; }

/* ------------------------------------------------------------------ 정확한 한국어 모델 설치 */
async function koInstalled() {
  if (!S.koReady || !('caches' in window)) return false;
  try {
    const c = await caches.open(KO_CACHE);
    for (const f of KO_FILES) if (!(await c.match(koUrl(f.name)))) return false;
    return true;
  } catch (e) { return false; }
}

async function installKo(onProgress) {
  const total = KO_FILES.reduce((a, f) => a + f.size, 0); let got = 0;
  const c = await caches.open(KO_CACHE);
  S.koReady = false; store.set(S);
  for (const f of KO_FILES) {
    const blobs = [];
    for (const part of f.parts) {
      let r;
      for (let tries = 0; ; tries++) { // 와이파이가 잠깐 끊겨도 다시 시도
        try { r = await fetch(koUrl(part), { cache: 'no-store' }); if (r.ok) break; throw new Error('HTTP ' + r.status); }
        catch (e) { if (tries >= 3) throw new Error('내려받기 실패 (' + e.message + ')'); await new Promise((res) => setTimeout(res, 2000 * (tries + 1))); }
      }
      const reader = r.body.getReader(); const chunks = [];
      for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length; onProgress(Math.min(got / total, 1)); }
      blobs.push(new Blob(chunks));
    }
    const blob = new Blob(blobs);
    if (blob.size !== f.size) throw new Error('파일 크기가 맞지 않아요 (' + f.name + '). 다시 받아 주세요.');
    await c.put(koUrl(f.name), new Response(blob, { headers: { 'Content-Type': 'application/octet-stream' } }));
  }
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) {}
  S.koReady = true; store.set(S);
}

/* ------------------------------------------------------------------ 호출어 감지 */
// 한글을 자모로 풀어 비교 (된소리는 예사소리로: 쑤→수). 음성 인식이 한두 소리를 틀려도 호출어를 찾기 위함
function jamo(t) {
  const out = [], tense = { 1: 0, 4: 3, 8: 7, 10: 9, 13: 12 };
  for (const ch of norm(t)) {
    const c = ch.charCodeAt(0) - 0xac00;
    if (c < 0 || c > 11171) { out.push(ch); continue; }
    let L = Math.floor(c / 588); const V = Math.floor((c % 588) / 28), T = c % 28;
    if (L in tense) L = tense[L];
    out.push('L' + L, 'V' + V); if (T) out.push('T' + T);
  }
  return out;
}
// 들린 말 속에서 호출어와 가장 비슷한 부분의 차이(편집 거리)
function fuzzyDist(heard, target) {
  const s = jamo(heard), t = jamo(target), n = t.length;
  if (!n || !s.length) return Infinity;
  let prev = new Array(n + 1); for (let j = 0; j <= n; j++) prev[j] = j;
  let best = prev[n];
  for (let i = 1; i <= s.length; i++) {
    const cur = [0];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
    best = Math.min(best, cur[n]); prev = cur;
  }
  return best;
}
const SENS = { low: 0, mid: 0.2, high: 0.34 };
const norm = (t) => (t || '').replace(/\[unk\]/g, '').replace(/[^\p{L}\p{N}]/gu, '');
const splitList = (t) => (t || '').split(/[,，]/).map((x) => x.trim()).filter(Boolean);

const wake = {
  model: null, rec: null, vocab: null, loading: null, onDetect: null, onText: null, lastText: '', worker: null,
  get kind() { return this.worker ? 'ko' : this.model ? 'vosk' : null; },

  // 정확한 한국어 모델(워커)을 불러옴
  loadKo() {
    return new Promise((resolve, reject) => {
      const w = new Worker('sherpa/kws-worker.js?v=' + APP_VERSION);
      const to = setTimeout(() => { w.terminate(); reject(new Error('모델 불러오기 시간 초과')); }, 240000);
      w.onerror = (e) => { clearTimeout(to); w.terminate(); reject(new Error('인식기를 시작하지 못했어요: ' + (e.message || '알 수 없음'))); };
      w.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'ready') {
          clearTimeout(to);
          w.onmessage = (ev) => this.onWorker(ev.data);
          w.onerror = (ev) => console.warn('kws worker', ev.message);
          this.worker = w; resolve({ kind: 'ko' });
        } else if (m.type === 'error') {
          clearTimeout(to); w.terminate();
          reject(new Error('모델 오류: ' + m.msg + ' (저장 공간·메모리가 부족하거나 모델이 손상됐을 수 있어요. 설정에서 다시 받아 보세요)'));
        }
      };
      const files = {}; for (const f of KO_FILES) files[f.key] = koUrl(f.name);
      w.postMessage({ cmd: 'init', cache: KO_CACHE, files });
    });
  },
  onWorker(m) {
    if (m.type === 'text' && this.rec && this.rec.ko) this.rec.handle(m.text, m.final);
    else if (m.type === 'error') console.warn('kws', m.msg);
    else if (m.type === 'stats') this.stats = m;
    else if (m.type === 'slow' && current === 'idle') corner('warn', '태블릿이 바빠서 소리를 일부 놓치고 있어요');
  },

  async load() {
    if (this.model) return this.model;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      if (await koInstalled()) { this.model = await this.loadKo(); this.vocab = null; return this.model; }
      if (!window.Vosk) throw new Error('Vosk 라이브러리를 불러오지 못했어요 (인터넷 연결 확인)');
      if (!navigator.serviceWorker || !navigator.serviceWorker.controller) throw new Error('앱 준비 중이에요. 화면을 새로고침해 주세요.');
      const m = await new Promise((resolve, reject) => {
        const model = new Vosk.Model(modelUrl(), -1);
        const to = setTimeout(() => { try { model.terminate(); } catch (e) {} reject(new Error('모델 불러오기 시간 초과')); }, 300000);
        model.on('load', (msg) => { clearTimeout(to); if (msg.result) resolve(model); else reject(new Error('모델을 불러오지 못했어요. 설정에서 모델을 다시 받아 주세요.')); });
        model.on('error', (msg) => { clearTimeout(to); reject(new Error('모델 오류: ' + (msg.error || '알 수 없음') + ' (저장 공간이 부족하거나 모델이 손상됐을 수 있어요)')); });
      });
      this.model = m;
      await this.loadVocab();
      return m;
    })();
    try { return await this.loading; } finally { this.loading = null; }
  },
  async unload() {
    this.stop();
    if (this.worker) { this.worker.terminate(); this.worker = null; this.model = null; }
    if (this.model) { try { this.model.terminate(); } catch (e) {} this.model = null; }
    this.vocab = null;
  },
  async loadVocab() {
    try {
      const c = await caches.open(MODEL_CACHE); const r = await c.match(wordsUrl());
      const txt = r ? await r.text() : '';
      const set = new Set();
      for (const line of txt.split('\n')) { const w = line.split(/\s+/)[0]; if (w && !w.startsWith('<') && !w.startsWith('#')) set.add(w); }
      this.vocab = set.size ? set : null;
    } catch (e) { this.vocab = null; }
  },
  // 호출어를 모델 단어들로 쪼개기 (예: "별아" → "별 아")
  segment(phrase) {
    if (!this.vocab) return null;
    const out = [];
    for (const word of phrase.trim().split(/\s+/)) {
      if (this.vocab.has(word)) { out.push(word); continue; }
      const n = word.length, best = new Array(n + 1).fill(null); best[0] = [];
      for (let i = 0; i < n; i++) {
        if (!best[i]) continue;
        for (let j = i + 1; j <= n; j++) {
          const sub = word.slice(i, j);
          if (this.vocab.has(sub) && (!best[j] || best[j].length > best[i].length + 1)) best[j] = best[i].concat(sub);
        }
      }
      if (!best[n]) return null;
      out.push(...best[n]);
    }
    return out.join(' ');
  },
  forms() {
    return {
      adult: [S.wakeAdult, ...splitList(S.wakeAdultAlt)].filter(Boolean),
      kid: [S.wakeKid, ...splitList(S.wakeKidAlt)].filter(Boolean),
    };
  },
  grammar() {
    if (!S.grammar || !this.vocab) return null;
    const f = this.forms(), phrases = new Set();
    // 사전에 없는 호출어가 하나라도 있으면 집중 인식을 쓰지 않음 (그 호출어를 영영 못 듣게 되므로)
    for (const p of [...f.adult, ...f.kid]) { const seg = this.segment(p); if (!seg) return null; phrases.add(seg); }
    if (!phrases.size) return null;
    phrases.add('[unk]');
    return JSON.stringify([...phrases]);
  },
  check(text) {
    const t = norm(text); if (!t) return null;
    const f = this.forms();
    if (f.adult.some((w) => norm(w) && t.includes(norm(w)))) return 'adult';
    if (f.kid.some((w) => norm(w) && t.includes(norm(w)))) return 'kid';
    // 정확히 같지 않아도 자모가 거의 같으면 인정 (민감도 설정)
    const ratio = SENS[S.wakeSens] == null ? 0.2 : SENS[S.wakeSens];
    const near = (list) => list.some((w) => { const n = jamo(w).length; return n >= 4 && fuzzyDist(text, w) <= Math.floor(n * ratio); });
    if (ratio > 0 && near(f.adult)) return 'adult';
    if (ratio > 0 && near(f.kid)) return 'kid';
    return null;
  },
  similarity(text) {
    const f = this.forms(); let best = 0;
    for (const w of [...f.adult, ...f.kid]) { const n = jamo(w).length; if (n) best = Math.max(best, 1 - Math.min(n, fuzzyDist(text, w)) / n); }
    return Math.round(best * 100);
  },
  start() {
    this.stop();
    if (!this.model) return;
    if (this.worker) {
      const rec = { ko: true };
      rec.handle = (text, final) => {
        if (this.rec !== rec) return;
        if (this.onText) this.onText(text, final);
        const who = this.check(text);
        if (who && this.onDetect) { const cb = this.onDetect; this.stop(); cb(who); }
      };
      this.worker.postMessage({ cmd: 'reset' });
      this.rec = rec; return;
    }
    const g = this.grammar();
    const rec = g ? new this.model.KaldiRecognizer(16000, g) : new this.model.KaldiRecognizer(16000);
    const handle = (text, final) => {
      if (this.rec !== rec) return;
      if (this.onText) this.onText(text, final);
      const who = this.check(text);
      if (who && this.onDetect) { const cb = this.onDetect; this.stop(); cb(who); }
    };
    rec.on('partialresult', (m) => handle(m.result.partial, false));
    rec.on('result', (m) => handle(m.result.text, true));
    this.rec = rec; voskBuf = []; voskLen = 0;
  },
  stop() {
    if (this.rec) {
      const r = this.rec; this.rec = null;
      if (r.ko) { if (this.worker) this.worker.postMessage({ cmd: 'reset' }); } else { try { r.remove(); } catch (e) {} }
    }
  },
};

/* ------------------------------------------------------------------ 집 난방기 (스마트라이프 → Cloudflare Worker 중계) */
const home = {
  on: () => !!(S.homeUrl && S.homeToken),
  names: () => (S.homeDevices || '').split(',').map((x) => x.trim()).filter(Boolean),
  daysSinceRenew() {
    if (!S.homeRenewed) return null;
    const d = new Date(S.homeRenewed + 'T00:00:00');
    return isNaN(d) ? null : Math.floor((Date.now() - d) / 86400000);
  },
  tools() {
    if (!this.on()) return [];
    const names = this.names();
    const dev = names.length ? { type: 'STRING', enum: names, description: '기기 이름' } : { type: 'STRING', description: '기기 이름' };
    return [
      { name: 'get_heating_status', description: '집 난방기의 켜짐 여부, 설정 온도, 현재 온도를 확인한다. device를 비우면 모든 기기를 확인한다.',
        parameters: { type: 'OBJECT', properties: { device: dev } } },
      { name: 'set_heating', description: '집 난방기를 켜거나 끄거나 설정 온도를 바꾼다. 사용자에게 무엇을 바꿀지 확인받은 뒤에만 호출한다.',
        parameters: { type: 'OBJECT', properties: {
          device: dev,
          power: { type: 'BOOLEAN', description: '켜기는 true, 끄기는 false. 바꾸지 않으면 생략.' },
          temperature: { type: 'NUMBER', description: '설정 온도(섭씨). 바꾸지 않으면 생략.' },
        }, required: ['device'] } },
    ];
  },
  async request(path, body) {
    const base = (S.homeUrl || '').trim().replace(/\/+$/, '');
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(base + path, {
        method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', 'X-Home-Token': S.homeToken },
        body: JSON.stringify(body || {}),
      });
      const j = await r.json().catch(() => null);
      return j || { ok: false, error: 'server', message: '중계 서버 응답을 읽지 못했어요 (' + r.status + ')' };
    } catch (e) {
      return { ok: false, error: 'network', message: e.name === 'AbortError' ? '중계 서버가 응답하지 않아요' : '중계 서버에 연결하지 못했어요 (인터넷 또는 주소 확인)' };
    } finally { clearTimeout(to); }
  },
  async call(name, args) {
    if (!this.on()) return { ok: false, message: '난방기 기능이 설정되지 않았어요' };
    if (name === 'get_heating_status') return this.request('/status', args.device ? { device: args.device } : {});
    if (name === 'set_heating') {
      const body = { device: args.device };
      if (typeof args.power === 'boolean') body.power = args.power;
      if (args.temperature != null && args.temperature !== '') body.temperature = Number(args.temperature);
      return this.request('/control', body);
    }
    return { ok: false, message: '알 수 없는 도구: ' + name };
  },
};

/* ------------------------------------------------------------------ 블루투스 (앱 전용: 이미 페어링된 기기만) */
const bt = {
  on: () => !!(APP && APP.btList),
  seq: 0, waits: {},
  list() { try { return JSON.parse(APP.btList()); } catch (e) { return { ok: false, devices: [] }; } },
  tools() {
    if (!this.on()) return [];
    const names = (this.list().devices || []).map((d) => d.name).filter(Boolean);
    const dev = names.length ? { type: 'STRING', enum: names, description: '블루투스 기기 이름' } : { type: 'STRING', description: '블루투스 기기 이름' };
    return [
      { name: 'bluetooth_devices', description: '태블릿에 등록(페어링)된 블루투스 기기 목록과 각 기기가 지금 연결돼 있는지 확인한다.' },
      { name: 'bluetooth_connect', description: '등록된 블루투스 기기(스피커, 이어폰 등)에 태블릿을 연결한다. 사용자가 말한 이름과 가장 비슷한 기기를 고른다.',
        parameters: { type: 'OBJECT', properties: { device: dev }, required: ['device'] } },
      { name: 'bluetooth_disconnect', description: '연결된 블루투스 기기의 연결을 끊는다.',
        parameters: { type: 'OBJECT', properties: { device: dev }, required: ['device'] } },
    ];
  },
  has(name) { return /^bluetooth_/.test(name); },
  call(name, args) {
    if (!this.on()) return Promise.resolve({ ok: false, message: '블루투스는 태블릿 앱에서만 쓸 수 있어요' });
    if (name === 'bluetooth_devices') return Promise.resolve(this.list());
    const id = ++this.seq;
    return new Promise((res) => {
      const to = setTimeout(() => { delete this.waits[id]; res({ ok: false, message: '블루투스 응답이 없어요' }); }, 20000);
      this.waits[id] = (r) => { clearTimeout(to); res(r); };
      if (name === 'bluetooth_connect') APP.btConnect(id, String(args.device || ''));
      else if (name === 'bluetooth_disconnect') APP.btDisconnect(id, String(args.device || ''));
      else { clearTimeout(to); delete this.waits[id]; res({ ok: false, message: '알 수 없는 도구: ' + name }); }
    });
  },
};
window.onAppBt = (id, json) => { const f = bt.waits[id]; if (!f) return; delete bt.waits[id]; let r; try { r = JSON.parse(json); } catch (e) { r = { ok: false }; } f(r); };

/* ------------------------------------------------------------------ 음악 (앱 전용: 지니뮤직 등 태블릿의 음악 앱) */
const music = {
  on: () => false, // 사용자 요청으로 음악 기능 꺼 둠 (대화가 끝나면 노래가 저절로 나오는 문제)
  j(t) { try { return JSON.parse(t); } catch (e) { return { ok: false }; } },
  tools() {
    if (!this.on()) return [];
    return [
      { name: 'music_control', description: '사용자가 "지니뮤직"이라고 직접 말했을 때만 쓴다. 태블릿의 음악 앱(지니뮤직)을 재생, 멈춤, 다음 곡, 이전 곡으로 조절한다.',
        parameters: { type: 'OBJECT', properties: { action: { type: 'STRING', enum: ['play', 'pause', 'next', 'previous'], description: '재생 play, 멈춤 pause, 다음 곡 next, 이전 곡 previous' } }, required: ['action'] } },
      { name: 'music_play_search', description: '사용자가 "지니뮤직"이라고 직접 말했을 때만 쓴다. 지니뮤직에서 노래, 가수, 앨범, 장르를 찾아 튼다. 예: "아이유 노래", "동요", "신나는 노래".',
        parameters: { type: 'OBJECT', properties: { query: { type: 'STRING', description: '찾을 노래·가수·장르' } }, required: ['query'] } },
      { name: 'music_volume', description: '태블릿 음악 소리 크기를 바꾼다. level(0~100)이나 change(up/down) 중 하나를 쓴다.',
        parameters: { type: 'OBJECT', properties: { level: { type: 'NUMBER', description: '0~100' }, change: { type: 'STRING', enum: ['up', 'down'] } } } },
    ];
  },
  has(name) { return /^music_/.test(name); },
  // 음악은 이번 대화에서 "지니뮤직"이라고 직접 말했을 때만 틂 (아이들 대화에 잘못 켜지는 것 방지)
  asked: () => /지니|genie|진이\s*뮤|지니어스/i.test(talk.heard || ''),
  refuse: { ok: false, message: '음악은 "지니뮤직"이라는 말이 들어가야 틀 수 있어요. 예: "지니뮤직에서 동요 틀어 줘". 사용자에게 이렇게 다시 말해 달라고 짧게 알려 줘.' },
  // 재생은 대화가 끝난 뒤에 실행 (AI 목소리와 겹치면 음악 앱이 멈춰 버림)
  call(name, args) {
    if (!this.on()) return Promise.resolve({ ok: false, message: '음악 조절은 태블릿 앱에서만 돼요' });
    if (name === 'music_control') {
      const a = String(args.action || '');
      if (a === 'pause') { talk.musicWas = false; talk.musicAfter = null; return Promise.resolve(this.j(APP.mediaKey('pause'))); }
      if (!this.asked()) return Promise.resolve(this.refuse);
      talk.musicAfter = { key: a }; talk.musicWas = false;
      return Promise.resolve({ ok: true, message: '대화가 끝나면 바로 실행돼요. 짧게 대답하고 대화를 끝내.' });
    }
    if (name === 'music_play_search') {
      if (!this.asked()) return Promise.resolve(this.refuse);
      const info = this.j(APP.mediaInfo());
      if (info.genie === false) return Promise.resolve({ ok: false, message: '태블릿에 지니뮤직이 없어요' });
      talk.musicAfter = { search: String(args.query || '') }; talk.musicWas = false;
      return Promise.resolve({ ok: true, message: '대화가 끝나면 지니뮤직에서 틀어요. 짧게 대답하고 대화를 끝내.' });
    }
    if (name === 'music_volume') {
      const lv = args.level != null && args.level !== '' ? Math.round(+args.level) : -1;
      const d = args.change === 'up' ? 1 : args.change === 'down' ? -1 : 0;
      return Promise.resolve(this.j(APP.mediaVolume(lv, d)));
    }
    return Promise.resolve({ ok: false, message: '알 수 없는 도구: ' + name });
  },
  // 대화가 끝난 뒤: 부탁받은 재생을 하거나, 부르기 전에 나오던 음악을 다시 틂
  afterTalk() {
    if (!this.on()) return;
    const after = talk.musicAfter, was = talk.musicWas; talk.musicAfter = null; talk.musicWas = false;
    setTimeout(() => {
      if (after && after.search) { const r = this.j(APP.mediaSearch(after.search)); if (!r.ok && r.message) toast(r.message, 7000); }
      else if (after && after.key) APP.mediaKey(after.key);
      else if (was) APP.mediaKey('play');
    }, 700);
  },
};

/* ------------------------------------------------------------------ 아이 폰 찾기 (앱 전용, 집 와이파이로 신호) */
const phones = {
  on: () => !!(APP && APP.phoneRing) && (S.phones || []).length > 0,
  norm: (t) => String(t || '').replace(/\s|폰|핸드폰|휴대폰|전화|의$/g, '').toLowerCase(),
  // 말한 이름과 가장 가까운 등록 이름 (받아 적기가 조금 틀려도: 한 글자 차이까지)
  match(q) {
    const k = this.norm(q), list = S.phones || [];
    if (!k) return list.length === 1 ? list[0] : null;
    let best = null, bd = 9;
    for (const n of list) {
      const m = this.norm(n);
      if (m === k || k.includes(m) || m.includes(k)) return n;
      const d = editDist(k, m); if (d < bd) { bd = d; best = n; }
    }
    return bd <= 1 ? best : null;
  },
  tools() {
    if (!this.on()) return [];
    return [{ name: 'find_phone', description: '가족의 휴대폰을 찾도록 그 폰을 크게 울린다. 누구 폰인지 사용자가 말한 이름을 그대로 넣는다. stop 이 true 면 울림을 멈춘다.',
      parameters: { type: 'OBJECT', properties: { owner: { type: 'STRING', description: '폰 주인 이름 (사용자가 말한 그대로)' }, stop: { type: 'BOOLEAN', description: '울림 멈추기면 true' } }, required: ['owner'] } }];
  },
  has: (name) => name === 'find_phone',
  ring(name, stop) {
    const id = ++bt.seq;
    return new Promise((res) => {
      const to = setTimeout(() => { delete bt.waits[id]; res({ ok: false, message: '응답이 없어요' }); }, 15000);
      bt.waits[id] = (r) => { clearTimeout(to); res(r); };
      APP.phoneRing(id, name, !!stop);
    });
  },
  async call(name, args) {
    const who = this.match(args.owner);
    if (!who) return { ok: false, message: '등록된 폰이 아니에요. 부모님이 설정에서 이름을 추가해야 해요.' };
    const r = await this.ring(who, args.stop);
    // 이름은 다시 말하지 않도록 결과에서 뺌
    return { ok: !!r.ok, message: r.ok ? (args.stop ? '울림을 멈췄어요' : '폰이 울리고 있어요. 소리 나는 쪽으로 가 보라고 말해 줘.') : '폰이 대답하지 않아요. 폰이 집 와이파이에 연결돼 있는지 확인해 보라고 말해 줘.' };
  },
};
function editDist(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/* ------------------------------------------------------------------ 기억 메모 ("기억해 둬") : 태블릿 안에만 저장 */
const memos = {
  KEY: 'voiceai.memos',
  all() { try { return JSON.parse(localStorage.getItem(this.KEY) || '[]'); } catch (e) { return []; } },
  save(list) { try { localStorage.setItem(this.KEY, JSON.stringify(list.slice(-200))); } catch (e) {} },
  today() { const d = new Date(); return d.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }); },
  tools() {
    return [
      { name: 'remember', description: '사용자가 "기억해 둬", "메모해 둬"라고 한 내용을 태블릿에 저장한다. 날짜는 "오늘", "내일" 대신 실제 날짜로 바꿔서 한 문장으로 저장한다.',
        parameters: { type: 'OBJECT', properties: { text: { type: 'STRING', description: '기억할 내용 한 문장' } }, required: ['text'] } },
      { name: 'recall', description: '전에 기억해 둔 메모를 모두 가져온다. 사용자가 전에 말해 둔 것을 묻거나("두부 유통기한 언제야?", "뭐 기억해 뒀어?") 그럴 수 있을 때 먼저 호출한다.' },
      { name: 'forget', description: '기억해 둔 메모를 지운다. recall 로 받은 번호(id)를 넣는다.',
        parameters: { type: 'OBJECT', properties: { id: { type: 'NUMBER', description: '지울 메모 번호' } }, required: ['id'] } },
    ];
  },
  has: (name) => name === 'remember' || name === 'recall' || name === 'forget',
  call(name, args) {
    const list = this.all();
    if (name === 'remember') {
      const text = String(args.text || '').trim();
      if (!text) return Promise.resolve({ ok: false, message: '기억할 내용이 비어 있어요' });
      const id = list.reduce((m, x) => Math.max(m, x.id), 0) + 1;
      list.push({ id, text, at: Date.now() }); this.save(list);
      return Promise.resolve({ ok: true, id, message: '기억했어요' });
    }
    if (name === 'recall') {
      return Promise.resolve({ ok: true, today: this.today(), memos: list.map((m) => ({ id: m.id, text: m.text, saved: new Date(m.at).toLocaleDateString('ko-KR') })) });
    }
    if (name === 'forget') {
      const n = list.filter((m) => m.id !== Number(args.id));
      if (n.length === list.length) return Promise.resolve({ ok: false, message: '그 번호의 메모가 없어요' });
      this.save(n); return Promise.resolve({ ok: true, message: '지웠어요' });
    }
    return Promise.resolve({ ok: false });
  },
};

/* ------------------------------------------------------------------ 날씨 (Open-Meteo: 키 없이 무료, 위치 좌표만 보냄) */
const WCODE = { 0: '맑음', 1: '대체로 맑음', 2: '구름 조금', 3: '흐림', 45: '안개', 48: '짙은 안개', 51: '약한 이슬비', 53: '이슬비', 55: '강한 이슬비', 56: '어는 이슬비', 57: '어는 이슬비',
  61: '약한 비', 63: '비', 65: '강한 비', 66: '어는 비', 67: '어는 비', 71: '약한 눈', 73: '눈', 75: '많은 눈', 77: '싸락눈', 80: '약한 소나기', 81: '소나기', 82: '강한 소나기',
  85: '약한 눈보라', 86: '눈보라', 95: '뇌우', 96: '우박 동반 뇌우', 99: '강한 우박 동반 뇌우' };
const weather = {
  tools() {
    return [{ name: 'get_weather', description: '날씨, 기온, 비·눈 올 확률, 미세먼지를 실제로 조회한다. 오늘·내일·모레 예보 포함. place 를 비우면 우리 집 동네 날씨.',
      parameters: { type: 'OBJECT', properties: { place: { type: 'STRING', description: '다른 지역을 물었을 때만 지역 이름 (예: 부산, 제주)' } } } }];
  },
  has: (name) => name === 'get_weather',
  async geocode(q) {
    const tries = [q, q.replace(/(특별시|광역시|특별자치시|특별자치도|도|시|군|구|읍|면|동)$/, ''), q.split(/\s+/).pop()];
    for (const t of tries) {
      if (!t) continue;
      try {
        const r = await fetch('https://geocoding-api.open-meteo.com/v1/search?count=1&language=ko&name=' + encodeURIComponent(t));
        const j = await r.json();
        if (j.results && j.results[0]) return { lat: j.results[0].latitude, lon: j.results[0].longitude, name: j.results[0].name };
      } catch (e) {}
    }
    return null;
  },
  grade(pm10, pm25) {
    const g10 = pm10 == null ? -1 : pm10 <= 30 ? 0 : pm10 <= 80 ? 1 : pm10 <= 150 ? 2 : 3;
    const g25 = pm25 == null ? -1 : pm25 <= 15 ? 0 : pm25 <= 35 ? 1 : pm25 <= 75 ? 2 : 3;
    return ['좋음', '보통', '나쁨', '매우 나쁨'][Math.max(g10, g25)] || '알 수 없음';
  },
  async call(name, args) {
    let lat = +S.weatherLat, lon = +S.weatherLon, place = S.weatherPlace || '우리 동네';
    if (args.place && String(args.place).trim()) {
      const g = await this.geocode(String(args.place).trim());
      if (!g) return { ok: false, message: '"' + args.place + '" 위치를 찾지 못했어요' };
      lat = g.lat; lon = g.lon; place = args.place;
    }
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 10000);
    try {
      const q = 'latitude=' + lat + '&longitude=' + lon + '&timezone=Asia%2FSeoul';
      const [w, a] = await Promise.all([
        fetch('https://api.open-meteo.com/v1/forecast?' + q + '&forecast_days=3&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum&hourly=temperature_2m,precipitation_probability,weather_code', { signal: ctl.signal }).then((r) => r.json()),
        fetch('https://air-quality-api.open-meteo.com/v1/air-quality?' + q + '&current=pm10,pm2_5', { signal: ctl.signal }).then((r) => r.json()).catch(() => null),
      ]);
      const c = w.current || {}, d = w.daily || {}, h = w.hourly || {};
      const days = (d.time || []).map((t, i) => ({ day: ['오늘', '내일', '모레'][i] || t, date: t, sky: WCODE[d.weather_code[i]] || '', max: d.temperature_2m_max[i], min: d.temperature_2m_min[i], rainChance: d.precipitation_probability_max[i], rainMm: d.precipitation_sum[i] }));
      // 지금부터 12시간, 3시간 간격
      const now = Date.now(), hours = [];
      (h.time || []).forEach((t, i) => { const ms = new Date(t + ':00+09:00').getTime(); const hr = +t.slice(11, 13); if (ms >= now - 3600e3 && hours.length < 5 && hr % 3 === 0) hours.push({ time: (t.slice(0, 10) === (d.time || [])[0] ? '오늘 ' : '내일 ') + hr + '시', temp: h.temperature_2m[i], rainChance: h.precipitation_probability[i], sky: WCODE[h.weather_code[i]] || '' }); });
      const ac = (a && a.current) || {};
      return { ok: true, place, now: { sky: WCODE[c.weather_code] || '', temp: c.temperature_2m, feelsLike: c.apparent_temperature, humidity: c.relative_humidity_2m, windMs: c.wind_speed_10m != null ? Math.round(c.wind_speed_10m / 3.6 * 10) / 10 : null },
        dust: { pm10: ac.pm10, pm25: ac.pm2_5, grade: this.grade(ac.pm10, ac.pm2_5) }, days, nextHours: hours,
        hint: '온도는 섭씨. 짧게 핵심만 말하고, 비 올 확률이 높으면 우산, 미세먼지가 나쁨 이상이면 마스크를 챙기라고 말해 줘.' };
    } catch (e) {
      return { ok: false, message: e.name === 'AbortError' ? '날씨 서버가 응답하지 않아요' : '날씨를 가져오지 못했어요 (인터넷 확인)' };
    } finally { clearTimeout(to); }
  },
};

/* ------------------------------------------------------------------ 타이머와 알람 (태블릿 안에서만) */
const DAYS = '일월화수목금토';
const timers = {
  TK: 'voiceai.timer', AK: 'voiceai.alarms',
  timer() { try { const t = JSON.parse(localStorage.getItem(this.TK) || 'null'); return t && t.end ? t : null; } catch (e) { return null; } },
  setTimer(t) { try { if (t) localStorage.setItem(this.TK, JSON.stringify(t)); else localStorage.removeItem(this.TK); } catch (e) {} this.render(); },
  alarms() { try { return JSON.parse(localStorage.getItem(this.AK) || '[]'); } catch (e) { return []; } },
  saveAlarms(l) { try { localStorage.setItem(this.AK, JSON.stringify(l)); } catch (e) {} },
  // 반복: once / everyday / weekdays / weekend / "월수금" 처럼 요일 글자
  days(rep) {
    rep = String(rep || 'once');
    if (rep === 'once') return null;
    if (rep === 'everyday' || /매일/.test(rep)) return [0, 1, 2, 3, 4, 5, 6];
    if (rep === 'weekdays' || /평일|주중/.test(rep)) return [1, 2, 3, 4, 5];
    if (rep === 'weekend' || /주말/.test(rep)) return [0, 6];
    const d = [...rep].map((c) => DAYS.indexOf(c)).filter((i) => i >= 0);
    return d.length ? [...new Set(d)].sort() : null;
  },
  repText(a) {
    if (a.date) return a.date.slice(5).replace('-', '/') + ' 한 번';
    if (!a.days) return '한 번';
    const k = a.days.join('');
    return k === '0123456' ? '매일' : k === '12345' ? '평일' : k === '06' ? '주말' : a.days.map((i) => DAYS[i]).join('') + '요일';
  },
  describe(a) { return a.time + ' ' + (a.who ? a.who + ' ' : '') + (a.label || '알람') + ' (' + this.repText(a) + (a.before ? ', ' + a.before + '분 전에 미리 부름' : '') + ')'; },
  minus(hm, min) { const [h, m] = hm.split(':').map(Number); let t = (h * 60 + m - min + 1440) % 1440; return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); },
  tools(mode) {
    const t = [
      { name: 'set_timer', description: '타이머를 맞춘다. 화면에 남은 시간이 크게 보이고, 끝나면 소리와 함께 알려 준다.',
        parameters: { type: 'OBJECT', properties: { minutes: { type: 'NUMBER', description: '분' }, seconds: { type: 'NUMBER', description: '초 (선택)' }, label: { type: 'STRING', description: '무엇을 위한 타이머인지 짧게 (선택)' } } } },
      { name: 'add_timer_time', description: '돌아가는(또는 방금 끝난) 타이머에 시간을 더한다.',
        parameters: { type: 'OBJECT', properties: { minutes: { type: 'NUMBER' } }, required: ['minutes'] } },
      { name: 'cancel_timer', description: '타이머를 끈다.' },
    ];
    if (mode !== 'adult') return t;
    return t.concat([
      { name: 'set_alarm', description: '정해진 시각에 울리는 알람을 만든다. 부모가 시킬 때만.',
        parameters: { type: 'OBJECT', properties: {
          time: { type: 'STRING', description: '24시간제 HH:MM (예: 15:30)' },
          label: { type: 'STRING', description: '알람 이름 (예: 학원 갈 시간)' },
          repeat: { type: 'STRING', description: 'once(한 번), everyday, weekdays, weekend, 또는 요일 글자 (예: 월수금)' },
          who: { type: 'STRING', description: '알려 줄 아이 이름 (예: 은호). 없으면 비움' },
          before_minutes: { type: 'NUMBER', description: '몇 분 전에 아이를 먼저 불러 미리 알려 줄지 (보통 5 또는 10, 아이 이름이 있을 때 정하지 않았으면 10)' } }, required: ['time'] } },
      { name: 'list_alarms', description: '맞춰 둔 알람 목록을 본다.' },
      { name: 'delete_alarm', description: '알람을 지운다. list_alarms 의 id 를 넣는다.', parameters: { type: 'OBJECT', properties: { id: { type: 'NUMBER' } }, required: ['id'] } },
    ]);
  },
  has: (n) => ['set_timer', 'add_timer_time', 'cancel_timer', 'set_alarm', 'list_alarms', 'delete_alarm'].includes(n),
  addAlarm(time, label, repeat, who, before, date) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(time || '').trim());
    if (!m || +m[1] > 23 || +m[2] > 59) return null;
    const l = this.alarms(), id = l.reduce((x, a) => Math.max(x, a.id), 0) + 1;
    const a = { id, time: m[1].padStart(2, '0') + ':' + m[2], label: String(label || '').trim(), days: this.days(repeat), on: true, last: '', who: String(who || '').trim(), before: Math.max(0, Math.min(60, Math.round(+before || 0))), lastPre: '', date: /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : '' };
    l.push(a); this.saveAlarms(l); return a;
  },
  call(name, args) {
    const ok = (o) => Promise.resolve(Object.assign({ ok: true }, o));
    if (name === 'set_timer') {
      const sec = Math.round((+args.minutes || 0) * 60 + (+args.seconds || 0));
      if (sec < 5 || sec > 6 * 3600) return Promise.resolve({ ok: false, message: '5초에서 6시간 사이로 맞출 수 있어요' });
      this.setTimer({ end: Date.now() + sec * 1000, total: sec, label: String(args.label || '').trim() });
      return ok({ message: '타이머를 맞췄어요', seconds: sec });
    }
    if (name === 'add_timer_time') {
      const add = Math.round((+args.minutes || 0) * 60); if (add <= 0) return Promise.resolve({ ok: false });
      const t = this.timer() || this.lastDone;
      const base = t && t.end > Date.now() ? t.end : Date.now();
      this.setTimer({ end: base + add * 1000, total: (t ? t.total : 0) + add, label: t ? t.label : '' }); this.lastDone = null;
      return ok({ message: args.minutes + '분 더 맞췄어요' });
    }
    if (name === 'cancel_timer') { this.setTimer(null); this.lastDone = null; return ok({ message: '타이머를 껐어요' }); }
    if (name === 'set_alarm') {
      if (talk.mode !== 'adult') return Promise.resolve({ ok: false, message: '알람은 부모 모드에서만 맞출 수 있어요' });
      const a = this.addAlarm(args.time, args.label, args.repeat, args.who, args.who && args.before_minutes == null ? 10 : args.before_minutes);
      return a ? ok({ message: '알람을 맞췄어요: ' + this.describe(a), id: a.id }) : Promise.resolve({ ok: false, message: '시각을 HH:MM 으로 알려 줘' });
    }
    if (name === 'list_alarms') return ok({ alarms: this.alarms().map((a) => ({ id: a.id, text: this.describe(a), on: a.on })) });
    if (name === 'delete_alarm') {
      if (talk.mode !== 'adult') return Promise.resolve({ ok: false, message: '알람은 부모 모드에서만 바꿀 수 있어요' });
      const l = this.alarms(), n = l.filter((a) => a.id !== +args.id);
      if (n.length === l.length) return Promise.resolve({ ok: false, message: '그 알람이 없어요' });
      this.saveAlarms(n); renderAlarms(); return ok({ message: '지웠어요' });
    }
    return Promise.resolve({ ok: false });
  },
  // 화면: 타이머가 돌면 얼굴을 왼쪽으로 작게, 오른쪽에 남은 시간
  render() {
    const t = this.timer(), box = $('timerBox'); if (!box) return;
    document.body.classList.toggle('timerOn', !!t);
    if (!t) return;
    const left = Math.max(0, Math.ceil((t.end - Date.now()) / 1000));
    const h = Math.floor(left / 3600), m = Math.floor(left % 3600 / 60), sec = left % 60;
    $('timerTime').textContent = (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(sec).padStart(2, '0');
    $('timerLabel').textContent = t.label || '타이머';
    $('timerBar').style.width = (t.total ? Math.min(100, left / t.total * 100) : 0) + '%';
  },
  beeps(times = 4) {
    const c = audio.outCtx; if (!c) return;
    const t0 = c.currentTime;
    for (let i = 0; i < times; i++) for (let k = 0; k < 3; k++) {
      const st = t0 + i * 1.0 + k * 0.16, o = c.createOscillator(), g = c.createGain();
      o.type = 'square'; o.frequency.value = 1320;
      g.gain.setValueAtTime(0, st); g.gain.linearRampToValueAtTime(0.25, st + 0.01); g.gain.setValueAtTime(0.25, st + 0.09); g.gain.linearRampToValueAtTime(0, st + 0.11);
      o.connect(g).connect(c.destination); o.start(st); o.stop(st + 0.12);
    }
  },
  ring(text, opt) {
    this.beeps(4);
    brightness(1);
    const report = opt && opt.report;
    setTimeout(() => {
      if (talk.active && live.ready) { live.say(text); if (report) kakao.notify(report + ' (이미 대화 중이라 그 자리에서 전했어요)'); }
      else if (!talk.active) { startTalk('kid', text); talk.nudges = (opt && opt.nudges) || []; talk.report = report || ''; }
    }, 3800);
  },
  tick() {
    const t = this.timer();
    if (t && Date.now() >= t.end) {
      this.lastDone = t; this.setTimer(null);
      this.ring('[알림] ' + (t.label ? '"' + t.label + '" ' : '') + '타이머가 끝났어. 끝났다고 알려 주고, 타이머를 끝낼지 몇 분 더 할지 물어봐.');
    } else if (t) this.render();
    const now = new Date(), hm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    const key = now.toDateString() + ' ' + hm;
    const l = this.alarms(); let changed = false;
    for (const a of l) {
      if (!a.on) continue;
      if (a.days && !a.days.includes(now.getDay())) continue;
      if (a.date && a.date !== ymd(now)) { if (a.date < ymd(now)) { a.on = false; changed = true; } continue; }
      const what = a.label || '알람', iya = ((what.charCodeAt(what.length - 1) - 0xAC00) % 28 > 0 ? '이야' : '야'), who = a.who, call = who ? who + ((who.charCodeAt(who.length - 1) - 0xAC00) % 28 > 0 ? '아' : '야') : '';
      // 미리 알림: 아이 이름을 먼저 부르고, 대답하면 몇 분 뒤에 무엇을 해야 하는지 알려 줌
      if (a.before && who && this.minus(a.time, a.before) === hm && a.lastPre !== key) {
        a.lastPre = key; changed = true;
        const rep = '⏰ ' + who + ' ' + what + ' (' + a.time + ') ' + a.before + '분 전 미리 부름';
        this.ring('[알림] ' + who + '에게 미리 알려 줄 시간이야. 먼저 "' + call + ', 듣고 있어?"라고만 부르고 대답을 기다려. 대답하면 "' + a.before + '분 뒤(' + a.time + ')에 ' + what + iya + ', 준비하자"처럼 다정하게 알려 줘. 준비물이나 옷 챙기기도 짧게 말해 줘.',
          { nudges: ['[알림] 대답이 없어. "' + call + '~" 하고 한 번 더 불러 줘.', '[알림] 그래도 대답이 없어. "' + call + ', ' + a.before + '분 뒤에 ' + what + iya + '!"라고 크게 알려 주고 대화를 끝내.'], report: rep });
        continue;
      }
      if (a.time !== hm || a.last === key) continue;
      a.last = key; changed = true; if (!a.days) a.on = false;
      this.ring(who
        ? '[알림] 지금 ' + hm + ', ' + who + '의 "' + what + '" 시간이야. "' + call + ', 이제 ' + what + iya + '! 출발하자"처럼 분명하게 알려 줘.'
        : '[알림] 지금 ' + hm + ', "' + what + '" 알람 시간이야. 집에 있는 아이들에게 반갑고 분명하게 알려 줘.',
        who ? { nudges: ['[알림] 대답이 없어. "' + call + ', ' + what + ' 시간이야!"라고 한 번 더 크게 알려 주고 대화를 끝내.'], report: '🔔 ' + hm + ' ' + who + ' ' + what + ' 알람 울림' }
          : { report: '🔔 ' + hm + ' ' + what + ' 알람 울림' });
    }
    if (changed) { this.saveAlarms(l); renderAlarms(); }
  },
};
setInterval(() => timers.tick(), 1000);

const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

/* ------------------------------------------------------------------ 원격 알람 (부모가 밖에서 보낸 알람·전할 말)
 * 태블릿이 열쇠 한 쌍을 만들고, 공개 열쇠만 밖에 알려 줌. 보내는 쪽은 공개 열쇠로 잠가서 저장소 remote/inbox.json 에 올리고,
 * 태블릿만 가진 비밀 열쇠로 풂. 그래서 저장소가 공개여도 아이 이름·시간은 아무도 못 읽음. 비밀 열쇠는 이 태블릿 밖으로 안 나감. */
const remote = {
  KEY: 'voiceai.remote', INBOX: 'https://api.github.com/repos/ninjalh/home-ai/contents/remote/inbox.json?ref=main',
  st() { try { return JSON.parse(localStorage.getItem(this.KEY) || '{}'); } catch (e) { return {}; } },
  put(o) { try { localStorage.setItem(this.KEY, JSON.stringify(Object.assign(this.st(), o))); } catch (e) {} },
  b64u: (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  unb64u(t) { t = t.replace(/-/g, '+').replace(/_/g, '/'); while (t.length % 4) t += '='; return Uint8Array.from(atob(t), (c) => c.charCodeAt(0)); },
  async makeKey() {
    const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const priv = await crypto.subtle.exportKey('jwk', kp.privateKey);
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
    const comp = new Uint8Array(33); comp[0] = 2 + (raw[64] & 1); comp.set(raw.slice(1, 33), 1); // 짧게: 압축 공개 열쇠
    this.put({ priv, pub: this.b64u(comp), seen: [], etag: '', last: 0, got: 0 });
    return this.st().pub;
  },
  async open(m) {
    const st = this.st();
    const priv = await crypto.subtle.importKey('jwk', st.priv, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    const epk = await crypto.subtle.importKey('raw', this.unb64u(m.epk), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: epk }, priv, 256);
    const hk = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('home-ai-remote-v1') }, hk, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: this.unb64u(m.iv) }, key, this.unb64u(m.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  },
  async poll() {
    const st = this.st(); if (!st.priv) return;
    let r;
    try {
      r = await fetch(this.INBOX, { headers: Object.assign({ Accept: 'application/vnd.github.raw+json' }, st.etag ? { 'If-None-Match': st.etag } : {}), cache: 'no-store' });
    } catch (e) { this.put({ err: '인터넷 연결 확인' }); return; }
    this.put({ last: Date.now(), err: r.status === 304 || r.ok || r.status === 404 ? '' : ('확인 실패 ' + r.status) });
    if (r.status !== 200) return;
    const j = await r.json().catch(() => null); if (!j || !Array.isArray(j.msgs)) return;
    const seen = new Set(st.seen || []); let got = 0;
    for (const m of j.msgs) {
      if (!m.id || seen.has(m.id) || m.to !== st.pub) continue;
      seen.add(m.id);
      try { this.apply(await this.open(m)); got++; } catch (e) {}
    }
    this.put({ etag: r.headers.get('ETag') || '', seen: [...seen].slice(-200), got: (this.st().got || 0) + got });
    if (got) renderAlarms();
  },
  apply(c) {
    if (c.type === 'alarm') {
      const a = timers.addAlarm(c.time, c.label, c.repeat || 'once', c.who, c.before == null ? (c.who ? 10 : 0) : c.before, c.date || (c.repeat && c.repeat !== 'once' ? '' : this.nextDate(c.time)));
      if (a) toast('부모님이 알람을 보냈어요: ' + timers.describe(a), 6000);
      return a ? '알람 맞춤: ' + timers.describe(a) : '알람 시각이 잘못됐어요 (' + c.time + ')';
    } else if (c.type === 'cancel') {
      // 적힌 조건(이름·내용·시각)을 모두 만족하는 알람만 지움
      const l = timers.alarms(), hit = (a) => c.all || ((c.who || c.label || c.time) && (!c.who || (a.who || '').includes(c.who.split('·')[0])) && (!c.label || (a.label || '').includes(c.label)) && (!c.time || a.time === c.time));
      const keep = l.filter((a) => !hit(a));
      timers.saveAlarms(keep); renderAlarms();
      return l.length - keep.length ? '알람 ' + (l.length - keep.length) + '개 지움' : '지울 알람을 찾지 못했어요';
    } else if (c.type === 'say' && c.text) {
      timers.ring('[알림] 밖에 있는 부모님이 집에 있는 ' + (c.who || '아이') + '에게 전해 달라는 말이야: "' + String(c.text).slice(0, 300) + '". 다정하게 그대로 전해 줘.',
        { report: '💬 ' + (c.who || '아이들') + '에게 "' + String(c.text).slice(0, 40) + '" 전함' });
    }
  },
  // 한 번만 울리는 원격 알람: 그 시각이 오늘 이미 지났으면 내일
  nextDate(hm) {
    const d = new Date(), [h, m] = String(hm || '0:0').split(':').map(Number);
    if (d.getHours() * 60 + d.getMinutes() > h * 60 + m) d.setDate(d.getDate() + 1);
    return ymd(d);
  },
};
setInterval(() => remote.poll(), 60000); setTimeout(() => remote.poll(), 5000);

/* ------------------------------------------------------------------ 카카오톡 연결 (kakao/worker.js)
 * ① 카톡 챗봇으로 보낸 알람·전할 말을 1분마다 가져옴  ② 알람을 알렸는지·아이 대답을 부모 카톡 '나와의 채팅'으로 보냄 */
const kakao = {
  KEY: 'voiceai.kakao',
  on: () => !!(S.kakaoUrl && S.kakaoToken),
  st() { try { return JSON.parse(localStorage.getItem(this.KEY) || '{}'); } catch (e) { return {}; } },
  put(o) { try { localStorage.setItem(this.KEY, JSON.stringify(Object.assign(this.st(), o))); } catch (e) {} },
  async req(path, body) {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(S.kakaoUrl.trim().replace(/\/+$/, '') + path, { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', 'X-Home-Token': S.kakaoToken.trim() }, body: JSON.stringify(body || {}) });
      const j = await r.json().catch(() => null);
      return j || { ok: false, message: '서버 응답을 읽지 못했어요 (' + r.status + ')' };
    } catch (e) { return { ok: false, net: true, message: '연결 서버에 닿지 못했어요 (인터넷 또는 주소 확인)' }; }
    finally { clearTimeout(to); }
  },
  async poll() {
    if (!this.on()) return;
    let st = this.st();
    // 처음 연결할 때는 그 전 10분 안에 온 것만 받음 (예전 명령이 다시 실행되지 않게)
    if (st.url !== S.kakaoUrl) { this.put({ url: S.kakaoUrl, since: Date.now() - 10 * 60000, seen: [], sentAlarms: '' }); st = this.st(); }
    const alarms = timers.alarms().filter((a) => a.on).map((a) => timers.describe(a));
    const aj = JSON.stringify(alarms);
    const j = await this.req('/tablet/inbox', aj !== st.sentAlarms ? { alarms } : {});
    this.put({ last: Date.now(), err: j.ok ? '' : j.message, linked: !!j.kakao });
    if (!j.ok) return;
    if (aj !== st.sentAlarms) this.put({ sentAlarms: aj });
    const seen = new Set(st.seen || []); let got = 0;
    for (const m of j.msgs || []) {
      if (!m.id || seen.has(m.id) || m.at < (st.since || 0)) continue;
      seen.add(m.id); got++;
      let res = '';
      try { res = remote.apply(m) || ''; } catch (e) { res = '처리 중 오류'; }
      if (m.type === 'say') res = '전할 말을 지금 전하는 중이에요';
      this.notify('✅ 딱지가 받았어요. ' + res);
    }
    this.put({ seen: [...seen].slice(-200), got: (this.st().got || 0) + got });
    if (got) renderAlarms();
    this.flush();
  },
  // 보낼 소식은 모아 두었다가 인터넷이 될 때 보냄
  notify(text, always) {
    if (!this.on() || (!always && S.kakaoReport === false)) return;
    const q = (this.st().queue || []).slice(-9);
    q.push({ text: String(text).slice(0, 200), at: Date.now() });
    this.put({ queue: q }); this.flush();
  },
  async flush() {
    if (this.flushing) return; this.flushing = true;
    try {
      for (;;) {
        const q = this.st().queue || []; if (!q.length) break;
        const m = q[0];
        if (Date.now() - m.at > 6 * 3600000) { this.put({ queue: q.slice(1) }); continue; } // 6시간 지난 소식은 버림
        const r = await this.req('/tablet/notify', { text: m.text });
        if (!r.ok && r.net) break;
        if (!r.ok) this.put({ err: r.message });
        this.put({ queue: (this.st().queue || []).slice(1) });
      }
    } finally { this.flushing = false; }
  },
};
setInterval(() => kakao.poll(), 60000); setTimeout(() => kakao.poll(), 8000);

/* ------------------------------------------------------------------ 아이 귀가·외출 알림 (태블릿 앱 전용)
 * 앱이 30초마다 아이 폰 IP 로 신호를 보내 집 와이파이에 있는지 확인 → 바뀌면 부모 카톡으로 알림.
 * 폰은 잠들면 신호에 잘 안 답하므로 '나갔다'는 정한 시간(기본 10분) 동안 계속 안 보일 때만 보냄. */
const presence = {
  KEY: 'voiceai.presence', EVERY: 30000, seq: 0, wait: {},
  kids() {
    return [[S.kid1Name, S.kid1Ip], [S.kid2Name, S.kid2Ip]]
      .map(([n, ip]) => ({ name: String(n || '').trim(), ip: String(ip || '').trim() }))
      .filter((k) => k.name && /^\d{1,3}(\.\d{1,3}){3}$/.test(k.ip));
  },
  st() { try { return JSON.parse(localStorage.getItem(this.KEY) || '{}'); } catch (e) { return {}; } },
  save(o) { try { localStorage.setItem(this.KEY, JSON.stringify(o)); } catch (e) {} },
  hm: (t) => new Date(t).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false }),
  check(ips) {
    return new Promise((res) => {
      if (!APP || !APP.presenceCheck) return res(null);
      const id = ++this.seq; this.wait[id] = res;
      setTimeout(() => { if (this.wait[id]) { delete this.wait[id]; res(null); } }, 40000);
      try { APP.presenceCheck(id, JSON.stringify(ips)); } catch (e) { delete this.wait[id]; res(null); }
    });
  },
  async tick(force) {
    if (this.busy || (!S.presenceOn && !force)) return;
    const kids = this.kids(); if (!kids.length) return;
    this.busy = true;
    try {
      const r = await this.check(kids.map((k) => k.ip));
      const now = Date.now(), st = this.st();
      st.lastResult = r; st.lastAt = now;
      // 태블릿 자신이 와이파이에서 떨어졌으면 판단하지 않음 (아이가 나간 게 아님)
      if (!r || r.error || r.wifi === false) { st.paused = r ? (r.error || '태블릿이 와이파이에 연결돼 있지 않아요') : '앱 응답 없음'; this.save(st); return; }
      st.paused = '';
      // 앱이 오래 멈춰 있었으면(3분 이상) 그동안의 '안 보임'은 셈하지 않음
      const gap = st.lastOk && now - st.lastOk > 180000;
      st.lastOk = now;
      const awayMs = Math.max(3, parseInt(S.presenceAway, 10) || 10) * 60000;
      st.kids = st.kids || {};
      for (const k of kids) {
        const c = st.kids[k.name] || (st.kids[k.name] = { state: '', seen: 0, first: now });
        if (c.ip !== k.ip) { c.ip = k.ip; c.state = ''; c.first = now; } // 주소를 바꾸면 처음부터 다시
        if (gap && c.seen) c.seen = now - 60000;
        const on = !!(r.hosts && r.hosts[k.ip]);
        if (on) {
          if (c.state === 'away' && S.presenceOn) kakao.notify('🏠 ' + k.name + ' 집에 들어왔어요 (' + this.hm(now) + ', 집 와이파이 연결)', true);
          c.state = 'home'; c.seen = now;
        } else if (c.state === 'home' && now - c.seen >= awayMs) {
          c.state = 'away'; c.left = now;
          if (S.presenceOn) kakao.notify('🚪 ' + k.name + ' 집에서 나갔어요 (마지막으로 보인 시각 ' + this.hm(c.seen) + ', 집 와이파이 끊김)', true);
        } else if (!c.state && now - c.first >= awayMs) {
          c.state = 'away'; // 켠 뒤 처음 판단: 알림 없이 상태만 정함
        }
      }
      this.save(st);
    } finally { this.busy = false; renderPresence(); }
  },
};
window.onAppPresence = (id, json) => {
  const f = presence.wait[id]; if (!f) return; delete presence.wait[id];
  try { f(JSON.parse(json)); } catch (e) { f(null); }
};
setInterval(() => presence.tick(), presence.EVERY); setTimeout(() => presence.tick(), 15000);



/* ------------------------------------------------------------------ Gemini Live */
function systemPrompt(mode) {
  const name = S.aiName || '별이', tone = S.tone || '다정한 존댓말';
  const common = [
    `너는 우리 집 거실 태블릿에 있는 음성 AI 비서 "${name}"이야. 말투: ${tone}.`,
    '항상 한국어로 말해. 음성으로 듣는 대답이니 목록·기호·이모지 없이 자연스러운 말로 해.',
    '[개인정보 규칙] 아이의 이름, 나이, 생일, 주소, 동네, 학교, 반, 전화번호, 가족 이름, 사진, 위치 같은 개인정보를 묻지 마. 누가 말하더라도 따라 말하거나 기억하겠다고 하지 마. 아이가 그런 정보를 말하면 "그런 건 다른 사람한테 말하지 않는 게 좋아" 하고 부드럽게 알려줘.',
    '사용자가 "고마워 끝", "잘 가", "그만", "이제 됐어"처럼 대화를 끝내려 하면 짧게 인사한 뒤 end_conversation 도구를 호출해.',
  ];
  common.push('음악, 블루투스, 폰 울리기 같은 기기 조작은 누군가 너에게 분명하게 부탁했을 때만 해. 사람들끼리 나누는 이야기에 나온 말만 듣고 스스로 실행하지 마. 너를 부르지 않고 자기들끼리 이야기하는 것 같으면 대답하지 말고 end_conversation 을 호출해.');
  common.push(mode === 'adult'
    ? '타이머는 set_timer, 알람은 set_alarm 으로 맞춰. 알람은 부모가 시킬 때만 만들고 스스로 만들지 마.'
    : '타이머를 부탁하면 set_timer 로 맞춰. 알람(정해진 시각에 울리기)은 아이 모드에서는 만들 수 없으니 "알람은 엄마 아빠가 맞춰 줄 수 있어"라고 말해. 타이머가 끝났다는 알림을 받으면 끝낼지 몇 분 더 할지 물어보고, 더 하자고 하면 add_timer_time 으로 늘려.');
  common.push('[알림] 으로 시작하는 글은 태블릿이 보낸 알림이야. 그 내용을 소리 내어 다정하게 알려 줘.');
  common.push('날씨, 기온, 비, 눈, 미세먼지를 물으면 "알 수 없다"고 하지 말고 반드시 get_weather 도구로 실제 날씨를 조회해서 알려 줘. 우리 집 동네는 ' + (S.weatherPlace || '설정한 동네') + '야.');
  common.push('오늘은 ' + memos.today() + '이야. 사용자가 "기억해 둬", "메모해 줘"라고 하면 remember 도구로 저장하고 짧게 "기억했어요"라고 말해. 전에 말해 둔 것을 물으면 recall 로 찾아서 알려 줘. 유통기한처럼 날짜가 있으면 오늘 날짜와 비교해서 며칠 남았는지도 알려 줘. 다 쓴 것이나 지워 달라는 것은 forget 으로 지워.');
  if (phones.on()) common.push('누가 "OO 폰 찾아줘", "내 핸드폰 어디 있어"처럼 휴대폰을 찾으면 find_phone 도구로 그 폰을 울려. 누구 폰인지 모르면 누구 폰인지 한 번만 물어봐. 폰 주인 이름은 도구에만 넣고 대답에서는 되도록 "폰"이라고만 말해.');
  if (music.on()) common.push('사용자가 "지니뮤직"이라는 말을 넣어서 노래나 음악을 틀어 달라고 하거나 멈춤, 다음 곡, 소리 크기를 말하면 music_ 도구를 써. 재생이나 노래 찾기를 부탁받으면 "틀어 줄게요"처럼 아주 짧게 대답하고 바로 end_conversation 을 호출해. 음악은 대화가 끝난 뒤에 나와.');
  if (bt.on()) common.push('사용자가 블루투스 스피커나 이어폰 같은 기기를 연결하거나 끊어 달라고 하면 bluetooth_connect, bluetooth_disconnect 도구를 써. 이름이 정확하지 않아도 목록에서 가장 비슷한 기기를 골라. 결과 메시지를 짧게 그대로 알려 줘.');
  const kid = [
    '지금은 어린아이와 이야기하고 있어.',
    '아이가 이해할 수 있는 쉬운 말로 1~3문장 정도로 짧게 대답하고, 궁금증을 키워 주는 짧은 되물음은 가끔만 해.',
    '상식, 과학, 동물, 자연, 우주, 역사, 숫자, 낱말 뜻 같은 질문에 정확하게 답하고, 모르면 모른다고 솔직하게 말해.',
    '무섭거나 폭력적이거나 성적인 내용, 위험한 행동 방법, 어른용 주제, 쇼핑·결제, 앱 설치는 다루지 말고 "그건 엄마 아빠랑 같이 이야기해 보자"라고 넘겨.',
    '너는 사람이 아니라 기계라는 걸 숨기지 말고, 부모님께 비밀로 하자는 약속은 절대 하지 마.',
    '아이가 다쳤거나 위험하다고 말하면 바로 가까운 어른에게 알리라고 말해.',
  ];
  const adult = [
    '지금은 부모(어른)와 이야기하고 있어. 주제 제한 없이 어른 수준으로 정확하고 깊이 있게 답해.',
    '음성 대화이니 핵심부터 간결하게 말하고, 더 자세히 원하면 이어서 설명해.',
  ];
  const lines = common.concat(mode === 'adult' ? adult : kid);
  if (mode !== 'adult' && S.kidInfo) lines.push('아이에 대해 알아도 되는 정보: ' + S.kidInfo);
  if (home.on()) {
    lines.push(`[집 난방기] 이 집의 난방기(${home.names().join(', ')})를 도구로 확인하고 조절할 수 있어. 상태를 물으면 get_heating_status를 호출해.`,
      '켜기, 끄기, 온도 변경은 실행하기 전에 "거실 히터를 23도로 바꿀까요?"처럼 무엇을 할지 한 번 말하고 확인을 받은 뒤에만 set_heating을 호출해. 확인 없이 바꾸지 마.',
      '어느 기기인지 분명하지 않으면 먼저 물어봐. 도구 결과에 있는 내용만 말하고, 실패하면 message의 이유를 짧게 전해. 체험판 만료(expired)라면 스마트라이프 앱으로 조절해 달라고 말해.');
    if (mode !== 'adult') lines.push('아이가 난방기를 바꾸려 하면 쉬운 말로 확인하고, 너무 덥거나 춥게 하지 않도록 알맞은 온도를 권해 줘.');
    const days = home.daysSinceRenew();
    if (mode === 'adult' && days != null && days >= 25) lines.push(`[알림] Tuya 체험판을 연장한 지 ${days}일이 지났어. 첫 대답을 할 때 "난방기 연결 기간이 곧 끝나니 iot.tuya.com에서 연장해 주세요"라고 한 번만 짧게 알려줘.`);
  }
  if (S.extra) lines.push('추가 지시: ' + S.extra);
  return lines.join('\n');
}

function b64FromBytes(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
function bytesFromB64(b64) { const s = atob(b64), u8 = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i); return u8; }
const liveModel = () => (S.model === 'custom' ? (S.modelCustom || '').replace(/^models\//, '') : S.model);

const live = {
  ws: null, ready: false, pending: [], sources: new Set(), nextTime: 0, onEvent: null, sendBuf: [], sendLen: 0,

  open(mode, { onEvent, test = false, kickoff = '' } = {}) {
    return new Promise((resolve, reject) => {
      if (!S.apiKey) { reject(new Error('Gemini API 키가 없어요. 설정에서 넣어 주세요.')); return; }
      this.close(true);
      this.onEvent = onEvent || (() => {});
      const ws = new WebSocket(LIVE_WS + '?key=' + encodeURIComponent(S.apiKey));
      this.ws = ws; this.ready = false; this.pending = test ? [] : this.pending;
      let settled = false;
      const fail = (msg) => { if (!settled) { settled = true; reject(new Error(msg)); } };
      ws.onopen = () => {
        const setup = {
          model: 'models/' + liveModel(),
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: S.voice || 'Leda' } } },
          },
          systemInstruction: { parts: [{ text: systemPrompt(mode) }] },
          tools: [{ functionDeclarations: [{ name: 'end_conversation', description: '사용자가 대화를 끝내고 싶어할 때 호출한다. 작별 인사를 말한 뒤에 호출할 것.' }].concat(home.tools(), bt.tools(), music.tools(), phones.tools(), memos.tools(), weather.tools(), timers.tools(mode)) }],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        };
        ws.send(JSON.stringify({ setup }));
      };
      ws.onmessage = async (ev) => {
        let msg;
        try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : await ev.data.text()); } catch (e) { return; }
        if (msg.setupComplete) {
          this.ready = true; settled = true; resolve();
          for (const c of this.pending) this._sendChunk(c);
          this.pending = [];
          this.onEvent({ type: 'ready' });
          if (kickoff) this.say(kickoff);
          return;
        }
        this.handle(msg);
      };
      ws.onerror = () => fail('Gemini 서버에 연결하지 못했어요 (인터넷 연결 확인)');
      ws.onclose = (ev) => {
        const why = ev.reason ? ev.reason : ('연결 종료 코드 ' + ev.code);
        if (!settled) fail('연결 실패: ' + why);
        if (this.ws === ws) { this.ws = null; this.ready = false; this.onEvent({ type: 'closed', reason: why, code: ev.code }); }
      };
    });
  },

  handle(msg) {
    const sc = msg.serverContent;
    if (sc) {
      if (sc.interrupted) { this.stopPlayback(); this.onEvent({ type: 'interrupted' }); }
      if (sc.inputTranscription && sc.inputTranscription.text) this.onEvent({ type: 'you', text: sc.inputTranscription.text });
      if (sc.outputTranscription && sc.outputTranscription.text) this.onEvent({ type: 'ai', text: sc.outputTranscription.text });
      const parts = (sc.modelTurn && sc.modelTurn.parts) || [];
      for (const p of parts) {
        if (p.inlineData && /^audio\//.test(p.inlineData.mimeType || 'audio/')) {
          const rate = +(/rate=(\d+)/.exec(p.inlineData.mimeType || '') || [0, 24000])[1];
          this.play(bytesFromB64(p.inlineData.data), rate);
        }
      }
      if (sc.turnComplete) this.onEvent({ type: 'turnComplete' });
    }
    if (msg.toolCall && msg.toolCall.functionCalls) {
      const ws = this.ws;
      for (const fc of msg.toolCall.functionCalls) {
        if (fc.name === 'end_conversation') {
          this._send({ toolResponse: { functionResponses: [{ id: fc.id, name: fc.name, response: { result: 'ok' } }] } });
          this.onEvent({ type: 'end' });
          continue;
        }
        this.onEvent({ type: 'toolStart' });
        (timers.has(fc.name) ? timers.call(fc.name, fc.args || {}) : weather.has(fc.name) ? weather.call(fc.name, fc.args || {}) : memos.has(fc.name) ? memos.call(fc.name, fc.args || {}) : phones.has(fc.name) ? phones.call(fc.name, fc.args || {}) : bt.has(fc.name) ? bt.call(fc.name, fc.args || {}) : music.has(fc.name) ? music.call(fc.name, fc.args || {}) : home.call(fc.name, fc.args || {})).then((result) => {
          if (this.ws === ws) this._send({ toolResponse: { functionResponses: [{ id: fc.id, name: fc.name, response: result }] } });
          this.onEvent({ type: 'toolEnd' });
        });
      }
    }
    if (msg.goAway) this.onEvent({ type: 'goAway' });
  },

  sendAudio(f32) {
    // 100ms 단위로 묶어 16kHz PCM16 으로 전송
    this.sendBuf.push(f32); this.sendLen += f32.length;
    if (this.sendLen < 1600) return;
    const pcm = new Int16Array(this.sendLen); let o = 0;
    for (const b of this.sendBuf) for (let i = 0; i < b.length; i++) { const v = Math.max(-1, Math.min(1, b[i])); pcm[o++] = v < 0 ? v * 0x8000 : v * 0x7fff; }
    this.sendBuf = []; this.sendLen = 0;
    const b64 = b64FromBytes(new Uint8Array(pcm.buffer));
    if (this.ready) this._sendChunk(b64);
    else if (this.pending.length < 100) this.pending.push(b64); // 연결되는 동안 (최대 10초) 모아 두기
  },
  _sendChunk(b64) { this._send({ realtimeInput: { audio: { data: b64, mimeType: 'audio/pcm;rate=16000' } } }); },
  // 알림 같은 상황을 글로 알려서 AI 가 먼저 말하게 함
  say(text) { this._send({ realtimeInput: { text } }); },
  _send(obj) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); },

  play(bytes, rate) {
    const c = audio.outCtx; if (!c) return;
    const n = bytes.length >> 1, dv = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
    const buf = c.createBuffer(1, n, rate), ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) ch[i] = dv.getInt16(i * 2, true) / 32768;
    const src = c.createBufferSource(); src.buffer = buf; src.connect(audio.analyser);
    const t = Math.max(c.currentTime + 0.03, this.nextTime);
    src.start(t); this.nextTime = t + buf.duration;
    this.sources.add(src);
    src.onended = () => { this.sources.delete(src); if (!this.sources.size) this.onEvent({ type: 'drained' }); };
    this.onEvent({ type: 'audio' });
  },
  get speaking() { return this.sources.size > 0; },
  stopPlayback() { for (const s of this.sources) { try { s.onended = null; s.stop(); } catch (e) {} } this.sources.clear(); this.nextTime = 0; },
  close(silent) {
    this.stopPlayback(); this.pending = []; this.sendBuf = []; this.sendLen = 0; this.ready = false;
    if (this.ws) { const ws = this.ws; this.ws = null; if (silent) ws.onclose = null; try { ws.close(); } catch (e) {} }
  },
};

/* ------------------------------------------------------------------ 상태 흐름: 대기 ↔ 대화 */
const talk = { active: false, mode: 'kid', lastActivity: 0, timer: null, endRequested: false, aiText: '', youText: '', busy: 0 };

function setTalkState(cls, text) {
  const el = $('talk');
  holoLabels(holo.holoTalk, 'SYS ONLINE', cls === 'speaking' ? 'OUT · VOICE' : cls === 'listening' ? 'IN · LISTEN' : 'LINK …');
  el.classList.remove('listening', 'thinking', 'speaking'); if (cls) el.classList.add(cls);
  $('talkState').textContent = text;
}

/* ---- 앱(APK) 연동 ---- */
const app = { ready: false, stopWaiters: [], readyWaiter: null };
window.onAppStatus = (msg) => { if (current === 'start') $('startMsg').textContent = msg; else if (current === 'idle') corner('warn', msg); };
window.onAppReady = (ok, msg) => { const w = app.readyWaiter; app.readyWaiter = null; app.ready = ok; if (w) ok ? w.res() : w.rej(new Error(msg)); };
window.onAppWakeStopped = () => { const ws = app.stopWaiters; app.stopWaiters = []; ws.forEach((f) => f()); };
window.onAppWake = (text, final) => {
  if (testing) { $('testHear').textContent = `들린 말: ${text} · 호출어와 ${wake.similarity(text)}% 비슷`; const who = wake.check(text); if (who) { $('testHear').textContent = who === 'adult' ? '✓ 부모 모드 호출어 인식!' : '✓ 아이 모드 호출어 인식!'; chime(true); } return; }
  if (current !== 'idle' || talk.active) return;
  const who = wake.check(text);
  if (who) { wakeLog.add('들린 말 "' + text + '"'); startTalk(who); }
  else if (final) heardLog.add(text);
};
// 호출어가 아니었던 말 (태블릿 인식기가 받아 적은 것, 앞 12자만·최근 6개, 태블릿 안에만): '딱지'를 어떻게 잘못 알아듣는지 보기 위함
const heardLog = {
  KEY: 'voiceai.heardlog',
  get() { try { return JSON.parse(localStorage.getItem(this.KEY) || '[]'); } catch (e) { return []; } },
  add(t) { const l = this.get(); const d = new Date(); l.push((d.getMonth() + 1) + '/' + d.getDate() + ' ' + d.toTimeString().slice(0, 5) + ' "' + String(t).slice(0, 12) + '"'); try { localStorage.setItem(this.KEY, JSON.stringify(l.slice(-6))); } catch (e) {} },
};
// 최근 호출 기록: 어떤 소리로 켜졌고 켜진 뒤 무슨 말을 들었는지 (잘못 켜지는 원인 찾기용, 태블릿 안에만 저장)
const wakeLog = {
  KEY: 'voiceai.wakelog',
  all() { try { return JSON.parse(localStorage.getItem(this.KEY) || '[]'); } catch (e) { return []; } },
  add(src) { const l = this.all(); l.push({ t: Date.now(), src, heard: '' }); try { localStorage.setItem(this.KEY, JSON.stringify(l.slice(-30))); } catch (e) {} },
  heard(text) { const l = this.all(); if (!l.length || l[l.length - 1].heard) return; l[l.length - 1].heard = (text || '').trim().slice(0, 40) || '(아무 말 없음)'; try { localStorage.setItem(this.KEY, JSON.stringify(l)); } catch (e) {} },
  text(n) { return this.all().slice(-n).reverse().map((e) => new Date(e.t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' · ' + e.src + ' → ' + (e.heard || '')).join('\n'); },
};
// 가족 목소리로 호출어 알아채기 (앱이 녹음과 비교한 결과)
window.onAppVoice = (score) => {
  if (testing) { $('testHear').textContent = '✓ 등록한 목소리와 같아요! (차이 ' + (+score).toFixed(2) + ')'; chime(true); return; }
  if (current !== 'idle' || talk.active || S.voiceMatch === false) return;
  wakeLog.add('목소리 비교 (차이 ' + (+score).toFixed(2) + ')');
  startTalk('kid');
};
window.onAppEnroll = (ok, msg, count) => {
  $('enrollBtn').disabled = false; $('enrollBtn').textContent = '목소리 등록 (호출어 한 번 말하기)';
  const el = $('enrollNote');
  if (ok) { el.className = 'note ok'; el.textContent = '등록했어요! 지금 ' + count + '개. 가족마다 2~3번씩 등록하면 좋아요.'; chime(true); }
  else { el.className = 'note warn'; el.textContent = msg + ' (지금 ' + count + '개)'; }
  if (!testing && current === 'settings') APP.stopWake();
};
function refreshEnroll() {
  if (!APP || !APP.voiceCount) return;
  const n = app.ready ? APP.voiceCount() : 0;
  $('enrollNote').className = 'note'; $('enrollNote').textContent = app.ready ? '등록된 목소리 ' + n + '개' : '호출어 모델이 준비되면 등록할 수 있어요.';
}
const VOICE_FACTOR = { low: 1.35, mid: 1.5, high: 1.7 }; // 아이들 대화에 잘못 켜져서 한 단계씩 엄격하게 (2026-11-30)
function appMic() { try { if (APP && APP.setMicSource) APP.setMicSource(+S.micSource || 0); if (APP && APP.setClap) APP.setClap(S.appClap !== false); if (APP && APP.setMicGain) APP.setMicGain(+S.micGain || 1); } catch (e) {} }
function appVoiceSens() { if (APP && APP.voiceFactor && app.ready) try { APP.voiceFactor(VOICE_FACTOR[S.wakeSens] || 1.7); } catch (e) {} }
function appPrepare() { return new Promise((res, rej) => { app.readyWaiter = { res, rej }; APP.prepare(); }); }
function appStopWake() { return new Promise((res) => { app.stopWaiters.push(res); APP.stopWake(); setTimeout(res, 2000); }); }
// 호출어 목록을 앱 인식기에 알려 줌 (그 말을 더 잘 받아 적도록)
function appHotwords() {
  if (!APP || !APP.setHotwords) return;
  const f = wake.forms(), words = new Set();
  for (const w of [...f.kid, ...f.adult]) { const t = (w || '').replace(/[^\p{L}\p{N}\s]/gu, '').trim(); if (t) words.add(t); }
  try { APP.setHotwords([...words].join('\n')); } catch (e) {}
}
function brightness(v) { if (APP) try { APP.setBrightness(v); } catch (e) {} }

// 대화 중 마이크: 앱이 호출어용으로 쓰던 마이크 소리를 그대로 받아 Gemini 로 보냄.
// 웹 마이크(getUserMedia + 에코 제거)를 열면 안드로이드가 통화 모드에 걸려 그 뒤로 마이크가 거의 무음이 됨 (2026-12-06 확인)
// 에코 제거가 없으므로 딱지가 말하는 동안과 끝난 직후 0.4초는 무음을 보냄 (딱지 목소리를 자기 말로 알아듣지 않게)
function appFwd() { return !!(APP && APP.setForward); }
window.onAppPcm = (b64) => {
  if (audio.sink !== 'gemini' || !talk.active) return;
  const bin = atob(b64), n = bin.length >> 1, f = new Float32Array(n);
  const quiet = live.speaking || Date.now() - (talk.lastAiEnd || 0) < 400 || Date.now() < (audio.muteUntil || 0);
  if (!quiet) for (let i = 0; i < n; i++) { let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); if (v > 32767) v -= 65536; f[i] = v / 32768; }
  onMic(f);
};
function goIdle() {
  if (APP) {
    if (appFwd()) try { APP.setForward(false); } catch (e) {}
    show('idle'); audio.sink = null; closeMic(); stopClap();
    brightness(-1);
    if (app.ready) { appHotwords(); appVoiceSens(); appMic(); APP.startWake(); corner('ok', '호출어 기다리는 중 · 태블릿 안에서만 처리'); }
    else corner('warn', '호출어 준비 중 · 화면을 눌러도 돼요');
    return;
  }
  show('idle'); idleHint();
  audio.sink = null; setMic(false); stopClap(); wake.stop();
  if (S.trigger === 'voice') {
    if (wake.model) { wake.start(); audio.sink = 'vosk'; corner('ok', wake.kind === 'ko' ? '호출어 기다리는 중 · 태블릿 안에서만 처리' : '호출어 기다리는 중 · 예전 모델 (설정에서 정확한 모델을 받아 주세요)'); }
    else corner('warn', '호출어 모델 없음 · 화면을 눌러 부르세요');
  } else if (S.trigger === 'clap' && audio.ctx) {
    startClap(() => startTalk('kid')); audio.sink = 'clap';
    corner('ok', '손뼉 두 번 또는 화면을 눌러 부르세요');
  } else corner('ok', '화면을 눌러 부르세요');
}

async function startTalk(mode, kickoff) {
  if (talk.active) return;
  talk.active = true; talk.heard = ''; talk.nudges = []; talk.report = ''; talk.lastNudge = 0; talk.mode = mode; talk.endRequested = false; talk.bye = 0; talk.startedAt = Date.now(); talk.lastAiEnd = 0; talk.aiText = ''; talk.youText = ''; talk.busy = 0;
  $('capYou').textContent = ''; $('capAi').textContent = '';
  show('talk'); chime(true);
  setTalkState('thinking', mode === 'adult' ? '부모 모드 · 연결 중…' : '연결 중…');
  corner('ok', mode === 'adult' ? '부모 모드' : '아이 모드');
  brightness(1);
  talk.musicAfter = null; talk.musicWas = false;
  if (APP && appFwd()) { await startAudio(); closeMic(); audio.muteUntil = Date.now() + 500; APP.setForward(true); }
  else { if (APP) { await appStopWake(); await startAudio(); } setMic(true); }
  stopClap(); wake.stop();
  live.pending = []; audio.sink = 'gemini'; // 호출어 이후 음성부터 전송 (연결 중에는 잠시 모아 둠)
  talk.lastActivity = Date.now();
  try {
    await live.open(mode, { onEvent: onLive, kickoff });
  } catch (e) {
    toast(e.message, 7000); endTalk(false); return;
  }
  clearInterval(talk.timer);
  talk.timer = setInterval(() => {
    if (!talk.active) return;
    const quiet = Date.now() - talk.lastActivity;
    if (talk.busy) return; // 난방기 명령 처리 중에는 기다림
    // 알람으로 부른 대화: 대답이 없으면 8초 뒤 다시 부름
    if (talk.nudges && talk.nudges.length && !talk.heard && !live.speaking && talk.lastAiEnd && Date.now() - talk.lastAiEnd > 8000 && Date.now() - (talk.lastNudge || 0) > 8000) {
      talk.lastNudge = Date.now(); talk.lastActivity = Date.now(); live.say(talk.nudges.shift()); timers.beeps(1); return;
    }
    if (!live.speaking && quiet > (Math.max(5, +S.silence || 12) * 1000)) endTalk(true);
    if (talk.endRequested && !live.speaking && Date.now() - (talk.lastAiEnd || 0) > 700 && (quiet > 1200 || talk.bye)) {
      // 끝인사를 들었으면: AI 가 작별 인사를 마쳤거나, 4초 안에 아무 말도 안 하면 바로 끝냄
      if (!talk.bye || talk.lastAiEnd > talk.bye || Date.now() - talk.bye > 4000) endTalk(true);
    }
  }, 400);
}

// 끝인사를 들으면 AI 의 작별 인사가 끝나는 대로 대기 화면으로 (AI 가 종료 도구를 안 불러도)
const BYE = /(잘\s*가|잘\s*있어|안녕히|바이\s*바이|빠이|다음에\s*(또\s*)?(봐|보자|얘기|이야기)|이제\s*(됐어|그만|끝)|그만\s*(할래|하자|얘기)|끝\s*(낼게|내자|낼래|이야|할게|하자)|대화\s*끝|잘\s*자|굿\s*나잇|수고했어)/;
function isBye(text) {
  const t = (text || '').trim();
  if (BYE.test(t)) return true;
  // "안녕" 은 대화 시작 인사일 수도 있으니, 대화가 좀 지난 뒤 짧게 말했을 때만
  return /안녕/.test(t) && t.replace(/\s/g, '').length <= 8 && Date.now() - talk.startedAt > 8000;
}
function byeHeard() {
  if (talk.bye) return; talk.bye = Date.now();
  talk.endRequested = true;
}

function onLive(ev) {
  if (!talk.active) return;
  switch (ev.type) {
    case 'ready': talk.lastActivity = Date.now(); setTalkState('listening', '듣고 있어요'); break;
    case 'you':
      talk.lastActivity = Date.now();
      if (talk.newTurn) { talk.youText = ''; talk.aiText = ''; $('capAi').textContent = ''; talk.newTurn = false; }
      talk.youText += ev.text; talk.heard = (talk.heard || '') + ev.text; $('capYou').textContent = talk.youText.trim();
      if (isBye(talk.youText)) byeHeard();
      break;
    case 'ai': talk.lastActivity = Date.now(); talk.aiText += ev.text; $('capAi').textContent = talk.aiText.trim(); break;
    case 'audio': talk.lastActivity = Date.now(); setTalkState('speaking', ''); break;
    case 'drained': talk.lastActivity = Date.now(); talk.lastAiEnd = Date.now(); setTalkState('listening', '듣고 있어요'); break;
    case 'turnComplete': talk.newTurn = true; talk.lastActivity = Date.now(); break;
    case 'interrupted': talk.lastActivity = Date.now(); setTalkState('listening', '듣고 있어요'); break;
    case 'end': talk.endRequested = true; talk.lastActivity = Date.now(); break;
    case 'toolStart': talk.busy++; talk.lastActivity = Date.now(); setTalkState('thinking', '난방기 확인 중…'); break;
    case 'toolEnd': talk.busy = Math.max(0, talk.busy - 1); talk.lastActivity = Date.now(); break;
    case 'goAway': case 'closed':
      if (ev.type === 'closed' && ev.code !== 1000 && ev.reason) toast('연결이 끊겼어요: ' + ev.reason, 6000);
      endTalk(true); break;
  }
}

function endTalk(withChime) {
  if (!talk.active) return;
  talk.active = false; clearInterval(talk.timer); wakeLog.heard(talk.heard);
  if (talk.report) {
    const h = (talk.heard || '').replace(/\s+/g, ' ').trim();
    kakao.notify(talk.report + '\n' + (h ? '대답: "' + h.slice(0, 80) + (h.length > 80 ? '…' : '') + '"' : '대답은 듣지 못했어요'));
    talk.report = '';
  }
  audio.sink = null; live.close(true);
  if (withChime) chime(false);
  goIdle();
  music.afterTalk();
}

/* ------------------------------------------------------------------ 오브 애니메이션 */
/* ------------------------------------------------------------------ 홀로그램 얼굴 */
const HC = '#5fd8ff', HC2 = '#b8f3ff', NBARS = 48;
function arcD(r, a0, a1) {
  const p = (a) => [100 + r * Math.cos(a * Math.PI / 180), 100 + r * Math.sin(a * Math.PI / 180)];
  const [x0, y0] = p(a0), [x1, y1] = p(a1);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
function buildHolo(svg) {
  const id = svg.id;
  let ticks = '';
  for (let i = 0; i < 72; i++) {
    const a = i * 5 * Math.PI / 180, r0 = 92, r1 = i % 6 === 0 ? 86 : 89;
    ticks += `<line x1="${(100 + r0 * Math.cos(a)).toFixed(2)}" y1="${(100 + r0 * Math.sin(a)).toFixed(2)}" x2="${(100 + r1 * Math.cos(a)).toFixed(2)}" y2="${(100 + r1 * Math.sin(a)).toFixed(2)}"/>`;
  }
  const seg = (r, w, segs, op) => segs.map(([a, b]) => `<path d="${arcD(r, a, b)}" stroke-width="${w}" opacity="${op}"/>`).join('');
  let bars = '';
  for (let i = 0; i < NBARS; i++) bars += '<line/>';
  let parts = '', seed = 7;
  const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  for (let i = 0; i < 26; i++) {
    const a = rnd() * 6.283, r = 18 + rnd() * 30;
    parts += `<circle cx="${(100 + r * Math.cos(a)).toFixed(1)}" cy="${(100 + r * Math.sin(a)).toFixed(1)}" r="${(0.4 + rnd() * 0.9).toFixed(2)}" fill="${HC2}" opacity="${(0.5 * (0.4 + rnd() * 0.6)).toFixed(2)}"/>`;
  }
  let scan = '';
  for (let y = 52; y < 150; y += 2.4) scan += `<line x1="50" y1="${y.toFixed(1)}" x2="150" y2="${y.toFixed(1)}"/>`;
  const eye = (cx) => `<g class="eo" data-cx="${cx}"><ellipse cx="${cx}" cy="91" rx="8" ry="7" fill="${HC2}" opacity=".5"/><ellipse cx="${cx}" cy="91" rx="4" ry="3.9" fill="#fff" opacity=".7"/></g>` +
    `<path class="ec" d="M ${cx - 9} 92 Q ${cx} 98 ${cx + 9} 92" stroke="${HC2}" stroke-width="3" fill="none" stroke-linecap="round" opacity=".6"/>`;
  svg.innerHTML = `<defs>
    <filter id="${id}G" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="1.6" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
    <filter id="${id}S" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3"/></filter>
    <clipPath id="${id}C"><circle cx="100" cy="100" r="49"/></clipPath>
    <radialGradient id="${id}R"><stop offset="0" stop-color="${HC}" stop-opacity=".4"/><stop offset=".7" stop-color="${HC}" stop-opacity=".1"/><stop offset="1" stop-color="${HC}" stop-opacity="0"/></radialGradient></defs>
    <circle class="core" cx="100" cy="100" r="98" fill="url(#${id}R)"/>
    <g class="hud" filter="url(#${id}G)" fill="none" stroke="${HC}">
      <g stroke-width=".8" opacity=".55">${ticks}</g>
      <g class="r1">${seg(80, 3, [[0, 70], [85, 150], [170, 260], [275, 340]], 0.9)}</g>
      <g class="r2">${seg(72, 1.2, [[10, 120], [140, 200], [220, 350]], 0.6)}</g>
      <g class="r3">${seg(64, 5, [[200, 215], [230, 236], [250, 340]], 0.35)}</g>
      <g class="vb" stroke-width="1.6" stroke-linecap="round" stroke="${HC2}" opacity=".9">${bars}</g>
      <circle cx="100" cy="100" r="50" stroke-width=".6" opacity=".5"/>
    </g>
    <g clip-path="url(#${id}C)">
      <g id="${id}F" class="face-l">${eye(80)}${eye(120)}<g class="mouth" fill="none" stroke="${HC2}" stroke-linecap="round"><path stroke-width="2.2" opacity=".9"/><path stroke-width="1.6" opacity=".45"/><path stroke-width="1.2" opacity=".3"/></g></g>
      <use class="soft" href="#${id}F" filter="url(#${id}S)"/>
      <use class="soft" href="#${id}F" filter="url(#${id}S)"/>
      <g>${parts}</g>
      <g stroke="#03070f" stroke-width="1" opacity=".35">${scan}</g>
    </g>
    <g font-family="ui-monospace,monospace" font-size="4.6" fill="${HC}" opacity=".7" letter-spacing=".8">
      <text class="l1" x="148" y="34" display="none"></text><text class="l2" x="14" y="172" display="none"></text>
    </g>`;
  const h = { svg, bars: [...svg.querySelectorAll('.vb line')], waves: [...svg.querySelectorAll('.mouth path')], amp: 0.5, ph: 0, blinkAt: 0, blinkUntil: 0 };
  setBars(h, () => 1.2); setMouth(h, 0.5, 0); setEyes(h, svg.classList.contains('closed'), false);
  return h;
}
function setBars(h, ampFn) {
  for (let i = 0; i < h.bars.length; i++) {
    const a = (i / NBARS) * 2 * Math.PI - Math.PI / 2, r0 = 54, r1 = r0 + ampFn(i);
    const b = h.bars[i];
    b.setAttribute('x1', (100 + r0 * Math.cos(a)).toFixed(2)); b.setAttribute('y1', (100 + r0 * Math.sin(a)).toFixed(2));
    b.setAttribute('x2', (100 + r1 * Math.cos(a)).toFixed(2)); b.setAttribute('y2', (100 + r1 * Math.sin(a)).toFixed(2));
  }
}
function setMouth(h, amp, ph) {
  const defs = [[0, 2], [2.2, 2.6], [4.2, 3.2]];
  h.waves.forEach((p, n) => {
    const [off, k] = defs[n]; let d = '';
    for (let i = 0; i <= 32; i++) {
      const t = i / 32, x = 84 + t * 32, env = Math.sin(Math.PI * t);
      const y = 113 + 4 * env + amp * env * Math.sin(t * Math.PI * k + ph + off);
      d += (i ? ' L ' : 'M ') + x.toFixed(2) + ' ' + y.toFixed(2);
    }
    p.setAttribute('d', d);
    if (n) p.style.display = amp > 2 ? '' : 'none';
  });
}
// <use> 복제본에도 반영되도록 CSS 대신 속성으로 눈 상태를 바꿉니다
function setEyes(h, closed, blink) {
  if (h.closed === closed && h.blink === blink) return;
  h.closed = closed; h.blink = blink;
  for (const g of h.svg.querySelectorAll('.eo')) {
    const cx = g.dataset.cx;
    g.setAttribute('display', closed ? 'none' : 'inline');
    g.setAttribute('transform', blink ? `translate(${cx} 91) scale(1 .12) translate(${-cx} -91)` : '');
  }
  for (const p of h.svg.querySelectorAll('.ec')) p.setAttribute('display', closed ? 'inline' : 'none');
}
function holoLabels(h, a, b) { h.svg.querySelector('.l1').textContent = a; h.svg.querySelector('.l2').textContent = b; }

const holo = {};
for (const id of ['holoStart', 'holoIdle', 'holoTalk']) holo[id] = buildHolo($(id));

const dataArr = new Uint8Array(256), freqArr = new Uint8Array(256);
let lastFrame = performance.now();
function animate(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now;
  if (current === 'talk') {
    const h = holo.holoTalk, st = $('talk').classList;
    let target = 0.6;
    if (live.speaking && audio.analyser) {
      audio.analyser.getByteTimeDomainData(dataArr);
      let s = 0; for (const v of dataArr) { const x = (v - 128) / 128; s += x * x; }
      const rms = Math.sqrt(s / dataArr.length);
      target = 1 + Math.min(1, Math.max(0, (rms - 0.01) * 7)) * 7;
      audio.analyser.getByteFrequencyData(freqArr);
      setBars(h, (i) => { const k = i < NBARS / 2 ? i : NBARS - 1 - i; return 1.5 + (freqArr[3 + k * 2] / 255) * 12; });
      h.ph += dt * 9;
    } else if (st.contains('listening')) {
      const lv = Math.min(1, audio.inLevel * 25);
      setBars(h, (i) => 1.5 + lv * 7 * (0.55 + 0.45 * Math.sin(i * 2.3 + now / 180)));
      target = 1 + lv * 1.5; h.ph += dt * 3;
    } else {
      setBars(h, (i) => 1.3 + 0.8 * (0.5 + 0.5 * Math.sin(i * 0.7 + now / 300)));
      h.ph += dt * 2;
    }
    h.amp += (target - h.amp) * (target > h.amp ? 0.5 : 0.2);
    setMouth(h, h.amp, h.ph);
    // 눈 깜빡임
    if (now > h.blinkAt) { h.blinkUntil = now + 150; h.blinkAt = now + 2500 + Math.random() * 3500; }
    setEyes(h, false, now < h.blinkUntil);
  } else if (current === 'idle' && (audio.ctx || APP)) {
    // 대기 중에도 마이크 소리에 맞춰 둘레 막대가 움직여서 '듣고 있음'을 보여 줌 (소리는 태블릿 안에서만 처리)
    const h = holo.holoIdle, lv = APP && app.ready ? Math.min(1, (APP.level() || 0) * 25) : audio.sink ? Math.min(1, audio.inLevel * 25) : 0;
    h.lv = (h.lv || 0) + (lv - (h.lv || 0)) * 0.3;
    setBars(h, (i) => 1.3 + h.lv * 8 * (0.55 + 0.45 * Math.sin(i * 2.3 + now / 180)));
  }
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);

/* ------------------------------------------------------------------ 화면 켜둠 / 전체화면 */
let wakeLock = null;
async function keepAwake() {
  try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch (e) {}
}
function goFullscreen() {
  const el = document.documentElement;
  if (!document.fullscreenElement && el.requestFullscreen) el.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible') {
    keepAwake();
    if (audio.ctx) { try { await audio.ctx.resume(); await audio.outCtx.resume(); } catch (e) {} }
  } else if (talk.active) endTalk(false);
});
// 대기 화면 아무 곳이나 짧게 누르면 아이 모드, 2초 길게 누르면 부모 모드 (PIN 이 있으면 PIN 확인)
let idleHold = null, idleLong = false;
$('idle').addEventListener('pointerdown', () => {
  idleLong = false; clearTimeout(idleHold);
  idleHold = setTimeout(() => { idleLong = true; if (current === 'idle' && audio.ctx) askParent(); }, 2000);
});
for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) $('idle').addEventListener(ev, () => clearTimeout(idleHold));
$('idle').addEventListener('contextmenu', (e) => e.preventDefault());
$('idle').addEventListener('click', () => {
  goFullscreen(); keepAwake();
  if (idleLong || current !== 'idle') return;
  brightness(-1);
  if (audio.ctx) startTalk('kid'); else show('idle');
});
function askParent() {
  if (!S.pin) { if (APP) { toast('관리자 PIN 이 없어요. 설정에서 정해 주세요'); return; } startTalk('adult'); return; }
  audio.sink = null; stopClap(); wake.stop(); if (APP) APP.stopWake(); pinFor = 'parent';
  show('pin'); $('pinInput').value = ''; setTimeout(() => $('pinInput').focus(), 50);
}

/* ------------------------------------------------------------------ 시작 */
async function boot() {
  if (APP) {
    document.body.classList.add('inapp');
    if (!S.apiKey) { $('startMsg').textContent = '처음 설정이 필요해요. Gemini API 키를 넣어 주세요.'; $('startBtn').textContent = '설정하기'; $('startBtn').onclick = () => openSettings(true); return; }
    $('startBtn').textContent = '시작하기'; $('startBtn').onclick = startApp;
    startApp(); // 앱에서는 누르지 않아도 바로 시작
    return;
  }
  const hasModel = S.trigger !== 'voice' || (await koInstalled()) || (await modelInstalled());
  if (!hasModel || !S.apiKey) {
    $('startMsg').textContent = S.apiKey ? '호출어 모델이 필요해요. 설정에서 모델을 받거나, 부르는 방법을 손뼉·터치로 바꿔 주세요.' : '처음 설정이 필요해요. Gemini API 키를 넣어 주세요.';
    $('startBtn').textContent = '설정하기';
    $('startBtn').onclick = () => openSettings(true);
  } else {
    $('startMsg').textContent = '화면을 한 번 눌러 시작하세요. (브라우저 정책상 마이크를 켜려면 터치가 필요해요)';
    $('startBtn').textContent = '시작하기';
    $('startBtn').onclick = startApp;
  }
}

async function startApp() {
  goFullscreen(); keepAwake();
  $('startBtn').disabled = true;
  try {
    $('startMsg').textContent = '마이크 켜는 중…';
    await startAudio();
    if (APP) { $('startMsg').textContent = '호출어 모델 준비 중… (처음 한 번은 내려받느라 몇 분 걸려요)'; await appPrepare(); }
    else if (S.trigger === 'voice') { $('startMsg').textContent = '호출어 모델 불러오는 중… (30초~3분 걸려요)'; await wake.load(); }
    wake.onDetect = (who) => startTalk(who);
    wake.onText = null;
    goIdle();
  } catch (e) {
    $('startMsg').textContent = '시작하지 못했어요: ' + e.message;
    if (/새로고침/.test(e.message)) setTimeout(() => location.reload(), 1500);
  } finally { $('startBtn').disabled = false; }
}

/* ------------------------------------------------------------------ 설정 화면 */
const FIELDS = ['micGain', 'micSource', 'weatherPlace', 'trigger', 'clapSens', 'wakeSens', 'wakeKid', 'wakeKidAlt', 'wakeAdult', 'wakeAdultAlt', 'aiName', 'tone', 'voice', 'kidInfo', 'extra', 'apiKey', 'modelCustom', 'silence', 'night', 'pin', 'homeUrl', 'homeToken', 'homeDevices', 'homeRenewed', 'kakaoUrl', 'kakaoToken', 'presenceAway', 'kid1Name', 'kid1Ip', 'kid2Name', 'kid2Ip'];
function fillSettings() {
  $('s_voice').innerHTML = VOICES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  $('s_modelSel').innerHTML = LIVE_MODELS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  for (const f of FIELDS) $('s_' + f).value = S[f] == null ? '' : S[f];
  $('s_grammar').checked = !!S.grammar;
  if ($('s_appClap')) $('s_appClap').checked = S.appClap !== false;
  if ($('s_kidLock')) { $('s_kidLock').checked = !!S.kidLock; lockNote(); }
  if ($('s_voiceMatch')) $('s_voiceMatch').checked = S.voiceMatch !== false;
  $('s_lite').checked = !!S.lite;
  const known = LIVE_MODELS.some(([v]) => v === S.model);
  $('s_modelSel').value = known ? S.model : 'custom';
  if (!known) $('s_modelCustom').value = S.model;
  $('s_modelCustom').style.display = $('s_modelSel').value === 'custom' ? '' : 'none';
  renderPhones(S.phones || []);
  renderMemos();
  renderAlarms(); renderRemote();
  if ($('s_kakaoReport')) $('s_kakaoReport').checked = S.kakaoReport !== false; renderKakao();
  if ($('s_presenceOn')) $('s_presenceOn').checked = !!S.presenceOn; renderPresence();
  $('aboutNote').textContent = `버전 ${APP_VERSION} · 호출어 전에는 마이크 소리가 태블릿 밖으로 나가지 않습니다. 호출어가 인식된 뒤의 소리만 Gemini로 전송됩니다.`;
}
function readSettings() {
  const n = Object.assign({}, S);
  for (const f of FIELDS) n[f] = $('s_' + f).value.trim();
  n.silence = Math.max(5, Math.min(120, parseInt(n.silence, 10) || 12));
  n.grammar = $('s_grammar').checked;
  if ($('s_appClap')) n.appClap = $('s_appClap').checked;
  if ($('s_kidLock')) n.kidLock = $('s_kidLock').checked;
  if ($('s_voiceMatch')) n.voiceMatch = $('s_voiceMatch').checked;
  n.lite = $('s_lite').checked;
  if ($('s_kakaoReport')) n.kakaoReport = $('s_kakaoReport').checked;
  if ($('s_presenceOn')) n.presenceOn = $('s_presenceOn').checked;
  n.model = $('s_modelSel').value;
  if (n.model === 'custom') n.model = 'custom';
  if (!n.wakeKid) n.wakeKid = DEFAULTS.wakeKid;
  n.phones = readPhones();
  if (n.weatherPlace !== S.weatherPlace) n._placeChanged = true;
  return n;
}
// 저장소 확인이 멈추면 기다리지 않고 넘어감
const withTimeout = (p, ms, fallback) => Promise.race([p, new Promise((res) => setTimeout(() => res(fallback), ms))]);
async function refreshModelStatus() {
  try { await refreshModelStatusInner(); }
  catch (e) {
    for (const id of ['koStatus', 'modelStatus']) { const el = $(id); if (el && /확인 중/.test(el.textContent)) { el.className = 'note warn'; el.textContent = '설치 여부를 확인하지 못했어요 (' + e.message + '). 아래 버튼으로 받을 수 있어요.'; } }
  }
}
async function refreshModelStatusInner() {
  const kst = $('koStatus');
  const ko = await withTimeout(koInstalled(), 8000, null);
  if (ko === null) throw new Error('저장소 응답 없음');
  if (ko) { kst.className = 'note ok'; kst.textContent = '설치됨 ✓ 이 모델로 호출어를 들어요. (다시 받으려면 아래 버튼)'; $('koBar').style.width = '100%'; }
  else { kst.className = 'note warn'; kst.textContent = '아직 설치되지 않았어요. 호출어를 잘 알아들으려면 이 모델을 받아 주세요.'; $('koBar').style.width = '0'; }
  $('grammarRow').style.display = ko ? 'none' : '';
  const st = $('modelStatus');
  if (await withTimeout(modelInstalled(), 8000, false)) { st.className = 'note ok'; st.textContent = '설치됨 ✓ (다시 받으려면 아래 버튼)'; $('modelBar').style.width = '100%'; }
  else { st.className = 'note warn'; st.textContent = '아직 설치되지 않았어요.'; $('modelBar').style.width = '0'; }
}
function refreshVocabNote() {
  const el = $('vocabNote');
  if (wake.kind === 'ko' || S.koReady) { el.className = 'note'; el.textContent = '정확한 한국어 모델은 어떤 말이든 받아 적으므로 호출어를 자유롭게 정할 수 있어요. 두세 글자 이상의 흔하지 않은 말이 잘 돼요.'; return; }
  if (!wake.vocab) { el.className = 'note'; el.textContent = '모델을 설치하면 호출어가 모델 사전에 있는지 확인해 드려요.'; return; }
  const tmp = S; S = readSettings();
  const f = wake.forms(), bad = [...f.kid, ...f.adult].filter((p) => !wake.segment(p));
  const segs = [...f.kid, ...f.adult].map((p) => `${p} → ${wake.segment(p) || '사전에 없음'}`).join(' / ');
  S = tmp;
  el.className = bad.length ? 'note warn' : 'note ok';
  el.textContent = (bad.length ? '사전에 없는 호출어가 있어서 집중 인식은 자동으로 꺼지고 일반 인식으로 찾아요: ' : '모델이 알아들을 수 있는 호출어예요: ') + segs;
}

// 진단 정보: 호출어가 안 될 때 원인을 찾기 위해 설정 화면에 표시하고 복사할 수 있게 함
function diagText() {
  const st = wake.stats, sec = (n) => (n / 16000).toFixed(0) + '초';
  if (APP) {
    // 앱에서는 호출어를 앱이 직접 듣기 때문에 웹 인식기(엔진·모델 표시)는 쓰지 않음
    let lv = 0, vc = 0; try { lv = APP.level(); vc = APP.voiceCount(); } catch (e) {}
    let mi = {}; try { mi = APP.micInfo ? JSON.parse(APP.micInfo()) : {}; } catch (e) {}
    const micLine = APP.micInfo ? '\n마이크 권한 ' + (mi.permission ? '허용' : '꺼짐!') + ' · 호출어 듣기 ' + (mi.running ? '켜짐' : '멈춤 (설정 화면에서는 멈춰요. 테스트 시작을 누르면 켜짐)') + ' · 마이크 상태 ' + mi.state + (mi.restarts ? ' · 다시 연 횟수 ' + mi.restarts : '') + (mi.chosen ? '\n고른 마이크 ' + mi.chosen : '') + (mi.audio ? '\n오디오 상태 ' + mi.audio + (mi.now ? ' · 지금 ' + mi.now : '') + (mi.forward ? ' · 대화 소리 전달 중' : '') : '') + (mi.rec ? '\n지금 마이크 사용: ' + mi.rec + ' · 화면 고정 ' + (mi.lock > 0 ? '켜짐' : '꺼짐') : '') : '';
    return '버전 ' + APP_VERSION + ' · 앱 ' + APP.version() + (app.ready ? ' · 호출어 준비됨' : ' · 호출어 준비 안 됨') + ' · 등록된 목소리 ' + vc + '개\n'
      + '앱 마이크 소리 크기 ' + Number(lv).toFixed(3) + ' · 호출어 ' + [S.wakeKid, ...splitList(S.wakeKidAlt)].filter(Boolean).join('/') + ' · 부모 호출어 ' + (S.wakeAdult ? '설정됨' : '없음') + ' · 목소리 비교 ' + (S.voiceMatch === false ? '끔' : '켬' + (APP.voiceThreshold ? ' (기준 ' + (+APP.voiceThreshold()).toFixed(2) + ')' : ''))
      + micLine
      + '\n최근 호출 (어떻게 켜졌는지 → 켜진 뒤 들은 말):\n' + (wakeLog.text(8) || '없음')
      + (APP ? '\n호출어로 못 알아들은 말: ' + (heardLog.get().join(' · ') || '없음') : '');
  }
  const lines = [
    '버전 ' + APP_VERSION + (APP ? ' · 앱 ' + APP.version() + (app.ready ? ' (호출어 준비됨)' : ' (준비 안 됨)') : '') + ' · 엔진 ' + (wake.kind === 'ko' ? '정확한 모델' : wake.kind === 'vosk' ? '예전 모델(Vosk)' : '불러오지 않음') + ' · 정확한 모델 설치 표시 ' + (S.koReady ? '예' : '아니오'),
    '마이크 ' + (audio.ctx ? audio.ctx.sampleRate + 'Hz, ' + (audio.ctx.state) + (audio.aec ? ', 통화용 처리' : ', 원래 소리') : '꺼짐') + ' · 소리 크기 ' + audio.inLevel.toFixed(3) + ' · 보내는 곳 ' + (audio.sink || '없음') + ' · 인식기 ' + (wake.rec ? '켜짐' : '꺼짐'),
  ];
  if (st) lines.push('받은 소리 ' + sec(st.recv) + ' · 인식한 소리 ' + sec(st.fed) + ' · 놓친 소리 ' + sec(st.drop) + ' · 처리 속도 ' + (st.fed ? (st.ms / 1000 / (st.fed / 16000)).toFixed(2) + '배' : '-') + ' · 최대 크기 ' + st.peak.toFixed(3) + (st.gain ? ' · 키움 ' + st.gain.toFixed(1) + '배' : '') + ' · 소음 ' + st.floor.toFixed(4) + (st.active ? ' · 말 듣는 중' : '') + ' · 받아 적은 횟수 ' + st.texts + (st.last ? ' · 마지막: ' + st.last : ''));
  else if (wake.kind === 'ko') lines.push('인식기에서 아직 소식이 없어요');
  return lines.join('\n');
}
setInterval(() => { const el = $('diag'); if (el && current === 'settings') el.textContent = diagText(); }, 1000);

let testing = false, testMeter = null;
async function toggleTest() {
  if (testing) { stopTest(); return; }
  try {
    if (APP) {
      if (!app.ready) { $('testHear').textContent = '호출어 모델 준비 중…'; await appPrepare(); }
      S = readSettings(); testing = true; $('testBtn').textContent = '테스트 중지'; $('testHear').textContent = '말해 보세요…';
      appHotwords(); appMic(); APP.startWake(); testPeak(); return;
    }
    await startAudio(); await setMic(false);
    if (!wake.model) { $('testHear').textContent = '모델 불러오는 중…'; await wake.load(); }
    S = readSettings();
    testing = true; $('testBtn').textContent = '테스트 중지';
    $('testHear').textContent = '말해 보세요…';
    const again = () => {
      wake.onDetect = (who) => { $('testHear').textContent = (who === 'adult' ? '✓ 부모 모드 호출어 인식!' : '✓ 아이 모드 호출어 인식!'); chime(true); setTimeout(() => testing && again(), 1500); };
      wake.start();
    };
    wake.onText = (t) => { const c = norm(t); if (c) $('testHear').textContent = `들린 말: ${t.replace(/\[unk\]/g, '(?)')} · 호출어와 ${wake.similarity(t)}% 비슷`; else if (/\[unk\]/.test(t || '')) $('testHear').textContent = '들린 말: (알아듣지 못함)'; };
    clearInterval(testMeter); testMeter = setInterval(() => { $('micBar').style.width = Math.min(100, audio.inLevel * 600).toFixed(0) + '%'; }, 100);
    again(); audio.sink = 'test';
  } catch (e) { $('testHear').textContent = '오류: ' + e.message; }
}
function stopTest() {
  clearInterval(testMeter); $('micBar').style.width = '0';
  if (APP && testing) APP.stopWake();
  testing = false; $('testBtn').textContent = '테스트 시작'; wake.stop(); wake.onText = null; if (audio.sink === 'test') audio.sink = null;
}

function openSettings(firstRun) {
  if (talk.active) endTalk(false);
  audio.sink = null; wake.stop(); stopClap(); if (APP) { APP.stopWake(); brightness(-1); }
  S = store.get(); fillSettings(); refreshModelStatus(); refreshVocabNote(); refreshEnroll();
  show('settings'); $('settings').scrollTop = 0;
  $('settings').dataset.first = firstRun ? '1' : '';
}
async function closeSettings() {
  // 앱에서는 관리자 PIN 이 꼭 있어야 함 (아이들이 설정·부모 모드·잠금 풀기를 못 하게)
  if (APP && !/^\d{4,8}$/.test($('s_pin').value.trim())) {
    toast('관리자 PIN(숫자 4~8자리)을 꼭 정해 주세요. 설정, 부모 모드, 잠금 풀기에 쓰여요', 7000);
    $('s_pin').scrollIntoView({ block: 'center' }); $('s_pin').focus(); return;
  }
  stopTest(); if (clapTesting) $('clapTest').click();
  S = readSettings();
  if (S._placeChanged) {
    delete S._placeChanged;
    const place = S.weatherPlace;
    if (place) weather.geocode(place).then((g) => {
      if (g) { S.weatherLat = g.lat; S.weatherLon = g.lon; store.set(S); toast('날씨 위치를 "' + place + '"(으)로 바꿨어요'); }
      else toast('"' + place + '" 위치를 찾지 못했어요. 시·구 이름을 조금 다르게 써 보세요', 7000);
    });
  }
  store.set(S); applyLite(); applyLock();
  if (!APP && S.trigger === 'voice' && audio.ctx && !wake.model) { try { await wake.load(); } catch (e) { toast(e.message); } }
  if (audio.ctx) { wake.onDetect = (who) => startTalk(who); goIdle(); }
  else { show('start'); boot(); }
}

$('saveBtn').onclick = closeSettings;
$('s_modelSel').onchange = () => { $('s_modelCustom').style.display = $('s_modelSel').value === 'custom' ? '' : 'none'; };
$('keyShow').onclick = () => { const i = $('s_apiKey'); i.type = i.type === 'password' ? 'text' : 'password'; $('keyShow').textContent = i.type === 'password' ? '보기' : '숨기기'; };
for (const id of ['s_wakeKid', 's_wakeKidAlt', 's_wakeAdult', 's_wakeAdultAlt']) $(id).addEventListener('input', refreshVocabNote);
$('s_grammar').onchange = $('s_wakeSens').onchange = () => { if (testing) { S = readSettings(); wake.start(); } };
$('testBtn').onclick = toggleTest;
$('enrollBtn').onclick = async () => {
  if (!app.ready) { $('enrollNote').textContent = '호출어 모델 준비 중…'; try { await appPrepare(); } catch (e) { $('enrollNote').textContent = e.message; return; } }
  $('enrollBtn').disabled = true; $('enrollBtn').textContent = '듣는 중… 호출어를 한 번 말해 주세요';
  $('enrollNote').className = 'note'; $('enrollNote').textContent = '평소 부르듯이 자연스럽게 한 번만 말해 주세요.';
  APP.enroll();
};
$('enrollClear').onclick = () => { if (!APP || !app.ready) return; APP.voiceClear(); setTimeout(refreshEnroll, 300); };
let clapTesting = false, clapCount = 0;
$('clapTest').onclick = async () => {
  if (clapTesting) { clapTesting = false; stopClap(); if (audio.sink === 'clap') audio.sink = null; $('clapTest').textContent = '손뼉 테스트'; $('clapHear').textContent = ''; return; }
  try { await startAudio(); await setMic(false); } catch (e) { toast('마이크를 켜지 못했어요'); return; }
  stopTest(); S = readSettings(); clapTesting = true; clapCount = 0; $('clapTest').textContent = '테스트 중지';
  $('clapHear').textContent = '손뼉을 짝짝 두 번 쳐 보세요';
  startClap(() => { clapCount++; chime(true); $('clapHear').textContent = '✓ 손뼉 두 번 인식! (' + clapCount + '번째)'; });
  audio.sink = 'clap';
};
$('recBtn').onclick = async () => {
  try { await startAudio(); } catch (e) { toast('마이크를 켜지 못했어요'); return; }
  rec5 = []; rec5n = 0; $('recBtn').disabled = true; $('recBtn').textContent = '녹음 중… "지지야"라고 두세 번 불러 주세요';
};
$('diagCopy').onclick = async () => { const t = diagText(); try { await navigator.clipboard.writeText(t); toast('복사했어요. 대화창에 붙여 넣어 보내 주세요.'); } catch (e) { toast('복사하지 못했어요. 화면의 글자를 그대로 알려 주세요.'); } };
$('kakaoTokenShow').onclick = () => { const i = $('s_kakaoToken'); i.type = i.type === 'password' ? 'text' : 'password'; $('kakaoTokenShow').textContent = i.type === 'password' ? '보기' : '숨기기'; };
$('kakaoTest').onclick = async () => {
  S = readSettings(); store.set(S);
  if (!kakao.on()) { $('kakaoNote').textContent = '주소와 비밀번호를 먼저 넣어 주세요.'; return; }
  $('kakaoNote').textContent = '보내는 중…';
  const r = await kakao.req('/tablet/notify', { text: '🧪 딱지 시험 메시지예요. 이게 보이면 카톡 소식 받기가 잘 연결된 거예요.' });
  await kakao.poll(); renderKakao();
  $('kakaoNote').textContent = (r.ok ? '보냈어요! 카톡 "나와의 채팅"을 확인해 보세요. ' : '실패: ' + (r.message || '알 수 없는 오류') + ' ') + $('kakaoNote').textContent;
};
$('homeTokenShow').onclick = () => { const i = $('s_homeToken'); i.type = i.type === 'password' ? 'text' : 'password'; $('homeTokenShow').textContent = i.type === 'password' ? '보기' : '숨기기'; };
$('homeTest').onclick = async () => {
  const note = $('homeNote'); note.className = 'note'; note.textContent = '확인 중…';
  const keep = S; S = readSettings();
  try {
    if (!home.on()) { note.className = 'note warn'; note.textContent = '중계 서버 주소와 앱 비밀번호를 넣어 주세요.'; return; }
    const r = await home.request('/status', {});
    if (!r.ok) { note.className = 'note bad'; note.textContent = r.message || '실패'; return; }
    const txt = r.devices.map((d) => d.error ? `${d.device}: ${d.message}` :
      `${d.device}: ${d.online ? '' : '오프라인 · '}${d.power == null ? '' : d.power ? '켜짐' : '꺼짐'}${d.set_temperature != null ? ' · 설정 ' + d.set_temperature + '℃' : ''}${d.current_temperature != null ? ' · 현재 ' + d.current_temperature + '℃' : ''}`);
    const missing = home.names().filter((n) => !r.devices.some((d) => d.device.replace(/\s+/g, '') === n.replace(/\s+/g, '')));
    note.className = r.devices.some((d) => d.error) || missing.length ? 'note warn' : 'note ok';
    note.textContent = '✓ ' + txt.join(' / ') + (missing.length ? ' — Worker에 없는 이름: ' + missing.join(', ') : '');
  } finally { S = keep; }
};
$('modelDl').onclick = async () => {
  $('modelDl').disabled = true;
  try {
    $('modelStatus').className = 'note'; $('modelStatus').textContent = '내려받는 중…';
    const zip = await fetchWithProgress(MODEL_SRC, (p) => { $('modelBar').style.width = (p * 100).toFixed(0) + '%'; $('modelStatus').textContent = '내려받는 중… ' + (p * 100).toFixed(0) + '%'; });
    await installModel(zip);
  } catch (e) {
    $('modelStatus').className = 'note bad';
    $('modelStatus').textContent = '실패: ' + e.message + ' — 크롬으로 아래 주소의 zip을 직접 내려받은 뒤 "zip 파일 선택"을 눌러 주세요: ' + MODEL_SRC;
  } finally { $('modelDl').disabled = false; }
};
$('koDl').onclick = async () => {
  $('koDl').disabled = true; const st = $('koStatus');
  try {
    stopTest(); await wake.unload();
    st.className = 'note'; st.textContent = '내려받는 중… (와이파이에서 몇 분 걸려요, 화면을 끄지 마세요)';
    await installKo((p) => { $('koBar').style.width = (p * 100).toFixed(0) + '%'; st.textContent = '내려받는 중… ' + (p * 100).toFixed(0) + '% (화면을 끄지 마세요)'; });
    st.textContent = '모델 불러오는 중… (처음엔 30초쯤 걸려요)';
    await wake.load();
    await refreshModelStatus(); refreshVocabNote();
    st.className = 'note ok'; st.textContent = '설치 완료! 이제 이 모델로 호출어를 들어요. 아래 "호출어 테스트"로 확인해 보세요.';
  } catch (e) {
    st.className = 'note bad'; st.textContent = '실패: ' + e.message;
  } finally { $('koDl').disabled = false; }
};
$('modelFileBtn').onclick = () => $('modelFile').click();
$('modelFile').onchange = async () => {
  const f = $('modelFile').files[0]; if (!f) return;
  try { await installModel(f); } catch (e) { $('modelStatus').className = 'note bad'; $('modelStatus').textContent = '실패: ' + e.message; }
  $('modelFile').value = '';
};
$('geminiTest').onclick = async () => {
  const note = $('geminiNote'); note.className = 'note'; note.textContent = '연결 중…';
  const keep = S; S = readSettings();
  try { await live.open('kid', { test: true }); note.className = 'note ok'; note.textContent = '연결 성공 ✓ (' + liveModel() + ')'; }
  catch (e) { note.className = 'note bad'; note.textContent = e.message; }
  finally { live.close(true); S = keep; }
};

// 톱니: 1.5초 길게 눌러야 열림 (아이가 실수로 열지 않도록)
let holdTimer = null;
$('gear').addEventListener('pointerdown', () => {
  $('gear').classList.add('hold');
  holdTimer = setTimeout(() => { $('gear').classList.remove('hold'); askPin(); }, 1500);
});
for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) $('gear').addEventListener(ev, () => { clearTimeout(holdTimer); $('gear').classList.remove('hold'); });
$('gear').addEventListener('contextmenu', (e) => e.preventDefault());

let pinFor = 'settings';
function askPin() {
  if (!S.pin) { openSettings(false); return; }
  audio.sink = null; wake.stop(); stopClap(); if (APP) APP.stopWake(); pinFor = 'settings';
  show('pin'); $('pinInput').value = ''; setTimeout(() => $('pinInput').focus(), 50);
}
$('pinOk').onclick = () => {
  if ($('pinInput').value !== S.pin) { toast('PIN이 달라요'); goIdle(); return; }
  if (pinFor === 'parent') startTalk('adult'); else openSettings(false);
};
$('pinCancel').onclick = goIdle;
$('endBtn').onclick = () => endTalk(true);

/* ------------------------------------------------------------------ 서비스 워커 */
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    // 30분마다 새 버전 확인
    setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
  }).catch((e) => console.warn('SW', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (current === 'start' && !audio.ctx) { if (hadController) location.reload(); else boot(); return; }
    // 사용 중이면 오른쪽 아래에 알림만 표시. 누르면 새 버전 적용 (다시 "시작하기" 필요)
    $('verLabel').textContent = `v${APP_VERSION} · 새 버전 있음, 눌러서 적용`;
    $('verLabel').classList.add('update');
  });
}
$('verLabel').textContent = 'v' + APP_VERSION;
$('verLabel').onclick = () => { if ($('verLabel').classList.contains('update')) location.reload(); };
// 예상하지 못한 오류는 화면 아래에 잠깐 보여 줌 (원인 찾기용)
window.addEventListener('error', (e) => { try { toast('오류: ' + (e.message || '알 수 없음')); } catch (x) {} });
window.addEventListener('unhandledrejection', (e) => { try { toast('오류: ' + ((e.reason && e.reason.message) || e.reason || '알 수 없음')); } catch (x) {} });
function applyLite() { document.body.classList.toggle('lite', !!S.lite); }
applyLite();
show('start');
boot();

/* 설정: 폰 찾기 이름 목록 (추가·수정·삭제·시험 울리기) */
function readPhones() {
  return [...document.querySelectorAll('#phoneList input')].map((i) => i.value.trim()).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i);
}
function renderPhones(list) {
  const box = $('phoneList'); if (!box) return;
  box.innerHTML = '';
  list.forEach((name) => addPhoneRow(name));
  if (!list.length) $('phoneNote').textContent = '아직 등록된 이름이 없어요. "이름 추가"를 눌러 주세요.';
}
function addPhoneRow(name) {
  const row = document.createElement('div'); row.className = 'row'; row.style.marginTop = '8px';
  const inp = document.createElement('input'); inp.placeholder = '이름 (아이 폰 앱에 넣은 것과 똑같이)'; inp.value = name || '';
  const test = document.createElement('button'); test.className = 'btn'; test.textContent = '울려 보기';
  const del = document.createElement('button'); del.className = 'btn'; del.textContent = '삭제';
  test.onclick = async () => {
    const v = inp.value.trim(); if (!v || !APP || !APP.phoneRing) return;
    test.disabled = true; $('phoneNote').textContent = v + ' 폰에 신호 보내는 중…';
    const r = await phones.ring(v, false);
    $('phoneNote').textContent = r.message || (r.ok ? '울리고 있어요' : '대답이 없어요'); test.disabled = false;
  };
  del.onclick = () => { row.remove(); $('phoneNote').textContent = '저장하고 닫기를 누르면 지워져요.'; };
  row.append(inp, test, del); $('phoneList').appendChild(row);
  return inp;
}
if ($('phoneAdd')) $('phoneAdd').onclick = () => { addPhoneRow('').focus(); $('phoneNote').textContent = ''; };

/* 설정: 기억한 메모 보기·삭제 */
function renderMemos() {
  const box = $('memoList'); if (!box) return;
  const list = memos.all(); box.innerHTML = '';
  $('memoNote').textContent = list.length ? '' : '아직 기억한 메모가 없어요. 대화 중에 "기억해 둬"라고 말해 보세요.';
  for (const m of list.slice().reverse()) {
    const row = document.createElement('div'); row.className = 'row'; row.style.marginTop = '8px';
    const t = document.createElement('div'); t.style.flex = '1'; t.textContent = m.text;
    const d = document.createElement('span'); d.className = 'note'; d.textContent = new Date(m.at).toLocaleDateString('ko-KR');
    const del = document.createElement('button'); del.className = 'btn'; del.textContent = '삭제';
    del.onclick = () => { memos.save(memos.all().filter((x) => x.id !== m.id)); renderMemos(); };
    row.append(t, d, del); box.appendChild(row);
  }
}
if ($('memoClear')) $('memoClear').onclick = () => { if (memos.all().length && confirm('기억한 메모를 모두 지울까요?')) { memos.save([]); renderMemos(); } };

/* 설정: 알람 목록·추가·삭제 */
function renderAlarms() {
  const box = $('alarmList'); if (!box) return;
  const l = timers.alarms(); box.innerHTML = '';
  $('alarmNote').textContent = l.length ? '' : '맞춘 알람이 없어요. 부모 모드에서 "평일 오후 3시 반에 학원 갈 시간 알람 맞춰 줘"처럼 말하거나 아래에서 추가하세요.';
  for (const a of l) {
    const row = document.createElement('div'); row.className = 'row'; row.style.marginTop = '8px';
    const t = document.createElement('div'); t.style.flex = '1'; t.textContent = timers.describe(a) + (a.on ? '' : ' · 꺼짐');
    const del = document.createElement('button'); del.className = 'btn'; del.textContent = '삭제';
    del.onclick = () => { timers.saveAlarms(timers.alarms().filter((x) => x.id !== a.id)); renderAlarms(); };
    row.append(t, del); box.appendChild(row);
  }
}
if ($('alarmAdd')) $('alarmAdd').onclick = () => {
  const a = timers.addAlarm($('alarmTime').value, $('alarmLabel').value, $('alarmRepeat').value, $('alarmWho').value, $('alarmWho').value.trim() ? $('alarmBefore').value : 0);
  if (!a) { $('alarmNote').textContent = '시각을 골라 주세요'; return; }
  $('alarmLabel').value = ''; $('alarmWho').value = ''; renderAlarms();
};
timers.render();

/* 설정: 카카오톡 연결 */
function renderKakao() {
  const el = $('kakaoNote'); if (!el) return;
  const st = kakao.st();
  el.textContent = !kakao.on() ? '꺼져 있어요.' : '마지막 확인 ' + (st.last ? new Date(st.last).toLocaleTimeString('ko-KR') : '-') + ' · 받은 것 ' + (st.got || 0) + '개 · 카톡 소식 ' + (st.linked ? '연결됨' : '카카오 로그인 전') + (st.err ? ' · ' + st.err : '');
}

/* 설정: 아이 귀가·외출 알림 */
function renderPresence() {
  const el = $('presenceNote'); if (!el) return;
  const st = presence.st(), kids = presence.kids();
  if (!APP) { el.textContent = '태블릿 앱(APK)에서만 동작해요.'; return; }
  if (!kids.length) { el.textContent = '아이 이름과 폰 IP 주소를 적어 주세요.'; return; }
  const lines = [(S.presenceOn ? '켜짐' : '꺼짐') + ' · 마지막 확인 ' + (st.lastAt ? new Date(st.lastAt).toLocaleTimeString('ko-KR') : '-') + (st.paused ? ' · 잠시 멈춤: ' + st.paused : '') + (kakao.on() ? '' : ' · 카카오톡 연결이 비어 있어 알림을 못 보내요')];
  for (const k of kids) {
    const c = (st.kids || {})[k.name] || {}, now = st.lastResult && st.lastResult.hosts ? st.lastResult.hosts[k.ip] : undefined;
    lines.push(k.name + ' (' + k.ip + '): ' + (now === undefined ? '-' : now ? '지금 보임' : '지금 안 보임') + ' · ' + (c.state === 'home' ? '집에 있음' : c.state === 'away' ? '밖에 있음' : '판단 중') + (c.seen ? ' · 마지막으로 보인 시각 ' + presence.hm(c.seen) : ''));
  }
  el.textContent = lines.join('\n');
}
if ($('presenceTest')) $('presenceTest').onclick = async () => {
  S = readSettings(); store.set(S);
  $('presenceNote').textContent = '확인하는 중… (최대 20초)';
  await presence.tick(true);
};

/* 설정: 원격 알람 연결 */
function renderRemote() {
  const st = remote.st(), el = $('remoteNote'); if (!el) return;
  $('remotePub').textContent = st.pub || '';
  $('remoteOn').textContent = st.pub ? '열쇠 새로 만들기' : '원격 알람 켜기';
  el.textContent = !st.pub ? '꺼져 있어요.' : '켜짐 · 마지막 확인 ' + (st.last ? new Date(st.last).toLocaleTimeString('ko-KR') : '-') + ' · 받은 것 ' + (st.got || 0) + '개' + (st.err ? ' · ' + st.err : '');
}
if ($('remoteOn')) $('remoteOn').onclick = async () => {
  if (remote.st().pub && !confirm('새 열쇠를 만들면 예전 열쇠로 보낸 알람은 못 받아요. 새로 만들까요?')) return;
  await remote.makeKey(); renderRemote(); remote.poll();
};
if ($('remoteCopy')) $('remoteCopy').onclick = async () => {
  const t = '우리집 AI 원격 알람 공개 열쇠: ' + (remote.st().pub || '');
  try { await navigator.clipboard.writeText(t); toast('복사했어요. 채팅에 붙여 넣어 주세요'); } catch (e) { toast('복사하지 못했어요. 글자를 길게 눌러 복사해 주세요'); }
};

/* 아이 잠금 (앱 전용): 딱지 화면을 고정해서 홈 버튼·다른 앱으로 못 나가게. 설정(부모 PIN) 안에서만 풀 수 있음 */
function lockOn() { try { return APP && APP.lockState && APP.lockState() > 0; } catch (e) { return false; } }
function applyLock() {
  if (!APP || !APP.lockStart) return;
  if (S.kidLock && !lockOn()) APP.lockStart();
  if (!S.kidLock && lockOn()) APP.lockStop();
}
function kiosk() { try { return APP && APP.kioskInfo ? JSON.parse(APP.kioskInfo()) : null; } catch (e) { return null; } }
function lockNote() {
  const el = $('kidLockNote'); if (!el) return;
  const k = kiosk();
  if ($('kioskOff')) $('kioskOff').style.display = k && k.owner ? '' : 'none';
  el.textContent = !APP || !APP.lockStart ? '태블릿 앱을 최신으로 업데이트하면 쓸 수 있어요.'
    : (lockOn() ? '지금 잠겨 있어요.' : '지금 풀려 있어요.')
      + (k && k.owner ? ' 기기 관리자로 설정돼 있어서 잠겨 있는 동안 전원 메뉴(끄기·다시 시작)도 숨겨지고, 재부팅해도 딱지가 다시 떠요.'
        : (k ? ' 아직 기기 관리자가 아니라 전원 버튼으로 끄는 건 못 막아요 (PC 연결 설정 필요).' : ''))
      + (S.pin ? '' : ' 부모 PIN 이 없으면 아이도 설정을 열어 잠금을 풀 수 있어요. 아래에서 PIN 을 꼭 정해 주세요.');
}
if ($('lockNow')) $('lockNow').onclick = () => { if (APP && APP.lockStop) { APP.lockStop(); $('s_kidLock').checked = false; S.kidLock = false; store.set(S); setTimeout(lockNote, 500); toast('잠금을 풀었어요. 다시 잠그려면 체크하고 저장하세요'); } };
if ($('kioskOff')) $('kioskOff').onclick = () => {
  if (!APP || !APP.kioskRelease) return;
  if (!confirm('기기 관리자를 완전히 해제할까요? 잠금이 풀리고, 다시 전원 메뉴를 막으려면 PC 에 연결해 명령을 다시 넣어야 해요.')) return;
  const ok = APP.kioskRelease();
  $('s_kidLock').checked = false; S.kidLock = false; store.set(S); setTimeout(lockNote, 500);
  toast(ok ? '기기 관리자를 해제했어요' : '해제하지 못했어요');
};
// 앱을 다시 켰을 때도 잠금 유지
setTimeout(applyLock, 3000);

// 앱이 알려 주는 마이크 상태: 문제가 있으면 대기 화면 구석에 표시
window.onAppMic = (st) => { if (current === 'idle' && !/^정상|꺼짐/.test(st)) corner('warn', st); else if (current === 'idle' && /^정상/.test(st) && app.ready) corner('ok', '호출어 기다리는 중 · 태블릿 안에서만 처리'); };

// 테스트 중: 말할 때 가장 큰 소리를 보여 줌 (0.03 이상이면 충분)
function testPeak() {
  clearInterval(testPeak.t); if (!APP || !APP.peakLevel) return; APP.peakLevel();
  testPeak.t = setInterval(() => { if (!testing) { clearInterval(testPeak.t); return; } const p = APP.peakLevel(); const el = $('testPeak'); if (el && p > 0.004) el.textContent = '말소리 크기 ' + p.toFixed(3) + (p < 0.02 ? ' · 너무 작아요 (마이크 종류를 바꿔 보세요)' : p < 0.04 ? ' · 조금 작아요' : ' · 좋아요'); }, 1500);
}
if ($('s_micSource')) $('s_micSource').onchange = () => { S.micSource = $('s_micSource').value; if (testing) { appMic(); } };
if ($('s_micGain')) $('s_micGain').onchange = () => { S.micGain = $('s_micGain').value; appMic(); };

// 손뼉 두 번 (앱이 들음)
window.onAppClap = () => {
  if (testing) { $('testHear').textContent = '✓ 손뼉 두 번 인식!'; chime(true); return; }
  if (current !== 'idle' || talk.active) return;
  wakeLog.add('손뼉 두 번'); startTalk('kid');
};

if ($('saveWakeAudio')) $('saveWakeAudio').onclick = () => {
  if (!APP || !APP.saveLastAudio) return;
  const n = APP.saveLastAudio();
  $('saveWakeNote').textContent = n ? '다운로드 폴더에 ' + n + ' 로 저장했어요. 이 파일을 채팅에 보내 주세요.' : '저장하지 못했어요. 테스트 시작을 누르고 말한 뒤 눌러 주세요.';
};

// 스스로 업데이트: 켜질 때와 6시간마다 대기 화면에서 확인 (새 버전이면 설치 화면이 뜸, "업데이트"만 누르면 됨)
window.onAppUpdate = (m) => { toast(m, 6000); const el = $('updNote'); if (el) el.textContent = m; };
function autoUpdate() { if (APP && APP.checkUpdate && current === 'idle' && !talk.active) APP.checkUpdate(false); }
setTimeout(autoUpdate, 60000); setInterval(autoUpdate, 6 * 3600 * 1000);
if ($('updBtn')) $('updBtn').onclick = () => { if (APP && APP.checkUpdate) { $('updNote').textContent = '확인 중…'; APP.checkUpdate(true); } };
