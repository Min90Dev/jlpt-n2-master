#!/usr/bin/env python3
"""
axml.py - a small aapt replacement (no Android SDK needed).

Compiles
  * AndroidManifest.xml          -> binary AXML
  * res/<type>[-qualifiers]/*.xml -> binary AXML (layout, xml, drawable, mipmap ...)
  * res/<type>[-qualifiers]/*.png -> copied as-is
  * res/values[-qualifiers]/*.xml -> entries in resources.arsc (string, color, dimen, integer, bool)
  * @+id/... found in XML        -> "id" type entries
into a staging folder (AndroidManifest.xml, resources.arsc, res/...) plus R.java.

Framework ids (android:layout_width = 0x010100f4, @android:style/..., ...) are read from a
text file produced by `javap -constants android.R$attr` etc. (see build.sh), so every
framework attribute name resolves to the id the platform really uses.

Usage:
  python3 axml.py --manifest AndroidManifest.xml --res res --framework framework-ids.txt \
                  --package com.example --out stage/ --rjava gen/
"""
import argparse
import os
import re
import struct
import sys
import xml.parsers.expat

ANDROID_NS = 'http://schemas.android.com/apk/res/android'
TOOLS_NS = 'http://schemas.android.com/tools'

# ---- chunk types -------------------------------------------------------------
RES_STRING_POOL_TYPE = 0x0001
RES_TABLE_TYPE = 0x0002
RES_XML_TYPE = 0x0003
RES_XML_START_NAMESPACE_TYPE = 0x0100
RES_XML_END_NAMESPACE_TYPE = 0x0101
RES_XML_START_ELEMENT_TYPE = 0x0102
RES_XML_END_ELEMENT_TYPE = 0x0103
RES_XML_RESOURCE_MAP_TYPE = 0x0180
RES_TABLE_PACKAGE_TYPE = 0x0200
RES_TABLE_TYPE_TYPE = 0x0201
RES_TABLE_TYPE_SPEC_TYPE = 0x0202

# ---- Res_value data types ----------------------------------------------------
TYPE_NULL = 0x00
TYPE_REFERENCE = 0x01
TYPE_ATTRIBUTE = 0x02
TYPE_STRING = 0x03
TYPE_FLOAT = 0x04
TYPE_DIMENSION = 0x05
TYPE_FRACTION = 0x06
TYPE_INT_DEC = 0x10
TYPE_INT_HEX = 0x11
TYPE_INT_BOOLEAN = 0x12
TYPE_INT_COLOR_ARGB8 = 0x1c
TYPE_INT_COLOR_RGB8 = 0x1d
TYPE_INT_COLOR_ARGB4 = 0x1e
TYPE_INT_COLOR_RGB4 = 0x1f

NO_INDEX = 0xFFFFFFFF


class CompileError(Exception):
    pass


# ---- attribute knowledge -----------------------------------------------------
GRAVITY = {
    'top': 0x30, 'bottom': 0x50, 'left': 0x03, 'right': 0x05,
    'center_vertical': 0x10, 'fill_vertical': 0x70,
    'center_horizontal': 0x01, 'fill_horizontal': 0x07,
    'center': 0x11, 'fill': 0x77, 'clip_vertical': 0x80, 'clip_horizontal': 0x08,
    'start': 0x00800003, 'end': 0x00800005,
}
LAYOUT_SIZE = {'match_parent': -1, 'fill_parent': -1, 'wrap_content': -2}

