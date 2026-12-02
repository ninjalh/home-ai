/* 우리집 AI — 카카오톡 연결 서버 (Cloudflare Worker, 무료 요금제)
 *
 *  ① 카카오톡 채널 챗봇 → 이 Worker → 태블릿(딱지)
 *     "은호한테 9시 40분 학원 알람" 같은 말을 알아듣고 태블릿이 1분 안에 가져가게 보관해요.
 *  ② 태블릿(딱지) → 이 Worker → 호님 카카오톡 '나와의 채팅'
 *     알람을 알렸는지, 아이가 뭐라고 대답했는지 보내 줘요. (카카오 '나에게 보내기', 무료)
 *
 *  돈이 드는 카카오 기능(챗봇이 먼저 말 거는 Event API, 알림톡)은 쓰지 않아요.
 *  Cloudflare 무료 요금제는 한도를 넘으면 요청이 막힐 뿐 청구되지 않아요.
 *
 * Cloudflare 대시보드 > Worker > 설정 에서 넣을 것
 *   KV 바인딩   HOME           (KV 네임스페이스 하나 만들어 연결)
 *   암호        APP_TOKEN      태블릿과 이 Worker만 아는 비밀번호 (아무 긴 글자)
 *   암호        SKILL_KEY      챗봇 스킬 주소 끝에 붙는 비밀 글자 (아무 긴 영문·숫자)
 *   암호        PAIR_CODE      챗봇에서 "등록 <이 값>"을 보내야 그 카톡 사용자만 명령 가능 (예: 숫자 6자리)
 *   변수        KIDS           아이 이름, 쉼표로 (예: 은호,윤호)
 *   변수        KAKAO_REST_KEY 카카오 디벨로퍼스 앱의 REST API 키
 *   암호        KAKAO_SECRET   카카오 앱의 클라이언트 시크릿 (보안 메뉴에서 켜져 있을 때만)
 *   크론 트리거  0 3 * * 1      (매주 월요일, 카카오 로그인이 두 달 뒤 풀리지 않게 갱신)
 */

const KST = 9 * 3600 * 1000;
const enc = new TextEncoder();

/* ------------------------------------------------------------------ 공통 */
function safeEqual(a, b) {
  a = String(a || ''); b = String(b || '');
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0 && a.length > 0;
}
async function hmacHex(key, s) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function kvGet(env, key, def) {
  try { const v = await env.HOME.get(key, 'json'); return v == null ? def : v; } catch (e) { return def; }
}
const kvPut = (env, key, val) => env.HOME.put(key, JSON.stringify(val));
const pad = (n) => String(n).padStart(2, '0');
const kstNow = () => new Date(Date.now() + KST); // UTC 함수로 읽으면 한국 시각
const ymdOf = (d) => d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
const hasBatchim = (w) => { const c = String(w || '').charCodeAt(String(w || '').length - 1) - 0xAC00; return c >= 0 && c <= 11171 && c % 28 > 0; };
const josa = (w, a, b) => w + (hasBatchim(w) ? a : b);

/* ------------------------------------------------------------------ 말 알아듣기
 * 정해진 규칙으로만 풀어요 (AI 호출 없음, 5초 안에 답해야 하는 챗봇 규칙도 지킴). 못 알아들으면 예시를 보여 줘요. */
const NUM_KO = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10, 열한: 11, 열두: 12 };
const DAY_CH = '일월화수목금토';

