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
const PRE = 16000 * 0.5;          // 말 시작 전 0.5초도 함께 넣음
const HANG = 16000 * 1.5;         // 소리가 작아진 뒤 1.5초는 계속 듣기
let pre = [], preLen = 0, active = false, quiet = 0, floor = 0.003, lastText = '';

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

function feed(pcm) {
  const t0 = performance.now();
  stream.acceptWaveform(16000, pcm);
  while (rec.isReady(stream)) rec.decode(stream);
  st.fed += pcm.length; st.ms += performance.now() - t0;
  const text = (rec.getResult(stream).text || '').trim();
  const end = rec.isEndpoint(stream);
  if (text && (text !== lastText || end)) { post({ type: 'text', text, final: end }); st.texts++; st.last = text; }
  lastText = text;
  if (end) { rec.reset(stream); lastText = ''; }
}

function finish() {
  // 말이 끝났을 때: 남은 소리를 마저 처리하고 새로 시작
  if (lastText) post({ type: 'text', text: lastText, final: true });
  rec.reset(stream); lastText = '';
}

function onAudio(pcm) {
  if (!rec) return;
  let s = 0; for (let i = 0; i < pcm.length; i++) s += pcm[i] * pcm[i];
  const rms = Math.sqrt(s / pcm.length);
  // 배경 소음 수준을 천천히 따라감
  floor = rms < floor ? floor * 0.9 + rms * 0.1 : floor * 0.998 + rms * 0.002;
  if (rms > st.peak) st.peak = rms;
  const loud = rms > Math.max(0.004, floor * 2.2);
  if (!active) {
    pre.push(pcm); preLen += pcm.length;
    while (preLen - pre[0].length >= PRE) preLen -= pre.shift().length;
    if (loud) {
      active = true; quiet = 0;
      const all = new Float32Array(preLen); let o = 0; for (const b of pre) { all.set(b, o); o += b.length; }
      pre = []; preLen = 0; feed(all);
    }
    return;
  }
  quiet = loud ? 0 : quiet + pcm.length;
  feed(pcm);
  if (quiet >= HANG) { finish(); active = false; quiet = 0; }
}

function pump() {
  if (busy) return; busy = true;
  try {
    while (queue.length) onAudio(queue.shift());
  } catch (e) { post({ type: 'error', msg: (e && e.message) || String(e) }); }
  busy = false;
}

onmessage = (e) => {
  const m = e.data;
  if (m.cmd === 'init') init(m);
  else if (m.cmd === 'audio') {
    st.recv += m.pcm.length;
    const now = Date.now();
    if (now - lastStats > 1000) { lastStats = now; post({ type: 'stats', recv: st.recv, fed: st.fed, ms: st.ms, drop: st.drop, peak: st.peak, floor, active, texts: st.texts, last: st.last }); st.peak = 0; }
    if (m.t && now - m.t > 3000) { st.drop += m.pcm.length; if (now - lastSlow > 10000) { lastSlow = now; post({ type: 'slow' }); } return; } /* 처리가 밀려 오래된 소리는 버림 */ queue.push(m.pcm); pump(); }
  else if (m.cmd === 'ping') post({ type: 'done' });
  else if (m.cmd === 'reset') { queue.length = 0; pre = []; preLen = 0; active = false; quiet = 0; if (rec && stream) { rec.reset(stream); lastText = ''; } }
};