# name -> ('enum'|'flags', {symbol: value})
SYMBOLS = {
    'layout_width': ('enum', LAYOUT_SIZE),
    'layout_height': ('enum', LAYOUT_SIZE),
    'orientation': ('enum', {'horizontal': 0, 'vertical': 1}),
    'gravity': ('flags', GRAVITY),
    'layout_gravity': ('flags', GRAVITY),
    'textStyle': ('flags', {'normal': 0, 'bold': 1, 'italic': 2}),
    'typeface': ('enum', {'normal': 0, 'sans': 1, 'serif': 2, 'monospace': 3}),
    'ellipsize': ('enum', {'none': 0, 'start': 1, 'middle': 2, 'end': 3, 'marquee': 4}),
    'visibility': ('enum', {'visible': 0, 'invisible': 1, 'gone': 2}),
    'resizeMode': ('flags', {'none': 0, 'horizontal': 1, 'vertical': 2}),
    'widgetCategory': ('flags', {'home_screen': 1, 'keyguard': 2, 'searchbox': 4}),
    'widgetFeatures': ('flags', {'reconfigurable': 1, 'hide_from_picker': 2,
                                 'configuration_optional': 4}),
    'shape': ('enum', {'rectangle': 0, 'oval': 1, 'line': 2, 'ring': 3}),
    'configChanges': ('flags', {
        'mcc': 0x1, 'mnc': 0x2, 'locale': 0x4, 'touchscreen': 0x8, 'keyboard': 0x10,
        'keyboardHidden': 0x20, 'navigation': 0x40, 'orientation': 0x80,
        'screenLayout': 0x100, 'uiMode': 0x200, 'screenSize': 0x400,
        'smallestScreenSize': 0x800, 'density': 0x1000, 'layoutDirection': 0x2000,
        'colorMode': 0x4000, 'grammaticalGender': 0x8000,
        'fontWeightAdjustment': 0x10000000, 'fontScale': 0x40000000}),
    'launchMode': ('enum', {'standard': 0, 'singleTop': 1, 'singleTask': 2,
                            'singleInstance': 3, 'singleInstancePerTask': 4}),
    'windowSoftInputMode': ('flags', {
        'stateUnspecified': 0, 'stateUnchanged': 1, 'stateHidden': 2,
        'stateAlwaysHidden': 3, 'stateVisible': 4, 'stateAlwaysVisible': 5,
        'adjustUnspecified': 0x00, 'adjustResize': 0x10, 'adjustPan': 0x20,
        'adjustNothing': 0x30}),
    'screenOrientation': ('enum', {
        'unspecified': -1, 'landscape': 0, 'portrait': 1, 'user': 2, 'behind': 3,
        'sensor': 4, 'nosensor': 5, 'sensorLandscape': 6, 'sensorPortrait': 7,
        'reverseLandscape': 8, 'reversePortrait': 9, 'fullSensor': 10,
        'userLandscape': 11, 'userPortrait': 12, 'fullUser': 13, 'locked': 14}),
    'textAlignment': ('enum', {'inherit': 0, 'gravity': 1, 'textStart': 2, 'textEnd': 3,
                               'center': 4, 'viewStart': 5, 'viewEnd': 6}),
    'importantForAccessibility': ('enum', {'auto': 0, 'yes': 1, 'no': 2,
                                           'noHideDescendants': 4}),
    'installLocation': ('enum', {'auto': 0, 'internalOnly': 1, 'preferExternal': 2}),
    'protectionLevel': ('flags', {'normal': 0, 'dangerous': 1, 'signature': 2}),
}

FMT_STRING = {
    'text', 'hint', 'name', 'value', 'versionName', 'contentDescription', 'fontFamily',
    'tag', 'process', 'taskAffinity', 'permission', 'scheme', 'host', 'path',
    'pathPrefix', 'pathPattern', 'mimeType', 'authorities', 'targetPackage',
    'targetActivity', 'parentActivityName', 'compileSdkVersionCodename', 'label',
    'description', 'summary', 'title',
}
FMT_BOOL = {
    'exported', 'enabled', 'allowBackup', 'supportsRtl', 'hardwareAccelerated',
    'singleLine', 'includeFontPadding', 'clickable', 'focusable', 'debuggable',
    'usesCleartextTraffic', 'extractNativeLibs', 'largeHeap', 'resizeableActivity',
    'excludeFromRecents', 'clipToPadding', 'clipChildren', 'baselineAligned',
    'textAllCaps', 'autoMirrored', 'duplicateParentState', 'required', 'useLevel',
    'stateNotNeeded', 'alwaysRetainTaskState', 'noHistory', 'directBootAware',
    'fullBackupOnly', 'hasCode', 'requestLegacyExternalStorage', 'adjustViewBounds',
    'scrollHorizontally', 'selectAllOnFocus', 'longClickable', 'measureWithLargestChild',
}
FMT_INT = {
    'versionCode', 'minSdkVersion', 'targetSdkVersion', 'maxSdkVersion', 'maxLines',
    'minLines', 'lines', 'updatePeriodMillis', 'targetCellWidth', 'targetCellHeight',
    'maxEms', 'ems', 'minEms', 'compileSdkVersion', 'priority', 'maxLength',
    'initialKeyguardLayout', 'numColumns', 'tileMode', 'angle', 'level', 'max',
    'progress', 'duration', 'startOffset', 'repeatCount',
}
FMT_FLOAT = {
    'layout_weight', 'alpha', 'lineSpacingMultiplier', 'letterSpacing', 'weightSum',
    'centerX', 'centerY', 'innerRadiusRatio', 'thicknessRatio', 'fromAlpha', 'toAlpha',
}
FMT_DIMEN = {
    'textSize', 'padding', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight',
    'paddingStart', 'paddingEnd', 'paddingHorizontal', 'paddingVertical',
    'layout_margin', 'layout_marginTop', 'layout_marginBottom', 'layout_marginLeft',
    'layout_marginRight', 'layout_marginStart', 'layout_marginEnd',
    'layout_marginHorizontal', 'layout_marginVertical',
    'minWidth', 'minHeight', 'maxWidth', 'maxHeight', 'minResizeWidth',
    'minResizeHeight', 'maxResizeWidth', 'maxResizeHeight', 'radius', 'topLeftRadius',
    'topRightRadius', 'bottomLeftRadius', 'bottomRightRadius', 'width', 'height',
    'elevation', 'lineSpacingExtra', 'drawablePadding', 'dashWidth', 'dashGap',
    'innerRadius', 'thickness', 'gradientRadius', 'top', 'bottom', 'left', 'right',
    'start', 'end', 'inset', 'insetLeft', 'insetRight', 'insetTop', 'insetBottom',
}
FMT_COLOR = {
    'color', 'textColor', 'startColor', 'endColor', 'centerColor', 'textColorHint',
    'solidColor', 'textColorLink', 'tint', 'backgroundTint', 'statusBarColor',
    'navigationBarColor', 'colorPrimary', 'colorAccent',
}


