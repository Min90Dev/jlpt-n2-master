#!/usr/bin/env python3
"""
apkbuild.py - package + zipalign + sign (APK Signature Scheme v2) without the Android SDK.

  python3 apkbuild.py --stage STAGE --dex classes.dex --assets www/ --keys KEYDIR --out app.apk

STAGE holds AndroidManifest.xml, resources.arsc and res/ (from axml.py).
Assets are added under assets/www/.  Needs the `cryptography` package.
"""
import argparse
import datetime
import hashlib
import os
import struct
import sys
import zlib

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.x509.oid import NameOID

# DOS timestamp 2020-01-01 00:00:00 (fixed => reproducible builds)
DOS_TIME = 0
DOS_DATE = ((2020 - 1980) << 9) | (1 << 5) | 1

STORE_EXT = {'.png', '.jpg', '.jpeg', '.gif', '.webp', '.mp3', '.ogg', '.m4a', '.aac',
             '.wav', '.mp4', '.webm', '.woff', '.woff2', '.zip', '.gz', '.arsc'}
ALIGN_ID = 0xD935  # zipalign's alignment extra field


# ------------------------------------------------------------------------- zip
def build_zip(entries):
    """entries: list of (name, data, store:bool). Stored entries are 4-byte aligned."""
    out = bytearray()
    central = bytearray()
    for name, data, store in entries:
        nb = name.encode('utf-8')
        crc = zlib.crc32(data) & 0xffffffff
        if store:
            method, comp = 0, data
        else:
            c = zlib.compressobj(9, zlib.DEFLATED, -15)
            comp = c.compress(data) + c.flush()
            method = 8
            if len(comp) >= len(data):          # incompressible: store instead
                method, comp, store = 0, data, True
        offset = len(out)
        extra = b''
        if method == 0:
            align = 4
            base = offset + 30 + len(nb)
            pad = (-(base + 6)) % align
            extra = struct.pack('<HHH', ALIGN_ID, 2 + pad, align) + b'\x00' * pad
        flags = 0x0800  # UTF-8 names
        version = 10 if method == 0 else 20
        out += struct.pack('<IHHHHHIIIHH', 0x04034b50, version, flags, method, DOS_TIME,
                           DOS_DATE, crc, len(comp), len(data), len(nb), len(extra))
        out += nb + extra
        if method == 0:
            assert len(out) % 4 == 0, name
        out += comp
        central += struct.pack('<IHHHHHHIIIHHHHHII', 0x02014b50, 20, version, flags, method,
                               DOS_TIME, DOS_DATE, crc, len(comp), len(data), len(nb), 0, 0,
                               0, 0, 0, offset)
        central += nb
    cd_offset = len(out)
    eocd = struct.pack('<IHHHHIIH', 0x06054b50, 0, 0, len(entries), len(entries),
                       len(central), cd_offset, 0)
    return bytes(out), bytes(central), eocd


# ---------------------------------------------------------------------- keys
def load_or_create_key(keydir):
    os.makedirs(keydir, exist_ok=True)
    kp = os.path.join(keydir, 'signing-key.pem')
    cp = os.path.join(keydir, 'signing-cert.der')
    if os.path.exists(kp) and os.path.exists(cp):
        key = serialization.load_pem_private_key(open(kp, 'rb').read(), password=None)
        cert = x509.load_der_x509_certificate(open(cp, 'rb').read())
        return key, cert
    sys.stderr.write('apkbuild: creating a new signing key in %s (keep it!)\n' % keydir)
    key = rsa.generate_private_key(public_exponent=65537, key_size=4096)
    name = x509.Name([
        x509.NameAttribute(NameOID.COMMON_NAME, 'JLPT N2 Master'),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, 'com.min.jlptn2'),
    ])
    start = datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc)
    cert = (x509.CertificateBuilder()
            .subject_name(name).issuer_name(name)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(start)
            .not_valid_after(start + datetime.timedelta(days=365 * 40))
            .sign(key, hashes.SHA512()))
    with open(kp, 'wb') as f:
        f.write(key.private_bytes(serialization.Encoding.PEM,
                                  serialization.PrivateFormat.PKCS8,
                                  serialization.NoEncryption()))
    with open(cp, 'wb') as f:
        f.write(cert.public_bytes(serialization.Encoding.DER))
    return key, cert


