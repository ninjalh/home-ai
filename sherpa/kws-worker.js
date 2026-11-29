/* 호출어용 한국어 음성 인식 워커 (sherpa-onnx, 태블릿 안에서만 동작 · 네트워크 전송 없음)
 * 받는 메시지: {cmd:'init', cache, files:{encoder,decoder,joiner,tokens}}  {cmd:'audio', pcm:Float32Array(16kHz)}  {cmd:'reset'}
 * 보내는 메시지: {type:'ready'} {type:'error', msg} {type:'text', text, final} {type:'progress', msg}
 */
importScripts('pathshim.js', 'sherpa-onnx-wasm-nodejs.js', 'sherpa-onnx-asr.js');

let M = null, rec = null, stream = null, busy = false, lastSlow = 0;
// 진단용 통계 (설정 화면에 표시)
const st = { recv: 0, fed: 0, ms: 0, drop: 0, peak: 0, texts: 0, last: '' }; let lastStats = 0;
const queue = [];

// 소리 크기 문: 조용할 때는 인식을 쉬어서 태블릿 부담을 줄임
// 느린 태블릿을 위해: 말이 시작된 뒤 앞부분(MAXSEG)만 받아 적고, 그 뒤는 말이 끝날 때까지 쉼.
// 호출어는 보통 말의 맨 앞에 오므로 이렇게 해도 호출어는 들을 수 있음.
const PRE = 16000 * 0.3;          // 말 시작 전 0.3초도 함께 넣음
const HANG = 16000 * 0.6;         // 소리가 작아진 뒤 0.6초가 지나면 말이 끝난 것으로 봄
const MAXSEG = 16000 * 2.2;       // 한 번에 받아 적는 최대 길이
const STALE = 1200;               // 이보다 오래 밀린 소리는 새 말의 시작으로 쓰지 않음 (ms)
let pre = [], preLen = 0, state = 'idle', quiet = 0, segLen = 0, floor = 0.003, lastText = '';

function post(o) { postMessage(o); }

async function init(msg) {
  try {
    if (!M) { M = {}; await Module(M); }
    const c = await caches.open(msg.cache);
    const names = { encoder: './encoder.onnx', decoder: './decoder.onnx', joiner: './joiner.onnx', tokens: './tokens.txt' };
    for (const k of Object.keys(names)) {
      const r = await c.match(msg.files[k]);
      if (!r) throw new Error('모델 파일이 없어요 (' + k + '). 설정에서 모델을 다시 받아 주세요.');
      M.FS.writeFile(names[k], new Uint8Array(await r.arrayBuffer()));
    }
    post({ type: 'progress', msg: '모델 준비 중…' });
    rec = createOnlineRecognizer(M, {
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        transducer: { encoder: names.encoder, decoder: names.decoder, joiner: names.joiner },
        paraformer: { encoder: '', decoder: '' }, zipformer2Ctc: { model: '' }, nemoCtc: { model: '' }, toneCtc: { model: '' },
        tokens: names.tokens, numThreads: 1, provider: 'cpu', debug: 0, modelType: '', modelingUnit: '', bpeVocab: '',
      },
      decodingMethod: 'greedy_search', maxActivePaths: 4,
      enableEndpoint: 1, rule1MinTrailingSilence: 1.2, rule2MinTrailingSilence: 0.6, rule3MinUtteranceLength: 8,
      hotwordsFile: '', hotwordsScore: 1.5, ctcFstDecoderConfig: { graph: '', maxActive: 3000 }, ruleFsts: '', ruleFars: '',
    });
    // 큰 파일은 메모리에 올라갔으니 FS 에서 지움
    for (const k of Object.keys(names)) { try { M.FS.unlink(names[k]); } catch (e) {} }
    stream = rec.createStream();
    post({ type: 'ready' });
  } catch (e) {
    post({ type: 'error', msg: (e && e.message) || String(e) });
  }
}