def complex_from_float(f, unit):
    """aapt's floatToComplex()."""
    neg = f < 0
    if neg:
        f = -f
    bits = int(f * (1 << 23) + 0.5)
    if (bits & 0x7fffff) == 0:
        radix, shift = 0, 23           # RADIX_23p0
    elif (bits & 0xffffffffff800000) == 0:
        radix, shift = 3, 0            # RADIX_0p23
    elif (bits & 0xffffffff80000000) == 0:
        radix, shift = 2, 8            # RADIX_8p15
    elif (bits & 0xffffff8000000000) == 0:
        radix, shift = 1, 16           # RADIX_16p7
    else:
        radix, shift = 0, 23
    mantissa = (bits >> shift) & 0xffffff
    if neg:
        mantissa = (-mantissa) & 0xffffff
    return (mantissa << 8) | (radix << 4) | unit


DIMEN_UNITS = {'px': 0, 'dp': 1, 'dip': 1, 'sp': 2, 'pt': 3, 'in': 4, 'mm': 5}
DIMEN_RE = re.compile(r'^\s*(-?\d+(?:\.\d+)?|-?\.\d+)\s*(px|dp|dip|sp|pt|in|mm)\s*$')


def parse_dimen(s):
    m = DIMEN_RE.match(s)
    if not m:
        return None
    return complex_from_float(float(m.group(1)), DIMEN_UNITS[m.group(2)])


def parse_color(s):
    s = s.strip()
    if not re.match(r'^#[0-9a-fA-F]+$', s):
        return None
    h = s[1:]
    if len(h) == 3:
        r, g, b = (int(c * 2, 16) for c in h)
        return TYPE_INT_COLOR_RGB4, 0xff000000 | (r << 16) | (g << 8) | b
    if len(h) == 4:
        a, r, g, b = (int(c * 2, 16) for c in h)
        return TYPE_INT_COLOR_ARGB4, (a << 24) | (r << 16) | (g << 8) | b
    if len(h) == 6:
        return TYPE_INT_COLOR_RGB8, 0xff000000 | int(h, 16)
    if len(h) == 8:
        return TYPE_INT_COLOR_ARGB8, int(h, 16)
    return None


def u32(v):
    return v & 0xffffffff


def unescape_string(s, collapse=True):
    """aapt-like string processing: quotes keep whitespace, backslash escapes."""
    out = []
    i = 0
    quoted = False
    pending_space = False
    while i < len(s):
        c = s[i]
        if c == '\\' and i + 1 < len(s):
            n = s[i + 1]
            if pending_space:
                out.append(' ')
                pending_space = False
            out.append({'n': '\n', 't': '\t'}.get(n, n) if n != 'u' else
                       chr(int(s[i + 2:i + 6], 16)))
            i += 6 if n == 'u' else 2
            continue
        if c == '"':
            quoted = not quoted
            i += 1
            continue
        if collapse and not quoted and c in ' \t\r\n':
            pending_space = bool(out)
            i += 1
            continue
        if pending_space:
            out.append(' ')
            pending_space = False
        out.append(c)
        i += 1
    return ''.join(out)


# ---- string pool -------------------------------------------------------------
def _enc_len8(n):
    if n > 0x7fff:
        raise CompileError('string too long for UTF-8 pool')
    if n > 0x7f:
        return bytes([0x80 | (n >> 8), n & 0xff])
    return bytes([n])


def _enc_len16(n):
    if n > 0x7fffffff:
        raise CompileError('string too long')
    if n > 0x7fff:
        return struct.pack('<HH', 0x8000 | (n >> 16), n & 0xffff)
    return struct.pack('<H', n)


