#!/usr/bin/env python3
"""
verify.py - offline sanity checks for the built APK (no device / SDK needed).

  PYTHONPATH=build/venv/site-packages python3 build/verify.py dist/jlpt-n2.apk

1. zip: CRCs, every STORED entry 4-byte aligned, resources.arsc stored
2. APK Signature Scheme v2: independent re-implementation of the verifier
   (block layout, content digest, RSA signature, cert/public key match)
3. strict structural walk of every binary XML + resources.arsc chunk
4. androguard: manifest, resources, dex
5. apksigtool (third-party v2 verifier), if importable
"""
import hashlib
import io
import os
import re
import struct
import sys
import zipfile

FAIL = []
NOTES = []


def check(cond, msg):
    if cond:
        print('  ok   ' + msg)
    else:
        print('  FAIL ' + msg)
        FAIL.append(msg)
    return cond


# ------------------------------------------------------------------- 1. zip
def zip_checks(path, raw):
    print('[zip]')
    z = zipfile.ZipFile(path)
    check(z.testzip() is None, 'all CRCs match')
    names = z.namelist()
    check(len(names) == len(set(names)), 'no duplicate entries')
    for req in ('AndroidManifest.xml', 'classes.dex', 'resources.arsc', 'assets/www/index.html'):
        check(req in names, 'contains ' + req)
    bad = []
    for info in z.infolist():
        off = info.header_offset
        n, e = struct.unpack('<HH', raw[off + 26:off + 30])
        data_off = off + 30 + n + e
        if info.compress_type == zipfile.ZIP_STORED and data_off % 4:
            bad.append(info.filename)
        if info.filename == 'resources.arsc':
            check(info.compress_type == zipfile.ZIP_STORED, 'resources.arsc is STORED')
            check(data_off % 4 == 0, 'resources.arsc data offset %d is 4-aligned' % data_off)
    check(not bad, 'all stored entries 4-byte aligned %s' % (bad or ''))
    check(not any(n.startswith('META-INF/') for n in names), 'no v1 META-INF (v2-only, minSdk 24)')
    return z


