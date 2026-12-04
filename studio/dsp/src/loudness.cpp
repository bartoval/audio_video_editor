#include "loudness.h"

#include "dmath.h"

namespace mixer {
namespace {

typedef meter_v2d v2d;

inline v2d splat(double value) { return v2d{value, value}; }

// A frame's larger channel, in absolute value
inline double larger(v2d frame) {
  double left = dmath::fabs(frame[0]), right = dmath::fabs(frame[1]);
  return left > right ? left : right;
}

// K-weighting at 48 kHz (ITU-R BS.1770-5, Annex 1, Tables 1 and 2), normalised (a0 = 1)
constexpr double PRE_B0 = 1.53512485958697;
constexpr double PRE_B1 = -2.69169618940638;
constexpr double PRE_B2 = 1.19839281085285;
constexpr double PRE_A1 = -1.69065929318241;
constexpr double PRE_A2 = 0.73248077421585;
constexpr double RLB_B0 = 1.0;
constexpr double RLB_B1 = -2.0;
constexpr double RLB_B2 = 1.0;
constexpr double RLB_A1 = -1.99004745483398;
constexpr double RLB_A2 = 0.99007225036621;

// True peak (Annex 2): 4x over-sampling through the order-48 FIR, by phase; the attenuation of
// 12.04 dB the standard describes is for integer arithmetic, and not needed in double
constexpr double PHASES[4][12] = {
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

// The most a phase can give for inputs no larger than 1: the sum of its coefficients' magnitudes
double peak_gain = 0;

// Loudness of a bin's lower edge, -70 LUFS + 0.01 LU a bin, as energy; and of its middle
double edges[Meter::BINS + 1];
double middles[Meter::BINS];

inline double energy_of(double lufs) { return dmath::pow10((lufs + 0.691) / 10); }

// The bin of an energy at or above the lowest edge; the last one for anything louder
int bin_of(double energy) {
  int low = 0, high = Meter::BINS;
  while (high - low > 1) {
    int middle = (low + high) / 2;
    if (energy >= edges[middle]) low = middle;
    else high = middle;
  }
  return low;
}

// The first bin whose middle is above a threshold (or at it, when `at` is true); BINS if none
int first_above(double threshold, bool at) {
  int low = 0, high = Meter::BINS;
  while (low < high) {
    int middle = (low + high) / 2;
    if (middles[middle] > threshold || (at && middles[middle] == threshold)) high = middle;
    else low = middle + 1;
  }
  return low;
}

// MATLAB's round, as Tech 3342's reference computes its percentiles' ranks
inline int64_t round_half_up(double x) { return static_cast<int64_t>(dmath::floor(x + 0.5)); }

constexpr double MOMENTARY_FRAMES = Meter::MOMENTARY_BLOCKS * Meter::BLOCK_FRAMES;
constexpr double SHORT_TERM_FRAMES = Meter::SHORT_TERM_BLOCKS * Meter::BLOCK_FRAMES;
constexpr double GATE_FRAMES = Meter::GATE_STEPS * Meter::STEP_FRAMES;
constexpr double RANGE_FRAMES = Meter::RANGE_STEPS * Meter::STEP_FRAMES;

// The K-weighting's state, held in locals while a block goes through: the input might be in the
// meter, as far as the compiler knows, and it would store the state at every frame
struct Filter {
  v2d in1, in2, pre1, pre2, out1, out2;
};

// Frames `from` to `to` through the K-weighting, in direct form I: each output waits only for a
// product and a subtraction after the previous one. Their energy is added to `energy`, by
// channel, and their largest samples kept in `left` and `right`.
inline void weigh(const v2d *input, int from, int to, Filter &f, v2d &energy, double &left,
                  double &right) {
  for (int i = from; i < to; i++) {
    v2d x = input[i];
    v2d y = splat(PRE_B0) * x + splat(PRE_B1) * f.in1 + splat(PRE_B2) * f.in2 -
            splat(PRE_A2) * f.pre2 - splat(PRE_A1) * f.pre1;
    v2d z = splat(RLB_B0) * y + splat(RLB_B1) * f.pre1 + splat(RLB_B2) * f.pre2 -
            splat(RLB_A2) * f.out2 - splat(RLB_A1) * f.out1;
    f.in2 = f.in1;
    f.in1 = x;
    f.pre2 = f.pre1;
    f.pre1 = y;
    f.out2 = f.out1;
    f.out1 = z;
    energy += z * z;
    double l = dmath::fabs(x[0]), r = dmath::fabs(x[1]);
    if (l > left) left = l;
    if (r > right) right = r;
  }
}

}  // namespace

void init_loudness() {
  for (int i = 0; i <= Meter::BINS; i++) edges[i] = energy_of(-70 + i * 0.01);
  for (int i = 0; i < Meter::BINS; i++) middles[i] = energy_of(-70 + (i + 0.5) * 0.01);
  peak_gain = 0;
  for (const auto &phase : PHASES) {
    double sum = 0;
    for (double h : phase) sum += dmath::fabs(h);
    if (sum > peak_gain) peak_gain = sum;
  }
}

void Meter::Histogram::clear() {
  // Only the bins used since it was last cleared hold anything
  for (int i = low; i <= high && i < BINS; i++) bins[i] = 0, energy[i] = 0;
  for (int g = 0; g < GROUPS; g++) group_bins[g] = 0, group_energy[g] = 0;
  count = 0;
  sum = 0;
  low = BINS;
  high = -1;
}

void Meter::Histogram::add(double value) {
  int bin = bin_of(value);
  bins[bin]++;
  energy[bin] += value;
  group_bins[bin / GROUP_BINS]++;
  group_energy[bin / GROUP_BINS] += value;
  count++;
  sum += value;
  if (bin < low) low = bin;
  if (bin > high) high = bin;
}

// Bin by bin up to a group's start, then a group at a time
void Meter::Histogram::from(int first, int64_t &above, double &above_sum) const {
  above = 0;
  above_sum = 0;
  for (int i = first; i < BINS;) {
    if (i % GROUP_BINS == 0) {
      above += group_bins[i / GROUP_BINS];
      above_sum += group_energy[i / GROUP_BINS];
      i += GROUP_BINS;
    } else {
      above += bins[i];
      above_sum += energy[i];
      i++;
    }
  }
}

// Bin by bin, but a whole group at a time where it starts and holds fewer than the rank needs
int Meter::Histogram::at_rank(int first, int64_t rank) const {
  int64_t seen = 0;
  for (int i = first; i < BINS;) {
    if (i % GROUP_BINS == 0 && seen + group_bins[i / GROUP_BINS] < rank) {
      seen += group_bins[i / GROUP_BINS];
      i += GROUP_BINS;
      continue;
    }
    seen += bins[i];
    if (seen >= rank) return i;
    i++;
  }
  return BINS - 1;
}

void Meter::reset() {
  x1 = x2 = y1 = y2 = z1 = z2 = splat(0);
  for (double &block : blocks) block = 0;
  block_count = 0;
  momentary_sum = short_term_sum = 0;
  step_sum = 0;
  step_frames = 0;
  for (double &value : steps) value = 0;
  step_count = 0;
  gates.clear();
  ranges.clear();
  frames = 0;
  ended = false;
  momentary = short_term = integrated = momentary_max = short_term_max = 0;
  range_low = range_high = 0;
  true_peak = sample_peak = 0;
  for (v2d &frame : history) frame = splat(0);
}

void Meter::add(const v2d *input, int count) {
  if (ended || count <= 0) return;
  // The frames before the step under way closes, then the rest, each in one pass
  int remaining = STEP_FRAMES - step_frames;
  bool closes = remaining <= count;
  int split = closes ? remaining : count;
  Filter filter = {x1, x2, y1, y2, z1, z2};
  v2d head = splat(0), tail = splat(0);
  double left = 0, right = 0;
  weigh(input, 0, split, filter, head, left, right);
  weigh(input, split, count, filter, tail, left, right);
  x1 = filter.in1;
  x2 = filter.in2;
  y1 = filter.pre1;
  y2 = filter.pre2;
  z1 = filter.out1;
  z2 = filter.out2;

  double before = head[0] + head[1], after = tail[0] + tail[1];
  double block_sum = before + after;
  frames += count;
  step_sum += before;
  if (closes) {
    step();
    step_sum = after;
    step_frames = count - split;
  } else {
    step_frames += count;
  }
  peaks(input, count, left > right ? left : right);
  if (count < BLOCK_FRAMES) {
    ended = true;
    return;
  }
  // The windows slide a block; every 3 s their sums are added up again, so that rounding never
  // builds up (nor leaves a trace of a loud passage in a silence)
  int at = block_count % SHORT_TERM_BLOCKS;
  int leaving = (block_count + SHORT_TERM_BLOCKS - MOMENTARY_BLOCKS) % SHORT_TERM_BLOCKS;
  momentary_sum += block_sum - (block_count >= MOMENTARY_BLOCKS ? blocks[leaving] : 0);
  short_term_sum += block_sum - blocks[at];
  blocks[at] = block_sum;
  block_count++;
  if (at == SHORT_TERM_BLOCKS - 1) {
    momentary_sum = short_term_sum = 0;
    for (int i = 0; i < SHORT_TERM_BLOCKS; i++) short_term_sum += blocks[i];
    for (int i = 0; i < MOMENTARY_BLOCKS; i++)
      momentary_sum += blocks[(block_count - 1 - i) % SHORT_TERM_BLOCKS];
  }

  momentary = momentary_sum > 0 ? momentary_sum / MOMENTARY_FRAMES : 0;
  short_term = short_term_sum > 0 ? short_term_sum / SHORT_TERM_FRAMES : 0;
  if (momentary > momentary_max) momentary_max = momentary;
  if (short_term > short_term_max) short_term_max = short_term;
}

// A 100 ms step closes: a gating block of the last 400 ms, a short-term value of the last 3 s
void Meter::step() {
  steps[step_count % RANGE_STEPS] = step_sum;
  step_count++;

  if (step_count >= GATE_STEPS) {
    double sum = 0;
    for (int i = 1; i <= GATE_STEPS; i++) sum += steps[(step_count - i) % RANGE_STEPS];
    double z = sum / GATE_FRAMES;
    if (z > edges[0]) gates.add(z);
  }
  if (step_count >= RANGE_STEPS) {
    double sum = 0;
    for (double value : steps) sum += value;
    double z = sum / RANGE_FRAMES;
    if (z >= edges[0]) ranges.add(z);
  }
  gate();
}

// Integrated loudness and loudness range from the histograms. A bin's values count as above a
// relative threshold when its middle is: a value at most 0.005 LU from the threshold may fall on
// either side.
void Meter::gate() {
  int64_t count;
  double sum;
  if (gates.count > 0) {
    gates.from(first_above(gates.sum / static_cast<double>(gates.count) * 0.1, false), count,
               sum);  // -10 LU
    integrated = count > 0 ? sum / static_cast<double>(count) : 0;
  }

  if (ranges.count == 0) return;
  int first = first_above(ranges.sum / static_cast<double>(ranges.count) * 0.01, true);  // -20 LU
  ranges.from(first, count, sum);
  if (count == 0) return;
  // Ranks of the 10th and 95th percentiles, from 1, as Tech 3342's reference sorts them
  double last = static_cast<double>(count - 1);
  range_low = middles[ranges.at_rank(first, round_half_up(last * 0.10 + 1))];
  range_high = middles[ranges.at_rank(first, round_half_up(last * 0.95 + 1))];
}

// The block's sample peak, and its true peak where it may rise above the highest so far: no
// phase gives more than the largest input it reads times its gain (peak_gain, the largest)
void Meter::peaks(const v2d *input, int count, double highest) {
  if (highest > sample_peak) sample_peak = highest;
  if (highest > true_peak) true_peak = highest;
  double near = highest;
  for (const v2d &frame : history)
    if (larger(frame) > near) near = larger(frame);
  if (near * peak_gain > true_peak) filter_peaks(input, count);
  // After a block cut short nothing more is added: the history is only for whole blocks
  if (count == BLOCK_FRAMES)
    for (int i = 0; i < 11; i++) history[i] = input[BLOCK_FRAMES - 11 + i];
}

// The 4x over-sampled block's first `count` frames, at those whose 12 inputs can give more than
// the true peak
void Meter::filter_peaks(const v2d *input, int count) {
  constexpr int INPUTS = 11 + BLOCK_FRAMES;
  v2d line[INPUTS];
  for (int i = 0; i < 11; i++) line[i] = history[i];
  for (int i = 0; i < BLOCK_FRAMES; i++) line[11 + i] = input[i];
  // The inputs above the true peak over the gain, as bits; frame n reads inputs n to n + 11
  double floor = true_peak / peak_gain;
  uint64_t above[3];
  for (int word = 0; word < 3; word++) {
    uint64_t bits = 0;
    for (int bit = 0; bit < 64 && word * 64 + bit < INPUTS; bit++)
      bits |= static_cast<uint64_t>(larger(line[word * 64 + bit]) > floor) << bit;
    above[word] = bits;
  }
  uint64_t frames_to_filter[2] = {above[0], above[1]};
  for (int shift = 1; shift < 12; shift++) {
    frames_to_filter[0] |= above[0] >> shift | above[1] << (64 - shift);
    frames_to_filter[1] |= above[1] >> shift | above[2] << (64 - shift);
  }
  // Only the frames counted: those before them read no input past them
  if (count < 64) {
    frames_to_filter[0] &= (uint64_t{1} << count) - 1;
    frames_to_filter[1] = 0;
  } else if (count < BLOCK_FRAMES) {
    frames_to_filter[1] &= (uint64_t{1} << (count - 64)) - 1;
  }

  double peak = true_peak;
  for (int word = 0; word < 2; word++) {
    for (uint64_t bits = frames_to_filter[word]; bits; bits &= bits - 1) {
      const v2d *last = line + 11 + word * 64 + __builtin_ctzll(bits);
      // The four phases side by side: four sums under way at once
      v2d sums[4] = {splat(0), splat(0), splat(0), splat(0)};
      for (int k = 0; k < 12; k++) {
        v2d x = last[-k];
        for (int p = 0; p < 4; p++) sums[p] += splat(PHASES[p][k]) * x;
      }
      for (const v2d &sum : sums)
        if (larger(sum) > peak) peak = larger(sum);
    }
  }
  true_peak = peak;
}

void Meter::publish(MeterReading &out) const {
  int32_t sequence = out.sequence;
  __atomic_store_n(&out.sequence, sequence + 1, __ATOMIC_SEQ_CST);
  out.frames = frames;
  out.momentary = momentary;
  out.short_term = short_term;
  out.integrated = integrated;
  out.momentary_max = momentary_max;
  out.short_term_max = short_term_max;
  out.range_low = range_low;
  out.range_high = range_high;
  out.true_peak = true_peak;
  out.sample_peak = sample_peak;
  __atomic_store_n(&out.sequence, sequence + 2, __ATOMIC_SEQ_CST);
}

}  // namespace mixer
