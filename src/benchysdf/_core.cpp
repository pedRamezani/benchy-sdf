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
#include <thread>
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
// Solid angle of a triangle / 2 (van Oosterom & Strackee 1983).
inline double solid(const Tri& t, V3 q) {
  V3 a = t.a - q, b = t.b - q, c = t.c - q; double la = len(a), lb = len(b), lc = len(c);
  return std::atan2(dot(a, cross(b, c)), la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb);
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
      g.r2 *= 2.3 * 2.3; far_[i] = g;
    }
    range = {}; orig = std::move(idx); tb = {}; cen = {}; bin = {};
  }

  double winding_number(V3 q) const {
    int st[256], top = 0; double w = 0; st[top++] = 0;
    while (top) {
      int id = st[--top]; const Node& N = nodes[id];
      for (int i = 0; i < 4; i++) {
        if (!N.child[i] && !N.count[i]) continue;
        const Far& g = far_[id * 4 + i]; V3 d = g.c - q; double d2 = dot(d, d);
        if (d2 > g.r2) w += dot(g.n, d) / (2 * d2 * std::sqrt(d2));
        else if (N.count[i]) for (int k = ~N.child[i], e = k + N.count[i]; k < e; k++) w += solid(tris[k], q);
        else st[top++] = N.child[i];
      }
    }
    return w / (2 * M_PI);
  }

  // bound2: a known upper bound on the squared distance.
  double query(V3 p, double bound2, V3& cp, V3& n, int32_t& face) const {
    struct Item { double d; int32_t c, k; } st[256]; int top = 0;
    double best = bound2; int bt = -1, reg = 0;
    st[top++] = {0, 0, 0};
    while (top) {
      Item it = st[--top]; if (it.d > best) continue;
      if (it.k) {
        for (int i = ~it.c, e = i + it.k; i < e; i++) {
          int r; V3 q = closest(tris[i], p, r), d = p - q; double d2 = dot(d, d);
          if (d2 < best || (bt < 0 && d2 <= best)) { best = d2; bt = i; reg = r; cp = q; }
        }
        continue;
      }
      const Node& N = nodes[it.c]; double d2[4] = {};
      const double q[3] = {p.x, p.y, p.z};
      for (int a = 0; a < 3; a++) for (int i = 0; i < 4; i++) {
        double g = std::max(std::max(N.lo[a][i] - q[a], q[a] - N.hi[a][i]), 0.0); d2[i] += g * g;
      }
      int base = top;  // push far-to-near so the nearest child is popped first
      for (int i = 0; i < 4; i++) if ((N.child[i] || N.count[i]) && d2[i] <= best) {
        Item x{d2[i], N.child[i], N.count[i]}; int j = top++;
        while (j > base && st[j - 1].d < x.d) { st[j] = st[j - 1]; j--; }
        st[j] = x;
      }
    }
    if (bt < 0) return query(p, INF, cp, n, face);  // bound was too tight from rounding
    n = nrm[bt].n[reg]; face = orig[bt];
    return best;
  }
};

template <class F> void parallel(int64_t n, int64_t grain, F fn) {
  int nt = std::max(1, (int)std::thread::hardware_concurrency());
  if (n <= grain) { fn(int64_t(0), n); return; }
  std::atomic<int64_t> next{0}; std::vector<std::thread> th;
  auto work = [&] { for (int64_t s; (s = next.fetch_add(grain)) < n;) fn(s, std::min(n, s + grain)); };
  for (int i = 1; i < nt; i++) th.emplace_back(work);
  work(); for (auto& t : th) t.join();
}
}  // namespace

extern "C" {
void* mesh_new(const double* v, int64_t nv, const int32_t* f, int64_t nf, int32_t winding) { return new Mesh(v, nv, f, nf, winding); }
void mesh_free(void* m) { delete (Mesh*)m; }

// Signed distance (negative inside). grad / face may be null.
void mesh_query(const void* mp, const double* p, int64_t n, double* dist, double* grad, int32_t* face) {
  const Mesh& m = *(const Mesh*)mp;
  parallel(n, 2048, [&](int64_t s, int64_t e) {
    V3 prev{}; double pd = INF, ps = 1;
    for (int64_t i = s; i < e; i++) {
      V3 q{p[3 * i], p[3 * i + 1], p[3 * i + 2]}, cp{}, nn{}; int32_t f = -1;
      // Distance is 1-Lipschitz, so the previous query bounds this one.
      double b = pd + len(q - prev); b *= 1 + 1e-9;
      double d = std::sqrt(m.query(q, b * b, cp, nn, f));
      V3 g = q - cp; // Closer to the previous point than the surface was: no crossing in between, same sign.
      double sg = !m.winding ? (dot(g, nn) < 0 ? -1 : 1)
                : len(q - prev) < pd * (1 - 1e-9) && i > s ? ps : m.winding_number(q) > 0.5 ? -1 : 1;
      ps = sg;
      dist[i] = sg * d; prev = q; pd = d;
      if (grad) { V3 u = d > 1e-9 ? g * (sg / d) : nn; grad[3 * i] = u.x; grad[3 * i + 1] = u.y; grad[3 * i + 2] = u.z; }
      if (face) face[i] = f;
    }
  });
}

// Reference implementation for tests: brute-force distance, sign from the exact winding number.
void mesh_brute(const void* mp, const double* p, int64_t n, double* dist, double* wind) {
  const Mesh& m = *(const Mesh*)mp;
  parallel(n, 8, [&](int64_t s, int64_t e) {
    for (int64_t i = s; i < e; i++) {
      V3 q{p[3 * i], p[3 * i + 1], p[3 * i + 2]}; double best = INF, w = 0;
      for (const Tri& t : m.tris) {
        int r; V3 d = q - closest(t, q, r); best = std::min(best, dot(d, d));
        w += solid(t, q);
      }
      w /= 2 * M_PI; wind[i] = w; dist[i] = (w > 0.5 ? -1 : 1) * std::sqrt(best);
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
