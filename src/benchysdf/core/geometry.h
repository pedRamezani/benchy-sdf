// Vectors, boxes, triangles and the closest point on a triangle; solid angles for the winding number.
#pragma once
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <limits>
#include <unordered_map>
#include <vector>

namespace {
struct V3 { double x, y, z; };
inline V3 operator+(V3 a, V3 b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
inline V3 operator-(V3 a, V3 b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
inline V3 operator*(V3 a, double s) { return {a.x * s, a.y * s, a.z * s}; }
inline double dot(V3 a, V3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
inline V3 cross(V3 a, V3 b) { return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; }
inline double len(V3 a) { return std::sqrt(dot(a, a)); }
inline V3 unit(V3 a) { double l = len(a); return l > 0 ? a * (1 / l) : V3{0, 0, 0}; }
inline double comp(const V3& a, int i) { return (&a.x)[i]; }

constexpr double INF = std::numeric_limits<double>::infinity();
struct Box {
  V3 lo{INF, INF, INF}, hi{-INF, -INF, -INF};
  void add(V3 p) {
    lo = {std::min(lo.x, p.x), std::min(lo.y, p.y), std::min(lo.z, p.z)};
    hi = {std::max(hi.x, p.x), std::max(hi.y, p.y), std::max(hi.z, p.z)};
  }
  void add(const Box& b) { add(b.lo); add(b.hi); }
  double area() const { V3 d = hi - lo; return d.x < 0 ? 0 : d.x * d.y + d.y * d.z + d.z * d.x; }
};

struct Tri { V3 a, b, c; };
// Region of the triangle holding the closest point: 0 face, 1-3 vertex a/b/c, 4-6 edge ab/bc/ca.
inline V3 closest(const Tri& t, V3 p, int& region) {  // Ericson, Real-Time Collision Detection 5.1.5
  V3 ab = t.b - t.a, ac = t.c - t.a, ap = p - t.a;
  double d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) { region = 1; return t.a; }
  V3 bp = p - t.b; double d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) { region = 2; return t.b; }
  double vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { region = 4; return t.a + ab * (d1 / (d1 - d3)); }
  V3 cp = p - t.c; double d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) { region = 3; return t.c; }
  double vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { region = 6; return t.a + ac * (d2 / (d2 - d6)); }
  double va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    region = 5; return t.b + (t.c - t.b) * ((d4 - d3) / ((d4 - d3) + (d5 - d6)));
  }
  double s = 1 / (va + vb + vc);
  region = 0; return t.a + ab * (vb * s) + ac * (vc * s);
}

struct Node {                 // child < 0 encodes a leaf: ~child = first triangle, count = size
  double lo[3][4], hi[3][4];
  int32_t child[4], count[4]; // count 0 and child 0 = unused slot (root is never a child)
};

struct Far { V3 n, c; double r2; };  // area vector, centroid, and squared radius beyond which a dipole will do
// Adds up angles given as (x, y) with one atan2 in the end: multiplies them as complex numbers and counts full turns.
struct Turn {
  double x = 1, y = 0; int full = 0;
  void add(double u, double v) {
    double a = x * u - y * v, b = x * v + y * u;
    if (y >= 0 && v >= 0 && b < 0) full++; else if (y < 0 && v < 0 && b >= 0) full--;
    double l = std::abs(a) + std::abs(b); if (l > 0) { x = a / l; y = b / l; }
  }
  double sum() const { return std::atan2(y, x) + 2 * M_PI * full; }
};
// Solid angle of a triangle / 2 (van Oosterom & Strackee 1983).
inline void solid(const Tri& t, V3 q, Turn& sum) {
  V3 a = t.a - q, b = t.b - q, c = t.c - q; double la = len(a), lb = len(b), lc = len(c);
  sum.add(la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb, dot(a, cross(b, c)));
}
}  // namespace
