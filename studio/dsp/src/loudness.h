// A loudness meter (ITU-R BS.1770-5, EBU Tech 3341 and 3342; ADR 024), at the project's 48 kHz:
// momentary, short-term, integrated and loudness range, true and sample peak, for one stereo
// signal. The module's own math (IEEE operations, double precision): the same bits everywhere.
// It reads energies, not loudness: the page takes their logarithm (abi.h, MeterReading).
// Real-time rules: no allocation, no locks; all its memory is in the object.
#pragma once

#include <stdint.h>

#include "abi.h"

namespace mixer {

typedef double meter_v2d __attribute__((vector_size(16)));  // left, right

// True peak (ITU-R BS.1770-5, Annex 2): 4x over-sampling through the order-48 FIR, by phase.
// Phase p of frame n reads frames n - 11 to n and gives the signal between frames n - 6 and
// n - 5. The attenuation of 12.04 dB the standard describes is for integer arithmetic, and not
// needed in double. The meter's, and the limiter's level (limiter.h).
inline constexpr double TRUE_PEAK_PHASES[4][12] = {
    {0.0017089843750, 0.0109863281250, -0.0196533203125, 0.0332031250000, -0.0594482421875,
     0.1373291015625, 0.9721679687500, -0.1022949218750, 0.0476074218750, -0.0266113281250,
     0.0148925781250, -0.0083007812500},
    {-0.0291748046875, 0.0292968750000, -0.0517578125000, 0.0891113281250, -0.1665039062500,
     0.4650878906250, 0.7797851562500, -0.2003173828125, 0.1015625000000, -0.0582275390625,
     0.0330810546875, -0.0189208984375},
    {-0.0189208984375, 0.0330810546875, -0.0582275390625, 0.1015625000000, -0.2003173828125,
     0.7797851562500, 0.4650878906250, -0.1665039062500, 0.0891113281250, -0.0517578125000,
     0.0292968750000, -0.0291748046875},
    {-0.0083007812500, 0.0148925781250, -0.0266113281250, 0.0476074218750, -0.1022949218750,
     0.9721679687500, 0.1373291015625, -0.0594482421875, 0.0332031250000, -0.0196533203125,
     0.0109863281250, 0.0017089843750}};

// Its tables: the gating histogram's bin edges, as energies. Once, before any meter runs.
void init_loudness();

class Meter {
 public:
  // Blocks of 128 frames: 400 ms and 3 s are whole numbers of them at 48 kHz
  static constexpr int BLOCK_FRAMES = 128;
  static constexpr int MOMENTARY_BLOCKS = 150;   // 400 ms
  static constexpr int SHORT_TERM_BLOCKS = 1125;  // 3 s
  // Gating blocks of 400 ms start every 100 ms (75% overlap); short-term values for the
  // loudness range every 100 ms too
  static constexpr int STEP_FRAMES = 4800;
  static constexpr int GATE_STEPS = 4;
  static constexpr int RANGE_STEPS = 30;
  // Histograms of loudness from -70 to +10 LUFS, 0.01 LU a bin, in groups of 1 LU
  static constexpr int BINS = 8000;
  static constexpr int GROUP_BINS = 100;
  static constexpr int GROUPS = BINS / GROUP_BINS;

  // Measuring from nothing
  void reset();
  // One block of the signal, left and right: its first `count` frames. A block cut short ends
  // the measure (the windows move by whole blocks): nothing is added after it until a reset.
  void add(const meter_v2d *frames, int count = BLOCK_FRAMES);
  // Its readings, under their sequence
  void publish(MeterReading &out) const;

 private:
  // Values counted by bin, with each group's totals: a threshold's or a rank's bin is found
  // among the groups first, then among one group's bins
  struct Histogram {
    int32_t bins[BINS];
    double energy[BINS];
    int32_t group_bins[GROUPS];
    double group_energy[GROUPS];
    int64_t count;
    double sum;
    int32_t low, high;  // the bins used since it was cleared

    void clear();
    void add(double value);
    // How many values from bin `first` on, and their sum
    void from(int first, int64_t &count, double &sum) const;
    // The bin of the `rank`th value from bin `first` on, counting from 1
    int at_rank(int first, int64_t rank) const;
  };

  void step();
  void gate();
  void peaks(const meter_v2d *frames, int count, double highest);
  void filter_peaks(const meter_v2d *frames, int count);

  // K-weighting, direct form I, per channel: the last two inputs, pre-filter outputs and outputs
  meter_v2d x1, x2, y1, y2, z1, z2;

  double blocks[SHORT_TERM_BLOCKS];  // each block's energy (sum of squares), the last 3 s
  int32_t block_count;               // blocks added since the reset
  double momentary_sum, short_term_sum;

  double step_sum;  // the 100 ms under way
  int32_t step_frames;
  double steps[RANGE_STEPS];
  int32_t step_count;

  Histogram gates;   // gating blocks' energies
  Histogram ranges;  // short-term energies, for the loudness range

  int64_t frames;
  bool ended;  // a block cut short was added
  double momentary, short_term, integrated, momentary_max, short_term_max;
  double range_low, range_high;
  double true_peak, sample_peak;
  meter_v2d history[11];  // the frames before the block, for the true peak's filter
};

}  // namespace mixer
