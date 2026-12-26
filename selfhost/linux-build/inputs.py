"""Validate a future isolated checkout before any npm operation. Does not import Node."""
import base64
import hashlib
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit

here = Path(__file__).resolve().parent
root = here.parent.parent / 'vendor' / 'notesnook'


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


for name, expected in read(here/'git-blobs.json').items():
    path = root/name
    require(path.resolve() == path and path.is_file(), 'Missing or linked input: '+name)
    b = path.read_bytes()
    actual = hashlib.sha1(b'blob '+str(len(b)).encode()+b'\0'+b).hexdigest()
    require(actual == expected, 'Changed upstream file: '+name)

# Fixed version checks in addition to the Git tree identities.
pins = {'core': {'@microsoft/signalr':'8.0.7','html-to-text':'9.0.5'},
        'intl': {'@lingui/cli':'5.1.2'}, 'sodium': {'libsodium-sumo':'0.7.15','sodium-native':'4.2.0'}}
links = {'core':['intl','logger','crypto'], 'crypto':['sodium']}
rows = []
for scope in ['root','sodium','crypto','logger','intl','core']:
    cwd = root if scope == 'root' else root/'packages'/scope
    require(not (cwd/'.npmrc').exists(), 'Unexpected project npm configuration')
    packages = read(cwd/'package-lock.json')['packages']
    allowed = {'../'+n for n in links.get(scope,[])}
    for name, version in pins.get(scope,{}).items():
        require(packages['node_modules/'+name]['version'] == version, 'Unexpected lock for '+name)
    for location, item in packages.items():
        if not location or location in allowed:
            continue
        url = item.get('resolved','')
        if item.get('link'):
            require(url in allowed and location == 'node_modules/@notesnook/'+url[3:],
                    'Unexpected workspace link: '+location)
        else:
            parsed = urlsplit(url)
            require(parsed.scheme == 'https' and parsed.netloc == 'registry.npmjs.org'
                    and parsed.path.endswith('.tgz') and not parsed.query and not parsed.fragment,
                    'Review non-registry or missing source: '+scope+'/'+location)
            sri = item.get('integrity','')
            require(sri.startswith('sha512-') and len(base64.b64decode(sri[7:],validate=True))==64,
                    'Review missing SHA-512: '+scope+'/'+location)
        rows.append([scope,location,item.get('version'),url,item.get('integrity'),
                     bool(item.get('hasInstallScript'))])
    if sys.argv[1:] == ['installed']:
        for name, version in pins.get(scope,{}).items():
            package = cwd/'node_modules'/name/'package.json'
            require(read(package)['version']==version,'Installed version mismatch: '+name)
        for name in links.get(scope,[]):
            require((cwd/'node_modules'/'@notesnook'/name).resolve() == root/'packages'/name,
                    'Workspace link missing: '+name)
print(json.dumps(rows,indent=2))
