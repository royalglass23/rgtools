"""Fictional-only tests; no source services or real publisher endpoints are called."""
import copy
from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from board6_publisher import build_publication, main, publish_envelope, validate_publication


HEADS = ['Job#', 'Customer', 'Address', 'Value', 'Lost on', 'Admin effort',
         'Customer contacts', 'Our contacts', 'Recorded reason / evidence', 'Review step']
DISPLAY_ID = '41100000-0000-4000-8000-000000000001'
OUTSIDE_ID = '41100000-0000-4000-8000-000000000002'
PUBLICATION_ID = '41100000-0000-4000-8000-000000000003'
NOW = datetime(2026, 12, 1, 2, tzinfo=timezone.utc)


def inputs():
    board = {'stem': 'board6-unsuccessful', 'count': 1, 'loss_review': True,
             'tables': [{'heads': HEADS[:], 'ids': [['SYN411-1']], 'rows': [
                 ['SYN411-1', 'Fictional customer', 'Fictional address', '$0', '30 Nov',
                  '3 d open · 2 notes · rec n/a', 'C 0 / E 0 / S n/a', 'n/a',
                  'Recorded source note; authority unverified', 'Review source']]}]}
    review = {'schema_version': 1, 'account': 'Royal Glass', 'as_of': '2026-12-01',
              'board6_generated': '2026-11-30T23:05:00.000Z', 'send_enabled': False,
              'queued_messages': [], 'unique_case_count': 2, 'board6_display_count': 1,
              'outside_display_count': 1, 'cases': [
                  {'uuid': DISPLAY_ID, 'job_number': 'SYN411-1', 'company_name': 'Fictional customer',
                   'job_address': 'Fictional address', 'on_saved_board6': True},
                  {'uuid': OUTSIDE_ID, 'job_number': 'SYN411-2', 'company_name': None,
                   'job_address': None, 'on_saved_board6': False}]}
    return board, review


def build(**changes):
    board, review = inputs()
    options = {'board_date': '2026-12-01', 'source_as_of': '2026-11-30T23:00:00.000Z',
               'generated_at': '2026-12-01T01:00:00.000Z', 'coverage': 'Fictional saved sources only',
               'publication_id': PUBLICATION_ID, 'completed': True, 'now': NOW}
    options.update(changes)
    return build_publication(board, review, **options)


