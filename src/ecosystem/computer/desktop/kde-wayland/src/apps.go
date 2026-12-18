// FreeDesktop .desktop application discovery and detached launch for KDE Plasma.
package main

import (
	"bufio"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

type startApp struct {
	Name  string `json:"name"`
	AppID string `json:"appId"`
}

func applicationDirs() []string {
	var dirs []string
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		dirs = append(dirs,
			filepath.Join(home, ".local/share/applications"),
			filepath.Join(home, ".local/share/flatpak/exports/share/applications"),
		)
	}
	if xdg := os.Getenv("XDG_DATA_DIRS"); xdg != "" {
		for _, base := range strings.Split(xdg, ":") {
			if base != "" {
				dirs = append(dirs, filepath.Join(base, "applications"))
			}
		}
	} else {
		dirs = append(dirs,
			"/usr/local/share/applications",
			"/usr/share/applications",
			"/var/lib/flatpak/exports/share/applications",
		)
	}
	return dirs
}

func parseDesktopFile(path string) (name string, zhName string, execCmd string, ok bool) {
	f, err := os.Open(path)
	if err != nil {
		return "", "", "", false
	}
	defer f.Close()

	inMain := false
	isApp := false
	noDisplay := false
	hidden := false
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			inMain = line == "[Desktop Entry]"
			continue
		}
		if !inMain {
			continue
		}
		idx := strings.IndexByte(line, '=')
		if idx <= 0 {
			continue
		}
		key := strings.TrimSpace(line[:idx])
		val := strings.TrimSpace(line[idx+1:])
		switch key {
		case "Type":
			isApp = val == "Application"
		case "NoDisplay":
			noDisplay = strings.EqualFold(val, "true")
		case "Hidden":
			hidden = strings.EqualFold(val, "true")
		case "Name":
			if name == "" {
				name = val
			}
		case "Name[zh_CN]", "Name[zh]":
			if zhName == "" {
				zhName = val
			}
		case "Exec":
			if execCmd == "" {
				execCmd = val
			}
		}
	}
	if !isApp || noDisplay || hidden || execCmd == "" || (name == "" && zhName == "") {
		return "", "", "", false
	}
	return name, zhName, execCmd, true
}

func listStartApps() []startApp {
	seenID := make(map[string]bool)
	seenName := make(map[string]bool)
	var apps []startApp
	for _, dir := range applicationDirs() {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".desktop") {
				continue
			}
			id := entry.Name()
			if seenID[id] {
				continue
			}
			name, zhName, _, ok := parseDesktopFile(filepath.Join(dir, id))
			if !ok {
				continue
			}
			seenID[id] = true
			// Expose Chinese localized name first if available, and also register English name if distinct.
			primary := zhName
			if primary == "" {
				primary = name
			}
			if !seenName[strings.ToLower(primary)] {
				seenName[strings.ToLower(primary)] = true
				apps = append(apps, startApp{Name: primary, AppID: id})
			}
			if zhName != "" && name != "" && !strings.EqualFold(zhName, name) && !seenName[strings.ToLower(name)] {
				seenName[strings.ToLower(name)] = true
				apps = append(apps, startApp{Name: name, AppID: id})
			}
		}
	}
	return apps
}

func findDesktopFile(appID string) string {
	if filepath.IsAbs(appID) {
		if _, err := os.Stat(appID); err == nil {
			return appID
		}
		return ""
	}
	for _, dir := range applicationDirs() {
		candidate := filepath.Join(dir, appID)
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
	}
	return ""
}

func launchApp(appID string) error {
	appID = strings.TrimSpace(appID)
	if appID == "" {
		return errors.New("appId 不能为空")
	}
	// Prefer KDE's kioclient or gtk-launch for .desktop IDs so environment & activation tokens are preserved.
	if strings.HasSuffix(appID, ".desktop") {
		desktopPath := findDesktopFile(appID)
		if bin, err := exec.LookPath("kioclient"); err == nil && desktopPath != "" {
			return startDetached(bin, "exec", desktopPath)
		}
		if bin, err := exec.LookPath("kioclient5"); err == nil && desktopPath != "" {
			return startDetached(bin, "exec", desktopPath)
		}
		if bin, err := exec.LookPath("gtk-launch"); err == nil {
			return startDetached(bin, strings.TrimSuffix(filepath.Base(appID), ".desktop"))
		}
		if desktopPath != "" {
			if _, _, execCmd, ok := parseDesktopFile(desktopPath); ok {
				return launchExecLine(execCmd)
			}
		}
		return errors.New("找不到可启动该 .desktop 应用的命令（需要 kioclient 或 gtk-launch）")
	}
	return launchExecLine(appID)
}

// splitExecLine parses a FreeDesktop Exec value with basic double-quote and backslash escaping.
func splitExecLine(execCmd string) []string {
	var out []string
	var cur strings.Builder
	inQuote := false
	escaped := false
	hasToken := false
	for i := 0; i < len(execCmd); i++ {
		ch := execCmd[i]
		if escaped {
			cur.WriteByte(ch)
			escaped = false
			hasToken = true
			continue
		}
		if ch == '\\' {
			escaped = true
			hasToken = true
			continue
		}
		if ch == '"' {
			inQuote = !inQuote
			hasToken = true
			continue
		}
		if !inQuote && (ch == ' ' || ch == '\t') {
			if hasToken {
				out = append(out, cur.String())
				cur.Reset()
				hasToken = false
			}
			continue
		}
		cur.WriteByte(ch)
		hasToken = true
	}
	if hasToken {
		out = append(out, cur.String())
	}
	return out
}

func launchExecLine(execCmd string) error {
	fields := splitExecLine(execCmd)
	var clean []string
	for _, f := range fields {
		// Strip FreeDesktop field codes like %u, %U, %f, %F, %i, %c, %k.
		if strings.HasPrefix(f, "%") && len(f) == 2 {
			continue
		}
		clean = append(clean, f)
	}
	if len(clean) == 0 {
		return errors.New("无效的启动命令")
	}
	return startDetached(clean[0], clean[1:]...)
}

func startDetached(name string, args ...string) error {
	cmd := exec.Command(name, args...)
	cmd.Stdin = nil
	cmd.Stdout = nil
	cmd.Stderr = nil
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}
