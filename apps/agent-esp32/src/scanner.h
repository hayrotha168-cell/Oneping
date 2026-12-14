#pragma once
#include <string>

// Network scan asked for on the dashboard (Devices -> Scan network).
namespace scanner {
void start(const std::string& id, const std::string& range);  // ignored while one runs
// A report to POST to /api/agent/scans/:id; false = none waiting.
bool nextReport(std::string& id, std::string& body);
void reportSent();
}  // namespace scanner
