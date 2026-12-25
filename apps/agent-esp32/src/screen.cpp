// EK79007 timings and setup: Espressif's esp_lcd_ek79007 and esp32_p4_function_ev_board (Apache-2.0).
#include "screen.h"

#if HAS_SCREEN
#include <Arduino.h>
#include <Wire.h>
#include <esp_cache.h>
#include <esp_heap_caps.h>
#include <esp_lcd_mipi_dsi.h>
#include <esp_lcd_panel_io.h>
#include <esp_lcd_panel_ops.h>
#include <esp_ldo_regulator.h>
#include <tap.h>

#include "panels.h"

// LVGL's own memory: the internal RAM is for the network and TLS.
extern "C" {
void lv_mem_init(void) {}
void lv_mem_deinit(void) {}
lv_mem_pool_t lv_mem_add_pool(void*, size_t) { return nullptr; }
void lv_mem_remove_pool(lv_mem_pool_t) {}
void* lv_malloc_core(size_t size) { return heap_caps_malloc(size, MALLOC_CAP_SPIRAM); }
void* lv_realloc_core(void* p, size_t size) { return heap_caps_realloc(p, size, MALLOC_CAP_SPIRAM); }
void lv_free_core(void* p) { heap_caps_free(p); }
void lv_mem_monitor_core(lv_mem_monitor_t*) {}
lv_result_t lv_mem_test_core(void) { return LV_RESULT_OK; }
}

