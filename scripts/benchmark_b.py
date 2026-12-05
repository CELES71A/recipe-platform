"""Measure B's real search and detail handlers against a running local server."""

import argparse
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import hashlib
from importlib.metadata import version
import json
from pathlib import Path
import platform
import sqlite3
from statistics import median
import subprocess
import sys
import time
from unittest.mock import patch
from urllib.parse import urlencode, urlsplit
from urllib.request import build_opener, ProxyHandler


ROOT = Path(__file__).resolve().parents[1]
RUNS = 5
PAGE_SIZE = 24
NO_HIT = 'zzzbnomatchfoodqueryzz'


def check(condition, message):
    if not condition:
        raise ValueError(message)


def fingerprint(data):
    packed = json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(',', ':'))
    return hashlib.sha256(packed.encode('utf-8')).hexdigest()


def timed(operation):
    before = time.perf_counter_ns()
    result = operation()
    return result, (time.perf_counter_ns() - before) / 1_000_000


def timing(samples):
    return {'warmup_ms': round(samples[0], 4),
            'measured_ms': [round(n, 4) for n in samples[1:]],
            'median_ms': round(median(samples[1:]), 4)}


def git(*args):
    return subprocess.check_output(['git', '-C', str(ROOT), *args], text=True).strip()


def read_db(path):
    conn = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys=ON')
    return conn


def http_get(opener, url):
    with opener.open(url, timeout=180) as res:
        check(res.status == 200, f'Unexpected HTTP status {res.status}')
        return res.read()


def category_for_run(db, requested_id):
    # Keep after-runs reproducible by passing the baseline category explicitly.
    if requested_id is not None:
        row = db.execute('SELECT id,name FROM categories WHERE id=?', (requested_id,)).fetchone()
        check(row is not None, 'Unknown --category-id')
        return dict(row)
    row = db.execute('''
        SELECT c.id,c.name FROM categories c JOIN recipes r ON c.id=r.category_id
        WHERE r.status='published' AND r.total_seconds<=1800 AND r.id IN
              (SELECT rowid FROM recipe_search WHERE recipe_search MATCH '"chicken"')
        GROUP BY c.id HAVING COUNT(*) >= ?
        ORDER BY (lower(c.name)='chicken') DESC, COUNT(*) DESC, c.id LIMIT 1
    ''', (2 * PAGE_SIZE,)).fetchone()
    check(row is not None, 'No chicken category has two full pages at 30 minutes')
    return dict(row)


def unknown_id_for_run(db):
    row = db.execute("""
        SELECT r.id FROM recipes r
        WHERE r.status='published' AND r.id!=38 AND EXISTS
              (SELECT 1 FROM recipe_ingredients i WHERE i.recipe_id=r.id
               AND (i.quantity IS NULL OR trim(i.quantity)=''))
        ORDER BY r.id LIMIT 1
    """).fetchone()
    check(row is not None, 'No published recipe with unknown quantity')
    return row[0]


def capture_handler(routes, path, kind, params):
    # Capture bound SQL at the application's execute boundary. A SQLite trace
    # callback would also capture internal FTS shadow-table statements.
    statements = []

    @contextmanager
    def connect():
        with closing(read_db(path)) as db:
            class RecordingConnection:
                def execute(self, sql, bindings=()):
                    statements.append((sql, tuple(bindings)))
                    return db.execute(sql, bindings)

            yield RecordingConnection()

    with patch.object(routes, 'connect', connect):
        if kind == 'search':
            kwargs = dict(q='', category_id=None, max_minutes=None, min_rating=None,
                          sort='id', page=1, page_size=PAGE_SIZE)
            payload = routes.recipes(**{**kwargs, **params})
        else:
            payload = routes.detail(params['recipe_id'])
    check(bool(statements), 'No SQL captured from the handler')
    return payload, statements


def detail_summary(data):
    return {
        'id': data['id'], 'name': data['name'],
        'steps': len(data['steps']), 'ingredients': len(data['ingredients']),
        'unknown_quantities': sum(not (r['quantity'] or '').strip() for r in data['ingredients']),
        'local_reviews_returned': len(data['reviews']),
        'source_reviews_returned': len(data['source_reviews']),
    }


def search_summary(data):
    ids = [r['id'] for r in data['items']]
    check(ids == sorted(set(ids)), 'Expected unique ascending recipe IDs')
    return {'total': data['total'], 'page': data['page'],
            'page_size': data['page_size'], 'ids': ids}


