"""Rediscover only the configured account; every live binding pins its process lifetime."""
from pathlib import Path
import psutil
from file_users import fileUsers


class WechatOffline(RuntimeError):
    pass


def processAccounts(process, root):
    try:
        files = process.open_files()
    except psutil.AccessDenied:
        # A denied process listing supplies no evidence. Verify open databases by file ownership instead.
        return None
    accounts = set()
    for item in files:
        try:
            parts = Path(item.path).resolve().relative_to(root).parts
        except ValueError:
            continue
        if len(parts) >= 3 and parts[1].lower() == 'db_storage':
            accounts.add(parts[0])
    return accounts


def accountsByProcess(root, reported):
    """Combine handle listings and per-file ownership for pairs not yet confirmed."""
    accounts = {identity: set(names or ()) for identity, names in reported.items()}
    for storage in root.glob('*/db_storage'):
        account = storage.parent.name
        pending = {identity for identity, names in accounts.items() if account not in names}
        if not pending or storage.resolve() != storage:
            continue
        # Contact is normally open while logged in, so avoid querying every shard on each live check.
        contact = storage / 'contact' / 'contact.db'
        owners = set()
        if contact.is_file() and contact.resolve().is_relative_to(storage):
            owners = fileUsers([contact]) & pending
        if owners != pending:
            files = [path for path in storage.rglob('*.db')
                     if path != contact and path.is_file() and path.resolve().is_relative_to(storage)]
            owners.update(fileUsers(files) & pending)
        for identity in owners:
            accounts[identity].add(account)
    return accounts


def checkAccountProcess(process, config, started):
    try:
        if process.create_time() != started or process.name().lower() != 'weixin.exe':
            raise WechatOffline('原微信进程已退出或变化')
        root = Path(config['dbDir']).resolve()
        identity = (process.pid, started)
        reported = processAccounts(process, root)
        accounts = accountsByProcess(root, {identity: reported})[identity]
        if accounts != {config['account']}:
            if reported is None and not accounts:
                raise WechatOffline('原微信进程的文件列表访问受限，尚未核验绑定账号')
            raise WechatOffline('原进程已不再独占绑定的微信账号')
    except (psutil.NoSuchProcess, psutil.ZombieProcess) as error:
        raise WechatOffline('原微信进程已退出') from error
    except (psutil.AccessDenied, PermissionError) as error:
        raise WechatOffline('绑定的微信进程或数据库访问受限，暂不能安全收发') from error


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
        except psutil.AccessDenied as error:
            raise WechatOffline('微信进程标识访问受限，暂不能确认账号归属') from error
    try:
        observed = accountsByProcess(root, {identity: names for identity, (_, names) in candidates.items()})
    except PermissionError as error:
        raise WechatOffline('微信数据库持有者查询访问受限，暂不能确认账号归属') from error
    matches = [(process, observed[identity]) for identity, (process, _) in candidates.items()
               if account in observed[identity]]
    if any(accounts != {account} for _, accounts in matches):
        raise RuntimeError('同一微信进程持有多个账号，禁止自动绑定')
    if len(matches) > 1: raise RuntimeError('绑定账号对应多个微信进程，禁止猜测')
    if not matches:
        if any(names is None for _, names in candidates.values()):
            raise WechatOffline('微信进程的文件列表访问受限，尚未核验绑定账号')
        raise WechatOffline('尚未发现已登录的指定微信账号')
    return matches[0][0]
