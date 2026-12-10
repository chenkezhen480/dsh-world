"""Validate and snapshot ordered outbound messages before anything is sent."""
import hashlib
import json
import shutil
from pathlib import Path
from snapshot import NotSent


def serverConfirmed(row):
    return int(row.get('server_id') or 0) > 0


def digestInValues(values, digest):
    # get_messages already decodes WeChat's compressed XML; raw content may be Zstandard bytes.
    if not digest:
        return False
    data = b' '.join(value if isinstance(value, bytes) else value.encode('utf-8')
                     for value in values if isinstance(value, (str, bytes)))
    return digest.encode('ascii') in data.lower() or bytes.fromhex(digest) in data


def mediaDigestMatches(row, digest, raw=None):
    return digestInValues([row.get('content'), *(raw or {}).values()], digest)


def prepareMessages(messages, config, stateDir):
    if not isinstance(messages, list) or not 1 <= len(messages) <= 16:
        raise ValueError('每次回复需要 1–16 条消息')
    prepared = []
    for message in messages:
        if not isinstance(message, dict):
            raise ValueError('消息必须是对象')
        kind = message.get('type')
        if kind == 'text':
            text = message.get('text')
            if not isinstance(text, str) or not text.strip() or '\0' in text or len(text.encode('utf-8')) >= 4095:
                raise ValueError('每条文字需要 1–4094 UTF-8 字节')
            prepared.append(dict(type=kind, text=text))
            continue
        if kind not in ('image', 'sticker'):
            raise ValueError('只支持文字、图片和表情包')
        if kind == 'sticker' and message.get('stickerId'):
            root = (Path(config['moduleFile']).parent / 'stickers').resolve()
            try: stickers = json.loads((root / 'index.json').read_text(encoding='utf-8-sig'))['stickers']
            except (OSError, ValueError, KeyError, TypeError) as error:
                raise ValueError('表情库还没有可用的索引') from error
            sticker = next((sticker for sticker in stickers if sticker.get('id') == message['stickerId']), None)
            if not sticker:
                raise ValueError('表情包 ID 不在表情库中，请先用 sticker_search 查')
            path = (root / 'files' / str(sticker.get('file'))).resolve()
            if not path.is_relative_to(root / 'files'):
                raise ValueError('表情包路径越界')
        else:
            if not isinstance(message.get('path'), str) or not Path(message['path']).is_absolute():
                raise ValueError('媒体需要绝对文件路径')
            path = Path(message['path']).resolve()
            roots = [Path(root).resolve() for root in config.get('mediaRoots', [])]
            if not any(path.is_relative_to(root) for root in roots):
                raise ValueError('媒体不在允许发送的目录里')
        if not path.is_file() or not 0 < path.stat().st_size <= 10 * 1024 * 1024:
            raise ValueError('媒体需要是 10MB 以内的本地文件')
        from PIL import Image
        outputDir = stateDir / 'outgoing'
        outputDir.mkdir(parents=True, exist_ok=True)
        with path.open('rb') as stream:
            digest = hashlib.file_digest(stream, 'sha256').hexdigest()
        with Image.open(path) as image:
            if image.format not in ('PNG', 'JPEG', 'WEBP', 'GIF') or image.width <= 0 or image.height <= 0:
                raise ValueError('媒体格式不支持')
            extension = '.gif' if kind == 'sticker' else '.png'
            snapshot = outputDir / (digest + extension)
            if kind == 'sticker':
                if image.format == 'GIF':
                    shutil.copyfile(path, snapshot)
                else:
                    frames = []
                    durations = []
                    for index in range(getattr(image, 'n_frames', 1)):
                        if (index + 1) * image.width * image.height > 64_000_000:
                            raise ValueError('动画解码体积过大，请选择更短的表情')
                        image.seek(index)
                        frames.append(image.convert('RGBA'))
                        durations.append(image.info.get('duration', 100))
                    frames[0].save(snapshot, format='GIF', save_all=True, append_images=frames[1:], duration=durations, loop=0)
            else:
                image.convert('RGBA').save(snapshot, format='PNG')
        prepared.append(dict(type=kind, path=str(snapshot)))
    return prepared