def check_sql_result(kind, index, rows, data):
    if kind == 'search':
        if index == 0:
            check(len(rows) == 1 and rows[0][0] == data['total'], 'SQL and HTTP totals differ')
        elif index == 1:
            check([r['id'] for r in rows] == [r['id'] for r in data['items']],
                  'SQL and HTTP page IDs differ')
    elif index == 0:
        check(len(rows) == 1 and rows[0]['id'] == data['id'], 'SQL and HTTP recipe IDs differ')


def measure_case(opener, routes, db_path, base, name, kind, params):
    route = ('/api/v1/recipes?' + urlencode(params) if kind == 'search'
             else f"/api/v1/recipes/{params['recipe_id']}")
    print(f'Measuring {name} ...', flush=True)
    # Capture after the HTTP block, so the untimed handler invocation does
    # not artificially prime this case immediately before its HTTP warmup.
    http_samples = []
    http_hash = None
    for _ in range(RUNS + 1):
        raw, elapsed = timed(lambda: http_get(opener, base + route))
        data = json.loads(raw)
        digest = fingerprint(data)
        check(http_hash is None or digest == http_hash, f'HTTP payload changed: {name}')
        http_hash = digest
        http_samples.append(elapsed)
    summary = search_summary(data) if kind == 'search' else detail_summary(data)
    if kind == 'search':
        check(data['page'] == params['page'] and data['page_size'] == params['page_size'],
              f'Unexpected pagination metadata: {name}')
        if 'max_minutes' in params:
            limit = 60 * params['max_minutes']
            check(all(r['total_seconds'] is not None and r['total_seconds'] <= limit
                      for r in data['items']), f'Time filter mismatch: {name}')
        if 'category_id' in params:
            with closing(read_db(db_path)) as db:
                category_name = db.execute('SELECT name FROM categories WHERE id=?',
                                           (params['category_id'],)).fetchone()[0]
            check(all(r['category_name'] == category_name for r in data['items']),
                  f'Category filter mismatch: {name}')
    captured_data, queries = capture_handler(routes, db_path, kind, params)
    check(fingerprint(captured_data) == http_hash, f'Local handler and HTTP payload differ: {name}')
    if kind == 'search':
        check(len(queries) == 2, 'Search query layout changed; review count/page assertions')
        query_names = ['total_count', 'page_rows']
    else:
        # Names for the current handler; preserve the SQL text for inspection.
        query_names = ['recipe', 'steps', 'ingredients', 'local_reviews', 'local_rating', 'source_reviews']
        check(len(queries) == len(query_names), 'Detail query layout changed; review statement names')
    sql_records = []
    with closing(read_db(db_path)) as db:
        for label, (sql, values) in zip(query_names, queries):
            plan = [dict(r) for r in db.execute('EXPLAIN QUERY PLAN ' + sql, values)]
            sql_records.append({'name': label, 'sql': sql, 'bindings': values, 'plan': plan})
    samples = [[] for _ in queries]
    for run in range(RUNS + 1):
        # Like the real endpoint, use one fresh connection for the full sequence.
        with closing(read_db(db_path)) as db:
            for i, (sql, values) in enumerate(queries):
                rows, elapsed = timed(lambda: db.execute(sql, values).fetchall())
                samples[i].append(elapsed)
                check_sql_result(kind, i, rows, data)
                digest = fingerprint([dict(r) for r in rows])
                if run == 0:
                    sql_records[i].update(rows_returned=len(rows), rows_sha256=digest)
                else:
                    check(sql_records[i]['rows_sha256'] == digest, f'SQL rows changed: {name}/{i}')
    for record, times in zip(sql_records, samples):
        record['time'] = timing(times)
    return {
        'name': name, 'request': 'GET ' + route, 'parameters': params, 'result': summary,
        'http': {'time': timing(http_samples), 'payload_sha256': http_hash,
                 'all_six_payloads_identical': True, 'matches_local_handler': True},
        'sql': sql_records, 'all_six_sql_results_identical': True,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db', type=Path, required=True)
    parser.add_argument('--base', required=True, help='Local server, e.g. http://127.0.0.1:8766')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--category-id', type=int, help='Repeat the category ID from an earlier run')
    args = parser.parse_args()
    db_path = (ROOT / args.db).resolve(strict=True)
    output = (ROOT / args.output).resolve()
    check(output.suffix.lower() == '.json' and output != db_path, 'Output must be a separate JSON file')
    base = args.base.rstrip('/')
    endpoint = urlsplit(base)
    check(endpoint.scheme == 'http' and endpoint.hostname in {'127.0.0.1', 'localhost', '::1'}
          and not endpoint.path and not endpoint.query and not endpoint.fragment and not endpoint.username,
          '--base must be a local HTTP origin')
    sys.path.insert(0, str(ROOT / 'backend'))
    from app import main as routes

    started = datetime.now(timezone.utc).isoformat()
    opener = build_opener(ProxyHandler({}))
    http_counts = json.loads(http_get(opener, base + '/api/v1/stats'))
    with closing(read_db(db_path)) as db:
        counts = {t: db.execute('SELECT count(*) FROM ' + t).fetchone()[0]
                  for t in ('recipes', 'source_reviews', 'ingredients')}
        check(counts == http_counts, 'HTTP database stats differ from the local DB')
        category = category_for_run(db, args.category_id)
        unknown_id = unknown_id_for_run(db)
        migrations = [r[0] for r in db.execute('SELECT version FROM schema_migrations ORDER BY version')]
        journal = db.execute('PRAGMA journal_mode').fetchone()[0]
    fixed = dict(sort='id', page=1, page_size=PAGE_SIZE)
    combination = dict(q='chicken', category_id=category['id'], max_minutes=30, **fixed)
    cases = [
        ('name_chicken', 'search', dict(q='chicken', **fixed)),
        ('name_zero_hits', 'search', dict(q=NO_HIT, **fixed)),
        ('chicken_within_30min', 'search', dict(q='chicken', max_minutes=30, **fixed)),
        ('category_within_30min', 'search', dict(category_id=category['id'], max_minutes=30, **fixed)),
        ('combined_page_1', 'search', combination),
        ('combined_page_2', 'search', {**combination, 'page': 2}),
        ('detail_38', 'detail', {'recipe_id': 38}),
        ('detail_unknown_quantity', 'detail', {'recipe_id': unknown_id}),
    ]
    report = {
        'started_utc': started, 'base': base, 'git_commit': git('rev-parse', 'HEAD'),
        'git_branch': git('branch', '--show-current'),
        'tracked_changes': git('status', '--porcelain', '--untracked-files=no').splitlines(),
        'backend_main_sha256': hashlib.sha256(Path(routes.__file__).read_bytes()).hexdigest(),
        'benchmark_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'environment': {'os': platform.platform(), 'architecture': platform.machine(),
                        'cpu': platform.processor(), 'python': platform.python_version(),
                        'sqlite': sqlite3.sqlite_version, 'fastapi': version('fastapi'), 'uvicorn': version('uvicorn')},
        'database': {'path': db_path.relative_to(ROOT).as_posix() if db_path.is_relative_to(ROOT) else db_path.name,
                     'main_file_bytes': db_path.stat().st_size, 'table_counts': counts,
                     'stats_match_http': True, 'journal_mode': journal, 'migrations': migrations},
        'category': category, 'method': {
            'warmups': 1, 'measured_runs': RUNS, 'units': 'ms', 'clock': 'perf_counter_ns',
            'cache': 'Warm OS cache; processes and OS caches are not reset between cases.',
            'http': 'Serial loopback GET, through complete body read; excludes JSON decode, DOM and external images.',
            'sql': 'Captured parameterized handler statements. Each cycle opens one fresh read-only SQLite connection. Timed execute + fetchall per statement; excludes connect, planning diagnostics and hashing.',
            'validation': 'Compared canonical full response hashes across warmup and five timed requests and to the direct local handler. Checked every SQL replay and SQL total/page IDs against HTTP.',
        },
    }
    records = [measure_case(opener, routes, db_path, base, *case) for case in cases]
    results = {r['name']: r['result'] for r in records}
    first, second = results['combined_page_1'], results['combined_page_2']
    check(results['name_zero_hits']['total'] == 0, 'No-hit keyword unexpectedly matched')
    check(first['total'] == second['total'] and first['page'] == 1 and second['page'] == 2
          and first['page_size'] == second['page_size'] == PAGE_SIZE
          and len(first['ids']) == len(second['ids']) == PAGE_SIZE
          and max(first['ids']) < min(second['ids']), 'Combined pages are missing, repeated, or out of order')
    check(results['detail_unknown_quantity']['unknown_quantities'] > 0, 'Missing-quantity sample was lost')
    report.update(cases=records, pagination={'same_total': True, 'two_full_pages': True,
                  'unique_ids_ascending_across_pages': True}, finished_utc=datetime.now(timezone.utc).isoformat())
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f"Saved {len(records)} verified cases to {args.output}")


if __name__ == '__main__':
    main()
