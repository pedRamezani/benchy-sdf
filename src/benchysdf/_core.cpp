// Exact signed distance to a closed triangle mesh, plus a fast sparse-brick sampler.
//
// Distance : 4-wide BVH (binned SAH), double precision, exact point/triangle distance.
// Sign     : angle-weighted pseudonormals (Baerentzen & Aanaes 2005), provably correct for a closed
//            mesh that does not cross itself; or the winding number, summed over the BVH with far
//            groups of triangles replaced by dipoles (Barill et al. 2018), correct even if it does.
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <limits>
#include <unordered_map>
#include <vector>
#ifndef __wasm__
#include <thread>
#endif

#include "_stl.h"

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

struct Mesh {
  std::vector<Tri> tris;                 // in BVH order
  std::vector<int32_t> orig;             // BVH order -> input face index
  struct Normals { V3 n[7]; };           // indexed by region
  std::vector<Normals> nrm;
  std::vector<Node> nodes;
  std::vector<Far> far_;                 // 4 per node
  std::vector<std::pair<int, int>> range; // triangles under each child, 4 per node
  bool winding;

  struct Bin2 { Box box; int l = -1, r = -1, first = 0, count = 0; };
  std::vector<Bin2> bin;
  std::vector<Box> tb; std::vector<V3> cen; std::vector<int32_t> idx;

  int build(int first, int count) {
    int id = (int)bin.size(); bin.emplace_back();
    Box b, cb;
    for (int i = first; i < first + count; i++) { b.add(tb[idx[i]]); cb.add(cen[idx[i]]); }
    bin[id].box = b; bin[id].first = first; bin[id].count = count;
    if (count <= 2) return id;
    constexpr int K = 16; double best = INF; int ax = -1, cut = 0;
    for (int a = 0; a < 3; a++) {
      double lo = comp(cb.lo, a), w = comp(cb.hi, a) - lo; if (!(w > 0)) continue;
      Box bb[K]; int n[K] = {};
      for (int i = first; i < first + count; i++) {
        int k = std::min(K - 1, int(K * (comp(cen[idx[i]], a) - lo) / w)); n[k]++; bb[k].add(tb[idx[i]]);
      }
      double ra[K]; int rn[K]; Box acc; int c = 0;
      for (int k = K - 1; k > 0; k--) { if (n[k]) acc.add(bb[k]); c += n[k]; ra[k] = acc.area(); rn[k] = c; }
      acc = Box(); c = 0;
      for (int k = 0; k < K - 1; k++) {
        if (n[k]) acc.add(bb[k]); c += n[k];
        double cost = acc.area() * c + ra[k + 1] * rn[k + 1];
        if (c && rn[k + 1] && cost < best) { best = cost; ax = a; cut = k + 1; }
      }
    }
    int mid;
    if (ax < 0) mid = first + count / 2;  // all centroids coincide
    else {
      double lo = comp(cb.lo, ax), w = comp(cb.hi, ax) - lo;
      mid = int(std::partition(idx.begin() + first, idx.begin() + first + count, [&](int t) {
        return std::min(K - 1, int(K * (comp(cen[t], ax) - lo) / w)) < cut; }) - idx.begin());
    }
    int l = build(first, mid - first), r = build(mid, first + count - mid);
    bin[id].l = l; bin[id].r = r;
    return id;
  }

  int collapse(int b) {  // binary -> 4-wide
    int id = (int)nodes.size(); nodes.emplace_back(); range.resize(nodes.size() * 4);
    int c[4], n = 0;
    if (bin[b].l < 0) c[n++] = b; else { c[n++] = bin[b].l; c[n++] = bin[b].r; }
    while (n < 4) {
      int k = -1; double a = -1;
      for (int i = 0; i < n; i++) if (bin[c[i]].l >= 0 && bin[c[i]].box.area() > a) { a = bin[c[i]].box.area(); k = i; }
      if (k < 0) break;
      int x = c[k]; c[k] = bin[x].l; c[n++] = bin[x].r;
    }
    for (int i = 0; i < 4; i++) {
      Box bx; int ch = 0, ct = 0;
      if (i < n) {
        const Bin2 q = bin[c[i]]; bx = q.box; range[id * 4 + i] = {q.first, q.count};
        if (q.l < 0) { ch = ~q.first; ct = q.count; } else ch = collapse(c[i]);
      }
      Node& N = nodes[id];
      for (int a = 0; a < 3; a++) { N.lo[a][i] = comp(bx.lo, a); N.hi[a][i] = comp(bx.hi, a); }
      N.child[i] = ch; N.count[i] = ct;
    }
    return id;
  }

