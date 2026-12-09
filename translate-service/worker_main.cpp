// BudgetLife.eu translation worker — a line-mode wrapper around Mozilla's pinned
// bergamot inference engine (mozilla/translations inference/, bergamot
// v0.6.0). The upstream translator_cli.cpp translates exactly one text from
// stdin and exits (re-loading the model for every request); this worker keeps
// the model resident and translates newline-delimited base64 requests, which
// the BudgetLife.eu HTTP sidecar spawns one process per language pair.
//
// Protocol on stdin/stdout (UTF-8, one JSON-ish record per line):
//   request : base64(text)                       empty line -> empty reply
//   response: base64(translation)                order is preserved
// Errors abort the process with a non-zero exit status so the sidecar can
// respawn a clean worker instead of replying with garbage.
#include <algorithm>
#include <cstdint>
#include <future>
#include <iostream>
#include <string>

#include "translator/byte_array_util.h"
#include "translator/parser.h"
#include "translator/response.h"
#include "translator/response_options.h"
#include "translator/service.h"

namespace {

const char kAlphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

std::string b64decode(const std::string &in) {
  std::string out;
  int32_t val = 0;
  int32_t bits = 0;
  for (char c : in) {
    if (c == '=' || c == '\r' || c == '\n') continue;
    const char *p = std::find(kAlphabet, kAlphabet + 64, c);
    if (p == kAlphabet + 64) throw std::runtime_error("invalid base64 input");
    val = (val << 6) + static_cast<int32_t>(p - kAlphabet);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push_back(static_cast<char>((val >> bits) & 0xFF));
    }
  }
  return out;
}

std::string b64encode(const std::string &in) {
  std::string out;
  for (size_t i = 0; i < in.size(); i += 3) {
    uint32_t chunk = static_cast<unsigned char>(in[i]) << 16;
    if (i + 1 < in.size()) chunk |= static_cast<unsigned char>(in[i + 1]) << 8;
    if (i + 2 < in.size()) chunk |= static_cast<unsigned char>(in[i + 2]);
    out.push_back(kAlphabet[(chunk >> 18) & 0x3F]);
    out.push_back(kAlphabet[(chunk >> 12) & 0x3F]);
    out.push_back(i + 1 < in.size() ? kAlphabet[(chunk >> 6) & 0x3F] : '=');
    out.push_back(i + 2 < in.size() ? kAlphabet[chunk & 0x3F] : '=');
  }
  return out;
}

}  // namespace

int main(int argc, char *argv[]) {
  using namespace marian::bergamot;
  std::ios::sync_with_stdio(false);
  ConfigParser<AsyncService> configParser("BudgetLife.eu translation worker", /*multiOpMode=*/false);
  try {
    configParser.parseArgs(argc, argv);
  } catch (const std::exception &e) {
    std::cerr << "config error\n";
    return 2;
  }
  auto &config = configParser.getConfig();

  AsyncService service(config.serviceConfig);
  std::shared_ptr<TranslationModel> model;
  try {
    auto options = parseOptionsFromFilePath(config.modelConfigPaths.front());
    model = service.createCompatibleModel(options);
  } catch (const std::exception &) {
    std::cerr << "model load error\n";
    return 3;
  }

  ResponseOptions responseOptions;
  std::string line;
  while (std::getline(std::cin, line)) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (line.empty()) {
      std::cout << "\n" << std::flush;
      continue;
    }
    try {
      std::string text = b64decode(line);
      std::promise<Response> promise;
      std::future<Response> future = promise.get_future();
      service.translate(model, std::move(text),
                        [&promise](Response &&response) { promise.set_value(std::move(response)); },
                        responseOptions);
      std::cout << b64encode(future.get().target.text) << "\n" << std::flush;
    } catch (const std::exception &) {
      std::cerr << "inference error\n";
      return 4;
    }
  }
  return 0;
}
