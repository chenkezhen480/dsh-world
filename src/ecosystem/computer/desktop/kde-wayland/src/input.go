//go:build linux && (amd64 || arm64)

// Wayland input synthesis for KDE Plasma:
// 1) Primary: Linux /dev/uinput dual virtual devices (absolute pointer + keyboard) — zero prompts, exact pixel coords.
// 2) Text typing: KDE Klipper D-Bus clipboard + Ctrl+V with guarded text backup/restore for full Unicode/Chinese support,
//    falling back to pre-validated direct ASCII keystrokes when Klipper is unavailable.
package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const (
	// Linux uinput ioctls (identical across linux/amd64 and linux/arm64 via asm-generic/ioctl.h).
	uiDevCreate  = 0x5501
	uiDevDestroy = 0x5502
	uiDevSetup   = 0x405c5503 // _IOW('U', 3, 92)
	uiAbsSetup   = 0x401c5504 // _IOW('U', 4, 28)
	uiSetEvBit   = 0x40045564
	uiSetKeyBit  = 0x40045565
	uiSetRelBit  = 0x40045566
	uiSetAbsBit  = 0x40045567
	uiSetPropBit = 0x4004556e

	evSyn = 0x00
	evKey = 0x01
	evRel = 0x02
	evAbs = 0x03

	synReport = 0x00

	relHWheel = 0x06
	relWheel  = 0x08

	absX = 0x00
	absY = 0x01

	btnLeft   = 0x110
	btnRight  = 0x111
	btnMiddle = 0x112

	inputPropDirect = 0x01

	absMax = 32767

	keyLeftShift = 42
)

type uinputSetup struct {
	BusType      uint16
	Vendor       uint16
	Product      uint16
	Version      uint16
	Name         [80]byte
	FFEffectsMax uint32
}

type uinputAbsSetup struct {
	Code    uint16
	_       uint16
	Value   int32
	Minimum int32
	Maximum int32
	Fuzz    int32
	Flat    int32
	Res     int32
}

type inputEvent struct {
	Sec   int64
	Usec  int64
	Type  uint16
	Code  uint16
	Value int32
}

// Windows Virtual-Key codes (from desktop/input.ts) -> Linux evdev KEY_* codes.
var vkToEvdev = map[int]uint16{
	0x08: 14,  // Backspace -> KEY_BACKSPACE
	0x09: 15,  // Tab -> KEY_TAB
	0x0D: 28,  // Return -> KEY_ENTER
	0x10: 42,  // Shift -> KEY_LEFTSHIFT
	0x11: 29,  // Ctrl -> KEY_LEFTCTRL
	0x12: 56,  // Alt -> KEY_LEFTALT
	0x1B: 1,   // Escape -> KEY_ESC
	0x20: 57,  // Space -> KEY_SPACE
	0x21: 104, // PageUp -> KEY_PAGEUP
	0x22: 109, // PageDown -> KEY_PAGEDOWN
	0x23: 107, // End -> KEY_END
	0x24: 102, // Home -> KEY_HOME
	0x25: 105, // Left -> KEY_LEFT
	0x26: 103, // Up -> KEY_UP
	0x27: 106, // Right -> KEY_RIGHT
	0x28: 108, // Down -> KEY_DOWN
	0x2E: 111, // Delete -> KEY_DELETE
	// Digits 0-9
	0x30: 11, 0x31: 2, 0x32: 3, 0x33: 4, 0x34: 5, 0x35: 6, 0x36: 7, 0x37: 8, 0x38: 9, 0x39: 10,
	// Letters A-Z
	0x41: 30, 0x42: 48, 0x43: 46, 0x44: 32, 0x45: 18, 0x46: 33, 0x47: 34, 0x48: 35, 0x49: 23,
	0x4A: 36, 0x4B: 37, 0x4C: 38, 0x4D: 50, 0x4E: 49, 0x4F: 24, 0x50: 25, 0x51: 16, 0x52: 19,
	0x53: 31, 0x54: 20, 0x55: 22, 0x56: 47, 0x57: 17, 0x58: 45, 0x59: 21, 0x5A: 44,
	// F1-F12
	0x70: 59, 0x71: 60, 0x72: 61, 0x73: 62, 0x74: 63, 0x75: 64,
	0x76: 65, 0x77: 66, 0x78: 67, 0x79: 68, 0x7A: 87, 0x7B: 88,
}