  Mesh(const double* v, int64_t nv, const int32_t* f, int64_t nf, bool wind) : winding(wind) {
    const V3* P = (const V3*)v;
    // Pseudonormals: vertex = angle-weighted face normals, edge = sum of the adjacent face normals.
    std::vector<V3> vn(nv, V3{0, 0, 0}), fn(nf);
    std::unordered_map<uint64_t, V3> en; en.reserve(nf * 2);
    auto key = [](int32_t a, int32_t b) { return (uint64_t(std::min(a, b)) << 32) | uint32_t(std::max(a, b)); };
    for (int64_t i = 0; i < nf; i++) {
      const int32_t* t = f + 3 * i;
      V3 n = fn[i] = unit(cross(P[t[1]] - P[t[0]], P[t[2]] - P[t[0]]));
      for (int k = 0; k < 3; k++) {
        V3 a = P[t[(k + 1) % 3]] - P[t[k]], b = P[t[(k + 2) % 3]] - P[t[k]];
        vn[t[k]] = vn[t[k]] + n * std::atan2(len(cross(a, b)), dot(a, b));
        auto [it, fresh] = en.try_emplace(key(t[k], t[(k + 1) % 3]), n);
        if (!fresh) it->second = it->second + n;
      }
    }
    tb.resize(nf); cen.resize(nf); idx.resize(nf);
    for (int64_t i = 0; i < nf; i++) {
      for (int k = 0; k < 3; k++) tb[i].add(P[f[3 * i + k]]);
      cen[i] = (tb[i].lo + tb[i].hi) * 0.5; idx[i] = (int32_t)i;
    }
    bin.reserve(2 * nf); build(0, (int)nf); nodes.reserve(nf / 2); collapse(0);
    tris.resize(nf); nrm.resize(nf);
    for (int64_t i = 0; i < nf; i++) {
      int32_t j = idx[i]; const int32_t* t = f + 3 * j;
      tris[i] = {P[t[0]], P[t[1]], P[t[2]]};
      nrm[i] = {{fn[j], unit(vn[t[0]]), unit(vn[t[1]]), unit(vn[t[2]]),
                 unit(en[key(t[0], t[1])]), unit(en[key(t[1], t[2])]), unit(en[key(t[2], t[0])])}};
    }
    far_.resize(range.size());
    if (winding) for (size_t i = 0; i < range.size(); i++) {
      Far g{}; double area = 0; auto [s, n] = range[i];
      for (int k = s; k < s + n; k++) {
        const Tri& t = tris[k]; V3 a = cross(t.b - t.a, t.c - t.a) * 0.5; double l = len(a);
        g.n = g.n + a; g.c = g.c + (t.a + t.b + t.c) * (l / 3); area += l;
      }
      g.c = area > 0 ? g.c * (1 / area) : n ? tris[s].a : V3{};
      for (int k = s; k < s + n; k++) for (V3 p : {tris[k].a, tris[k].b, tris[k].c}) g.r2 = std::max(g.r2, dot(p - g.c, p - g.c));
      g.r2 *= 2 * 2; far_[i] = g;
    }
    range = {}; orig = std::move(idx); tb = {}; cen = {}; bin = {};
  }

