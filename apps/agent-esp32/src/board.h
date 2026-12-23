#pragma once
#include <sdkconfig.h>

#if CONFIG_IDF_TARGET_ESP32P4
// ESP32-P4-Function-EV-Board (LAN: IP101). GPIO14 is the link to its WiFi chip, so reset is on GPIO20.
#define RESET_PIN 20
// The kit's touchscreen: J1 wires to the display board, and I2C on its ribbon cable.
#define HAS_SCREEN 1
#define SCREEN_RESET_PIN 27
// Backlight (PWM wire): 26 in Espressif's guide for this kit, 23 in its other kits; both are driven.
#define SCREEN_LIGHT_PINS {26, 23}
#define SCREEN_SDA_PIN 7
#define SCREEN_SCL_PIN 8
#elif CONFIG_IDF_TARGET_ESP32
// WT32-ETH01 (LAN: LAN8720).
#define RESET_PIN 14
#define HAS_SCREEN 0
#else
#error "No settings for this board: add them here"
#endif