class BuilderTests(unittest.TestCase):
    def test_copies_original_cells_and_keeps_continuation_and_actual_board_date(self):
        board, review = inputs()
        original = copy.deepcopy((board, review))
        result = build()
        self.assertEqual(result['board'], 'loss-review')
        self.assertEqual(result['boardDate'], '2026-12-01')
        self.assertEqual(result['sourceAsOf'], '2026-11-30T23:00:00.000Z')
        self.assertEqual(result['cases'][0]['board6'], ['SYN411-1', 'Fictional customer', 'Fictional address', '$0', '30 Nov', '3 d open · 2 notes · rec n/a', 'C 0 / E 0 / S n/a', 'n/a', 'Recorded source note; authority unverified', 'Review source'])
        self.assertEqual(result['cases'][1]['board6'], None)
        self.assertEqual(result['cases'][1]['evidence'], [])
        self.assertEqual((board, review), original)
        self.assertNotIn('reviewer', json.dumps(result))
        self.assertNotIn('suggestion', json.dumps(result))

    def test_requires_completed_matching_build_and_never_fabricates_missing_snapshot_time(self):
        for option in ({'completed': False}, {'source_as_of': None}, {'board_date': '2026-11-30'},
                       {'generated_at': '2026-12-01T01:00:00Z'}):
            with self.subTest(option=option), self.assertRaises(ValueError):
                build(**option)

    def test_copies_only_explicit_evidence_and_retains_unavailable_body_and_date(self):
        evidence = {'sourceId': 'synthetic-source', 'evidenceDate': None, 'basis': 'Unknown',
                    'text': None, 'sourceReference': 'Fictional reference', 'synthetic': True}
        result = build(evidence_by_uuid={DISPLAY_ID: [evidence]})
        self.assertEqual(result['cases'][0]['evidence'], [evidence])
        self.assertEqual(result['cases'][1]['evidence'], [])
        with self.assertRaises(ValueError):
            build(evidence_by_uuid={'41100000-0000-4000-8000-000000000099': [evidence]})
        with self.assertRaises(ValueError):
            build(evidence_by_uuid={DISPLAY_ID: [evidence, evidence]})

    def test_rejects_cross_job_and_partial_models_without_dropping_cases(self):
        variants = []
        board, review = inputs(); board['tables'][0]['ids'] = [['OTHER']]; variants.append((board, review))
        board, review = inputs(); review['cases'][1]['uuid'] = DISPLAY_ID; variants.append((board, review))
        board, review = inputs(); review['unique_case_count'] = 1; variants.append((board, review))
        board, review = inputs(); board['tables'][0]['heads'].reverse(); variants.append((board, review))
        for board, review in variants:
            with self.subTest(board=board['tables'][0]['ids']), self.assertRaises(ValueError):
                build_publication(board, review, board_date='2026-12-01', source_as_of='2026-11-30T23:00:00.000Z', generated_at='2026-12-01T01:00:00.000Z', coverage='Synthetic', publication_id=PUBLICATION_ID, completed=True, now=NOW)

    def test_envelope_validation_rejects_operational_or_reviewer_payload_and_bad_text(self):
        for change in ('reviewer', 'partial', 'surrogate', 'bad_date'):
            envelope = build()
            if change == 'reviewer': envelope['cases'][0]['reviewer'] = 'Invented'
            if change == 'partial': envelope['complete'] = False
            if change == 'surrogate': envelope['cases'][0]['board6'][1] = '\ud800'
            if change == 'bad_date': envelope['boardDate'] = '2026-02-30'
            with self.subTest(change=change), self.assertRaises(ValueError):
                validate_publication(envelope, now=NOW)

    def test_evidence_count_limits_match_receiver(self):
        evidence = {'sourceId': 'source', 'evidenceDate': None, 'basis': 'Synthetic', 'text': None,
                    'sourceReference': None, 'synthetic': True}
        envelope = build()
        envelope['cases'][0]['evidence'] = [dict(evidence, sourceId=str(i)) for i in range(501)]
        with self.assertRaises(ValueError):
            validate_publication(envelope, now=NOW)
        template = build()['cases'][1]
        envelope['cases'] = [dict(template, jobUuid='41100000-0000-4000-8000-' + f'{i:012d}',
                                  jobNumber='SYN-' + str(i),
                                  evidence=[dict(evidence, sourceId=str(j)) for j in range(500)])
                             for i in range(41)]
        with self.assertRaises(ValueError):
            validate_publication(envelope, now=NOW)

    def test_rejects_oversized_envelope_even_with_individually_valid_cells(self):
        envelope = build()
        envelope['cases'][0]['evidence'] = [
            {'sourceId': str(i), 'evidenceDate': None, 'basis': 'Synthetic', 'text': 'x' * 16000,
             'sourceReference': None, 'synthetic': True} for i in range(270)]
        with self.assertRaisesRegex(ValueError, '4 MiB'):
            validate_publication(envelope, now=NOW)

    def test_text_bounds_match_receiver_utf16_units_and_required_evidence_basis(self):
        evidence = {'sourceId': 'source', 'evidenceDate': None, 'basis': ' ', 'text': None,
                    'sourceReference': None, 'synthetic': True}
        with self.assertRaises(ValueError):
            build(evidence_by_uuid={DISPLAY_ID: [evidence]})
        envelope = build()
        envelope['cases'][0]['customer'] = '\U0001f600' * 8001
        with self.assertRaises(ValueError):
            validate_publication(envelope, now=NOW)


