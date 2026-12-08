# Rebuilds docs/04-prompts.md from this project's Claude Code transcripts:
# every prompt, verbatim, including messages sent mid-task. Email addresses
# become [email] (the repo is public). Usage: python tools/build-prompts-doc.py
import json, sys, re, pathlib
sys.stdout.reconfigure(encoding='utf-8', errors='replace')
ROOT = pathlib.Path(__file__).resolve().parent.parent
# Claude Code keeps each project's transcripts under a folder named after its path
D = pathlib.Path.home() / '.claude' / 'projects' / re.sub(r'[^A-Za-z0-9]', '-', str(ROOT))
EMAIL = re.compile(r'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,}')
items = []
for f in D.glob('*.jsonl'):
    for line in f.open(encoding='utf-8', errors='replace'):
        try: o = json.loads(line)
        except Exception: continue
        ts = o.get('timestamp', '')
        t = None
        if o.get('type') == 'queue-operation' and o.get('operation') == 'enqueue':
            c = o.get('content')
            if isinstance(c, list): c = ' '.join(x.get('text', '') for x in c if isinstance(x, dict))
            t = c if isinstance(c, str) else None
            kind = 'mid-turn'
        elif o.get('type') == 'user' and not o.get('isMeta') and not o.get('isCompactSummary'):
            c = o.get('message', {}).get('content')
            if isinstance(c, list):
                if any(isinstance(x, dict) and x.get('type') == 'tool_result' for x in c): continue
                c = '\n'.join(x.get('text', '') for x in c if isinstance(x, dict) and x.get('type') == 'text')
            t = c if isinstance(c, str) else None
            kind = 'prompt'
        if not t: continue
        t = re.sub(r'<system-reminder>.*?</system-reminder>', '', t, flags=re.S).strip()
        if not t or t == 'None' or t.startswith(('<agent-message', '<task-notification', '<command-', '<local-command')) or 'This session is being continued' in t:
            continue
        items.append((ts, kind, t))

# The first prompt appears in both transcripts; keep one copy of any repeat
seen, uniq = set(), []
for ts, kind, t in sorted(items):
    if t in seen: continue
    seen.add(t); uniq.append((ts, kind, t))

def clean(t):
    t = re.sub(r'<pasted_content id="[^"]*">.*?</pasted_content id="[^"]*">', "[pasted back Claude's own to-do list]", t, flags=re.S)
    t = EMAIL.sub('[email]', t)
    t = re.sub(r'\n{3,}', '\n\n', t)
    return t.strip()

out = ['# Prompts', '',
       "Every prompt Piers has given for this project, verbatim and in order, including messages sent while Claude was mid-task. Email addresses are replaced with [email] because the repo is public, and to-do lists of Claude's that were pasted back are marked rather than repeated. `[Image #n]` marks a screenshot that was attached. The first prompt is also in [00-initial-prompt.md](00-initial-prompt.md).", '',
       'New prompts are added at the end as they come in.', '']
day = None
for ts, kind, t in uniq:
    d, hm = ts[:10], ts[11:16]
    if d != day:
        out += [f'## {d}', '']; day = d
    label = f'### {hm} UTC' + (' (sent mid-task)' if kind == 'mid-turn' else '')
    body = '\n'.join('> ' + l if l else '>' for l in clean(t).split('\n'))
    out += [label, '', body, '']
p = ROOT / 'docs' / '04-prompts.md'
p.write_bytes(('\n'.join(out).rstrip() + '\n').encode('utf-8'))
print(len(uniq), 'prompts')
