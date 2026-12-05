// The module's own math: sin, cos, exp and log from fdlibm's kernels, written with IEEE operations
// only (+ - * /, sqrt, floor), so WASM, every browser and a native build compute the same bits.
// Arguments here are small (filter angles up to pi, fade and pan angles up to pi/2, exponents of
// a few units): a two-part Cody-Waite reduction is exact enough for them.
#pragma once

#include <stdint.h>

namespace dmath {

constexpr double PI = 3.14159265358979311600e+00;
constexpr double HALF_PI = 1.57079632679489655800e+00;
constexpr double SQRT2 = 1.41421356237309514547e+00;
constexpr double SQRT1_2 = 7.07106781186547572737e-01;
constexpr double LN10 = 2.30258509299404590109e+00;
constexpr double LN2 = 6.93147180559945286227e-01;

inline double floor(double x) { return __builtin_floor(x); }
inline double sqrt(double x) { return __builtin_sqrt(x); }
inline double fabs(double x) { return __builtin_fabs(x); }

// sin on [-pi/4, pi/4]
inline double kernel_sin(double x) {
  constexpr double S1 = -1.66666666666666324348e-01, S2 = 8.33333333332248946124e-03,
                   S3 = -1.98412698298579493134e-04, S4 = 2.75573137070700676789e-06,
                   S5 = -2.50507602534068634195e-08, S6 = 1.58969099521155010221e-10;
  double z = x * x;
  double v = z * x;
  double r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
  return x + v * (S1 + z * r);
}

// cos on [-pi/4, pi/4]
inline double kernel_cos(double x) {
  constexpr double C1 = 4.16666666666666019037e-02, C2 = -1.38888888888741095749e-03,
                   C3 = 2.48015872894767294178e-05, C4 = -2.75573143513906633035e-07,
                   C5 = 2.08757232129817482790e-09, C6 = -1.13596475577881948265e-11;
  double z = x * x;
  double r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
  double hz = 0.5 * z;
  double w = 1.0 - hz;
  return w + (((1.0 - w) - hz) + z * r);
}

// x = k * pi/2 + r, |r| <= pi/4; good for |x| up to a few hundred
inline double reduce(double x, int &quadrant) {
  constexpr double INV_PIO2 = 6.36619772367581382433e-01;
  constexpr double PIO2_1 = 1.57079632673412561417e+00;
  constexpr double PIO2_1T = 6.07710050650619224932e-11;
  double k = floor(x * INV_PIO2 + 0.5);
  quadrant = static_cast<int>(k) & 3;
  return (x - k * PIO2_1) - k * PIO2_1T;
}

inline double sin(double x) {
  int q;
  double r = reduce(x, q);
  switch (q) {
    case 0: return kernel_sin(r);
    case 1: return kernel_cos(r);
    case 2: return -kernel_sin(r);
    default: return -kernel_cos(r);
  }
}

inline double cos(double x) {
  int q;
  double r = reduce(x, q);
  switch (q) {
    case 0: return kernel_cos(r);
    case 1: return -kernel_sin(r);
    case 2: return -kernel_cos(r);
    default: return kernel_sin(r);
  }
}

// exp for |x| below ~700
inline double exp(double x) {
  constexpr double LN2_HI = 6.93147180369123816490e-01, LN2_LO = 1.90821492927058770002e-10,
                   INV_LN2 = 1.44269504088896338700e+00;
  constexpr double P1 = 1.66666666666666019037e-01, P2 = -2.77777777770155933842e-03,
                   P3 = 6.61375632143793436117e-05, P4 = -1.65339022054652515390e-06,
                   P5 = 4.13813679705723846039e-08;
  double k = floor(x * INV_LN2 + 0.5);
  double hi = x - k * LN2_HI;
  double lo = k * LN2_LO;
  double r = hi - lo;
  double t = r * r;
  double c = r - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
  double y = 1.0 - ((lo - (r * c) / (2.0 - c)) - hi);
  uint64_t bits = static_cast<uint64_t>(static_cast<int64_t>(k) + 1023) << 52;
  return y * __builtin_bit_cast(double, bits);
}

// 10^x
inline double pow10(double x) { return exp(x * LN10); }

// Natural logarithm, fdlibm's __ieee754_log: log(1) is exactly 0; 0 gives -infinity, a negative
// number NaN
inline double log(double x) {
  constexpr double LN2_HI = 6.93147180369123816490e-01, LN2_LO = 1.90821492927058770002e-10,
                   TWO54 = 1.80143985094819840000e+16;
  constexpr double LG1 = 6.666666666666735130e-01, LG2 = 3.999999999940941908e-01,
                   LG3 = 2.857142874366239149e-01, LG4 = 2.222219843214978396e-01,
                   LG5 = 1.818357216161805012e-01, LG6 = 1.531383769920937332e-01,
                   LG7 = 1.479819860511658591e-01;
  uint64_t bits = __builtin_bit_cast(uint64_t, x);
  int32_t hx = static_cast<int32_t>(bits >> 32);
  uint32_t lx = static_cast<uint32_t>(bits);
  int32_t k = 0;
  if (hx < 0x00100000) {  // below 2^-1022
    if (((hx & 0x7fffffff) | lx) == 0) return -__builtin_inf();
    if (hx < 0) return __builtin_nan("");
    k -= 54;  // a subnormal, scaled up
    x *= TWO54;
    bits = __builtin_bit_cast(uint64_t, x);
    hx = static_cast<int32_t>(bits >> 32);
  }
  if (hx >= 0x7ff00000) return x + x;
  k += (hx >> 20) - 1023;
  hx &= 0x000fffff;
  int32_t i = (hx + 0x95f64) & 0x100000;
  // x or x/2 normalized into [sqrt(2)/2, sqrt(2))
  bits = (static_cast<uint64_t>(static_cast<uint32_t>(hx | (i ^ 0x3ff00000))) << 32) |
         (bits & 0xffffffffu);
  x = __builtin_bit_cast(double, bits);
  k += i >> 20;
  double f = x - 1.0;
  double dk = static_cast<double>(k);
  if ((0x000fffff & (2 + hx)) < 3) {  // |f| < 2^-20
    if (f == 0.0) return k == 0 ? 0.0 : dk * LN2_HI + dk * LN2_LO;
    double r = f * f * (0.5 - 0.33333333333333333 * f);
    return k == 0 ? f - r : dk * LN2_HI - ((r - dk * LN2_LO) - f);
  }
  double s = f / (2.0 + f);
  double z = s * s;
  i = hx - 0x6147a;
  double w = z * z;
  int32_t j = 0x6b851 - hx;
  double t1 = w * (LG2 + w * (LG4 + w * LG6));
  double t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
  i |= j;
  double r = t2 + t1;
  if (i > 0) {
    double hfsq = 0.5 * f * f;
    return k == 0 ? f - (hfsq - s * (hfsq + r))
                  : dk * LN2_HI - ((hfsq - (s * (hfsq + r) + dk * LN2_LO)) - f);
  }
  return k == 0 ? f - s * (f - r) : dk * LN2_HI - ((s * (f - r) - dk * LN2_LO) - f);
}

// log10 of x
inline double log10(double x) { return log(x) / LN10; }

}  // namespace dmath
