// The C API of the core: exact signed distance to a closed triangle mesh, reading STL files, and a fast
// sparse-brick sampler. The parts are in core/; this is the one file that gets compiled.

#include "core/mesh.h"
#include "core/parallel.h"
#include "core/stl.h"
#include "core/wrap.h"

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
      double sg = m.trusted(near) ? (dot(g, nn) < 0 ? -1 : 1)
                : len(q - prev) < pd * (1 - 1e-9) && i > s ? ps : m.winding_number(q) > 0.5 ? -1 : 1;
      ps = sg;
      dist[i] = sg * d; prev = q; pd = d;
      if (grad) { V3 u = d > 1e-9 ? g * (sg / d) : nn; grad[3 * i] = u.x; grad[3 * i + 1] = u.y; grad[3 * i + 2] = u.z; }
      if (face) face[i] = m.orig[near];
    }
  });
}

// An STL file as a closed mesh; see core/stl.h. Free the result with stl_free.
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
