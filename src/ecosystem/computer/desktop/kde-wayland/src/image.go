// Screenshot capture via KDE Spectacle, bilinear resize, red action marks, 16x16 fingerprint, and review contact sheets.
package main

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"image/png"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const spectacleTimeout = 15 * time.Second

func captureFullscreenImage() (image.Image, error) {
	spectacle, err := exec.LookPath("spectacle")
	if err != nil {
		return nil, errors.New("找不到 spectacle 截图工具（KDE Plasma 默认自带，请安装 spectacle）")
	}
	tmp, err := os.CreateTemp("", "dsh-kde-shot-*.png")
	if err != nil {
		return nil, err
	}
	tmpPath := tmp.Name()
	tmp.Close()
	defer os.Remove(tmpPath)

	ctx, cancel := context.WithTimeout(context.Background(), spectacleTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, spectacle, "-b", "-n", "-f", "-o", tmpPath)
	out, err := cmd.CombinedOutput()
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, errors.New("spectacle 截图超时（15 秒未返回）")
		}
		msg := strings.TrimSpace(string(out))
		if msg != "" {
			return nil, fmt.Errorf("spectacle 截图失败：%s", msg)
		}
		return nil, fmt.Errorf("spectacle 截图失败：%w", err)
	}
	f, err := os.Open(tmpPath)
	if err != nil {
		return nil, fmt.Errorf("读取截图失败：%w", err)
	}
	defer f.Close()
	img, _, err := image.Decode(f)
	if err != nil {
		return nil, fmt.Errorf("解码截图失败：%w", err)
	}
	return img, nil
}

func toNRGBA(src image.Image) *image.NRGBA {
	if n, ok := src.(*image.NRGBA); ok && n.Bounds().Min == (image.Point{}) {
		return n
	}
	b := src.Bounds()
	dst := image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(dst, dst.Bounds(), src, b.Min, draw.Src)
	return dst
}

// cropImageToNRGBA crops rect (in 0-based coordinates relative to src.Bounds().Min) directly into an NRGBA image
// without allocating a full-screen NRGBA copy first.
func cropImageToNRGBA(src image.Image, rect image.Rectangle) *image.NRGBA {
	b := src.Bounds()
	shifted := rect.Add(b.Min).Intersect(b)
	if shifted.Empty() {
		return image.NewNRGBA(image.Rect(0, 0, 1, 1))
	}
	dst := image.NewNRGBA(image.Rect(0, 0, shifted.Dx(), shifted.Dy()))
	draw.Draw(dst, dst.Bounds(), src, shifted.Min, draw.Src)
	return dst
}

func cropNRGBA(src *image.NRGBA, rect image.Rectangle) *image.NRGBA {
	return cropImageToNRGBA(src, rect)
}

// resizeBilinear scales src to (dstW, dstH) using bilinear interpolation.
func resizeBilinear(src *image.NRGBA, dstW, dstH int) *image.NRGBA {
	if dstW < 1 {
		dstW = 1
	}
	if dstH < 1 {
		dstH = 1
	}
	sb := src.Bounds()
	sw, sh := sb.Dx(), sb.Dy()
	if sw == dstW && sh == dstH {
		out := image.NewNRGBA(image.Rect(0, 0, dstW, dstH))
		copy(out.Pix, src.Pix)
		return out
	}
	dst := image.NewNRGBA(image.Rect(0, 0, dstW, dstH))
	scaleX := float64(sw) / float64(dstW)
	scaleY := float64(sh) / float64(dstH)
	for y := 0; y < dstH; y++ {
		sy := (float64(y)+0.5)*scaleY - 0.5
		if sy < 0 {
			sy = 0
		}
		y0 := int(sy)
		y1 := y0 + 1
		if y0 >= sh-1 {
			y0, y1 = sh-1, sh-1
		}
		fy := sy - float64(y0)
		for x := 0; x < dstW; x++ {
			sx := (float64(x)+0.5)*scaleX - 0.5
			if sx < 0 {
				sx = 0
			}
			x0 := int(sx)
			x1 := x0 + 1
			if x0 >= sw-1 {
				x0, x1 = sw-1, sw-1
			}
			fx := sx - float64(x0)

			i00 := y0*src.Stride + x0*4
			i10 := y0*src.Stride + x1*4
			i01 := y1*src.Stride + x0*4
			i11 := y1*src.Stride + x1*4
			di := y*dst.Stride + x*4

			for c := 0; c < 4; c++ {
				v0 := float64(src.Pix[i00+c])*(1-fx) + float64(src.Pix[i10+c])*fx
				v1 := float64(src.Pix[i01+c])*(1-fx) + float64(src.Pix[i11+c])*fx
				v := v0*(1-fy) + v1*fy
				if v < 0 {
					v = 0
				} else if v > 255 {
					v = 255
				}
				dst.Pix[di+c] = uint8(v + 0.5)
			}
		}
	}
	return dst
}

