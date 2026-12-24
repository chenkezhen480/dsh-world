import ctypes
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from binding import WechatOffline
from sender import BuildStale, NativeRequest, NativeSender, currentBuild, encodeRequest, selectProfile, sendsStickers, verifyFile


PROFILES = Path(__file__).parent / 'engine/profiles.json'


class SenderTest(unittest.TestCase):
    def test_request_abi_and_utf8_boundaries(self):
        profile = json.loads(PROFILES.read_text(encoding='utf-8-sig'))[0]
        self.assertEqual(ctypes.sizeof(NativeRequest), 4464)
        request = encodeRequest(profile, 123, 'wxid_bot', 'family@chatroom', 1, '你好')
        self.assertEqual(request.value, '你好'.encode())
        self.assertEqual(request.rva[0], 0x45d10)
        encodeRequest(profile, 123, 'wxid_bot', 'family@chatroom', 1, 'a' * 4094)
        with self.assertRaises(ValueError):
            encodeRequest(profile, 123, 'wxid_bot', 'family@chatroom', 1, 'a' * 4095)
        for invalid in ('a\0b', '鱼' * 1400):
            with self.assertRaises(ValueError):
                encodeRequest(profile, 123, 'wxid_bot', 'family@chatroom', 1, invalid)
        with self.assertRaises(ValueError):
            encodeRequest(profile, 123, 'wxid_bot', 'not a wxid', 1, 'hello')

    def test_each_supported_build_encodes_its_own_native_addresses(self):
        profiles = json.loads(PROFILES.read_text(encoding='utf-8-sig'))
        self.assertEqual([profile['version'] for profile in profiles], ['4.1.15.13', '4.1.15.56', '4.2.0.11', '4.2.0.12', '4.2.0.13', '4.2.0.52', '4.2.0.53', '4.2.1.9', '4.2.1.11', '4.2.1.57', '4.2.2.8'])
        self.assertEqual((profiles[5]['size'], profiles[5]['sha256']),
                         (204168240, 'd733489eea0b62af77e1aa61ba645cd941583d2a64fb2d7572da818d285f8d84'))
        self.assertEqual((profiles[6]['size'], profiles[6]['sha256']),
                         (204154920, 'ac6b174d98ee1b69e95c99a7a39c3197c8c167b7c6d32f5b72c7a7659c104825'))
        self.assertEqual((profiles[7]['size'], profiles[7]['sha256']),
                         (205887024, '10f8a5e56e080efe249f9f197bc3d2460cb0e08b558b388319449aaa3fe5868b'))
        self.assertEqual((profiles[8]['size'], profiles[8]['sha256']),
                         (205896232, 'e1d01a986b4f23288847b684e9fceb3e1bda873231ae856bb365db5d0bd02bd5'))
        self.assertEqual((profiles[9]['size'], profiles[9]['sha256']),
                         (211900976, '1854c90a8a228c3f4e33b355f64e70a82c4c32d99b3dc7314418ec11a84ba7c4'))
        self.assertEqual((profiles[10]['size'], profiles[10]['sha256']),
                         (215861808, 'a57e1f34493c9f108a07cd864894a6d537a51d93fdc777a52e422b9fa618a796'))
        # The 4.2 profiles leave the native GIF slots unmapped.
        for profile, timestamp, imageSize, addresses in (
            (profiles[2], 0x6ae0a8d1, 0xc4dc000, (
                0x45d10, 0x47310, 0x311990, 0x47220, 0x384730, 0x71c600, 0x571fd20,
                0x3ec5540, 0, 0x9b5e0, 0, 0, 0,
                0x17cf210, 0x76a43bc, 0x76a4400, 0xbd0ce30, 0x90d4f88, 0)),
            (profiles[3], 0x6ae33707, 0xc4db000, (
                0x45d10, 0x47310, 0x311990, 0x47220, 0x384730, 0x71b380, 0x5721040,
                0x3ec6850, 0, 0x9b5e0, 0, 0, 0,
                0x17ce4c0, 0x76a53bc, 0x76a5400, 0xbd0ce30, 0x90d5f68, 0)),
            (profiles[4], 0x6ae83cfe, 0xc4de000, (
                0x45d10, 0x47310, 0x3141a0, 0x47220, 0x384e40, 0x71eb70, 0x5723550,
                0x3ecfcb0, 0, 0x9b5e0, 0, 0, 0,
                0x17db2d0, 0x76a750c, 0x76a7550, 0xbd0fdf0, 0x90d7fe8, 0)),
            (profiles[5], 0x6af1b119, 0xc32e000, (
                0x1fc90, 0x21290, 0x2e3340, 0x211a0, 0x355620, 0x702d70, 0x56fab30,
                0x3e0a690, 0, 0x94090, 0, 0, 0,
                0x1762670, 0x776c55c, 0x776c5a0, 0xbb6f788, 0x90d0cc8, 0)),
            (profiles[6], 0x6af43d25, 0xc32a000, (
                0x1fc90, 0x21290, 0x2e3340, 0x211a0, 0x355620, 0x7023d0, 0x56f8550,
                0x3e080a0, 0, 0x94090, 0, 0, 0,
                0x1760b80, 0x776931c, 0x7769360, 0xbb6b788, 0x90cccb8, 0)),
            (profiles[7], 0x6b0402c7, 0xc4d1000, (
                0x1da90, 0x1f180, 0x2c1370, 0x1f090, 0x337c80, 0x6cef30, 0x56349d0,
                0x3d620c0, 0, 0x91840, 0, 0, 0,
                0x170e270, 0x771d588, 0x771d5cc, 0xbcfa078, 0x9188758, 0)),
            (profiles[8], 0x6b069ab7, 0xc4d3000, (
                0x1da90, 0x1f180, 0x2c10e0, 0x1f090, 0x3379f0, 0x6ce890, 0x5638730,
                0x3d65cc0, 0, 0x91840, 0, 0, 0,
                0x17082a0, 0x7721078, 0x77210bc, 0xbcfbce8, 0x918b7d8, 0)),
            (profiles[9], 0x6b23d441, 0xca95000, (
                0x1c260, 0x1d950, 0x2bf640, 0x1d860, 0x339f70, 0x6d0b70, 0x588cbb0,
                0x3eedb30, 0, 0x901a0, 0, 0, 0,
                0x1729700, 0x7b535b8, 0x7b535fc, 0xc27cc08, 0x95bf8c8, 0)),
            (profiles[10], 0x6b255816, 0xce5c000, (
                0x1c6d0, 0x1ddc0, 0x2df510, 0x1dcd0, 0x35aaf0, 0x6eb630, 0x5b2bcf0,
                0x409e4b0, 0, 0x90390, 0, 0, 0,
                0x1798c90, 0x7ddcf08, 0x7ddcf4c, 0xc616ec8, 0x984cd18, 0)),
            (profiles[0], 0x6ab0a378, 0xc0ae000, (
                0x45d10, 0x47310, 0x2fb010, 0x47220, 0x36c740, 0x6f4d90, 0x54b02f0,
                0x3d9d990, 0x1bfb1c0, 0x9b5d0, 0xe7a8e0, 0x5309c0, 0x4e6360,
                0x178f100, 0x74ab89c, 0x74ab8e0, 0xb912690, 0x8dfe2f8, 0x90daff8)),
            (profiles[1], 0x6ad083c8, 0xc34f000, (
                0x45d10, 0x47310, 0x30f450, 0x47220, 0x3823d0, 0x709280, 0x55f0380,
                0x3e22d70, 0x1c12a00, 0x9b5e0, 0xea1fe0, 0x545d40, 0x4fb6e0,
                0x17a3c20, 0x754bcdc, 0x754bd20, 0xbb92fa0, 0x8fd1468, 0x92b2d08)),
        ):
            with self.subTest(version=profile['version']):
                request = encodeRequest(profile, 123, 'wxid_bot', 'family@chatroom', 1, '你好')
                self.assertEqual((request.timestamp, request.imageSize), (timestamp, imageSize))
                self.assertEqual(tuple(request.rva), addresses)

    def test_a_build_without_the_sticker_path_refuses_native_stickers_but_sends_text_and_images(self):
        profiles = json.loads(PROFILES.read_text(encoding='utf-8-sig'))
        self.assertEqual([sendsStickers(profile) for profile in profiles], [True, True, False, False, False, False, False, False, False, False, False])
        for profile in profiles[2:]:
            with self.subTest(version=profile['version']):
                encodeRequest(profile, 123, 'wxid_bot', 'family@chatroom', 1, '你好')
                encodeRequest(profile, 123, 'wxid_bot', 'family@chatroom', 2, 'C:/a.png')
                with self.assertRaisesRegex(ValueError, f"{profile['version']} 未适配原生表情包"):
                    encodeRequest(profile, 123, 'wxid_bot', 'family@chatroom', 3, 'C:/a.gif')
        encodeRequest(profiles[1], 123, 'wxid_bot', 'family@chatroom', 3, 'C:/a.gif')

    def test_profile_selection_matches_file_size_and_hash_instead_of_list_order(self):
        profiles = json.loads(PROFILES.read_text(encoding='utf-8-sig'))
        first, second = b'first build', b'other build'
        fixtures = [dict(profile, size=len(data), sha256=hashlib.sha256(data).hexdigest())
                    for profile, data in zip(profiles, (first, second))]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'Weixin.dll'
            for data, version in ((second, '4.1.15.56'), (first, '4.1.15.13')):
                with self.subTest(version=version):
                    path.write_bytes(data)
                    self.assertEqual(selectProfile(path, fixtures)['version'], version)
            for data in (b'wrong build', b'unknown size'):
                with self.subTest(data=data), self.assertRaisesRegex(ValueError, '不支持当前微信构建'):
                    path.write_bytes(data)
                    selectProfile(path, fixtures)

    def test_duplicate_fingerprints_are_rejected_as_ambiguous(self):
        profile = json.loads(PROFILES.read_text(encoding='utf-8-sig'))[0]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'Weixin.dll'
            path.write_bytes(b'build')
            fixture = dict(profile, size=5, sha256=hashlib.sha256(b'build').hexdigest())
            with self.assertRaisesRegex(ValueError, '多个适配配置'):
                selectProfile(path, [fixture, fixture])

    def test_unknown_core_build_is_rejected_before_loading(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'Weixin.dll'
            path.write_bytes(b'unknown build')
            with self.assertRaises(ValueError):
                verifyFile(path, 201552944, '0' * 64)
            with self.assertRaises(ValueError):
                verifyFile(path, path.stat().st_size, '0' * 64)

    def test_a_missing_or_stale_build_asks_for_a_new_one_and_a_matching_one_is_used(self):
        source = hashlib.sha256((PROFILES.parent / 'bridge.cpp').read_bytes()).hexdigest()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with self.assertRaisesRegex(BuildStale, '还没有构建'):
                currentBuild(root)
            (root / 'current.json').write_text(json.dumps(dict(file='x.dll', sha256='0' * 64, sourceSha256='f' * 64)), encoding='utf-8')
            with self.assertRaisesRegex(BuildStale, '源码已变化'):
                currentBuild(root)
            (root / 'current.json').write_text(json.dumps(dict(file='x.dll', sha256='0' * 64, sourceSha256=source)), encoding='utf-8-sig')
            self.assertEqual(currentBuild(root)['file'], 'x.dll')

    def test_sender_initialization_releases_its_handle_when_the_process_goes_offline(self):
        profile = json.loads(PROFILES.read_text(encoding='utf-8-sig'))[0]
        process = SimpleNamespace(memory_maps=lambda: [SimpleNamespace(path='Weixin.dll')])
        api = Mock()
        api.OpenProcess.return_value = 123
        api.CloseHandle.return_value = True
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            dll = root / 'bridge.dll'
            dll.write_bytes(b'bridge fixture')
            (root / 'current.json').write_text(json.dumps(dict(file=str(dll), sha256=hashlib.sha256(dll.read_bytes()).hexdigest(),
                sourceSha256=hashlib.sha256((PROFILES.parent / 'bridge.cpp').read_bytes()).hexdigest())), encoding='utf-8')
            with patch('psutil.Process', return_value=process), patch('sender.selectProfile', return_value=profile), patch('sender.c.WinDLL', return_value=api), patch.object(NativeSender, '_modules', side_effect=WechatOffline('微信退出')):
                with self.assertRaises(WechatOffline):
                    NativeSender(dict(processId=10, engineDir=str(root)), lambda: None)
            api.CloseHandle.assert_called_once_with(123)


if __name__ == '__main__':
    unittest.main()
