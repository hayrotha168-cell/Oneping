// LVGL settings for boards with a screen; everything not set here keeps LVGL's default.
#pragma once
#define LV_CONF_H  // LVGL looks for this
#define LV_COLOR_DEPTH 16
#define LV_USE_STDLIB_MALLOC LV_STDLIB_CUSTOM  // PSRAM, see lv_malloc_core in src/screen.cpp
#define LV_USE_STDLIB_STRING LV_STDLIB_CLIB
#define LV_USE_STDLIB_SPRINTF LV_STDLIB_CLIB
#define LV_DEF_REFR_PERIOD 33
#define LV_DRAW_BUF_ALIGN 128
#define LV_FONT_MONTSERRAT_16 1
#define LV_FONT_MONTSERRAT_20 1
#define LV_FONT_MONTSERRAT_28 1
#define LV_FONT_MONTSERRAT_40 1
#define LV_FONT_DEFAULT &lv_font_montserrat_16
#define LV_FONT_MONTSERRAT_48 1
#define LV_USE_QRCODE 1
#define LV_BUILD_EXAMPLES 0
#define LV_BUILD_DEMOS 0
