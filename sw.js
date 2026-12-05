/* 우리집 AI 서비스 워커: 앱 파일 캐시 + 호출어 모델 제공 */
const APP_CACHE = 'voice-ai-app-v46';
const MODEL_CACHE = 'voice-ai-model';
const SHELL = ['./', 'index.html', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png',
  'sherpa/kws-worker.js', 'sherpa/pathshim.js', 'sherpa/sherpa-onnx-asr.js', 'sherpa/sherpa-onnx-wasm-nodejs.js', 'sherpa/sherpa-onnx-wasm-nodejs.wasm'];
const VOSK = 'https://cdn.jsdelivr.net/npm/vosk-browser@0.0.8/dist/vosk.js';

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(APP_CACHE);
    // 브라우저 캐시를 건너뛰고 항상 최신 파일을 받음
    await c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })));
    try { await c.add(new Request(VOSK, { mode: 'cors' })); } catch (err) {}
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('voice-ai-app-') && k !== APP_CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 정확한 한국어 모델 원본: 설치할 때 한 번만 받음 (앱 캐시에 중복 저장하지 않음)
  if (url.origin === location.origin && url.pathname.includes('/ko-model/')) return;

  // 호출어 모델: 태블릿에 저장된 파일만 제공
  if (url.origin === location.origin && url.pathname.includes('/model/')) {
    e.respondWith((async () => {
      const c = await caches.open(MODEL_CACHE);
      return (await c.match(url.href)) || new Response('model not installed', { status: 404 });
    })());
    return;
  }
  // Vosk 라이브러리와 글꼴: 한 번 받으면 캐시 사용 (인터넷이 끊겨도 표시)
  if (url.href === VOSK || url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith((async () => {
      const c = await caches.open(APP_CACHE);
      const hit = await c.match(req.url);
      if (hit) return hit;
      const r = await fetch(req); if (r.ok || r.type === 'opaque') c.put(req.url, r.clone()); return r;
    })());
    return;
  }
  // 앱 파일: 네트워크 우선(업데이트 반영), 실패하면 캐시
  if (url.origin === location.origin) {
    e.respondWith((async () => {
      const c = await caches.open(APP_CACHE);
      try {
        const r = await fetch(req, { cache: 'no-cache' }); // GitHub Pages 의 10분 캐시 무시
        if (r.ok) c.put(req, r.clone());
        return r;
      } catch (err) {
        return (await c.match(req, { ignoreSearch: true })) || (await c.match('index.html'));
      }
    })());
  }
});
