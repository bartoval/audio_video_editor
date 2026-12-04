package main

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestStemsDevice(t *testing.T) {
	for _, tc := range []struct {
		name, mode, gpu, want string
		device                int
	}{
		{"auto without NVIDIA", "auto", "", "cpu", 0},
		{"CPU", "cpu", "", "cpu", 0},
		{"explicit GPU", "cuda", "2", "cuda", 2},
		{"legacy GPU selection", "auto", "1", "cuda", 1},
		{"mixed precision", "cuda-fast", "", "cuda-fast", 0},
		{"off", "off", "1", "off", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("PATH", t.TempDir()) // No NVIDIA executable; never probe the host GPU.
			t.Setenv("STEMS_DEVICE", tc.mode)
			t.Setenv("STEMS_CUDA_DEVICE", tc.gpu)
			mode, device, err := stemsDevice(t.Context())
			if err != nil || mode != tc.want || device != tc.device {
				t.Fatalf("got %q GPU %d (%v), want %q GPU %d", mode, device, err, tc.want, tc.device)
			}
		})
	}
}

func TestStemsDisabledAndInvalidConfiguration(t *testing.T) {
	t.Setenv("STEMS_DEVICE", "off")
	open, err := stemsModel(t.Context())
	if err != nil || open != nil {
		t.Fatalf("disabled stems: engine configured=%t, error=%v", open != nil, err)
	}
	for _, tc := range []struct{ mode, gpu, want string }{
		{"invalid", "", "STEMS_DEVICE"},
		{"cuda", "-1", "STEMS_CUDA_DEVICE"},
		{"cuda", "invalid", "STEMS_CUDA_DEVICE"},
	} {
		t.Setenv("STEMS_DEVICE", tc.mode)
		t.Setenv("STEMS_CUDA_DEVICE", tc.gpu)
		if _, err := stemsOptions(t.Context()); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Fatalf("mode %q GPU %q: %v", tc.mode, tc.gpu, err)
		}
	}
}

func TestStemsPreparationCancelled(t *testing.T) {
	t.Setenv("STEMS_DEVICE", "cpu")
	t.Setenv("STEMS_CUDA_DEVICE", "")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := stemsOptions(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled startup: %v", err)
	}
}
