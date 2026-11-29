#!/usr/bin/env python3
"""우리집 AI — 난방기 로컬 중계 프로그램 (태블릿의 Termux에서 실행)

태블릿 앱 → http://127.0.0.1:8765 (이 프로그램) → 같은 와이파이의 스마트라이프 기기
인터넷 서버나 Tuya 클라우드를 거치지 않아요. 기기 로컬 키는 이 태블릿 안에만 있어요.

필요한 파일 (같은 폴더):
  devices.json   tinytuya 마법사(python -m tinytuya wizard)가 만든 기기 목록 (이름, id, key, mapping)
  snapshot.json  (있으면) 마법사가 찾은 기기 IP 주소
  home_config.json  처음 실행할 때 자동으로 만들어짐 (앱 비밀번호, 온도 범위)

실행: python home_bridge.py
"""
import json, os, re, secrets, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import tinytuya

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = 8765
SWITCH_CODES = ['switch', 'switch_1', 'power', 'Power', 'switch_on', 'heat_switch']
SET_CODES = ['temp_set', 'temp_set_c', 'set_temp', 'TempSet', 'temp_set_value', 'temperature_set']
CUR_CODES = ['temp_current', 'temp_current_c', 'cur_temp', 'TempCurrent', 'temp_indoor', 'room_temp']


def load_json(name, default):
    try:
        with open(os.path.join(HERE, name), encoding='utf-8') as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def load_config():
    path = os.path.join(HERE, 'home_config.json')
    cfg = load_json('home_config.json', None)
    if cfg is None:
        cfg = {'token': secrets.token_urlsafe(18), 'min_temp': 15, 'max_temp': 25, 'allowed_origin': ''}
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)
    return cfg


CFG = load_config()
norm = lambda s: re.sub(r'\s+', '', str(s or '')).lower()


class BridgeError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code, self.message = code, message


def pick(mapping, prefer, test):
    items = [(dp, m) for dp, m in mapping.items() if isinstance(m, dict) and 'code' in m]
    for c in prefer:
        for dp, m in items:
            if m['code'] == c:
                return dp, m
    for dp, m in items:
        if test(m):
            return dp, m
    return None


def is_int(m):
    return str(m.get('type', '')).lower() in ('integer', 'value')