type asciiKey struct {
	code  uint16
	shift bool
}

var asciiToKey = map[rune]asciiKey{
	' ': {57, false}, '\n': {28, false}, '\t': {15, false},
	'1': {2, false}, '!': {2, true}, '2': {3, false}, '@': {3, true},
	'3': {4, false}, '#': {4, true}, '4': {5, false}, '$': {5, true},
	'5': {6, false}, '%': {6, true}, '6': {7, false}, '^': {7, true},
	'7': {8, false}, '&': {8, true}, '8': {9, false}, '*': {9, true},
	'9': {10, false}, '(': {10, true}, '0': {11, false}, ')': {11, true},
	'-': {12, false}, '_': {12, true}, '=': {13, false}, '+': {13, true},
	'[': {26, false}, '{': {26, true}, ']': {27, false}, '}': {27, true},
	';': {39, false}, ':': {39, true}, '\'': {40, false}, '"': {40, true},
	'`': {41, false}, '~': {41, true}, '\\': {43, false}, '|': {43, true},
	',': {51, false}, '<': {51, true}, '.': {52, false}, '>': {52, true},
	'/': {53, false}, '?': {53, true},
}

func init() {
	for ch := 'a'; ch <= 'z'; ch++ {
		code := vkToEvdev[int(ch-'a'+'A')]
		asciiToKey[ch] = asciiKey{code, false}
		asciiToKey[ch-'a'+'A'] = asciiKey{code, true}
	}
}

type uinputController struct {
	mu      sync.Mutex
	pointer *os.File
	kbd     *os.File
}

func ioctl(fd uintptr, req uintptr, val uintptr) error {
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, fd, req, val)
	if errno != 0 {
		return errno
	}
	return nil
}

