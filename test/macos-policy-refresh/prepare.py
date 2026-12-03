"""Generate only an ordinary disposable user profile, no signing or R2 credentials."""
import json, pathlib, plistlib, secrets, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / 'scripts'))
from crx_package import profile_bytes
mode = sys.argv[2] if len(sys.argv) > 2 else 'native'
if mode not in ('native', 'native-default', 'native-launchservices', 'passive', 'passive-launchservices', 'passive-direct-launchservices', 'passive-diagnostic-launchservices'):
    raise ValueError('Unknown policy refresh experiment mode')
direct = mode == 'passive-direct-launchservices'
root = pathlib.Path(sys.argv[1])
root.mkdir(parents=True, exist_ok=True)
id = ''.join(secrets.choice('abcdefghijklmnop') for _ in range(32))
nonce = secrets.token_hex(16)
source = f'https://swordlab.dev/products/orna/download/ci/{nonce}/*'
asset = f'https://assets.swordlab.dev/orna/crx-ci/{nonce}/*'
r2 = f'https://{"b"*32}.r2.cloudflarestorage.com/swordlab-downloads/orna/crx-ci/{nonce}/*'
meta = dict(id=id, source=source, assetSource=asset, r2Source=r2,
            profile='dev.swordlab.experimental.crx.edge', profileTitle='Orna CRX Test edge',
            profileFormat='direct' if direct else 'mcx')
data = profile_bytes('edge',id,sources=[source,asset,r2],experiment=True)
if direct:
    # Test only: Apple application-domain payload, with the identical user
    # scope and two authorization keys. No scripts, device-wide settings,
    # management enrollment or additional permissions.
    profile = plistlib.loads(data)
    payload = profile['PayloadContent'][0]
    settings = payload.pop('PayloadContent')['com.microsoft.Edge']['Forced'][0]['mcx_preference_settings']
    payload['PayloadType'] = 'com.microsoft.Edge'
    payload.update(settings)
    data = plistlib.dumps(profile)
(root/'test.mobileconfig').write_bytes(data)
(root/'metadata.json').write_text(json.dumps(meta))
