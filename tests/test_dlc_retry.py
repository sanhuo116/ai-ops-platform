"""Offline terminal-task retry policy; no cloud calls or real waits."""
import copy
import io
import sys
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skills/qushu-xunjian/scripts'))
import tencent_query as tq


class Client:
    def __init__(self, outcomes):
        self.outcomes, self.submissions = outcomes, []

    def call(self, operation, body):
        if operation == 'submit':
            self.submissions.append(copy.deepcopy(body))
            return {'Response': {'TaskId': f'task-{len(self.submissions)}'}}
        state, detail = self.outcomes[len(self.submissions) - 1]
        return {'Response': {'TaskInfo': {'State': state, 'OutputMessage': detail}}}


class RetryTests(unittest.TestCase):
    def setUp(self):
        self.config = tq._load_json_file(str(Path(tq.__file__).parents[1] / 'references/config.json'))
        self.body = {'Task': {'SparkSQLTask': {'SQL': 'fixed-read-only-query'}}}

    def run_query(self, client, **kw):
        return tq.submit_and_wait(client, self.config, self.body, kw.get('wait', True), 1)

    def test_transient_recovery_reuses_identical_request_without_merging_failed_rows(self):
        client = Client([(-1, 'Engine temporarily unavailable'), (-1, 'InternalError'), (2, '')])
        with patch.object(tq.time, 'sleep') as sleep, patch.object(tq, '_fetch_result_pages', return_value={'ok': True, 'rows': [{'id': 1}]}) as fetch, redirect_stderr(io.StringIO()):
            result = self.run_query(client)
        self.assertEqual(result['rows'], [{'id': 1}])
        self.assertEqual(result['retry']['retries'], 2)
        self.assertEqual(result['retry']['failed_task_ids'], ['task-1', 'task-2'])
        self.assertEqual([c.args[0] for c in sleep.call_args_list], [1, 3])
        self.assertEqual(client.submissions, [self.body] * 3)
        fetch.assert_called_once_with(client, self.config, 'task-3')

    def test_retries_are_bounded_to_three_with_exponential_delays(self):
        client = Client([(-1, 'Service unavailable')] * 4)
        with patch.object(tq.time, 'sleep') as sleep, redirect_stderr(io.StringIO()), self.assertRaisesRegex(tq.QueryClientError, '已完成 3 次退避重试'):
            self.run_query(client)
        self.assertEqual(len(client.submissions), 4)
        self.assertEqual([c.args[0] for c in sleep.call_args_list], [1, 3, 9])

    def test_sql_permission_unknown_and_cancelled_errors_are_not_retried(self):
        for state, detail in [(-1, 'AnalysisException: [AMBIGUOUS_REFERENCE] Reference dt is ambiguous'),
                              (-1, 'ParseException: syntax error'), (-1, 'UnauthorizedOperation: permission denied'),
                              (-1, 'InternalError: permission denied'), (-1, ''), (-3, 'temporarily unavailable')]:
            with self.subTest(state=state, detail=detail):
                client = Client([(state, detail)])
                with patch.object(tq.time, 'sleep') as sleep, self.assertRaises(tq.QueryTaskError) as raised:
                    self.run_query(client)
                self.assertEqual(raised.exception.detail, detail)
                self.assertIn('task-1', str(raised.exception))
                self.assertEqual(len(client.submissions), 1)
                sleep.assert_not_called()

    def test_polling_deadline_keeps_existing_task_instead_of_resubmitting(self):
        client = Client([(1, '')])
        with patch.object(tq.time, 'monotonic', side_effect=[0, 2]), patch.object(tq.time, 'sleep') as sleep:
            result = self.run_query(client)
        self.assertEqual(result['operation'], 'query_submitted')
        self.assertEqual(result['task_id'], 'task-1')
        self.assertEqual(len(client.submissions), 1)
        sleep.assert_not_called()

    def test_no_wait_submits_once_without_querying_status(self):
        client = Client([])
        result = self.run_query(client, wait=False)
        self.assertEqual(result['status'], 'SUBMITTED')
        self.assertEqual(len(client.submissions), 1)

    def test_result_fetch_error_does_not_resubmit_entire_query(self):
        client = Client([(2, '')])
        with patch.object(tq, '_fetch_result_pages', side_effect=tq.QueryClientError('transport failure')), self.assertRaisesRegex(tq.QueryClientError, 'transport failure'):
            self.run_query(client)
        self.assertEqual(len(client.submissions), 1)


if __name__ == '__main__':
    unittest.main()
