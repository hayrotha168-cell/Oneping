// OnePing agent for the WT32-ETH01 and the ESP32-P4-Function-EV-Board. See README.md.
#include <Arduino.h>
#include <LittleFS.h>

#include "agent.h"
#include "board.h"
#include "event_queue.h"
#include "firmware.h"
#include "net.h"
#include "settings.h"
#include "sync.h"
#include "timebase.h"
#include "ui.h"
#include "version.h"
#include "web.h"

static const int64_t STUCK_AFTER_MS = 20 * 60 * 1000;

// New firmware counts as good only once it connected (firmware::confirmWhenGood); until then a
// restart goes back to the previous one.
extern "C" bool verifyRollbackLater() { return true; }

// Hold RESET_PIN (board.h) to GND for 5 s at power-on to erase all settings (forgotten page password).
static bool resetRequested() {
  pinMode(RESET_PIN, INPUT_PULLUP);
  delay(10);
  for (int i = 0; i < 50; i++) {
    if (digitalRead(RESET_PIN) == HIGH) return false;
    delay(100);
  }
  return true;
}

void setup() {
  Serial.begin(115200);
  Serial.printf("\nOnePing agent %s\n", AGENT_VERSION);
  if (!LittleFS.begin(true)) log_e("no file system: events are lost while the board is offline");
  settings::begin();
  if (resetRequested()) {
    settings::factoryReset();
    Serial.println("all settings erased");
  }
  event_queue::begin();
  if (settings::get().registered()) agent::begin();
  net::begin();
  timebase::begin();
  web::begin();
  xTaskCreatePinnedToCore(agent::pingTask, "ping", 8192, nullptr, 2, nullptr, 1);
  xTaskCreatePinnedToCore(syncer::task, "sync", 14336, nullptr, 1, nullptr, 0);
#if HAS_SCREEN
  xTaskCreatePinnedToCore(ui::task, "ui", 16384, nullptr, 1, nullptr, 1);
#endif
}

void loop() {
  net::loop();
  web::loop();

  firmware::confirmWhenGood();
  // It runs unattended: if a task hangs, start again. The queue and states are on flash.
  const int64_t now = timebase::uptimeMs();
  if (now - agent::lastRoundAt() > STUCK_AFTER_MS || now - syncer::lastPassAt() > STUCK_AFTER_MS) {
    Serial.println("a task is stuck: restarting");
    ESP.restart();
  }
  delay(5);
}
