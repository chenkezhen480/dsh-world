The version-specific Weixin ABI facts and native message-construction approach
were researched using Prometheus-first/helper (native/core_version.h,
native/selftest_bridge.cpp, native/text_bridge.cpp, native/image_send.h and
native/emoticon_send.h). See the adjacent LICENSE for that project's
noncommercial terms. This directory is separately licensed, not covered by
the MIT license at the dsh-world repository root.

This is a tailored send-only bridge. It has its own request ABI and lifecycle;
it does not include helper's bot framework, model, user interface, receive
hooks, recall handling, account discovery or group management.

profiles.json contains the fingerprint-locked 4.1.15.13, 4.1.15.56, 4.2.0.11 and 4.2.0.12
address mappings from https://github.com/Prometheus-first/helper/blob/main/native/core_version.h.

The 4.2.0.13 mapping was derived by dsh-world from the Tencent-signed Windows
x64 Weixin.dll. The comparison used the 4.2.0.12 DLL extracted from Tencent's
installer and verified against the existing profile. Function disassembly,
references to the account root, and the context vtable were compared between
the two builds.

The 4.2.0.52 mapping was independently compared with the fingerprint-verified
4.2.0.12 DLL. The new DLL was extracted offline from the Tencent installer
and its Authenticode signature was verified. The comparison covered x64
instructions with relocation operands masked, call targets and scheduler
literals, both account-root references, and context and manager RTTI records.

The 4.2.0.53 mapping was independently compared with the fingerprint-verified
4.2.0.52 DLL using the same checks. The new DLL was extracted offline from
Tencent's installer at https://dldir1v6.qq.com/weixin/Universal/Windows/WeChatWin_4.2.0.exe,
and both the installer and DLL Authenticode signatures were verified. The
existing native bridge ABI is unchanged.

The 4.2.1.9 mapping was independently derived from Tencent's signed x64 DLL,
extracted offline from https://dldir1v6.qq.com/weixin/Universal/Windows/WeChatWin_4.2.1.exe.
Both installer and DLL signatures were verified. Comparison with the
fingerprint-verified 4.2.0.53 DLL covered function entry instructions, native
call interfaces, account-root references, scheduler literals and context and
manager RTTI. Eleven complete entry functions and eleven context vtable slots
match after relative-address normalization. Changes inside text sending were
reviewed separately; the native text manager fields that moved are not accessed
by this bridge. The existing request ABI and static-image sticker path are retained.

The 4.2.1.11 mapping was independently compared with the fingerprint-verified
4.2.1.9 DLL. The new DLL was extracted offline from the same Tencent 4.2.1
installer URL, and both installer and DLL signatures were verified. Comparison
covered all twelve entry functions, direct callees, scheduler literals,
account-root references and context and manager RTTI. The existing native
bridge ABI and static-image sticker path are retained.

The 4.2.1.57 mapping was independently derived offline from the locally
installed, Tencent Authenticode-signed x64 Weixin.dll. All 14 mapped RVAs
were verified against bridge.cpp calling conventions and object layouts
(including Completion destruction in text, message type 3 and staged path in
image, the {uint64, String, Shared} result layout and == 0 caller check in
send, both account-root references, and contextVtable's slots and +0x48
account string). The native GIF slots remain unmapped and the existing request
ABI and static-image sticker path are retained.

The 4.2.2.8 mapping was extracted offline from Tencent's official installer at
https://dldir1v6.qq.com/weixin/Universal/Windows/WeChatWin_4.2.2.exe, and both
the installer and DLL Authenticode signatures were verified. Comparison with
the verified 4.2.1.57 DLL confirmed all twelve entry functions (matching sizes
and key callees, including Completion destruction in text, message type 3 and
staged path in image, and the result == 0 caller check in send), both
account-root references, and all eleven contextVtable slots. The native GIF
slots remain unmapped and the existing request ABI and static-image sticker
path are retained.
