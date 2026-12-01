"""Rediscover only the configured account; every live binding pins its process lifetime."""
from pathlib import Path
import psutil
from file_users import fileUsers


class WechatOffline(RuntimeError):
    pass


def processAccounts(process, root):
    accounts = set()
    for item in process.open_files():
        try:
            parts = Path(item.path).resolve().relative_to(root).parts
        except ValueError:
            continue
        if len(parts) >= 3 and parts[1].lower() == 'db_storage':
            accounts.add(parts[0])
    return accounts


def databaseAccounts(root, identities):
    accounts = {identity: set() for identity in identities}
    for storage in root.glob('*/db_storage'):
        if storage.resolve() != storage:
            continue
        files = [path for path in storage.rglob('*.db') if path.is_file() and path.resolve().is_relative_to(storage)]
        # Contact is normally open while logged in, so avoid querying every shard on each live check.
        contact = storage / 'contact' / 'contact.db'
        owners = fileUsers([contact]).intersection(accounts) if contact in files else set()
        if len(owners) < len(accounts):
            owners.update(fileUsers([path for path in files if path != contact]).intersection(accounts))
        for identity in owners:
            accounts[identity].add(storage.parent.name)
    return accounts


def checkAccountProcess(process, config, started):
    try:
        if process.create_time() != started or process.name().lower() != 'weixin.exe':
            raise WechatOffline('原微信进程已退出或变化')
        root = Path(config['dbDir']).resolve()
        accounts = processAccounts(process, root)
        if not accounts:
            # Windows process-wide handle enumeration can omit open files. Verify ownership by file.
            identity = (process.pid, started)
            accounts = databaseAccounts(root, [identity])[identity]
        if accounts != {config['account']}:
            raise WechatOffline('原进程已不再独占绑定的微信账号')
    except (psutil.NoSuchProcess, psutil.ZombieProcess) as error:
        raise WechatOffline('原微信进程已退出') from error


def findAccountProcess(config, processes=None):
    root, account = Path(config['dbDir']).resolve(), config['account']
    provided = processes is not None
    if processes is None:
        processes = (process for process in psutil.process_iter(['name']) if (process.info['name'] or '').lower() == 'weixin.exe')
    candidates = {}
    for candidate in processes:
        try:
            # A fresh Process avoids carrying cached creation times across PID reuse.
            process = candidate if provided else psutil.Process(candidate.pid)
            if process.name().lower() != 'weixin.exe': continue
            candidates[(process.pid, process.create_time())] = (process, processAccounts(process, root))
        except (psutil.NoSuchProcess, psutil.ZombieProcess):
            continue
    matches = [(process, accounts) for process, accounts in candidates.values() if account in accounts]
    if not matches and candidates:
        observed = databaseAccounts(root, candidates)
        matches = [(process, accounts | observed[identity]) for identity, (process, accounts) in candidates.items()
                   if account in observed[identity]]
    if any(accounts != {account} for _, accounts in matches):
        raise RuntimeError('同一微信进程持有多个账号，禁止自动绑定')
    if len(matches) > 1: raise RuntimeError('绑定账号对应多个微信进程，禁止猜测')
    if not matches: raise WechatOffline('尚未发现已登录的指定微信账号')
    return matches[0][0]
