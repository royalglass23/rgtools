import io
import json
import unittest
from email.message import Message

from board6_staff_review import read_decisions


JOB = '41600000-0000-4000-8000-000000000001'


def response_for(cases):
    class Response(io.BytesIO):
        status = 200
        headers = Message()

    Response.headers['Content-Type'] = 'application/json'
    return lambda request, timeout: Response(json.dumps({'schemaVersion': 1, 'cases': cases}).encode())


class StaffDecisionContractTest(unittest.TestCase):
    def read(self, cases):
        return read_decisions([JOB], publication_id=JOB, origin='https://www.rgtools.co.nz', secret='x' * 32,
                              open_request=response_for(cases))

    def test_preserves_reviewed_unknown_as_distinct_from_no_decision(self):
        decision = {'revision': 1, 'outcome': 'Unknown', 'clientReason': 'Unknown',
                    'nextCheck': None, 'needsRereview': False}
        self.assertEqual(self.read([{'jobUuid': JOB, 'decision': decision}]), {JOB: decision})
        self.assertEqual(self.read([{'jobUuid': JOB, 'decision': None}]), {JOB: None})

    def test_rejects_missing_duplicate_and_unexpected_results(self):
        row = {'jobUuid': JOB, 'decision': None}
        for cases in ([], [row, row], [{**row, 'jobUuid': 'unexpected'}]):
            with self.subTest(cases=cases), self.assertRaises(ValueError):
                self.read(cases)
