// Minimal zero-dependency D-Bus session bus client for KDE Plasma / KWin / Klipper / XDG Portal.
// Implements D-Bus wire protocol v1 (little-endian) over Unix domain sockets with EXTERNAL SASL auth.
package main

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	dbusMsgMethodCall   = 1
	dbusMsgMethodReturn = 2
	dbusMsgError        = 3
	dbusMsgSignal       = 4

	dbusHdrPath        = 1
	dbusHdrInterface   = 2
	dbusHdrMember      = 3
	dbusHdrErrorName   = 4
	dbusHdrReplySerial = 5
	dbusHdrDestination = 6
	dbusHdrSender      = 7
	dbusHdrSignature   = 8

	maxDBusBodyBytes   = 16 * 1024 * 1024
	maxDBusHeaderBytes = 1024 * 1024
)

type dbusMessage struct {
	bo          binary.ByteOrder
	msgType     byte
	flags       byte
	serial      uint32
	replySerial uint32
	path        string
	iface       string
	member      string
	errorName   string
	sender      string
	signature   string
	body        []byte
}

func (m *dbusMessage) reader() *dbusReader {
	bo := m.bo
	if bo == nil {
		bo = binary.LittleEndian
	}
	return newDBusReaderWithOrder(m.body, bo)
}

type dbusConn struct {
	conn       net.Conn
	mu         sync.Mutex
	writeMu    sync.Mutex
	nextSerial uint32
	uniqueName string
	replies    map[uint32]chan *dbusMessage
	incoming   chan *dbusMessage
	signals    chan *dbusMessage
	closed     chan struct{}
	closeOnce  sync.Once
}

func resolveSessionBusAddress() (string, error) {
	addr := os.Getenv("DBUS_SESSION_BUS_ADDRESS")
	if addr == "" {
		if xdg := os.Getenv("XDG_RUNTIME_DIR"); xdg != "" {
			p := filepath.Join(xdg, "bus")
			if _, err := os.Stat(p); err == nil {
				addr = "unix:path=" + p
			}
		}
	}
	if addr == "" {
		return "", errors.New("找不到 DBUS_SESSION_BUS_ADDRESS（请确认在 KDE 桌面会话中运行）")
	}
	// Take first unix: entry
	for _, entry := range strings.Split(addr, ";") {
		if !strings.HasPrefix(entry, "unix:") {
			continue
		}
		kv := entry[len("unix:"):]
		for _, part := range strings.Split(kv, ",") {
			if strings.HasPrefix(part, "path=") {
				v, err := url.QueryUnescape(part[len("path="):])
				if err == nil && v != "" {
					return v, nil
				}
				return part[len("path="):], nil
			}
			if strings.HasPrefix(part, "abstract=") {
				v, err := url.QueryUnescape(part[len("abstract="):])
				if err == nil && v != "" {
					return "\x00" + v, nil
				}
				return "\x00" + part[len("abstract="):], nil
			}
		}
	}
	return "", fmt.Errorf("不支持的 D-Bus 地址格式：%s", addr)
}

func dialSessionBus() (*dbusConn, error) {
	sockPath, err := resolveSessionBusAddress()
	if err != nil {
		return nil, err
	}
	c, err := net.DialTimeout("unix", sockPath, 3*time.Second)
	if err != nil {
		return nil, fmt.Errorf("连接会话 D-Bus 失败：%w", err)
	}
	// SASL EXTERNAL authentication with handshake deadline
	_ = c.SetDeadline(time.Now().Add(3 * time.Second))
	uidHex := hex.EncodeToString([]byte(strconv.Itoa(os.Getuid())))
	if _, err := c.Write([]byte("\x00AUTH EXTERNAL " + uidHex + "\r\n")); err != nil {
		c.Close()
		return nil, err
	}
	br := bufio.NewReader(c)
	line, err := br.ReadString('\n')
	if err != nil {
		c.Close()
		return nil, fmt.Errorf("D-Bus 认证失败：%w", err)
	}
	if !strings.HasPrefix(line, "OK ") {
		c.Close()
		return nil, fmt.Errorf("D-Bus 认证被拒：%s", strings.TrimSpace(line))
	}
	if _, err := c.Write([]byte("BEGIN\r\n")); err != nil {
		c.Close()
		return nil, err
	}
	_ = c.SetDeadline(time.Time{})
	dc := &dbusConn{
		conn:     c,
		replies:  make(map[uint32]chan *dbusMessage),
		incoming: make(chan *dbusMessage, 32),
		signals:  make(chan *dbusMessage, 64),
		closed:   make(chan struct{}),
	}
	go dc.readLoop(br)
	reply, err := dc.call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "Hello", "", nil, 3*time.Second)
	if err != nil {
		dc.Close()
		return nil, fmt.Errorf("D-Bus Hello 失败：%w", err)
	}
	name, err := reply.reader().readString()
	if err != nil {
		dc.Close()
		return nil, err
	}
	dc.uniqueName = name
	return dc, nil
}

