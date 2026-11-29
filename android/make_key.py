"""앱 서명 키를 비밀 문구(SIGNING_SEED)에서 항상 똑같이 만들어 냄.
같은 문구면 빌드마다 같은 키 → 태블릿에서 앱을 지우지 않고 덮어써서 업데이트 가능(설정·목소리 유지).
문구는 GitHub 저장소 Secrets 에만 두고 저장소에는 절대 넣지 않음.
사용: SIGNING_SEED=... python3 make_key.py <출력.p12>  (암호는 STORE_PASS 환경 변수)
"""
import datetime, hashlib, os, sys
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

seed = os.environ.get('SIGNING_SEED', '')
if len(seed) < 12:
    sys.exit('SIGNING_SEED 가 너무 짧아요 (12자 이상)')
N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551  # P-256 차수
d = int.from_bytes(hashlib.sha256(b'home-ai-sign-v1:' + seed.encode()).digest(), 'big') % (N - 1) + 1
key = ec.derive_private_key(d, ec.SECP256R1())
name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'Home AI')])
cert = (x509.CertificateBuilder()
        .subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(int.from_bytes(hashlib.sha256(b'serial:' + seed.encode()).digest()[:8], 'big') | 1)
        .not_valid_before(datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc))
        .not_valid_after(datetime.datetime(2076, 1, 1, tzinfo=datetime.timezone.utc))
        .sign(key, hashes.SHA256(), ecdsa_deterministic=True))
pw = os.environ['STORE_PASS'].encode()
data = pkcs12.serialize_key_and_certificates(b'homeai', key, cert, None, serialization.BestAvailableEncryption(pw))
open(sys.argv[1], 'wb').write(data)
print('인증서 지문 SHA-256:', cert.fingerprint(hashes.SHA256()).hex())