  double winding_number(V3 q) const {
    int st[256], top = 0; double w = 0; Turn near; st[top++] = 0;
    while (top) {
      int id = st[--top]; const Node& N = nodes[id];
      for (int i = 0; i < 4; i++) {
        if (!N.child[i] && !N.count[i]) continue;
        const Far& g = far_[id * 4 + i]; V3 d = g.c - q; double d2 = dot(d, d);
        if (d2 > g.r2) w += dot(g.n, d) / (2 * d2 * std::sqrt(d2));
        else if (N.count[i]) for (int k = ~N.child[i], e = k + N.count[i]; k < e; k++) solid(tris[k], q, near);
        else st[top++] = N.child[i];
      }
    }
    return (w + near.sum()) / (2 * M_PI);
  }

  // near: a triangle, in BVH order, that is probably close. The search then only looks for closer ones.
  // slack: the result may be this many times the true distance, 1 for exact. 1.02 is up to three times faster.
  double query(V3 p, int32_t& near, V3& cp, V3& n, double slack) const {
    const double s2 = slack * slack;
    struct Item { double d; int32_t c, k; } st[256]; int top = 0;
    int bt = near, reg = 0; cp = closest(tris[bt], p, reg);
    double best = dot(p - cp, p - cp); if (!(best < INF)) best = INF;  // a triangle without area gives NaN
    st[top++] = {0, 0, 0};
    while (top) {
      Item it = st[--top]; if (it.d * s2 > best) continue;
      if (it.k) {
        for (int i = ~it.c, e = i + it.k; i < e; i++) {
          int r; V3 q = closest(tris[i], p, r), d = p - q; double d2 = dot(d, d);
          if (d2 < best) { best = d2; bt = i; reg = r; cp = q; }
        }
        continue;
      }
      const Node& N = nodes[it.c]; double d2[4] = {};
      const double q[3] = {p.x, p.y, p.z};
      for (int a = 0; a < 3; a++) for (int i = 0; i < 4; i++) {
        double g = std::max(std::max(N.lo[a][i] - q[a], q[a] - N.hi[a][i]), 0.0); d2[i] += g * g;
      }
      int base = top;  // push far-to-near so the nearest child is popped first
      for (int i = 0; i < 4; i++) if ((N.child[i] || N.count[i]) && d2[i] * s2 < best) {
        Item x{d2[i], N.child[i], N.count[i]}; int j = top++;
        while (j > base && st[j - 1].d < x.d) { st[j] = st[j - 1]; j--; }
        st[j] = x;
      }
    }
    n = nrm[bt].n[reg]; near = bt;
    return best;
  }
};

#ifdef __wasm__  // the web app starts several workers instead
template <class F> void parallel(int64_t n, int64_t, F fn) { fn(int64_t(0), n); }
#else
template <class F> void parallel(int64_t n, int64_t grain, F fn) {
  int nt = std::max(1, (int)std::thread::hardware_concurrency());
  if (n <= grain) { fn(int64_t(0), n); return; }
  std::atomic<int64_t> next{0}; std::vector<std::thread> th;
  auto work = [&] { for (int64_t s; (s = next.fetch_add(grain)) < n;) fn(s, std::min(n, s + grain)); };
  for (int i = 1; i < nt; i++) th.emplace_back(work);
  work(); for (auto& t : th) t.join();
}
#endif

// Half floats, which is what the GPU takes.
inline uint16_t half(double x) {
  float f = (float)std::min(std::abs(x), 65000.0); uint32_t b; std::memcpy(&b, &f, 4);
  int e = int(b >> 23) - 112; uint32_t h = e > 0 ? ((uint32_t(e) << 23 | (b & 0x7fffff)) + 0x1000) >> 13 : (uint32_t)std::lround(f * 16777216.f);
  return uint16_t(h | (x < 0 ? 0x8000 : 0));
}