func (dc *dbusConn) Close() {
	dc.closeOnce.Do(func() {
		close(dc.closed)
		_ = dc.conn.Close()
	})
}

func (dc *dbusConn) readLoop(br *bufio.Reader) {
	defer dc.Close()
	for {
		msg, err := readDBusMessage(br)
		if err != nil {
			dc.mu.Lock()
			for serial, ch := range dc.replies {
				delete(dc.replies, serial)
				close(ch)
			}
			dc.mu.Unlock()
			return
		}
		switch msg.msgType {
		case dbusMsgMethodReturn, dbusMsgError:
			dc.mu.Lock()
			ch := dc.replies[msg.replySerial]
			delete(dc.replies, msg.replySerial)
			dc.mu.Unlock()
			if ch != nil {
				ch <- msg
			}
		case dbusMsgMethodCall:
			select {
			case dc.incoming <- msg:
			default:
			}
		case dbusMsgSignal:
			select {
			case dc.signals <- msg:
			default:
			}
		}
	}
}

func (dc *dbusConn) sendRaw(msgType byte, dest, path, iface, member, sig string, body []byte, replySerial uint32) (uint32, error) {
	dc.mu.Lock()
	dc.nextSerial++
	serial := dc.nextSerial
	dc.mu.Unlock()

	raw := marshalDBusMessage(msgType, serial, dest, path, iface, member, sig, body, replySerial)
	dc.writeMu.Lock()
	_, err := dc.conn.Write(raw)
	dc.writeMu.Unlock()
	return serial, err
}

func (dc *dbusConn) call(dest, path, iface, member, sig string, body []byte, timeout time.Duration) (*dbusMessage, error) {
	deadline := time.Now().Add(timeout)
	dc.mu.Lock()
	dc.nextSerial++
	serial := dc.nextSerial
	ch := make(chan *dbusMessage, 1)
	dc.replies[serial] = ch
	dc.mu.Unlock()

	raw := marshalDBusMessage(dbusMsgMethodCall, serial, dest, path, iface, member, sig, body, 0)
	dc.writeMu.Lock()
	_ = dc.conn.SetWriteDeadline(deadline)
	_, err := dc.conn.Write(raw)
	_ = dc.conn.SetWriteDeadline(time.Time{})
	dc.writeMu.Unlock()
	if err != nil {
		dc.mu.Lock()
		delete(dc.replies, serial)
		dc.mu.Unlock()
		return nil, err
	}

	remaining := time.Until(deadline)
	if remaining <= 0 {
		dc.mu.Lock()
		delete(dc.replies, serial)
		dc.mu.Unlock()
		return nil, fmt.Errorf("D-Bus 调用 %s.%s 超时", iface, member)
	}
	timer := time.NewTimer(remaining)
	defer timer.Stop()
	select {
	case msg, ok := <-ch:
		if !ok || msg == nil {
			return nil, errors.New("D-Bus 连接已断开")
		}
		if msg.msgType == dbusMsgError {
			errText := msg.errorName
			if len(msg.body) > 0 && strings.HasPrefix(msg.signature, "s") {
				if s, e := msg.reader().readString(); e == nil && s != "" {
					errText = msg.errorName + ": " + s
				}
			}
			return nil, errors.New(errText)
		}
		return msg, nil
	case <-timer.C:
		dc.mu.Lock()
		delete(dc.replies, serial)
		dc.mu.Unlock()
		return nil, fmt.Errorf("D-Bus 调用 %s.%s 超时", iface, member)
	case <-dc.closed:
		return nil, errors.New("D-Bus 连接已关闭")
	}
}