export function parse(text, kids, now = kstNow()) {
  let t = ' ' + String(text || '').replace(/\s+/g, ' ').trim() + ' ';
  const raw = t.trim();
  if (!raw) return { kind: 'help' };
  if (/^(도움말|사용법|도움|help|\?|메뉴|시작)$/i.test(raw)) return { kind: 'help' };
  if (/^(상태|연결\s*상태|태블릿\s*상태)$/.test(raw)) return { kind: 'status' };

  // 누구에게
  const whoList = [];
  for (const k of kids) if (k && t.includes(k)) whoList.push(k);
  if (!whoList.length) {
    const m = /([가-힣]{2,4}?)(?:이)?(?:한테|에게|께)\s/.exec(t);
    if (m && !/^(애들|아이들|아이|애|우리|다들|모두|딱지)$/.test(m[1])) whoList.push(m[1]);
  }
  const who = whoList.join('·');
  for (const k of whoList) t = t.split(k).join(' ');
  t = t.replace(/(?:^|\s)(?:이)?(?:한테|에게|께|랑|하고|이랑|와|과)(?=\s)/g, ' ').replace(/\s(애들|아이들)(한테|에게)?\s/g, ' ');

  // 목록
  if (/(알람|알림)/.test(t) && /(목록|뭐\s*있|뭐뭐|보여|확인|리스트|있어\?|몇\s*개)/.test(t) && !/\d|시\s/.test(t)) return { kind: 'list' };

  const cancel = /(취소|지워|지우|삭제|없애|빼\s*줘|꺼\s*줘|끄기|끄자|끌래)/.test(t);

  // 반복
  let repeat = 'once';
  if (/매일|날마다|매일매일/.test(t)) repeat = 'everyday';
  else if (/평일|주중/.test(t)) repeat = 'weekdays';
  else if (/주말/.test(t)) repeat = 'weekend';
  else {
    const m = /(?:매주\s*)?([월화수목금토일](?:\s*[,·]?\s*[월화수목금토일]){0,6})\s*(?:요일)?\s*(?:마다|에는|엔|만)?(?=\s)/.exec(t);
    if (m && (/마다|매주/.test(m[0]) || m[1].replace(/[\s,·]/g, '').length > 1)) repeat = [...new Set(m[1].replace(/[\s,·]/g, ''))].join('');
  }
  t = t.replace(/매주|매일매일|매일|날마다|평일|주중|주말/g, ' ').replace(/([월화수목금토일](?:\s*[,·]?\s*[월화수목금토일]){0,6})\s*(요일)?\s*(마다|에는|엔|만)?(?=\s)/g, (s, d) => (repeat !== 'once' && repeat.includes(d[0]) ? ' ' : s));

  // 미리 부르기 ("10분 전에")
  let before = null;
  if (/(안\s*불러|부르지\s*(말고|마|않))/.test(t)) { before = 0; t = t.replace(/(\d{1,2}\s*분\s*전에?\s*)?(미리\s*)?(안\s*불러\S*|부르지\s*(말고|마\S*|않\S*))/g, ' '); }
  t = t.replace(/(\d{1,2})\s*분\s*(?:전|먼저)(?:에)?(?:\s*미리)?(?:\s*(?:불러|알려)\s*(?:줘|주세요)?)?/, (s, n) => { before = Math.min(60, +n); return ' '; });
  t = t.replace(/미리/g, ' ');

  // 날짜
  let date = null, dayWord = '';
  const dm = /(오늘|내일|낼|모레|글피)/.exec(t);
  if (dm) {
    const add = { 오늘: 0, 내일: 1, 낼: 1, 모레: 2, 글피: 3 }[dm[1]];
    const d = new Date(now.getTime()); d.setUTCDate(d.getUTCDate() + add); date = ymdOf(d); dayWord = dm[1];
    t = t.replace(dm[0], ' ');
  }
  const md = /(?:(\d{1,2})\s*월\s*)?(\d{1,2})\s*일(?=[\s에])/.exec(t);
  if (!date && md) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), md[1] ? +md[1] - 1 : now.getUTCMonth(), +md[2]));
    if (ymdOf(d) < ymdOf(now)) md[1] ? d.setUTCFullYear(d.getUTCFullYear() + 1) : d.setUTCMonth(d.getUTCMonth() + 1);
    date = ymdOf(d); t = t.replace(md[0], ' ');
  }

  // 시각
  let h = null, mi = 0, ampm = '', relative = false;
  const ap = /(오전|아침|새벽|오후|저녁|밤|낮)\s*(?=\d|(?:열한|열두|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*시)/.exec(t);
  if (ap) { ampm = /오전|아침|새벽/.test(ap[1]) ? 'am' : 'pm'; if (ap[1] === '낮') ampm = 'noon'; t = t.replace(ap[0], ' '); }
  let m;
  if ((m = /(\d{1,2})\s*:\s*(\d{2})/.exec(t))) { h = +m[1]; mi = +m[2]; t = t.replace(m[0], ' '); }
  else if ((m = /(\d{1,2}|열한|열두|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*시(?:\s*(반)|\s*(\d{1,2})\s*분)?/.exec(t))) {
    h = /\d/.test(m[1]) ? +m[1] : NUM_KO[m[1]]; mi = m[2] ? 30 : m[3] ? +m[3] : 0; t = t.replace(m[0], ' ');
  } else if ((m = /(?:(\d{1,2})\s*시간\s*)?(?:(\d{1,3})\s*분\s*)?(?:있다가|뒤|후|지나서)/.exec(t)) && (m[1] || m[2])) {
    const d = new Date(now.getTime() + ((+m[1] || 0) * 60 + (+m[2] || 0)) * 60000);
    h = d.getUTCHours(); mi = d.getUTCMinutes(); date = ymdOf(d); relative = true; t = t.replace(m[0], ' ');
  }
  if (h != null && (h > 24 || mi > 59)) return { kind: 'error', message: '시각을 알아듣지 못했어요. "오후 3시 20분"처럼 보내 주세요.' };
  let guessed = false;
  if (h != null && !relative) {
    if (h === 24) h = 0;
    if (ampm === 'pm' && h < 12) h += 12;
    else if (ampm === 'am' && h === 12) h = 0;
    else if (ampm === 'noon' && h < 6) h += 12;
    else if (!ampm && h >= 1 && h <= 11) {
      guessed = true;
      if (repeat === 'once' && !date) {
        // 오전·오후를 안 쓰면 지금부터 가장 먼저 오는 시각
        const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
        if (h * 60 + mi <= nowMin) h += 12;
        if (h * 60 + mi <= nowMin) h -= 12; // 둘 다 지났으면 내일 오전
      } else if (h <= 7) h += 12; // 반복·날짜 지정: 1~7시는 오후로
    }
  }
  const time = h == null ? '' : pad(h) + ':' + pad(mi);
  if (time && repeat === 'once' && !date) {
    const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes(), d = new Date(now.getTime());
    if (h * 60 + mi <= nowMin) d.setUTCDate(d.getUTCDate() + 1);
    date = ymdOf(d);
  }

  // 남은 말 = 무엇 (학원, 숙제 …)
  const label = t
    .replace(/["“”'‘’]/g, ' ')
    .replace(/(알람|알림|타이머)\s*(을|를)?/g, ' ')
    .replace(/(취소|지워|지우|삭제|없애|빼|꺼|끄기|끄자|끌래)\S*/g, ' ')
    .replace(/(맞춰|맞쳐|맞추|설정|등록|예약|부탁|해\s*줘|해\s*주세요|해줘|해주세요|해\s*놔|해놔|줘|주세요|줄래|좀|돼|되나|할\s*수\s*있어\??)/g, ' ')
    .replace(/(전부|모두|다)\s/g, ' ')
    .replace(/(?:^|\s)(에|에는|엔|까지|때)(?=\s)/g, ' ')
    .replace(/\s(갈|가는|가야\s*할|할)\s*(시간)?(?=\s)/g, ' ')
    .replace(/[.,!?~]+/g, ' ')
    .replace(/\s+/g, ' ').trim();

  if (cancel) {
    const all = /(전부|모두|다\s*(취소|지워|삭제|꺼))/.test(raw);
    if (!all && !who && !time && !label) return { kind: 'error', message: '어떤 알람을 지울지 알려 주세요. 예: "은호 학원 알람 취소", "알람 전부 취소"' };
    return { kind: 'send', cmd: { type: 'cancel', who, label: all ? '' : label, time: all ? '' : time, all }, summary: all ? '알람 전부 취소' : [who, time && fmtTime(time), label, '알람 취소'].filter(Boolean).join(' ') };
  }

  // 전할 말 (따옴표가 있거나, 시각 없이 "전해/말해/알려/물어봐" 가 있을 때)
  const sayVerb = /(전해|전달|말해|알려|얘기해|이야기해|물어)/.test(raw);
  if ((/["“][^"”]+["”]/.test(raw) && (sayVerb || !time)) || (!time && sayVerb)) {
    let say = (/["“]([^"”]+)["”]/.exec(raw) || [])[1];
    if (!say) {
      say = raw;
      for (const k of whoList) say = say.split(k).join(' ');
      say = say.replace(/^\s*(?:이)?(?:한테|에게|께|랑|하고)\s*/, '')
        .replace(/(?:이?라고|고)?\s*(?:좀\s*)?(전해|전달해|말해|알려|얘기해|이야기해)\s*(줘|주세요|줄래|줄래요|줘요)?[.!~]*\s*$/, '')
        .replace(/^(애들|아이들)(한테|에게)?\s*/, '').trim();
    }
    if (!say) return { kind: 'error', message: '전할 말을 알려 주세요. 예: "은호한테 간식은 식탁 위에 있다고 전해 줘"' };
    return { kind: 'send', cmd: { type: 'say', text: say.slice(0, 300), who }, summary: (who ? josa(who, '이', '') + '에게' : '아이들에게') + ' "' + say.slice(0, 60) + '" 전하기' };
  }

  if (!time) return { kind: 'help', unknown: true };
  const cmd = { type: 'alarm', time, who, label: label || '알람', repeat };
  if (before != null) cmd.before = before;
  if (repeat === 'once' && date) cmd.date = date;
  const today = ymdOf(now), tomorrow = ymdOf(new Date(now.getTime() + 86400000));
  const when = repeat !== 'once' ? repText(repeat) + ' ' : date === today ? '오늘 ' : date === tomorrow ? '내일 ' : date ? +date.slice(5, 7) + '월 ' + +date.slice(8) + '일 ' : '';
  const pre = who ? (before === 0 ? ', 미리 부르지 않음' : ', ' + (before || 10) + '분 전에 ' + josa(who, '이', '') + ' 먼저 부름') : '';
  return { kind: 'send', cmd, guessed, summary: when + fmtTime(time) + ' ' + (who ? who + ' ' : '') + (label || '알람') + pre };
}
function fmtTime(hm) {
  const [h, m] = hm.split(':').map(Number);
  return (h < 12 ? '오전 ' : '오후 ') + ((h % 12) || 12) + '시' + (m ? ' ' + m + '분' : '');
}
function repText(r) {
  return { everyday: '매일', weekdays: '평일', weekend: '주말' }[r] || (r === 'once' ? '' : r.split('').join('·') + '요일마다');
}

/* ------------------------------------------------------------------ 카카오 챗봇 (스킬) */
const HELP = [
  '딱지에게 이렇게 보내 주세요.',
  '',
  '⏰ 알람',
  '· 은호한테 9시 40분 학원 알람',
  '· 내일 오전 7시 반 기상 알람',
  '· 평일 오후 3시 윤호 피아노 알람 5분 전',
  '· 30분 뒤 숙제 알람',
  '',
  '💬 전할 말',
  '· 은호한테 간식은 식탁 위에 있다고 전해 줘',
  '',
  '🗑 취소 · 확인',
  '· 은호 학원 알람 취소 / 알람 전부 취소',
  '· 알람 목록 / 상태',
].join('\n');

function kakaoReply(text, quick) {
  const tpl = { outputs: [{ simpleText: { text: String(text).slice(0, 990) } }] };
  if (quick) tpl.quickReplies = quick.map((q) => ({ label: q, action: 'message', messageText: q }));
  return new Response(JSON.stringify({ version: '2.0', template: tpl }), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

async function onSkill(req, env) {
  let body = {};
  try { body = await req.json(); } catch (e) {}
  const u = (body.userRequest || {}), uid = (u.user || {}).id || '', text = String(u.utterance || '').trim();
  const owners = await kvGet(env, 'owners', []);

  // 처음 한 번: "등록 <PAIR_CODE>" 를 보낸 카톡 사용자만 명령할 수 있음
  const pm = /^등록\s*(\S+)$/.exec(text);
  if (pm) {
    if (!env.PAIR_CODE || !safeEqual(pm[1], env.PAIR_CODE)) return kakaoReply('등록 번호가 맞지 않아요.');
    if (!owners.includes(uid)) { owners.push(uid); await kvPut(env, 'owners', owners.slice(-5)); }
    return kakaoReply('등록됐어요! 이제 이 카톡에서 딱지에게 알람과 전할 말을 보낼 수 있어요.\n\n' + HELP, ['도움말']);
  }
  if (!uid || !owners.includes(uid)) return kakaoReply('우리 집 딱지 챗봇이에요. 가족만 쓸 수 있어요.\n처음이시면 "등록 번호"를 보내 주세요.');

  const kids = String(env.KIDS || '').split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
  const p = parse(text, kids);
  if (p.kind === 'help') return kakaoReply((p.unknown ? '무슨 뜻인지 잘 모르겠어요. 😅\n\n' : '') + HELP, ['알람 목록', '상태']);
  if (p.kind === 'error') return kakaoReply(p.message, ['도움말']);

  const tab = await kvGet(env, 'tablet', {});
  const ago = tab.seen ? Math.round((Date.now() - tab.seen) / 60000) : null;
  const seenText = ago == null ? '태블릿이 아직 한 번도 연결되지 않았어요. 딱지 설정에서 카카오톡 연결을 확인해 주세요.'
    : ago <= 15 ? '태블릿 연결 정상이에요.' : '⚠️ 태블릿이 ' + (ago < 120 ? ago + '분' : Math.round(ago / 60) + '시간') + ' 전부터 확인되지 않아요. 꺼져 있거나 인터넷이 끊겼을 수 있어요.';

  if (p.kind === 'status') {
    const k = await kvGet(env, 'kakao', null);
    return kakaoReply(seenText + '\n' + (k && k.refresh ? '카톡 소식 받기: 켜짐' : '카톡 소식 받기: 아직 연결 안 됨 (안내서의 "카카오 로그인" 단계를 해 주세요)'));
  }
  if (p.kind === 'list') {
    const l = tab.alarms;
    if (!l) return kakaoReply('아직 태블릿이 알람 목록을 보내지 않았어요. 1~2분 뒤에 다시 물어봐 주세요.');
    return kakaoReply(l.length ? '딱지 알람 ' + l.length + '개\n' + l.map((x) => '· ' + x).join('\n') : '맞춰 둔 알람이 없어요.');
  }

  // 태블릿이 가져가도록 보관 (태블릿은 1분마다 확인)
  const box = await kvGet(env, 'inbox', []);
  const cutoff = Date.now() - 3 * 86400000;
  const msg = Object.assign({ id: crypto.randomUUID().slice(0, 12), at: Date.now(), from: 'kakao' }, p.cmd);
  await kvPut(env, 'inbox', box.filter((m) => m.at > cutoff).slice(-29).concat([msg]));
  const tail = ago != null && ago <= 15 ? '1분 안에 딱지가 받아요.' : seenText;
  return kakaoReply('✅ ' + p.summary + '\n' + tail + (p.guessed ? '\n(오전·오후가 다르면 "오전 9시 40분"처럼 다시 보내 주세요)' : ''), p.cmd.type === 'alarm' ? ['알람 목록'] : null);
}

/* ------------------------------------------------------------------ 카카오 '나에게 보내기' */
async function kakaoToken(env) {
  const k = await kvGet(env, 'kakao', null);
  if (!k || !k.refresh) throw new Error('카카오 로그인이 아직 안 됐어요');
  if (k.access && k.exp > Date.now() + 60000) return k.access;
  return (await refreshKakao(env, k)).access;
}
async function refreshKakao(env, k) {
  const f = new URLSearchParams({ grant_type: 'refresh_token', client_id: env.KAKAO_REST_KEY, refresh_token: k.refresh });
  if (env.KAKAO_SECRET) f.set('client_secret', env.KAKAO_SECRET);
  const r = await fetch('https://kauth.kakao.com/oauth/token', { method: 'POST', body: f });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) throw new Error('카카오 토큰 갱신 실패: ' + (j.error_description || j.error || r.status));
  const n = { access: j.access_token, exp: Date.now() + (j.expires_in || 21600) * 1000, refresh: j.refresh_token || k.refresh, refreshExp: j.refresh_token_expires_in ? Date.now() + j.refresh_token_expires_in * 1000 : k.refreshExp };
  await kvPut(env, 'kakao', n);
  return n;
}
async function sendMemo(env, text, url) {
  const link = { web_url: url || 'https://ninjalh.github.io/home-ai/', mobile_web_url: url || 'https://ninjalh.github.io/home-ai/' };
  const tpl = { object_type: 'text', text: String(text).slice(0, 200), link, button_title: '' };
  delete tpl.button_title;
  const post = async (tok) => fetch('https://kapi.kakao.com/v2/api/talk/memo/default/send', {
    method: 'POST', headers: { Authorization: 'Bearer ' + tok }, body: new URLSearchParams({ template_object: JSON.stringify(tpl) }),
  });
  let r = await post(await kakaoToken(env));
  if (r.status === 401) { const k = await kvGet(env, 'kakao', null); r = await post((await refreshKakao(env, k)).access); }
  const j = await r.json().catch(() => ({}));
  if (j.result_code !== 0) throw new Error('카톡 보내기 실패: ' + (j.msg || r.status));
}

/* ------------------------------------------------------------------ HTTP */
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: {
    'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-Home-Token' } });
}
const page = (title, msg) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:18px/1.6 sans-serif;padding:24px;max-width:560px;margin:auto"><h2>${title}</h2><p>${msg}</p>`, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url), path = url.pathname.replace(/\/+$/, '') || '/';
    if (req.method === 'OPTIONS') return json({}, 204);
    if (!env.HOME) return page('설정 필요', 'Worker 설정에서 KV 바인딩 이름을 HOME 으로 연결해 주세요.');

    // ① 카카오 챗봇 스킬 (오픈빌더가 부름)
    if (path.startsWith('/skill/')) {
      if (!env.SKILL_KEY || !safeEqual(path.slice(7), env.SKILL_KEY)) return json({ error: 'not found' }, 404);
      return onSkill(req, env);
    }

    // ② 카카오 로그인 (나에게 보내기 권한, 처음 한 번)
    const redirect = url.origin + '/kakao/oauth';
    if (path === '/kakao/login') {
      if (!safeEqual(url.searchParams.get('key'), env.APP_TOKEN)) return page('주소 확인', '주소 끝의 key= 값이 Worker의 APP_TOKEN과 같아야 해요.');
      if (!env.KAKAO_REST_KEY) return page('설정 필요', 'Worker 변수에 KAKAO_REST_KEY(REST API 키)를 넣어 주세요.');
      const state = (await hmacHex(env.APP_TOKEN, 'kakao-login')).slice(0, 24);
      return Response.redirect('https://kauth.kakao.com/oauth/authorize?' + new URLSearchParams({ client_id: env.KAKAO_REST_KEY, redirect_uri: redirect, response_type: 'code', scope: 'talk_message', state }), 302);
    }
    if (path === '/kakao/oauth') {
      const state = (await hmacHex(env.APP_TOKEN, 'kakao-login')).slice(0, 24);
      if (!safeEqual(url.searchParams.get('state'), state)) return page('다시 해 주세요', '로그인 확인값이 맞지 않아요. 안내서의 로그인 주소로 처음부터 다시 열어 주세요.');
      if (url.searchParams.get('error')) return page('동의가 필요해요', '카카오톡 메시지 전송에 동의해야 딱지 소식을 받을 수 있어요. (' + url.searchParams.get('error') + ')');
      const f = new URLSearchParams({ grant_type: 'authorization_code', client_id: env.KAKAO_REST_KEY, redirect_uri: redirect, code: url.searchParams.get('code') || '' });
      if (env.KAKAO_SECRET) f.set('client_secret', env.KAKAO_SECRET);
      const r = await fetch('https://kauth.kakao.com/oauth/token', { method: 'POST', body: f });
      const j = await r.json().catch(() => ({}));
      if (!j.refresh_token) return page('로그인 실패', '카카오 답: ' + (j.error_description || j.error || r.status) + '<br>리다이렉트 URI가 ' + redirect + ' 로 등록돼 있는지, 클라이언트 시크릿을 KAKAO_SECRET에 넣었는지 확인해 주세요.');
      await kvPut(env, 'kakao', { access: j.access_token, exp: Date.now() + (j.expires_in || 21600) * 1000, refresh: j.refresh_token, refreshExp: Date.now() + (j.refresh_token_expires_in || 5184000) * 1000 });
      try { await sendMemo(env, '🎉 딱지와 카카오톡이 연결됐어요. 앞으로 알람 소식을 여기로 보내 드릴게요.'); }
      catch (e) { return page('거의 다 됐어요', '로그인은 됐지만 시험 메시지를 못 보냈어요: ' + e.message + '<br>카카오 디벨로퍼스 > 동의항목에서 "카카오톡 메시지 전송"을 켰는지 확인해 주세요.'); }
      return page('연결 완료 🎉', '카카오톡 "나와의 채팅"에 시험 메시지를 보냈어요. 이 창은 닫으셔도 돼요.');
    }

    // ③ 태블릿 (딱지)
    if (path.startsWith('/tablet/')) {
      if (req.method !== 'POST') return json({ ok: false }, 405);
      if (!safeEqual(req.headers.get('X-Home-Token'), env.APP_TOKEN)) return json({ ok: false, error: 'auth', message: '비밀번호(APP_TOKEN)가 맞지 않아요' }, 401);
      let body = {};
      try { body = await req.json(); } catch (e) {}
      if (path === '/tablet/inbox') {
        // 태블릿이 1분마다 가져감. 기록(KV 쓰기)은 알람 목록이 바뀌었거나 10분 지났을 때만 (무료 한도 하루 1,000번)
        const [box, tab] = await Promise.all([kvGet(env, 'inbox', []), kvGet(env, 'tablet', {})]);
        const changed = Array.isArray(body.alarms) && JSON.stringify(body.alarms) !== JSON.stringify(tab.alarms);
        if (changed || !tab.seen || Date.now() - tab.seen > 10 * 60000) {
          await kvPut(env, 'tablet', { seen: Date.now(), alarms: Array.isArray(body.alarms) ? body.alarms.slice(0, 30).map(String) : tab.alarms || null });
        }
        const k = await kvGet(env, 'kakao', null);
        return json({ ok: true, msgs: box, kakao: !!(k && k.refresh) });
      }
      if (path === '/tablet/notify') {
        const text = String(body.text || '').trim();
        if (!text) return json({ ok: false, message: '보낼 말이 없어요' });
        try { await sendMemo(env, text); return json({ ok: true }); }
        catch (e) { return json({ ok: false, message: e.message }); }
      }
      return json({ ok: false, error: 'path' }, 404);
    }

    return page('우리집 AI 카카오톡 연결', '동작 중이에요.');
  },

  // 매주: 카카오 로그인 갱신 (리프레시 토큰은 남은 기간이 1달 미만일 때 새로 받아짐 → 계속 유지)
  async scheduled(ev, env, ctx) {
    const k = await kvGet(env, 'kakao', null);
    if (k && k.refresh) ctx.waitUntil(refreshKakao(env, k).catch(() => {}));
  },
};
