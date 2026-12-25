#include "ui.h"

#include "screen.h"

#if HAS_SCREEN
#include <Arduino.h>
#include <netutil.h>

#include <algorithm>
#include <string>
#include <vector>

#include "agent.h"
#include "logo.h"
#include "event_queue.h"
#include "net.h"
#include "settings.h"
#include "sync.h"
#include "timebase.h"
#include "version.h"

namespace ui {

// White, black text; colours only for status, like the dashboard.
static const uint32_t BLACK = 0x0A0A0A, GRAY = 0x737373, LINE = 0xE5E5E5, SOFT = 0xF5F5F5;
static const uint32_t GREEN = 0x059669, RED = 0xDC2626, AMBER = 0xD97706, NONE = 0xA3A3A3;
static const int MARGIN = 24;

struct Row {
  lv_obj_t *box, *dot, *name, *address, *state;
};

static lv_obj_t *title, *network, *apiDot, *apiText;
static lv_obj_t *qrView, *qrCode, *qrWait, *idCode, *qrHint;
static lv_obj_t* dialog = nullptr;  // Settings, over everything else
static uint32_t dialogClosedAt = 0;
static lv_obj_t *mainView, *counts[4], *list, *empty, *footer;
static std::vector<Row> rows;
static lv_obj_t* cards[4];
static int filter = -1;  // the tapped status card; -1 = all devices
// Nobody touched the screen for this long: show all again, so a filter never hides a problem.
static const uint32_t FILTER_TIMEOUT_MS = 60 * 1000;

static uint32_t statusColor(core::Status s) {
  switch (s) {
    case core::Status::Up: return GREEN;
    case core::Status::Down: return RED;
    case core::Status::Unstable: return AMBER;
    default: return NONE;
  }
}

// Which of the four cards counts it.
static int cardOf(core::Status s) {
  switch (s) {
    case core::Status::Up: return 0;
    case core::Status::Down: return 1;
    case core::Status::Unstable: return 2;
    default: return 3;
  }
}

static int urgency(core::Status s) {
  switch (s) {
    case core::Status::Down: return 0;
    case core::Status::Unstable: return 1;
    case core::Status::Unknown: return 2;
    default: return 3;
  }
}

// Only when it changed: setting a text always redraws it.
static void setText(lv_obj_t* label, const std::string& text) {
  if (text != lv_label_get_text(label)) lv_label_set_text(label, text.c_str());
}

static void setColor(lv_obj_t* obj, uint32_t color) {
  lv_color_t c = lv_color_hex(color);
  if (!lv_color_eq(lv_obj_get_style_bg_color(obj, LV_PART_MAIN), c))
    lv_obj_set_style_bg_color(obj, c, 0);
}

static void setHidden(lv_obj_t* obj, bool hidden) {
  if (lv_obj_has_flag(obj, LV_OBJ_FLAG_HIDDEN) == hidden) return;
  if (hidden) {
    lv_obj_add_flag(obj, LV_OBJ_FLAG_HIDDEN);
  } else {
    lv_obj_remove_flag(obj, LV_OBJ_FLAG_HIDDEN);
  }
}

static lv_obj_t* box(lv_obj_t* parent, int x, int y, int w, int h) {
  lv_obj_t* o = lv_obj_create(parent);
  lv_obj_remove_style_all(o);
  lv_obj_set_pos(o, x, y);
  lv_obj_set_size(o, w, h);
  lv_obj_remove_flag(o, LV_OBJ_FLAG_SCROLLABLE);
  return o;
}

static lv_obj_t* label(lv_obj_t* parent, const lv_font_t* font, uint32_t color, int x, int y, int w) {
  lv_obj_t* o = lv_label_create(parent);
  lv_obj_set_style_text_font(o, font, 0);
  lv_obj_set_style_text_color(o, lv_color_hex(color), 0);
  lv_obj_set_pos(o, x, y);
  if (w > 0) {
    lv_obj_set_width(o, w);
    lv_label_set_long_mode(o, LV_LABEL_LONG_MODE_DOTS);
    lv_obj_set_height(o, lv_font_get_line_height(font));
  }
  lv_label_set_text(o, "");
  return o;
}

// The mark holds only coverage; the colour comes from the style.
static lv_obj_t* logo(lv_obj_t* parent, const uint8_t* pixels, size_t bytes, int size, int x, int y) {
  auto* image = new lv_image_dsc_t();  // LVGL keeps the pointer
  image->header.magic = LV_IMAGE_HEADER_MAGIC;
  image->header.cf = LV_COLOR_FORMAT_A8;
  image->header.w = size;
  image->header.h = size;
  image->header.stride = size;
  image->data_size = bytes;
  image->data = pixels;
  lv_obj_t* o = lv_image_create(parent);
  lv_image_set_src(o, image);
  lv_obj_set_style_image_recolor(o, lv_color_hex(BLACK), 0);
  lv_obj_set_style_image_recolor_opa(o, LV_OPA_COVER, 0);
  lv_obj_set_pos(o, x, y);
  return o;
}

// Shown while the board starts.
static void splash(lv_obj_t* root) {
  static const int SIZE = 180;
  lv_obj_t* view = box(root, 0, 0, screen::WIDTH, screen::HEIGHT);
  logo(view, LOGO_180, sizeof LOGO_180, SIZE, (screen::WIDTH - SIZE) / 2, 150);
  lv_obj_t* name = label(view, &lv_font_montserrat_48, BLACK, 0, 350, screen::WIDTH);
  lv_obj_set_style_text_align(name, LV_TEXT_ALIGN_CENTER, 0);
  lv_label_set_text(name, "OnePing");
  lv_obj_t* version = label(view, &lv_font_montserrat_16, GRAY, 0, 420, screen::WIDTH);
  lv_obj_set_style_text_align(version, LV_TEXT_ALIGN_CENTER, 0);
  lv_label_set_text(version, "v" AGENT_VERSION);
  lv_refr_now(nullptr);
  screen::backlight(100);
  vTaskDelay(pdMS_TO_TICKS(2000));
  lv_obj_delete(view);
}

static lv_obj_t* dot(lv_obj_t* parent, int x, int y) {
  lv_obj_t* o = box(parent, x, y, 14, 14);
  lv_obj_set_style_radius(o, LV_RADIUS_CIRCLE, 0);
  lv_obj_set_style_bg_opa(o, LV_OPA_COVER, 0);
  lv_obj_set_style_bg_color(o, lv_color_hex(NONE), 0);
  lv_obj_remove_flag(o, LV_OBJ_FLAG_CLICKABLE);  // a tap on it is for the card
  return o;
}

static void buildHeader(lv_obj_t* root) {
  lv_obj_t* bar = box(root, 0, 0, screen::WIDTH, 72);
  lv_obj_set_style_border_width(bar, 1, 0);
  lv_obj_set_style_border_side(bar, LV_BORDER_SIDE_BOTTOM, 0);
  lv_obj_set_style_border_color(bar, lv_color_hex(LINE), 0);
  logo(bar, LOGO_48, sizeof LOGO_48, 48, MARGIN, 12);
  lv_obj_t* brand = label(bar, &lv_font_montserrat_28, BLACK, 84, 18, 0);
  lv_label_set_text(brand, "OnePing");
  title = label(bar, &lv_font_montserrat_20, GRAY, 232, 25, 380);
  network = label(bar, &lv_font_montserrat_16, GRAY, 620, 28, 220);
  lv_obj_set_style_text_align(network, LV_TEXT_ALIGN_RIGHT, 0);
  apiDot = dot(bar, 868, 30);
  apiText = label(bar, &lv_font_montserrat_16, BLACK, 890, 28, 120);
}

static lv_obj_t* textButton(lv_obj_t* parent, const char* text, lv_event_cb_t onClick) {
  lv_obj_t* o = lv_button_create(parent);
  lv_obj_set_style_bg_color(o, lv_color_white(), 0);
  lv_obj_set_style_border_width(o, 1, 0);
  lv_obj_set_style_border_color(o, lv_color_hex(NONE), 0);
  lv_obj_set_style_shadow_width(o, 0, 0);
  lv_obj_set_style_text_color(o, lv_color_hex(BLACK), 0);
  lv_obj_add_event_cb(o, onClick, LV_EVENT_CLICKED, nullptr);
  lv_obj_t* l = lv_label_create(o);
  lv_label_set_text(l, text);
  lv_obj_center(l);
  return o;
}

// Not connected yet: the user scans the QR code or types the ID code on the OnePing dashboard.
static void buildQr(lv_obj_t* root) {
  static const int SIZE = 420;
  qrView = box(root, 0, 73, screen::WIDTH, screen::HEIGHT - 73);
  qrCode = lv_qrcode_create(qrView);
  lv_qrcode_set_size(qrCode, SIZE);
  lv_obj_set_pos(qrCode, 48, 50);
  qrWait = label(qrView, &lv_font_montserrat_20, GRAY, 48, 230, SIZE);
  lv_label_set_long_mode(qrWait, LV_LABEL_LONG_MODE_WRAP);
  lv_obj_set_height(qrWait, LV_SIZE_CONTENT);

  static const int X = 530, W = 460;
  lv_label_set_text(label(qrView, &lv_font_montserrat_40, BLACK, X, 50, 0), "Connect to OnePing");
  lv_label_set_text(label(qrView, &lv_font_montserrat_20, GRAY, X, 122, 0), "Scan the QR code with your phone");
  lv_label_set_text(label(qrView, &lv_font_montserrat_20, GRAY, X, 154, 0), "or enter this ID code on the dashboard:");
  lv_obj_t* frame = box(qrView, X, 206, W - 20, 120);
  lv_obj_set_style_radius(frame, 10, 0);
  lv_obj_set_style_border_width(frame, 2, 0);
  lv_obj_set_style_border_color(frame, lv_color_hex(BLACK), 0);
  idCode = lv_label_create(frame);
  lv_obj_set_style_text_font(idCode, &lv_font_montserrat_48, 0);
  lv_obj_set_style_text_letter_space(idCode, 4, 0);
  lv_label_set_text(idCode, "");
  lv_obj_center(idCode);
  lv_label_set_text(label(qrView, &lv_font_montserrat_16, GRAY, X, 350, 0), "Sites  >  Connect a board");
  qrHint = label(qrView, &lv_font_montserrat_16, GRAY, X, 430, W);
  lv_label_set_long_mode(qrHint, LV_LABEL_LONG_MODE_WRAP);
  lv_obj_set_height(qrHint, LV_SIZE_CONTENT);
}

static void refreshMain(const syncer::View& v);

// Shows only the devices with one status; -1 = all.
static void setFilter(int card) {
  filter = card;
  for (int i = 0; i < 4; i++) {
    const bool on = i == filter;
    lv_obj_set_style_border_width(cards[i], on ? 3 : 1, 0);
    lv_obj_set_style_border_color(cards[i], lv_color_hex(on ? BLACK : LINE), 0);
    lv_obj_set_style_bg_opa(cards[i], on ? LV_OPA_COVER : LV_OPA_TRANSP, 0);
  }
  lv_obj_scroll_to_y(list, 0, LV_ANIM_OFF);
  refreshMain(syncer::view());
}

static void closeDialog() {
  if (!dialog) return;
  lv_obj_delete_async(dialog);  // called from its own buttons
  dialog = nullptr;
  dialogClosedAt = millis();
}

// A white panel over the dimmed screen; the caller fills it.
static lv_obj_t* openDialog(const char* heading, int height) {
  static const int W = 640;
  closeDialog();
  dialog = box(lv_layer_top(), 0, 0, screen::WIDTH, screen::HEIGHT);
  lv_obj_set_style_bg_color(dialog, lv_color_hex(BLACK), 0);
  lv_obj_set_style_bg_opa(dialog, LV_OPA_50, 0);
  lv_obj_t* panel = box(dialog, (screen::WIDTH - W) / 2, (screen::HEIGHT - height) / 2, W, height);
  lv_obj_set_style_bg_color(panel, lv_color_white(), 0);
  lv_obj_set_style_bg_opa(panel, LV_OPA_COVER, 0);
  lv_obj_set_style_radius(panel, 12, 0);
  lv_label_set_text(label(panel, &lv_font_montserrat_28, BLACK, 28, 24, 0), heading);
  return panel;
}

static lv_obj_t* dialogButton(lv_obj_t* panel, const char* text, int x, int y, int w, lv_event_cb_t onClick) {
  lv_obj_t* o = textButton(panel, text, onClick);
  lv_obj_set_pos(o, x, y);
  lv_obj_set_size(o, w, 52);
  lv_obj_set_style_text_font(o, &lv_font_montserrat_20, 0);
  return o;
}

static void paintRed(lv_obj_t* button, bool filled) {
  lv_obj_set_style_border_color(button, lv_color_hex(RED), 0);
  lv_obj_set_style_text_color(button, filled ? lv_color_white() : lv_color_hex(RED), 0);
  if (filled) lv_obj_set_style_bg_color(button, lv_color_hex(RED), 0);
}

static void askDisconnect() {
  lv_obj_t* panel = openDialog("Disconnect this board?", 290);
  lv_obj_t* text = label(panel, &lv_font_montserrat_20, GRAY, 28, 76, 584);
  lv_label_set_long_mode(text, LV_LABEL_LONG_MODE_WRAP);
  lv_obj_set_height(text, LV_SIZE_CONTENT);
  lv_label_set_text(text, ("It stops monitoring " + agent::config().siteName +
                           " and shows a new QR code. The site goes offline until a board or PC is "
                           "connected to it again.").c_str());
  dialogButton(panel, "Cancel", 28, 210, 280, [](lv_event_t*) { closeDialog(); });
  paintRed(dialogButton(panel, "Disconnect", 332, 210, 280, [](lv_event_t*) {
    closeDialog();
    syncer::requestDisconnect();
  }), true);
}

static void openSettings() {
  const Settings s = settings::get();
  lv_obj_t* panel = openDialog("Settings", 400);
  dialogButton(panel, "Close", 502, 16, 110, [](lv_event_t*) { closeDialog(); });

  lv_label_set_text(label(panel, &lv_font_montserrat_20, BLACK, 28, 100, 0), "Double tap");
  lv_label_set_text(label(panel, &lv_font_montserrat_16, GRAY, 28, 130, 0),
                    "Tap the screen twice to turn it off, twice again to turn it on.");
  lv_obj_t* toggle = lv_switch_create(panel);
  lv_obj_set_pos(toggle, 542, 104);
  lv_obj_set_size(toggle, 70, 38);
  lv_obj_set_style_bg_color(toggle, lv_color_hex(BLACK), LV_PART_INDICATOR | LV_STATE_CHECKED);
  if (s.doubleTap) lv_obj_add_state(toggle, LV_STATE_CHECKED);
  lv_obj_add_event_cb(toggle, [](lv_event_t* e) {
    settings::saveDoubleTap(lv_obj_has_state(lv_event_get_target_obj(e), LV_STATE_CHECKED));
  }, LV_EVENT_VALUE_CHANGED, nullptr);

  lv_label_set_text(label(panel, &lv_font_montserrat_20, BLACK, 28, 184, 0), "This board's web page");
  lv_label_set_text(label(panel, &lv_font_montserrat_16, GRAY, 28, 214, 584),
                    net::ip() ? ("http://" + core::ipv4ToString(net::ip())).c_str() : "No network");
  lv_label_set_text(label(panel, &lv_font_montserrat_16, GRAY, 28, 240, 584),
                    s.generatedPassword ? ("User  admin     Password  " + s.adminPassword).c_str()
                                        : "User  admin     Password  the one you chose");

  paintRed(dialogButton(panel, "Disconnect", 28, 316, 584, [](lv_event_t*) { askDisconnect(); }), false);
}

// Two taps anywhere: screen off or on. Not on an open dialog, where they belong to its buttons.
static void checkDoubleTap() {
  if (!screen::doubleTapped()) return;
  if (screen::asleep()) {
    screen::sleep(false);
    lv_display_trigger_activity(nullptr);
  } else if (settings::get().doubleTap && !dialog && millis() - dialogClosedAt > 1000) {
    screen::sleep(true);
  }
}

static void buildMain(lv_obj_t* root) {
  mainView = box(root, 0, 73, screen::WIDTH, screen::HEIGHT - 73);
  static const char* const NAMES[] = {"UP", "DOWN", "UNSTABLE", "UNKNOWN"};
  static const uint32_t COLORS[] = {GREEN, RED, AMBER, NONE};
  for (int i = 0; i < 4; i++) {
    lv_obj_t* card = box(mainView, MARGIN + i * 248, 16, 232, 96);
    lv_obj_set_style_radius(card, 10, 0);
    lv_obj_set_style_border_width(card, 1, 0);
    lv_obj_set_style_border_color(card, lv_color_hex(LINE), 0);
    lv_obj_set_style_bg_color(card, lv_color_hex(SOFT), 0);
    // Tap: only these devices; tap again: all.
    lv_obj_add_event_cb(card, [](lv_event_t* e) {
      const int tapped = static_cast<int>(reinterpret_cast<intptr_t>(lv_event_get_user_data(e)));
      setFilter(tapped == filter ? -1 : tapped);
    }, LV_EVENT_CLICKED, reinterpret_cast<void*>(static_cast<intptr_t>(i)));
    cards[i] = card;
    setColor(dot(card, 18, 20), COLORS[i]);
    lv_label_set_text(label(card, &lv_font_montserrat_16, GRAY, 40, 18, 0), NAMES[i]);
    counts[i] = label(card, &lv_font_montserrat_40, BLACK, 18, 44, 200);
  }
  list = box(mainView, MARGIN, 128, screen::WIDTH - 2 * MARGIN, 350);
  lv_obj_add_flag(list, LV_OBJ_FLAG_SCROLLABLE);
  lv_obj_set_scroll_dir(list, LV_DIR_VER);
  lv_obj_set_style_border_width(list, 1, 0);
  lv_obj_set_style_border_color(list, lv_color_hex(LINE), 0);
  lv_obj_set_style_radius(list, 10, 0);
  empty = label(mainView, &lv_font_montserrat_20, GRAY, MARGIN + 20, 148, 900);
  footer = label(mainView, &lv_font_montserrat_16, GRAY, MARGIN, 494, 820);
  lv_obj_t* open = textButton(mainView, "Settings", [](lv_event_t*) { openSettings(); });
  lv_obj_set_pos(open, 870, 484);
  lv_obj_set_size(open, 130, 38);
}

static void addRow() {
  static const int HEIGHT = 50;
  Row r;
  r.box = box(list, 0, static_cast<int>(rows.size()) * HEIGHT, 974, HEIGHT);
  lv_obj_set_style_border_width(r.box, 1, 0);
  lv_obj_set_style_border_side(r.box, LV_BORDER_SIDE_BOTTOM, 0);
  lv_obj_set_style_border_color(r.box, lv_color_hex(SOFT), 0);
  r.dot = dot(r.box, 18, 17);
  r.name = label(r.box, &lv_font_montserrat_20, BLACK, 48, 13, 460);
  r.address = label(r.box, &lv_font_montserrat_16, GRAY, 520, 16, 250);
  r.state = label(r.box, &lv_font_montserrat_16, BLACK, 780, 16, 170);
  lv_obj_set_style_text_align(r.state, LV_TEXT_ALIGN_RIGHT, 0);
  rows.push_back(r);
}

static std::string ago(int64_t atMs) {
  if (atMs <= 0 || !timebase::valid()) return "never";
  const int64_t sec = std::max<int64_t>(0, (timebase::nowMs() - atMs) / 1000);
  if (sec < 90) return std::to_string(sec) + " s ago";
  return std::to_string(sec / 60) + " min ago";
}

static void refreshQr(const syncer::View& v) {
  static std::string shown;
  if (v.pairUrl != shown) {
    shown = v.pairUrl;
    if (!shown.empty()) lv_qrcode_update(qrCode, shown.data(), shown.size());
  }
  setHidden(qrCode, shown.empty());
  setHidden(qrWait, !shown.empty());
  setText(idCode, v.pairCode.empty() ? "----  ----" : v.pairCode);
  setText(qrWait, !net::online()          ? "Plug in the LAN cable"
                  : !v.pairError.empty()  ? "No QR code: " + v.pairError
                                          : "Getting the QR code...");
  // Compared with what the phone shows before connecting; also why it was disconnected.
  setText(qrHint, !v.message.empty() ? v.message
                                     : "This board:  " + net::hostname() + "   " +
                                           (net::ip() ? core::ipv4ToString(net::ip()) : ""));
}

static void refreshMain(const syncer::View& v) {
  std::vector<agent::Device> devices = agent::devices();
  size_t n[4] = {};
  for (const agent::Device& d : devices) n[cardOf(d.state.status)]++;
  for (int i = 0; i < 4; i++) setText(counts[i], std::to_string(n[i]));

  const bool none = devices.empty();
  if (filter >= 0) {
    devices.erase(std::remove_if(devices.begin(), devices.end(),
                                 [](const agent::Device& d) { return cardOf(d.state.status) != filter; }),
                  devices.end());
  }
  // Problems first; the rest keeps the site's order.
  std::stable_sort(devices.begin(), devices.end(), [](const agent::Device& a, const agent::Device& b) {
    return urgency(a.state.status) < urgency(b.state.status);
  });
  while (rows.size() < devices.size()) addRow();
  for (size_t i = 0; i < rows.size(); i++) {
    setHidden(rows[i].box, i >= devices.size());
    if (i >= devices.size()) continue;
    const agent::Device& d = devices[i];
    setColor(rows[i].dot, statusColor(d.state.status));
    setText(rows[i].name, d.name);
    setText(rows[i].address, d.address);
    std::string state = core::statusName(d.state.status);
    if (d.state.status != core::Status::Down && d.state.latencyMs >= 0)
      state += "  " + std::to_string(d.state.latencyMs) + " ms";
    setText(rows[i].state, state);
  }
  setHidden(empty, !devices.empty());
  static const char* const NO_MATCH[] = {"No device is up.", "No device is down.", "No device is unstable.",
                                         "No device is unknown."};
  setText(empty, none || filter < 0 ? "No devices yet. Add them on the OnePing dashboard." : NO_MATCH[filter]);

  std::string text = "v" AGENT_VERSION "   |   last sync " + ago(v.lastSyncAt);
  const size_t waiting = event_queue::pending();
  if (waiting) text += "   |   " + std::to_string(waiting) + " events waiting";
  if (v.updatePercent >= 0) text = "Installing new firmware: " + std::to_string(v.updatePercent) + "%";
  if (!v.connected && !v.message.empty()) text += "   |   " + v.message;
  if (filter >= 0) text += "   |   tap the box again to show all";
  setText(footer, text);
}

static void refresh(lv_timer_t*) {
  const bool registered = settings::get().registered();
  const syncer::View v = syncer::view();
  setText(title, registered ? agent::config().siteName : net::hostname());
  const std::string ip = net::ip() ? core::ipv4ToString(net::ip()) : "";
  const std::string link = net::linkName();
  setText(network, ip.empty() ? "No network" : (link == "lan" ? "LAN  " : "WiFi  ") + ip);
  setColor(apiDot, !registered ? NONE : v.connected ? GREEN : RED);
  setText(apiText, !registered ? "Not set up" : v.connected ? "Online" : "Offline");
  setHidden(qrView, registered);
  setHidden(mainView, !registered);
  if (lv_display_get_inactive_time(nullptr) < 2000) syncer::userIsHere();
  // Left open: the password must not stay on the screen, and Disconnect not one tap away.
  if (dialog && (!registered || lv_display_get_inactive_time(nullptr) > FILTER_TIMEOUT_MS)) closeDialog();
  if (registered) {
    if (filter >= 0 && lv_display_get_inactive_time(nullptr) > FILTER_TIMEOUT_MS) setFilter(-1);
    refreshMain(v);
  } else {
    refreshQr(v);
  }
}

void task(void*) {
  if (!screen::begin()) {
    Serial.println("screen: not used");
    vTaskDelete(nullptr);
    return;
  }
  lv_obj_t* root = lv_screen_active();
  lv_obj_set_style_bg_color(root, lv_color_white(), 0);
  lv_obj_remove_flag(root, LV_OBJ_FLAG_SCROLLABLE);
  splash(root);
  buildHeader(root);
  buildQr(root);
  buildMain(root);
  refresh(nullptr);
  lv_timer_create(refresh, 1000, nullptr);
  for (;;) {
    const uint32_t wait = lv_timer_handler();
    checkDoubleTap();
    vTaskDelay(pdMS_TO_TICKS(std::clamp<uint32_t>(wait, 5, 50)));
  }
}

}  // namespace ui
#endif