// fingerprint16 computes a 16x16 grayscale hex fingerprint (512 hex chars) matching win32.ps1 semantics.
func fingerprint16(src *image.NRGBA) string {
	small := resizeBilinear(src, 16, 16)
	buf := make([]byte, 256)
	for y := 0; y < 16; y++ {
		for x := 0; x < 16; x++ {
			i := y*small.Stride + x*4
			r, g, b := float64(small.Pix[i]), float64(small.Pix[i+1]), float64(small.Pix[i+2])
			buf[y*16+x] = uint8(clampInt(roundInt(0.299*r+0.587*g+0.114*b), 0, 255))
		}
	}
	return hex.EncodeToString(buf)
}

func setPixelBlend(img *image.NRGBA, x, y int, c color.NRGBA) {
	b := img.Bounds()
	if x < b.Min.X || x >= b.Max.X || y < b.Min.Y || y >= b.Max.Y {
		return
	}
	i := (y-b.Min.Y)*img.Stride + (x-b.Min.X)*4
	a := float64(c.A) / 255.0
	inv := 1.0 - a
	img.Pix[i] = uint8(float64(c.R)*a + float64(img.Pix[i])*inv)
	img.Pix[i+1] = uint8(float64(c.G)*a + float64(img.Pix[i+1])*inv)
	img.Pix[i+2] = uint8(float64(c.B)*a + float64(img.Pix[i+2])*inv)
	img.Pix[i+3] = 255
}

func drawCircle(img *image.NRGBA, cx, cy, radius, thickness int, c color.NRGBA) {
	rOut := float64(radius) + float64(thickness)/2.0
	rIn := float64(radius) - float64(thickness)/2.0
	if rIn < 0 {
		rIn = 0
	}
	lim := int(math.Ceil(rOut)) + 1
	for dy := -lim; dy <= lim; dy++ {
		for dx := -lim; dx <= lim; dx++ {
			d := math.Hypot(float64(dx), float64(dy))
			if d >= rIn && d <= rOut {
				setPixelBlend(img, cx+dx, cy+dy, c)
			}
		}
	}
}

func drawLine(img *image.NRGBA, x0, y0, x1, y1, thickness int, c color.NRGBA) {
	dx := float64(x1 - x0)
	dy := float64(y1 - y0)
	steps := int(math.Ceil(math.Hypot(dx, dy)))
	if steps < 1 {
		steps = 1
	}
	half := thickness / 2
	for s := 0; s <= steps; s++ {
		t := float64(s) / float64(steps)
		px := roundInt(float64(x0) + dx*t)
		py := roundInt(float64(y0) + dy*t)
		for oy := -half; oy <= half; oy++ {
			for ox := -half; ox <= half; ox++ {
				setPixelBlend(img, px+ox, py+oy, c)
			}
		}
	}
}

