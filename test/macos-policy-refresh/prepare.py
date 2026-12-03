"""Generate only an ordinary disposable user profile, no signing or R2 credentials."""
import json, pathlib, secrets, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / 'scripts'))
from crx_package import profile_bytes
root = pathlib.Path(sys.argv[1])
root.mkdir(parents=True, exist_ok=True)
id = ''.join(secrets.choice('abcdefghijklmnop') for _ in range(32))
nonce = secrets.token_hex(16)
source = f'https://swordlab.dev/products/orna/download/ci/{nonce}/*'
asset = f'https://assets.swordlab.dev/orna/crx-ci/{nonce}/*'
r2 = f'https://{"b"*32}.r2.cloudflarestorage.com/swordlab-downloads/orna/crx-ci/{nonce}/*'
meta = dict(id=id, source=source, assetSource=asset, r2Source=r2,
            profile='dev.swordlab.experimental.crx.edge', profileTitle='Orna CRX Test edge')
(root/'test.mobileconfig').write_bytes(profile_bytes('edge',id,sources=[source,asset,r2],experiment=True))
(root/'metadata.json').write_text(json.dumps(meta))
