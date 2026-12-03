"""Build the reviewed Board 6 report from an immutable source envelope."""

import json
import os
from pathlib import Path
import tempfile
from urllib.error import URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from board6_publisher import publish_envelope, validate_publication


DECISION_PATH = '/api/kanban/loss-review-decisions'
ORIGINS = ('https://www.rgtools.co.nz', 'https://rgtools-git-dev-royalglass-debugs-projects.vercel.app')
OUTCOMES = ('Lost', 'On hold', 'No response', 'RG declined / no quote', 'Unknown')
REASONS = ('Price / budget', 'Chose another supplier', 'Lead time / availability', 'Project cancelled',
           'Main contractor lost tender', 'Requirements changed / DIY', 'Other', 'Unknown', 'Not applicable')
MAX_RESPONSE = 2 * 1024 * 1024


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def read_decisions(job_uuids, *, publication_id, origin, secret, bypass_secret=None, open_request=None):
    if origin not in ORIGINS or not secret or len(secret) < 32 or '\r' in secret or '\n' in secret:
        raise ValueError('Approved RGTools origin and a decision-read credential are required')
    fetch = open_request or build_opener(NoRedirect()).open
    headers = {'Content-Type': 'application/json', 'Authorization': f'Bearer {secret}'}
    if bypass_secret is not None:
        if not bypass_secret or '\r' in bypass_secret or '\n' in bypass_secret:
            raise ValueError('Invalid existing Preview bypass credential')
        headers['x-vercel-protection-bypass'] = bypass_secret
    request = Request(origin + DECISION_PATH, method='POST',
                      data=json.dumps({'schemaVersion': 1, 'publicationId': publication_id, 'jobUuids': job_uuids}, separators=(',', ':')).encode(),
                      headers=headers)
    try:
        with fetch(request, timeout=15) as response:
            if response.status != 200 or response.headers.get_content_type() != 'application/json':
                raise ValueError('Invalid RGTools decision response')
            raw = response.read(MAX_RESPONSE + 1)
        if len(raw) > MAX_RESPONSE:
            raise ValueError('RGTools decision response exceeds its supported size')
        result = json.loads(raw)
    except (URLError, OSError, ValueError):
        raise ValueError('Could not read a complete decision response from RGTools') from None
    if (not isinstance(result, dict) or set(result) != {'schemaVersion', 'cases'} or
            type(result['schemaVersion']) is not int or result['schemaVersion'] != 1 or not isinstance(result['cases'], list)):
        raise ValueError('Invalid RGTools decision response')
    decisions = {}
    requested = set(job_uuids)
    for case in result['cases']:
        if not isinstance(case, dict) or set(case) != {'jobUuid', 'decision'}:
            raise ValueError('Invalid decision row')
        uid, decision = case['jobUuid'], case['decision']
        if not isinstance(uid, str) or uid not in requested or uid in decisions:
            raise ValueError('Decision identities do not reconcile with this build')
        if decision is not None and (not isinstance(decision, dict) or
                set(decision) != {'revision', 'outcome', 'clientReason', 'nextCheck', 'needsRereview'} or
                type(decision['revision']) is not int or decision['revision'] < 1 or decision['outcome'] not in OUTCOMES or
                decision['clientReason'] not in REASONS or type(decision['needsRereview']) is not bool or
                (decision['nextCheck'] is not None and not _valid_date(decision['nextCheck']))):
            raise ValueError('Invalid saved decision')
        decisions[uid] = decision
    if decisions.keys() != requested:
        raise ValueError('Incomplete saved decisions')
    return decisions


def _valid_date(value):
    from datetime import date
    try:
        return isinstance(value, str) and date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def build_reviewed_board(envelope, *, origin, secret, bypass_secret=None, open_request=None):
    source = validate_publication(envelope)
    cases = [case for case in source['cases'] if case['board6'] is not None]
    decisions = read_decisions([case['jobUuid'].lower() for case in cases], origin=origin, secret=secret,
                               publication_id=source['publicationId'], bypass_secret=bypass_secret, open_request=open_request)
    rows, applied = [], []
    for case in cases:
        job_uuid = case['jobUuid'].lower()
        decision = decisions[job_uuid]
        cells = list(case['board6'])
        if decision and not decision['needsRereview']:
            cells[8] = f"Staff review: {decision['outcome']} · {decision['clientReason']}"
            cells[9] = f"Staff next check: {decision['nextCheck']}" if decision['nextCheck'] else 'No staff next check recorded'
            applied.append({'jobUuid': job_uuid, 'revision': decision['revision']})
        elif decision:
            cells[8] += f"\nStaff review needs re-review (revision {decision['revision']})"
        rows.append({'jobUuid': job_uuid, 'cells': cells, 'staffDecision': decision})
    return {'schemaVersion': 1, 'sourcePublicationId': source['publicationId'], 'rows': rows, 'applied': applied}


def publish_reviewed_board(envelope, *, out, source_path, url, read_secret, publish_secret, bypass_secret=None, opener=None):
    """Accept current source before evaluating which decisions still apply."""
    out = Path(out)
    if out.resolve() == Path(source_path).resolve() or out.is_symlink():
        raise ValueError('Use a separate reviewed Board 6 report path')
    origin = url.removesuffix('/api/kanban/publish')
    if (origin not in ORIGINS or origin == url or not read_secret or len(read_secret) < 32 or
            '\r' in read_secret or '\n' in read_secret or read_secret == publish_secret):
        raise ValueError('Use distinct credentials and the approved publisher endpoint')
    lock = out.with_name(f'.{out.name}.lock')
    try:
        lock.mkdir()
    except FileExistsError:
        raise ValueError('A reviewed Board 6 build already owns this report path') from None
    try:
        return _publish_and_replace(envelope, out, url, origin, read_secret, publish_secret, bypass_secret, opener)
    finally:
        lock.rmdir()


def _publish_and_replace(envelope, out, url, origin, read_secret, publish_secret, bypass_secret, opener):
    receipt = publish_envelope(envelope, url=url, secret=publish_secret, bypass_secret=bypass_secret, opener=opener)
    try:
        report = build_reviewed_board(envelope, origin=origin, secret=read_secret, bypass_secret=bypass_secret,
                                      open_request=opener.open if opener is not None else None)
    except ValueError as error:
        raise ValueError(f"Source publication {receipt['publicationId']} accepted. Last reviewed report retained. {error}") from None
    staged = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=out.parent, delete=False) as output:
            staged = Path(output.name)
            json.dump(report, output, ensure_ascii=False)
            output.flush()
            os.fsync(output.fileno())
        try:
            os.replace(staged, out)
        except OSError:
            raise ValueError(f"Source publication {receipt['publicationId']} accepted, but the reviewed report could not be replaced") from None
    finally:
        if staged is not None:
            staged.unlink(missing_ok=True)
    return {**receipt, 'reviewedRowCount': len(report['rows']), 'applied': report['applied']}
