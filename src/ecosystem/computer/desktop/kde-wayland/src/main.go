// dsh-kde-wayland: lightweight KDE Plasma 6 + Wayland desktop control helper for dsh-world.
// Speaks the same newline-delimited JSON protocol on stdin/stdout as win32.ps1.
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

const (
	version              = "0.1.0"
	focusConfirmDeadline = 500 * time.Millisecond
	focusPollInterval    = 50 * time.Millisecond
)

type rpcRequest struct {
	ID   int                    `json:"id"`
	Op   string                 `json:"op"`
	Args map[string]interface{} `json:"args"`
}

type rpcResponse struct {
	ID    int                    `json:"id"`
	Data  map[string]interface{} `json:"data,omitempty"`
	Error string                 `json:"error,omitempty"`
}

type helper struct {
	bus   *dbusConn
	kwin  *kwinBridge
	input *uinputController
}

func newHelper() (*helper, error) {
	bus, err := dialSessionBus()
	if err != nil {
		return nil, err
	}
	return &helper{
		bus:   bus,
		kwin:  newKWinBridge(bus),
		input: &uinputController{},
	}, nil
}

func (h *helper) Close() {
	h.input.Close()
	h.bus.Close()
}

func argInt(args map[string]interface{}, key string, def int) int {
	v, ok := args[key]
	if !ok || v == nil {
		return def
	}
	switch n := v.(type) {
	case float64:
		return roundInt(n)
	case int:
		return n
	}
	return def
}

func argFloat(args map[string]interface{}, key string, def float64) float64 {
	v, ok := args[key]
	if !ok || v == nil {
		return def
	}
	if n, ok := v.(float64); ok {
		return n
	}
	return def
}

func argBool(args map[string]interface{}, key string) bool {
	v, ok := args[key]
	if !ok || v == nil {
		return false
	}
	b, _ := v.(bool)
	return b
}

func argString(args map[string]interface{}, key string) string {
	v, ok := args[key]
	if !ok || v == nil {
		return ""
	}
	s, _ := v.(string)
	return s
}

func argInts(args map[string]interface{}, key string) []int {
	raw, ok := args[key]
	if !ok || raw == nil {
		return nil
	}
	list, ok := raw.([]interface{})
	if !ok {
		return nil
	}
	out := make([]int, 0, len(list))
	for _, item := range list {
		if n, ok := item.(float64); ok {
			out = append(out, roundInt(n))
		}
	}
	return out
}

func argFloats(args map[string]interface{}, key string) []float64 {
	raw, ok := args[key]
	if !ok || raw == nil {
		return nil
	}
	list, ok := raw.([]interface{})
	if !ok {
		return nil
	}
	out := make([]float64, 0, len(list))
	for _, item := range list {
		if n, ok := item.(float64); ok {
			out = append(out, n)
		}
	}
	return out
}

