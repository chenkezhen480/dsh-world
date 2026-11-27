"""Ask Windows which live processes have the specified files open."""
import ctypes
from ctypes import wintypes


class UniqueProcess(ctypes.Structure):
    _fields_ = [('pid', wintypes.DWORD), ('started', wintypes.FILETIME)]


class ProcessInfo(ctypes.Structure):
    _fields_ = [('process', UniqueProcess), ('name', wintypes.WCHAR * 256), ('service', wintypes.WCHAR * 64),
                ('kind', ctypes.c_int), ('status', wintypes.ULONG), ('session', wintypes.DWORD), ('restartable', wintypes.BOOL)]


ERROR_MORE_DATA = 234
FILETIME_UNIX_EPOCH = 116_444_736_000_000_000


def fileUsers(paths):
    if not paths:
        return set()
    manager = ctypes.WinDLL('Rstrtmgr.dll')
    session = wintypes.DWORD()
    code = manager.RmStartSession(ctypes.byref(session), 0, ctypes.create_unicode_buffer(33))
    if code:
        raise ctypes.WinError(code)
    try:
        files = (wintypes.LPCWSTR * len(paths))(*map(str, paths))
        code = manager.RmRegisterResources(session, len(files), files, 0, None, 0, None)
        if code:
            raise ctypes.WinError(code)
        needed, count, flags = wintypes.UINT(), wintypes.UINT(), wintypes.DWORD()
        applications = None
        for _ in range(3):
            code = manager.RmGetList(session, ctypes.byref(needed), ctypes.byref(count), applications, ctypes.byref(flags))
            if code == 0:
                return {processIdentity(app.process) for app in (applications or ())[:count.value]}
            if code != ERROR_MORE_DATA:
                break
            count.value = needed.value
            applications = (ProcessInfo * count.value)()
        raise ctypes.WinError(code)
    finally:
        manager.RmEndSession(session)


def processIdentity(process):
    ticks = (process.started.dwHighDateTime << 32) | process.started.dwLowDateTime
    # Match psutil's conversion order so both APIs report the same creation time.
    return process.pid, float(ticks - FILETIME_UNIX_EPOCH) / 10_000_000
