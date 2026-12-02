"""Check public search results against independently filtered and sorted SQLite rows."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sqlite3
from subprocess import check_output
from urllib.parse import urlencode, urlsplit
from urllib.request import build_opener, ProxyHandler


ROOT = Path(__file__).resolve().parents[1]
SEARCH_URL = '/api/v1/recipes'
CATEGORY = 7
MINUTES = 30
SIZE = 24
FIELDS = ('id', 'name', 'category_name', 'total_seconds', 'source_rating', 'source_review_count')


def require(ok, message):
    if not ok:
        raise ValueError(message)


def fetch(opener, base, path):
    with opener.open(base + path, timeout=120) as response:
        return json.load(response)


def candidates(db, q=None, category_id=None):
    # Use the FTS5 tokenizer for names. Python checks duration, ordering and page boundaries.
    sql = '''SELECT r.id, r.name, r.total_seconds, r.source_rating, r.source_review_count, c.name AS category_name
             FROM recipes r LEFT JOIN categories c ON c.id=r.category_id'''
    clauses = ["r.status='published'"]
    args = []
    if q:
        sql += ' JOIN recipe_search ON recipe_search.rowid=r.id'
        clauses.append('recipe_search MATCH ?')
        args.append(' AND '.join('"' + word.replace('"', '""') + '"' for word in q.split()))
    if category_id is not None:
        clauses.append('c.id=?')
        args.append(category_id)
    return [dict(row) for row in db.execute(sql + ' WHERE ' + ' AND '.join(clauses), args)]


def reference(rows, params):
    if 'max_minutes' in params:
        limit = params['max_minutes'] * 60
        rows = [r for r in rows if r['total_seconds'] is not None and r['total_seconds'] <= limit]
    if 'min_rating' in params:
        rows = [r for r in rows if r['source_rating'] is not None and r['source_rating'] >= params['min_rating']]
    sort = params['sort']
    descending = {'rating': 'source_rating', 'review_count': 'source_review_count', 'time_desc': 'total_seconds'}
    if sort in descending:
        field = descending[sort]
        return sorted(rows, key=lambda r: (r[field] is None, -(r[field] or 0), r['id']))
    if sort == 'time':
        return sorted(rows, key=lambda r: (r['total_seconds'] is None, r['total_seconds'] or 0, r['id']))
    return sorted(rows, key=lambda r: r['id'])


def projected(rows):
    return [{k: r[k] for k in FIELDS} for r in rows]


def page_digest(rows):
    raw = json.dumps(projected(rows), ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()


def check_pages(opener, base, label, rows, params, pages):
    size = params['page_size']
    page_records = {}
    for p in [*pages, *reversed(pages)]:
        query = SEARCH_URL + '?' + urlencode({**params, 'page': p})
        data = fetch(opener, base, query)
        expect = rows[(p - 1) * size:p * size]
        require(data['total'] == len(rows), f'{label}: unexpected total')
        require(data['page'] == p and data['page_size'] == size, f'{label}: wrong page')
        require(projected(data['items']) == projected(expect), f'{label}/{p}: DB and HTTP differ')
        items = data['items']
        digest = page_digest(items)
        if p in page_records:
            require(digest == page_records[p]['http_sha256'], f'{label}/{p}: result changed')
            continue
        page_records[p] = {'page': p, 'actual_count': len(items),
                           'first_id': items[0]['id'] if items else None,
                           'last_id': items[-1]['id'] if items else None,
                           'http_sha256': digest, 'expected_sha256': page_digest(expect)}
    return {'case': label, 'params': params, 'expected_total': len(rows), 'actual_total': data['total'],
            'request_page_order': [*pages, *reversed(pages)], 'pages': list(page_records.values()),
            'both_passes_match_independent_reference': True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db', type=Path, default=Path('data/b_full.db'))
    parser.add_argument('--base', default='http://127.0.0.1:8766')
    parser.add_argument('--output', type=Path, default=Path('docs/member_b/b3_filters.json'))
    args = parser.parse_args()
    base = args.base.rstrip('/')
    url = urlsplit(base)
    require(url.scheme == 'http' and url.hostname in {'127.0.0.1', 'localhost', '::1'}
            and not any((url.username, url.password, url.path, url.query, url.fragment)),
            'Use a local HTTP origin')
    path = (ROOT / args.db).resolve(strict=True)
    output = (ROOT / args.output).resolve()
    require(output.suffix.lower() == '.json' and output != path, 'Output must be a separate JSON file')
    opener = build_opener(ProxyHandler({}))
    records = []
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        category_name = db.execute('SELECT name FROM categories WHERE id=?', (CATEGORY,)).fetchone()[0]
        db_stats = {t: db.execute('SELECT COUNT(*) FROM ' + t).fetchone()[0]
                    for t in ('recipes', 'ingredients', 'source_reviews')}
        require(db_stats == fetch(opener, base, '/api/v1/stats'), 'HTTP and SQLite stats differ')
        all_category = candidates(db, category_id=CATEGORY)
        in_category = candidates(db, 'chicken', CATEGORY)
        common = {'category_id': CATEGORY, 'max_minutes': MINUTES, 'page_size': SIZE}
        for keyword, sort in [(None, 'id'), ('chicken', 'id'), ('chicken', 'rating'), ('chicken', 'time')]:
            params = {**common, 'sort': sort}
            if keyword:
                params['q'] = keyword
            ordered = reference(in_category if keyword else all_category, params)
            require(len(ordered) >= SIZE * 2, 'Need two full pages for these inputs')
            label = ('name_category_duration' if keyword else 'category_duration') + '_' + sort
            record = check_pages(opener, base, label, ordered, params, [1, 2])
            if sort in ('rating', 'time'):
                field = 'source_rating' if sort == 'rating' else 'total_seconds'
                left, right = ordered[SIZE - 1], ordered[SIZE]
                require(left[field] is not None and left[field] == right[field] and left['id'] < right['id'],
                        f'{sort}: expected an actual tie across page 1 and 2')
                record['verified_boundary_tie'] = {'field': field, 'value': left[field],
                                                   'page_1_last_id': left['id'], 'page_2_first_id': right['id']}
            records.append(record)

        for minimum, sort in [(1, 'review_count'), (3, 'rating'), (3.5, 'id'), (4, 'time_desc'),
                              (4.5, 'review_count'), (5, 'review_count')]:
            params = {**common, 'q': 'chicken', 'min_rating': minimum, 'sort': sort}
            ordered = reference(in_category, params)
            last_page = max(1, (len(ordered) + SIZE - 1) // SIZE)
            pages = sorted({1, min(2, last_page), last_page})
            records.append(check_pages(opener, base, f'min_rating_{minimum}_{sort}', ordered, params, pages))

        missing = db.execute("""SELECT id,name FROM recipes WHERE status='published'
                                AND total_seconds IS NULL ORDER BY id LIMIT 1""").fetchone()
        require(missing is not None, 'No real unknown-duration case is available')
        probe = candidates(db, missing['name'])
        for minutes in (None, 10080):
            params = {'q': missing['name'], 'sort': 'id', 'page_size': 100}
            if minutes is not None:
                params['max_minutes'] = minutes
            ordered = reference(probe, params)
            pages = list(range(1, max(1, (len(ordered) + 99) // 100) + 1))
            record = check_pages(opener, base, 'known_unknown_time_' + ('unbounded' if minutes is None else 'bounded'),
                                 ordered, params, pages)
            present = any(r['id'] == missing['id'] for r in ordered)
            require(present == (minutes is None), 'Unknown duration probe did not discriminate')
            record['verified_probe'] = {'id': missing['id'], 'name': missing['name'],
                                        'database_total_seconds': None, 'returned_by_http': present}
            records.append(record)

    report = {
        'completed_utc': datetime.now(timezone.utc).isoformat(),
        'git_head': check_output(['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], text=True).strip(),
        'search_handler_sha256': hashlib.sha256((ROOT / 'backend/app/main.py').read_bytes()).hexdigest(),
        'database': path.relative_to(ROOT).as_posix() if path.is_relative_to(ROOT) else path.name,
        'table_counts': db_stats, 'base': base, 'route': SEARCH_URL, 'sqlite_reader': sqlite3.sqlite_version,
        'category': {'id': CATEGORY, 'name': category_name},
        'method': 'SQLite reads published candidate rows; Python filters duration and rating, then sorts by the requested key and ID. Each HTTP page is compared in full on the listed fields, then requested again in reverse page order.',
        'compared_fields': FIELDS, 'cases': records, 'passed': True,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    print(f'{len(records)} cases passed, output: {args.output.name}')


if __name__ == '__main__':
    main()