func argStrings(args map[string]interface{}, key string) []string {
	raw, ok := args[key]
	if !ok || raw == nil {
		return nil
	}
	list, ok := raw.([]interface{})
	if !ok {
		return nil
	}
	out := make([]string, 0, len(list))
	for _, item := range list {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func (h *helper) findWindow(snap *kwinSnapshot, hwnd int) (*kwinWindow, error) {
	uuid, ok := h.kwin.uuidFor(hwnd)
	if !ok {
		return nil, errors.New("找不到对应的窗口句柄（请重新 desktop open）")
	}
	for i := range snap.Windows {
		if snap.Windows[i].ID == uuid {
			return &snap.Windows[i], nil
		}
	}
	return nil, errors.New("目标窗口已经关闭或不可见（请重新 desktop open）")
}

// ensureWindowFocused brings the target window to focus on Wayland and polls until KWin confirms it is both
// unminimized and the active window; refuses to proceed with screenshots or input if focus is not confirmed.
func (h *helper) ensureWindowFocused(hwnd int) (*kwinSnapshot, *kwinWindow, error) {
	snap, err := h.kwin.snapshot()
	if err != nil {
		return nil, nil, err
	}
	win, err := h.findWindow(snap, hwnd)
	if err != nil {
		return nil, nil, err
	}
	if !win.Minimized && snap.ActiveID == win.ID {
		return snap, win, nil
	}
	ok, err := h.kwin.restore(hwnd, true)
	if err != nil {
		return nil, nil, err
	}
	if !ok {
		return nil, nil, errors.New("目标窗口已经关闭或无法激活（请重新 desktop open）")
	}
	deadline := time.Now().Add(focusConfirmDeadline)
	for {
		time.Sleep(focusPollInterval)
		snap, err = h.kwin.snapshot()
		if err != nil {
			return nil, nil, err
		}
		win, err = h.findWindow(snap, hwnd)
		if err != nil {
			return nil, nil, err
		}
		if !win.Minimized && snap.ActiveID == win.ID {
			return snap, win, nil
		}
		if time.Now().After(deadline) {
			return nil, nil, errors.New("未能确认目标窗口获得焦点（可能被桌面环境拦截或伙伴正在切换窗口），本次操作已取消；请重新 desktop shot 或 desktop open")
		}
	}
}

func (h *helper) handle(req rpcRequest) (map[string]interface{}, error) {
	args := req.Args
	if args == nil {
		args = map[string]interface{}{}
	}
	switch req.Op {
	case "windows":
		snap, err := h.kwin.snapshot()
		if err != nil {
			return nil, err
		}
		rows := make([]map[string]interface{}, 0, len(snap.Windows))
		for _, w := range snap.Windows {
			rows = append(rows, map[string]interface{}{
				"hwnd":      h.kwin.hwndFor(w.ID),
				"owner":     0,
				"pid":       w.PID,
				"exe":       cleanExeName(w.Cls),
				"title":     w.Title,
				"minimized": w.Minimized,
				"width":     w.CW,
				"height":    w.CH,
			})
		}
		fg := 0
		if snap.ActiveID != "" {
			fg = h.kwin.hwndFor(snap.ActiveID)
		}
		return map[string]interface{}{"windows": rows, "foreground": fg}, nil

	case "apps":
		return map[string]interface{}{"apps": listStartApps()}, nil

	case "launch":
		if err := launchApp(argString(args, "appId")); err != nil {
			return nil, err
		}
		return map[string]interface{}{"launched": true}, nil

	case "tray":
		// Wayland StatusNotifierItem trays do not expose clickable screen coordinates; fall through to launch/open.
		return map[string]interface{}{"result": "none", "cursor": []int{0, 0}}, nil

	case "cursor":
		return map[string]interface{}{"cursor": []int{0, 0}}, nil

	case "restore":
		ok, err := h.kwin.restore(argInt(args, "hwnd", 0), false)
		if err != nil {
			return nil, err
		}
		return map[string]interface{}{"restored": ok}, nil

	case "refocus":
		ok, err := h.kwin.restore(argInt(args, "hwnd", 0), true)
		if err != nil {
			return nil, err
		}
		return map[string]interface{}{"refocused": ok}, nil

	case "shot":
		hwnd := argInt(args, "hwnd", 0)
		snap, win, err := h.ensureWindowFocused(hwnd)
		if err != nil {
			return nil, err
		}
		full, err := captureFullscreenImage()
		if err != nil {
			return nil, err
		}
		plan, err := computeVisibleWindowCrop(*win, snap, full.Bounds().Dx(), full.Bounds().Dy())
		if err != nil {
			return nil, err
		}
		area := cropImageToNRGBA(full, plan.PixelRect)
		w, hh, clientW, printHex, err := processCapture(
			area, plan.VisW, plan.VisH,
			argString(args, "file"),
			argInt(args, "edge", 1280),
			argFloat(args, "grow", 1),
			argInt(args, "x", 0), argInt(args, "y", 0), argInt(args, "w", 0), argInt(args, "h", 0),
			argFloats(args, "marks"),
		)
		if err != nil {
			return nil, err
		}
		return map[string]interface{}{
			"width":       w,
			"height":      hh,
			"clientWidth": clientW,
			"left":        plan.Left,
			"top":         plan.Top,
			"print":       printHex,
		}, nil

	case "screen":
		snap, err := h.kwin.snapshot()
		if err != nil {
			return nil, err
		}
		full, err := captureFullscreenImage()
		if err != nil {
			return nil, err
		}
		bounds, _, _, err := checkScreenMapping(snap, full.Bounds().Dx(), full.Bounds().Dy())
		if err != nil {
			return nil, err
		}
		fullRGBA := toNRGBA(full)
		w, hh, clientW, printHex, err := processCapture(
			fullRGBA, bounds.W, bounds.H,
			argString(args, "file"),
			argInt(args, "edge", 1280),
			argFloat(args, "grow", 1),
			argInt(args, "x", 0), argInt(args, "y", 0), argInt(args, "w", 0), argInt(args, "h", 0),
			argFloats(args, "marks"),
		)
		if err != nil {
			return nil, err
		}
		fg := 0
		if snap.ActiveID != "" {
			fg = h.kwin.hwndFor(snap.ActiveID)
		}
		return map[string]interface{}{
			"width":       w,
			"height":      hh,
			"clientWidth": clientW,
			"left":        bounds.MinX,
			"top":         bounds.MinY,
			"print":       printHex,
			"foreground":  fg,
		}, nil

	case "sheet":
		if err := makeSheet(
			argStrings(args, "files"),
			argStrings(args, "labels"),
			argString(args, "file"),
			argInt(args, "columns", 4),
			argInt(args, "tile", 480),
		); err != nil {
			return nil, err
		}
		return map[string]interface{}{"ok": true}, nil

	case "click", "rclick":
		hwnd := argInt(args, "hwnd", 0)
		var ox, oy int
		var bounds kwinVirtualBounds
		if req.Op == "click" && hwnd > 0 {
			snap, win, err := h.ensureWindowFocused(hwnd)
			if err != nil {
				return nil, err
			}
			if err := checkUniformDPI(snap.Screens); err != nil {
				return nil, err
			}
			ox, oy, bounds = win.CX, win.CY, snap.Screen
		} else {
			snap, err := h.kwin.snapshot()
			if err != nil {
				return nil, err
			}
			if err := checkUniformDPI(snap.Screens); err != nil {
				return nil, err
			}
			bounds = snap.Screen
		}
		err := h.input.click(
			ox+argInt(args, "x", 0), oy+argInt(args, "y", 0),
			bounds.MinX, bounds.MinY, bounds.W, bounds.H,
			argBool(args, "right"), argInt(args, "count", 1), argInt(args, "hold", 0),
		)
		return map[string]interface{}{"ok": true}, err

	case "stroke", "rstroke":
		hwnd := argInt(args, "hwnd", 0)
		var ox, oy int
		var bounds kwinVirtualBounds
		if req.Op == "stroke" && hwnd > 0 {
			snap, win, err := h.ensureWindowFocused(hwnd)
			if err != nil {
				return nil, err
			}
			if err := checkUniformDPI(snap.Screens); err != nil {
				return nil, err
			}
			ox, oy, bounds = win.CX, win.CY, snap.Screen
		} else {
			snap, err := h.kwin.snapshot()
			if err != nil {
				return nil, err
			}
			if err := checkUniformDPI(snap.Screens); err != nil {
				return nil, err
			}
			bounds = snap.Screen
		}
		xs := argInts(args, "xs")
		ys := argInts(args, "ys")
		for i := range xs {
			xs[i] += ox
		}
		for i := range ys {
			ys[i] += oy
		}
		err := h.input.stroke(xs, ys, bounds.MinX, bounds.MinY, bounds.W, bounds.H, argBool(args, "right"), argInt(args, "pause", 80), argInt(args, "ms", 400))
		return map[string]interface{}{"ok": true}, err

	case "type", "rtype":
		hwnd := argInt(args, "hwnd", 0)
		isTerm := false
		if req.Op == "type" && hwnd > 0 {
			_, win, err := h.ensureWindowFocused(hwnd)
			if err != nil {
				return nil, err
			}
			isTerm = looksLikeTerminal(win.Cls)
		} else if _, hasX := args["x"]; hasX {
			snap, err := h.kwin.snapshot()
			if err != nil {
				return nil, err
			}
			if err := checkUniformDPI(snap.Screens); err != nil {
				return nil, err
			}
			if err := h.input.click(argInt(args, "x", 0), argInt(args, "y", 0), snap.Screen.MinX, snap.Screen.MinY, snap.Screen.W, snap.Screen.H, false, 1, 0); err != nil {
				return nil, err
			}
			time.Sleep(50 * time.Millisecond)
		}
		if err := h.input.typeText(h.bus, argString(args, "text"), isTerm); err != nil {
			return nil, err
		}
		if argBool(args, "submit") {
			time.Sleep(30 * time.Millisecond)
			if err := h.input.pressKey(0x0D, nil, 0); err != nil {
				return nil, err
			}
		}
		return map[string]interface{}{"ok": true}, nil

	case "key", "rkey":
		hwnd := argInt(args, "hwnd", 0)
		if req.Op == "key" && hwnd > 0 {
			if _, _, err := h.ensureWindowFocused(hwnd); err != nil {
				return nil, err
			}
		}
		err := h.input.pressKey(argInt(args, "vk", 0), argInts(args, "modifiers"), argInt(args, "hold", 0))
		return map[string]interface{}{"ok": true}, err

	case "scroll", "rscroll":
		hwnd := argInt(args, "hwnd", 0)
		var ox, oy int
		var bounds kwinVirtualBounds
		if req.Op == "scroll" && hwnd > 0 {
			snap, win, err := h.ensureWindowFocused(hwnd)
			if err != nil {
				return nil, err
			}
			if err := checkUniformDPI(snap.Screens); err != nil {
				return nil, err
			}
			ox, oy, bounds = win.CX, win.CY, snap.Screen
		} else {
			snap, err := h.kwin.snapshot()
			if err != nil {
				return nil, err
			}
			if err := checkUniformDPI(snap.Screens); err != nil {
				return nil, err
			}
			bounds = snap.Screen
		}
		err := h.input.scroll(ox+argInt(args, "x", 0), oy+argInt(args, "y", 0), bounds.MinX, bounds.MinY, bounds.W, bounds.H, argInt(args, "up", 0), argInt(args, "right", 0))
		return map[string]interface{}{"ok": true}, err

	case "sign":
		// Lightweight Wayland helper keeps no intrusive always-on-top overlay; return cleanly without faulting.
		return map[string]interface{}{"shown": false}, nil

	default:
		return nil, fmt.Errorf("不支持的操作：%s", req.Op)
	}
}

func runProbe() int {
	out := map[string]interface{}{
		"version":        version,
		"desktop":        os.Getenv("XDG_CURRENT_DESKTOP"),
		"sessionType":    os.Getenv("XDG_SESSION_TYPE"),
		"waylandDisplay": os.Getenv("WAYLAND_DISPLAY"),
		"uinputWritable": false,
		"spectacleFound": false,
		"kwinReachable":  false,
		"klipperFound":   false,
		"dpiUniform":     true,
		"windowCount":    0,
		"screen":         nil,
	}
	if f, err := os.OpenFile("/dev/uinput", os.O_WRONLY|syscall.O_NONBLOCK, 0); err == nil {
		f.Close()
		out["uinputWritable"] = true
	}
	if p, err := exec.LookPath("spectacle"); err == nil {
		out["spectacleFound"] = true
		out["spectaclePath"] = p
	}
	if h, err := newHelper(); err == nil {
		defer h.Close()
		if snap, err := h.kwin.snapshot(); err == nil {
			out["kwinReachable"] = true
			out["windowCount"] = len(snap.Windows)
			out["screen"] = snap.Screen
			out["screens"] = snap.Screens
			if dpiErr := checkUniformDPI(snap.Screens); dpiErr != nil {
				out["dpiUniform"] = false
				out["dpiWarning"] = dpiErr.Error()
			}
		} else {
			out["kwinError"] = err.Error()
		}
		if _, err := klipperGet(h.bus); err == nil {
			out["klipperFound"] = true
		}
	} else {
		out["dbusError"] = err.Error()
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(out)
	if out["kwinReachable"] == true && out["spectacleFound"] == true {
		return 0
	}
	return 1
}

func main() {
	showVersion := flag.Bool("version", false, "print helper version and exit")
	probe := flag.Bool("probe", false, "check KDE+Wayland capabilities (read-only) and exit")
	flag.Parse()

	if *showVersion {
		fmt.Println("dsh-kde-wayland", version)
		return
	}
	if *probe {
		os.Exit(runProbe())
	}

	h, err := newHelper()
	if err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
	defer h.Close()

	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)

	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var req rpcRequest
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			_ = enc.Encode(rpcResponse{ID: 0, Error: "无效的 JSON 请求：" + err.Error()})
			continue
		}
		data, err := h.handle(req)
		if err != nil {
			_ = enc.Encode(rpcResponse{ID: req.ID, Error: err.Error()})
		} else {
			_ = enc.Encode(rpcResponse{ID: req.ID, Data: data})
		}
	}
	if err := sc.Err(); err != nil {
		fmt.Fprintf(os.Stderr, "dsh-kde-wayland: 读取标准输入失败：%v\n", err)
		os.Exit(1)
	}
}
