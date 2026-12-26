"""Package a private Linux release without network access or install scripts."""
from pathlib import Path
from hashlib import sha256
import argparse, os, platform, tarfile, sys
os.umask(0o077)
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('output', type=Path)
parser.add_argument('--build-root', type=Path, default=Path(__file__).resolve().parent.parent)
parser.add_argument('--node-archive', type=Path, required=True, help='Pinned official Node Linux .tar.xz for this CPU')
args=parser.parse_args()
if sys.platform!='linux' or os.geteuid()==0 or platform.machine() not in ('aarch64','x86_64'):
    sys.exit('Use an unprivileged native Linux ARM64 or x86-64 build environment.')
arch={'aarch64':'arm64','x86_64':'x64'}[platform.machine()]
root = args.build_root.resolve(strict=True)
here = Path(__file__).resolve().parent
dest = args.output.absolute()
vendor = root/'vendor/notesnook'
version=(here.parent/'.node-version').read_text().strip()
prefix=f'node-v{version}-linux-{arch}'
hashes={name:sha for sha,name in (line.split() for line in (here/'linux-build/node.sha256').read_text().splitlines())}
addon='vendor/notesnook/packages/sodium/node_modules/sodium-native/prebuilds/linux-'+arch+'/sodium-native.node'
pinned = {
    addon:{'arm64':'ab5704a525d6a3d1ee00d3794eb9bd0f65aea286067ca4c10cd60fdd8d8fcb4c',
           'x64':'a355805ea3a474f25c3513ec8f4814e057de9a6ce404f8aa972464c2f653c27c'}[arch],
    'vendor/notesnook/packages/sodium/dist/node.js':'5ea4ec8636001f448d548701255fa9dc3614c5e9354a0e99f680f38874956be0',
    'client.mts':'93914b11b2a4cfe889f594efe16cd025fb58ef6471aba8789e8e387562b42c12',
    'mcp.mts':'60622d28ab1fbc312a58cc618eb768078e4cef1697ffe807ffdbc4a0cf1699a0',
    'mirror.mts':'99aab02fa06bd2edfc147ebc9a02a23ac86d5b5c75dae7bf0d95bcbf4e3c9a00',
    'vendor/notesnook/packages/core/dist/cjs/index.js':'04c93c82715027f95cc7e5728fee0f9d559a77cd2bb5da9f923def6a42a0a738',
    'vendor/notesnook/packages/crypto/dist/index.js':'d2f0084c5375073a6aedd1263d9f9b5e4c211d4193b7b86e4a243b7d3c856d5e',
}
def digest(path):
    h=sha256()
    with path.open('rb') as f:
        while chunk:=f.read(1048576):
            h.update(chunk)
    return h.hexdigest()

if digest(args.node_archive)!=hashes.get(prefix+'.tar.xz'):
    sys.exit('Node archive hash or architecture mismatch')
for file,expected in pinned.items():
    if (root/file).resolve()!=root/file or digest(root/file)!=expected:
        sys.exit('Pinned file mismatch: '+file)
if dest.resolve().is_relative_to(root) or dest.resolve().is_relative_to(here):
    sys.exit('Choose a private output path outside both trees.')

def safe(item):
    parts=Path(item.name).parts
    if '.git' in parts or '.bin' in parts or '.cache' in parts:
        return None
    if any(p in ('.npmrc','.env','.netrc','.ssh') or p.startswith('.env.') for p in parts):
        raise ValueError('Unexpected private configuration in bundle')
    if item.issym():
        link=Path(item.linkname)
        if link.is_absolute() or not (root/item.name).resolve(strict=True).is_relative_to(vendor):
            raise ValueError('Unsafe symlink')
    elif not (item.isfile() or item.isdir() or item.islnk()):
        raise ValueError('Unexpected file type')
    item.uid=item.gid=0
    item.uname=item.gname='root'
    item.mode=0o755 if item.isdir() or item.name=='runtime/node' else 0o644
    return item

with dest.open('xb') as out:
    with tarfile.open(fileobj=out,mode='w:gz',compresslevel=1) as tar:
        with tarfile.open(args.node_archive,mode='r:xz') as official:
            for source,target in [('bin/node','node'),('LICENSE','LICENSE')]:
                member=official.getmember(prefix+'/'+source)
                if not member.isfile(): raise ValueError('Missing Node archive member')
                item=tarfile.TarInfo('runtime/'+target)
                item.size=member.size
                tar.addfile(safe(item),official.extractfile(member))
        for name in ('client.mts','core-adapter.mts','mcp.mts','mirror.mts',
                     'vendor/notesnook/package.json','vendor/notesnook/package-lock.json',
                     'vendor/notesnook/node_modules','vendor/notesnook/packages'):
            tar.add(root/name,arcname=name,filter=safe)
        for name in ('access.mts','gateway.mts','server.mts','stdio.mts','owner.html'):
            if (here/name).is_symlink(): raise ValueError('Unexpected symlink')
            tar.add(here/name,arcname='selfhost/'+name,filter=safe)
        for name in ('.node-version','LICENSE','ADDITIONAL-PERMISSION.md','SOURCES.md'):
            path=here.parent/name
            if not path.is_file() or path.is_symlink(): raise ValueError('Missing project notices')
            tar.add(path,arcname=name,filter=safe)
print(digest(dest),dest)
