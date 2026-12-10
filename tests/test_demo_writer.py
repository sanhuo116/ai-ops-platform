import copy
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'skills/voiceagent-evidence-driven-optimizer/scripts'))
import planet
from test_planet import FakeClient, CONFIG

spec = importlib.util.spec_from_file_location('demowriter', ROOT / 'server/demowriter.py')
writer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(writer)


class Client(FakeClient):
    def identity(self, bot):
        return {'robotDefId': bot, 'companyId': 67966, 'sceneDefId': 10}


class DemoWriterTests(unittest.TestCase):
    def data(self, directory):
        return {'botId': '1000001', 'companyId': '67966', 'prompt': '新提示词',
                'opening': '新开场白', 'backupDir': directory}

    def test_write_backup_readback_and_idempotence(self):
        client = Client()
        client.current['functionCallConfig'] = [{'configId': 12, 'name': 'hangup', 'configJson': '{}'}]
        with tempfile.TemporaryDirectory() as directory:
            result = writer.write_demo(client, planet, self.data(directory))
            self.assertTrue(result['readbackVerified'])
            self.assertEqual(len(client.writes), 1)
            self.assertEqual(client.current['promptList'][0]['prompt'], '新提示词')
            self.assertEqual(client.current['firstAiWord'], '新开场白')
            self.assertEqual(client.current['promptList'][1], CONFIG['promptList'][1])
            self.assertEqual(client.current['functionCallConfig'][0]['name'], 'hangup')
            plan = Path(result['backupDir']) / 'plan.json'
            self.assertEqual(plan.stat().st_mode & 0o777, 0o600)
            self.assertEqual(json.loads(plan.read_text())['before']['promptList'][0]['prompt'], 'original')
            again = writer.write_demo(client, planet, self.data(directory))
            self.assertTrue(again['alreadyWritten'])
            self.assertEqual(len(client.writes), 1)

    def test_wrong_tenant_or_missing_opening_never_writes(self):
        with tempfile.TemporaryDirectory() as directory:
            for changes in [{'companyId': '999'}, {'opening': ''}]:
                client = Client()
                with self.assertRaises(ValueError):
                    writer.write_demo(client, planet, {**self.data(directory), **changes})
                self.assertEqual(client.writes, [])

    def test_platform_tool_reordering_is_equivalent_but_behavior_changes_are_not(self):
        client = Client()
        tools = [{'configId': 1, 'name': 'flow_jump_out', 'configJson': '[{"triggerConditions": []}]'},
                 {'configId': 2, 'name': 'global_into', 'configJson': '[]'}]
        client.current['functionCallConfig'] = copy.deepcopy(tools)
        request = client.request
        def reorder(*args, **kwargs):
            request(*args, **kwargs)
            client.current['functionCallConfig'].reverse()
            for row in client.current['functionCallConfig']:
                row['configId'] += 100
        client.request = reorder
        with tempfile.TemporaryDirectory() as directory:
            self.assertTrue(writer.write_demo(client, planet, self.data(directory))['readbackVerified'])
        before = copy.deepcopy(client.current)
        client.current['functionCallConfig'][0]['configJson'] = '{"enabled":true}'
        self.assertNotEqual(planet.prompt_fingerprint(before, tool_order_insensitive=True), planet.prompt_fingerprint(client.current, tool_order_insensitive=True))

    def test_ambiguous_flow_does_not_choose_first(self):
        client = Client()
        client.nodes = lambda _: [{'sceneNodeId': 20, 'sceneFlowType': 2}, {'sceneNodeId': 21, 'sceneFlowType': 2}]
        with tempfile.TemporaryDirectory() as directory, self.assertRaisesRegex(planet.PlanetError, 'SELECT_NODE'):
            writer.write_demo(client, planet, self.data(directory))
        self.assertEqual(client.writes, [])

    def test_concurrent_edits_stop_write(self):
        client = Client()
        prompt = client.prompt
        reads = 0
        def changed(*args):
            nonlocal reads
            reads += 1
            if reads > 1:
                client.current['firstAiWord'] = '其他人已修改'
            return prompt(*args)
        client.prompt = changed
        with tempfile.TemporaryDirectory() as directory, self.assertRaisesRegex(planet.PlanetError, 'STALE_PLAN'):
            writer.write_demo(client, planet, self.data(directory))
        self.assertEqual(client.writes, [])

    def test_failed_readback_preserves_plan_without_success_receipt(self):
        client = Client()
        def corrupt(path, payload=None, **kwargs):
            client.writes.append((path, copy.deepcopy(payload)))
            client.current = copy.deepcopy(payload)
            client.current['firstAiWord'] = '保存失败'
        client.request = corrupt
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(planet.PlanetError, 'WRITE_READBACK_MISMATCH'):
                writer.write_demo(client, planet, self.data(directory))
            self.assertEqual(len(list(Path(directory).glob('*/plan.json'))), 1)
            self.assertEqual(list(Path(directory).glob('*/receipt.json')), [])


if __name__ == '__main__':
    unittest.main()
