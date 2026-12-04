package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/bartoval/steammeros/stems"

	"github.com/bartoval/audio_video_editor/server/internal/separation"
)

// Prepare once at startup; the worker can then reopen the model without network
// access whenever a job arrives, releasing its GPU memory while idle.
func stemsModel(ctx context.Context) (separation.OpenEngine, error) {
	opts, err := stemsOptions(ctx)
	if err != nil || opts == nil {
		return nil, err
	}
	open := func() (separation.Engine, error) {
		engine, err := stems.NewEngine(*opts)
		if err != nil {
			return nil, err
		}
		return engine, nil
	}
	engine, err := open()
	if err != nil {
		return nil, fmt.Errorf("load stems model: %w", err)
	}
	engine.Close()
	slog.Info("stem separation on", "model", opts.ModelPath, "cuda", opts.CUDA)
	return open, nil
}

// stemsDevice reads STEMS_DEVICE and STEMS_CUDA_DEVICE: the mode ("off", "cpu", "cuda" or
// "cuda-fast", with auto resolved) and the GPU index.
func stemsDevice(ctx context.Context) (string, int, error) {
	mode := env("STEMS_DEVICE", "auto")
	switch mode {
	case "off", "auto", "cpu", "cuda", "cuda-fast":
	default:
		return "", 0, fmt.Errorf("STEMS_DEVICE must be auto, cpu, cuda, cuda-fast or off")
	}
	device := 0
	if value := os.Getenv("STEMS_CUDA_DEVICE"); value != "" && mode != "off" {
		n, err := strconv.Atoi(value)
		if err != nil || n < 0 {
			return "", 0, fmt.Errorf("STEMS_CUDA_DEVICE must be a non-negative GPU index")
		}
		device = n
		if mode == "auto" {
			mode = "cuda" // Preserve explicitly configured GPU selection.
		}
	}
	if mode == "auto" {
		mode = "cpu"
		if runtime.GOOS == "linux" && runtime.GOARCH == "amd64" {
			probeCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
			out, err := exec.CommandContext(probeCtx, "nvidia-smi", "--query-gpu=index", "--format=csv,noheader").Output()
			cancel()
			if err == nil && strings.TrimSpace(string(out)) != "" {
				mode = "cuda"
			}
		}
	}
	return mode, device, nil
}

// stemsOptions prepares the model and runtimes for the configured device: downloaded on the
// first start to the user cache, reused after.
func stemsOptions(ctx context.Context) (*stems.Options, error) {
	mode, device, err := stemsDevice(ctx)
	if err != nil {
		return nil, err
	}
	if mode == "off" {
		slog.Info("stem separation off")
		return nil, nil
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	slog.Info("preparing stem separation", "device", mode,
		"note", "model and runtimes download on first start to the user cache; later starts reuse it")
	opts, err := stems.Prepare(ctx, stems.PrepareOptions{CUDA: mode != "cpu", Fast: mode == "cuda-fast"})
	if err != nil {
		return nil, fmt.Errorf("prepare stems: %w", err)
	}
	opts.CUDADevice = device
	return &opts, nil
}