class Home:
    def __init__(self):
        self.lock = threading.Lock()
        self.devs = {}
        self.reload()

    def reload(self):
        raw = load_json('devices.json', [])
        snap = {d.get('id'): d for d in load_json('snapshot.json', {}).get('devices', [])}
        devs = {}
        for d in raw:
            if not d.get('id') or not d.get('key'):
                continue
            s = snap.get(d['id'], {})
            mapping = d.get('mapping') or {}
            devs[d.get('name') or d['id']] = {
                'id': d['id'], 'key': d['key'],
                'ip': d.get('ip') or s.get('ip') or '',
                'ver': float(d.get('version') or s.get('ver') or 3.3),
                'sw': pick(mapping, SWITCH_CODES, lambda m: str(m.get('type', '')).lower() == 'boolean' and re.search('switch|power', m['code'], re.I)),
                'set': pick(mapping, SET_CODES, lambda m: is_int(m) and re.search('temp', m['code'], re.I) and re.search('set', m['code'], re.I)),
                'cur': pick(mapping, CUR_CODES, lambda m: is_int(m) and re.search('temp', m['code'], re.I) and re.search('cur|indoor|room', m['code'], re.I)),
            }
        self.devs = devs

    def scan(self):
        """IP가 없는 기기를 와이파이에서 찾아요 (몇 초 걸려요)."""
        missing = [v for v in self.devs.values() if not v['ip']]
        if not missing:
            return
        try:
            found = tinytuya.deviceScan(verbose=False, maxretry=8, color=False, poll=False)
        except Exception as e:
            print('기기 검색 실패:', e)
            return
        by_id = {v.get('gwId') or v.get('id'): v for v in found.values()}
        for v in missing:
            hit = by_id.get(v['id'])
            if hit:
                v['ip'] = hit.get('ip', '')
                if hit.get('version'):
                    v['ver'] = float(hit['version'])

    def find(self, name):
        n = norm(name)
        for k in self.devs:
            if norm(k) == n:
                return k
        for k in self.devs:
            if n and (norm(k) in n or n in norm(k)):
                return k
        return None

    def device(self, v):
        if not v['ip']:
            self.scan()
        if not v['ip']:
            raise BridgeError('offline', '와이파이에서 기기를 찾지 못했어요. 기기 전원과 와이파이를 확인해 주세요.')
        d = tinytuya.Device(v['id'], v['ip'], v['key'], version=v['ver'])
        d.set_socketTimeout(5)
        d.set_socketRetryLimit(2)
        return d

    @staticmethod
    def check(res):
        if not isinstance(res, dict) or 'Error' in res or 'dps' not in res:
            msg = (res or {}).get('Error', '응답 없음') if isinstance(res, dict) else '응답 없음'
            err = str((res or {}).get('Err', '')) if isinstance(res, dict) else ''
            if err in ('901', '902', '905', '906'):
                raise BridgeError('offline', '기기에 연결하지 못했어요. 기기가 꺼져 있거나 IP가 바뀌었을 수 있어요.')
            if err == '914':
                raise BridgeError('key', '기기 로컬 키가 맞지 않아요. 기기를 다시 등록했다면 키를 새로 받아야 해요.')
            raise BridgeError('device', '기기 오류: ' + str(msg))
        return res['dps']

    @staticmethod
    def scale(m):
        vals = m.get('values') or {}
        return 10 ** int(vals.get('scale') or 0) if isinstance(vals, dict) else 1

    def status(self, name):
        v = self.devs[name]
        try:
            dps = self.check(self.device(v).status())
        except BridgeError as e:
            if e.code == 'offline' and v['ip']:
                v['ip'] = ''  # IP가 바뀌었을 수 있으니 다음엔 다시 찾기
            raise
        out = {'device': name, 'online': True}
        if v['sw'] and v['sw'][0] in dps:
            out['power'] = bool(dps[v['sw'][0]])
        if v['set'] and v['set'][0] in dps:
            out['set_temperature'] = dps[v['set'][0]] / self.scale(v['set'][1])
        if v['cur'] and v['cur'][0] in dps:
            out['current_temperature'] = dps[v['cur'][0]] / self.scale(v['cur'][1])
        return out

    def control(self, name, power, temp):
        v = self.devs[name]
        cmds = {}
        lo, hi = float(CFG.get('min_temp', 15)), float(CFG.get('max_temp', 25))
        if temp is not None:
            if not v['set']:
                raise BridgeError('nosupport', f'{name}는 온도 설정을 지원하지 않아요')
            try:
                temp = float(temp)
            except (TypeError, ValueError):
                raise BridgeError('range', '온도 값이 잘못됐어요')
            if temp < lo or temp > hi:
                raise BridgeError('range', f'온도는 {lo:g}도에서 {hi:g}도 사이로만 바꿀 수 있어요')
            dp, m = v['set']
            vals = m.get('values') if isinstance(m.get('values'), dict) else {}
            step = vals.get('step') or 1
            raw = int(round(temp * self.scale(m) / step) * step)
            if vals.get('min') is not None:
                raw = max(vals['min'], raw)
            if vals.get('max') is not None:
                raw = min(vals['max'], raw)
            cmds[dp] = raw
        if power is not None:
            if not v['sw']:
                raise BridgeError('nosupport', f'{name}는 켜기/끄기를 지원하지 않아요')
            cmds[v['sw'][0]] = bool(power)
        if not cmds:
            raise BridgeError('empty', '바꿀 내용이 없어요')
        d = self.device(v)
        if power:  # 켤 때는 전원 먼저
            self.check(d.set_value(v['sw'][0], True))
            cmds.pop(v['sw'][0])
            if cmds:
                time.sleep(0.5)
        if cmds:
            self.check(d.set_multiple_values(cmds))
        time.sleep(1)
        out = {'done': True}
        try:
            out.update(self.status(name))
        except BridgeError:
            out['device'] = name
        return out


