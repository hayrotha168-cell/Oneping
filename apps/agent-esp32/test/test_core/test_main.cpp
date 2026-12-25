// Logic tests on the PC: pio test -e native. The rule tests mirror pinger.rs.
#include <ArduinoJson.h>
#include <monitor.h>
#include <netutil.h>
#include <payload.h>
#include <tap.h>
#include <unity.h>

#include <cstring>

using namespace core;

static Rules plain() {
  Rules r;
  r.threshold = 3;
  return r;
}
static Rules unstable() {
  Rules r;
  r.threshold = 5;
  r.window = 5;
  r.unstableFails = 2;
  return r;
}
static void expectKind(EventKind want, const Transition& got) {
  TEST_ASSERT_EQUAL_INT(static_cast<int>(want), static_cast<int>(got.kind));
}

void setUp() {}
void tearDown() {}

static void goes_down_only_after_threshold() {
  DeviceState s;
  expectKind(EventKind::None, s.apply(-1, plain(), 1000));
  expectKind(EventKind::None, s.apply(-1, plain(), 2000));
  expectKind(EventKind::Down, s.apply(-1, plain(), 3000));
  expectKind(EventKind::None, s.apply(-1, plain(), 4000));
  TEST_ASSERT_TRUE(s.status == Status::Down);
}

static void success_resets_the_count() {
  DeviceState s;
  s.apply(-1, plain(), 1);
  s.apply(-1, plain(), 2);
  expectKind(EventKind::None, s.apply(5, plain(), 3));
  s.apply(-1, plain(), 4);
  expectKind(EventKind::None, s.apply(-1, plain(), 5));
  TEST_ASSERT_TRUE(s.status == Status::Up);
}

static void up_after_down_has_downtime() {
  DeviceState s;
  for (int t = 0; t < 3; t++) s.apply(-1, plain(), 1000 + t * 1000);
  const Transition up = s.apply(7, plain(), 3000 + 4320000);
  expectKind(EventKind::Up, up);
  TEST_ASSERT_EQUAL_INT(4320, static_cast<int>(up.downtimeSec));
  TEST_ASSERT_EQUAL_INT(7, up.latencyMs);
  expectKind(EventKind::None, s.apply(7, plain(), 5000000));
}

static void restored_outage_recovers_without_new_down() {
  DeviceState s;
  s.status = Status::Down;
  s.downSince = 10000;
  for (int i = 0; i < 5; i++) expectKind(EventKind::None, s.apply(-1, plain(), 20000));
  const Transition up = s.apply(2, plain(), 70000);
  expectKind(EventKind::Up, up);
  TEST_ASSERT_EQUAL_INT(60, static_cast<int>(up.downtimeSec));
}

static void threshold_zero_is_one() {
  Rules r = plain();
  r.threshold = 0;
  DeviceState s;
  expectKind(EventKind::Down, s.apply(-1, r, 1));
}

static void two_of_five_then_answer_is_unstable() {
  DeviceState s;
  for (int t = 0; t < 3; t++) expectKind(EventKind::None, s.apply(1, unstable(), t));
  expectKind(EventKind::None, s.apply(-1, unstable(), 3));
  expectKind(EventKind::None, s.apply(-1, unstable(), 4));
  expectKind(EventKind::Unstable, s.apply(9, unstable(), 5));
  for (int t = 6; t < 9; t++) expectKind(EventKind::None, s.apply(1, unstable(), t));
  const Transition up = s.apply(1, unstable(), 9);
  expectKind(EventKind::Up, up);
  TEST_ASSERT_EQUAL_INT(-1, static_cast<int>(up.downtimeSec));
}

static void one_lost_ping_is_fine() {
  DeviceState s;
  s.apply(1, unstable(), 0);
  s.apply(-1, unstable(), 1);
  expectKind(EventKind::None, s.apply(1, unstable(), 2));
  TEST_ASSERT_TRUE(s.status == Status::Up);
}

static void outage_skips_unstable() {
  DeviceState s;
  s.apply(1, unstable(), 0);
  for (int t = 1; t < 5; t++) expectKind(EventKind::None, s.apply(-1, unstable(), t * 1000));
  expectKind(EventKind::Down, s.apply(-1, unstable(), 5000));
  expectKind(EventKind::Up, s.apply(2, unstable(), 65000));
  expectKind(EventKind::None, s.apply(2, unstable(), 66000));
  TEST_ASSERT_TRUE(s.status == Status::Up);
}