# ------------------------------------------------------------------ v2 signing
SIG_RSA_PKCS1_SHA512 = 0x0104   # RSASSA-PKCS1-v1_5 + SHA-512 (API 24+)
V2_BLOCK_ID = 0x7109871a
CHUNK = 1024 * 1024


def lp(b):
    return struct.pack('<I', len(b)) + b


def chunked_digest(sections, h=hashlib.sha512):
    digests = []
    for sec in sections:
        for i in range(0, len(sec), CHUNK):
            part = sec[i:i + CHUNK]
            digests.append(h(b'\xa5' + struct.pack('<I', len(part)) + part).digest())
    return h(b'\x5a' + struct.pack('<I', len(digests)) + b''.join(digests)).digest()


def sign_v2(entries_blob, central, eocd, key, cert):
    digest = chunked_digest([entries_blob, central, eocd])
    cert_der = cert.public_bytes(serialization.Encoding.DER)
    signed_data = (lp(lp(struct.pack('<I', SIG_RSA_PKCS1_SHA512) + lp(digest)))
                   + lp(lp(cert_der))
                   + lp(b''))
    sig = key.sign(signed_data, padding.PKCS1v15(), hashes.SHA512())
    pub = key.public_key().public_bytes(serialization.Encoding.DER,
                                        serialization.PublicFormat.SubjectPublicKeyInfo)
    signer = lp(signed_data) + lp(lp(struct.pack('<I', SIG_RSA_PKCS1_SHA512) + lp(sig))) + lp(pub)
    value = lp(lp(signer))
    pair = struct.pack('<QI', 4 + len(value), V2_BLOCK_ID) + value
    size = len(pair) + 8 + 16
    block = struct.pack('<Q', size) + pair + struct.pack('<Q', size) + b'APK Sig Block 42'
    new_eocd = eocd[:16] + struct.pack('<I', len(entries_blob) + len(block)) + eocd[20:]
    return entries_blob + block + central + new_eocd


# ---------------------------------------------------------------------- main
def walk(root):
    out = []
    for d, dirs, files in os.walk(root):
        dirs.sort()
        for f in sorted(files):
            if f.startswith('.'):
                continue
            full = os.path.join(d, f)
            out.append((os.path.relpath(full, root).replace(os.sep, '/'), full))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--stage', required=True)
    ap.add_argument('--dex', required=True)
    ap.add_argument('--assets', required=True)
    ap.add_argument('--keys', required=True)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()

    def read(p):
        with open(p, 'rb') as f:
            return f.read()

    entries = [('AndroidManifest.xml', read(os.path.join(a.stage, 'AndroidManifest.xml')), False),
               ('classes.dex', read(a.dex), False),
               ('resources.arsc', read(os.path.join(a.stage, 'resources.arsc')), True)]
    for rel, full in walk(os.path.join(a.stage, 'res')):
        ext = os.path.splitext(rel)[1].lower()
        entries.append(('res/' + rel, read(full), ext in STORE_EXT))
    for rel, full in walk(a.assets):
        ext = os.path.splitext(rel)[1].lower()
        entries.append(('assets/www/' + rel, read(full), ext in STORE_EXT))

    blob, central, eocd = build_zip(entries)
    key, cert = load_or_create_key(a.keys)
    apk = sign_v2(blob, central, eocd, key, cert)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    tmp = a.out + '.tmp'
    with open(tmp, 'wb') as f:
        f.write(apk)
    os.replace(tmp, a.out)
    print('apkbuild: wrote %s (%d bytes, %d entries)' % (a.out, len(apk), len(entries)))


if __name__ == '__main__':
    main()