# --------------------------------------------------------------- 2. v2 sig
def v2_verify(raw):
    print('[signature v2]')
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding
    eocd = raw.rfind(b'PK\x05\x06')
    check(eocd == len(raw) - 22, 'EOCD at end, no comment')
    cd_size, cd_off = struct.unpack('<II', raw[eocd + 12:eocd + 20])
    check(cd_off + cd_size == eocd, 'central directory directly before EOCD')
    check(raw[cd_off - 16:cd_off] == b'APK Sig Block 42', 'APK Signing Block magic')
    size2 = struct.unpack('<Q', raw[cd_off - 24:cd_off - 16])[0]
    start = cd_off - size2 - 8
    size1 = struct.unpack('<Q', raw[start:start + 8])[0]
    check(size1 == size2, 'signing block size fields agree')
    pairs = raw[start + 8:cd_off - 24]
    i = 0
    v2 = None
    ids = []
    while i < len(pairs):
        ln = struct.unpack('<Q', pairs[i:i + 8])[0]
        pid = struct.unpack('<I', pairs[i + 8:i + 12])[0]
        ids.append(hex(pid))
        if pid == 0x7109871a:
            v2 = pairs[i + 12:i + 8 + ln]
        i += 8 + ln
    check(i == len(pairs), 'id-value pairs parse exactly')
    if not check(v2 is not None, 'v2 block present (ids %s)' % ids):
        return

    def lp(b, o):
        n = struct.unpack('<I', b[o:o + 4])[0]
        return b[o + 4:o + 4 + n], o + 4 + n

    signers, _ = lp(v2, 0)
    signer, o = lp(signers, 0)
    check(o == len(signers), 'exactly one signer')
    signed_data, o2 = lp(signer, 0)
    sigs, o2 = lp(signer, o2)
    pub_der, o2 = lp(signer, o2)
    digests, p = lp(signed_data, 0)
    certs, p = lp(signed_data, p)
    d0, _ = lp(digests, 0)
    algo = struct.unpack('<I', d0[:4])[0]
    digest, _ = lp(d0, 4)
    c0, _ = lp(certs, 0)
    s0, _ = lp(sigs, 0)
    salgo = struct.unpack('<I', s0[:4])[0]
    sig, _ = lp(s0, 4)
    check(algo == salgo and algo in (0x0103, 0x0104), 'algorithm 0x%04x (RSA PKCS#1 v1.5)' % algo)
    h = hashes.SHA512() if algo == 0x0104 else hashes.SHA256()
    hl = hashlib.sha512 if algo == 0x0104 else hashlib.sha256
    cert = x509.load_der_x509_certificate(c0)
    pub = serialization.load_der_public_key(pub_der)
    check(cert.public_key().public_bytes(serialization.Encoding.DER,
                                         serialization.PublicFormat.SubjectPublicKeyInfo)
          == pub_der, 'certificate public key == signer public key')
    try:
        pub.verify(sig, signed_data, padding.PKCS1v15(), h)
        check(True, 'RSA signature over signed-data verifies')
    except Exception as e:
        check(False, 'RSA signature verifies (%s)' % e)
    # content digest: entries | central dir | EOCD with cd offset -> signing block start
    eocd_bytes = bytearray(raw[eocd:])
    struct.pack_into('<I', eocd_bytes, 16, start)
    chunks = []
    for sec in (raw[:start], raw[cd_off:eocd], bytes(eocd_bytes)):
        for k in range(0, len(sec), 1 << 20):
            part = sec[k:k + (1 << 20)]
            chunks.append(hl(b'\xa5' + struct.pack('<I', len(part)) + part).digest())
    top = hl(b'\x5a' + struct.pack('<I', len(chunks)) + b''.join(chunks)).digest()
    check(top == digest, 'content digest matches APK contents')
    fp = hashlib.sha256(c0).hexdigest()
    print('       cert: %s, SHA-256 %s' % (cert.subject.rfc4514_string(), fp))
    print('       key: RSA %d bits, valid until %s' % (pub.key_size, cert.not_valid_after_utc.date()))


# ------------------------------------------------------ 3. strict chunks
def pool_strings(b, off):
    typ, hs, size, count, scount, flags, sstart, ystart = struct.unpack('<HHIIIIII',
                                                                        b[off:off + 28])
    assert typ == 1 and hs == 28, 'bad string pool header'
    utf8 = bool(flags & 0x100)
    out = []
    for i in range(count):
        so = struct.unpack('<I', b[off + 28 + 4 * i:off + 32 + 4 * i])[0]
        p = off + sstart + so
        assert p < off + size, 'string offset out of range'
        if utf8:
            n = b[p]
            p += 1
            if n & 0x80:
                p += 1
            n2 = b[p]
            p += 1
            if n2 & 0x80:
                n2 = ((n2 & 0x7f) << 8) | b[p]
                p += 1
            s = b[p:p + n2].decode('utf-8')
            assert b[p + n2] == 0, 'missing NUL'
        else:
            n = struct.unpack('<H', b[p:p + 2])[0]
            p += 2
            if n & 0x8000:
                n = ((n & 0x7fff) << 16) | struct.unpack('<H', b[p:p + 2])[0]
                p += 2
            s = b[p:p + 2 * n].decode('utf-16-le')
            assert b[p + 2 * n:p + 2 * n + 2] == b'\0\0', 'missing NUL16'
        out.append(s)
    return out, size


