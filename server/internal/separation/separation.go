// Package separation splits audio into stems (drums, bass, other, vocals) with steammeros, for the
// browser that sends the audio (ADR 013). Jobs run one at a time, in arrival order: a separation
// fills the GPU (or every CPU core) by itself. Nothing is stored: the stems go back in the
// response that brought the audio.
package separation

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/bartoval/steammeros/stems"
)

// ErrBusy is returned when too many jobs are waiting.
var ErrBusy = errors.New("too many stem separations queued")

// Engine separates audio; *stems.Engine implements it.
type Engine interface {
	Separate(ctx context.Context, audio [][]float32, sampleRate int, progress func(float64)) ([]stems.Stem, error)
	Close() error
}

// OpenEngine loads the model.
type OpenEngine func() (Engine, error)

// Service queues and runs separations.
//
// The model is loaded when a job arrives and freed once the queue is empty:
// on a GPU, ONNX Runtime keeps the memory of a run (over 6 GB for SCNet) until
// the model is closed, while loading it again takes well under a second.
type Service struct {
	open   OpenEngine
	engine Engine // nil while idle; used by the worker only
	queue  chan job
}

type job struct {
	ctx        context.Context
	audio      [][]float32
	sampleRate int
	progress   func(float64)
	done       chan result
}

type result struct {
	stems []stems.Stem
	err   error
}

// New starts the worker; it stops when ctx ends.
func New(ctx context.Context, open OpenEngine) *Service {
	s := &Service{open: open, queue: make(chan job, 8)}
	go s.work(ctx)
	return s
}

// Separate queues audio (one or two planar channels at sampleRate) and waits for its stems, at
// the same rate. Ending ctx cancels the job, waiting or running. progress, if not nil, is called
// from the worker with the fraction done.
func (s *Service) Separate(ctx context.Context, audio [][]float32, sampleRate int, progress func(float64)) ([]stems.Stem, error) {
	j := job{ctx: ctx, audio: audio, sampleRate: sampleRate, progress: progress, done: make(chan result, 1)}
	select {
	case s.queue <- j:
	default:
		return nil, ErrBusy
	}
	select {
	case r := <-j.done:
		return r.stems, r.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (s *Service) work(ctx context.Context) {
	defer s.release()
	for {
		select {
		case <-ctx.Done():
			return
		case j := <-s.queue:
			j.done <- s.run(j)
			if len(s.queue) == 0 {
				s.release()
			}
		}
	}
}

func (s *Service) run(j job) result {
	if err := j.ctx.Err(); err != nil {
		return result{err: err} // cancelled while waiting
	}
	if s.engine == nil {
		engine, err := s.open()
		if err != nil {
			return result{err: fmt.Errorf("load stems model: %w", err)}
		}
		s.engine = engine
	}
	started := time.Now()
	parts, err := s.engine.Separate(j.ctx, j.audio, j.sampleRate, j.progress)
	if err != nil {
		slog.Error("stem separation failed", "err", err)
		return result{err: err}
	}
	slog.Info("stems separated", "frames", len(j.audio[0]), "rate", j.sampleRate,
		"took", time.Since(started).Round(time.Millisecond))
	return result{stems: parts}
}

// release frees the model, and with it the memory of its last run.
func (s *Service) release() {
	if s.engine != nil {
		s.engine.Close()
		s.engine = nil
	}
}
