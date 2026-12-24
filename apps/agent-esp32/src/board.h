#pragma once
#include <sdkconfig.h>

#if CONFIG_IDF_TARGET_ESP32P4
// ESP32-P4-Function-EV-Board (LAN: IP101). GPIO14 is the link to its WiFi chip, so reset is on GPIO20.
#define RESET_PIN 20
// The kit's touchscreen: J1 wires to the display board, and I2C on its ribbon cable.
#define HAS_SCREEN 1
// Reset: 27; GPIO0 on the second version of Guition's JC1060P470.
#define SCREEN_RESET_PINS {27, 0}
// Which panel (PANELS in screen.cpp): 0 = EK79007 (Espressif's kit), 1 = JD9165 v1, 2 = JD9165 v2 (Guition).
// The panel's ID reads as zeros, so it cannot be detected.
#ifndef SCREEN_PANEL
#define SCREEN_PANEL 2
#endif
// Backlight (PWM wire): 26 in Espressif's guide for this kit, 23 in its other kits; both are driven.
#define SCREEN_LIGHT_PINS {26, 23}
#define SCREEN_SDA_PIN 7
#define SCREEN_SCL_PIN 8
// Which firmware image fits: chip revision (BOARD_NAME, platformio.ini) and panel.
#define BOARD_TEXT_(x) #x
#define BOARD_TEXT(x) BOARD_TEXT_(x)
#define UPDATE_BOARD BOARD_NAME "-panel" BOARD_TEXT(SCREEN_PANEL)
#elif CONFIG_IDF_TARGET_ESP32
// WT32-ETH01 (LAN: LAN8720).
#define RESET_PIN 14
#define HAS_SCREEN 0
#define UPDATE_BOARD BOARD_NAME
#else
#error "No settings for this board: add them here"
#endif