// Puts a skin of thickness t around every triangle and keeps its outer side: a closed solid from any triangles,
// open, crossing or doubled. Walls get t thicker on each side, and gaps narrower than 2 t close.
// The distance is sampled on a grid of step t, only in blocks near the triangles; each cube is cut into six
// tetrahedra along one diagonal, so neighbouring cubes agree and the surface is closed. Its corners are then put
// exactly t from the triangles. Of the pieces, those that face inwards (the inside of the skin) go, and so do
// pieces inside a kept one.
inline void wrap(stl::Solid& m, double t) {
  Mesh mesh(m.V.data(), int64_t(m.V.size() / 3), m.F.data(), int64_t(m.F.size() / 3), false);
  constexpr int B = 8;
  V3 lo{INF, INF, INF}, hi{-INF, -INF, -INF};
  for (size_t i = 0; i < m.V.size(); i += 3) { lo = {std::min(lo.x, m.V[i]), std::min(lo.y, m.V[i + 1]), std::min(lo.z, m.V[i + 2])}; hi = {std::max(hi.x, m.V[i]), std::max(hi.y, m.V[i + 1]), std::max(hi.z, m.V[i + 2])}; }
  const double h = t, size = B * h;
  const V3 o = lo - V3{2 * t, 2 * t, 2 * t};
  const int64_t nb[3] = {int64_t(std::ceil((hi.x - o.x + 2 * t) / size)), int64_t(std::ceil((hi.y - o.y + 2 * t) / size)), int64_t(std::ceil((hi.z - o.z + 2 * t) / size))};
  const int64_t nn[3] = {nb[0] * B + 1, nb[1] * B + 1, nb[2] * B + 1};
  auto distance = [&](V3 p, int32_t& near, V3& cp) { V3 n; return std::sqrt(mesh.query(p, near, cp, n, 1)); };
  // Blocks that can hold some of the skin.
  std::vector<int64_t> active;
  for (int64_t i = 0; i < nb[0] * nb[1] * nb[2]; i++) {
    int64_t x = i / (nb[1] * nb[2]), y = i / nb[2] % nb[1], z = i % nb[2]; int32_t near = 0; V3 cp;
    if (distance(o + V3{double(x) + .5, double(y) + .5, double(z) + .5} * size, near, cp) < t + size * 0.8661) active.push_back(i);
  }
  // Values at the nodes of each, t - distance: positive in the skin.
  constexpr int M = B + 1;
  std::vector<float> value(active.size() * M * M * M);
  parallel(int64_t(active.size()), 4, [&](int64_t s, int64_t e) {
    int32_t near = 0; V3 cp;
    for (int64_t b = s; b < e; b++) {
      int64_t x = active[b] / (nb[1] * nb[2]), y = active[b] / nb[2] % nb[1], z = active[b] % nb[2];
      for (int i = 0; i < M * M * M; i++) {
        V3 p = o + V3{double(x * B + i / (M * M)), double(y * B + i / M % M), double(z * B + i % M)} * h;
        float v = float(t - distance(p, near, cp));
        value[b * M * M * M + i] = std::abs(v) < 1e-4f * float(h) ? (v > 0 ? 1e-4f : -1e-4f) * float(h) : v;  // no corner exactly on it, nor moved across
      }
    }
  });
  std::vector<double> V; std::vector<int32_t> F; std::unordered_map<uint64_t, int32_t> at;
  auto node = [&](int64_t x, int64_t y, int64_t z) { return uint64_t((x * nn[1] + y) * nn[2] + z); };
  auto corner = [&](uint64_t a, uint64_t b, V3 pa, V3 pb, float va, float vb) {
    // An edge is its lower node and which of the seven steps of a cube leads to the other one.
    const uint64_t lo2 = std::min(a, b), step = std::max(a, b) - lo2, X = uint64_t(nn[1] * nn[2]), Y = uint64_t(nn[2]);
    const uint64_t k = lo2 * 8 + (step == 1 ? 1 : step == Y ? 2 : step == Y + 1 ? 3 : step == X ? 4 : step == X + 1 ? 5 : step == X + Y ? 6 : 7);
    auto [it, fresh] = at.try_emplace(k, int32_t(V.size() / 3));
    if (fresh) {
      V3 p = pa + (pb - pa) * (va / (va - vb)); int32_t near = 0; V3 cp; double d = distance(p, near, cp);
      if (d > 1e-12) { V3 q = cp + (p - cp) * (t / d); if (len(q - p) < h) p = q; }
      V.insert(V.end(), {p.x, p.y, p.z});
    }
    return it->second;
  };
  static const int path[6][3] = {{1, 2, 4}, {1, 4, 2}, {2, 1, 4}, {2, 4, 1}, {4, 1, 2}, {4, 2, 1}};
  for (size_t b = 0; b < active.size(); b++) {
    int64_t bx = active[b] / (nb[1] * nb[2]), by = active[b] / nb[2] % nb[1], bz = active[b] % nb[2];
    const float* val = &value[b * M * M * M];
    for (int c = 0; c < B * B * B; c++) {
      int cx = c / (B * B), cy = c / B % B, cz = c % B; float cv[8]; uint64_t id[8]; V3 cpos[8]; bool in = false, out = false;
      for (int k = 0; k < 8; k++) {
        int x = cx + (k & 1), y = cy + (k >> 1 & 1), z = cz + (k >> 2 & 1);
        cv[k] = val[(x * M + y) * M + z]; (cv[k] > 0 ? in : out) = true;
        id[k] = node(bx * B + x, by * B + y, bz * B + z); cpos[k] = o + V3{double(bx * B + x), double(by * B + y), double(bz * B + z)} * h;
      }
      if (!in || !out) continue;
      for (const auto& w : path) {
        int q[4] = {0, w[0], w[0] | w[1], 7}, pos[4], neg[4], np = 0, nq = 0;
        for (int k : q) (cv[k] > 0 ? pos[np++] : neg[nq++]) = k;
        if (!np || !nq) continue;
        auto edge = [&](int a, int b) { return corner(id[a], id[b], cpos[a], cpos[b], cv[a], cv[b]); };
        // Which way a triangle faces is decided on the middles of the tetrahedron's edges, which never fold: its
        // corners have moved onto the skin by then.
        V3 dir{0, 0, 0};
        for (int i = 0; i < np; i++) dir = dir - cpos[pos[i]] * (1.0 / np);
        for (int i = 0; i < nq; i++) dir = dir + cpos[neg[i]] * (1.0 / nq);
        auto mid = [&](const int* e2) { return (cpos[e2[0]] + cpos[e2[1]]) * 0.5; };
        auto add = [&](const int (&e2)[3][2]) {
          int32_t a = edge(e2[0][0], e2[0][1]), b2 = edge(e2[1][0], e2[1][1]), c2 = edge(e2[2][0], e2[2][1]);
          V3 A = mid(e2[0]), Bm = mid(e2[1]), C = mid(e2[2]);
          if (dot(cross(Bm - A, C - A), dir) < 0) std::swap(b2, c2);  // facing out of the skin
          F.insert(F.end(), {a, b2, c2});
        };
        if (np == 1 || nq == 1) {
          int lone = np == 1 ? pos[0] : neg[0], *rest = np == 1 ? neg : pos;
          add({{lone, rest[0]}, {lone, rest[1]}, {lone, rest[2]}});
        } else {
          add({{pos[0], neg[0]}, {pos[0], neg[1]}, {pos[1], neg[1]}});
          add({{pos[0], neg[0]}, {pos[1], neg[1]}, {pos[1], neg[0]}});
        }
      }
    }
  }
  // Pieces, by shared corners, and which of them to keep.
  size_t nf = F.size() / 3; std::vector<int32_t> up(V.size() / 3); std::iota(up.begin(), up.end(), 0);
  auto root = [&](int32_t v) { while (up[v] != v) v = up[v] = up[up[v]]; return v; };
  for (size_t f = 0; f < nf; f++) for (int k = 1; k < 3; k++) up[root(F[3 * f + k])] = root(F[3 * f]);
  std::unordered_map<int32_t, std::vector<int32_t>> pieces;
  for (size_t f = 0; f < nf; f++) pieces[root(F[3 * f])].push_back(int32_t(f));
  stl::Solid out; out.V = std::move(V); out.F = std::move(F);
  struct Piece { std::vector<int32_t> tris; double volume; };
  std::vector<Piece> kept;
  for (auto& [r, tris] : pieces) { double v; stl::enclose(out, tris, &o.x, &v, nullptr); if (v > 0) kept.push_back({std::move(tris), v}); }
  std::sort(kept.begin(), kept.end(), [](const Piece& a, const Piece& b) { return a.volume > b.volume; });
  std::vector<int32_t> F2;
  for (size_t i = 0; i < kept.size(); i++) {
    const double* p = &out.V[3 * size_t(out.F[3 * size_t(kept[i].tris[0])])]; bool inside = false;
    for (size_t j = 0; j < i && !inside; j++) { double v, w; stl::enclose(out, kept[j].tris, p, &v, &w); inside = std::abs(w) > 0.5; }
    if (!inside) for (int32_t f : kept[i].tris) F2.insert(F2.end(), &out.F[3 * size_t(f)], &out.F[3 * size_t(f)] + 3);
  }
  m.V = std::move(out.V); m.F = std::move(F2); m.wrapped = t; m.area = 0;
  for (size_t i = 0; i < m.F.size(); i += 3) m.area += stl::area(m, m.F[i], m.F[i + 1], m.F[i + 2]);
}
}  // namespace

