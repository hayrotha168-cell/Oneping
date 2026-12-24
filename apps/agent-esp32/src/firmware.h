#pragma once
#include <functional>
#include <string>

// New firmware from the dashboard's Force update. The board keeps the old one in its other slot and
// goes back to it when the new one cannot connect (confirmWhenGood).
namespace firmware {

struct Offer {
  std::string url;
  std::string sha256;
  size_t size = 0;
};

// Downloads, checks and selects the image; "" = restart now to use it, else what went wrong.
std::string install(const Offer& offer, const std::function<void(int percent)>& progress);

void confirm();          // this firmware works: keep it
void confirmWhenGood();  // call from loop()

}  // namespace firmware
