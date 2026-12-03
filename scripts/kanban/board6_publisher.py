"""Build a complete Board 6 envelope; send only by explicit, separately approved opt-in.

No ServiceM8 reads, reminder operations, scheduler changes or implicit network calls.
The caller supplies the completed in-memory board and matching review/identity model.
"""
import argparse
import copy
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


HEADS = ['Job#', 'Customer', 'Address', 'Value', 'Lost on', 'Admin effort',
         'Customer contacts', 'Our contacts', 'Recorded reason / evidence', 'Review step']
MAX_BYTES = 4 * 1024 * 1024
UUID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$', re.I)
UTC_MS = re.compile(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$')
APPROVED_HOSTS = {'www.rgtools.co.nz', 'rgtools.co.nz',
                  'rgtools-git-dev-royalglass-debugs-projects.vercel.app'}


def _text(value, name, limit=16000, nullable=False, nonblank=False):
    if nullable and value is None:
        return
    if not isinstance(value, str) or '\0' in value or (nonblank and not value.strip()):
        raise ValueError('Invalid ' + name)
    try:
        units = len(value.encode('utf-16-le', errors='strict')) // 2
    except UnicodeError as error:
        raise ValueError('Invalid Unicode in ' + name) from error
    if units > limit:
        raise ValueError('Invalid ' + name)


def _date(value, name):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        raise ValueError('Invalid ' + name)
    try:
        return date.fromisoformat(value)
    except ValueError as error:
        raise ValueError('Invalid ' + name) from error


def _timestamp(value, name):
    if not isinstance(value, str) or not UTC_MS.fullmatch(value):
        raise ValueError(name + ' must be UTC ISO with milliseconds')
    try:
        return datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError as error:
        raise ValueError('Invalid ' + name) from error


def _uuid(value, name):
    if not isinstance(value, str) or not UUID.fullmatch(value):
        raise ValueError('Invalid ' + name)
    return value.lower()


def _exact(value, required, optional=()):
    if not isinstance(value, dict) or not set(required) <= value.keys() or value.keys() - set(required) - set(optional):
        raise ValueError('Invalid versioned publication fields')


def _encoded(value):
    try:
        body = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')
    except (ValueError, TypeError, UnicodeError) as error:
        raise ValueError('Invalid publication JSON') from error
    if len(body) > MAX_BYTES:
        raise ValueError('Publication exceeds 4 MiB')
    return body


def validate_publication(value, *, now=None):
    """Validate the same versioned wire shape as the RGTools Board 6 receiver."""
    _exact(value, ['schemaVersion', 'board', 'publicationId', 'complete', 'sourceAsOf',
                   'generatedAt', 'boardDate', 'coverage', 'cases'], ['requestId'])
    if type(value['schemaVersion']) is not int or value['schemaVersion'] != 1 or value['board'] != 'loss-review' or value['complete'] is not True:
        raise ValueError('A complete version 1 loss-review publication is required')
    _uuid(value['publicationId'], 'publicationId')
    if 'requestId' in value:
        _uuid(value['requestId'], 'requestId')
    cutoff = _timestamp(value['sourceAsOf'], 'sourceAsOf')
    generated = _timestamp(value['generatedAt'], 'generatedAt')
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None or cutoff > generated or generated > current + timedelta(minutes=5):
        raise ValueError('Invalid source/generation timing')
    _date(value['boardDate'], 'boardDate')
    _text(value['coverage'], 'coverage', 8000, nonblank=True)
    if not isinstance(value['cases'], list) or len(value['cases']) > 5000:
        raise ValueError('Invalid case population')
    uuids, numbers = set(), set()
    evidence_count = 0
    for case in value['cases']:
        _exact(case, ['jobUuid', 'jobNumber', 'customer', 'site', 'board6', 'evidence'])
        uid = _uuid(case['jobUuid'], 'job UUID')
        _text(case['jobNumber'], 'job reference', 128, nonblank=True)
        if uid in uuids or case['jobNumber'] in numbers:
            raise ValueError('Case identities must be unique')
        uuids.add(uid); numbers.add(case['jobNumber'])
        for key in ('customer', 'site'):
            _text(case[key], key, nullable=True)
        if case['board6'] is not None:
            if not isinstance(case['board6'], list) or len(case['board6']) != 10 or case['board6'][0] != case['jobNumber']:
                raise ValueError('Board 6 needs ten cells matching its job reference')
            for cell in case['board6']:
                _text(cell, 'Board 6 cell')
        if not isinstance(case['evidence'], list) or len(case['evidence']) > 500:
            raise ValueError('Invalid evidence population')
        evidence_count += len(case['evidence'])
        if evidence_count > 20000:
            raise ValueError('Invalid total evidence population')
        source_ids = set()
        for evidence in case['evidence']:
            _exact(evidence, ['sourceId', 'evidenceDate', 'basis', 'text', 'sourceReference', 'synthetic'])
            _text(evidence['sourceId'], 'sourceId', 128, nonblank=True)
            if evidence['sourceId'] in source_ids:
                raise ValueError('Duplicate source identity')
            source_ids.add(evidence['sourceId'])
            if evidence['evidenceDate'] is not None:
                _date(evidence['evidenceDate'], 'evidence date')
            _text(evidence['basis'], 'evidence basis', 128, nonblank=True)
            _text(evidence['text'], 'source body', nullable=True)
            _text(evidence['sourceReference'], 'source reference', nullable=True)
            if type(evidence['synthetic']) is not bool:
                raise ValueError('Evidence synthetic flag must be explicit')
    _encoded(value)
    return value


def build_publication(board, review, *, board_date, source_as_of, generated_at,
                      coverage, publication_id, request_id=None, evidence_by_uuid=None,
                      completed=False, now=None):
    """Copy a completed Board 6 and its whole review population without inference."""
    if completed is not True or not isinstance(board, dict) or board.get('stem') != 'board6-unsuccessful' or board.get('loss_review') is not True:
        raise ValueError('A successfully completed Board 6 with explicit review continuation is required')
    board_date = board_date.isoformat() if type(board_date) is date else board_date
    _date(board_date, 'builder as-of date')
    if not isinstance(review, dict) or review.get('schema_version') != 1 or review.get('account') != 'Royal Glass' or review.get('send_enabled') is not False or review.get('queued_messages') != [] or review.get('as_of') != board_date:
        raise ValueError('Matching held Royal Glass review model required')
    cases = review.get('cases')
    tables = board.get('tables')
    if not isinstance(cases, list) or not isinstance(tables, list) or not tables or not isinstance(tables[0], dict):
        raise ValueError('Complete board and review rows required')
    table = tables[0]
    rows, ids = table.get('rows'), table.get('ids')
    if table.get('heads') != HEADS or not isinstance(rows, list) or not isinstance(ids, list) or len(rows) != len(ids) or type(board.get('count')) is not int or board['count'] != len(rows):
        raise ValueError('Original ten Board 6 columns and complete row count required')
    display = {}
    for row, identity in zip(rows, ids):
        if not isinstance(row, list) or len(row) != 10 or not isinstance(identity, list) or len(identity) != 1 or identity[0] != row[0] or row[0] in display:
            raise ValueError('Board 6 row identities must match unique job references')
        for cell in row:
            _text(cell, 'Board 6 cell')
        display[row[0]] = copy.deepcopy(row)
    seen_ids, seen_numbers, expected_display = set(), set(), set()
    parsed = []
    for case in cases:
        if not isinstance(case, dict) or type(case.get('on_saved_board6')) is not bool:
            raise ValueError('Explicit source membership is required per review case')
        uid = _uuid(case.get('uuid'), 'review UUID')
        number = case.get('job_number')
        _text(number, 'review reference', 128, nonblank=True)
        if uid in seen_ids or number in seen_numbers:
            raise ValueError('Review UUIDs and references must be unique')
        seen_ids.add(uid); seen_numbers.add(number)
        if case['on_saved_board6']:
            expected_display.add(number)
        parsed.append((uid, number, case))
    expected_counts = {'unique_case_count': len(cases), 'board6_display_count': len(display),
                       'outside_display_count': len(cases) - len(display)}
    if expected_display != set(display) or any(type(review.get(key)) is not int or review[key] != count for key, count in expected_counts.items()):
        raise ValueError('Board/review identities and population counts must reconcile')
    observed = review.get('board6_generated')
    try:
        observed_time = datetime.fromisoformat(observed.replace('Z', '+00:00'))
        if observed_time.tzinfo is None or not (_timestamp(source_as_of, 'sourceAsOf') <= observed_time <= _timestamp(generated_at, 'generatedAt')):
            raise ValueError('Source timing mismatch')
    except (AttributeError, TypeError, ValueError) as error:
        raise ValueError('Matching Board 6 source timing required') from error
    supplied = evidence_by_uuid or {}
    if not isinstance(supplied, dict) or any(key not in seen_ids for key in supplied):
        raise ValueError('Evidence may reference only explicit review UUIDs')
    result = {'schemaVersion': 1, 'board': 'loss-review', 'publicationId': _uuid(publication_id, 'publicationId'),
              'complete': True, 'sourceAsOf': source_as_of, 'generatedAt': generated_at,
              'boardDate': board_date, 'coverage': coverage, 'cases': []}
    if request_id is not None:
        result['requestId'] = _uuid(request_id, 'requestId')
    for uid, number, case in sorted(parsed):
        result['cases'].append({'jobUuid': uid, 'jobNumber': number,
                                'customer': case.get('company_name'), 'site': case.get('job_address'),
                                'board6': display.get(number), 'evidence': copy.deepcopy(supplied.get(uid, []))})
    return validate_publication(result, now=now)


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def publish_envelope(envelope, *, url, secret, bypass_secret=None, opener=None, now=None):
    """Send once; uncertain delivery must be reconciled with this same saved envelope."""
    validate_publication(envelope, now=now)
    target = urlsplit(url)
    if target.scheme != 'https' or target.hostname not in APPROVED_HOSTS or target.port not in (None, 443) or target.username or target.password or target.query or target.fragment or target.path != '/api/kanban/publish':
        raise ValueError('An approved HTTPS RGTools publisher URL without redirects/query credentials is required')
    if not isinstance(secret, str) or len(secret) < 32 or '\r' in secret or '\n' in secret:
        raise ValueError('Existing publisher secret is required')
    headers = {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + secret}
    if bypass_secret is not None:
        if not isinstance(bypass_secret, str) or not bypass_secret or '\r' in bypass_secret or '\n' in bypass_secret:
            raise ValueError('Invalid existing Preview bypass secret')
        headers['x-vercel-protection-bypass'] = bypass_secret
    body = _encoded(envelope)
    request = Request(url, data=body, headers=headers, method='POST')
    transport = opener or build_opener(_NoRedirect())
    try:
        with transport.open(request, timeout=15) as response:
            if response.status != 200 or response.headers.get('Content-Type', '').split(';')[0].strip().lower() != 'application/json':
                raise ValueError('Publication was not acknowledged with HTTP 200 JSON; keep the saved envelope')
            reply = response.read(16385)
            if len(reply) > 16384:
                raise ValueError('Publication acknowledgement exceeds its supported size')
            receipt = json.loads(reply.decode('utf-8'))
    except HTTPError as error:
        raise ValueError('Publication rejected (HTTP ' + str(error.code) + '); reconcile before retrying the same saved envelope') from None
    except (URLError, TimeoutError, OSError, UnicodeError, json.JSONDecodeError):
        raise ValueError('Delivery not confirmed; reconcile and reuse the same immutable saved envelope') from None
    if not isinstance(receipt, dict) or receipt.get('outcome') not in ('published', 'no_change') or str(receipt.get('publicationId', '')).lower() != envelope['publicationId'].lower() or type(receipt.get('duplicate')) is not bool:
        raise ValueError('Publication acknowledgement does not match this saved envelope')
    return {'outcome': receipt['outcome'], 'publicationId': envelope['publicationId'],
            'duplicate': receipt['duplicate'], 'envelopeSha256': hashlib.sha256(body).hexdigest()}


def _read_json(path):
    data = Path(path).read_bytes()
    if len(data) > 10 * 1024 * 1024:
        raise ValueError('Saved source exceeds 10 MiB')
    return json.loads(data.decode('utf-8'))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    build = commands.add_parser('build', help='Build only, with no network or credential access')
    for name in ('board', 'review', 'board-date', 'source-as-of', 'generated-at', 'coverage', 'publication-id', 'out'):
        build.add_argument('--' + name, required=True)
    build.add_argument('--request-id'); build.add_argument('--evidence')
    send = commands.add_parser('send', help='Explicitly approved delivery of an immutable saved envelope')
    send.add_argument('--envelope', required=True); send.add_argument('--url', required=True)
    send.add_argument('--publish', action='store_true', required=True)
    send.add_argument('--staff-report', help='Apply saved RGTools staff decisions and write a separate Board 6 report')
    args = parser.parse_args(argv)
    if args.command == 'build':
        value = build_publication(_read_json(args.board), _read_json(args.review), board_date=args.board_date,
                                  source_as_of=args.source_as_of, generated_at=args.generated_at,
                                  coverage=args.coverage, publication_id=args.publication_id,
                                  request_id=args.request_id, evidence_by_uuid=_read_json(args.evidence) if args.evidence else None,
                                  completed=True)
        with open(args.out, 'xb') as output:
            output.write(_encoded(value))
        print(json.dumps({'publicationId': value['publicationId'], 'caseCount': len(value['cases']),
                          'board6Count': sum(case['board6'] is not None for case in value['cases']),
                          'published': False}))
    elif args.staff_report:
        from board6_staff_review import publish_reviewed_board

        print(json.dumps(publish_reviewed_board(_read_json(args.envelope), out=args.staff_report,
                         source_path=args.envelope, url=args.url,
                         read_secret=os.environ.get('KANBAN_LOSS_REVIEW_READ_SECRET'),
                         publish_secret=os.environ.get('KANBAN_PUBLISH_SECRET'),
                         bypass_secret=os.environ.get('RGTOOLS_VERCEL_BYPASS_SECRET'))))
    else:
        print(json.dumps(publish_envelope(_read_json(args.envelope), url=args.url,
                                          secret=os.environ.get('KANBAN_PUBLISH_SECRET'),
                                          bypass_secret=os.environ.get('RGTOOLS_VERCEL_BYPASS_SECRET'))))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError) as error:
        raise SystemExit(str(error)) from None