class CliTests(unittest.TestCase):
    def test_build_saves_without_network_or_credentials_and_refuses_overwrite(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            board, review = inputs()
            for name, value in [('board', board), ('review', review)]:
                (folder / (name + '.json')).write_text(json.dumps(value), encoding='utf-8')
            output = folder / 'immutable.json'
            args = ['build', '--board', str(folder / 'board.json'), '--review', str(folder / 'review.json'),
                    '--board-date', '2026-12-01', '--source-as-of', '2026-11-30T23:00:00.000Z',
                    '--generated-at', '2026-12-01T01:00:00.000Z', '--coverage', 'Fictional',
                    '--publication-id', PUBLICATION_ID, '--out', str(output)]
            with patch('board6_publisher.build_opener', side_effect=AssertionError('Network forbidden')), \
                 patch('board6_publisher.os.environ') as environment, patch('builtins.print'):
                main(args)
                accessed = [call.args[0] for call in environment.get.call_args_list]
                self.assertNotIn('KANBAN_PUBLISH_SECRET', accessed)
                self.assertNotIn('RGTOOLS_VERCEL_BYPASS_SECRET', accessed)
                original = output.read_bytes()
                with self.assertRaises(FileExistsError):
                    main(args)
                self.assertEqual(output.read_bytes(), original)
            self.assertEqual(json.loads(original)['publicationId'], PUBLICATION_ID)

    def test_send_requires_explicit_publish_flag_before_reading_envelope(self):
        with patch('sys.stderr'), self.assertRaises(SystemExit) as error:
            main(['send', '--envelope', 'nonexistent.json', '--url', 'https://www.rgtools.co.nz/api/kanban/publish'])
        self.assertEqual(error.exception.code, 2)


class SenderTests(unittest.TestCase):
    def response(self, value, status=200, content_type='application/json'):
        response = Mock()
        response.status = status
        response.headers = {'Content-Type': content_type}
        response.read.return_value = json.dumps(value).encode()
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        return response

    def test_requires_explicit_safe_url_and_checks_exact_acknowledgement(self):
        opener = Mock()
        opener.open.return_value = self.response({'outcome': 'published', 'publicationId': PUBLICATION_ID, 'duplicate': False})
        result = publish_envelope(build(), url='https://www.rgtools.co.nz/api/kanban/publish', secret='fictional-publisher-secret-at-least32', opener=opener, now=NOW)
        self.assertEqual(result['publicationId'], PUBLICATION_ID)
        self.assertFalse(result['duplicate'])
        request = opener.open.call_args.args[0]
        self.assertEqual(request.get_header('Authorization'), 'Bearer fictional-publisher-secret-at-least32')
        self.assertEqual(json.loads(request.data)['boardDate'], '2026-12-01')
        self.assertNotIn('secret', request.data.decode())
        for url in ['http://www.rgtools.co.nz/api/kanban/publish', 'https://evil.example/api/kanban/publish', 'https://www.rgtools.co.nz/api/kanban/publish?token=x']:
            with self.subTest(url=url), self.assertRaises(ValueError):
                publish_envelope(build(), url=url, secret='fictional-publisher-secret-at-least32', opener=opener, now=NOW)

    def test_identical_retry_sends_identical_bytes_without_new_uuid(self):
        opener = Mock()
        opener.open.return_value = self.response({'outcome': 'no_change', 'publicationId': PUBLICATION_ID, 'duplicate': True})
        envelope = build()
        for _ in range(2): publish_envelope(envelope, url='https://www.rgtools.co.nz/api/kanban/publish', secret='fictional-publisher-secret-at-least32', opener=opener, now=NOW)
        self.assertEqual(opener.open.call_args_list[0].args[0].data, opener.open.call_args_list[1].args[0].data)
        self.assertEqual(opener.open.call_count, 2)

    def test_rejects_redirect_html_mismatched_receipt_and_uncertain_transport(self):
        from urllib.error import URLError
        cases = [(self.response({}, status=302), None), (self.response({}, content_type='text/html'), None),
                 (self.response({'outcome': 'published', 'publicationId': 'other', 'duplicate': False}), None),
                 (None, URLError('fictional failure'))]
        for response, error in cases:
            opener = Mock(); opener.open.return_value = response; opener.open.side_effect = error
            with self.subTest(status=response.status if response else 'error'), self.assertRaises(ValueError):
                publish_envelope(build(), url='https://www.rgtools.co.nz/api/kanban/publish', secret='fictional-publisher-secret-at-least32', opener=opener, now=NOW)
            self.assertEqual(opener.open.call_count, 1)

    def test_rejects_oversized_reply_and_header_injection(self):
        opener = Mock()
        response = self.response({})
        response.read.return_value = b'x' * 16385
        opener.open.return_value = response
        with self.assertRaisesRegex(ValueError, 'size'):
            publish_envelope(build(), url='https://www.rgtools.co.nz/api/kanban/publish',
                             secret='fictional-publisher-secret-at-least32', opener=opener, now=NOW)
        for bypass in ('unsafe\r\nvalue', ''):
            with self.assertRaises(ValueError):
                publish_envelope(build(), url='https://www.rgtools.co.nz/api/kanban/publish',
                                 secret='fictional-publisher-secret-at-least32', bypass_secret=bypass,
                                 opener=opener, now=NOW)
        self.assertEqual(opener.open.call_count, 1)


if __name__ == '__main__':
    unittest.main()
