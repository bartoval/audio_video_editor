package api

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"strconv"

	"github.com/bartoval/steammeros/stems"
)

const (
	// Largest audio a request may carry: an hour of stereo float32 at 48 kHz is 1.4 GB
	maxStemsInput = 2 << 30
	// Frames per block of the stems in the response
	stemsBlockFrames = 1 << 16
)

// separateStems separates the audio in the request body (ADR 013): float32 little-endian,
// planar (channel after channel), with ?sampleRate= and ?channels= (1 or 2). The browser has
// decoded it already, so any format it reads works. Nothing is stored.
//
// The response streams, one JSON object per line: {"progress": 0..1} while it runs; then either
// {"error": "..."} or a header {"stems": [...], "channels", "frames", "sampleRate", "blockFrames"}
// followed by the stems as float32 little-endian, in blocks of up to blockFrames frames, each
// block holding every stem's channels in order ([stem][channel][frame]). Closing the request
// cancels the job.
func (s *server) separateStems(w http.ResponseWriter, r *http.Request) {
	if s.cfg.Stems == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"error": map[string]string{"code": "UNAVAILABLE", "message": "stem separation is not configured"},
		})
		return
	}
	sampleRate, err := strconv.Atoi(r.URL.Query().Get("sampleRate"))
	channels, err2 := strconv.Atoi(r.URL.Query().Get("channels"))
	if err != nil || err2 != nil || sampleRate < 8000 || sampleRate > 384000 || channels < 1 || channels > 2 {
		writeValidation(w, "sampleRate must be 8000 to 384000 and channels 1 or 2")
		return
	}
	audio, err := readPlanar(http.MaxBytesReader(w, r.Body, maxStemsInput), channels)
	if err != nil {
		writeValidation(w, err.Error())
		return
	}

	progress := make(chan float64, 16)
	type outcome struct {
		stems []stems.Stem
		err   error
	}
	done := make(chan outcome, 1)
	go func() {
		parts, err := s.cfg.Stems.Separate(r.Context(), audio, sampleRate, func(fraction float64) {
			select {
			case progress <- fraction:
			default: // the client is behind: skip an update rather than wait for it
			}
		})
		done <- outcome{parts, err}
	}()

	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Cache-Control", "no-store")
	out := bufio.NewWriterSize(w, 1<<20)
	flusher, _ := w.(http.Flusher)
	line := func(v any) error {
		data, _ := json.Marshal(v)
		if _, err := out.Write(append(data, '\n')); err != nil {
			return err
		}
		if err := out.Flush(); err != nil {
			return err
		}
		if flusher != nil {
			flusher.Flush()
		}
		return nil
	}

	for {
		select {
		case fraction := <-progress:
			if line(map[string]float64{"progress": fraction}) != nil {
				return // the client left; its context cancels the job
			}
		case result := <-done:
			// Progress the worker reported just before it ended still comes first
			for len(progress) > 0 {
				line(map[string]float64{"progress": <-progress})
			}
			if result.err != nil {
				if r.Context().Err() == nil {
					line(map[string]string{"error": result.err.Error()})
				}
				return
			}
			if err := writeStems(out, line, result.stems, channels, sampleRate); err != nil {
				slog.Warn("stems response interrupted", "err", err)
				return
			}
			if err := out.Flush(); err != nil {
				slog.Warn("stems response interrupted", "err", err)
			}
			return
		}
	}
}

// readPlanar reads float32 little-endian samples, channel after channel.
func readPlanar(body io.Reader, channels int) ([][]float32, error) {
	data, err := io.ReadAll(body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return nil, fmt.Errorf("audio larger than %d bytes", maxStemsInput)
		}
		return nil, err
	}
	frames := len(data) / 4 / channels
	if frames == 0 || len(data) != frames*4*channels {
		return nil, errors.New("body must be float32 samples, the same number for each channel")
	}
	audio := make([][]float32, channels)
	for c := range audio {
		audio[c] = make([]float32, frames)
		for i := range audio[c] {
			audio[c][i] = math.Float32frombits(binary.LittleEndian.Uint32(data[(c*frames+i)*4:]))
		}
	}
	return audio, nil
}

// writeStems writes the header line, then the stems in blocks of frames.
func writeStems(out *bufio.Writer, line func(any) error, parts []stems.Stem, channels, sampleRate int) error {
	names := make([]string, len(parts))
	for i, part := range parts {
		names[i] = part.Name
	}
	frames := len(parts[0].Channels[0])
	header := map[string]any{
		"stems": names, "channels": channels, "frames": frames, "sampleRate": sampleRate, "blockFrames": stemsBlockFrames,
	}
	if err := line(header); err != nil {
		return err
	}
	var sample [4]byte
	for start := 0; start < frames; start += stemsBlockFrames {
		end := min(start+stemsBlockFrames, frames)
		for _, part := range parts {
			for _, channel := range part.Channels {
				for _, value := range channel[start:end] {
					binary.LittleEndian.PutUint32(sample[:], math.Float32bits(value))
					if _, err := out.Write(sample[:]); err != nil {
						return err
					}
				}
			}
		}
	}
	return nil
}

func writeValidation(w http.ResponseWriter, message string) {
	writeJSON(w, http.StatusBadRequest, map[string]any{
		"error": map[string]string{"code": "VALIDATION_ERROR", "message": message},
	})
}
