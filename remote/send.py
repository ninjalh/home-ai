#!/usr/bin/env python3
"""우리집 AI 원격 알람 보내기 (부모가 밖에서 → 집 태블릿).

태블릿의 공개 열쇠로 잠가서 저장소 remote/inbox.json 에 올림. 태블릿만 풀 수 있음 (비밀 값 필요 없음).
git 으로 ninjalh/home-ai main 에 push 할 수 있어야 함 (저장소 사본 안의 remote/send.py 로 실행하면 그 사본을 씀).

  python3 send.py set-pubkey <태블릿 설정의 공개 열쇠>
  python3 send.py alarm --time 15:00 --who 은호 --label "학원 갈 시간" [--before 10] [--repeat once|weekdays|everyday|weekend|월수금] [--date 2026-12-01]
  python3 send.py cancel [--who 은호] [--label 학원] [--time 15:00] [--all]
  python3 send.py say --text "간식은 식탁 위에 있어" [--who 은호]
"""
import argparse, base64, json, os, subprocess, sys, time, uuid

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives import serialization

REPO = 'ninjalh/home-ai'
INBOX = 'remote/inbox.json'
PUBFILE = 'remote/pubkey.txt'


def b64u(b): return base64.urlsafe_b64encode(b).decode().rstrip('=')
def unb64u(t): return base64.urlsafe_b64decode(t + '=' * (-len(t) % 4))


# 저장소 사본(git)에서 읽고 쓰고 push 함. 사본 위치: --repo 또는 이 파일이 들어 있는 저장소, 없으면 새로 받음
ROOT = None

def root():
    global ROOT
    if ROOT: return ROOT
    here = os.path.dirname(os.path.abspath(__file__))
    cand = os.path.dirname(here)
    if not os.path.isdir(os.path.join(cand, '.git')):
        cand = os.path.join(os.environ.get('TMPDIR', '/tmp'), 'home-ai-remote')
        if not os.path.isdir(os.path.join(cand, '.git')):
            subprocess.run(['git', 'clone', '--depth', '20', f'https://github.com/{REPO}.git', cand], check=True)
    subprocess.run(['git', '-C', cand, 'pull', '-q', '--rebase', 'origin', 'main'], check=True)
    ROOT = cand
    return ROOT


def gh_get(path):
    f = os.path.join(root(), path)
    if not os.path.exists(f): return None, None
    return open(f, encoding='utf-8').read(), 'local'


def gh_put(path, text, sha, msg):
    f = os.path.join(root(), path)
    os.makedirs(os.path.dirname(f), exist_ok=True)
    open(f, 'w', encoding='utf-8').write(text)
    g = ['git', '-C', root()]
    subprocess.run(g + ['add', path], check=True)
    subprocess.run(g + ['commit', '-q', '-m', msg], check=True)
    for i in range(4):
        if subprocess.run(g + ['push', '-q', 'origin', 'HEAD:main']).returncode == 0: return
        subprocess.run(g + ['pull', '-q', '--rebase', 'origin', 'main'])
        time.sleep(2 ** i)
    sys.exit('push 실패')


def seal(pub_b64, payload):
    pub = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), unb64u(pub_b64))
    eph = ec.generate_private_key(ec.SECP256R1())
    shared = eph.exchange(ec.ECDH(), pub)
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=b'', info=b'home-ai-remote-v1').derive(shared)
    iv = os.urandom(12)
    ct = AESGCM(key).encrypt(iv, json.dumps(payload, ensure_ascii=False).encode(), None)
    epk = eph.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return {'id': uuid.uuid4().hex[:16], 'to': pub_b64, 'at': int(time.time()), 'epk': b64u(epk), 'iv': b64u(iv), 'ct': b64u(ct)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['set-pubkey', 'alarm', 'cancel', 'say'])
    ap.add_argument('pubkey', nargs='?')
    ap.add_argument('--time'); ap.add_argument('--who'); ap.add_argument('--label'); ap.add_argument('--before', type=int)
    ap.add_argument('--repeat', default='once'); ap.add_argument('--date'); ap.add_argument('--text'); ap.add_argument('--all', action='store_true')
    a = ap.parse_args()

    if a.cmd == 'set-pubkey':
        k = (a.pubkey or '').strip().split()[-1]
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), unb64u(k))  # 형식 확인
        _, sha = gh_get(PUBFILE)
        gh_put(PUBFILE, k + '\n', sha, '원격 알람: 태블릿 공개 열쇠')
        print('공개 열쇠 저장됨')
        return

    pub, _ = gh_get(PUBFILE)
    if not pub: sys.exit('공개 열쇠가 없어요. 먼저 set-pubkey')
    pub = pub.strip()
    if a.cmd == 'alarm':
        if not a.time: sys.exit('--time 필요 (HH:MM)')
        p = {'type': 'alarm', 'time': a.time, 'who': a.who or '', 'label': a.label or '알람', 'repeat': a.repeat}
        if a.before is not None: p['before'] = a.before
        if a.date: p['date'] = a.date
    elif a.cmd == 'cancel':
        p = {'type': 'cancel', 'who': a.who or '', 'label': a.label or '', 'time': a.time or '', 'all': a.all}
    else:
        if not a.text: sys.exit('--text 필요')
        p = {'type': 'say', 'text': a.text, 'who': a.who or ''}

    raw, sha = gh_get(INBOX)
    box = json.loads(raw) if raw else {'v': 1, 'msgs': []}
    box['msgs'] = (box.get('msgs') or [])[-29:] + [seal(pub, p)]
    gh_put(INBOX, json.dumps(box, indent=1) + '\n', sha, '원격 알람 (잠금)')
    print('보냄. 태블릿이 1~2분 안에 받아요.')


if __name__ == '__main__':
    main()
