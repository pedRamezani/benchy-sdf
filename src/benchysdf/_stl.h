// Reads an STL into a closed mesh, repairing what can be repaired. Used by Python and, compiled to
// WebAssembly, by the web app, so both see the same solid.
//
// "Closed" here means every edge is crossed equally often in both directions. That is all the winding
// number needs: surfaces may touch or overlap.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <numeric>
#include <string>
#include <vector>

namespace stl {
struct Solid {
  std::vector<double> V; std::vector<int32_t> F; std::string error;
  int64_t holes = 0, flipped = 0; double area = 0, lo[3] = {}, hi[3] = {};
};
struct Edge { uint64_t key; int32_t tri, dir; };  // dir: +1 from the lower to the higher vertex
using Edges = std::vector<Edge>;

inline uint64_t pair(uint32_t a, uint32_t b) { return uint64_t(std::min(a, b)) << 32 | std::max(a, b); }

// strtod() follows the system's decimal comma; files do not.
inline double number(const char*& s, const char* end) {
  while (s < end && (unsigned char)*s <= ' ') s++;
  bool neg = s < end && *s == '-'; if (s < end && (*s == '-' || *s == '+')) s++;
  double m = 0; int e = 0; const char* from = s;
  for (; s < end && *s >= '0' && *s <= '9'; s++) m = m * 10 + (*s - '0');
  if (s < end && *s == '.') for (s++; s < end && *s >= '0' && *s <= '9'; s++) { m = m * 10 + (*s - '0'); e--; }
  if (s == from) return NAN;
  if (s < end && (*s == 'e' || *s == 'E')) {
    s++; bool n = s < end && *s == '-'; if (s < end && (*s == '-' || *s == '+')) s++;
    int x = 0; for (; s < end && *s >= '0' && *s <= '9'; s++) x = std::min(999, x * 10 + (*s - '0'));
    e += n ? -x : x;
  }
  m = e < 0 ? m / std::pow(10., -e) : m * std::pow(10., e);
  return neg ? -m : m;
}

inline bool parse(const uint8_t* data, int64_t size, std::vector<float>& out) {
  uint32_t n = 0; if (size >= 84) std::memcpy(&n, data + 80, 4);
  const char *s = (const char*)data, *end = s + size;
  bool binary = size >= 84 && 84 + 50 * int64_t(n) <= size && (84 + 50 * int64_t(n) == size || std::memcmp(s, "solid", 5) != 0);
  if (binary) {
    out.resize(9 * size_t(n));
    for (uint32_t i = 0; i < n; i++) std::memcpy(&out[9 * size_t(i)], data + 84 + 50 * int64_t(i) + 12, 36);
  } else {
    static const char word[] = "vertex";
    while ((s = std::search(s, end, word, word + 6)) != end) { s += 6; for (int k = 0; k < 3; k++) out.push_back((float)number(s, end)); }
    if (out.size() % 9) return false;
  }
  for (float& x : out) { if (!std::isfinite(x)) return false; x += 0.f; }  // also turns -0 into 0
  return true;
}

// One vertex per distinct position.
inline void weld(const std::vector<float>& corners, Solid& m) {
  size_t n = corners.size() / 3, cap = 16; while (cap < 2 * n) cap *= 2;
  std::vector<int32_t> slot(cap, -1); m.F.resize(n);
  for (size_t i = 0; i < n; i++) {
    const float* c = &corners[3 * i]; uint32_t b[3]; std::memcpy(b, c, 12);
    uint64_t h = (b[0] * 0x9E3779B97F4A7C15ull ^ b[1]) * 0x9E3779B97F4A7C15ull ^ b[2]; h *= 0x9E3779B97F4A7C15ull; h ^= h >> 29;
    size_t k = h & (cap - 1);
    for (;; k = (k + 1) & (cap - 1)) {
      if (slot[k] < 0) { slot[k] = int32_t(m.V.size() / 3); m.V.insert(m.V.end(), c, c + 3); break; }
      const double* v = &m.V[3 * size_t(slot[k])]; if (v[0] == c[0] && v[1] == c[1] && v[2] == c[2]) break;
    }
    m.F[i] = slot[k];
  }
}

// Drops triangles without area in the topology, and copies: the same triangle twice counts once, and
// two facing opposite ways cancel out.
inline void tidy(Solid& m) {
  struct T { int32_t v[3], dir; int32_t i; }; std::vector<T> t;
  for (size_t i = 0; i < m.F.size(); i += 3) {
    T x{{m.F[i], m.F[i + 1], m.F[i + 2]}, 1, int32_t(i)};
    if (x.v[0] == x.v[1] || x.v[1] == x.v[2] || x.v[2] == x.v[0]) continue;
    for (int k : {0, 1, 0}) if (x.v[k] > x.v[k + 1]) { std::swap(x.v[k], x.v[k + 1]); x.dir = -x.dir; }
    t.push_back(x);
  }
  auto same = [](const T& a, const T& b) { return !std::memcmp(a.v, b.v, 12); };
  std::sort(t.begin(), t.end(), [](const T& a, const T& b) { int c = std::lexicographical_compare(a.v, a.v + 3, b.v, b.v + 3); return c || (!std::lexicographical_compare(b.v, b.v + 3, a.v, a.v + 3) && a.i < b.i); });
  std::vector<int32_t> keep;
  for (size_t i = 0, j; i < t.size(); i = j) {
    int net = 0; for (j = i; j < t.size() && same(t[i], t[j]); j++) net += t[j].dir;
    for (size_t k = i; k < j; k++) if (net * t[k].dir > 0) { keep.push_back(t[k].i); break; }
  }
  std::sort(keep.begin(), keep.end());
  std::vector<int32_t> F; F.reserve(3 * keep.size());
  for (int32_t i : keep) F.insert(F.end(), &m.F[i], &m.F[i] + 3);
  m.F = std::move(F);
}

inline Edges edges(const Solid& m) {
  Edges e; e.reserve(m.F.size());
  for (size_t i = 0; i < m.F.size(); i++) {
    int32_t a = m.F[i], b = m.F[i % 3 == 2 ? i - 2 : i + 1]; e.push_back({pair(a, b), int32_t(i / 3), a < b ? 1 : -1});
  }
  std::sort(e.begin(), e.end(), [](const Edge& a, const Edge& b) { return a.key != b.key ? a.key < b.key : a.tri < b.tri; });
  return e;
}
// f(first edge, how many triangles share it, directions summed)
template <class Fn> void each(const Edges& e, Fn f) {
  for (size_t i = 0, j; i < e.size(); i = j) { int net = 0; for (j = i; j < e.size() && e[j].key == e[i].key; j++) net += e[j].dir; f(&e[i], int(j - i), net); }
}
inline bool closed(const Edges& e) { bool ok = true; each(e, [&](const Edge*, int, int net) { ok &= !net; }); return ok; }

// Merges vertices along open edges that are nearly in the same place.
inline void snap(Solid& m, const Edges& e, double tol) {
  std::vector<int32_t> rim; each(e, [&](const Edge* x, int, int net) { if (net) { rim.push_back(int32_t(x->key >> 32)); rim.push_back(int32_t(x->key)); } });
  std::sort(rim.begin(), rim.end()); rim.erase(std::unique(rim.begin(), rim.end()), rim.end());
  std::sort(rim.begin(), rim.end(), [&](int32_t a, int32_t b) { return m.V[3 * size_t(a)] != m.V[3 * size_t(b)] ? m.V[3 * size_t(a)] < m.V[3 * size_t(b)] : a < b; });
  std::vector<int32_t> to(m.V.size() / 3); std::iota(to.begin(), to.end(), 0);
  for (size_t i = 0; i < rim.size(); i++) {
    if (to[rim[i]] != rim[i]) continue;
    const double* p = &m.V[3 * size_t(rim[i])];
    for (size_t j = i + 1; j < rim.size(); j++) {
      const double* q = &m.V[3 * size_t(rim[j])]; if (q[0] - p[0] > tol) break;
      if (to[rim[j]] == rim[j] && std::hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) <= tol) to[rim[j]] = rim[i];
    }
  }
  for (int32_t& v : m.F) v = to[v];
}