func (dc *dbusConn) sendMethodReturn(dest string, replySerial uint32) {
	_, _ = dc.sendRaw(dbusMsgMethodReturn, dest, "", "", "", "", nil, replySerial)
}

func (dc *dbusConn) addMatch(rule string) error {
	w := &dbusWriter{}
	w.writeString(rule)
	_, err := dc.call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "AddMatch", "s", w.bytes(), 3*time.Second)
	return err
}

// --- Wire encoding/decoding helpers (little-endian) ---

type dbusWriter struct {
	buf bytes.Buffer
}

func (w *dbusWriter) align(n int) {
	rem := w.buf.Len() % n
	if rem != 0 {
		for i := 0; i < n-rem; i++ {
			w.buf.WriteByte(0)
		}
	}
}

func (w *dbusWriter) writeByte(b byte) { w.buf.WriteByte(b) }

func (w *dbusWriter) writeUint32(v uint32) {
	w.align(4)
	var b [4]byte
	binary.LittleEndian.PutUint32(b[:], v)
	w.buf.Write(b[:])
}

func (w *dbusWriter) writeInt32(v int32) { w.writeUint32(uint32(v)) }

func (w *dbusWriter) writeBool(v bool) {
	if v {
		w.writeUint32(1)
	} else {
		w.writeUint32(0)
	}
}

func (w *dbusWriter) writeFloat64(v float64) {
	w.align(8)
	var b [8]byte
	binary.LittleEndian.PutUint64(b[:], binary.LittleEndian.Uint64((*[8]byte)(unsafeFloat64Bytes(&v))[:]))
	w.buf.Write(b[:])
}

func (w *dbusWriter) writeUint64(v uint64) {
	w.align(8)
	var b [8]byte
	binary.LittleEndian.PutUint64(b[:], v)
	w.buf.Write(b[:])
}

func (w *dbusWriter) writeString(s string) {
	w.writeUint32(uint32(len(s)))
	w.buf.WriteString(s)
	w.buf.WriteByte(0)
}

func (w *dbusWriter) writeObjectPath(s string) { w.writeString(s) }

func (w *dbusWriter) writeSignature(s string) {
	w.writeByte(byte(len(s)))
	w.buf.WriteString(s)
	w.buf.WriteByte(0)
}

// writeDictStringVariant writes an `a{sv}` map with string, uint32, or bool values.
func (w *dbusWriter) writeDictStringVariant(entries map[string]any) {
	w.align(4)
	lenPos := w.buf.Len()
	w.writeUint32(0) // placeholder
	w.align(8)
	start := w.buf.Len()
	for k, v := range entries {
		w.align(8)
		w.writeString(k)
		switch val := v.(type) {
		case string:
			w.writeSignature("s")
			w.writeString(val)
		case uint32:
			w.writeSignature("u")
			w.writeUint32(val)
		case int32:
			w.writeSignature("i")
			w.writeInt32(val)
		case bool:
			w.writeSignature("b")
			w.writeBool(val)
		}
	}
	end := w.buf.Len()
	binary.LittleEndian.PutUint32(w.buf.Bytes()[lenPos:lenPos+4], uint32(end-start))
}

func (w *dbusWriter) bytes() []byte { return w.buf.Bytes() }

type dbusReader struct {
	data []byte
	pos  int
	bo   binary.ByteOrder
}

func newDBusReader(data []byte) *dbusReader {
	return &dbusReader{data: data, bo: binary.LittleEndian}
}

func newDBusReaderWithOrder(data []byte, bo binary.ByteOrder) *dbusReader {
	return &dbusReader{data: data, bo: bo}
}

func (r *dbusReader) align(n int) error {
	rem := r.pos % n
	if rem != 0 {
		r.pos += n - rem
	}
	if r.pos > len(r.data) {
		return io.ErrUnexpectedEOF
	}
	return nil
}

func (r *dbusReader) readByte() (byte, error) {
	if r.pos >= len(r.data) {
		return 0, io.ErrUnexpectedEOF
	}
	b := r.data[r.pos]
	r.pos++
	return b, nil
}