static void unstable_can_go_down() {
  DeviceState s;
  for (int r : {1, -1, -1, 1}) s.apply(r, unstable(), 1);
  TEST_ASSERT_TRUE(s.status == Status::Unstable);
  for (int i = 0; i < 4; i++) expectKind(EventKind::None, s.apply(-1, unstable(), 1));
  expectKind(EventKind::Down, s.apply(-1, unstable(), 2));
}

static void scan_ranges() {
  ScanRange r = parseScanRange("192.168.1.77/24");
  TEST_ASSERT_TRUE(r.ok);
  TEST_ASSERT_EQUAL_STRING("192.168.1.1", ipv4ToString(r.first).c_str());
  TEST_ASSERT_EQUAL_STRING("192.168.1.254", ipv4ToString(r.last).c_str());
  TEST_ASSERT_EQUAL_STRING("192.168.1.0/24", r.network.c_str());
  r = parseScanRange(" 192.168.1.10 - 50 ");
  TEST_ASSERT_TRUE(r.ok);
  TEST_ASSERT_EQUAL_UINT32(41, r.last - r.first + 1);
  r = parseScanRange("10.0.0.1-10.0.0.9");
  TEST_ASSERT_TRUE(r.ok);
  TEST_ASSERT_EQUAL_UINT32(9, r.last - r.first + 1);
  r = parseScanRange("10.0.0.5");
  TEST_ASSERT_TRUE(r.ok && r.first == r.last);
  TEST_ASSERT_TRUE(parseScanRange("10.0.0.0/22").ok);
  for (const char* bad : {"", "8.8.8.8", "10.0.0.0/21", "10.0.0.0/0", "10.0.0.9-3", "1.2.3", "x",
                          "10.0.0.1-300", "10.0.0.256", "10.0.0.0/33", "10.0.0.1.5"})
    TEST_ASSERT_FALSE_MESSAGE(parseScanRange(bad).ok, bad);
}

static void own_network_is_cut_to_24() {
  uint32_t ip, mask;
  parseIpv4("10.5.6.7", ip);
  parseIpv4("255.0.0.0", mask);
  TEST_ASSERT_EQUAL_STRING("10.5.6.0/24", ownNetwork(ip, mask).network.c_str());
  parseIpv4("255.255.254.0", mask);
  TEST_ASSERT_EQUAL_STRING("10.5.6.0/23", ownNetwork(ip, mask).network.c_str());
}

static void api_urls() {
  ApiUrl u = parseApiUrl(" https://oneping.1dev.biz/ ");
  TEST_ASSERT_TRUE(u.ok && u.tls && u.port == 443);
  TEST_ASSERT_EQUAL_STRING("oneping.1dev.biz", u.host.c_str());
  TEST_ASSERT_EQUAL_STRING("https://oneping.1dev.biz", u.base.c_str());
  u = parseApiUrl("http://192.168.1.5:8787");
  TEST_ASSERT_TRUE(u.ok && !u.tls && u.port == 8787);
  for (const char* bad : {"", "oneping.1dev.biz", "ftp://x", "http://oneping.1dev.biz",
                          "https://", "https://a b", "https://x:0", "https://x/path"})
    TEST_ASSERT_FALSE_MESSAGE(parseApiUrl(bad).ok, bad);
}

static void uuids_are_v4() {
  uint8_t ff[16];
  memset(ff, 0xFF, 16);
  TEST_ASSERT_EQUAL_STRING("ffffffff-ffff-4fff-bfff-ffffffffffff", uuidV4(ff).c_str());
  TEST_ASSERT_TRUE(isUuid(uuidV4(ff).c_str()));
  TEST_ASSERT_FALSE(isUuid("nope"));
}

static const char* DEV = "00000000-0000-4000-8000-000000000001";

