"""Create/recover one optimization-only dev copy; never write the source BOT."""
import argparse
import time
from pathlib import Path
import planet


def clone(client, source, directory):
    directory = Path(directory)
    receipt = directory / 'clone.json'
    if receipt.exists():
        result = __import__('json').loads(receipt.read_text())
        info = client.identity(result['targetBotId'])
        if (result['sourceBotId'] != source or result['targetBotId'] == source
                or info['name'] != result['name'] or int(info['companyId']) != result['companyId']):
            raise planet.PlanetError('CLONE_IDENTITY_MISMATCH')
        return result
    info = client.identity(source)
    company = int(info['companyId'])
    started = directory / 'clone-started.json'
    name = 'AIOPS-OPT-' + directory.name
    if not started.exists():
        client.export(source, directory / 'source-readonly', 'dev')
        planet.save_json(started, {'sourceBotId': source, 'companyId': company, 'name': name})
        # An uncertain response is not permission to submit another copy request.
        try:
            data = client.request('/api/boss/robot/copy', params={
                'sourceRobotDefId': source, 'robotType': 0, 'newRobotName': name,
                'environment': 'dev', 'isCustomizeScene': 'true', 'targetCompanyId': company},
                method='POST', bound=False)
            planet.save_json(directory / 'clone-response.json', data)
        except Exception as exc:
            planet.save_json(directory / 'clone-response-error.json', {'error': str(exc)[:300]})
    for _ in range(30):
        found = []
        page = 1
        while True:
            rows = client.request('/api/boss/robot/list', {'companyId': company, 'pageNum': page, 'pageSize': 100}, bound=False)
            found += [row for row in rows.get('list', []) if row.get('name') == name]
            if page * 100 >= int(rows.get('total', 0)) or not rows.get('list'):
                break
            page += 1
            if page > 1000:
                raise planet.PlanetError('CLONE_LIST_INCOMPLETE')
        if len(found) > 1:
            raise planet.PlanetError('AMBIGUOUS_CLONE')
        if found:
            target = int(found[0]['robotDefId'])
            identity = client.identity(target)
            if target == source or int(identity['companyId']) != company or identity['name'] != name:
                raise planet.PlanetError('CLONE_IDENTITY_MISMATCH')
            result = {'sourceBotId': source, 'targetBotId': target, 'companyId': company,
                      'name': name, 'environment': 'dev', 'formal_publish': False}
            planet.save_json(receipt, result)
            return result
        time.sleep(4)
    raise planet.PlanetError('COPY_PENDING_INSPECT_BEFORE_RETRY')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=int)
    parser.add_argument('--out', required=True)
    args = parser.parse_args()
    print(__import__('json').dumps(clone(planet.Planet(), args.source, args.out)))