func (r *dbusReader) readUint32() (uint32, error) {
	if err := r.align(4); err != nil {
		return 0, err
	}
	if r.pos+4 > len(r.data) {
		return 0, io.ErrUnexpectedEOF
	}
	v := r.bo.Uint32(r.data[r.pos : r.pos+4])
	r.pos += 4
	return v, nil
}

func (r *dbusReader) readInt32() (int32, error) {
	v, err := r.readUint32()
	return int32(v), err
}

func (r *dbusReader) readString() (string, error) {
	n, err := r.readUint32()
	if err != nil {
		return "", err
	}
	if r.pos+int(n)+1 > len(r.data) {
		return "", io.ErrUnexpectedEOF
	}
	s := string(r.data[r.pos : r.pos+int(n)])
	r.pos += int(n) + 1
	return s, nil
}

func (r *dbusReader) readSignature() (string, error) {
	n, err := r.readByte()
	if err != nil {
		return "", err
	}
	if r.pos+int(n)+1 > len(r.data) {
		return "", io.ErrUnexpectedEOF
	}
	s := string(r.data[r.pos : r.pos+int(n)])
	r.pos += int(n) + 1
	return s, nil
}

// skipValue advances past a single D-Bus value given its signature.
func (r *dbusReader) skipValue(sig string) error {
	if len(sig) == 0 {
		return nil
	}
	switch sig[0] {
	case 'y':
		_, err := r.readByte()
		return err
	case 'b', 'i', 'u', 'h':
		_, err := r.readUint32()
		return err
	case 'n', 'q':
		if err := r.align(2); err != nil {
			return err
		}
		r.pos += 2
		return nil
	case 'x', 't', 'd':
		if err := r.align(8); err != nil {
			return err
		}
		r.pos += 8
		return nil
	case 's', 'o':
		_, err := r.readString()
		return err
	case 'g':
		_, err := r.readSignature()
		return err
	case 'v':
		vsig, err := r.readSignature()
		if err != nil {
			return err
		}
		return r.skipValue(vsig)
	case 'a':
		n, err := r.readUint32()
		if err != nil {
			return err
		}
		elemAlign := alignmentOf(sig[1:])
		if err := r.align(elemAlign); err != nil {
			return err
		}
		if r.pos+int(n) > len(r.data) {
			return io.ErrUnexpectedEOF
		}
		r.pos += int(n)
		return nil
	case '(':
		if err := r.align(8); err != nil {
			return err
		}
		inner := sig[1 : len(sig)-1]
		for len(inner) > 0 {
			tok, rest := nextCompleteType(inner)
			if err := r.skipValue(tok); err != nil {
				return err
			}
			inner = rest
		}
		return nil
	}
	return fmt.Errorf("unsupported D-Bus signature: %s", sig)
}

func alignmentOf(sig string) int {
	if len(sig) == 0 {
		return 1
	}
	switch sig[0] {
	case 'y', 'g', 'v':
		return 1
	case 'n', 'q':
		return 2
	case 'b', 'i', 'u', 's', 'o', 'a', 'h':
		return 4
	case 'x', 't', 'd', '(', '{':
		return 8
	}
	return 1
}

func nextCompleteType(sig string) (string, string) {
	if len(sig) == 0 {
		return "", ""
	}
	switch sig[0] {
	case 'a':
		elem, rest := nextCompleteType(sig[1:])
		return "a" + elem, rest
	case '(', '{':
		open, closeCh := sig[0], byte(')')
		if open == '{' {
			closeCh = '}'
		}
		depth := 0
		for i := 0; i < len(sig); i++ {
			if sig[i] == open {
				depth++
			} else if sig[i] == closeCh {
				depth--
				if depth == 0 {
					return sig[:i+1], sig[i+1:]
				}
			}
		}
		return sig, ""
	default:
		return sig[:1], sig[1:]
	}
}

