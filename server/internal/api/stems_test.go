package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/bartoval/steammeros/stems"
)

// fakeEngine splits the input into four stems scaled by 1/4, 2/4, 3/4 and 4/4, and reports
// half-way progress.
type fakeEngine struct{ err error }

func (fakeEngine) Close() error { return nil }

func (f fakeEngine) Separate(_ context.Context, audio [][]float32, _ int, progress func(float64)) ([]stems.Stem, error) {
	if progress != nil {
		progress(0.5)
	}
	if f.err != nil {
		return nil, f.err
	}
	var out []stems.Stem
	for index, name := range []string{"drums", "bass", "other", "vocals"} {
		chans := make([][]float32, len(audio))
		for c := range audio {
			chans[c] = make([]float32, len(audio[c]))
			for i, v := range audio[c] {
				chans[c][i] = v * float32(index+1) / 4
			}
		}
		out = append(out, stems.Stem{Name: name, Channels: chans})
	}
	return out, nil
}

// planar encodes channels as the browser sends them: float32 little-endian, channel after channel.
func planar(channels ...[]float32) []byte {
	var buf bytes.Buffer
	for _, channel := range channels {
		binary.Write(&buf, binary.LittleEndian, channel)
	}
	return buf.Bytes()
}

type stemsReply struct {
	progress []float64
	error    string
	header   struct {
		Stems       []string
		Channels    int
		Frames      int
		SampleRate  int
		BlockFrames int
	}
	samples []float32 // the binary part, as sent
}

// postStems posts audio and reads the streamed reply.
func postStems(t *testing.T, url, query string, body []byte, origin string) (int, stemsReply) {
	t.Helper()
	req, _ := http.NewRequest("POST", url+"/api/v1/stems?"+query, bytes.NewReader(body))
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var reply stemsReply
	if res.StatusCode != http.StatusOK {
		return res.StatusCode, reply
	}
	reader := bufio.NewReader(res.Body)
	for {
		line, err := reader.ReadBytes('\n')
		if err != nil {
			t.Fatalf("reply ended before its header: %v", err)
		}
		var message map[string]json.RawMessage
		json.Unmarshal(line, &message)
		if raw, ok := message["progress"]; ok {
			var fraction float64
			json.Unmarshal(raw, &fraction)
			reply.progress = append(reply.progress, fraction)
			continue
		}
		if raw, ok := message["error"]; ok {
			json.Unmarshal(raw, &reply.error)
			return res.StatusCode, reply
		}
		json.Unmarshal(line, &reply.header)
		break
	}
	data, _ := io.ReadAll(reader)
	reply.samples = make([]float32, len(data)/4)
	for i := range reply.samples {
		reply.samples[i] = math.Float32frombits(binary.LittleEndian.Uint32(data[i*4:]))
	}
	return res.StatusCode, reply
}

func TestSeparateStems(t *testing.T) {
	srv := newTestServer(t)
	frames := stemsBlockFrames + 1000 // two blocks
	left, right := make([]float32, frames), make([]float32, frames)
	for i := range frames {
		left[i], right[i] = float32(i%100)/100, -float32(i%37)/37
	}

	status, reply := postStems(t, srv.URL, "sampleRate=48000&channels=2", planar(left, right), "http://localhost:8081")
	if status != 200 || reply.error != "" {
		t.Fatalf("status %d, error %q", status, reply.error)
	}
	if !slices.Equal(reply.progress, []float64{0.5}) {
		t.Errorf("progress %v", reply.progress)
	}
	h := reply.header
	if !slices.Equal(h.Stems, []string{"drums", "bass", "other", "vocals"}) || h.Channels != 2 || h.Frames != frames || h.SampleRate != 48000 || h.BlockFrames != stemsBlockFrames {
		t.Fatalf("header %+v", h)
	}
	if len(reply.samples) != 4*2*frames {
		t.Fatalf("%d samples, want %d", len(reply.samples), 4*2*frames)
	}
	// Blocks of frames, each [stem][channel][frame]
	at := 0
	for start := 0; start < frames; start += stemsBlockFrames {
		end := min(start+stemsBlockFrames, frames)
		for stem := range 4 {
			for _, channel := range [][]float32{left, right} {
				for i := start; i < end; i++ {
					if want := channel[i] * float32(stem+1) / 4; reply.samples[at] != want {
						t.Fatalf("stem %d frame %d: %v, want %v", stem, i, reply.samples[at], want)
					}
					at++
				}
			}
		}
	}
}

func TestSeparateStemsMono(t *testing.T) {
	srv := newTestServer(t)
	status, reply := postStems(t, srv.URL, "sampleRate=22050&channels=1", planar([]float32{0.4, 0.8}), "")
	if status != 200 || reply.header.Channels != 1 || reply.header.Frames != 2 || len(reply.samples) != 8 {
		t.Fatalf("status %d, header %+v, %d samples", status, reply.header, len(reply.samples))
	}
}

func TestSeparateStemsReportsAFailure(t *testing.T) {
	srv := newTestServerWith(t, fakeEngine{err: errors.New("out of memory")})
	status, reply := postStems(t, srv.URL, "sampleRate=44100&channels=1", planar([]float32{0.1}), "")
	if status != 200 || reply.error != "out of memory" {
		t.Errorf("status %d, error %q", status, reply.error)
	}
}

func TestSeparateStemsRejects(t *testing.T) {
	srv := newTestServer(t)
	cases := []struct {
		name, query, origin string
		body                []byte
		status              int
	}{
		{"no rate", "channels=2", "", planar([]float32{0}, []float32{0}), 400},
		{"rate too low", "sampleRate=4000&channels=1", "", planar([]float32{0}), 400},
		{"three channels", "sampleRate=44100&channels=3", "", planar([]float32{0}, []float32{0}, []float32{0}), 400},
		{"uneven channels", "sampleRate=44100&channels=2", "", planar([]float32{0, 1, 2}), 400},
		{"empty", "sampleRate=44100&channels=1", "", nil, 400},
		{"another website", "sampleRate=44100&channels=1", "https://example.com", planar([]float32{0}), 403},
	}
	for _, c := range cases {
		if status, _ := postStems(t, srv.URL, c.query, c.body, c.origin); status != c.status {
			t.Errorf("%s: status %d, want %d", c.name, status, c.status)
		}
	}
	if strings.Contains(srv.URL, "localhost") {
		t.Fatal("test server is expected on 127.0.0.1")
	}
}

func TestHealthTellsWhetherStemsWork(t *testing.T) {
	srv := newTestServer(t)
	_, body := call(t, srv, "GET", "/api/v1/health", "")
	var health struct{ Stems bool }
	json.Unmarshal([]byte(body), &health)
	if !health.Stems {
		t.Errorf("health %s", body)
	}
}
