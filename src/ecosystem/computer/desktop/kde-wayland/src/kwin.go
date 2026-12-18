// KWin Scripting bridge over D-Bus for Wayland window discovery, geometry, restore, and focus.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"math"
	"os"
	"strings"
	"sync"
	"time"
	"unsafe"
)

// Helper for float64 -> bytes used by dbus.go (zero extra imports).
func unsafeFloat64Bytes(v *float64) *[8]byte {
	return (*[8]byte)(unsafe.Pointer(v))
}

// kwinWindow is a window reported by KWin Scripting.
type kwinWindow struct {
	ID        string `json:"id"`
	PID       int    `json:"pid"`
	Cls       string `json:"cls"`
	Title     string `json:"title"`
	Minimized bool   `json:"minimized"`
	Normal    bool   `json:"normal"`
	X         int    `json:"x"`
	Y         int    `json:"y"`
	W         int    `json:"w"`
	H         int    `json:"h"`
	CX        int    `json:"cx"`
	CY        int    `json:"cy"`
	CW        int    `json:"cw"`
	CH        int    `json:"ch"`
}

type kwinScreen struct {
	X     int     `json:"x"`
	Y     int     `json:"y"`
	W     int     `json:"w"`
	H     int     `json:"h"`
	Scale float64 `json:"scale"`
}

type kwinVirtualBounds struct {
	MinX int `json:"minX"`
	MinY int `json:"minY"`
	W    int `json:"w"`
	H    int `json:"h"`
}

type kwinSnapshot struct {
	Screen   kwinVirtualBounds `json:"screen"`
	Screens  []kwinScreen      `json:"screens,omitempty"`
	ActiveID string            `json:"activeId"`
	Windows  []kwinWindow      `json:"windows"`
	Error    string            `json:"error,omitempty"`
}

type windowCropPlan struct {
	PixelRect image.Rectangle
	VisW      int
	VisH      int
	Left      int
	Top       int
}

type kwinBridge struct {
	bus        *dbusConn
	mu         sync.Mutex
	nextHwnd   int
	uuidToHwnd map[string]int
	hwndToUuid map[string]string
	seq        int
}

func newKWinBridge(bus *dbusConn) *kwinBridge {
	return &kwinBridge{
		bus:        bus,
		nextHwnd:   100,
		uuidToHwnd: make(map[string]int),
		hwndToUuid: make(map[string]string),
	}
}

