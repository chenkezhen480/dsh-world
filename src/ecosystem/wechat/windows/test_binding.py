import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
import psutil
from binding import findAccountProcess, checkAccountProcess, WechatOffline


class BindingTest(unittest.TestCase):
    @unittest.skipUnless(sys.platform == 'win32', 'Windows file ownership API')
    def test_lost_process_file_listing_does_not_disconnect_the_account(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / 'bot/db_storage/message/message_0.db'
            database.parent.mkdir(parents=True)
            database.touch()
            config = dict(dbDir=directory, account='bot')
            current = psutil.Process()
            started = current.create_time()
            process = SimpleNamespace(pid=current.pid, name=lambda: 'Weixin.exe', create_time=current.create_time, open_files=lambda: [])
            other = Path(directory) / 'other/db_storage/contact/contact.db'
            other.parent.mkdir(parents=True)
            other.touch()
            with database.open('rb'):
                self.assertIs(findAccountProcess(config, [process]), process)
                checkAccountProcess(process, config, started)
                with other.open('rb'):
                    with self.assertRaisesRegex(RuntimeError, '多个'): findAccountProcess(config, [process])
                    with self.assertRaises(WechatOffline): checkAccountProcess(process, config, started)
            # The PID is still alive, but it no longer owns the configured database.
            with self.assertRaises(WechatOffline): checkAccountProcess(process, config, started)
            with self.assertRaises(WechatOffline): findAccountProcess(config, [process])

    def test_only_the_unique_configured_account_can_be_selected(self):
        with tempfile.TemporaryDirectory() as directory:
            config = dict(dbDir=directory, account='bot', selfId='wxid_bot', processId=1)
            def process(pid, account, name='Weixin.exe'):
                return SimpleNamespace(pid=pid, name=lambda: name, create_time=lambda: 100,
                    open_files=lambda: [SimpleNamespace(path=str(Path(directory)/account/'db_storage/message/message_0.db'))])
            owner, bot = process(1,'owner'), process(2,'bot')
            self.assertIs(findAccountProcess(config, [owner, bot]), bot)
            with self.assertRaises(WechatOffline): findAccountProcess(config, [owner])
            with self.assertRaisesRegex(RuntimeError, '多个'): findAccountProcess(config, [bot, process(3,'bot')])
            bot.open_files=lambda: [SimpleNamespace(path=str(Path(directory)/account/'db_storage/message/message_0.db')) for account in ['bot','owner']]
            with self.assertRaisesRegex(RuntimeError, '多个'): findAccountProcess(config, [bot])

    def test_partial_file_listing_does_not_hide_a_second_binding(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            botFile = root / 'bot/db_storage/contact/contact.db'
            otherFile = root / 'other/db_storage/contact/contact.db'
            for database in (botFile, otherFile):
                database.parent.mkdir(parents=True)
                database.touch()
            config = dict(dbDir=directory, account='bot')
            direct = SimpleNamespace(pid=10, name=lambda: 'Weixin.exe', create_time=lambda: 100,
                                     open_files=lambda: [SimpleNamespace(path=str(botFile))])
            hidden = SimpleNamespace(pid=11, name=lambda: 'Weixin.exe', create_time=lambda: 100, open_files=lambda: [])
            with patch('binding.fileUsers', side_effect=lambda paths: {(10, 100), (11, 100)} if botFile in paths else set()):
                with self.assertRaisesRegex(RuntimeError, '多个微信进程'):
                    findAccountProcess(config, [direct, hidden])
            with patch('binding.fileUsers', side_effect=lambda paths: {(10, 100)} if otherFile in paths else set()):
                with self.assertRaisesRegex(RuntimeError, '同一微信进程持有多个账号'):
                    findAccountProcess(config, [direct])
                with self.assertRaises(WechatOffline):
                    checkAccountProcess(direct, config, 100)

    def test_denied_file_enumeration_still_checks_database_ownership(self):
        with tempfile.TemporaryDirectory() as directory:
            contact = Path(directory).resolve() / 'bot/db_storage/contact/contact.db'
            contact.parent.mkdir(parents=True)
            contact.touch()
            config = dict(dbDir=directory, account='bot')
            process = SimpleNamespace(pid=10, name=lambda: 'Weixin.exe', create_time=lambda: 100,
                                      open_files=Mock(side_effect=psutil.AccessDenied(pid=10)))
            with patch('binding.fileUsers', side_effect=lambda paths: {(10, 100)} if contact in paths else set()):
                self.assertIs(findAccountProcess(config, [process]), process)
                checkAccountProcess(process, config, 100)
            with patch('binding.fileUsers', return_value=set()):
                with self.assertRaisesRegex(WechatOffline, '访问受限'):
                    findAccountProcess(config, [process])
                with self.assertRaisesRegex(WechatOffline, '访问受限'):
                    checkAccountProcess(process, config, 100)

    def test_old_binding_is_rejected_when_pid_is_reused_or_account_changes(self):
        with tempfile.TemporaryDirectory() as directory:
            config = dict(dbDir=directory, account='bot', selfId='wxid_bot')
            process = SimpleNamespace(pid=10, name=lambda: 'Weixin.exe', create_time=lambda: 100,
                open_files=lambda: [SimpleNamespace(path=str(Path(directory)/'bot/db_storage/message/message_0.db'))])
            checkAccountProcess(process, config, 100)
            with self.assertRaises(WechatOffline): checkAccountProcess(process, config, 99)
            process.open_files=lambda: []
            with self.assertRaises(WechatOffline): checkAccountProcess(process, config, 100)
            process.create_time=Mock(side_effect=psutil.NoSuchProcess(10))
            with self.assertRaises(WechatOffline): checkAccountProcess(process, config, 100)


if __name__ == '__main__': unittest.main()