// Makes neighbours agree on which side is out. Each connected piece keeps the direction most of it had.
inline void orient(Solid& m, const Edges& e) {
  size_t n = m.F.size() / 3; bool clash = false;
  std::vector<std::pair<int32_t, int32_t>> link;  // triangle, neighbour * 2 + (directions clash)
  each(e, [&](const Edge* x, int count, int net) {
    if (count != 2) return;
    clash |= net != 0; link.push_back({x[0].tri, x[1].tri * 2 + (net != 0)}); link.push_back({x[1].tri, x[0].tri * 2 + (net != 0)});
  });
  if (!clash) return;
  std::sort(link.begin(), link.end());
  std::vector<size_t> at(n + 1); for (size_t i = 0, t = 0; t <= n; t++) { while (i < link.size() && link[i].first < int64_t(t)) i++; at[t] = i; }
  std::vector<int8_t> side(n, 0); std::vector<int32_t> piece;
  for (size_t s = 0; s < n; s++) {
    if (side[s]) continue;
    piece.assign(1, int32_t(s)); side[s] = 1; int64_t sum = 0;
    for (size_t i = 0; i < piece.size(); i++) {
      int32_t t = piece[i]; sum += side[t];
      for (size_t k = at[t]; k < at[t + 1]; k++) { int32_t o = link[k].second >> 1; if (!side[o]) { side[o] = link[k].second & 1 ? -side[t] : side[t]; piece.push_back(o); } }
    }
    for (int32_t t : piece) if (side[t] * (sum < 0 ? -1 : 1) < 0) { std::swap(m.F[3 * size_t(t) + 1], m.F[3 * size_t(t) + 2]); m.flipped++; }
  }
}