// 태블릿 마이크 소리가 작으면 모델이 아무것도 받아 적지 않으므로, 말소리 크기를 보통 수준(약 0.08)으로 키움
let speech = 0.02;
function gainOf() { return Math.max(1, Math.min(40, 0.08 / speech)); }
function feed(pcm) {
  const t0 = performance.now();
  const g = gainOf();
  if (g > 1.05) { const o = new Float32Array(pcm.length); for (let i = 0; i < pcm.length; i++) { const v = pcm[i] * g; o[i] = v > 1 ? 1 : v < -1 ? -1 : v; } pcm = o; }
  stream.acceptWaveform(16000, pcm);
  while (rec.isReady(stream)) rec.decode(stream);
  st.fed += pcm.length; st.ms += performance.now() - t0;
  const text = (rec.getResult(stream).text || '').trim();
  if (text && text !== lastText) { post({ type: 'text', text, final: false }); st.texts++; st.last = text; }
  lastText = text;
}

function finish() {
  // 말이 끝났거나 앞부분을 다 받아 적었을 때: 끝소리를 마저 처리하고 새로 시작
  feed(new Float32Array(4800));
  if (lastText) post({ type: 'text', text: lastText, final: true });
  rec.reset(stream); lastText = '';
}

function level(pcm) {
  let s = 0; for (let i = 0; i < pcm.length; i++) s += pcm[i] * pcm[i];
  const rms = Math.sqrt(s / pcm.length);
  if (rms > st.peak) st.peak = rms;
  // 배경 소음 수준을 천천히 따라감
  floor = rms < floor ? floor * 0.9 + rms * 0.1 : floor * 0.998 + rms * 0.002;
  const loud = rms > Math.max(0.002, floor * 2.2);
  if (loud) speech = speech * 0.9 + rms * 0.1; // 최근 말소리 크기
  return loud;
}

function onAudio(pcm, age) {
  if (!rec) return;
  const loud = level(pcm);
  if (state === 'idle') {
    pre.push(pcm); preLen += pcm.length;
    while (preLen - pre[0].length >= PRE) preLen -= pre.shift().length;
    if (loud && age < STALE) {
      state = 'seg'; quiet = 0;
      const all = new Float32Array(preLen); let o = 0; for (const b of pre) { all.set(b, o); o += b.length; }
      pre = []; preLen = 0; segLen = all.length; feed(all);
    } else if (loud) st.drop += pcm.length;
    return;
  }
  quiet = loud ? 0 : quiet + pcm.length;
  if (state === 'seg') {
    feed(pcm); segLen += pcm.length;
    if (quiet >= HANG) { finish(); state = 'idle'; }
    else if (segLen >= MAXSEG) { finish(); state = 'wait'; }
    else if (age > 3000 && Date.now() - lastSlow > 10000) { lastSlow = Date.now(); post({ type: 'slow' }); }
    return;
  }
  // 'wait': 긴 말의 나머지는 받아 적지 않고 말이 끝나기를 기다림
  st.drop += pcm.length;
  if (quiet >= HANG) state = 'idle';
}

function pump() {
  if (busy) return; busy = true;
  try {
    while (queue.length) { const m = queue.shift(); onAudio(m.pcm, m.t ? Date.now() - m.t : 0); }
  } catch (e) { post({ type: 'error', msg: (e && e.message) || String(e) }); }
  busy = false;
}

onmessage = (e) => {
  const m = e.data;
  if (m.cmd === 'init') init(m);
  else if (m.cmd === 'audio') {
    st.recv += m.pcm.length;
    const now = Date.now();
    if (now - lastStats > 1000) { lastStats = now; post({ type: 'stats', gain: gainOf(), recv: st.recv, fed: st.fed, ms: st.ms, drop: st.drop, peak: st.peak, floor, active: state !== 'idle', texts: st.texts, last: st.last }); st.peak = 0; }
    queue.push(m); pump();
  }
  else if (m.cmd === 'ping') post({ type: 'done' });
  else if (m.cmd === 'reset') { queue.length = 0; pre = []; preLen = 0; state = 'idle'; quiet = 0; if (rec && stream) { rec.reset(stream); lastText = ''; } }
};
