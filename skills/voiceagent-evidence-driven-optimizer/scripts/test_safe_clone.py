import tempfile
import unittest
from pathlib import Path
import planet
import safe_clone


class FakePlanet:
    def __init__(self):
        self.copies = 0
        self.name = ''
        self.target = 2
        self.exports = []

    def identity(self, bot):
        return {'robotDefId': bot, 'companyId': 10, 'name': self.name if bot == 2 else 'original'}

    def export(self, bot, directory, environment='dev'):
        self.exports.append((bot, environment))

    def request(self, route, params, method=None, bound=None):
        if route.endswith('/copy'):
            self.copies += 1
            self.name = params['newRobotName']
            return {'started': True}
        return {'total': 1, 'list': [{'robotDefId': self.target, 'name': self.name}]}


class SafeCloneTests(unittest.TestCase):
    def test_copy_recovery_never_resubmits_or_uses_source_as_target(self):
        with tempfile.TemporaryDirectory() as directory:
            client = FakePlanet()
            result = safe_clone.clone(client, 1, directory)
            self.assertEqual(result['targetBotId'], 2)
            self.assertEqual(client.exports, [(1, 'dev')])
            self.assertFalse(result['formal_publish'])
            self.assertEqual(safe_clone.clone(client, 1, directory), result)
            self.assertEqual(client.copies, 1)
            Path(directory, 'clone.json').unlink()  # Lost receipt: recover by name, do not copy again.
            self.assertEqual(safe_clone.clone(client, 1, directory), result)
            self.assertEqual(client.copies, 1)

    def test_source_is_not_a_legal_clone_target(self):
        with tempfile.TemporaryDirectory() as directory:
            client = FakePlanet()
            client.target = 1
            with self.assertRaises(planet.PlanetError):
                safe_clone.clone(client, 1, directory)

    def test_stale_receipt_does_not_authorize_other_bot(self):
        with tempfile.TemporaryDirectory() as directory:
            client = FakePlanet()
            safe_clone.clone(client, 1, directory)
            client.name = 'renamed-other-bot'
            with self.assertRaises(planet.PlanetError):
                safe_clone.clone(client, 1, directory)


if __name__ == '__main__':
    unittest.main()
