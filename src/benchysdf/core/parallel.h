// Splitting work over threads, and half floats for the GPU.
#pragma once
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>
#ifndef __wasm__
#include <thread>
#endif

namespace {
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
}  // namespace