static void bodies_are_valid_json() {
  JsonDocument d;
  TEST_ASSERT_FALSE(deserializeJson(d, registerBody("K\"1\\", "oneping-esp32", "0.1.11-esp32")));
  TEST_ASSERT_EQUAL_STRING("K\"1\\", d["install_key"]);

  TEST_ASSERT_FALSE(deserializeJson(d, pairBody("ab12", "oneping-esp32", "", "0.1.11-esp32")));
  TEST_ASSERT_EQUAL_STRING("ab12", d["secret"]);
  TEST_ASSERT_TRUE(d["local_ip"].isNull());
  TEST_ASSERT_FALSE(deserializeJson(d, pairBody("ab12", "h", "10.0.0.2", "0.1.11-esp32")));
  TEST_ASSERT_EQUAL_STRING("10.0.0.2", d["local_ip"]);

  std::vector<StatusView> st{{DEV, Status::Up, 4}, {DEV, Status::Unknown, -1}};
  TEST_ASSERT_FALSE(deserializeJson(d, heartbeatBody(st, "h", "10.0.0.2", "0.1.11-esp32")));
  TEST_ASSERT_EQUAL_INT(4, d["statuses"][0]["latency_ms"]);
  TEST_ASSERT_TRUE(d["statuses"][1]["latency_ms"].isNull());
  TEST_ASSERT_EQUAL_STRING("unknown", d["statuses"][1]["status"]);

  EventRecord e{};
  strcpy(e.id, DEV);
  strcpy(e.deviceId, DEV);
  e.kind = static_cast<uint8_t>(EventKind::Up);
  e.latencyMs = 3;
  e.downtimeSec = 4320;
  e.occurredAt = 1796838394316LL;
  TEST_ASSERT_TRUE(validEvent(e));
  const std::string body = eventsBody({e});
  TEST_ASSERT_FALSE(deserializeJson(d, body));
  TEST_ASSERT_TRUE(body.find("\"occurred_at\":1796838394316") != std::string::npos);
  TEST_ASSERT_EQUAL_STRING("UP", d["events"][0]["event"]);
  e.kind = 9;
  TEST_ASSERT_FALSE(validEvent(e));

  ScanHost h{};
  parseIpv4("10.0.0.2", h.ip);
  h.hasMac = true;
  h.mac[5] = 0xAB;
  h.latencyMs = -1;
  h.ports = (1u << 4) | (1u << 14);
  TEST_ASSERT_FALSE(deserializeJson(d, scanDoneBody("10.0.0.0/24", {h, h})));
  TEST_ASSERT_EQUAL_STRING("00:00:00:00:00:ab", d["hosts"][0]["mac"]);
  TEST_ASSERT_EQUAL_INT(80, d["hosts"][0]["ports"][0]);
  TEST_ASSERT_EQUAL_INT(37777, d["hosts"][0]["ports"][1]);
  TEST_ASSERT_EQUAL_INT(2, d["hosts"].size());
}

// A tap of 80 ms; returns what the release gave.
static bool tapAt(DoubleTap& t, int x, int y, uint32_t at, uint32_t held = 80) {
  TEST_ASSERT_FALSE(t.update(true, x, y, at));
  TEST_ASSERT_FALSE(t.update(true, x + 3, y, at + held / 2));
  return t.update(false, x + 3, y, at + held);
}

static void double_taps() {
  DoubleTap t;
  TEST_ASSERT_FALSE(tapAt(t, 500, 300, 1000));
  TEST_ASSERT_TRUE(tapAt(t, 510, 290, 1250));
  TEST_ASSERT_FALSE(t.update(false, 0, 0, 1400));
  TEST_ASSERT_FALSE(tapAt(t, 500, 300, 1500));  // a third tap starts again
  TEST_ASSERT_TRUE(tapAt(t, 500, 300, 1700));
  TEST_ASSERT_FALSE(tapAt(t, 500, 300, 5000));
  TEST_ASSERT_FALSE(tapAt(t, 500, 300, 6000));  // too slow
  TEST_ASSERT_FALSE(tapAt(t, 800, 300, 6200));  // another place
  TEST_ASSERT_FALSE(tapAt(t, 800, 300, 6400, 900));  // a long press
  TEST_ASSERT_FALSE(tapAt(t, 800, 300, 7400));
  t.update(true, 100, 100, 8000);  // scrolling twice
  t.update(true, 100, 200, 8050);
  TEST_ASSERT_FALSE(t.update(false, 100, 200, 8100));
  t.update(true, 100, 100, 8200);
  t.update(true, 100, 200, 8250);
  TEST_ASSERT_FALSE(t.update(false, 100, 200, 8300));
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(goes_down_only_after_threshold);
  RUN_TEST(success_resets_the_count);
  RUN_TEST(up_after_down_has_downtime);
  RUN_TEST(restored_outage_recovers_without_new_down);
  RUN_TEST(threshold_zero_is_one);
  RUN_TEST(two_of_five_then_answer_is_unstable);
  RUN_TEST(one_lost_ping_is_fine);
  RUN_TEST(outage_skips_unstable);
  RUN_TEST(unstable_can_go_down);
  RUN_TEST(scan_ranges);
  RUN_TEST(own_network_is_cut_to_24);
  RUN_TEST(api_urls);
  RUN_TEST(uuids_are_v4);
  RUN_TEST(bodies_are_valid_json);
  RUN_TEST(double_taps);
  return UNITY_END();
}