def blankFrame(frame):
    """Nothing to see: fully transparent, or a single flat colour (many stickers fade in from one)."""
    if frame.getchannel('A').point(lambda alpha: 255 if alpha > 16 else 0).getbbox() is None:
        return True
    return frame.convert('RGB').getcolors(maxcolors=1) is not None


def stillSticker(path):
    """A GIF sticker as one still PNG beside it, for a WeChat build that cannot send stickers: its first frame, or the
    last when the first is blank."""
    from PIL import Image
    still = Path(path).with_suffix('.still.png')
    with Image.open(path) as image:
        frame = image.convert('RGBA')
        if blankFrame(frame) and getattr(image, 'n_frames', 1) > 1:
            image.seek(image.n_frames - 1)
            frame = image.convert('RGBA')
        frame.save(still, format='PNG')
    return str(still)


class RecordError(RuntimeError):
    """Every message went out, but a receipt could not be written down. Sending is done; only the record is missing."""


class SendUnconfirmed(RuntimeError):
    """WeChat took the message, but the chat did not show it in time: the result is unknown, not failed.

    It is not a client fault either — the client may be fine and simply slow. Nothing may be sent again, and what is
    still owed is a look into WeChat's own store, which `flushOutgoing` takes before the receipt is reported.
    """


def deliverMessages(messages, send, confirmed=None):
    missing = 0
    firstError = None
    for index, message in enumerate(messages):
        try:
            send(message)
        except NotSent:
            # Nothing of this reply has reached WeChat yet, so the whole job may be tried again; once an earlier
            # message went out, a later one that did not start is part of a half-sent reply and stays uncertain.
            if index == 0: raise
            raise RuntimeError(f'第 {index+1}/{len(messages)} 条发送未开始；前 {index} 条已发出，停止整批，不重发已处理消息')
        except SendUnconfirmed as error:
            # The message may well be in WeChat. Whoever settles this reply must know that much: it is not a client
            # failure, so it travels as its own kind rather than as the generic "stopped mid-batch" error.
            raise SendUnconfirmed(f'第 {index+1}/{len(messages)} 条发送未确认；前 {index} 条已发出，停止整批，不重发已处理消息：{error}') from error
        except Exception as error:
            raise RuntimeError(f'第 {index+1}/{len(messages)} 条发送未确认；前 {index} 条已发出，停止整批，不重发已处理消息：{error}') from error
        if confirmed:
            # `send` already proved the message is in WeChat (its own store carries a server_id); a receipt that cannot
            # be written afterwards is a bookkeeping failure, not an unknown send. The rest of her reply still goes out:
            # stopping would leave a half-sent answer that no one asked for, and nothing here is ever sent twice.
            try:
                confirmed(index + 1)
            except Exception as error:
                missing += 1
                firstError = firstError or error
    if firstError is not None:
        raise RecordError(f'全部 {len(messages)} 条已发出，其中 {missing} 条回执没能记下：{firstError}') from firstError


def rowProves(row, item):
    """Whether this one database row can be the message `item`, on its own."""
    if row['kind'] != item['kind']:
        return False
    return row['text'] == str(item['text']).strip() if item['kind'] == 1 else digestInValues(row['values'], item['digest'])


def confirmedPrefix(rows, items, skip=0):
    """How many of `items` after the already recorded `skip` are provably in `rows`, in order.

    `rows` are this chat's own messages WeChat confirmed (a server_id of its own) after the reply started, oldest
    first, each `dict(kind=1|2|3, text=str, values=[...])`. `items` are what was sent, each
    `dict(kind=1|2|3, text=str, digest=str|None)`. One database row proves at most one item, so two identical
    messages never settle each other, and the recorded prefix is consumed first instead of being counted again.
    Rows are read strictly forwards: a row that is not the current message's is left behind for good, so the order in
    WeChat has to be the order they were sent. `0` means the prefix cannot be anchored (a row is missing, or one was
    reused); the receipt then stays uncertain instead of guessing.
    """
    if skip < 0 or skip > len(items):
        return 0
    cursor = matched = 0
    for index, item in enumerate(items):
        position = cursor
        while position < len(rows) and not rowProves(rows[position], item):
            position += 1
        if position == len(rows):
            # Nothing left in the chat can be this message: the prefix ends here, and no later row may stand for a
            # later message either.
            return 0 if index < skip else matched
        cursor = position + 1
        if index >= skip:
            matched += 1
    return matched