def strict_xml(name, b):
    typ, hs, size = struct.unpack('<HHI', b[:8])
    assert typ == 3 and hs == 8 and size == len(b), 'bad XML header'
    off = 8
    strings, psize = pool_strings(b, off)
    off += psize
    resmap = []
    depth = 0
    ns_depth = 0
    nelem = 0
    while off < len(b):
        ctyp, chs, csize = struct.unpack('<HHI', b[off:off + 8])
        assert csize >= chs and off + csize <= len(b), 'chunk overflow'
        if ctyp == 0x0180:
            resmap = list(struct.unpack('<%dI' % ((csize - 8) // 4), b[off + 8:off + csize]))
            assert len(resmap) <= len(strings)
        elif ctyp == 0x0100:
            assert chs == 16 and csize == 24
            ns_depth += 1
        elif ctyp == 0x0101:
            ns_depth -= 1
        elif ctyp == 0x0102:
            assert chs == 16
            ns_, nm, astart, asize, acount, idi, cli, sti = struct.unpack(
                '<IIHHHHHH', b[off + 16:off + 36])
            assert astart == 20 and asize == 20 and csize == 36 + 20 * acount
            last = -1
            for k in range(acount):
                a = off + 36 + 20 * k
                ans, anm, araw, vs, r0, dt, data = struct.unpack('<IIIHBBI', b[a:a + 20])
                assert vs == 8 and anm < len(strings)
                rid = resmap[anm] if anm < len(resmap) else None
                if rid is not None:
                    assert rid > last, 'attributes not sorted by resource id in <%s>' % strings[nm]
                    last = rid
                if dt == 3:
                    assert data < len(strings) and araw == data
            depth += 1
            nelem += 1
        elif ctyp == 0x0103:
            depth -= 1
        else:
            raise AssertionError('unknown chunk 0x%x' % ctyp)
        off += csize
    assert depth == 0 and ns_depth == 0, 'unbalanced elements'
    return nelem, resmap, strings


def strict_arsc(b):
    typ, hs, size, npkg = struct.unpack('<HHII', b[:12])
    assert typ == 2 and hs == 12 and size == len(b) and npkg == 1
    gstrings, gsize = pool_strings(b, 12)
    off = 12 + gsize
    ptyp, phs, psize, pid = struct.unpack('<HHII', b[off:off + 12])
    assert ptyp == 0x200 and phs == 288 and off + psize == len(b) and pid == 0x7f
    pname = b[off + 12:off + 268].decode('utf-16-le').rstrip('\0')
    tstr_off, last_type, kstr_off, last_key = struct.unpack('<IIII', b[off + 268:off + 284])
    types, ts = pool_strings(b, off + tstr_off)
    keys, ks = pool_strings(b, off + kstr_off)
    p = off + kstr_off + ks
    seen = {}
    while p < off + psize:
        ctyp, chs, csize = struct.unpack('<HHI', b[p:p + 8])
        assert p + csize <= off + psize
        if ctyp == 0x202:
            tid, _, _, cnt = struct.unpack('<BBHI', b[p + 8:p + 16])
            assert csize == 16 + 4 * cnt
            seen.setdefault(types[tid - 1], {'count': cnt, 'configs': 0})
        elif ctyp == 0x201:
            tid, fl, _, cnt, estart = struct.unpack('<BBHII', b[p + 8:p + 20])
            cfgsize = struct.unpack('<I', b[p + 20:p + 24])[0]
            assert chs == 20 + cfgsize and estart == chs + 4 * cnt
            for k in range(cnt):
                eo = struct.unpack('<I', b[p + chs + 4 * k:p + chs + 4 * k + 4])[0]
                if eo == 0xffffffff:
                    continue
                e = p + estart + eo
                esz, efl, key = struct.unpack('<HHI', b[e:e + 8])
                vs, _, dt, data = struct.unpack('<HBBI', b[e + 8:e + 16])
                assert esz == 8 and vs == 8 and key < len(keys)
                if dt == 3:
                    assert data < len(gstrings)
            seen[types[tid - 1]]['configs'] += 1
        else:
            raise AssertionError('unknown arsc chunk 0x%x' % ctyp)
        p += csize
    return pname, seen, gstrings


def strict_checks(z):
    print('[binary resources: strict structure]')
    xmls = [n for n in z.namelist() if n.endswith('.xml') and
            (n == 'AndroidManifest.xml' or n.startswith('res/'))]
    for n in xmls:
        try:
            ne, rm, _s = strict_xml(n, z.read(n))
            check(True, '%s (%d elements, %d attr ids)' % (n, ne, len(rm)))
        except Exception as e:
            check(False, '%s: %s' % (n, e))
    try:
        pname, seen, gs = strict_arsc(z.read('resources.arsc'))
        check(pname == 'com.min.jlptn2', 'resources.arsc package %s' % pname)
        print('       types: ' + ', '.join('%s(%d entries, %d cfg)' % (t, v['count'], v['configs'])
                                          for t, v in seen.items()))
        for n in gs:
            if n.startswith('res/'):
                check(n in z.namelist(), 'arsc file reference %s exists in zip' % n)
    except Exception as e:
        check(False, 'resources.arsc structure: %s' % e)


# ---------------------------------------------------------- 4. androguard
def androguard_checks(path, z):
    print('[androguard]')
    try:
        from loguru import logger
        logger.remove()
    except Exception:
        pass
    from androguard.core.apk import APK
    from androguard.core.axml import AXMLPrinter
    a = APK(path)
    check(a.is_valid_APK(), 'is_valid_APK')
    check(a.get_package() == 'com.min.jlptn2', 'package com.min.jlptn2')
    check(str(a.get_androidversion_code()) == '1', 'versionCode 1')
    check(a.get_androidversion_name() == '1.0', 'versionName 1.0')
    check(str(a.get_min_sdk_version()) == '24', 'minSdk 24')
    check(str(a.get_target_sdk_version()) == '34', 'targetSdk 34')
    check(a.get_app_name() == 'JLPT N2 마스터', 'app label resolves to "%s"' % a.get_app_name())
    perms = a.get_permissions()
    check('android.permission.INTERNET' not in perms, 'no INTERNET permission (perms=%s)' % perms)
    check(a.get_main_activity() == 'com.min.jlptn2.MainActivity',
          'launcher activity %s' % a.get_main_activity())
    check('com.min.jlptn2.ReviewWidget' in a.get_receivers(), 'ReviewWidget receiver declared')
    check(a.is_signed_v2(), 'androguard sees a v2 signature')
    icon = a.get_app_icon()
    check(icon is not None and icon.startswith('res/mipmap'), 'app icon resolves (%s)' % icon)

    man = AXMLPrinter(z.read('AndroidManifest.xml')).get_xml().decode()
    check('android:exported="true"' in man, 'manifest decodes, exported set')
    check('android.appwidget.provider' in man, 'widget meta-data present')

    rp = a.get_android_resources()
    pk = 'com.min.jlptn2'
    rjava = open(os.path.join(os.path.dirname(__file__), 'out/gen/com/min/jlptn2/R.java')).read()
    ids = re.findall(r'class (\w+) \{|int (\w+) = (0x[0-9a-f]+);', rjava)
    cur = None
    bad = []
    n = 0
    for cls, name, val in ids:
        if cls:
            cur = cls
            continue
        rid = int(val, 16)
        try:
            got = rp.get_resource_xml_name(rid, pk)
        except Exception as e:
            got = str(e)
        n += 1
        if got not in ('@%s:%s/%s' % (pk, cur, name), '@%s/%s' % (cur, name)):
            bad.append((cur, name, got))
    check(not bad, 'all %d R.java ids resolve to the right name in resources.arsc %s'
          % (n, bad[:3] or ''))
    s = rp.get_string(pk, 'widget_desc')
    check(s is not None and '복습' in s[1], 'string/widget_desc = %r' % (s and s[1]))

    lay = AXMLPrinter(z.read('res/layout/widget_review.xml')).get_xml().decode()
    check('android:layout_width="-1"' in lay or 'match_parent' in lay or
          'layout_width="-1' in lay, 'layout decodes (layout_width match_parent)')
    info = AXMLPrinter(z.read('res/xml/review_widget_info.xml')).get_xml().decode()
    check('updatePeriodMillis="1800000"' in info, 'widget info decodes (updatePeriodMillis)')
    print('       widget info: ' + re.sub(r'\s+', ' ', info.split('<appwidget-provider', 1)[1])[:400])

    from androguard.core.dex import DEX
    d = DEX(z.read('classes.dex'))
    cls = {c.get_name() for c in d.get_classes()}
    for c in ('Lcom/min/jlptn2/MainActivity;', 'Lcom/min/jlptn2/Bridge;',
              'Lcom/min/jlptn2/ReviewWidget;', 'Lcom/min/jlptn2/R$layout;'):
        check(c in cls, 'dex has ' + c)
    bridge = [m for c in d.get_classes() if c.get_name() == 'Lcom/min/jlptn2/Bridge;'
              for m in c.get_methods()]
    names = sorted({m.get_name() for m in bridge})
    for m in ('load', 'save', 'ttsReady', 'ttsStatus', 'speak', 'speakSeq', 'stopTts',
              'openTtsSettings', 'installTtsData', 'updateWidget'):
        check(m in names, 'Bridge.%s present' % m)
    # every public Bridge method must carry a runtime-visible @JavascriptInterface
    raw = z.read('classes.dex')
    bc = [c for c in d.get_classes() if c.get_name() == 'Lcom/min/jlptn2/Bridge;'][0]
    annotated = set()
    o = bc.annotations_off
    if o:
        _ca, fs, ms, _ps = struct.unpack_from('<4I', raw, o)
        p = o + 16 + 8 * fs
        for k in range(ms):
            midx, aoff = struct.unpack_from('<2I', raw, p + 8 * k)
            n = struct.unpack_from('<I', raw, aoff)[0]
            for j in range(n):
                ioff = struct.unpack_from('<I', raw, aoff + 4 + 4 * j)[0]
                vis = raw[ioff]
                tidx, sh, q = 0, 0, ioff + 1
                while True:
                    x = raw[q]
                    q += 1
                    tidx |= (x & 0x7f) << sh
                    sh += 7
                    if not x & 0x80:
                        break
                if vis == 1 and d.CM.get_type(tidx) == 'Landroid/webkit/JavascriptInterface;':
                    annotated.add(d.get_cm_method(midx)[1])
    public = {m.get_name() for m in bc.get_methods()
              if 'public' in m.get_access_flags_string() and m.get_name() != '<init>'}
    check(public and public == annotated,
          '@JavascriptInterface (runtime) on all %d public Bridge methods %s'
          % (len(public), sorted(public - annotated) or ''))
    print('       bridge: ' + ', '.join(sorted(annotated)))
    print('       dex: %d classes, header version %s' % (len(cls), raw[4:7]))


# ----------------------------------------------------------- 5. apksigtool
def apksigtool_check(path):
    print('[apksigtool]')
    import subprocess
    r = subprocess.run([sys.executable, '-m', 'apksigtool', 'verify', path],
                       capture_output=True, text=True, env=dict(os.environ))
    out = (r.stdout + r.stderr).strip().replace('\n', ' | ')
    check(r.returncode == 0 and 'v2 verified' in r.stdout,
          'third-party apksigtool verify: %s' % out)


def main():
    path = sys.argv[1]
    raw = open(path, 'rb').read()
    print('verifying %s (%d bytes)' % (path, len(raw)))
    z = zip_checks(path, raw)
    v2_verify(raw)
    strict_checks(z)
    androguard_checks(path, z)
    apksigtool_check(path)
    for n in NOTES:
        print('note: ' + n)
    if FAIL:
        print('\n%d check(s) FAILED' % len(FAIL))
        sys.exit(1)
    print('\nall checks passed')


if __name__ == '__main__':
    main()