extern "C" {
void* mesh_new(const double* v, int64_t nv, const int32_t* f, int64_t nf, int32_t winding) { return new Mesh(v, nv, f, nf, winding); }
void mesh_free(void* m) { delete (Mesh*)m; }

// Signed distance (negative inside). grad / face may be null.
void mesh_query(const void* mp, const double* p, int64_t n, double* dist, double* grad, int32_t* face) {
  const Mesh& m = *(const Mesh*)mp;
  parallel(n, 2048, [&](int64_t s, int64_t e) {
    V3 prev{}; double pd = INF, ps = 1; int32_t near = 0;
    for (int64_t i = s; i < e; i++) {
      V3 q{p[3 * i], p[3 * i + 1], p[3 * i + 2]}, cp{}, nn{};
      double d = std::sqrt(m.query(q, near, cp, nn, 1));
      V3 g = q - cp; // Closer to the previous point than the surface was: no crossing in between, same sign.
      double sg = !m.winding ? (dot(g, nn) < 0 ? -1 : 1)
                : len(q - prev) < pd * (1 - 1e-9) && i > s ? ps : m.winding_number(q) > 0.5 ? -1 : 1;
      ps = sg;
      dist[i] = sg * d; prev = q; pd = d;
      if (grad) { V3 u = d > 1e-9 ? g * (sg / d) : nn; grad[3 * i] = u.x; grad[3 * i + 1] = u.y; grad[3 * i + 2] = u.z; }
      if (face) face[i] = m.orig[near];
    }
  });
}

// An STL file as a closed mesh; see _stl.h. Free the result with stl_free.
// skin > 0: close any file with a skin that thick, see wrap() above. Below 0: choose the skin so that the result has
// about -skin triangles, which is what the time it takes follows. It is rounded to two digits.
void* stl_read(const uint8_t* data, int64_t size, int32_t on_bed, double skin) {
  auto* s = new stl::Solid(stl::read(data, size, on_bed, skin != 0));
  if (skin != 0 && s->error.empty()) {
    if (skin < 0) {
      double lo[3] = {INF, INF, INF}, hi[3] = {-INF, -INF, -INF};
      for (size_t i = 0; i < s->V.size(); i++) { lo[i % 3] = std::min(lo[i % 3], s->V[i]); hi[i % 3] = std::max(hi[i % 3], s->V[i]); }
      double t = std::max(std::sqrt(8.4 * s->area / -skin), std::hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 1e-3), p = std::pow(10, std::floor(std::log10(t)) - 1);
      skin = std::ceil(t / p) * p;
    }
    wrap(*s, skin);
    if (s->F.empty()) s->error = "nothing was left after wrapping";
    else stl::finish(*s, on_bed);
  }
  return s;
}
void stl_free(void* s) { delete (stl::Solid*)s; }
const char* stl_error(const void* s) { return ((const stl::Solid*)s)->error.c_str(); }
// vertices, triangles, holes closed, triangles turned round, area, lower corner, upper corner, skin (0 if not wrapped)
void stl_info(const void* sp, double* out) {
  const stl::Solid& s = *(const stl::Solid*)sp; double v[5] = {double(s.V.size() / 3), double(s.F.size() / 3), double(s.holes), double(s.flipped), s.area};
  std::copy(v, v + 5, out); std::copy(s.lo, s.lo + 3, out + 5); std::copy(s.hi, s.hi + 3, out + 8); out[11] = s.wrapped;
}
void stl_copy(const void* sp, double* v, int32_t* f) { const stl::Solid& s = *(const stl::Solid*)sp; std::copy(s.V.begin(), s.V.end(), v); std::copy(s.F.begin(), s.F.end(), f); }
void* stl_mesh(const void* sp) { const stl::Solid& s = *(const stl::Solid*)sp; return new Mesh(s.V.data(), s.V.size() / 3, s.F.data(), s.F.size() / 3, true); }

// Half-float distances on n blocks of dim nodes. at: first node of each block in steps from origin.
// Order is [block][x][y][z]. For the preview: up to 2% too large.
void mesh_blocks(const void* mesh, const double* origin, double step, const int32_t* at, int64_t n, const int32_t* dim, uint16_t* out) {
  const Mesh& m = *(const Mesh*)mesh; const double slack = 1.02; const int ny = dim[1], nz = dim[2], count = dim[0] * ny * nz;
  std::vector<double> d(count); std::vector<V3> away(count); std::vector<int8_t> side(count); std::vector<int32_t> order(count);
  for (int64_t b = 0; b < n; b++, at += 3, out += count) {
    auto place = [&](int x, int y, int z) { return V3{origin[0] + step * (at[0] + x), origin[1] + step * (at[1] + y), origin[2] + step * (at[2] + z)}; };
    int32_t near = 0;
    for (int x = 0; x < dim[0]; x++) for (int j = 0; j < ny; j++) for (int k = 0; k < nz; k++) {
      int y = x & 1 ? ny - 1 - j : j, z = j & 1 ? nz - 1 - k : k, i = (x * ny + y) * nz + z;  // back and forth, so each point is next to the last one
      V3 q = place(x, y, z), cp, nn; d[i] = std::sqrt(m.query(q, near, cp, nn, slack)); away[i] = unit(q - cp); order[i] = i;
    }
    // Inside or outside costs far more than the distance, so ask rarely: a node shares the side of any other
    // that is farther from the surface than from this node. Try the neighbours, then straight away from the surface.
    std::sort(order.begin(), order.end(), [&](int32_t i, int32_t j) { return d[i] > d[j]; }); std::fill(side.begin(), side.end(), 0);
    for (int32_t i : order) {
      const int x = i / nz / ny, y = i / nz % ny, z = i % nz;
      auto share = [&](int u, int v, int w) {
        if (x + u < 0 || x + u >= dim[0] || y + v < 0 || y + v >= ny || z + w < 0 || z + w >= nz) return;
        int32_t o = ((x + u) * ny + y + v) * nz + z + w;
        if (side[o] && step * std::sqrt(double(u * u + v * v + w * w)) < d[o] / slack * (1 - 1e-9)) side[i] = side[o];
      };
      for (int k = -1; k <= 1 && !side[i]; k += 2) { share(0, 0, k); if (!side[i]) share(0, k, 0); if (!side[i]) share(k, 0, 0); }
      for (int k = 1; k <= 8 && !side[i]; k++) share(dim[0] > 1 ? (int)std::lround(k * away[i].x) : 0, (int)std::lround(k * away[i].y), (int)std::lround(k * away[i].z));
      if (!side[i]) side[i] = m.winding_number(place(x, y, z)) > 0.5 ? -1 : 1;
      out[i] = half(side[i] * d[i]);
    }
  }
}

// Reference implementation for tests: brute-force distance, sign from the exact winding number.
void mesh_brute(const void* mp, const double* p, int64_t n, double* dist, double* wind) {
  const Mesh& m = *(const Mesh*)mp;
  parallel(n, 8, [&](int64_t s, int64_t e) {
    for (int64_t i = s; i < e; i++) {
      V3 q{p[3 * i], p[3 * i + 1], p[3 * i + 2]}; double best = INF; Turn sum;
      for (const Tri& t : m.tris) {
        int r; V3 d = q - closest(t, q, r); best = std::min(best, dot(d, d));
        solid(t, q, sum);
      }
      double w = sum.sum() / (2 * M_PI); wind[i] = w; dist[i] = (w > 0.5 ? -1 : 1) * std::sqrt(best);
    }
  });
}

// Sparse-brick trilinear sampler. coarse: (nx+1)(ny+1)(nz+1) nodes, index: nx*ny*nz brick ids (-1 none),
// bricks: B+1 nodes per side. All arrays are C-ordered [x][y][z].
void brick_sample(const float* coarse, const int32_t* index, const float* bricks, const int32_t* dim, int32_t B,
                  const double* origin, double size, const double* p, int64_t n, double* out) {
  const int64_t M = B + 1;
  parallel(n, 8192, [&](int64_t s, int64_t e) {
    for (int64_t i = s; i < e; i++) {
      double out2 = 0, u[3]; int c[3];
      for (int a = 0; a < 3; a++) {
        double x = (p[3 * i + a] - origin[a]) / size, y = std::min(std::max(x, 0.0), double(dim[a]));
        out2 += (x - y) * (x - y); c[a] = std::min(int(y), dim[a] - 1); u[a] = y - c[a];
      }
      int32_t id = index[(int64_t(c[0]) * dim[1] + c[1]) * dim[2] + c[2]];
      const float* g; int64_t sy, sx;
      if (id >= 0) {
        sy = M; sx = M * M; g = bricks + id * M * M * M;
        for (int a = 0; a < 3; a++) { u[a] *= B; int k = std::min(int(u[a]), B - 1); u[a] -= k; g += k * (a == 0 ? sx : a == 1 ? sy : 1); }
      } else { sy = dim[2] + 1; sx = sy * (dim[1] + 1); g = coarse + c[0] * sx + c[1] * sy + c[2]; }
      double c00 = g[0] + (g[1] - g[0]) * u[2], c01 = g[sy] + (g[sy + 1] - g[sy]) * u[2];
      double c10 = g[sx] + (g[sx + 1] - g[sx]) * u[2], c11 = g[sx + sy] + (g[sx + sy + 1] - g[sx + sy]) * u[2];
      double c0 = c00 + (c01 - c00) * u[1], c1 = c10 + (c11 - c10) * u[1], d = c0 + (c1 - c0) * u[0];
      if (out2 > 0) {
        // Outside the grid: step from the nearest grid point q to its closest surface point and
        // measure from there.
        double wx = u[0], wy = u[1];
        auto dz = [&](const float* q) { return double(q[1]) - q[0]; };
        V3 n = unit({c1 - c0, (c01 - c00) * (1 - wx) + (c11 - c10) * wx,
                     (dz(g) * (1 - wy) + dz(g + sy) * wy) * (1 - wx) + (dz(g + sx) * (1 - wy) + dz(g + sx + sy) * wy) * wx});
        double r2 = 0;
        for (int a = 0; a < 3; a++) {
          double x = p[3 * i + a], q = std::min(std::max(x, origin[a]), origin[a] + dim[a] * size);
          double t = x - (q - d * comp(n, a)); r2 += t * t;
        }
        d = std::sqrt(r2);
      }
      out[i] = d;
    }
  });
}
}