namespace screen {

static const size_t BUFFER_LINES = 40;
static const uint8_t LIGHT_PINS[] = SCREEN_LIGHT_PINS;
static const uint8_t RESET_PINS[] = SCREEN_RESET_PINS;
static const uint16_t GT911_STATUS = 0x814E;
static const uint16_t GT911_POINT = 0x8150;

static esp_lcd_panel_handle_t panel = nullptr;
static SemaphoreHandle_t flushed = nullptr;
static uint8_t touchAddress = 0;
static core::DoubleTap taps;
static bool tappedTwice = false;
static bool lightOff = false;

static bool ok(esp_err_t err, const char* what) {
  if (err == ESP_OK) return true;
  Serial.printf("screen: %s failed (%s)\n", what, esp_err_to_name(err));
  return false;
}

static bool IRAM_ATTR onCopied(esp_lcd_panel_handle_t, esp_lcd_dpi_panel_event_data_t*, void*) {
  BaseType_t woken = pdFALSE;
  xSemaphoreGiveFromISR(flushed, &woken);
  return woken == pdTRUE;
}

struct Panel {
  const char* name;
  int bitRateMbps, clockMhz;
  int hPulse, hBack, hFront, vPulse, vBack, vFront;
  const uint8_t* setup;
  size_t setupSize;
};

static const uint8_t EK79007[] = {
    0xB2, 1, 0x10,  // two data lanes
    0x80, 1, 0x8B, 0x81, 1, 0x78, 0x82, 1, 0x84, 0x83, 1, 0x88,
    0x84, 1, 0xA8, 0x85, 1, 0xE3, 0x86, 1, 0x88,
    0x36, 1, 0x03,  // the panel is mounted upside down
};
static const Panel PANELS[] = {
    {"EK79007", 900, 52, 10, 160, 160, 1, 23, 12, EK79007, sizeof EK79007},
    {"JD9165 v1", 750, 54, 40, 160, 160, 10, 23, 12, JD9165_V1, sizeof JD9165_V1},
    {"JD9165 v2", 750, 52, 24, 136, 160, 2, 21, 12, JD9165_V2, sizeof JD9165_V2},
};

static bool startPanel(const Panel& p) {
  esp_ldo_channel_handle_t ldo = nullptr;
  esp_ldo_channel_config_t ldoConfig = {};
  ldoConfig.chan_id = 3;  // powers the DSI output
  ldoConfig.voltage_mv = 2500;
  if (!ok(esp_ldo_acquire_channel(&ldoConfig, &ldo), "power")) return false;

  esp_lcd_dsi_bus_handle_t bus = nullptr;
  esp_lcd_dsi_bus_config_t busConfig = {};
  busConfig.num_data_lanes = 2;
  busConfig.lane_bit_rate_mbps = p.bitRateMbps;
  if (!ok(esp_lcd_new_dsi_bus(&busConfig, &bus), "DSI bus")) return false;

  esp_lcd_panel_io_handle_t io = nullptr;
  esp_lcd_dbi_io_config_t ioConfig = {};
  ioConfig.lcd_cmd_bits = 8;
  ioConfig.lcd_param_bits = 8;
  if (!ok(esp_lcd_new_panel_io_dbi(bus, &ioConfig, &io), "DSI commands")) return false;

  esp_lcd_dpi_panel_config_t config = {};
  config.dpi_clk_src = MIPI_DSI_DPI_CLK_SRC_DEFAULT;
  config.dpi_clock_freq_mhz = p.clockMhz;
  config.pixel_format = LCD_COLOR_PIXEL_FORMAT_RGB565;
  config.num_fbs = 1;
  config.video_timing.h_size = WIDTH;
  config.video_timing.v_size = HEIGHT;
  config.video_timing.hsync_pulse_width = p.hPulse;
  config.video_timing.hsync_back_porch = p.hBack;
  config.video_timing.hsync_front_porch = p.hFront;
  config.video_timing.vsync_pulse_width = p.vPulse;
  config.video_timing.vsync_back_porch = p.vBack;
  config.video_timing.vsync_front_porch = p.vFront;
  config.flags.use_dma2d = true;
  if (!ok(esp_lcd_new_panel_dpi(bus, &config, &panel), "panel")) return false;

  for (const uint8_t pin : RESET_PINS) pinMode(pin, OUTPUT);
  for (const int level : {HIGH, LOW, HIGH}) {
    for (const uint8_t pin : RESET_PINS) digitalWrite(pin, level);
    delay(level == LOW ? 10 : 5);
  }
  delay(120);

  uint8_t id[3] = {};
  const esp_err_t read = esp_lcd_panel_io_rx_param(io, 0x04, id, sizeof id);
  Serial.printf("screen: chip ID %02X %02X %02X (%s), setup %s\n", id[0], id[1], id[2], esp_err_to_name(read), p.name);

  for (size_t i = 0; i < p.setupSize; i += 2 + p.setup[i + 1])
    if (!ok(esp_lcd_panel_io_tx_param(io, p.setup[i], p.setup + i + 2, p.setup[i + 1]), "panel setup")) return false;
  if (!ok(esp_lcd_panel_io_tx_param(io, 0x11, nullptr, 0), "panel wake-up")) return false;
  delay(130);
  if (!ok(esp_lcd_panel_io_tx_param(io, 0x29, nullptr, 0), "panel on")) return false;
  delay(20);
  if (!ok(esp_lcd_panel_init(panel), "panel start")) return false;

  flushed = xSemaphoreCreateBinary();
  esp_lcd_dpi_panel_event_callbacks_t callbacks = {};
  callbacks.on_color_trans_done = onCopied;
  return flushed && ok(esp_lcd_dpi_panel_register_event_callbacks(panel, &callbacks, nullptr), "callback");
}

static bool touchRead(uint16_t reg, uint8_t* data, size_t size) {
  Wire.beginTransmission(touchAddress);
  Wire.write(reg >> 8);
  Wire.write(reg & 0xFF);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(touchAddress, size) != size) return false;
  return Wire.readBytes(data, size) == size;
}

static void startTouch() {
  Wire.begin(SCREEN_SDA_PIN, SCREEN_SCL_PIN, 400000);
  for (const uint8_t address : {0x5D, 0x14}) {
    Wire.beginTransmission(address);
    if (Wire.endTransmission() != 0) continue;
    touchAddress = address;
    return;
  }
}

