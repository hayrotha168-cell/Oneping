#include "firmware.h"

#include <Arduino.h>
#include <HTTPClient.h>
#include <Update.h>
#include <WiFiClientSecure.h>
#include <esp_ota_ops.h>
#include <mbedtls/sha256.h>
#include <netutil.h>

#include <algorithm>
#include <atomic>
#include <memory>
#include <vector>

#include "net.h"
#include "roots.h"
#include "settings.h"
#include "sync.h"
#include "timebase.h"

namespace firmware {

static const int MAX_TRIES = 3;
static const int64_t STALLED_MS = 20 * 1000;
static const int64_t GOOD_AFTER_MS = 60 * 1000;
static const int64_t GIVE_UP_AFTER_MS = 10 * 60 * 1000;

static std::atomic<bool> confirmed{false};  // set from loop() and the sync task

static std::string hex(const uint8_t* data, size_t size) {
  static const char DIGITS[] = "0123456789abcdef";
  std::string out;
  for (size_t i = 0; i < size; i++) {
    out += DIGITS[data[i] >> 4];
    out += DIGITS[data[i] & 15];
  }
  return out;
}

// Writes the body to the other slot; "" when it is complete and its checksum is right.
static std::string download(HTTPClient& http, const Offer& offer,
                            const std::function<void(int)>& progress) {
  if (!Update.begin(offer.size)) return Update.errorString();
  mbedtls_sha256_context sha;
  mbedtls_sha256_init(&sha);
  mbedtls_sha256_starts(&sha, 0);
  std::vector<uint8_t> buffer(8192);
  NetworkClient* in = http.getStreamPtr();
  size_t done = 0;
  int64_t dataAt = timebase::uptimeMs();
  std::string error;
  while (done < offer.size) {
    const int waiting = in->available();
    if (waiting <= 0) {
      if (!in->connected() || timebase::uptimeMs() - dataAt > STALLED_MS) {
        error = "the download stopped";
        break;
      }
      delay(5);
      continue;
    }
    const size_t want = std::min({buffer.size(), offer.size - done, static_cast<size_t>(waiting)});
    const int got = in->read(buffer.data(), want);
    if (got <= 0) continue;
    dataAt = timebase::uptimeMs();
    mbedtls_sha256_update(&sha, buffer.data(), got);
    if (Update.write(buffer.data(), got) != static_cast<size_t>(got)) {
      error = Update.errorString();
      break;
    }
    done += got;
    progress(static_cast<int>(done * 100 / offer.size));
  }
  uint8_t digest[32];
  mbedtls_sha256_finish(&sha, digest);
  mbedtls_sha256_free(&sha);
  if (error.empty() && hex(digest, sizeof digest) != offer.sha256) error = "wrong checksum";
  if (!error.empty()) {
    Update.abort();
    return error;
  }
  return Update.end() ? "" : Update.errorString();
}

std::string install(const Offer& offer, const std::function<void(int)>& progress) {
  // Only from the server this board is connected to.
  const std::string base = settings::get().apiUrl;
  if (offer.url.compare(0, base.size() + 1, base + "/") != 0) return "unexpected download address";
  if (offer.sha256.size() != 64 || !offer.size) return "incomplete offer";
  // An image that was installed but did not last (the board went back) is not tried forever.
  if (settings::firmwareTries(offer.sha256) >= MAX_TRIES) return "this version failed before";

  std::unique_ptr<NetworkClient> client;
  if (core::parseApiUrl(base).tls) {
    auto* tls = new NetworkClientSecure();
    tls->setCACert(ROOT_CERTS);
    tls->setHandshakeTimeout(20);
    client.reset(tls);
  } else {
    client.reset(new NetworkClient());
  }
  HTTPClient http;
  http.setReuse(false);
  http.setConnectTimeout(10000);
  http.setTimeout(15000);
  if (!http.begin(*client, offer.url.c_str())) return "bad address";
  const int code = http.GET();
  std::string error;
  if (code != 200) {
    error = "download failed: " + std::to_string(code);
  } else if (http.getSize() != static_cast<int>(offer.size)) {
    error = "wrong size";
  } else {
    error = download(http, offer, progress);
  }
  http.end();
  if (error.empty()) settings::countFirmwareTry(offer.sha256);
  return error;
}

void confirm() {
  if (confirmed) return;
  confirmed = true;
  esp_ota_mark_app_valid_cancel_rollback();
}

static bool onTrial() {
  esp_ota_img_states_t state;
  return esp_ota_get_state_partition(esp_ota_get_running_partition(), &state) == ESP_OK &&
         state == ESP_OTA_IMG_PENDING_VERIFY;
}

void confirmWhenGood() {
  if (confirmed) return;
  const int64_t up = timebase::uptimeMs();
  if (up < GOOD_AFTER_MS) return;
  // A connected board must reach OnePing; one without a site only needs the network.
  if (settings::get().registered() ? syncer::view().connected : net::online()) return confirm();
  if (up < GIVE_UP_AFTER_MS) return;
  if (!onTrial()) {
    confirmed = true;  // not new: just offline
    return;
  }
  Serial.println("the new firmware cannot connect: going back to the previous one");
  esp_ota_mark_app_invalid_rollback_and_reboot();
}

}  // namespace firmware
