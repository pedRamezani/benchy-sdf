// Closing any set of triangles with a thin skin; see wrap().
#pragma once
#include "mesh.h"
#include "parallel.h"
#include "stl.h"

namespace {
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