func drawCross(img *image.NRGBA, cx, cy, arm, thickness int, c color.NRGBA) {
	drawLine(img, cx-arm, cy-arm, cx+arm, cy+arm, thickness, c)
	drawLine(img, cx-arm, cy+arm, cx+arm, cy-arm, thickness, c)
}

// drawMarks renders the red click circle or drag/swipe path onto the scaled screenshot.
func drawMarks(img *image.NRGBA, marks []float64, scaleX, scaleY float64) {
	if len(marks) < 2 {
		return
	}
	red := color.NRGBA{R: 235, G: 38, B: 38, A: 235}
	white := color.NRGBA{R: 255, G: 255, B: 255, A: 220}
	pts := make([]image.Point, 0, len(marks)/2)
	for i := 0; i+1 < len(marks); i += 2 {
		pts = append(pts, image.Pt(roundInt(marks[i]*scaleX), roundInt(marks[i+1]*scaleY)))
	}
	if len(pts) == 1 {
		drawCircle(img, pts[0].X, pts[0].Y, 15, 5, white)
		drawCircle(img, pts[0].X, pts[0].Y, 15, 3, red)
		return
	}
	for i := 1; i < len(pts); i++ {
		drawLine(img, pts[i-1].X, pts[i-1].Y, pts[i].X, pts[i].Y, 5, white)
		drawLine(img, pts[i-1].X, pts[i-1].Y, pts[i].X, pts[i].Y, 3, red)
	}
	start, end := pts[0], pts[len(pts)-1]
	drawCircle(img, start.X, start.Y, 11, 4, white)
	drawCircle(img, start.X, start.Y, 11, 2, red)
	drawCross(img, end.X, end.Y, 9, 4, white)
	drawCross(img, end.X, end.Y, 9, 2, red)
}

func saveImage(path string, img image.Image) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	ext := strings.ToLower(filepath.Ext(path))
	if ext == ".jpg" || ext == ".jpeg" {
		return jpeg.Encode(f, img, &jpeg.Options{Quality: 85})
	}
	return png.Encode(f, img)
}

// processCapture crops an optional sub-region (in logical client coords), resizes to fit `edge` with max upscale `grow`,
// computes the fingerprint, draws red marks, and writes the result to `file`.
func processCapture(
	area *image.NRGBA,
	logicalW, logicalH int,
	file string,
	edge int,
	grow float64,
	rx, ry, rw, rh int,
	marks []float64,
) (outW int, outH int, clientWidth int, printHex string, err error) {
	if logicalW < 1 {
		logicalW = area.Bounds().Dx()
	}
	if logicalH < 1 {
		logicalH = area.Bounds().Dy()
	}
	if edge < 1 {
		edge = 1280
	}
	if grow <= 0 {
		grow = 1
	}

	pxPerLogX := float64(area.Bounds().Dx()) / float64(logicalW)
	pxPerLogY := float64(area.Bounds().Dy()) / float64(logicalH)

	work := area
	workLogW, workLogH := logicalW, logicalH
	if rw > 0 && rh > 0 {
		cx0 := clampInt(roundInt(float64(rx)*pxPerLogX), 0, area.Bounds().Dx()-1)
		cy0 := clampInt(roundInt(float64(ry)*pxPerLogY), 0, area.Bounds().Dy()-1)
		cx1 := clampInt(roundInt(float64(rx+rw)*pxPerLogX), cx0+1, area.Bounds().Dx())
		cy1 := clampInt(roundInt(float64(ry+rh)*pxPerLogY), cy0+1, area.Bounds().Dy())
		work = cropNRGBA(area, image.Rect(cx0, cy0, cx1, cy1))
		workLogW, workLogH = rw, rh
	}

	printHex = fingerprint16(work)

	longEdge := math.Max(float64(work.Bounds().Dx()), float64(work.Bounds().Dy()))
	scale := float64(edge) / longEdge
	if scale > grow {
		scale = grow
	}
	outW = clampInt(roundInt(float64(work.Bounds().Dx())*scale), 1, 16384)
	outH = clampInt(roundInt(float64(work.Bounds().Dy())*scale), 1, 16384)
	scaled := resizeBilinear(work, outW, outH)

	if len(marks) >= 2 {
		drawMarks(scaled, marks, float64(outW)/float64(workLogW), float64(outH)/float64(workLogH))
	}
	if err := saveImage(file, scaled); err != nil {
		return 0, 0, 0, "", err
	}
	return outW, outH, workLogW, printHex, nil
}

