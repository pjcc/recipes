"""Convert Recipes.xlsx into data/seed-base.json.

Usage: python tools/build_seed.py Recipes.xlsx data/seed-base.json

Each recipe sheet is long format: one row per (meal, main ingredient).
A meal is cooked if any of its rows has Cooked = 'Yes'. Rows with only a URL
become 'to try' recipes named from the URL until scraped.
"""
import json
import re
import sys
from urllib.parse import urlparse

import openpyxl

sys.stdout.reconfigure(errors='replace')

CATEGORY = {
    'From Mum': 'From Mum',
    'From me': 'From me',
    'From websites': 'From websites',
    'From InstaFbook': 'Insta & Facebook',
    'BakingDesserts': 'Baking & desserts',
    'Pesto': 'Pesto',
}

# Obvious typos only, so ingredient search does not split one thing in two
TAG_FIX = {
    'caulliflower': 'Cauliflower',
    'mozzerella': 'Mozzarella',
    'mozerella pearls': 'Mozzarella pearls',
    'mascerpone cheese': 'Mascarpone',
    'fresh thym': 'Fresh thyme',
    'caeser dressing': 'Caesar dressing',
    'pak choy': 'Pak choi',
    'chillis': 'Chillies',
    'brussel sprouts': 'Brussels sprouts',
}
NAME_FIX = {
    'Korean caulliflower': 'Korean cauliflower',
    'Vegan caeser salad': 'Vegan caesar salad',
    'White bean ceasar salad': 'White bean caesar salad',
}


def slug(s):
    s = re.sub(r'[^a-z0-9]+', '-', s.lower()).strip('-')
    return s[:60] or 'recipe'


def norm_url(u):
    u = (u or '').strip()
    if not u:
        return ''
    if not re.match(r'^https?://', u, re.I):
        u = 'https://' + u
    return u


def name_from_url(u):
    p = urlparse(u)
    parts = [x for x in p.path.split('/') if x and not x.isdigit() and x not in ('recipes', 'recipe', 'webshop', 'blog', 'print')]
    if not parts:
        return p.netloc
    words = re.sub(r'[-_]+', ' ', parts[-1] if not parts[-1].isdigit() else parts[-2]).strip()
    words = re.sub(r'\.html?$', '', words)
    return words[:1].upper() + words[1:]


def main(src, dst):
    wb = openpyxl.load_workbook(src)
    recipes = {}
    order = []
    for ws in wb.worksheets:
        if ws.title not in CATEGORY:
            continue
        header = [str(c.value or '').strip().lower() for c in ws[1]]
        col = {h: i for i, h in enumerate(header)}
        name_i = 0
        ing_i = col.get('main ingredients', 1)
        cooked_i = col.get('cooked', 2)
        link_i = col.get('link for recipe')
        shot_i = col.get('screenshots')
        for row in ws.iter_rows(min_row=2):
            name = str(row[name_i].value or '').strip()
            ing = str(row[ing_i].value or '').strip() if ing_i < len(row) else ''
            cooked = str(row[cooked_i].value or '').strip().lower() == 'yes' if cooked_i < len(row) else False
            link = ''
            if link_i is not None and link_i < len(row):
                c = row[link_i]
                link = norm_url(c.hyperlink.target if c.hyperlink else c.value)
            if not link and row[name_i].hyperlink:
                link = norm_url(row[name_i].hyperlink.target)
            shot = None
            if shot_i is not None and shot_i < len(row) and row[shot_i].value:
                c = row[shot_i]
                if c.hyperlink:
                    shot = {'label': str(c.value).strip() or 'Screenshot', 'url': c.hyperlink.target}
            if not name and not link:
                continue
            placeholder = False
            if not name:
                name = name_from_url(link)
                placeholder = True
            name = NAME_FIX.get(name, name)
            key = slug(name)
            r = recipes.get(key)
            if r is None:
                r = {
                    'id': key, 'name': name, 'category': CATEGORY[ws.title], 'tags': [],
                    'ingredients': [], 'steps': [], 'sourceUrl': '', 'links': [], 'image': '',
                    'servings': '', 'totalTime': '', 'cooked': False, 'rating': 0,
                    'makeAgain': '', 'notes': '', 'nameFromUrl': placeholder,
                }
                recipes[key] = r
                order.append(key)
            if ing:
                t = TAG_FIX.get(ing.lower(), ing)
                if t.lower() not in (x.lower() for x in r['tags']):
                    r['tags'].append(t)
            r['cooked'] = r['cooked'] or cooked
            if link and not r['sourceUrl']:
                r['sourceUrl'] = link
            if shot and shot not in r['links']:
                r['links'].append(shot)
    # Google Docs / Drive are not recipe pages: move them to links so the scraper skips them
    for r in recipes.values():
        u = r['sourceUrl']
        if re.match(r'^https?://(docs|drive)\.google\.com/', u):
            r['links'].insert(0, {'label': 'Recipe (Google Doc)', 'url': u})
            r['sourceUrl'] = ''
    inspiration = []
    if 'Websites' in wb.sheetnames:
        inspiration = [str(c.value).strip() for (c,) in wb['Websites'].iter_rows(max_col=1) if c.value]
    out = {'version': 1, 'recipes': [recipes[k] for k in order], 'inspiration': inspiration}
    with open(dst, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    cooked = sum(r['cooked'] for r in out['recipes'])
    print(f"{len(out['recipes'])} recipes ({cooked} cooked), {len(inspiration)} inspiration sources -> {dst}")


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