HOME = Home()


class Handler(BaseHTTPRequestHandler):
    def cors(self):
        origin = self.headers.get('Origin', '')
        allow = (CFG.get('allowed_origin') or '').strip()
        self.send_header('Access-Control-Allow-Origin', (origin if origin == allow else allow) if allow else '*')
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Home-Token')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Access-Control-Max-Age', '86400')
        self.send_header('Vary', 'Origin')

    def reply(self, obj, status=200):
        data = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.cors()
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.end_headers()

    def do_GET(self):
        self.reply({'ok': False, 'message': '우리집 AI 난방기 중계 프로그램이 동작 중이에요.'})

    def do_POST(self):
        if not secrets.compare_digest(self.headers.get('X-Home-Token', ''), CFG['token']):
            return self.reply({'ok': False, 'error': 'auth', 'message': '앱 비밀번호가 맞지 않아요'}, 401)
        try:
            n = int(self.headers.get('Content-Length') or 0)
            body = json.loads(self.rfile.read(n) or b'{}') if n else {}
        except Exception:
            body = {}
        if not HOME.devs:
            return self.reply({'ok': False, 'error': 'config', 'message': 'devices.json이 없거나 비어 있어요. 안내서의 로컬 키 받기 단계를 해 주세요.'})
        names = ', '.join(HOME.devs)
        with HOME.lock:
            try:
                if self.path.rstrip('/').endswith('/status'):
                    if body.get('device'):
                        k = HOME.find(body['device'])
                        if not k:
                            return self.reply({'ok': False, 'error': 'unknown', 'message': f'"{body["device"]}"라는 기기는 없어요. 있는 기기: {names}'})
                        targets = [k]
                    else:
                        targets = list(HOME.devs)
                    res = []
                    for k in targets:
                        try:
                            res.append(HOME.status(k))
                        except BridgeError as e:
                            res.append({'device': k, 'error': e.code, 'message': e.message})
                    return self.reply({'ok': True, 'devices': res})
                if self.path.rstrip('/').endswith('/control'):
                    k = HOME.find(body.get('device'))
                    if not k:
                        return self.reply({'ok': False, 'error': 'unknown', 'message': f'"{body.get("device")}"라는 기기는 없어요. 있는 기기: {names}'})
                    power = body['power'] if isinstance(body.get('power'), bool) else None
                    temp = body.get('temperature')
                    temp = None if temp in (None, '') else temp
                    return self.reply(dict({'ok': True}, **HOME.control(k, power, temp)))
                return self.reply({'ok': False, 'error': 'path', 'message': '알 수 없는 요청'}, 404)
            except BridgeError as e:
                return self.reply({'ok': False, 'error': e.code, 'message': e.message})
            except Exception as e:
                return self.reply({'ok': False, 'error': 'bridge', 'message': '중계 프로그램 오류: ' + str(e)})

    def log_message(self, fmt, *args):
        sys.stderr.write(time.strftime('%H:%M:%S ') + (fmt % args) + '\n')


def main():
    print('우리집 AI 난방기 중계 프로그램')
    print('기기:', ', '.join(f"{k} ({'IP ' + v['ip'] if v['ip'] else 'IP 찾는 중'})" for k, v in HOME.devs.items()) or '없음 (devices.json 확인)')
    HOME.scan()
    print('앱 설정에 넣을 값')
    print('  중계 서버 주소: http://127.0.0.1:%d' % PORT)
    print('  앱 비밀번호   :', CFG['token'])
    print('창을 닫지 말고 그대로 두세요. (끄려면 Ctrl+C)')
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()


if __name__ == '__main__':
    main()
