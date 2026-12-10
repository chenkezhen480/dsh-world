import json
import os
import tempfile
import unittest
from pathlib import Path
from snapshot import NotSent
from outgoing import RecordError, confirmedPrefix, deliverMessages, mediaDigestMatches, prepareMessages, serverConfirmed, stillSticker


class OutgoingTest(unittest.TestCase):
    def test_a_local_outbox_row_is_not_a_server_confirmation(self):
        self.assertFalse(serverConfirmed(dict(server_id=0)))
        self.assertFalse(serverConfirmed({}))
        self.assertTrue(serverConfirmed(dict(server_id=5489465419718876343)))

    def test_media_receipt_uses_decoded_xml_when_raw_payload_is_compressed(self):
        digest = '2402bd4f44806c29a471639c1f3f584a'
        row = dict(content=f'<msg><emoji md5="{digest}" type="2"/></msg>')
        raw = dict(content=b'\x28\xb5\x2f\xfdcompressed-xml', packed_info=b'\x08\x02\x10\x01')
        self.assertTrue(mediaDigestMatches(row, digest, raw))
        self.assertFalse(mediaDigestMatches(row, '0' * 32, raw))
        self.assertTrue(mediaDigestMatches(dict(content=''), digest, dict(packed_info=bytes.fromhex(digest))))

    def test_partial_failure_keeps_order_and_never_retries(self):
        calls = []
        confirmed = []
        def send(message):
            calls.append(message)
            if message['type'] == 'sticker':
                raise RuntimeError('uncertain')
        items = [dict(type='text', text='一句'), dict(type='sticker', path='a.gif'), dict(type='text', text='下一句')]
        with self.assertRaisesRegex(RuntimeError, '第 2/3 条'):
            deliverMessages(items, send, confirmed.append)
        self.assertEqual(calls, items[:2])
        self.assertEqual(confirmed, [1])

    def test_a_job_that_never_started_may_be_tried_again_but_a_half_sent_one_may_not(self):
        items = [dict(type='text', text='一句'), dict(type='text', text='下一句')]
        calls = []
        def first(_message): calls.append(1); raise NotSent('busy')
        with self.assertRaises(NotSent): deliverMessages(items, first, lambda _count: None)
        self.assertEqual(calls, [1])
        def second(message):
            if message['text'] == '下一句': raise NotSent('busy')
        confirmed = []
        with self.assertRaisesRegex(RuntimeError, '第 2/2 条') as caught: deliverMessages(items, second, confirmed.append)
        self.assertNotIsInstance(caught.exception, NotSent)
        self.assertEqual(confirmed, [1])

    def test_a_sticker_id_is_resolved_only_through_the_worlds_own_library(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as directory:
            world = Path(directory) / 'world'
            library = world / 'stickers'
            (library / 'files').mkdir(parents=True)
            Image.new('RGBA', (8, 8), (255, 0, 0, 255)).save(library / 'files' / 'st_aaaaaaaaaaaa.png')
            (library / 'index.json').write_text(json.dumps(dict(version=1, stickers=[
                dict(id='st_aaaaaaaaaaaa', name='x', tags=['x'], file='st_aaaaaaaaaaaa.png'),
                dict(id='st_escape000000', name='x', tags=['x'], file='../../outside.png')])), encoding='utf-8')
            config = dict(moduleFile=str(world / 'wechat.json'))
            stateDir = Path(directory) / 'state'
            prepared = prepareMessages([dict(type='sticker', stickerId='st_aaaaaaaaaaaa')], config, stateDir)
            self.assertEqual(prepared[0]['type'], 'sticker')
            self.assertTrue(Path(prepared[0]['path']).is_file())
            with self.assertRaisesRegex(ValueError, '不在表情库'):
                prepareMessages([dict(type='sticker', stickerId='st_missing00000')], config, stateDir)
            with self.assertRaisesRegex(ValueError, '越界'):
                prepareMessages([dict(type='sticker', stickerId='st_escape000000')], config, stateDir)
            (library / 'index.json').unlink()
            with self.assertRaisesRegex(ValueError, '没有可用的索引'):
                prepareMessages([dict(type='sticker', stickerId='st_aaaaaaaaaaaa')], config, stateDir)

    def test_all_messages_are_validated_before_delivery(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(ValueError):
                prepareMessages([dict(type='text', text='ok'), dict(type='image', path='C:/outside.png')], {}, Path(directory))
            with self.assertRaises(ValueError):
                prepareMessages([dict(type='text', text='鱼' * 1400)], {}, Path(directory))

    def test_sticker_keeps_animation_and_creates_a_native_gif(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'reaction.webp'
            Image.new('RGB', (32,32), 'blue').save(source, format='WEBP', save_all=True, append_images=[Image.new('RGB', (32,32), 'red')], duration=100, loop=0)
            prepared = prepareMessages([dict(type='sticker', path=str(source))], dict(mediaRoots=[directory]), root)
            with Image.open(prepared[0]['path']) as output:
                self.assertEqual(output.format, 'GIF')
                self.assertEqual(output.n_frames, 2)

    def test_a_big_sticker_is_converted_without_a_size_limit(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'wide.png'
            Image.frombytes('RGB', (1500, 1000), os.urandom(1500 * 1000 * 3)).save(source, format='PNG')
            prepared = prepareMessages([dict(type='sticker', path=str(source))], dict(mediaRoots=[directory]), root)
            with Image.open(prepared[0]['path']) as output:
                self.assertEqual(output.size, (1500, 1000))
            self.assertGreater(Path(prepared[0]['path']).stat().st_size, 1024 * 1024)

    def test_still_sticker_keeps_a_drawn_first_frame_and_skips_a_flat_one(self):
        from PIL import Image
        drawn = Image.new('RGBA', (8, 8), (0, 0, 255, 255)); drawn.putpixel((1, 1), (255, 255, 255, 255))
        last = Image.new('RGBA', (8, 8), (255, 0, 0, 255)); last.putpixel((2, 2), (0, 0, 0, 255))
        with tempfile.TemporaryDirectory() as directory:
            for name, first, corner in (('drawn', drawn, (0, 0, 255, 255)), ('flat', Image.new('RGBA', (8, 8), (255, 255, 255, 255)), (255, 0, 0, 255))):
                with self.subTest(first=name):
                    gif = Path(directory) / f'{name}.gif'
                    first.save(gif, format='GIF', save_all=True, append_images=[last], duration=100, loop=0)
                    with Image.open(stillSticker(gif)) as still:
                        self.assertEqual(still.convert('RGBA').getpixel((7, 7)), corner)


    def test_a_receipt_that_cannot_be_written_still_sends_the_rest_and_says_so(self):
        sent, counts = [], []
        def confirm(count):
            counts.append(count)
            if count == 2: raise RuntimeError('disk full')
        with self.assertRaises(RecordError) as caught:
            deliverMessages([dict(type='text', text='一'), dict(type='text', text='二'), dict(type='text', text='三')],
                            lambda item: sent.append(item), confirm)
        self.assertEqual(len(sent), 3, 'a missing record never drops the rest of her reply')
        self.assertEqual(counts, [1, 2, 3], 'every message still reports its own progress')
        self.assertIn('全部 3 条已发出', str(caught.exception))
        self.assertNotIn('未确认', str(caught.exception), 'a bookkeeping failure is not an unknown send')

    def test_a_send_that_cannot_be_confirmed_says_how_much_did_go_out(self):
        sent = []
        def send(message):
            if message['text'] == '三': raise RuntimeError('目标聊天尚未确认')
            sent.append(message)
        with self.assertRaisesRegex(RuntimeError, '前 2 条已发出') as caught:
            deliverMessages([dict(type='text', text=n) for n in '一二三'], send, lambda _count: None)
        self.assertRegex(str(caught.exception), '第 3/3 条发送未确认')
        self.assertEqual(len(sent), 2)

    def test_one_database_row_never_settles_two_identical_messages(self):
        row = dict(kind=1, text='好', values=['好'])
        same = dict(kind=1, text='好', digest=None)
        self.assertEqual(confirmedPrefix([row], [same, same]), 1, 'one row, one message')
        # 已记下的第一条不能被再算一次，用来证明第二条也发出去了。
        self.assertEqual(confirmedPrefix([dict(row)], [same, same], skip=1), 0)
        self.assertEqual(confirmedPrefix([dict(row), dict(row)], [same, same], skip=1), 1)
        # 前缀里的那一条找不到时，整批都不认：否则后面的会把它的行当成自己的。
        self.assertEqual(confirmedPrefix([dict(row)], [same, same], skip=1), 0)
        self.assertEqual(confirmedPrefix([dict(row)], [same], skip=1), 0, 'skip 超出待核对范围时不猜')
        # 图片按 MD5 认，同样一条记录只认一条消息。
        image = dict(kind=2, text='', digest='ab' * 16)
        png = dict(kind=2, text='', values=[f'<msg><img md5="{image["digest"]}"/></msg>'])
        self.assertEqual(confirmedPrefix([png], [image, image]), 1)

    def test_the_scan_moves_forward_only_so_wechat_order_has_to_match(self):
        first = dict(kind=1, text='先', digest=None)
        second = dict(kind=1, text='后', digest=None)
        rowFirst = dict(kind=1, text='先', values=['先'])
        rowSecond = dict(kind=1, text='后', values=['后'])
        self.assertEqual(confirmedPrefix([rowFirst, rowSecond], [first, second]), 2)
        self.assertEqual(confirmedPrefix([rowSecond, rowFirst], [first, second]), 1,
                         '先发的记录在后面：只认它自己，别把前面那条挪去当第二条的证据')
        self.assertEqual(confirmedPrefix([rowSecond], [first, second]), 0, '一条都没对上就不认前缀')
        # 聊天里的其它行（比如她自己在手机上说的）被跳过，但不留给后面的消息复用。
        other = dict(kind=1, text='别的话', values=['别的话'])
        self.assertEqual(confirmedPrefix([other, rowFirst, rowSecond], [first, second]), 2)
        self.assertEqual(confirmedPrefix([other, rowFirst], [first, second]), 1)

    def test_an_unconfirmed_send_keeps_its_own_kind_through_the_batch(self):
        from outgoing import SendUnconfirmed
        calls = []
        def send(message):
            calls.append(message['text'])
            if message['text'] == '二': raise SendUnconfirmed('原生操作已提交但目标聊天尚未确认')
        with self.assertRaises(SendUnconfirmed) as caught:
            deliverMessages([dict(type='text', text=n) for n in '一二三'], send, lambda _count: None)
        self.assertEqual(calls, ['一', '二'], '第 3 条不再尝试')
        self.assertRegex(str(caught.exception), '第 2/3 条发送未确认')
        self.assertRegex(str(caught.exception), '前 1 条已发出')


if __name__ == '__main__':
    unittest.main()
