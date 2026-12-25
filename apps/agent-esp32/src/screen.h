#pragma once
#include "board.h"

#if HAS_SCREEN
#include <lvgl.h>

// The kit's 7-inch 1024x600 touchscreen (EK79007 on MIPI DSI, GT911 touch), drawn with LVGL. All
// LVGL calls stay in the task that calls begin().
namespace screen {
constexpr int WIDTH = 1024;
constexpr int HEIGHT = 600;

bool begin();              // false = the display could not be started
bool hasTouch();           // the touch controller answered
void backlight(int percent);
void sleep(bool off);      // light off; touches then only count for doubleTapped()
bool asleep();
bool doubleTapped();       // true once per double tap
const uint8_t* pixels();   // RGB565 picture now on the display (development only)
}  // namespace screen
#endif
