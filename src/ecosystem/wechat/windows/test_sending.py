import tempfile
import unittest
import threading
import io
import json
import sqlite3
from contextlib import closing, nullcontext
from urllib.error import HTTPError
from unittest.mock import Mock, patch
from pathlib import Path
from adapter import HomeBusy, HomeRequestError, LoopWatchdog, MessageStore, flushOutgoing, main, watch
from outgoing import SendUnconfirmed
from snapshot import NotSent


class SendingTest(unittest.TestCase):
    def test_loop_watchdog_trips_when_heartbeat_stops_advancing(self):
        tripped = threading.Event()
        with LoopWatchdog(0.15, onTimeout=tripped.set) as watchdog:
            self.assertFalse(tripped.wait(0.08))
            watchdog.beat()
            self.assertTrue(tripped.wait(0.5))

    def test_outgoing_reads_and_each_send_get_separate_stall_deadlines(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            store = MessageStore(root / 'state.sqlite')
            config = dict(selfId='bot', moduleFile=str(root / 'wechat.json'), chats=[
                dict(id='group@chatroom', name='家人'), dict(id='private', name='伙伴'),
            ])
            request = dict(id='read', accountId='bot', chatId='group@chatroom', limit=2)
            job = dict(id='a' * 64, accountId='bot', chatId='private', messages=[
                dict(type='text', text='第一句'), dict(type='text', text='第二句'),
            ])
            work = iter((dict(read=request, job=job), {}))
            deadlines = []
            try:
                with patch('faulthandler.dump_traceback_later') as arm, patch('faulthandler.cancel_dump_traceback_later') as cancel, patch('adapter.postHome', return_value={}):
                    def recordDeadline(label):
                        deadlines.append((label, arm.call_count, cancel.call_count))

                    def readRows(chatId, **_):
                        recordDeadline(chatId)
                        return []

                    database = Mock()
                    database.get_messages.side_effect = readRows
                    flushOutgoing(config, database, store, lambda _, item: recordDeadline(item['text']),
                                  poll=lambda _: next(work), report=lambda *_: None)

                    self.assertEqual(list(dict.fromkeys(deadlines)), [
                        ('group@chatroom', 1, 0), ('private', 2, 1), ('第一句', 3, 2), ('第二句', 4, 3),
                    ])
                    self.assertEqual(cancel.call_count, 4)
                self.assertEqual(store.reply(job['id']), dict(id=job['id'], confirmed=2, status='sent'))
            finally:
                store.close()

    def test_pending_incoming_holds_only_its_own_chat_while_other_chats_and_outgoing_keep_running(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('family@chatroom', 10); store.baseline('private', 20)
            store.begin('family@chatroom', 'm.db:11', 11)
            config = dict(selfId='bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='family@chatroom', name='家人', trigger='all'), dict(id='private', name='伙伴')])
            job = dict(id='b' * 64, accountId='bot', chatId='private', messages=[dict(type='text', text='独立消息')])
            poll = Mock(side_effect=[dict(job=job), {}, {}, {}, {}, StopIteration('done')])
            rows = {'family@chatroom': [dict(local_id=12, shard='m.db', sort_seq=12, type='文本', sender_username='aunt', content='群里新消息')],
                    'private': [dict(local_id=21, shard='m.db', sort_seq=21, type='文本', sender_username='owner', content='私聊还在')]}
            database = Mock(); database.get_messages.side_effect = lambda chat, limit, offset=0: rows[chat][offset:offset + limit]
            asked, send = [], Mock()
            try:
                with patch('adapter.time.sleep'), patch('sys.stderr') as stderr, self.assertRaises(StopIteration):
                    watch(config, database, store, send, ask=lambda _file, message: asked.append(message['text']) or dict(text=''), report=lambda *_: None, poll=poll)
                send.assert_called_once_with(config['chats'][1], dict(type='text', text='独立消息'))
                self.assertEqual(asked, ['私聊还在'], 'a group waiting to be checked no longer stops private chats')
                self.assertEqual(store.cursor('family@chatroom'), 10, 'the held group is not read past its unconfirmed message')
                self.assertEqual(store.pendingChats(), {'family@chatroom': 'm.db:11'})
                self.assertEqual(''.join(call.args[0] for call in stderr.write.call_args_list).count('仅此聊天'), 1, 'said once, not every poll')
            finally: store.close()

    def test_a_message_the_busy_home_never_took_in_is_handed_over_again_instead_of_holding_the_chat(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('private', 20); store.baseline('other', 30)
            config = dict(selfId='bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='private', name='伙伴'), dict(id='other', name='朋友')])
            rows = {'private': [dict(local_id=21, shard='m.db', sort_seq=21, type='文本', sender_username='owner', content='你还在忙吗')],
                    'other': [dict(local_id=31, shard='m.db', sort_seq=31, type='文本', sender_username='friend', content='在吗')]}
            database = Mock(); database.get_messages.side_effect = lambda chat, limit, offset=0: rows[chat][offset:offset + limit]
            answers = {'你还在忙吗': [HomeBusy('DSH HTTP 409: home busy'), dict(text='')], '在吗': [dict(text='')]}
            asked = []
            def ask(_file, message):
                asked.append(message['text']); answer = answers[message['text']].pop(0)
                if isinstance(answer, Exception): raise answer
                return answer
            poll = Mock(side_effect=[{}] * 12 + [StopIteration('done')])
            try:
                with patch('adapter.time.sleep'), patch('adapter.time.monotonic', side_effect=range(0, 10_000, 10)), patch('sys.stderr') as stderr, self.assertRaises(StopIteration):
                    watch(config, database, store, Mock(), ask=ask, report=lambda *_: None, poll=poll)
                self.assertEqual(asked, ['你还在忙吗', '在吗', '你还在忙吗'], 'the other chat goes on; the busy one is asked again')
                self.assertEqual(store.pendingChats(), {}, 'nothing waits for a person to check')
                self.assertEqual(store.cursor('private'), 21)
                self.assertIn('不会重复', ''.join(call.args[0] for call in stderr.write.call_args_list))
            finally: store.close()

    def test_lost_inbound_ack_retries_the_same_batch_after_adapter_restart(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'state.sqlite'
            config = dict(selfId='bot', moduleFile='module', _inboundReceipts=True,
                          chats=[dict(id='private', name='伙伴')])
            row = dict(local_id=21, shard='m.db', sort_seq=21, type='文本', sender_username='owner', content='在吗')
            database = Mock()
            database.get_messages.side_effect = lambda _chat, limit, offset=0: [row][offset:offset + limit]
            attempts = []

            def lostReply(_file, message):
                attempts.append(message.copy())
                raise HomeRequestError('response lost after enqueue')

            def restored(_file, message):
                attempts.append(message.copy())
                return dict(text='')

            for ask in (lostReply, restored):
                store = MessageStore(path)
                try:
                    store.baseline('private', 20)
                    with patch('adapter.time.sleep'), patch('adapter.time.monotonic', side_effect=range(0, 10000, 10)), patch('sys.stderr'), self.assertRaises(StopIteration):
                        def poll(_config):
                            if ask is lostReply and len(attempts) == 1 and store.pendingInbound(store.pendingChats(), config['chats'])['items'][0].get('error'):
                                raise StopIteration('restart adapter')
                            if ask is restored and len(attempts) == 2 and not store.pendingChats():
                                raise StopIteration('restart adapter')
                            return {}
                        watch(config, database, store, Mock(), ask=ask, report=lambda *_: None, poll=poll)
                    self.assertEqual(store.cursor('private'), 20 if ask is lostReply else 21)
                finally:
                    store.close()
                if ask is lostReply:
                    self.assertRegex(attempts[0].get('deliveryId', ''), r'^[a-f0-9]{32}$')
            self.assertEqual(attempts, [attempts[0], attempts[0]])

    def test_uncertain_claim_only_reports_its_receipt_and_does_not_block_the_next_job(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('private', 10); store.beginReply('a' * 64, 1, 'private', 10)
            config = dict(selfId='bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='private', name='伙伴')])
            first = dict(id='a' * 64, accountId='bot', chatId='private', messages=[dict(type='text', text='结果不明，不能再发')])
            second = {**first, 'id': 'b' * 64, 'messages': [dict(type='text', text='另一条独立任务')]}
            work = [dict(job=first), dict(job=second), {}]
            send, report = Mock(), Mock()
            try:
                flushOutgoing(config, None, store, send, poll=lambda _: work.pop(0), report=report)
                send.assert_called_once_with(config['chats'][0], second['messages'][0])
                self.assertEqual(store.reply(first['id'])['status'], 'uncertain')
                self.assertEqual(store.reply(second['id'])['status'], 'sent')
                self.assertEqual(store.pendingChats(), {}, 'an uncertain outbound send must not hold incoming messages')
                with self.assertRaisesRegex(RuntimeError, 'outgoing:'): store.checkPending()
            finally: store.close()

    def test_failed_generation_is_not_repeated_while_its_queued_reply_can_still_send(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite'); store.baseline('private', 10)
            file = root / 'wechat.json'
            file.write_text('{"origin":"http://127.0.0.1:1234","path":"/dsh-world/worlds/default/wechat/ask","token":"secret"}', encoding='utf-8')
            config = dict(selfId='bot', moduleFile=str(file), chats=[dict(id='private', name='伙伴')], pollSeconds=0.001)
            row = dict(local_id=11, shard='m.db', sort_seq=11, type='文本', sender_username='owner', content='在吗')
            database = Mock(); database.get_messages.side_effect = lambda _chat, limit, offset=0: [row][offset:offset + limit]
            job = dict(id='a' * 64, accountId='bot', chatId='private', messages=[dict(type='text', text='已经生成的回复')])
            sent, polls, reports = [], [0], []
            def poll(config):
                polls[0] += 1
                if config.get('_pendingInbound'): reports.append(config['_pendingInbound'])
                if polls[0] > 4 and sent: raise StopIteration('done')
                return dict(job=job) if store.seen('private', 'm.db:11') and not sent else {}
            error = HTTPError('http://127.0.0.1:1234', 503, 'Unavailable', {}, io.BytesIO(b'{"error":"delivery must be checked"}'))
            try:
                with patch('adapter.urlopen', side_effect=error) as request, patch('sys.stderr'), self.assertRaises(StopIteration):
                    watch(config, database, store, lambda _chat, item: sent.append(item), report=lambda *_: None, poll=poll)
                self.assertEqual(request.call_count, 1)
                self.assertEqual(sent, job['messages'])
                self.assertEqual(store.cursor('private'), 10)
                with self.assertRaisesRegex(RuntimeError, 'm.db:11'): store.checkPending()
                self.assertEqual(reports[-1], dict(items=[dict(chatId='private', messageId='m.db:11', error='DSH HTTP 503: delivery must be checked')], total=1))
            finally: store.close()
            store = MessageStore(root / 'state.sqlite')
            try:
                self.assertEqual(store.pendingInbound(store.pendingChats(), config['chats']), reports[-1])
                store.acknowledge('private', 'm.db:11')
                self.assertEqual(store.pendingInbound(store.pendingChats(), config['chats']), dict(items=[], total=0))
            finally: store.close()

    def test_model_wait_does_not_block_native_delivery_or_require_the_turn_to_end(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);store=MessageStore(root/'state.sqlite');store.baseline('private',10)
            row=dict(local_id=2,shard='m.db',sort_seq=11,type='文本',sender_username='owner',content='来聊天')
            class Database:
                def get_messages(self,_chat,limit,offset=0):return [row][offset:offset+limit]
            config=dict(selfId='wxid_bot',moduleFile=str(root/'wechat.json'),chats=[dict(id='private',name='伙伴')],pollSeconds=0.01)
            jobs=[];sent=[];delivered=threading.Event()
            def ask(*_):
                jobs.append(dict(id='a'*64,accountId='wxid_bot',chatId='private',messages=[dict(type='text',text='边聊边发')]))
                if not delivered.wait(1):raise RuntimeError('model waited for delivery, but native sender was blocked')
                return dict(text='现在整轮才结束')
            def send(_chat,item):sent.append(item['text']);delivered.set()
            def poll(_):
                if store.cursor('private')==11:raise StopIteration('本轮验证完成')
                return dict(job=jobs.pop(0) if jobs else None)
            try:
                with self.assertRaises(StopIteration):
                    watch(config,Database(),store,send,ask=ask,report=lambda *_:None,poll=poll)
                self.assertEqual(sent,['边聊边发']);store.checkPending()
            finally:store.close()

    def test_confirmed_send_only_reposts_receipt_after_host_network_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);store=MessageStore(root/'state.sqlite');store.baseline('private',10)
            config=dict(selfId='wxid_bot',moduleFile=str(root/'wechat.json'),chats=[dict(id='private',name='伙伴')])
            job=dict(id='a'*64,accountId='wxid_bot',chatId='private',messages=[dict(type='text',text='只发一次')])
            sent=[]
            def offline(*_):raise RuntimeError('回执网络失败')
            try:
                with self.assertRaisesRegex(RuntimeError,'回执网络失败'):
                    flushOutgoing(config,None,store,lambda _chat,item:sent.append(item),poll=lambda _:dict(job=job),report=offline)
                store.checkPending()
                jobs=[job,None];receipts=[]
                flushOutgoing(config,None,store,lambda *_:sent.append('重复'),poll=lambda _:dict(job=jobs.pop(0)),report=lambda _file,r:receipts.append(r))
                self.assertEqual(len(sent),1)
                self.assertEqual(receipts[-1],dict(id='a'*64,confirmed=1,status='sent'))
            finally:store.close()

    def test_proactive_and_reactive_jobs_share_ordered_delivery_without_model_requests(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            config = dict(selfId='wxid_bot', moduleFile=str(root/'wechat.json'), chats=[dict(id='private',name='伙伴'),dict(id='family@chatroom',name='家人',trigger='mention')])
            store.baseline('private',10); store.baseline('family@chatroom',20)
            jobs = [dict(id='a'*64, accountId='wxid_bot', chatId='private', messages=[dict(type='text',text='主动一句'),dict(type='text',text='再一句')]),
                    dict(id='b'*64, accountId='wxid_bot', chatId='family@chatroom', messages=[dict(type='text',text='群里一句')])]
            sent, receipts = [], []
            def poll(_config): return dict(job=jobs.pop(0) if jobs else None)
            try:
                flushOutgoing(config, None, store, lambda chat,item: sent.append((chat['id'],item['text'])), poll=poll, report=lambda _file,receipt: receipts.append(receipt))
                self.assertEqual(sent,[('private','主动一句'),('private','再一句'),('family@chatroom','群里一句')])
                self.assertEqual([(r['confirmed'],r['status']) for r in receipts],[(2,'sent'),(1,'sent')])
                store.checkPending()
            finally: store.close()

    def test_uncertain_delivery_is_never_replayed_after_restart_and_keeps_manual_barrier(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root/'state.sqlite'); store.baseline('private',10)
            config=dict(selfId='wxid_bot',moduleFile=str(root/'wechat.json'),chats=[dict(id='private',name='伙伴')])
            job=dict(id='a'*64,accountId='wxid_bot',chatId='private',messages=[dict(type='text',text='一'),dict(type='text',text='二')])
            sent,receipts=[],[]
            def send(_chat,item):
                sent.append(item['text'])
                if len(sent)==2:raise RuntimeError('断开，结果不明')
            try:
                with self.assertRaisesRegex(RuntimeError,'第 2/2 条'):
                    flushOutgoing(config,None,store,send,poll=lambda _config:dict(job=job),report=lambda _file,r:receipts.append(r))
                self.assertEqual(receipts[-1],dict(id='a'*64,confirmed=1,status='uncertain'))
                store.close();store=MessageStore(root/'state.sqlite')
                jobs = [job, None]
                flushOutgoing(config,None,store,send,poll=lambda _config:dict(job=jobs.pop(0)),report=lambda *_:None)
                with self.assertRaisesRegex(RuntimeError,'尚未确认'): store.checkPending()
                self.assertEqual(sent,['一','二'])
            finally:store.close()

    def test_received_claim_with_an_existing_receipt_only_reposts_receipt(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);store=MessageStore(root/'state.sqlite')
            store.beginReply('a'*64,1);store.confirmReply('a'*64,1)
            config=dict(selfId='wxid_bot',moduleFile=str(root/'wechat.json'),chats=[dict(id='private',name='伙伴')])
            job=dict(id='a'*64,accountId='wxid_bot',chatId='private',messages=[dict(type='text',text='已经发过')])
            jobs=[job,None]; sent,receipts=[],[]
            try:
                flushOutgoing(config,None,store,lambda *_:sent.append(True),poll=lambda _config:dict(job=jobs.pop(0)),report=lambda _file,r:receipts.append(r))
                self.assertEqual(sent,[])
                self.assertEqual(receipts[-1]['status'],'sent')
            finally:store.close()

    def test_job_cannot_override_bound_account_or_allowlist(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);store=MessageStore(root/'state.sqlite')
            config=dict(selfId='wxid_bot',moduleFile=str(root/'wechat.json'),chats=[dict(id='private',name='伙伴')])
            job=dict(id='a'*64,accountId='wxid_other',chatId='private',messages=[dict(type='text',text='不要发送')])
            sent=[]
            try:
                with self.assertRaises(ValueError):flushOutgoing(config,None,store,lambda *_:sent.append(True),poll=lambda _config:dict(job=job))
                job={**job,'accountId':'wxid_bot','chatId':'unselected'}
                with self.assertRaises(ValueError):flushOutgoing(config,None,store,lambda *_:sent.append(True),poll=lambda _config:dict(job=job))
                self.assertEqual(sent,[])
            finally:store.close()

    def test_a_reply_that_cannot_be_prepared_fails_alone_and_the_queue_goes_on(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);store=MessageStore(root/'state.sqlite');store.baseline('private',10)
            # She is answering this message when the reply comes; it must not be left unconfirmed.
            store.begin('private','m.db:11',11)
            config=dict(selfId='wxid_bot',moduleFile=str(root/'wechat.json'),chats=[dict(id='private',name='伙伴')])
            jobs=[dict(id='a'*64,accountId='wxid_bot',chatId='private',messages=[dict(type='text',text='带表情'),dict(type='sticker',stickerId='st_missing00000')]),
                  dict(id='b'*64,accountId='wxid_bot',chatId='private',messages=[dict(type='text',text='后面一句')]),None]
            sent,receipts=[],[]
            try:
                with patch('sys.stderr') as stderr:
                    flushOutgoing(config,None,store,lambda _chat,item:sent.append(item['text']),poll=lambda _config:dict(job=jobs.pop(0)),report=lambda _file,r:receipts.append(r))
                self.assertEqual(sent,['后面一句'])
                self.assertEqual([(r['id'][0],r['confirmed'],r['status']) for r in receipts],[('a',0,'failed'),('b',1,'sent')])
                self.assertIn('整批未发送',''.join(call.args[0] for call in stderr.write.call_args_list))
                store.finish('private','m.db:11',11)
                store.checkPending()
            finally:store.close()


    def test_an_uncertain_receipt_settles_in_the_same_poll_because_the_host_never_redelivers_it(self):
        """sending.ts hands a job out once: `nextJob` reads only `claimed` and `queued`, so an `uncertain` receipt
        takes it out of the queue for good. Waiting for the same job to come round again would mean never checking;
        the store is read before the receipt is reported instead. Only a send this run really submitted is checked."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('private', 20)
            replyId = 'c' * 64
            config = dict(selfId='wxid_bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='private', name='伙伴')])
            host = HostQueue(dict(id=replyId, accountId='wxid_bot', chatId='private',
                                  messages=[dict(type='text', text='第一句'), dict(type='text', text='第二句')]))
            sent = []
            def send(_chat, item):
                sent.append(item['text'])
                if item['text'] == '第二句': raise SendUnconfirmed('目标聊天尚未确认')
            send.verify = Mock(return_value=1)  # WeChat's own store already holds the second message
            try:
                with patch('sys.stderr'):
                    flushOutgoing(config, None, store, send, poll=host.poll, report=host.report)
                self.assertEqual(host.dispatched, 1, 'the host never hands the same reply out again')
                self.assertEqual(host.job['status'], 'sent', 'and it is told the truth the first time')
                self.assertEqual(store.reply(replyId), dict(id=replyId, confirmed=2, status='sent'))
                self.assertEqual(host.receipts, [(2, 'sent')])
                self.assertEqual(send.verify.call_count, 1, 'checked once, from the store, before the receipt went out')
                self.assertEqual(send.verify.call_args.args[3], 1, 'only the messages after the recorded one are counted')
                self.assertEqual(len(send.verify.call_args.args[1]), 2, '复核窗口止于真正提交过的第二条')
                self.assertEqual(sent, ['第一句', '第二句'], 'nothing is sent twice')
            finally:
                store.close()

    def test_without_proof_an_uncertain_receipt_stays_uncertain_and_is_checked_once(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('private', 20)
            replyId = 'd' * 64
            config = dict(selfId='wxid_bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='private', name='伙伴')])
            host = HostQueue(dict(id=replyId, accountId='wxid_bot', chatId='private',
                                  messages=[dict(type='text', text='第一句'), dict(type='text', text='第二句')]))
            def send(_chat, item):
                if item['text'] == '第二句': raise SendUnconfirmed('目标聊天尚未确认')
            send.verify = Mock(return_value=0)  # nothing carries a server_id yet
            try:
                with patch('sys.stderr'):
                    flushOutgoing(config, None, store, send, poll=host.poll, report=host.report)
                self.assertEqual(host.dispatched, 1)
                self.assertEqual(host.job['status'], 'uncertain', 'no evidence, no claim')
                self.assertEqual(store.reply(replyId), dict(id=replyId, confirmed=1, status='uncertain'))
                self.assertEqual(host.receipts, [(1, 'uncertain')], 'reported once, not polled over and over')
                self.assertEqual(send.verify.call_count, 1)
                # 之后再轮询也不会有这个任务了：宿主的队列里没有它。
                self.assertEqual(host.poll(config), {})
            finally:
                store.close()

    def test_a_restart_only_reposts_what_was_recorded_and_never_matches_content(self):
        """The only way the same job is seen twice: the adapter died after sending and before reporting.

        重启后不做内容推断：这条回复到底发到哪一步，本进程没有提交过任何一次发送，聊天里出现同样一句话也可能是
        别的设备发的。所以只补报已记下的状态，保持待核对。
        """
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('private', 20)
            replyId = 'e' * 64
            config = dict(selfId='wxid_bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='private', name='伙伴')])
            host = HostQueue(dict(id=replyId, accountId='wxid_bot', chatId='private',
                                  messages=[dict(type='text', text='只发这一条')]), claimed=True)
            store.beginReply(replyId, 1, 'private', 20, 20)
            send = Mock(); send.verify = Mock(return_value=1)  # 就算聊天里真有一行同样的字也不认
            try:
                with patch('sys.stderr'):
                    flushOutgoing(config, None, store, send, poll=host.poll, report=host.report)
                send.assert_not_called()
                send.verify.assert_not_called()
                self.assertEqual(host.job['status'], 'uncertain')
                self.assertEqual(store.reply(replyId), dict(id=replyId, confirmed=0, status='uncertain'))
                self.assertEqual(host.receipts, [(0, 'uncertain')])
                with self.assertRaisesRegex(RuntimeError, '尚未确认'): store.checkPending()
            finally:
                store.close()

    def test_a_restart_reposts_a_finished_receipt_and_ends_the_local_check(self):
        """回执已经记账为 sent、上报却丢失：重启补报后，本地 outgoing 待核对记录也要结束。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('private', 20)
            replyId = 'e2' * 32
            config = dict(selfId='wxid_bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='private', name='伙伴')])
            host = HostQueue(dict(id=replyId, accountId='wxid_bot', chatId='private',
                                  messages=[dict(type='text', text='只发这一条')]), claimed=True)
            store.beginReply(replyId, 1, 'private', 20, 20)
            store.confirmReply(replyId, 1)  # 发出并记下了，上报没来得及
            send = Mock()
            try:
                with patch('sys.stderr'):
                    flushOutgoing(config, None, store, send, poll=host.poll, report=host.report)
                send.assert_not_called()
                self.assertEqual(host.job['status'], 'sent')
                self.assertEqual(host.receipts, [(1, 'sent')])
                store.checkPending()
            finally:
                store.close()


    def test_a_receipt_that_cannot_be_written_never_drops_the_rest_of_the_reply(self):
        """一条回执写不进去，只是账没记上；剩下的消息照样要发出去，发完再如实报「全部已发出」。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('private', 20)
            replyId = 'f' * 64
            config = dict(selfId='wxid_bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='private', name='伙伴')])
            host = HostQueue(dict(id=replyId, accountId='wxid_bot', chatId='private',
                                  messages=[dict(type='text', text='一'), dict(type='text', text='二')]))
            real, calls = store.confirmReply, {'n': 0}
            def flaky(rid, count):
                calls['n'] += 1
                if calls['n'] <= 2: raise RuntimeError('disk full')  # 每条都写不进去，收尾补记那一次才成功
                return real(rid, count)
            sent, logs = [], io.StringIO()
            def send(_chat, item): sent.append(item['text'])
            send.verify = Mock(return_value=1)
            try:
                with patch.object(store, 'confirmReply', side_effect=flaky), patch('sys.stderr', logs):
                    flushOutgoing(config, None, store, send, poll=host.poll, report=host.report)
                self.assertEqual(sent, ['一', '二'], '账没记上不是丢消息的理由')
                send.verify.assert_not_called()  # 回执没记上不等于结果不明：不拿聊天内容去补认
                self.assertEqual(host.job['status'], 'sent')
                self.assertEqual(store.reply(replyId), dict(id=replyId, confirmed=2, status='sent'))
                self.assertIn('回执没能记下', logs.getvalue())
                store.checkPending()
            finally:
                store.close()


    def test_an_adapter_that_restarts_mid_send_reports_its_receipt_only_after_the_queue_is_polled(self):
        """真正的启动顺序是 watch()：先发队列，再补报剩下的回执。

        回执先报就等于替宿主把这个任务关掉（sending.ts 只下发 claimed/queued），重启后的适配器连自己这条回复
        都看不到，也就没机会按规则收尾。这里不猜发送结果，但顺序必须是先队列、后回执。
        """
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('private', 20)
            replyId = 'c3' * 32
            config = dict(selfId='wxid_bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='private', name='伙伴')])
            host = HostQueue(dict(id=replyId, accountId='wxid_bot', chatId='private',
                                  messages=[dict(type='text', text='只发这一条')]), claimed=True)
            store.beginReply(replyId, 1, 'private', 20, 20)  # 重启前已经记下回执，还没上报
            database = Mock(); database.get_messages.side_effect = lambda _chat, limit, offset=0: []
            send = Mock(); send.verify = Mock(return_value=1)
            def poll(config):
                if host.job['status'] not in ('queued', 'claimed'): raise StopIteration('done')
                return host.poll(config)
            try:
                with patch('sys.stderr'), self.assertRaises(StopIteration):
                    watch(config, database, store, send, report=host.report, poll=poll)
                self.assertEqual(host.dispatched, 1, '任务仍在下发队列里，适配器还能看到自己这条回复')
                self.assertEqual(host.receipts, [(0, 'uncertain')], '上报的是已记下的状态，不是猜出来的结果')
                send.verify.assert_not_called()
                send.assert_not_called()
            finally:
                store.close()

    def test_terminal_receipt_and_pending_marker_roll_back_together(self):
        for outcome in ('sent', 'settled', 'failed'):
            with self.subTest(outcome=outcome), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                with closing(MessageStore(root / 'state.sqlite')) as store:
                    store.baseline('private', 20)
                    replyId = 'c' * 64
                    config = dict(selfId='bot', moduleFile=str(root / 'wechat.json'),
                                  chats=[dict(id='private', name='伙伴')])
                    host = HostQueue(dict(id=replyId, accountId='bot', chatId='private', messages=[
                        dict(type='invalid' if outcome == 'failed' else 'text', text='只发一次'),
                    ]))
                    send = Mock(side_effect=SendUnconfirmed('未确认') if outcome == 'settled' else None)
                    send.verify = Mock(return_value=1)
                    store.db.executescript("""
                        CREATE TRIGGER fail_marker_update BEFORE UPDATE ON messages
                        WHEN OLD.messageId LIKE 'outgoing:%' AND NEW.status='done'
                        BEGIN SELECT RAISE(ABORT, 'cannot update pending marker'); END;
                    """)
                    expected = self.assertRaisesRegex(sqlite3.IntegrityError, 'cannot update pending marker') if outcome == 'failed' else nullcontext()
                    with patch('sys.stderr'), expected:
                        flushOutgoing(config, None, store, send, poll=host.poll, report=host.report)
                    self.assertEqual(store.reply(replyId), dict(id=replyId, confirmed=0, status='uncertain'))
                    self.assertNotIn(host.job['status'], ('sent', 'failed'))
                    with self.assertRaisesRegex(RuntimeError, 'outgoing:'):
                        store.checkPending()
                    if outcome == 'failed':
                        send.assert_not_called()
                    else:
                        send.assert_called_once()
                        if outcome == 'settled':
                            send.verify.assert_called_once()

    def test_manual_send_recovers_old_terminal_markers_without_access_to_host(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            stateDir = root / 'account'
            stateDir.mkdir()
            configPath = root / 'wechat.json'
            chat = dict(id='private', name='伙伴')
            configPath.write_text(json.dumps(dict(account='account', selfId='bot', moduleFile='missing.json',
                                                  dbDir='unused', chats=[chat])), encoding='utf-8')
            path = stateDir / 'state.sqlite'
            store = MessageStore(path)
            try:
                store.baseline('private', 20)
                # The old version could commit a posted terminal receipt, then leave the marker pending.
                for rid, confirmed, status in [('a' * 64, 1, 'sent'), ('b' * 64, 0, 'failed')]:
                    store.beginReply(rid, 1, 'private', 30)
                    with store.db:
                        store.db.execute('UPDATE receipts SET confirmed=?,status=?,posted=1 WHERE replyId=?',
                                         (confirmed, status, rid))
            finally:
                store.close()
            database, send = Mock(), Mock()
            argv = ['adapter.py', 'send', '--config', str(configPath), '--chat', 'private', '--text', '手动发送', '--allow-send']
            with patch('sys.argv', argv), patch('adapter.exclusiveRun', return_value=nullcontext()), \
                 patch('native.connect', return_value=(database, send)), patch('adapter.postHome') as post, patch('sys.stdout'):
                main()
            send.assert_called_once_with(chat, '手动发送')
            post.assert_not_called()
            store = MessageStore(path)
            try:
                store.checkPending()
                self.assertEqual(store.cursor('private'), 20, '清理不能推进接收游标')
                store.beginReply('c' * 64, 2, 'private', 30)
                store.confirmReply('c' * 64, 1)
                store.begin('private', 'm.db:21', 21)
            finally:
                store.close()
            store = MessageStore(path)
            try:
                self.assertEqual(store.db.execute("SELECT messageId FROM messages WHERE status='pending' ORDER BY rowid").fetchall(),
                                 [('outgoing:' + 'c' * 64,), ('m.db:21',)])
            finally:
                store.close()

    def test_a_confirmation_timeout_that_the_store_settles_keeps_the_adapter_running(self):
        """结果不明不是客户端故障：库里有证据就确认，然后照常继续收发，不让整只适配器退出重来。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('private', 20)
            replyId = 'a1' * 32
            config = dict(selfId='wxid_bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='private', name='伙伴')])
            host = HostQueue(dict(id=replyId, accountId='wxid_bot', chatId='private',
                                  messages=[dict(type='text', text='这一条')]))
            def send(_chat, _item): raise SendUnconfirmed('原生操作已提交但目标聊天尚未确认')
            send.verify = Mock(return_value=1)
            try:
                with patch('sys.stderr') as stderr:
                    flushOutgoing(config, None, store, send, poll=host.poll, report=host.report)
                self.assertEqual(host.job['status'], 'sent')
                self.assertEqual(host.receipts, [(1, 'sent')])
                store.checkPending()  # 复合成功：不再留「需人工核对」的障碍
                self.assertIn('确认已发出', ''.join(call.args[0] for call in stderr.write.call_args_list))
            finally:
                store.close()

    def test_a_media_timeout_verifies_the_sent_snapshots_not_the_original_files(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as directory, closing(MessageStore(Path(directory) / 'state.sqlite')) as store:
            root = Path(directory)
            store.baseline('private', 20)
            sources = [root / 'first.png', root / 'second.png']
            for source, color in zip(sources, ['red', 'green']):
                Image.new('RGB', (2, 2), color).save(source)
            chat = dict(id='private', name='伙伴')
            config = dict(selfId='bot', moduleFile=str(root / 'wechat.json'), mediaRoots=[str(root)], chats=[chat])
            host = HostQueue(dict(id='a7' * 32, accountId='bot', chatId='private',
                                  messages=[dict(type='image', path=str(source)) for source in sources]))
            sent = []
            def send(_chat, item):
                snapshot = Path(item['path'])
                sent.append((snapshot, snapshot.read_bytes()))
                if len(sent) == 2:
                    sources[0].unlink()
                    Image.new('RGB', (2, 2), 'blue').save(sources[1])
                    raise SendUnconfirmed('原生操作已提交但目标聊天尚未确认')
            def verify(_chat, items, _since, skip):
                snapshots = [(path, path.read_bytes()) for path in (Path(item['path']) for item in items)]
                return 1 if skip == 1 and snapshots == sent else 0
            send.verify = Mock(side_effect=verify)
            with patch('sys.stderr'):
                flushOutgoing(config, None, store, send, poll=host.poll, report=host.report)
            send.verify.assert_called_once()
            self.assertEqual(len(sent), 2, '不重发')
            self.assertEqual(host.receipts, [(2, 'sent')])
            store.checkPending()

    def test_a_confirmation_timeout_without_evidence_stays_uncertain_and_does_not_exit(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('private', 20)
            replyId = 'a2' * 32
            config = dict(selfId='wxid_bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='private', name='伙伴')])
            host = HostQueue(dict(id=replyId, accountId='wxid_bot', chatId='private',
                                  messages=[dict(type='text', text='这一条')]))
            def send(_chat, _item): raise SendUnconfirmed('原生操作已提交但目标聊天尚未确认')
            send.verify = Mock(return_value=0)
            try:
                with patch('sys.stderr') as stderr:
                    flushOutgoing(config, None, store, send, poll=host.poll, report=host.report)
                self.assertEqual(host.job['status'], 'uncertain', '没有证据就不认')
                self.assertEqual(host.receipts, [(0, 'uncertain')])
                with self.assertRaisesRegex(RuntimeError, '尚未确认'): store.checkPending()
                self.assertIn('结果不明', ''.join(call.args[0] for call in stderr.write.call_args_list))
            finally:
                store.close()

    def test_a_client_fault_is_still_thrown_out_of_the_sending_loop(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('private', 20)
            replyId = 'a3' * 32
            config = dict(selfId='wxid_bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='private', name='伙伴')])
            host = HostQueue(dict(id=replyId, accountId='wxid_bot', chatId='private',
                                  messages=[dict(type='text', text='这一条')]))
            verify, sent = Mock(return_value=0), []
            def send(_chat, _item):
                sent.append(1); raise RuntimeError('微信进程已退出')
            send.verify = verify
            try:
                with patch('sys.stderr'), self.assertRaisesRegex(RuntimeError, '微信进程已退出'):
                    flushOutgoing(config, None, store, send, poll=host.poll, report=host.report)
                self.assertEqual(sent, [1])
                verify.assert_not_called()
                self.assertEqual(host.receipts, [(0, 'uncertain')], '仍然如实上报，并把异常抛出去')
                with self.assertRaisesRegex(RuntimeError, '尚未确认'): store.checkPending()
            finally:
                store.close()

    def test_a_send_that_never_started_is_not_looked_for_in_the_chat(self):
        """发送前就失败（NotSent）没有提交过任何东西：不进聊天去对内容。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('private', 20)
            replyId = 'a5' * 32
            config = dict(selfId='wxid_bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='private', name='伙伴')])
            host = HostQueue(dict(id=replyId, accountId='wxid_bot', chatId='private',
                                  messages=[dict(type='text', text='这一条')]))
            def send(_chat, _item): raise NotSent('未能获取稳定的目标聊天快照')
            send.verify = Mock(return_value=1)
            try:
                with patch('sys.stderr'), self.assertRaises(NotSent):
                    flushOutgoing(config, None, store, send, poll=host.poll, report=host.report)
                send.verify.assert_not_called()
                self.assertIsNone(store.reply(replyId), '没有发出就不留回执，等下一次重试')
                self.assertEqual(host.job['status'], 'claimed', '任务回到队列，稍后同一 ID 重试')
            finally:
                store.close()

    def test_a_settled_batch_ends_the_local_check_before_reporting_so_a_lost_receipt_only_needs_reposting(self):
        """复核确认整批已发：本地 outgoing 待核对记录先结束，回执这次发不出去只剩补报，不再留人工核对障碍。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('private', 20)
            replyId = 'a6' * 32
            config = dict(selfId='wxid_bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='private', name='伙伴')])
            host = HostQueue(dict(id=replyId, accountId='wxid_bot', chatId='private',
                                  messages=[dict(type='text', text='这一条')]))
            def send(_chat, _item): raise SendUnconfirmed('原生操作已提交但目标聊天尚未确认')
            send.verify = Mock(return_value=1)
            calls = {'n': 0}
            def report(moduleFile, receipt):
                calls['n'] += 1
                if calls['n'] == 1: raise HomeRequestError('回执暂时发不出去')
                host.report(moduleFile, receipt)
            try:
                with patch('sys.stderr'), self.assertRaises(HomeRequestError):
                    flushOutgoing(config, None, store, send, poll=host.poll, report=report)
                self.assertEqual(store.reply(replyId), dict(id=replyId, confirmed=1, status='sent'))
                store.checkPending()  # 本地待核对记录已经结束，不依赖回执那条网络请求
                flushOutgoing(config, None, store, send, poll=host.poll, report=report)
                self.assertEqual(host.receipts, [(1, 'sent')], '补报的是核对后的 sent')
                store.checkPending()
            finally:
                store.close()

    def test_a_recheck_never_counts_a_message_that_was_not_even_attempted(self):
        """第 3 条结果不明时，第 4 条根本没尝试过：复核窗口只到紧接已记下前缀的那一条。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); store = MessageStore(root / 'state.sqlite')
            store.baseline('private', 20)
            replyId = 'a4' * 32
            config = dict(selfId='wxid_bot', moduleFile=str(root / 'wechat.json'), chats=[dict(id='private', name='伙伴')])
            host = HostQueue(dict(id=replyId, accountId='wxid_bot', chatId='private',
                                  messages=[dict(type='text', text=n) for n in '一二三四']))
            def send(_chat, item):
                if item['text'] == '三': raise SendUnconfirmed('未确认')
            send.verify = Mock(return_value=1)
            try:
                with patch('sys.stderr'):
                    flushOutgoing(config, None, store, send, poll=host.poll, report=host.report)
                self.assertEqual(send.verify.call_args.args[3], 2, '已记下两条，只复核第三条')
                self.assertEqual(len(send.verify.call_args.args[1]), 3, '第四条没有尝试过，不进复核窗口')
                self.assertEqual(host.receipts, [(3, 'uncertain')], '3/4 已发出：不虚报整批')
            finally:
                store.close()


class HostQueue:
    """The host's real state machine (sending.ts): `nextJob` reads only `claimed` and `queued`, a receipt moves the
    job to its final status, and nothing is handed out twice."""

    def __init__(self, job, claimed=False):
        self.job = dict(job, status='claimed' if claimed else 'queued', confirmed=0)
        self.dispatched = 0
        self.receipts = []

    def poll(self, _config):
        # `claimed` is handed out again (that is how a crashed adapter picks its claim back up); anything else is not.
        if self.job['status'] not in ('queued', 'claimed'):
            return {}
        self.job['status'] = 'claimed'
        self.dispatched += 1
        return dict(job={key: self.job[key] for key in ('id', 'accountId', 'chatId', 'messages')})

    def report(self, _moduleFile, receipt):
        if receipt['id'] != self.job['id']:
            return
        self.job['status'] = receipt['status']
        self.job['confirmed'] = receipt['confirmed']
        self.receipts.append((receipt['confirmed'], receipt['status']))


if __name__=='__main__':unittest.main()
