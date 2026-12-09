"""由管理员在本机终端安全录入 AI Ops 的 LLM 密钥，不在聊天或配置文件中保存明文。"""
import getpass
import subprocess
import sys


def main():
    if sys.platform != 'darwin':
        raise SystemExit('当前脚本适用于 macOS 钥匙串；其他系统请通过服务环境变量配置 BYAI_API_KEY')
    key = getpass.getpass('BYAI_API_KEY（输入不显示）：').strip()
    if not key:
        raise SystemExit('未输入密钥，未修改任何配置')
    result = subprocess.run(
        ['security', 'add-generic-password', '-U', '-s', 'dsh-llm', '-a', 'BYAI_API_KEY', '-w', key],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False,
    )
    if result.returncode:
        raise SystemExit('钥匙串写入失败，请检查本机钥匙串权限')
    print('密钥已写入钥匙串。请刷新 AI Ops 环境健康页，并手动重跑失败任务。')


if __name__ == '__main__':
    main()