static void onTouch(lv_indev_t*, lv_indev_data_t* data) {
  static lv_point_t last = {0, 0};
  static bool down = false;
  uint8_t status = 0;
  if (touchRead(GT911_STATUS, &status, 1) && (status & 0x80)) {
    uint8_t p[4];
    down = (status & 0x0F) > 0;
    if (down && touchRead(GT911_POINT, p, sizeof p)) {
      const int x = p[0] | p[1] << 8, y = p[2] | p[3] << 8;
      // On Espressif's kit the touch layer sits turned by 180 degrees.
      last.x = constrain(SCREEN_PANEL == 0 ? WIDTH - 1 - x : x, 0, WIDTH - 1);
      last.y = constrain(SCREEN_PANEL == 0 ? HEIGHT - 1 - y : y, 0, HEIGHT - 1);
    }
    Wire.beginTransmission(touchAddress);
    Wire.write(GT911_STATUS >> 8);
    Wire.write(GT911_STATUS & 0xFF);
    Wire.write(0);  // read: the controller may store the next touch
    Wire.endTransmission();
  }
  if (taps.update(down, last.x, last.y, millis())) tappedTwice = true;
  data->point = last;
  // A tap on the dark screen must not press what is under it.
  data->state = down && !lightOff ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
}

static void onFlush(lv_display_t* display, const lv_area_t* a, uint8_t* data) {
  xSemaphoreTake(flushed, 0);
  if (esp_lcd_panel_draw_bitmap(panel, a->x1, a->y1, a->x2 + 1, a->y2 + 1, data) == ESP_OK)
    xSemaphoreTake(flushed, pdMS_TO_TICKS(100));
  lv_display_flush_ready(display);
}

bool begin() {
  if (!startPanel(PANELS[SCREEN_PANEL])) return false;
  startTouch();
  Serial.printf("screen: on, touch %s\n", hasTouch() ? "found" : "NOT found");

  lv_init();
  lv_tick_set_cb([]() -> uint32_t { return millis(); });
  const size_t size = WIDTH * BUFFER_LINES * 2;
  void* buffer = heap_caps_aligned_alloc(128, size, MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA);
  if (!buffer) buffer = heap_caps_aligned_alloc(128, size, MALLOC_CAP_SPIRAM);
  if (!buffer) return false;
  lv_display_t* display = lv_display_create(WIDTH, HEIGHT);
  lv_display_set_flush_cb(display, onFlush);
  lv_display_set_buffers(display, buffer, nullptr, size, LV_DISPLAY_RENDER_MODE_PARTIAL);
  if (hasTouch()) {
    lv_indev_t* touch = lv_indev_create();
    lv_indev_set_type(touch, LV_INDEV_TYPE_POINTER);
    lv_indev_set_read_cb(touch, onTouch);
  }
  for (const uint8_t pin : LIGHT_PINS)
    if (!ledcAttach(pin, 5000, 10)) Serial.printf("screen: no backlight on GPIO%d\n", pin);
  return true;
}

bool hasTouch() { return touchAddress != 0; }

void backlight(int percent) {
  for (const uint8_t pin : LIGHT_PINS) ledcWrite(pin, 1023 * percent / 100);
}

void sleep(bool off) {
  lightOff = off;
  backlight(off ? 0 : 100);
}

bool asleep() { return lightOff; }

bool doubleTapped() {
  const bool was = tappedTwice;
  tappedTwice = false;
  return was;
}

const uint8_t* pixels() {
  void* fb = nullptr;
  if (!panel || esp_lcd_dpi_panel_get_frame_buffer(panel, 1, &fb) != ESP_OK) return nullptr;
  esp_cache_msync(fb, WIDTH * HEIGHT * 2, ESP_CACHE_MSYNC_FLAG_DIR_M2C);
  return static_cast<const uint8_t*>(fb);
}

}  // namespace screen
#endif
