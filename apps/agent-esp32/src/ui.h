#pragma once

// OnePing on the board's touchscreen: first setup, then the live device list. Boards without a
// screen (HAS_SCREEN 0 in board.h) build without it.
namespace ui {
void task(void*);
}
