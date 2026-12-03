#!/usr/bin/env python3
"""Reproducible CRX3 package, independent verification and removable macOS profiles."""
import argparse
import base64
import hashlib
import io
import json
import os
import pathlib
import plistlib
import re
import stat
import struct
import subprocess
import tempfile
import unicodedata
import uuid
import zipfile

ASSET_BASE='https://assets.swordlab.dev/orna/crx/'
INSTALL_PAGE='https://swordlab.dev/products/orna/download/'
ROOT=pathlib.Path(__file__).resolve().parents[1]
MAX_BYTES=64*1024*1024
MAX_FILES=2000
DOMAINS={'edge':'com.microsoft.Edge','chrome':'com.google.Chrome'}
PRODUCTION_BROWSERS = ('edge',) # Public website currently offers Edge only.

def openssl(*args,data=None):
    result=subprocess.run(['openssl',*args],input=data,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    if result.returncode: raise ValueError('CRX cryptographic operation failed')
    return result.stdout

def public_der(key):
    return openssl('rsa','-in',str(key),'-pubout','-outform','DER')

def extension_id(public):
    return ''.join(chr(97+int(c,16)) for c in hashlib.sha256(public).hexdigest()[:32])

def valid_version(v):
    return isinstance(v,str) and re.fullmatch(r'(0|[1-9][0-9]{0,4})(\.(0|[1-9][0-9]{0,4})){2}',v) and all(int(x)<=65535 for x in v.split('.'))

def validate_public(public):
    # OpenSSL verifies the actual SPKI and RSA key type; require a strong key.
    desc=openssl('rsa','-pubin','-inform','DER','-noout','-text',data=public).decode()
    bits=re.search(r'Public-Key: \((\d+) bit\)',desc)
    if not bits or int(bits.group(1))<2048: raise ValueError('RSA 2048-bit or stronger key required')

def production_manifest(original,public,base=ASSET_BASE):
    if original.get('manifest_version')!=3 or not valid_version(original.get('version')):
        raise ValueError('Invalid product manifest')
    if any('nativeMessaging' in original.get(field,[]) for field in ('permissions','optional_permissions')):
        raise ValueError('Native messaging is not permitted in CRX payloads')
    result={**original,'key':base64.b64encode(public).decode(),'update_url':base+'update.xml',
            'externally_connectable':{'matches':[INSTALL_PAGE+'*']}}
    return result

def varint(n):
    if n<0: raise ValueError('Invalid varint')
    out=bytearray()
    while n>=128:
        out.append((n&127)|128)
        n>>=7
    return bytes(out)+bytes([n])

def field(n,value):
    return varint(n<<3|2)+varint(len(value))+value

def read_varint(data,i):
    start=i
    n=0
    for shift in range(0,35,7):
        if i>=len(data): raise ValueError('Truncated CRX header')
        byte=data[i];i+=1;n|=(byte&127)<<shift
        if byte<128:
            if varint(n)!=data[start:i]: raise ValueError('Noncanonical CRX header')
            return n,i
    raise ValueError('Invalid CRX header')

def fields(data):
    result=[];i=0
    while i<len(data):
        tag,i=read_varint(data,i);size,i=read_varint(data,i)
        if tag&7!=2 or size>len(data)-i: raise ValueError('Invalid CRX protobuf')
        result.append((tag>>3,data[i:i+size]));i+=size
    return result

def signed_message(signed,archive):
    return b'CRX3 SignedData\0'+struct.pack('<I',len(signed))+signed+archive

def build_crx(archive,key,pinned):
    public=public_der(key)
    if public!=pinned: raise ValueError('CRX signing key does not match pinned public key')
    validate_public(public)
    signed=field(1,hashlib.sha256(public).digest()[:16])
    signature=openssl('dgst','-sha256','-sign',str(key),data=signed_message(signed,archive))
    header=field(2,field(1,public)+field(2,signature))+field(10000,signed)
    return b'Cr24'+struct.pack('<II',3,len(header))+header+archive

def unpack_crx(data):
    if len(data)<12 or len(data)>MAX_BYTES or data[:4]!=b'Cr24': raise ValueError('Invalid CRX')
    version,length=struct.unpack('<II',data[4:12])
    if version!=3 or not 0<length<=65536 or 12+length>=len(data): raise ValueError('Invalid CRX3 header')
    outer=fields(data[12:12+length])
    if [n for n,_ in outer]!=[2,10000]: raise ValueError('Unexpected CRX proof')
    proof=fields(outer[0][1])
    if [n for n,_ in proof]!=[1,2]: raise ValueError('Unexpected RSA proof')
    return proof[0][1],proof[1][1],outer[1][1],data[12+length:]

def valid_path(name):
    parts=name.split('/')
    if any(not p or p.startswith('.') or not re.fullmatch(r'[A-Za-z0-9_-][A-Za-z0-9_.-]*',p) or p.endswith('.') or re.match(r'^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)',p,re.I) for p in parts):
        raise ValueError('Unsafe ZIP path')
    if len(name)>512 or any(len(p)>255 for p in parts) or re.search(r'\.(pem|key|pfx|p12|map|ts)$',name,re.I):
        raise ValueError('Unexpected ZIP entry')
    if name!='manifest.json' and not name.startswith(('src/','vendor/','_locales/','status.')):
        raise ValueError('Unexpected payload root')

def check_names(names):
    seen=set();dirs={}
    for name in names:
        valid_path(name)
        folded=unicodedata.normalize('NFD',name).casefold()
        if folded in seen or folded in dirs: raise ValueError('Aliased ZIP path')
        seen.add(folded)
        for parent in pathlib.PurePosixPath(name).parents:
            if str(parent)=='.': continue
            key=str(parent).casefold()
            if key in seen or key in dirs and dirs[key]!=str(parent): raise ValueError('Conflicting ZIP path')
            dirs[key]=str(parent)

def make_zip(files):
    if len(files)>MAX_FILES or sum(map(len,files.values()))>MAX_BYTES: raise ValueError('Payload exceeds limits')
    check_names(files)
    archive=io.BytesIO()
    with zipfile.ZipFile(archive,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=9) as z:
        for name,data in sorted(files.items()):
            info=zipfile.ZipInfo(name,date_time=(1980,1,1,0,0,0))
            info.create_system=3;info.external_attr=(stat.S_IFREG|0o644)<<16;info.compress_type=zipfile.ZIP_DEFLATED
            z.writestr(info,data,compresslevel=9)
    return archive.getvalue()

def verify_crx(data,pinned,version,base=ASSET_BASE,*,experiment=False):
    public,signature,signed,archive=unpack_crx(data)
    if public!=pinned or signed!=field(1,hashlib.sha256(public).digest()[:16]):
        raise ValueError('CRX identity mismatch')
    validate_public(public)
    with tempfile.TemporaryDirectory() as tmp:
        pub=pathlib.Path(tmp)/'public.pem';sig=pathlib.Path(tmp)/'signature'
        pub.write_bytes(openssl('pkey','-pubin','-inform','DER','-pubout',data=public))
        sig.write_bytes(signature)
        openssl('dgst','-sha256','-verify',str(pub),'-signature',str(sig),data=signed_message(signed,archive))
    try:
        with zipfile.ZipFile(io.BytesIO(archive)) as z:
            items=z.infolist()
            if len(items)>MAX_FILES or sum(x.file_size for x in items)>MAX_BYTES or any(not stat.S_ISREG(x.external_attr>>16) or x.flag_bits&1 for x in items): raise ValueError('Unsafe ZIP content')
            check_names(x.filename for x in items)
            m=json.loads(z.read('manifest.json'))
            if (m.get('manifest_version')!=3 or not valid_version(version) or m.get('version')!=version or m.get('key')!=base64.b64encode(public).decode() or m.get('update_url')!=base+'update.xml' or 'nativeMessaging' in m.get('permissions',[]) or 'nativeMessaging' in m.get('optional_permissions',[]) or z.testzip() is not None):
                raise ValueError('Invalid CRX manifest or ZIP')
            if not experiment:
                if m.get('name')!='Orna' or m.get('externally_connectable')!={'matches':[INSTALL_PAGE+'*']} or any(not x.filename.startswith(('src/','vendor/','_locales/')) and x.filename!='manifest.json' for x in items) or m.get('background',{}).get('service_worker')!='src/background.js' or 'src/background.js' not in z.namelist():
                    raise ValueError('Invalid production payload')
    except (KeyError,zipfile.BadZipFile,UnicodeError,TypeError) as e: raise ValueError('Invalid CRX archive') from e
    return extension_id(public)

def profile_bytes(browser,eid,base=ASSET_BASE,*,sources=None,experiment=False,r2_account=None):
    if browser not in DOMAINS or not re.fullmatch(r'[a-p]{32}',eid): raise ValueError('Invalid profile identity')
    identifier=('dev.swordlab.experimental.crx.' if experiment else 'dev.swordlab.orna.crx.')+browser
    title=('Orna CRX Test '+browser if experiment else 'Orna for '+('Microsoft Edge' if browser=='edge' else 'Google Chrome'))
    if not experiment:
        if sources is not None or base!=ASSET_BASE or not re.fullmatch(r'[a-f0-9]{32}',r2_account or ''):
            raise ValueError('Production profile requires a pinned R2 account')
        sources=[INSTALL_PAGE+'*',base+'releases/*',
                 'https://'+r2_account+'.r2.cloudflarestorage.com/swordlab-downloads/orna/crx/releases/*']
    elif sources is None:
        raise ValueError('Experiment must specify its own sources')
    prefs={'ExtensionInstallSources':sources,'ExtensionInstallAllowlist':[eid]}
    uid=lambda suffix:str(uuid.uuid5(uuid.NAMESPACE_URL,identifier+':'+eid+suffix)).upper()
    payload={'PayloadType':'com.apple.ManagedClient.preferences','PayloadVersion':1,'PayloadIdentifier':identifier+'.preferences','PayloadUUID':uid(':preferences'),'PayloadDisplayName':title,'PayloadContent':{DOMAINS[browser]:{'Forced':[{'mcx_preference_settings':prefs}]}}}
    return plistlib.dumps({'PayloadType':'Configuration','PayloadVersion':1,'PayloadIdentifier':identifier,'PayloadUUID':uid(''),'PayloadDisplayName':title,'PayloadDescription':'Allows installation of the specified Orna extension from the listed install sources. Remove this profile in System Settings to remove these settings.','PayloadOrganization':'SwordLab','PayloadScope':'User','PayloadRemovalDisallowed':False,'PayloadContent':[payload]})

def load_payload(payload):
    files={}
    for path in sorted(payload.rglob('*')):
        if path.is_symlink(): raise ValueError('Unexpected symlink')
        if path.is_dir(): continue
        name=path.relative_to(payload).as_posix()
        valid_path(name)
        if not path.is_file() or path.stat().st_size>MAX_BYTES: raise ValueError('Invalid payload file')
        files[name]=path.read_bytes()
    return files

def pinned_identity():
    public=base64.b64decode(os.environ.get('ORNA_CRX_PUBLIC_KEY',''),validate=True)
    validate_public(public)
    if extension_id(public)!=os.environ.get('ORNA_CRX_EXTENSION_ID'): raise ValueError('Pinned ID mismatch')
    if extension_id(public)==(ROOT/'test/fixtures/upgrade/extension-id.txt').read_text().strip(): raise ValueError('CRX must use a new distribution identity')
    return public

def main():
    parser=argparse.ArgumentParser()
    sub=parser.add_subparsers(dest='command',required=True)
    build=sub.add_parser('build');build.add_argument('payload',type=pathlib.Path);build.add_argument('out',type=pathlib.Path)
    verify=sub.add_parser('verify');verify.add_argument('archive',type=pathlib.Path);verify.add_argument('version')
    profiles=sub.add_parser('verify-profiles');profiles.add_argument('directory',type=pathlib.Path)
    args=parser.parse_args()
    public=pinned_identity()
    if args.command=='verify':
        print(verify_crx(args.archive.read_bytes(),public,args.version));return
    if args.command=='verify-profiles':
        for browser in PRODUCTION_BROWSERS:
            if (args.directory/('Orna-'+browser+'.mobileconfig')).read_bytes()!=profile_bytes(browser,extension_id(public),r2_account=os.environ.get('CLOUDFLARE_ACCOUNT_ID')):
                raise ValueError('Configuration profile mismatch')
        return
    args.out.mkdir()
    files=load_payload(args.payload)
    m=production_manifest(json.loads(files['manifest.json']),public)
    files['manifest.json']=json.dumps(m,separators=(',',':')).encode()
    secret=os.environ.pop('ORNA_CRX_SIGNING_KEY',None)
    if not secret: raise ValueError('Missing CRX signing key')
    with tempfile.TemporaryDirectory() as tmp:
        key=pathlib.Path(tmp)/'key.pem'
        fd=os.open(key,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'w') as f:f.write(secret)
        del secret
        package=build_crx(make_zip(files),key,public)
    eid=verify_crx(package,public,m['version'])
    (args.out/('Orna-'+m['version']+'.crx')).write_bytes(package)
    for browser in PRODUCTION_BROWSERS:
        (args.out/('Orna-'+browser+'.mobileconfig')).write_bytes(profile_bytes(browser,eid,r2_account=os.environ.get('CLOUDFLARE_ACCOUNT_ID')))
    print('Verified production CRX',m['version'],eid)

if __name__=='__main__': main()