func marshalDBusMessage(msgType byte, serial uint32, dest, path, iface, member, sig string, body []byte, replySerial uint32) []byte {
	out := &dbusWriter{}
	out.writeByte('l') // little endian
	out.writeByte(msgType)
	out.writeByte(0) // flags
	out.writeByte(1) // protocol version
	out.writeUint32(uint32(len(body)))
	out.writeUint32(serial)

	// Header fields array a(yv): length sits at offset 12..16, so offset 16 is already 8-byte aligned.
	lenPos := out.buf.Len()
	out.writeUint32(0) // placeholder for array byte length
	start := out.buf.Len()

	writeField := func(code byte, vsig string, fn func()) {
		out.align(8)
		out.writeByte(code)
		out.writeSignature(vsig)
		fn()
	}
	if path != "" {
		writeField(dbusHdrPath, "o", func() { out.writeObjectPath(path) })
	}
	if iface != "" {
		writeField(dbusHdrInterface, "s", func() { out.writeString(iface) })
	}
	if member != "" {
		writeField(dbusHdrMember, "s", func() { out.writeString(member) })
	}
	if replySerial != 0 {
		writeField(dbusHdrReplySerial, "u", func() { out.writeUint32(replySerial) })
	}
	if dest != "" {
		writeField(dbusHdrDestination, "s", func() { out.writeString(dest) })
	}
	if sig != "" {
		writeField(dbusHdrSignature, "g", func() { out.writeSignature(sig) })
	}
	end := out.buf.Len()
	raw := out.bytes()
	binary.LittleEndian.PutUint32(raw[lenPos:lenPos+4], uint32(end-start))

	out.align(8)
	out.buf.Write(body)
	return out.bytes()
}

func readDBusMessage(br *bufio.Reader) (*dbusMessage, error) {
	var fixed [16]byte
	if _, err := io.ReadFull(br, fixed[:]); err != nil {
		return nil, err
	}
	var bo binary.ByteOrder = binary.LittleEndian
	if fixed[0] == 'B' {
		bo = binary.BigEndian
	} else if fixed[0] != 'l' {
		return nil, fmt.Errorf("非法 D-Bus 字节序标记：0x%x", fixed[0])
	}
	bodyLen := bo.Uint32(fixed[4:8])
	serial := bo.Uint32(fixed[8:12])
	fieldsLen := bo.Uint32(fixed[12:16])
	if bodyLen > maxDBusBodyBytes || fieldsLen > maxDBusHeaderBytes {
		return nil, fmt.Errorf("D-Bus 消息超出大小限制（header=%d body=%d）", fieldsLen, bodyLen)
	}

	// Header ends padded to 8-byte boundary from start of message (16 + fieldsLen).
	paddedFields := ((16 + fieldsLen + 7) &^ 7) - 16
	headerRest := make([]byte, paddedFields)
	if _, err := io.ReadFull(br, headerRest); err != nil {
		return nil, err
	}
	body := make([]byte, bodyLen)
	if _, err := io.ReadFull(br, body); err != nil {
		return nil, err
	}

	msg := &dbusMessage{
		bo:      bo,
		msgType: fixed[1],
		flags:   fixed[2],
		serial:  serial,
		body:    body,
	}

	r := newDBusReaderWithOrder(headerRest[:fieldsLen], bo)
	for r.pos < len(r.data) {
		if err := r.align(8); err != nil {
			return nil, err
		}
		if r.pos >= len(r.data) {
			break
		}
		code, err := r.readByte()
		if err != nil {
			return nil, err
		}
		vsig, err := r.readSignature()
		if err != nil {
			return nil, err
		}
		switch code {
		case dbusHdrPath:
			if msg.path, err = r.readString(); err != nil {
				return nil, err
			}
		case dbusHdrInterface:
			if msg.iface, err = r.readString(); err != nil {
				return nil, err
			}
		case dbusHdrMember:
			if msg.member, err = r.readString(); err != nil {
				return nil, err
			}
		case dbusHdrErrorName:
			if msg.errorName, err = r.readString(); err != nil {
				return nil, err
			}
		case dbusHdrReplySerial:
			if msg.replySerial, err = r.readUint32(); err != nil {
				return nil, err
			}
		case dbusHdrSender:
			if msg.sender, err = r.readString(); err != nil {
				return nil, err
			}
		case dbusHdrSignature:
			if msg.signature, err = r.readSignature(); err != nil {
				return nil, err
			}
		default:
			if err := r.skipValue(vsig); err != nil {
				return nil, err
			}
		}
	}
	return msg, nil
}
