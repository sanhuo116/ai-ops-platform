"""Offline regression for cloud-readable sources omitted by DataAuth."""
import copy
import io
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'skills/qushu-xunjian/scripts'))
import tencent_query as tq
import fetch_outbound as fetch


class ScopeTests(unittest.TestCase):
    def setUp(self):
        self.config = tq._load_json_file(str(fetch.CONFIG_PATH))
        self.names = self.config['query']['explicit_read_tables']
        self.grants = {'datalakecatalog.byai_bigdata.other': {
            'name': 'DataLakeCatalog.byai_bigdata.other', 'columns': ['dt'],
        }}

    def test_three_verified_tables_are_scoped_without_fabricating_grants(self):
        before = copy.deepcopy(self.grants)
        scope = tq.query_table_scope(self.config, self.grants)
        for name in self.names:
            tq._validate_sql(f"SELECT 1 FROM {name} WHERE dt='20261207' LIMIT 1",
                             scope, self.config, self.grants)
        self.assertEqual(self.grants, before)
        self.assertEqual(len(scope), 4)

    def test_unlisted_table_and_writes_still_fail(self):
        scope = tq.query_table_scope(self.config, self.grants)
        for sql in [
            'SELECT 1 FROM DataLakeCatalog.byai_bigdata.unknown',
            f'SELECT 1 FROM {self.names[0]} JOIN unknown ON 1=1',
            f'DELETE FROM {self.names[0]}',
            f'SELECT 1 FROM {self.names[0]}; SELECT 2',
        ]:
            with self.subTest(sql=sql), self.assertRaises(tq.QueryClientError):
                tq._validate_sql(sql, scope, self.config, self.grants)

    def test_explicit_scope_cannot_change_catalog_or_database(self):
        for name in ['Other.byai_bigdata.calls', 'DataLakeCatalog.other.calls', 'calls']:
            config = copy.deepcopy(self.config)
            config['query']['explicit_read_tables'] = [name]
            with self.subTest(name=name), self.assertRaises(tq.QueryClientError):
                tq.query_table_scope(config, self.grants)

    def test_explicit_table_preserves_known_column_restrictions(self):
        table = self.names[0]
        grants = {table.lower(): {'name': table, 'columns': ['dt']}}
        scope = tq.query_table_scope(self.config, grants)
        tq._validate_sql(f'SELECT dt FROM {table}', scope, self.config, grants)
        with self.assertRaises(tq.QueryClientError):
            tq._validate_sql(f'SELECT content FROM {table}', scope, self.config, grants)

    def test_fetch_and_cli_use_same_scope_and_keep_cloud_errors(self):
        with patch.object(tq, 'load_credentials', return_value=('fake-id', 'fake-key')), \
             patch.object(tq, 'load_uin', return_value='fake-uin'), \
             patch.object(tq, 'fetch_authorized_table_grants', return_value=self.grants):
            client, _ = fetch.build_client()
            self.assertIn(self.names[0].lower(), client.authorized_tables)
            with patch.object(tq, 'run_operation', return_value={'ok': True}) as run, redirect_stdout(io.StringIO()):
                code = tq.main(['--config', str(fetch.CONFIG_PATH), '--credentials-keychain',
                                '--operation', 'submit', '--authorized-table', self.names[0],
                                '--sql', f'SELECT 1 FROM {self.names[0]}'])
                self.assertEqual(code, 0)
                self.assertIn(self.names[0].lower(), [t.lower() for t in run.call_args.kwargs['authorized_tables']])
            with patch.object(tq, 'urlopen', return_value=io.BytesIO(
                b'{"Response":{"Error":{"Code":"UnauthorizedOperation","Message":"cloud denied"}}}'
            )):
                body = tq._request_body(self.config, 'submit', f'SELECT 1 FROM {self.names[0]}', None, 1, None)
                with self.assertRaisesRegex(tq.QueryClientError, 'UnauthorizedOperation'):
                    tq._require_success(client.call('submit', body))


if __name__ == '__main__':
    unittest.main()