func (k *kwinBridge) hwndFor(uuid string) int {
	if uuid == "" {
		return 0
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	if h, ok := k.uuidToHwnd[uuid]; ok {
		return h
	}
	k.nextHwnd++
	h := k.nextHwnd
	k.uuidToHwnd[uuid] = h
	k.hwndToUuid[fmt.Sprintf("%d", h)] = uuid
	return h
}

func (k *kwinBridge) uuidFor(hwnd int) (string, bool) {
	k.mu.Lock()
	defer k.mu.Unlock()
	u, ok := k.hwndToUuid[fmt.Sprintf("%d", hwnd)]
	return u, ok
}

// pruneWindows drops mappings for windows that no longer exist in KWin so maps stay bounded.
func (k *kwinBridge) pruneWindows(windows []kwinWindow, activeID string) {
	live := make(map[string]struct{}, len(windows)+1)
	for _, w := range windows {
		if w.ID != "" {
			live[w.ID] = struct{}{}
		}
	}
	if activeID != "" {
		live[activeID] = struct{}{}
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	for uuid, hwnd := range k.uuidToHwnd {
		if _, ok := live[uuid]; !ok {
			delete(k.uuidToHwnd, uuid)
			delete(k.hwndToUuid, fmt.Sprintf("%d", hwnd))
		}
	}
}

func (k *kwinBridge) unloadTag(tag string) error {
	uw := &dbusWriter{}
	uw.writeString(tag)
	_, err := k.bus.call("org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting", "unloadScript", "s", uw.bytes(), 2*time.Second)
	return err
}

// runScript executes a short KWin JS snippet that delivers JSON back via callDBus to our unique bus name.
func (k *kwinBridge) runScript(jsBody string, timeout time.Duration) (string, error) {
	k.mu.Lock()
	k.seq++
	tag := fmt.Sprintf("dshworld_%d_%d", os.Getpid(), k.seq)
	k.mu.Unlock()

	replyPath := "/Reply/" + tag
	busNameJSON, _ := json.Marshal(k.bus.uniqueName)
	replyPathJSON, _ := json.Marshal(replyPath)
	wrapped := fmt.Sprintf(`
try {
  var __send = function(obj) {
    callDBus(%s, %s, "org.dshworld.Reply", "Deliver", JSON.stringify(obj));
  };
  %s
} catch (err) {
  callDBus(%s, %s, "org.dshworld.Reply", "Deliver", JSON.stringify({ error: String(err) }));
}
`, string(busNameJSON), string(replyPathJSON), jsBody, string(busNameJSON), string(replyPathJSON))

	tmp, err := os.CreateTemp("", "dsh-kwin-*.js")
	if err != nil {
		return "", err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	if _, err := tmp.WriteString(wrapped); err != nil {
		tmp.Close()
		return "", err
	}
	if err := tmp.Close(); err != nil {
		return "", err
	}

	// Load script
	w := &dbusWriter{}
	w.writeString(tmpPath)
	w.writeString(tag)
	reply, err := k.bus.call("org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting", "loadScript", "ss", w.bytes(), 3*time.Second)
	if err != nil {
		// If loadScript timed out after KWin registered the tag, attempt best-effort unload.
		if strings.Contains(err.Error(), "超时") {
			_ = k.unloadTag(tag)
		}
		return "", fmt.Errorf("KWin loadScript 失败（请确认运行在 KDE KWin 桌面下）：%w", err)
	}
	scriptID, err := reply.reader().readInt32()
	if err != nil || scriptID < 0 {
		_ = k.unloadTag(tag)
		return "", errors.New("KWin 拒绝加载脚本")
	}
	defer func() {
		if uerr := k.unloadTag(tag); uerr != nil {
			fmt.Fprintf(os.Stderr, "dsh-kde-wayland: unloadScript(%s) 失败：%v\n", tag, uerr)
		}
	}()

	// Trigger script.run() asynchronously so we can receive its D-Bus callback immediately without blocking.
	scriptPath := fmt.Sprintf("/Scripting/Script%d", scriptID)
	if _, err := k.bus.sendRaw(dbusMsgMethodCall, "org.kde.KWin", scriptPath, "org.kde.kwin.Script", "run", "", nil, 0); err != nil {
		return "", err
	}

	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		select {
		case msg := <-k.bus.incoming:
			if msg.path == replyPath && msg.member == "Deliver" {
				if msg.sender != "" {
					k.bus.sendMethodReturn(msg.sender, msg.serial)
				}
				s, err := msg.reader().readString()
				if err != nil {
					return "", err
				}
				return s, nil
			}
		case <-timer.C:
			return "", errors.New("等待 KWin 脚本返回超时")
		case <-k.bus.closed:
			return "", errors.New("D-Bus 会话已关闭")
		}
	}
}

func (k *kwinBridge) snapshot() (*kwinSnapshot, error) {
	js := `
  var wins = workspace.windowList();
  var active = workspace.activeWindow;
  var screens = [];
  var minX = 0, minY = 0, maxX = 0, maxY = 0;
  var hasScreens = false;
  if (workspace.screens && workspace.screens.length) {
    for (var si = 0; si < workspace.screens.length; si++) {
      var sc = workspace.screens[si];
      var g = sc && sc.geometry ? sc.geometry : null;
      if (!g || Math.round(g.width) <= 0 || Math.round(g.height) <= 0) continue;
      var sx = Math.round(g.x), sy = Math.round(g.y), sw = Math.round(g.width), sh = Math.round(g.height);
      var scale = typeof sc.devicePixelRatio === "number" && sc.devicePixelRatio > 0 ? sc.devicePixelRatio : 1;
      screens.push({ x: sx, y: sy, w: sw, h: sh, scale: scale });
      if (!hasScreens) {
        minX = sx; minY = sy; maxX = sx + sw; maxY = sy + sh; hasScreens = true;
      } else {
        if (sx < minX) minX = sx;
        if (sy < minY) minY = sy;
        if (sx + sw > maxX) maxX = sx + sw;
        if (sy + sh > maxY) maxY = sy + sh;
      }
    }
  }
  if (!hasScreens) {
    var vs = workspace.virtualScreenSize || { width: 0, height: 0 };
    minX = 0; minY = 0; maxX = Math.round(vs.width || 0); maxY = Math.round(vs.height || 0);
  }
  var out = {
    screen: { minX: minX, minY: minY, w: Math.max(0, maxX - minX), h: Math.max(0, maxY - minY) },
    screens: screens,
    activeId: active ? String(active.internalId) : "",
    windows: []
  };
  for (var i = 0; i < wins.length; i++) {
    var w = wins[i];
    if (w.desktopWindow || w.dock || w.specialWindow) continue;
    var fg = w.frameGeometry || { x: 0, y: 0, width: 0, height: 0 };
    var cg = w.clientGeometry || fg;
    if (Math.round(cg.width) <= 0 || Math.round(cg.height) <= 0) continue;
    out.windows.push({
      id: String(w.internalId),
      pid: w.pid || 0,
      cls: String(w.resourceClass || ""),
      title: String(w.caption || ""),
      minimized: !!w.minimized,
      normal: !!w.normalWindow,
      x: Math.round(fg.x), y: Math.round(fg.y), w: Math.round(fg.width), h: Math.round(fg.height),
      cx: Math.round(cg.x), cy: Math.round(cg.y), cw: Math.round(cg.width), ch: Math.round(cg.height)
    });
  }
  __send(out);
`
	raw, err := k.runScript(js, 3*time.Second)
	if err != nil {
		return nil, err
	}
	var snap kwinSnapshot
	if err := json.Unmarshal([]byte(raw), &snap); err != nil {
		return nil, err
	}
	if snap.Error != "" {
		return nil, errors.New(snap.Error)
	}
	k.pruneWindows(snap.Windows, snap.ActiveID)
	return &snap, nil
}

func (k *kwinBridge) restore(hwnd int, activate bool) (bool, error) {
	uuid, ok := k.uuidFor(hwnd)
	if !ok {
		return false, nil
	}
	uuidJSON, _ := json.Marshal(uuid)
	actFlag := "false"
	if activate {
		actFlag = "true"
	}
	js := fmt.Sprintf(`
  var target = %s;
  var doActivate = %s;
  var wins = workspace.windowList();
  var found = false;
  for (var i = 0; i < wins.length; i++) {
    var w = wins[i];
    if (String(w.internalId) === target) {
      if (w.minimized) w.minimized = false;
      if (doActivate) workspace.activeWindow = w;
      found = true;
      break;
    }
  }
  __send({ ok: found });
`, string(uuidJSON), actFlag)
	raw, err := k.runScript(js, 3*time.Second)
	if err != nil {
		return false, err
	}
	var res struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		return false, err
	}
	if res.Error != "" {
		return false, errors.New(res.Error)
	}
	return res.OK, nil
}

// checkUniformDPI rejects mixed-DPI multi-monitor layouts where a single global logical->pixel ratio is invalid.
func checkUniformDPI(screens []kwinScreen) error {
	if len(screens) <= 1 {
		return nil
	}
	base := screens[0].Scale
	if base <= 0 {
		base = 1
	}
	for _, sc := range screens[1:] {
		s := sc.Scale
		if s <= 0 {
			s = 1
		}
		if math.Abs(s-base) > 0.02 {
			return fmt.Errorf("当前多显示器存在混合缩放比例（%.2fx 与 %.2fx），KDE Wayland 轻量助手暂不支持可靠坐标映射，请统一各显示器缩放比例后重试", base, s)
		}
	}
	return nil
}

// checkScreenMapping resolves logical virtual bounds and verifies uniform X/Y scaling between KWin and Spectacle.
func checkScreenMapping(snap *kwinSnapshot, imgW, imgH int) (bounds kwinVirtualBounds, sx, sy float64, err error) {
	if err := checkUniformDPI(snap.Screens); err != nil {
		return kwinVirtualBounds{}, 0, 0, err
	}
	if imgW < 1 || imgH < 1 {
		return kwinVirtualBounds{}, 0, 0, errors.New("截图尺寸无效")
	}
	bounds = snap.Screen
	if bounds.W < 1 || bounds.H < 1 {
		bounds = kwinVirtualBounds{MinX: 0, MinY: 0, W: imgW, H: imgH}
	}
	sx = float64(imgW) / float64(bounds.W)
	sy = float64(imgH) / float64(bounds.H)
	maxS := math.Max(sx, sy)
	if maxS > 0 && math.Abs(sx-sy)/maxS > 0.03 {
		return kwinVirtualBounds{}, 0, 0, fmt.Errorf("截图比例（%d×%d）与虚拟桌面逻辑尺寸（%d×%d）不一致，暂不支持当前多屏缩放布局", imgW, imgH, bounds.W, bounds.H)
	}
	return bounds, sx, sy, nil
}

// computeVisibleWindowCrop maps a window's visible intersection with the virtual desktop into Spectacle pixel
// coordinates and returns the offset (`Left`, `Top`) relative to the window's client origin so downstream clicks
// remain pixel-exact even for negative virtual origins or partially off-screen windows.
func computeVisibleWindowCrop(win kwinWindow, snap *kwinSnapshot, imgW, imgH int) (windowCropPlan, error) {
	bounds, sx, sy, err := checkScreenMapping(snap, imgW, imgH)
	if err != nil {
		return windowCropPlan{}, err
	}
	vMinX, vMinY := bounds.MinX, bounds.MinY
	vMaxX, vMaxY := bounds.MinX+bounds.W, bounds.MinY+bounds.H

	visX0 := maxInt(win.CX, vMinX)
	visY0 := maxInt(win.CY, vMinY)
	visX1 := minInt(win.CX+win.CW, vMaxX)
	visY1 := minInt(win.CY+win.CH, vMaxY)
	visW := visX1 - visX0
	visH := visY1 - visY0
	if visW <= 0 || visH <= 0 {
		return windowCropPlan{}, errors.New("目标窗口当前完全位于屏幕可见区域之外，无法截图或操作")
	}

	x0 := clampInt(roundInt(float64(visX0-vMinX)*sx), 0, imgW-1)
	y0 := clampInt(roundInt(float64(visY0-vMinY)*sy), 0, imgH-1)
	x1 := clampInt(roundInt(float64(visX1-vMinX)*sx), x0+1, imgW)
	y1 := clampInt(roundInt(float64(visY1-vMinY)*sy), y0+1, imgH)

	return windowCropPlan{
		PixelRect: image.Rect(x0, y0, x1, y1),
		VisW:      visW,
		VisH:      visH,
		Left:      visX0 - win.CX,
		Top:       visY0 - win.CY,
	}, nil
}

func cleanExeName(cls string) string {
	s := strings.TrimSpace(cls)
	s = strings.TrimSuffix(s, ".desktop")
	if idx := strings.LastIndex(s, "."); idx >= 0 && idx+1 < len(s) {
		// e.g. org.kde.konsole -> konsole
		return s[idx+1:]
	}
	return s
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func roundInt(v float64) int {
	return int(math.Round(v))
}
