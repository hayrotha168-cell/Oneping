#pragma once
#include <cstdint>
#include <string>

// Everything that talks to the API runs in one task, so there is only one TLS connection at a time.
namespace syncer {

struct View {
  bool connected = false;
  bool registering = false;
  std::string message;  // last error, or why the agent was reset
  int64_t lastSyncAt = 0;
  std::string pairUrl;    // shown as a QR code; "" = none (yet)
  std::string pairCode;   // the same code to type, ABCD-2345
  std::string pairError;  // why there is no code
  int updatePercent = -1;  // downloading new firmware; -1 = not
};

void task(void*);
void requestRegister(const std::string& apiUrl, const std::string& installKey);
void requestDisconnect();  // leave the site: forget the token and show a new QR code
void userIsHere();  // someone touched the screen: look more often whether the QR code was scanned
View view();
int64_t lastPassAt();  // uptime ms, for the watchdog

}  // namespace syncer
