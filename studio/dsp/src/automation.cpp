#include "automation.h"

#include "dmath.h"

namespace mixer {
namespace {

inline double clamp(double value, double low, double high) {
  return value < low ? low : (value > high ? high : value);
}

// e^x for an exponent kept where dmath::exp is exact: a lane may move a value any distance, and
// past e^±700 the value is far out of every range anyway, which then holds it at its end
inline double bounded_exp(double x) { return dmath::exp(clamp(x, -700, 700)); }

// The first whole frame a point at `frame` applies from
inline int64_t first_frame(double frame) { return static_cast<int64_t>(-dmath::floor(-frame)); }

// The index of the first point after `frame`
int32_t first_after(const Lane &lane, double frame) {
  int32_t low = 0, high = lane.count;
  while (low < high) {
    int32_t middle = (low + high) >> 1;
    if (lane.points[2 * middle] <= frame) low = middle + 1;
    else high = middle;
  }
  return low;
}

// The cell of a voice's frame: frame + origin is the frame of its audio, never below 0
inline int64_t cell_of(int64_t frame, int64_t origin) { return (frame + origin) / GRID; }

// A node of the grid: the voice's frame it stands on
inline double node_frame(int64_t node, int64_t origin) {
  return static_cast<double>(node * GRID - origin);
}

// Straight from node to node: the share of the way through a cell, exact (GRID is a power of two)
inline double through(int64_t frame, int64_t origin, int64_t cell) {
  return static_cast<double>(frame + origin - cell * GRID) / GRID;
}

// Values at the nodes, linear between them. A node's value is computed once for the two cells
// that share it, and only when its offset is new.
template <class Node>
void fill_moving(const Lane &lane, int64_t rel, int64_t origin, int first, int end, double *out,
                 Node node) {
  bool have = false;
  int64_t cell = 0;
  double a = 0, b = 0;
  double last_offset = 0, last_value = 0;
  bool known = false;
  auto value_at = [&](int64_t n) {
    double offset = offset_at(lane, node_frame(n, origin));
    if (!known || offset != last_offset) {
      last_offset = offset;
      last_value = node(offset);
      known = true;
    }
    return last_value;
  };
  for (int i = first; i < end; i++) {
    int64_t frame = rel + i;
    int64_t c = cell_of(frame, origin);
    if (!have || c != cell) {
      a = have && c == cell + 1 ? b : value_at(c);
      b = value_at(c + 1);
      cell = c;
      have = true;
    }
    out[i] = a + (b - a) * through(frame, origin, c);
  }
}

inline double factor_of(double offset) { return bounded_exp(offset / 20 * dmath::LN10); }
inline double same(double offset) { return offset; }

}  // namespace

void read_lanes(Lanes &lanes, const double *data, int32_t count) {
  for (Lane &lane : lanes.lane) lane = Lane{};
  lanes.any = false;
  if (!data) return;
  for (int32_t k = 0; k < count; k++) {
    int32_t param = static_cast<int32_t>(data[0]);
    int32_t points = static_cast<int32_t>(data[1]);
    if (param >= 0 && param < AUTO_PARAMS && points > 0) {
      lanes.lane[param] = Lane{points, data[2], data[3], data + 4};
      lanes.any = true;
    }
    data += 4 + 2 * (points > 0 ? points : 0);
  }
}

double offset_at(const Lane &lane, double frame) {
  const double *p = lane.points;
  int32_t last = lane.count - 1;
  if (frame < p[0]) return p[1];
  if (frame >= p[2 * last]) return p[2 * last + 1];
  int32_t low = 0, high = last;
  while (high - low > 1) {
    int32_t middle = (low + high) >> 1;
    if (p[2 * middle] <= frame) low = middle;
    else high = middle;
  }
  double t0 = p[2 * low], v0 = p[2 * low + 1], t1 = p[2 * high], v1 = p[2 * high + 1];
  return v0 + (v1 - v0) * (frame - t0) / (t1 - t0);
}

double value_of(const Lane &lane, int32_t param, double base, double offset) {
  double value = param == AUTO_GAIN                ? base * factor_of(offset)
                 : param == AUTO_DEESSER_FREQUENCY ? base * bounded_exp(offset * dmath::LN2)
                                                   : base + offset;
  return clamp(value, lane.min, lane.max);
}

double step_at(const Lane &lane, int64_t frame) {
  int32_t after = first_after(lane, static_cast<double>(frame));
  return lane.points[2 * (after > 0 ? after - 1 : 0) + 1];
}

int64_t frames_on(const Lane &lane, int64_t a, int64_t b) {
  if (b <= a) return 0;
  int32_t k = first_after(lane, static_cast<double>(a));
  double value = lane.points[2 * (k > 0 ? k - 1 : 0) + 1];
  int64_t on = 0, from = a;
  for (; k < lane.count; k++) {
    int64_t at = first_frame(lane.points[2 * k]);
    if (at >= b) break;
    if (value != 0) on += at - from;
    from = at;
    value = lane.points[2 * k + 1];
  }
  if (value != 0) on += b - from;
  return on;
}

void gain_factors(const Lane &lane, int64_t rel, int64_t origin, int first, int end, double *out) {
  fill_moving(lane, rel, origin, first, end, out, factor_of);
}

void moving_offsets(const Lane &lane, int64_t rel, int64_t origin, int first, int end,
                    double *out) {
  fill_moving(lane, rel, origin, first, end, out, same);
}

void switch_wets(const Lane &lane, int64_t rel, int first, int end, int32_t window, double *out) {
  if (first >= end) return;
  int64_t from = rel + first, to = rel + end;
  // No step within reach of these frames: the switch holds
  int32_t k = first_after(lane, static_cast<double>(from - window));
  if (k >= lane.count || first_frame(lane.points[2 * k]) >= to) {
    double held = step_at(lane, from) != 0 ? 1 : 0;
    for (int i = first; i < end; i++) out[i] = held;
    return;
  }
  // Whole frames counted: the same share whatever frame the count starts from
  int64_t on = frames_on(lane, from - window + 1, from + 1);
  out[first] = static_cast<double>(on) / window;
  for (int i = first + 1; i < end; i++) {
    int64_t frame = rel + i;
    on += (step_at(lane, frame) != 0 ? 1 : 0) - (step_at(lane, frame - window) != 0 ? 1 : 0);
    out[i] = static_cast<double>(on) / window;
  }
}

double gain_factor_at(const Lane &lane, int64_t frame, int64_t origin) {
  double out;
  gain_factors(lane, frame, origin, 0, 1, &out);
  return out;
}

double moving_offset_at(const Lane &lane, int64_t frame, int64_t origin) {
  double out;
  moving_offsets(lane, frame, origin, 0, 1, &out);
  return out;
}

double switch_wet_at(const Lane &lane, int64_t frame, int32_t window) {
  return static_cast<double>(frames_on(lane, frame - window + 1, frame + 1)) / window;
}

int32_t cell_left(int64_t frame, int64_t origin) {
  return static_cast<int32_t>(GRID - (frame + origin) % GRID);
}

double held_at(const Lane &lane, int32_t param, double base, int64_t frame, int64_t origin) {
  return value_of(lane, param, base, offset_at(lane, node_frame(cell_of(frame, origin), origin)));
}

}  // namespace mixer
