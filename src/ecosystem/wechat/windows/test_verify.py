"""#117: what a receipt may be settled from, against real WeChatDB-shaped rows.

`sender.send` is never called here. Every case asks one question: which messages of a reply may this database row
speak for? A row that already stood for an earlier message must never stand for a later identical one.
"""
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from native import connect
from snapshot import SnapshotBusy

CHAT = 'private'


class VerifyTest(unittest.TestCase):
    def run_verify(self, rows, items, since, skip=0, busy=False, serverId=1):
        class Database:
            account, wxid, reads = 'bot-account', 'wxid_bot', 0

            def __init__(self, **_): pass

            def _message_dbs(self): return ['m.db']
            def _db_path(self, _): return 'unused.db'
            def _wal_path(self, _): return None

            def get_messages(self, _chat, limit, offset=0):
                if busy: raise SnapshotBusy('busy')
                return [dict(row) for row in rows][:limit]

            def get_message_row(self, _chat, localId, *, shard):
                return dict(server_id=serverId, content=f'raw-{localId}')

        process = SimpleNamespace(pid=123, create_time=lambda: 1, name=lambda: 'Weixin.exe')
        modules = {
            'wechatauto.db': SimpleNamespace(WeChatDB=Database),
            'wechatauto.param': SimpleNamespace(WxParam=SimpleNamespace(ENABLE_FILE_LOGGER=False)),
            'incoming': SimpleNamespace(IncomingImages=lambda *_: SimpleNamespace(read=None, readSticker=None, readReference=None)),
        }
        state = Path(tempfile.mkdtemp())
        config = dict(dbDir='unused', account='bot-account', selfId='wxid_bot', moduleFile=str(state / 'module.json'),
                      chats=[dict(id=CHAT, name='x')])
        with patch.dict(sys.modules, modules), patch('native.findAccountProcess', return_value=process), \
                patch('native.checkAccountProcess'), patch('psutil.Process', return_value=process), \
                patch('native.fileStamp', return_value=(1, 1)), patch('sender.NativeSender', return_value=Mock()):
            database, send = connect(config, state)
            try:
                return send.verify(dict(id=CHAT), items, since, skip)
            finally:
                send.close()

    @staticmethod
    def row(text, seq, localId, sender='wxid_bot', kind='文本'):
        return dict(content=text, sort_seq=seq, local_id=localId, shard='m.db', sender_username=sender, type=kind)

    def test_a_second_identical_message_is_not_proved_by_the_row_of_the_first(self):
        items = [dict(type='text', text='好'), dict(type='text', text='好')]
        rows = [self.row('好', 21, 1)]
        self.assertEqual(self.run_verify(rows, items, 20), 1, '一条记录只能证明一条消息')
        # 第一条已经记下了：它那一行先被吃掉，不能再替第二条作证。
        self.assertEqual(self.run_verify(rows, items, 20, skip=1), 0)
        self.assertEqual(self.run_verify([self.row('好', 21, 1), self.row('好', 22, 2)], items, 20, skip=1), 1)

    def test_rows_from_before_the_reply_started_are_not_evidence(self):
        items = [dict(type='text', text='好')]
        self.assertEqual(self.run_verify([self.row('好', 20, 1)], items, 20), 0, 'since 之前那条属于上一轮回复')
        self.assertEqual(self.run_verify([self.row('好', 21, 2)], items, 20), 1)

    def test_an_unreadable_snapshot_is_never_a_confirmation(self):
        items = [dict(type='text', text='好')]
        self.assertEqual(self.run_verify([self.row('好', 21, 1)], items, -1), 0, '没有起点就不再猜')
        with self.assertRaises(RuntimeError):
            self.run_verify([self.row('好', 21, 1)], items, 20, busy=True)

    def test_only_her_own_server_confirmed_rows_count(self):
        items = [dict(type='text', text='嗯')]
        self.assertEqual(self.run_verify([self.row('嗯', 21, 1, sender='wxid_friend')], items, 20), 0, '对方说的同一句话不算')
        self.assertEqual(self.run_verify([self.row('嗯', 21, 1)], items, 20, serverId=0), 0, '本地还没拿到 server_id')

    def test_the_prefix_stops_at_the_first_message_that_is_missing(self):
        items = [dict(type='text', text='一'), dict(type='text', text='二'), dict(type='text', text='三')]
        rows = [self.row('一', 21, 1), self.row('三', 23, 3)]
        self.assertEqual(self.run_verify(rows, items, 20), 1, '中间那条没证据，后面那条不能单独认')


if __name__ == '__main__':
    unittest.main()