inline double area(const Solid& m, int32_t a, int32_t b, int32_t c) {
  const double *A = &m.V[3 * size_t(a)], *B = &m.V[3 * size_t(b)], *C = &m.V[3 * size_t(c)]; double u[3], v[3];
  for (int k = 0; k < 3; k++) { u[k] = B[k] - A[k]; v[k] = C[k] - A[k]; }
  return std::hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
}

// Closes every loop of open edges with a fan and returns the area that took.
inline double fill(Solid& m, const Edges& e, double tiny) {
  std::vector<std::pair<int32_t, int32_t>> need;  // directed edges that are missing
  each(e, [&](const Edge* x, int, int net) { int32_t a = int32_t(x->key >> 32), b = int32_t(x->key); for (int i = 0; i < std::abs(net); i++) need.push_back(net > 0 ? std::make_pair(b, a) : std::make_pair(a, b)); });
  std::sort(need.begin(), need.end());
  std::vector<char> used(need.size(), 0); std::vector<int32_t> where(m.V.size() / 3, -1), path; double total = 0;
  auto next = [&](int32_t v) -> int32_t {
    for (auto i = std::lower_bound(need.begin(), need.end(), std::make_pair(v, int32_t(-1))) - need.begin(); i < int64_t(need.size()) && need[i].first == v; i++) if (!used[i]) { used[i] = 1; return need[i].second; }
    return -1;
  };
  auto close = [&](const int32_t* loop, size_t n) {
    double sum = 0; auto add = [&](int32_t a, int32_t b, int32_t c) { m.F.insert(m.F.end(), {a, b, c}); sum += area(m, a, b, c); };
    if (n == 3) add(loop[0], loop[1], loop[2]);
    else {
      double c[3] = {}; for (size_t i = 0; i < n; i++) for (int k = 0; k < 3; k++) c[k] += m.V[3 * size_t(loop[i]) + k] / double(n);
      int32_t id = int32_t(m.V.size() / 3); m.V.insert(m.V.end(), c, c + 3);
      for (size_t i = 0; i < n; i++) add(loop[i], loop[(i + 1) % n], id);
    }
    if (sum > tiny) m.holes++;  // a slit without area is only a vertex sitting on a neighbour's edge
    total += sum;
  };
  for (size_t s = 0; s < need.size(); s++) {
    if (used[s]) continue;
    path.assign(1, need[s].first); where[path[0]] = 0;
    for (int32_t v; (v = next(path.back())) >= 0;) {
      if (where[v] < 0) { where[v] = int32_t(path.size()); path.push_back(v); continue; }
      size_t from = size_t(where[v]); close(&path[from], path.size() - from);
      for (size_t i = from + 1; i < path.size(); i++) where[path[i]] = -1;
      path.resize(from + 1);
    }
    for (int32_t v : path) where[v] = -1;
  }
  return total;
}

