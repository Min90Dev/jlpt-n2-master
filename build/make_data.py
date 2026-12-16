# Bundle content/*.json into app/www/js/data.js  (window.N2 = {...})
import json, glob, os
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
C = os.path.join(R, 'content')
cur = json.load(open(os.path.join(C, 'curriculum.json')))
units = []
for u in range(1, 61):
    e = {'u': u, 'theme': cur['themes'][str(u)]}
    for a in ['grammar', 'vocab', 'kanji', 'reading', 'talk']:
        d = json.load(open(os.path.join(C, a, 'u%02d.json' % u)))
        d.pop('unit', None)
        e[a] = d
    units.append(e)
out = {'levels': cur['levels'], 'units': units}
s = json.dumps(out, ensure_ascii=False, separators=(',', ':'))
open(os.path.join(R, 'app', 'www', 'js', 'data.js'), 'w').write('window.N2=' + s + ';\n')
print('data.js', len(s.encode()) // 1024, 'KB')
