#pragma once
#include <cstdint>
#include <cstdlib>

namespace core {

// Finds two short taps on about the same place. Fed with every reading of the touch controller.
class DoubleTap {
 public:
  // True once, when the finger leaves the screen after the second tap.
  bool update(bool down, int x, int y, uint32_t nowMs) {
    if (down) {
      if (!down_) {
        down_ = true;
        moved_ = false;
        downAt_ = nowMs;
        x_ = x;
        y_ = y;
      } else if (far(x, y, x_, y_, MOVE)) {
        moved_ = true;  // scrolling
      }
      return false;
    }
    if (!down_) return false;
    down_ = false;
    if (moved_ || nowMs - downAt_ > PRESS_MS) {
      first_ = false;
      return false;
    }
    if (first_ && downAt_ - firstAt_ <= GAP_MS && !far(x_, y_, firstX_, firstY_, APART)) {
      first_ = false;
      return true;
    }
    first_ = true;
    firstAt_ = nowMs;
    firstX_ = x_;
    firstY_ = y_;
    return false;
  }

 private:
  static constexpr uint32_t PRESS_MS = 400, GAP_MS = 400;
  static constexpr int MOVE = 30, APART = 80;
  static bool far(int x1, int y1, int x2, int y2, int limit) {
    return std::abs(x1 - x2) > limit || std::abs(y1 - y2) > limit;
  }
  bool down_ = false, moved_ = false, first_ = false;
  uint32_t downAt_ = 0, firstAt_ = 0;
  int x_ = 0, y_ = 0, firstX_ = 0, firstY_ = 0;
};

}  // namespace core
