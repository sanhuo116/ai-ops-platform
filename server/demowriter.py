"""Write generated demo content to its existing dev BOT, with backup and readback."""
import importlib.util
import json
from pathlib import Path
import sys
import uuid


def write_demo(client, planet, data):
    bot_id = int(data['botId'])
    if not str(data.get('companyId', '')).isdigit() or not str(data.get('prompt', '')).strip():
        raise ValueError('缺少目标租户ID或已生成的提示词，请先核对任务')
    robot = client.identity(bot_id)
    if str(robot.get('companyId')) != str(data['companyId']):
        raise ValueError('目标Bot不属于任务租户，已停止写入')
    plan = planet.make_prompt_plan(client, bot_id, data['prompt'])
    if not str(data.get('opening', '')).strip():
        raise ValueError('缺少已生成的开场白，已停止写入')
    plan['after']['firstAiWord'] = data['opening']
    plan['tool_order_insensitive'] = True
    for key in ('before', 'after'):
        plan[key + '_sha256'] = planet.prompt_fingerprint(plan[key], tool_order_insensitive=True)
    backup = Path(data['backupDir']) / uuid.uuid4().hex
    backup.mkdir(parents=True, mode=0o700)
    planet.save_json(backup / 'plan.json', plan)
    already = plan['before_sha256'] == plan['after_sha256']
    if not already:
        planet.save_json(backup / 'write-started.json', {'botId': bot_id, 'environment': 'dev'})
        receipt = planet.apply_prompt_plan(client, plan)
    else:
        receipt = {'readback_verified': True, 'sha256': plan['after_sha256']}
    result = {'written': True, 'readbackVerified': receipt['readback_verified'],
              'botId': str(bot_id), 'sceneDefId': robot['sceneDefId'], 'nodeId': plan['node_id'],
              'environment': 'dev', 'alreadyWritten': already, 'backupDir': str(backup),
              'promptLen': len(data['prompt']), 'openingLen': len(data['opening']),
              'sha256': receipt['sha256']}
    planet.save_json(backup / 'receipt.json', result)
    return result


def main():
    data = json.load(sys.stdin)
    spec = importlib.util.spec_from_file_location('demo_planet', data['planetScript'])
    planet = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(planet)
    print(json.dumps(write_demo(planet.Planet(), planet, data), ensure_ascii=False))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(json.dumps({'error': str(error)[:400]}, ensure_ascii=False))
        sys.exit(1)