func openUinputPointer() (*os.File, error) {
	f, err := os.OpenFile("/dev/uinput", os.O_WRONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	fd := f.Fd()
	ok := false
	defer func() {
		if !ok {
			f.Close()
		}
	}()
	for _, ev := range []uintptr{evKey, evAbs, evRel} {
		if err := ioctl(fd, uiSetEvBit, ev); err != nil {
			return nil, err
		}
	}
	for _, btn := range []uintptr{btnLeft, btnRight, btnMiddle} {
		if err := ioctl(fd, uiSetKeyBit, btn); err != nil {
			return nil, err
		}
	}
	for _, rel := range []uintptr{relWheel, relHWheel} {
		if err := ioctl(fd, uiSetRelBit, rel); err != nil {
			return nil, err
		}
	}
	for _, ax := range []uint16{absX, absY} {
		if err := ioctl(fd, uiSetAbsBit, uintptr(ax)); err != nil {
			return nil, err
		}
		abs := uinputAbsSetup{Code: ax, Minimum: 0, Maximum: absMax}
		if err := ioctl(fd, uiAbsSetup, uintptr(unsafe.Pointer(&abs))); err != nil {
			return nil, err
		}
	}
	if err := ioctl(fd, uiSetPropBit, inputPropDirect); err != nil {
		return nil, fmt.Errorf("设置虚拟指针 INPUT_PROP_DIRECT 属性失败：%w", err)
	}
	setup := uinputSetup{BusType: 0x03, Vendor: 0x1234, Product: 0x5678, Version: 1}
	copy(setup.Name[:], "dsh-world KDE Wayland Pointer")
	if err := ioctl(fd, uiDevSetup, uintptr(unsafe.Pointer(&setup))); err != nil {
		return nil, err
	}
	if err := ioctl(fd, uiDevCreate, 0); err != nil {
		return nil, err
	}
	ok = true
	return f, nil
}

func openUinputKeyboard() (*os.File, error) {
	f, err := os.OpenFile("/dev/uinput", os.O_WRONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	fd := f.Fd()
	ok := false
	defer func() {
		if !ok {
			f.Close()
		}
	}()
	if err := ioctl(fd, uiSetEvBit, evKey); err != nil {
		return nil, err
	}
	for key := uintptr(1); key <= 120; key++ {
		if err := ioctl(fd, uiSetKeyBit, key); err != nil {
			return nil, err
		}
	}
	setup := uinputSetup{BusType: 0x03, Vendor: 0x1234, Product: 0x5679, Version: 1}
	copy(setup.Name[:], "dsh-world KDE Wayland Keyboard")
	if err := ioctl(fd, uiDevSetup, uintptr(unsafe.Pointer(&setup))); err != nil {
		return nil, err
	}
	if err := ioctl(fd, uiDevCreate, 0); err != nil {
		return nil, err
	}
	ok = true
	return f, nil
}

func (u *uinputController) ensureReady() error {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.pointer != nil && u.kbd != nil {
		return nil
	}
	ptr, err := openUinputPointer()
	if err != nil {
		return fmt.Errorf("无法打开 /dev/uinput 发送输入（%v）。请确保内核已加载 uinput 且当前用户有写权限（如加入 input 组并配置 udev 规则后重新登录）", err)
	}
	kbd, err := openUinputKeyboard()
	if err != nil {
		_ = ioctl(ptr.Fd(), uiDevDestroy, 0)
		ptr.Close()
		return fmt.Errorf("创建虚拟键盘失败：%w", err)
	}
	u.pointer = ptr
	u.kbd = kbd
	// Give udev/KWin a short moment to register the new virtual input devices on first use.
	time.Sleep(180 * time.Millisecond)
	return nil
}

func (u *uinputController) Close() {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.pointer != nil {
		_ = ioctl(u.pointer.Fd(), uiDevDestroy, 0)
		u.pointer.Close()
		u.pointer = nil
	}
	if u.kbd != nil {
		_ = ioctl(u.kbd.Fd(), uiDevDestroy, 0)
		u.kbd.Close()
		u.kbd = nil
	}
}

func writeEvents(f *os.File, events ...inputEvent) error {
	buf := make([]byte, len(events)*24)
	for i, ev := range events {
		off := i * 24
		binary.LittleEndian.PutUint64(buf[off:], uint64(ev.Sec))
		binary.LittleEndian.PutUint64(buf[off+8:], uint64(ev.Usec))
		binary.LittleEndian.PutUint16(buf[off+16:], ev.Type)
		binary.LittleEndian.PutUint16(buf[off+18:], ev.Code)
		binary.LittleEndian.PutUint32(buf[off+20:], uint32(ev.Value))
	}
	_, err := f.Write(buf)
	return err
}

// absCoord maps a logical coordinate v within [minV, minV+span-1] to [0, absMax].
func absCoord(v, minV, span int) int {
	if span < 2 {
		return 0
	}
	return clampInt(roundInt(float64(v-minV)*float64(absMax)/float64(span-1)), 0, absMax)
}

func (u *uinputController) moveAbs(x, y, minX, minY, screenW, screenH int) error {
	if err := u.ensureReady(); err != nil {
		return err
	}
	if screenW < 1 {
		screenW = 1920
	}
	if screenH < 1 {
		screenH = 1080
	}
	ax := absCoord(x, minX, screenW)
	ay := absCoord(y, minY, screenH)
	return writeEvents(u.pointer,
		inputEvent{Type: evAbs, Code: absX, Value: int32(ax)},
		inputEvent{Type: evAbs, Code: absY, Value: int32(ay)},
		inputEvent{Type: evSyn, Code: synReport, Value: 0},
	)
}

func (u *uinputController) button(right bool, down bool) error {
	if err := u.ensureReady(); err != nil {
		return err
	}
	code := uint16(btnLeft)
	if right {
		code = btnRight
	}
	val := int32(0)
	if down {
		val = 1
	}
	return writeEvents(u.pointer,
		inputEvent{Type: evKey, Code: code, Value: val},
		inputEvent{Type: evSyn, Code: synReport, Value: 0},
	)
}

func (u *uinputController) click(x, y, minX, minY, screenW, screenH int, right bool, count int, holdMs int) error {
	if err := u.moveAbs(x, y, minX, minY, screenW, screenH); err != nil {
		return err
	}
	time.Sleep(25 * time.Millisecond)
	if count < 1 {
		count = 1
	}
	for i := 0; i < count; i++ {
		if err := u.button(right, true); err != nil {
			return err
		}
		if holdMs > 0 {
			time.Sleep(time.Duration(holdMs) * time.Millisecond)
		} else {
			time.Sleep(30 * time.Millisecond)
		}
		if err := u.button(right, false); err != nil {
			return fmt.Errorf("释放鼠标按键失败：%w", err)
		}
		if i+1 < count {
			time.Sleep(60 * time.Millisecond)
		}
	}
	return nil
}

func (u *uinputController) stroke(xs, ys []int, minX, minY, screenW, screenH int, right bool, pauseMs, totalMs int) error {
	if len(xs) < 2 || len(xs) != len(ys) {
		return errors.New("stroke 需要至少两个点")
	}
	if err := u.moveAbs(xs[0], ys[0], minX, minY, screenW, screenH); err != nil {
		return err
	}
	time.Sleep(25 * time.Millisecond)
	if err := u.button(right, true); err != nil {
		return err
	}

	var moveErr error
	if pauseMs > 0 {
		time.Sleep(time.Duration(pauseMs) * time.Millisecond)
	}
	if totalMs < 40 {
		totalMs = 200
	}
	segments := len(xs) - 1
	stepsPerSeg := maxInt(4, totalMs/(segments*16))
	stepDelay := time.Duration(totalMs/(segments*stepsPerSeg)) * time.Millisecond
	if stepDelay < 4*time.Millisecond {
		stepDelay = 4 * time.Millisecond
	}
	for s := 0; s < segments && moveErr == nil; s++ {
		x0, y0 := xs[s], ys[s]
		x1, y1 := xs[s+1], ys[s+1]
		for k := 1; k <= stepsPerSeg; k++ {
			t := float64(k) / float64(stepsPerSeg)
			px := roundInt(float64(x0) + float64(x1-x0)*t)
			py := roundInt(float64(y0) + float64(y1-y0)*t)
			if err := u.moveAbs(px, py, minX, minY, screenW, screenH); err != nil {
				moveErr = err
				break
			}
			time.Sleep(stepDelay)
		}
	}
	releaseErr := u.button(right, false)
	if releaseErr != nil {
		releaseErr = fmt.Errorf("释放拖拽按键失败：%w", releaseErr)
	}
	return errors.Join(moveErr, releaseErr)
}

func (u *uinputController) scroll(x, y, minX, minY, screenW, screenH int, up, right int) error {
	if err := u.moveAbs(x, y, minX, minY, screenW, screenH); err != nil {
		return err
	}
	time.Sleep(20 * time.Millisecond)
	var evs []inputEvent
	if up != 0 {
		evs = append(evs, inputEvent{Type: evRel, Code: relWheel, Value: int32(up)})
	}
	if right != 0 {
		evs = append(evs, inputEvent{Type: evRel, Code: relHWheel, Value: int32(right)})
	}
	if len(evs) == 0 {
		return nil
	}
	evs = append(evs, inputEvent{Type: evSyn, Code: synReport, Value: 0})
	return writeEvents(u.pointer, evs...)
}

func (u *uinputController) keyEvent(code uint16, down bool) error {
	if err := u.ensureReady(); err != nil {
		return err
	}
	val := int32(0)
	if down {
		val = 1
	}
	return writeEvents(u.kbd,
		inputEvent{Type: evKey, Code: code, Value: val},
		inputEvent{Type: evSyn, Code: synReport, Value: 0},
	)
}

func (u *uinputController) releaseKeys(codes []uint16) error {
	var errs []error
	for i := len(codes) - 1; i >= 0; i-- {
		if err := u.keyEvent(codes[i], false); err != nil {
			errs = append(errs, fmt.Errorf("释放按键 %d 失败：%w", codes[i], err))
		}
		if i > 0 {
			time.Sleep(10 * time.Millisecond)
		}
	}
	return errors.Join(errs...)
}

func (u *uinputController) pressKey(vk int, mods []int, holdMs int) error {
	code, ok := vkToEvdev[vk]
	if !ok {
		return fmt.Errorf("不支持的虚拟键码：0x%x", vk)
	}
	modCodes := make([]uint16, 0, len(mods))
	for _, m := range mods {
		mc, ok := vkToEvdev[m]
		if !ok {
			return fmt.Errorf("不支持的修饰键码：0x%x", m)
		}
		modCodes = append(modCodes, mc)
	}
	pressed := make([]uint16, 0, len(modCodes)+1)
	for _, mc := range modCodes {
		if err := u.keyEvent(mc, true); err != nil {
			return errors.Join(err, u.releaseKeys(pressed))
		}
		pressed = append(pressed, mc)
		time.Sleep(10 * time.Millisecond)
	}
	if err := u.keyEvent(code, true); err != nil {
		return errors.Join(err, u.releaseKeys(pressed))
	}
	pressed = append(pressed, code)
	if holdMs > 0 {
		time.Sleep(time.Duration(holdMs) * time.Millisecond)
	} else {
		time.Sleep(25 * time.Millisecond)
	}
	return u.releaseKeys(pressed)
}

// validateASCIIFallback ensures the entire string can be typed via direct ASCII keystrokes before sending any key.
func validateASCIIFallback(text string) ([]asciiKey, error) {
	keys := make([]asciiKey, 0, len(text))
	for _, r := range text {
		ak, ok := asciiToKey[r]
		if !ok {
			return nil, errors.New("当前无法连接 KDE Klipper 剪贴板，无法直接输入非 ASCII 文本（请确认 KDE 剪贴板服务运行中）")
		}
		keys = append(keys, ak)
	}
	return keys, nil
}

// klipperGet / klipperSet use KDE Plasma's built-in org.kde.klipper D-Bus service.
func klipperGet(bus *dbusConn) (string, error) {
	reply, err := bus.call("org.kde.klipper", "/klipper", "org.kde.klipper.klipper", "getClipboardContents", "", nil, 2*time.Second)
	if err != nil {
		return "", err
	}
	return reply.reader().readString()
}

func klipperSet(bus *dbusConn, text string) error {
	w := &dbusWriter{}
	w.writeString(text)
	_, err := bus.call("org.kde.klipper", "/klipper", "org.kde.klipper.klipper", "setClipboardContents", "s", w.bytes(), 2*time.Second)
	return err
}

// typeText inputs arbitrary UTF-8 (including Chinese) via Klipper clipboard + Ctrl+V (or Ctrl+Shift+V for terminals),
// restoring the user's previous plain-text clipboard only if nothing else modified the clipboard in between,
// and falling back to pre-validated direct ASCII keystrokes when Klipper is unavailable.
func (u *uinputController) typeText(bus *dbusConn, text string, isTerminal bool) error {
	if err := u.ensureReady(); err != nil {
		return err
	}
	if prev, prevErr := klipperGet(bus); prevErr == nil {
		if setErr := klipperSet(bus, text); setErr == nil {
			time.Sleep(40 * time.Millisecond)
			mods := []int{0x11} // Ctrl
			if isTerminal {
				mods = []int{0x11, 0x10} // Ctrl+Shift+V for Konsole/terminals
			}
			pasteErr := u.pressKey(0x56, mods, 0) // 'V'
			time.Sleep(80 * time.Millisecond)
			// Only restore prev if the clipboard still holds our temporary text (never clobber a newer user copy).
			after, afterErr := klipperGet(bus)
			if afterErr == nil && after == text {
				if restoreErr := klipperSet(bus, prev); restoreErr != nil {
					fmt.Fprintf(os.Stderr, "dsh-kde-wayland: 恢复原剪贴板文本失败：%v\n", restoreErr)
					if pasteErr != nil {
						return errors.Join(pasteErr, fmt.Errorf("恢复原剪贴板失败：%w", restoreErr))
					}
				}
			}
			return pasteErr
		}
	}
	// Fallback: pre-validate entire string before typing so we never leave half-typed text behind.
	keys, err := validateASCIIFallback(text)
	if err != nil {
		return err
	}
	for _, ak := range keys {
		pressed := make([]uint16, 0, 2)
		if ak.shift {
			if err := u.keyEvent(keyLeftShift, true); err != nil {
				return err
			}
			pressed = append(pressed, keyLeftShift)
		}
		if err := u.keyEvent(ak.code, true); err != nil {
			return errors.Join(err, u.releaseKeys(pressed))
		}
		pressed = append(pressed, ak.code)
		time.Sleep(12 * time.Millisecond)
		if err := u.releaseKeys(pressed); err != nil {
			return err
		}
		time.Sleep(12 * time.Millisecond)
	}
	return nil
}

func looksLikeTerminal(cls string) bool {
	s := strings.ToLower(cls)
	for _, term := range []string{"konsole", "alacritty", "kitty", "wezterm", "ghostty", "foot", "tilix", "xterm", "gnome-terminal", "terminator"} {
		if strings.Contains(s, term) {
			return true
		}
	}
	return false
}
