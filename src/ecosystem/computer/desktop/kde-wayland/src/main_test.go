package main

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unsafe"
)

func TestCleanExeName(t *testing.T) {
	cases := map[string]string{
		"org.kde.konsole":         "konsole",
		"org.kde.dolphin.desktop": "dolphin",
		"google-chrome":           "google-chrome",
		"QQ":                      "QQ",
	}
	for in, want := range cases {
		if got := cleanExeName(in); got != want {
			t.Errorf("cleanExeName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestDBusMessageRoundTrip(t *testing.T) {
	w := &dbusWriter{}
	w.writeString("hello-world")
	w.writeUint32(42)
	raw := marshalDBusMessage(dbusMsgMethodCall, 7, "org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting", "loadScript", "su", w.bytes(), 0)
	msg, err := readDBusMessage(bufio.NewReader(bytes.NewReader(raw)))
	if err != nil {
		t.Fatalf("readDBusMessage failed: %v", err)
	}
	if msg.msgType != dbusMsgMethodCall || msg.serial != 7 || msg.path != "/Scripting" || msg.iface != "org.kde.kwin.Scripting" || msg.member != "loadScript" || msg.signature != "su" {
		t.Fatalf("unexpected header: %+v", msg)
	}
	r := msg.reader()
	s, err := r.readString()
	if err != nil || s != "hello-world" {
		t.Fatalf("readString = %q, err=%v", s, err)
	}
	u, err := r.readUint32()
	if err != nil || u != 42 {
		t.Fatalf("readUint32 = %d, err=%v", u, err)
	}
}

func TestDBusBigEndianBodyDecoding(t *testing.T) {
	// Construct a minimal big-endian D-Bus METHOD_RETURN message carrying a uint32 + string body.
	var body bytes.Buffer
	_ = binary.Write(&body, binary.BigEndian, uint32(0x12345678))
	_ = binary.Write(&body, binary.BigEndian, uint32(len("kde")))
	body.WriteString("kde")
	body.WriteByte(0)

	var fields bytes.Buffer
	// Field: REPLY_SERIAL (code 5, sig "u", value 9)
	fields.WriteByte(dbusHdrReplySerial)
	fields.WriteByte(1)
	fields.WriteByte('u')
	fields.WriteByte(0)
	_ = binary.Write(&fields, binary.BigEndian, uint32(9))

	var msgBuf bytes.Buffer
	msgBuf.WriteByte('B') // big-endian
	msgBuf.WriteByte(dbusMsgMethodReturn)
	msgBuf.WriteByte(0)
	msgBuf.WriteByte(1)
	_ = binary.Write(&msgBuf, binary.BigEndian, uint32(body.Len()))
	_ = binary.Write(&msgBuf, binary.BigEndian, uint32(11))
	_ = binary.Write(&msgBuf, binary.BigEndian, uint32(fields.Len()))
	msgBuf.Write(fields.Bytes())
	for msgBuf.Len()%8 != 0 {
		msgBuf.WriteByte(0)
	}
	msgBuf.Write(body.Bytes())

	msg, err := readDBusMessage(bufio.NewReader(bytes.NewReader(msgBuf.Bytes())))
	if err != nil {
		t.Fatalf("readDBusMessage big-endian failed: %v", err)
	}
	if msg.replySerial != 9 {
		t.Fatalf("replySerial = %d, want 9", msg.replySerial)
	}
	r := msg.reader()
	gotU, err := r.readUint32()
	if err != nil || gotU != 0x12345678 {
		t.Fatalf("big-endian uint32 = 0x%x (err=%v), want 0x12345678", gotU, err)
	}
	gotS, err := r.readString()
	if err != nil || gotS != "kde" {
		t.Fatalf("big-endian string = %q (err=%v), want %q", gotS, err, "kde")
	}
}

func TestGeometryMultiMonitorAndOffscreen(t *testing.T) {
	// 1. Partially off-screen window on left edge (exact counterexample: CX=-100, CW=1000 on 1920x1080)
	t.Run("partially-offscreen-left", func(t *testing.T) {
		snap := &kwinSnapshot{
			Screen:  kwinVirtualBounds{MinX: 0, MinY: 0, W: 1920, H: 1080},
			Screens: []kwinScreen{{X: 0, Y: 0, W: 1920, H: 1080, Scale: 1}},
		}
		win := kwinWindow{CX: -100, CY: 50, CW: 1000, CH: 600}
		plan, err := computeVisibleWindowCrop(win, snap, 1920, 1080)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if plan.VisW != 900 || plan.VisH != 600 || plan.Left != 100 || plan.Top != 0 {
			t.Fatalf("plan = %+v, want VisW=900 VisH=600 Left=100 Top=0", plan)
		}
		if plan.PixelRect != image.Rect(0, 50, 900, 650) {
			t.Fatalf("PixelRect = %v, want (0,50)-(900,650)", plan.PixelRect)
		}
		// Verify round-trip click at visible screenshot x=450 -> client x=450+Left=550 -> screen x=win.CX+550=450
		clientX := 450 + plan.Left
		screenX := win.CX + clientX
		if screenX != 450 {
			t.Fatalf("mapped screenX = %d, want 450", screenX)
		}
	})

	// 2. Negative virtual desktop origin (secondary monitor placed to the left of primary)
	t.Run("negative-origin-horizontal", func(t *testing.T) {
		snap := &kwinSnapshot{
			Screen: kwinVirtualBounds{MinX: -1920, MinY: 0, W: 3840, H: 1080},
			Screens: []kwinScreen{
				{X: -1920, Y: 0, W: 1920, H: 1080, Scale: 1},
				{X: 0, Y: 0, W: 1920, H: 1080, Scale: 1},
			},
		}
		win := kwinWindow{CX: -1500, CY: 100, CW: 800, CH: 600}
		plan, err := computeVisibleWindowCrop(win, snap, 3840, 1080)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if plan.PixelRect != image.Rect(420, 100, 1220, 700) || plan.Left != 0 || plan.Top != 0 || plan.VisW != 800 {
			t.Fatalf("unexpected negative-origin plan: %+v", plan)
		}
		// Clicking x=200 inside window -> virtual X = -1300 -> relative X = 620 out of 3840
		gotAbs := absCoord(-1300, snap.Screen.MinX, snap.Screen.W)
		wantAbs := roundInt(620.0 * float64(absMax) / 3839.0)
		if gotAbs != wantAbs {
			t.Fatalf("absCoord(-1300) = %d, want %d", gotAbs, wantAbs)
		}
	})

	// 3. Vertical multi-monitor (top monitor at negative Y) with uniform 1.5x HiDPI scale
	t.Run("vertical-multi-monitor-hidpi", func(t *testing.T) {
		snap := &kwinSnapshot{
			Screen: kwinVirtualBounds{MinX: 0, MinY: -1080, W: 1920, H: 2160},
			Screens: []kwinScreen{
				{X: 0, Y: -1080, W: 1920, H: 1080, Scale: 1.5},
				{X: 0, Y: 0, W: 1920, H: 1080, Scale: 1.5},
			},
		}
		win := kwinWindow{CX: 100, CY: -800, CW: 600, CH: 400}
		plan, err := computeVisibleWindowCrop(win, snap, 2880, 3240)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		// Y offset from MinY=-1080 is 280 logical -> 420 physical; height 400 logical -> 600 physical.
		if plan.PixelRect != image.Rect(150, 420, 1050, 1020) || plan.VisW != 600 || plan.VisH != 400 {
			t.Fatalf("unexpected vertical HiDPI plan: %+v", plan)
		}
		// Virtual Y = -800 maps to relative Y = 280 out of 2160.
		gotAbsY := absCoord(-800, snap.Screen.MinY, snap.Screen.H)
		wantAbsY := roundInt(280.0 * float64(absMax) / 2159.0)
		if gotAbsY != wantAbsY {
			t.Fatalf("absCoord(-800) = %d, want %d", gotAbsY, wantAbsY)
		}
	})

	// 4. Mixed-DPI multi-monitor must be rejected cleanly rather than clicking wrong pixels
	t.Run("mixed-dpi-rejected", func(t *testing.T) {
		snap := &kwinSnapshot{
			Screen: kwinVirtualBounds{MinX: 0, MinY: 0, W: 3840, H: 1080},
			Screens: []kwinScreen{
				{X: 0, Y: 0, W: 1920, H: 1080, Scale: 1.0},
				{X: 1920, Y: 0, W: 1920, H: 1080, Scale: 1.5},
			},
		}
		win := kwinWindow{CX: 100, CY: 100, CW: 800, CH: 600}
		_, err := computeVisibleWindowCrop(win, snap, 4800, 1620)
		if err == nil || !strings.Contains(err.Error(), "混合缩放比例") {
			t.Fatalf("expected mixed-DPI error, got: %v", err)
		}
	})
}

func TestValidateASCIIFallbackAndSplitExec(t *testing.T) {
	if _, err := validateASCIIFallback("abc中文"); err == nil {
		t.Fatalf("expected non-ASCII pre-validation error before typing anything")
	}
	keys, err := validateASCIIFallback("Hello, 123!")
	if err != nil || len(keys) != len("Hello, 123!") {
		t.Fatalf("validateASCIIFallback valid text failed: keys=%d err=%v", len(keys), err)
	}
	parts := splitExecLine(`"/opt/My App/bin/app" --title="Hi There" %U`)
	if len(parts) != 3 || parts[0] != "/opt/My App/bin/app" || parts[1] != "--title=Hi There" || parts[2] != "%U" {
		t.Fatalf("splitExecLine = %#v", parts)
	}
}

func TestPruneWindows(t *testing.T) {
	k := newKWinBridge(nil)
	h1 := k.hwndFor("win-1")
	h2 := k.hwndFor("win-2")
	k.pruneWindows([]kwinWindow{{ID: "win-2"}}, "win-2")
	if _, ok := k.uuidFor(h1); ok {
		t.Fatalf("expected closed window win-1 (hwnd %d) to be pruned", h1)
	}
	if u, ok := k.uuidFor(h2); !ok || u != "win-2" {
		t.Fatalf("expected live window win-2 (hwnd %d) to remain", h2)
	}
}

func TestProcessCaptureAndSheet(t *testing.T) {
	dir := t.TempDir()
	src := image.NewNRGBA(image.Rect(0, 0, 400, 200))
	for y := 0; y < 200; y++ {
		for x := 0; x < 400; x++ {
			src.SetNRGBA(x, y, color.NRGBA{R: uint8(x % 256), G: uint8(y % 256), B: 120, A: 255})
		}
	}
	f1 := filepath.Join(dir, "shot1.png")
	w, h, cw, fp1, err := processCapture(src, 400, 200, f1, 200, 1, 0, 0, 0, 0, []float64{100, 50})
	if err != nil {
		t.Fatalf("processCapture failed: %v", err)
	}
	if w != 200 || h != 100 || cw != 400 || len(fp1) != 512 {
		t.Fatalf("unexpected capture metrics: w=%d h=%d cw=%d len(fp)=%d", w, h, cw, len(fp1))
	}
	// Zoom crop
	f2 := filepath.Join(dir, "zoom.jpg")
	zw, zh, zcw, _, err := processCapture(src, 400, 200, f2, 400, 4, 50, 25, 100, 50, nil)
	if err != nil {
		t.Fatalf("zoom capture failed: %v", err)
	}
	if zw != 400 || zh != 200 || zcw != 100 {
		t.Fatalf("unexpected zoom metrics: w=%d h=%d cw=%d", zw, zh, zcw)
	}
	// Sheet
	sh := filepath.Join(dir, "sheet.jpg")
	if err := makeSheet([]string{f1, f2}, []string{"0s", "1s"}, sh, 2, 160); err != nil {
		t.Fatalf("makeSheet failed: %v", err)
	}
	f, err := os.Open(sh)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	im, _, err := image.Decode(f)
	if err != nil {
		t.Fatal(err)
	}
	if im.Bounds().Dx() != 320 {
		t.Fatalf("sheet width = %d, want 320", im.Bounds().Dx())
	}
}

func TestVKMappingCoverage(t *testing.T) {
	// Ensure all standard keys from desktop/input.ts are mapped.
	required := []int{0x08, 0x09, 0x0D, 0x10, 0x11, 0x12, 0x1B, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2E, 0x30, 0x39, 0x41, 0x5A, 0x70, 0x7B}
	for _, vk := range required {
		if _, ok := vkToEvdev[vk]; !ok {
			t.Errorf("missing VK mapping for 0x%x", vk)
		}
	}
}

func TestUinputStructSizes(t *testing.T) {
	// Linux 64-bit kernel ABI sizes (identical across linux/amd64 and linux/arm64).
	if got := unsafe.Sizeof(uinputSetup{}); got != 92 {
		t.Fatalf("sizeof(uinputSetup) = %d, want 92", got)
	}
	if got := unsafe.Sizeof(uinputAbsSetup{}); got != 28 {
		t.Fatalf("sizeof(uinputAbsSetup) = %d, want 28", got)
	}
	if got := unsafe.Sizeof(inputEvent{}); got != 24 {
		t.Fatalf("sizeof(inputEvent) = %d, want 24", got)
	}
}