def build_string_pool(strings, utf8=True):
    """String pool chunk (no styles), UTF-8 or UTF-16."""
    data = bytearray()
    offsets = []
    for s in strings:
        offsets.append(len(data))
        u16 = s.encode('utf-16-le')
        if utf8:
            b = s.encode('utf-8')
            data += _enc_len8(len(u16) // 2) + _enc_len8(len(b)) + b + b'\x00'
        else:
            data += _enc_len16(len(u16) // 2) + u16 + b'\x00\x00'
    while len(data) % 4:
        data += b'\x00'
    header_size = 28
    strings_start = header_size + 4 * len(strings)
    size = strings_start + len(data)
    out = struct.pack('<HHIIIIII', RES_STRING_POOL_TYPE, header_size, size,
                      len(strings), 0, (1 << 8) if utf8 else 0,
                      strings_start if strings else 0, 0)
    out += b''.join(struct.pack('<I', o) for o in offsets)
    out += data
    return bytes(out)


class Pool:
    def __init__(self):
        self.strings = []
        self.idx = {}

    def add(self, s):
        if s not in self.idx:
            self.idx[s] = len(self.strings)
            self.strings.append(s)
        return self.idx[s]

    def build(self, utf8=True):
        return build_string_pool(self.strings, utf8)


# ---- framework ids -----------------------------------------------------------
def load_framework(path):
    """Parse concatenated `javap -constants android.R$xxx` output."""
    fw = {}
    cur = None
    for line in open(path, encoding='utf-8'):
        m = re.search(r'class android\.R\$(\w+)', line)
        if m:
            cur = m.group(1)
            fw.setdefault(cur, {})
            continue
        m = re.search(r'public static final int (\w+) = (-?\d+);', line)
        if m and cur:
            fw[cur][m.group(1)] = u32(int(m.group(2)))
    if 'attr' not in fw or 'layout_width' not in fw['attr']:
        raise CompileError('framework id file looks wrong: ' + path)
    if fw['attr']['layout_width'] != 0x010100f4:
        raise CompileError('unexpected android:layout_width id')
    return fw


# ---- configurations ----------------------------------------------------------
DENSITIES = {'ldpi': 120, 'mdpi': 160, 'tvdpi': 213, 'hdpi': 240, 'xhdpi': 320,
             'xxhdpi': 480, 'xxxhdpi': 640, 'anydpi': 0xfffe, 'nodpi': 0xffff}
CFG_DENSITY = 0x0100
CFG_VERSION = 0x0400
CFG_UI_MODE = 0x1000
CFG_LOCALE = 0x0004


def make_config(qualifiers):
    """Return (64-byte ResTable_config, change-mask)."""
    cfg = bytearray(64)
    struct.pack_into('<I', cfg, 0, 64)
    mask = 0
    for q in qualifiers:
        if q in DENSITIES:
            struct.pack_into('<H', cfg, 14, DENSITIES[q])
            mask |= CFG_DENSITY
        elif re.match(r'^v\d+$', q):
            struct.pack_into('<H', cfg, 24, int(q[1:]))
            mask |= CFG_VERSION
        elif q == 'night':
            cfg[29] = (cfg[29] & 0x0f) | 0x20
            mask |= CFG_UI_MODE
        elif q == 'notnight':
            cfg[29] = (cfg[29] & 0x0f) | 0x10
            mask |= CFG_UI_MODE
        elif re.match(r'^[a-z]{2}$', q):
            cfg[8:10] = q.encode('ascii')
            mask |= CFG_LOCALE
        elif re.match(r'^r[A-Z]{2}$', q):
            cfg[10:12] = q[1:].encode('ascii')
            mask |= CFG_LOCALE
        else:
            raise CompileError('unsupported resource qualifier: ' + q)
    return bytes(cfg), mask


DEFAULT_CONFIG = make_config([])[0]

TYPE_ORDER = ['attr', 'drawable', 'mipmap', 'layout', 'anim', 'animator', 'xml', 'raw',
              'color', 'dimen', 'string', 'integer', 'bool', 'id']


# ---- resource table model ----------------------------------------------------
class ResTable:
    def __init__(self, package, fw):
        self.package = package
        self.fw = fw
        self.entries = {}          # (type, name) -> list of (cfg, mask, value)
        self.ids = {}              # (type, name) -> id
        self.type_ids = {}

    def declare(self, rtype, name, cfg=None, mask=0, value=None):
        key = (rtype, name)
        lst = self.entries.setdefault(key, [])
        if value is not None:
            for c, _, _ in lst:
                if c == cfg:
                    raise CompileError('duplicate resource %s/%s' % key)
            lst.append((cfg, mask, value))

    def assign_ids(self):
        types = sorted({t for t, _ in self.entries}, key=TYPE_ORDER.index)
        for ti, t in enumerate(types, 1):
            self.type_ids[t] = ti
            names = sorted(n for tt, n in self.entries if tt == t)
            for ei, n in enumerate(names):
                self.ids[(t, n)] = (0x7f << 24) | (ti << 16) | ei

    def lookup(self, rtype, name):
        if (rtype, name) not in self.ids:
            raise CompileError('unknown resource @%s/%s' % (rtype, name))
        return self.ids[(rtype, name)]

    def resolve_ref(self, s):
        """'@type/name', '@android:type/name', '@+id/x', '?android:attr/x', '@null'."""
        if s in ('@null', '@empty'):
            return TYPE_REFERENCE if s == '@null' else TYPE_NULL, 0 if s == '@null' else 1
        m = re.match(r'^([@?])(\+?)(?:([\w.]+):)?(?:(\w+)/)?([\w.]+)$', s)
        if not m:
            raise CompileError('bad reference: ' + s)
        sigil, _plus, pkg, rtype, name = m.groups()
        if sigil == '?' and rtype is None:
            rtype = 'attr'
        if rtype is None:
            raise CompileError('bad reference: ' + s)
        dtype = TYPE_REFERENCE if sigil == '@' else TYPE_ATTRIBUTE
        if pkg == 'android':
            table = self.fw.get(rtype, {})
            key = name.replace('.', '_')
            if key not in table:
                raise CompileError('unknown framework resource ' + s)
            return dtype, table[key]
        if pkg not in (None, self.package):
            raise CompileError('unsupported package in reference ' + s)
        return dtype, self.lookup(rtype, name)

    # -- arsc --
    def build_arsc(self):
        gpool = Pool()
        types = sorted(self.type_ids, key=self.type_ids.get)
        type_pool = Pool()
        for t in types:
            type_pool.add(t)
        key_pool = Pool()
        by_type = {}
        for (t, n), rid in sorted(self.ids.items(), key=lambda kv: kv[1]):
            by_type.setdefault(t, []).append(n)
            key_pool.add(n)

        type_chunks = bytearray()
        for t in types:
            names = by_type[t]
            tid = self.type_ids[t]
            configs = []
            flags = []
            for n in names:
                m = 0
                for cfg, mask, _v in self.entries[(t, n)]:
                    if cfg not in configs:
                        configs.append(cfg)
                    m |= mask
                if not self.entries[(t, n)]:
                    raise CompileError('resource %s/%s referenced but never defined' % (t, n))
                flags.append(m)
            # typeSpec
            spec = struct.pack('<HHI', RES_TABLE_TYPE_SPEC_TYPE, 16, 16 + 4 * len(names))
            spec += struct.pack('<BBHI', tid, 0, len(configs), len(names))
            spec += b''.join(struct.pack('<I', f) for f in flags)
            type_chunks += spec
            # one ResTable_type per configuration
            for cfg in configs:
                offsets = []
                body = bytearray()
                for n in names:
                    val = None
                    for c, _m, v in self.entries[(t, n)]:
                        if c == cfg:
                            val = v
                    if val is None:
                        offsets.append(NO_INDEX)
                        continue
                    offsets.append(len(body))
                    dtype, data = val
                    if dtype == TYPE_STRING:
                        data = gpool.add(data)
                    body += struct.pack('<HHI', 8, 0, key_pool.idx[n])
                    body += struct.pack('<HBBI', 8, 0, dtype, u32(data))
                header_size = 20 + len(cfg)
                entries_start = header_size + 4 * len(names)
                size = entries_start + len(body)
                chunk = struct.pack('<HHI', RES_TABLE_TYPE_TYPE, header_size, size)
                chunk += struct.pack('<BBHII', tid, 0, 0, len(names), entries_start)
                chunk += cfg
                chunk += b''.join(struct.pack('<I', o) for o in offsets)
                chunk += body
                type_chunks += chunk

        tp = type_pool.build(utf8=False)
        kp = key_pool.build(utf8=False)
        pkg_header_size = 288
        name16 = self.package.encode('utf-16-le')[:254]
        name16 += b'\x00' * (256 - len(name16))
        pkg_size = pkg_header_size + len(tp) + len(kp) + len(type_chunks)
        pkg = struct.pack('<HHI', RES_TABLE_PACKAGE_TYPE, pkg_header_size, pkg_size)
        pkg += struct.pack('<I', 0x7f) + name16
        pkg += struct.pack('<IIIII', pkg_header_size, len(types),
                           pkg_header_size + len(tp), len(key_pool.strings), 0)
        assert len(pkg) == pkg_header_size
        pkg += tp + kp + type_chunks

        gp = gpool.build()
        size = 12 + len(gp) + len(pkg)
        return struct.pack('<HHII', RES_TABLE_TYPE, 12, size, 1) + gp + pkg

    def r_java(self):
        out = ['/* AUTO-GENERATED by axml.py. Do not edit. */',
               'package %s;' % self.package, '', 'public final class R {']
        for t in sorted(self.type_ids, key=self.type_ids.get):
            out.append('    public static final class %s {' % t)
            for (tt, n), rid in sorted(self.ids.items(), key=lambda kv: kv[1]):
                if tt == t:
                    out.append('        public static final int %s = 0x%08x;'
                               % (n.replace('.', '_'), rid))
            out.append('    }')
        out.append('}')
        return '\n'.join(out) + '\n'


# ---- XML parsing -------------------------------------------------------------
class Node:
    def __init__(self, ns, name, attrs, line, nsdecls):
        self.ns, self.name, self.attrs, self.line = ns, name, attrs, line
        self.nsdecls = nsdecls      # list of (prefix, uri) declared on this element
        self.children = []
        self.text = ''


def parse_xml(path):
    p = xml.parsers.expat.ParserCreate(namespace_separator=' ')
    root = []
    stack = []
    pending_ns = []

    def split(n):
        if ' ' in n:
            uri, local = n.split(' ', 1)
            return uri, local
        return None, n

    def start_ns(prefix, uri):
        pending_ns.append((prefix, uri))

    def start(name, attrs):
        ns, local = split(name)
        al = []
        for k, v in attrs.items():
            ans, alocal = split(k)
            al.append((ans, alocal, v))
        node = Node(ns, local, al, p.CurrentLineNumber, list(pending_ns))
        pending_ns.clear()
        if stack:
            stack[-1].children.append(node)
        else:
            root.append(node)
        stack.append(node)

    def end(name):
        stack.pop()

    def chars(data):
        if stack:
            stack[-1].text += data

    p.StartNamespaceDeclHandler = start_ns
    p.StartElementHandler = start
    p.EndElementHandler = end
    p.CharacterDataHandler = chars
    with open(path, 'rb') as f:
        p.ParseFile(f)
    return root[0]


def collect_ids(node, table):
    for ans, alocal, v in node.attrs:
        if v.startswith('@+id/'):
            table.declare('id', v[5:])
    for c in node.children:
        collect_ids(c, table)


# ---- binary XML writer -------------------------------------------------------
class AxmlWriter:
    def __init__(self, table, fw, path):
        self.table = table
        self.fw = fw
        self.path = path
        self.attr_names = []      # android attribute names with ids, pool order
        self.attr_ids = []
        self.attr_idx = {}
        self.pool = Pool()
        self.events = []

    def warn(self, msg):
        sys.stderr.write('axml: warning: %s: %s\n' % (self.path, msg))

    def compile_value(self, ns, name, raw):
        """-> (keep_raw_string, dtype, data)"""
        v = raw.strip() if not (ns == ANDROID_NS and name in FMT_STRING) else raw
        if v.startswith('@') or v.startswith('?'):
            dtype, data = self.table.resolve_ref(v.strip())
            return False, dtype, data
        if ns != ANDROID_NS:
            return True, TYPE_STRING, None
        if name in SYMBOLS:
            kind, table = SYMBOLS[name]
            parts = [x.strip() for x in v.split('|')]
            if all(x in table for x in parts):
                val = 0
                for x in parts:
                    val |= table[x]
                return False, (TYPE_INT_HEX if kind == 'flags' else TYPE_INT_DEC), val
            d = parse_dimen(v)
            if d is not None:
                return False, TYPE_DIMENSION, d
            raise CompileError('%s: bad value %r for android:%s' % (self.path, raw, name))
        if name in FMT_STRING:
            return True, TYPE_STRING, None
        if name in FMT_BOOL:
            if v not in ('true', 'false'):
                raise CompileError('%s: android:%s needs true/false' % (self.path, name))
            return False, TYPE_INT_BOOLEAN, 0xffffffff if v == 'true' else 0
        if name in FMT_INT:
            return False, TYPE_INT_HEX if v.lower().startswith('0x') else TYPE_INT_DEC, int(v, 0)
        if name in FMT_FLOAT:
            return False, TYPE_FLOAT, struct.unpack('<I', struct.pack('<f', float(v)))[0]
        if name in FMT_DIMEN:
            d = parse_dimen(v)
            if d is None:
                raise CompileError('%s: android:%s needs a dimension, got %r'
                                   % (self.path, name, raw))
            return False, TYPE_DIMENSION, d
        c = parse_color(v)
        if c is not None:
            return False, c[0], c[1]
        if name in FMT_COLOR:
            raise CompileError('%s: android:%s needs a color' % (self.path, name))
        # unknown android attribute: best effort guess
        self.warn('unknown attribute format android:%s, guessing' % name)
        if v in ('true', 'false'):
            return False, TYPE_INT_BOOLEAN, 0xffffffff if v == 'true' else 0
        d = parse_dimen(v)
        if d is not None:
            return False, TYPE_DIMENSION, d
        if re.match(r'^-?\d+$', v):
            return False, TYPE_INT_DEC, int(v)
        return True, TYPE_STRING, None

    def attr_name_index(self, ns, name):
        if ns == ANDROID_NS:
            if name not in self.fw['attr']:
                raise CompileError('%s: unknown attribute android:%s' % (self.path, name))
            return ('A', name)
        return ('S', name)

    def compile(self, root):
        # first pass: gather android attribute names to place them first in the pool
        def walk(n):
            for ans, alocal, _v in n.attrs:
                if ans == ANDROID_NS:
                    if alocal not in self.fw['attr']:
                        raise CompileError('%s: unknown attribute android:%s'
                                           % (self.path, alocal))
                    rid = self.fw['attr'][alocal]
                    if alocal not in self.attr_idx:
                        self.attr_idx[alocal] = rid
            for c in n.children:
                walk(c)
        walk(root)
        ordered = sorted(self.attr_idx.items(), key=lambda kv: kv[1])
        # pool: android attr names first (one entry each, matching the resource map)
        names_first = [n for n, _ in ordered]
        res_map = [rid for _, rid in ordered]
        attr_pool_index = {n: i for i, n in enumerate(names_first)}
        other = Pool()

        def sidx(s):
            return len(names_first) + other.add(s)

        body = bytearray()

        def emit_node(n, nsmap):
            decls = [(p, u) for p, u in n.nsdecls if u != TOOLS_NS]
            for prefix, uri in decls:
                body.extend(struct.pack('<HHIII', RES_XML_START_NAMESPACE_TYPE, 16, 24,
                                        n.line, NO_INDEX))
                body.extend(struct.pack('<II', sidx(prefix or ''), sidx(uri)))
            attrs = []
            for ans, alocal, v in n.attrs:
                if ans == TOOLS_NS:
                    continue
                keep_raw, dtype, data = self.compile_value(ans, alocal, v)
                if ans == ANDROID_NS:
                    name_i = attr_pool_index[alocal]
                    sort_key = (0, self.fw['attr'][alocal])
                else:
                    name_i = sidx(alocal)
                    sort_key = (1, alocal)
                ns_i = sidx(ans) if ans else NO_INDEX
                if dtype == TYPE_STRING:
                    sval = unescape_string(v, collapse=False) if ans == ANDROID_NS else v
                    raw_i = sidx(sval)
                    data = raw_i
                else:
                    raw_i = NO_INDEX
                attrs.append((sort_key, ns_i, name_i, raw_i, dtype, data, alocal, ans))
            attrs.sort(key=lambda a: a[0])
            id_index = class_index = style_index = 0
            for i, a in enumerate(attrs, 1):
                if a[7] == ANDROID_NS and a[6] == 'id':
                    id_index = i
                if a[7] is None and a[6] == 'class':
                    class_index = i
                if a[7] is None and a[6] == 'style':
                    style_index = i
            el_ns = sidx(n.ns) if n.ns else NO_INDEX
            el_name = sidx(n.name)
            size = 16 + 20 + 20 * len(attrs)
            body.extend(struct.pack('<HHIII', RES_XML_START_ELEMENT_TYPE, 16, size,
                                    n.line, NO_INDEX))
            body.extend(struct.pack('<IIHHHHHH', el_ns, el_name, 20, 20, len(attrs),
                                    id_index, class_index, style_index))
            for a in attrs:
                _k, ns_i, name_i, raw_i, dtype, data, _l, _ns = a
                body.extend(struct.pack('<IIIHBBI', ns_i, name_i, raw_i, 8, 0, dtype,
                                        u32(data)))
            if n.text.strip() and not n.children:
                self.warn('text content in <%s> ignored' % n.name)
            for c in n.children:
                emit_node(c, nsmap)
            body.extend(struct.pack('<HHIII', RES_XML_END_ELEMENT_TYPE, 16, 24,
                                    n.line, NO_INDEX))
            body.extend(struct.pack('<II', el_ns, el_name))
            for prefix, uri in reversed(decls):
                body.extend(struct.pack('<HHIII', RES_XML_END_NAMESPACE_TYPE, 16, 24,
                                        n.line, NO_INDEX))
                body.extend(struct.pack('<II', sidx(prefix or ''), sidx(uri)))

        emit_node(root, {})
        pool = build_string_pool(names_first + other.strings, utf8=False)
        rmap = struct.pack('<HHI', RES_XML_RESOURCE_MAP_TYPE, 8, 8 + 4 * len(res_map))
        rmap += b''.join(struct.pack('<I', r) for r in res_map)
        size = 8 + len(pool) + len(rmap) + len(body)
        return struct.pack('<HHI', RES_XML_TYPE, 8, size) + pool + rmap + bytes(body)


# ---- values/*.xml ------------------------------------------------------------
def parse_values(path, table, cfg, mask):
    root = parse_xml(path)
    if root.name != 'resources':
        raise CompileError(path + ': root must be <resources>')
    for el in root.children:
        attrs = {k: v for ns, k, v in el.attrs if ns is None}
        name = attrs.get('name')
        if not name:
            raise CompileError('%s:%d: missing name' % (path, el.line))
        text = el.text
        if el.children:
            raise CompileError('%s:%d: markup inside <%s> is not supported'
                               % (path, el.line, el.name))
        t = el.name
        if t == 'string':
            table.declare('string', name, cfg, mask, ('pending-string', unescape_string(text)))
        elif t == 'color':
            table.declare('color', name, cfg, mask, ('pending', text.strip()))
        elif t == 'dimen':
            table.declare('dimen', name, cfg, mask, ('pending', text.strip()))
        elif t == 'integer':
            table.declare('integer', name, cfg, mask, (TYPE_INT_DEC, int(text.strip(), 0)))
        elif t == 'bool':
            table.declare('bool', name, cfg, mask,
                          (TYPE_INT_BOOLEAN, 0xffffffff if text.strip() == 'true' else 0))
        elif t == 'item' and attrs.get('type') == 'id':
            table.declare('id', name)
        else:
            raise CompileError('%s:%d: unsupported value type <%s>' % (path, el.line, t))


def finalize_values(table):
    for key, lst in table.entries.items():
        for i, (cfg, mask, val) in enumerate(lst):
            if val[0] == 'pending-string':
                lst[i] = (cfg, mask, (TYPE_STRING, val[1]))
            elif val[0] == 'pending':
                s = val[1]
                if s.startswith('@') or s.startswith('?'):
                    lst[i] = (cfg, mask, table.resolve_ref(s))
                elif key[0] == 'color':
                    c = parse_color(s)
                    if c is None:
                        raise CompileError('bad color %s for %s' % (s, key))
                    lst[i] = (cfg, mask, c)
                else:
                    d = parse_dimen(s)
                    if d is None:
                        raise CompileError('bad dimen %s for %s' % (s, key))
                    lst[i] = (cfg, mask, (TYPE_DIMENSION, d))
        if key[0] == 'id' and not lst:
            lst.append((DEFAULT_CONFIG, 0, (TYPE_INT_BOOLEAN, 0)))


# ---- driver ------------------------------------------------------------------
FILE_TYPES = {'drawable', 'mipmap', 'layout', 'xml', 'raw', 'anim', 'animator', 'color'}


def compile_all(manifest, res_dir, fw_path, package, out_dir, rjava_dir):
    fw = load_framework(fw_path)
    table = ResTable(package, fw)
    xml_files = []      # (src path, apk path)
    raw_files = []
    # pass 1: declare everything
    for d in sorted(os.listdir(res_dir)):
        full = os.path.join(res_dir, d)
        if not os.path.isdir(full) or d.startswith('.'):
            continue
        parts = d.split('-')
        rtype, quals = parts[0], parts[1:]
        cfg, mask = make_config(quals)
        for f in sorted(os.listdir(full)):
            if f.startswith('.'):
                continue
            src = os.path.join(full, f)
            if rtype == 'values':
                parse_values(src, table, cfg, mask)
                continue
            if rtype not in FILE_TYPES:
                raise CompileError('unsupported resource dir ' + d)
            base, ext = f.split('.', 1) if '.' in f else (f, '')
            if not re.match(r'^[a-z][a-z0-9_]*$', base):
                raise CompileError('bad resource file name ' + src)
            apk_path = 'res/%s/%s' % (d, f)
            table.declare(rtype, base, cfg, mask, (TYPE_STRING, apk_path))
            if ext == 'xml':
                node = parse_xml(src)
                collect_ids(node, table)
                xml_files.append((src, apk_path, node))
            else:
                raw_files.append((src, apk_path))
    mnode = parse_xml(manifest)
    table.assign_ids()
    finalize_values(table)

    os.makedirs(out_dir, exist_ok=True)
    for src, apk_path, node in xml_files:
        data = AxmlWriter(table, fw, src).compile(node)
        dst = os.path.join(out_dir, apk_path)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(dst, 'wb') as fh:
            fh.write(data)
    for src, apk_path in raw_files:
        dst = os.path.join(out_dir, apk_path)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(src, 'rb') as a, open(dst, 'wb') as b:
            b.write(a.read())
    pkg_attr = [v for ns, k, v in mnode.attrs if ns is None and k == 'package']
    if pkg_attr != [package]:
        raise CompileError('manifest package must be ' + package)
    with open(os.path.join(out_dir, 'AndroidManifest.xml'), 'wb') as fh:
        fh.write(AxmlWriter(table, fw, manifest).compile(mnode))
    with open(os.path.join(out_dir, 'resources.arsc'), 'wb') as fh:
        fh.write(table.build_arsc())
    rdir = os.path.join(rjava_dir, *package.split('.'))
    os.makedirs(rdir, exist_ok=True)
    with open(os.path.join(rdir, 'R.java'), 'w', encoding='utf-8') as fh:
        fh.write(table.r_java())
    return table


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--manifest', required=True)
    ap.add_argument('--res', required=True)
    ap.add_argument('--framework', required=True)
    ap.add_argument('--package', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--rjava', required=True)
    a = ap.parse_args()
    try:
        t = compile_all(a.manifest, a.res, a.framework, a.package, a.out, a.rjava)
    except CompileError as e:
        sys.stderr.write('axml: error: %s\n' % e)
        sys.exit(1)
    print('axml: %d resources in %d types' % (len(t.ids), len(t.type_ids)))


if __name__ == '__main__':
    main()
