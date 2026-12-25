// Exact signed distance to a closed triangle mesh: a 4-wide BVH (binned SAH) in double precision.
// Sign from angle-weighted pseudonormals (Baerentzen & Aanaes 2005), right for a closed mesh that does not cross
// itself, or from the winding number summed over the BVH with far groups of triangles as dipoles (Barill et al.
// 2018), right even when it does.
// A mesh read by normals can still cross itself a little: the boat's CAD faces, tessellated to 5 microns, overlap
// where two of them meet nearly tangent, and a point whose nearest triangle lies in such an overlap got the wrong sign
// up to 0.2 mm away. So triangles in or beside an overlap are found once, and those points use the winding number.
#pragma once
#include "geometry.h"
#include "parallel.h"

namespace {
struct Mesh {
  std::vector<Tri> tris;                 // in BVH order
  std::vector<int32_t> orig;             // BVH order -> input face index
  struct Normals { V3 n[7]; };           // indexed by region
  std::vector<Normals> nrm;
  std::vector<Node> nodes;
  std::vector<Far> far_;                 // 4 per node
  std::vector<std::pair<int, int>> range; // triangles under each child, 4 per node
  bool winding;
  std::vector<char> doubt;               // BVH order: normals cannot be trusted here, see above; empty if none

  // Whether the nearest triangle's normals can give the sign of a point.
  bool trusted(int32_t near) const { return !winding && (doubt.empty() || !doubt[near]); }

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
    for (size_t i = 0; i < range.size(); i++) {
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
    if (!winding) overlaps(f, nv);
  }

  // A triangle is part of the surface when the point just in front of it is outside: winding number 0. In front of
  // one that lies in an overlap it is 1 or more. Triangles sharing a corner with such a one are doubted too, since the
  // normals of their corners and sides include its normal. Without any, the dipoles for the winding number go.
  void overlaps(const int32_t* f, int64_t nv) {
    Box all; for (const Tri& t : tris) { all.add(t.a); all.add(t.b); all.add(t.c); }
    const double eps = 1e-7 * len(all.hi - all.lo);
    const int64_t nf = (int64_t)tris.size();
    std::vector<char> lost(nf);
    parallel(nf, 1024, [&](int64_t s, int64_t e) {
      for (int64_t i = s; i < e; i++) {
        const Tri& t = tris[i]; V3 n = nrm[i].n[0];
        if (len(n) == 0) continue;  // no area: never the only nearest triangle
        lost[i] = std::abs(winding_number((t.a + t.b + t.c) * (1.0 / 3) + n * eps)) > 0.5;
      }
    });
    std::vector<char> corner(nv);
    bool any = false;
    for (int64_t i = 0; i < nf; i++) if (lost[i]) { any = true; for (int k = 0; k < 3; k++) corner[f[3 * orig[i] + k]] = 1; }
    if (!any) { far_ = {}; return; }
    doubt.assign(nf, 0);
    for (int64_t i = 0; i < nf; i++) for (int k = 0; k < 3; k++) doubt[i] |= corner[f[3 * orig[i] + k]];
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

}  // namespace
