"""Builds the server's puzzle bank from the Reasoning Edition source file:
private/puzzles.json (with solutions; bundled into the server function only, never served).

Run: python3 -I tools/build_assets.py path/to/puzzles.json

Each puzzle places the items of 1-3 categories into ordered slots (every category uses each slot once). Clues are formal
constraints ({kind, vars, value, text}); vars are "category:item" keys and values are 0-based slot indexes.
This script checks the numbering, tiers, solution shape and that the stored solution satisfies every clue;
`npm test` also checks (by search) that every puzzle has exactly one solution.
"""
import json, sys
from pathlib import Path

if len(sys.argv) != 2:
    sys.exit('usage: build_assets.py path/to/puzzles.json')
src = Path(sys.argv[1])
root = Path(__file__).resolve().parent.parent
TIERS = [('Foundation', 1, 35, 240), ('Advanced', 36, 70, 420), ('Elite', 71, 100, 600)]
KINDS = {'is', 'not', 'either', 'before', 'next', 'adjacent', 'same', 'gap', 'between', 'xor', 'iff', 'if'}


def holds(c, a):
    v = [a[x] for x in c['vars']]; k, val = c['kind'], c.get('value')
    return {'is': lambda: v[0] == val, 'not': lambda: v[0] != val, 'either': lambda: v[0] in val, 'before': lambda: v[0] < v[1],
            'next': lambda: v[1] == v[0] + 1, 'adjacent': lambda: abs(v[0] - v[1]) == 1, 'same': lambda: v[0] == v[1],
            'gap': lambda: abs(v[0] - v[1]) == val, 'between': lambda: min(v[0], v[2]) < v[1] < max(v[0], v[2]),
            'xor': lambda: (v[0] == val[0]) != (v[1] == val[1]), 'iff': lambda: (v[0] == val[0]) == (v[1] == val[1]),
            'if': lambda: v[0] != val[0] or v[1] == val[1]}[k]()


bank = json.loads(src.read_text())['puzzles']
assert [p['id'] for p in bank] == list(range(1, 101)), 'puzzles must be numbered 1-100'
out = []
for p in bank:
    n = p['id']; tier = next(t for t in TIERS if t[1] <= n <= t[2]); size = p['size']
    assert p['tier'] == tier[0], f'puzzle {n}: tier {p["tier"]} does not match {tier[0]}'
    assert len(p['slots']) == size and 1 <= len(p['categories']) <= 3, f'puzzle {n}: bad shape'
    keys = [f'{c}:{i}' for c, cat in enumerate(p['categories']) for i in range(len(cat['values']))]
    assert all(len(cat['values']) == size for cat in p['categories']), f'puzzle {n}: every category needs {size} items'
    assert sorted(p['solution']) == sorted(keys), f'puzzle {n}: solution does not cover every item'
    for c in range(len(p['categories'])):
        assert sorted(p['solution'][f'{c}:{i}'] for i in range(size)) == list(range(size)), f'puzzle {n}: category {c} reuses a slot'
    for c in p['clues']:
        assert c['kind'] in KINDS and all(v in keys for v in c['vars']), f'puzzle {n}: bad clue {c}'
        assert holds(c, p['solution']), f'puzzle {n}: the solution breaks "{c["text"]}"'
    out.append({'id': n, 'ref': p['code'], 'title': p['title'], 'tier': p['tier'], 'size': size, 'slots': p['slots'],
                'categories': p['categories'], 'scenario': p['scenario'], 'rules': p['rules'], 'mechanic': p.get('introducedMechanic'),
                'clues': [{'kind': c['kind'], 'vars': c['vars'], 'value': c.get('value'), 'text': c['text']} for c in p['clues']],
                'solution': p['solution'], 'targetSeconds': tier[3]})
(root / 'private').mkdir(exist_ok=True)
(root / 'private/puzzles.json').write_text(json.dumps(out, separators=(',', ':')))
print(f'{len(out)} puzzles written, {sum(len(p["clues"]) for p in out)} clues')