// Tiny 5x7 bitmap font for contact-sheet timestamp labels (digits, s, :, ., space, -).
var glyph5x7 = map[rune][7]uint8{
	'0': {0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E},
	'1': {0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E},
	'2': {0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F},
	'3': {0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E},
	'4': {0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02},
	'5': {0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E},
	'6': {0x0E, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x0E},
	'7': {0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08},
	'8': {0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E},
	'9': {0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C},
	's': {0x00, 0x00, 0x0F, 0x10, 0x0E, 0x01, 0x1E},
	':': {0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00},
	'.': {0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C},
	'-': {0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00},
	' ': {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00},
}

func drawLabel(dst *image.NRGBA, x, y int, text string) {
	scale := 2
	w := len([]rune(text))*6*scale + 8
	h := 7*scale + 8
	bg := color.NRGBA{R: 0, G: 0, B: 0, A: 185}
	fg := color.NRGBA{R: 255, G: 255, B: 255, A: 255}
	for py := y; py < y+h; py++ {
		for px := x; px < x+w; px++ {
			setPixelBlend(dst, px, py, bg)
		}
	}
	cx := x + 4
	cy := y + 4
	for _, ch := range text {
		rows, ok := glyph5x7[ch]
		if !ok {
			cx += 6 * scale
			continue
		}
		for r := 0; r < 7; r++ {
			for c := 0; c < 5; c++ {
				if (rows[r]>>(4-c))&1 == 1 {
					for sy := 0; sy < scale; sy++ {
						for sx := 0; sx < scale; sx++ {
							setPixelBlend(dst, cx+c*scale+sx, cy+r*scale+sy, fg)
						}
					}
				}
			}
		}
		cx += 6 * scale
	}
}

func makeSheet(files []string, labels []string, outFile string, cols int, tileW int) error {
	if len(files) == 0 {
		return errors.New("没有可拼图的帧")
	}
	if cols < 1 {
		cols = 4
	}
	if cols > len(files) {
		cols = len(files)
	}
	if tileW < 64 {
		tileW = 480
	}

	tiles := make([]*image.NRGBA, 0, len(files))
	tileH := 0
	for _, path := range files {
		f, err := os.Open(path)
		if err != nil {
			return err
		}
		im, _, err := image.Decode(f)
		f.Close()
		if err != nil {
			return err
		}
		n := toNRGBA(im)
		h := clampInt(roundInt(float64(n.Bounds().Dy())*float64(tileW)/float64(maxInt(1, n.Bounds().Dx()))), 1, 4096)
		if tileH == 0 {
			tileH = h
		}
		tiles = append(tiles, resizeBilinear(n, tileW, tileH))
	}
	rows := (len(tiles) + cols - 1) / cols
	canvas := image.NewNRGBA(image.Rect(0, 0, cols*tileW, rows*tileH))
	draw.Draw(canvas, canvas.Bounds(), &image.Uniform{color.NRGBA{R: 18, G: 18, B: 18, A: 255}}, image.Point{}, draw.Src)
	for i, tile := range tiles {
		r := i / cols
		c := i % cols
		ox, oy := c*tileW, r*tileH
		draw.Draw(canvas, image.Rect(ox, oy, ox+tileW, oy+tileH), tile, image.Point{}, draw.Src)
		if i < len(labels) && labels[i] != "" {
			drawLabel(canvas, ox+6, oy+6, labels[i])
		}
	}
	return saveImage(outFile, canvas)
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