inline void finish(Solid& m, bool on_bed) {
  std::vector<int32_t> to(m.V.size() / 3, -1); std::vector<double> V;
  for (int32_t& v : m.F) { if (to[v] < 0) { to[v] = int32_t(V.size() / 3); V.insert(V.end(), &m.V[3 * size_t(v)], &m.V[3 * size_t(v)] + 3); } v = to[v]; }
  m.V = std::move(V);
  for (int k = 0; k < 3; k++) { m.lo[k] = INFINITY; m.hi[k] = -INFINITY; }
  for (size_t i = 0; i < m.V.size(); i++) { m.lo[i % 3] = std::min(m.lo[i % 3], m.V[i]); m.hi[i % 3] = std::max(m.hi[i % 3], m.V[i]); }
  if (!on_bed) return;
  const double by[3] = {(m.lo[0] + m.hi[0]) / 2, (m.lo[1] + m.hi[1]) / 2, m.lo[2]};
  for (size_t i = 0; i < m.V.size(); i++) m.V[i] -= by[i % 3];
  for (int k = 0; k < 3; k++) { m.lo[k] -= by[k]; m.hi[k] -= by[k]; }
}

inline Solid read(const uint8_t* data, int64_t size, bool on_bed) {
  Solid m; std::vector<float> corners;
  auto fail = [&](const char* why) { m.error = why; return m; };
  if (!parse(data, size, corners)) return fail("the STL file is damaged");
  if (corners.empty()) return fail("this is not an STL file, or it holds no triangles");
  weld(corners, m); corners = {}; tidy(m);
  double lo[3] = {INFINITY, INFINITY, INFINITY}, hi[3] = {-INFINITY, -INFINITY, -INFINITY};
  for (size_t i = 0; i < m.V.size(); i++) { lo[i % 3] = std::min(lo[i % 3], m.V[i]); hi[i % 3] = std::max(hi[i % 3], m.V[i]); }
  double diag = std::hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), whole = 0;
  Edges e = edges(m);
  if (!closed(e)) { snap(m, e, diag * 1e-5); tidy(m); e = edges(m); }
  if (!closed(e)) { orient(m, e); e = edges(m); }
  for (size_t i = 0; i < m.F.size(); i += 3) whole += area(m, m.F[i], m.F[i + 1], m.F[i + 2]);
  if (!closed(e)) {
    double added = fill(m, e, diag * diag * 1e-9);
    if (added > 0.1 * whole) return fail("the mesh is an open surface, not a solid: its holes are too large to close");
    whole += added;
  }
  double volume = 0;
  for (size_t i = 0; i < m.F.size(); i += 3) {
    double p[3][3]; for (int c = 0; c < 3; c++) for (int k = 0; k < 3; k++) p[c][k] = m.V[3 * size_t(m.F[i + c]) + k] - lo[k];
    volume += (p[0][0] * (p[1][1] * p[2][2] - p[1][2] * p[2][1]) + p[0][1] * (p[1][2] * p[2][0] - p[1][0] * p[2][2]) + p[0][2] * (p[1][0] * p[2][1] - p[1][1] * p[2][0])) / 6;
  }
  if (std::abs(volume) <= 1e-9 * diag * diag * diag) return fail("the mesh encloses no volume");
  if (volume < 0) for (size_t i = 0; i < m.F.size(); i += 3) std::swap(m.F[i + 1], m.F[i + 2]);
  m.area = whole; finish(m, on_bed);
  return m;
}
}  // namespace stl
