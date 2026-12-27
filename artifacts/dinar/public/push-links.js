/* Shared allowlist for Jassim push deep links. Loaded by push-sw.js via importScripts. */
(function (root) {
  var UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  var SAFE_PATTERNS = [
    new RegExp("^\\/ai$"),
    new RegExp("^\\/ai\\?openSurface=deals(?:&inquiryId=" + UUID + ")?$"),
    new RegExp("^\\/ai\\?openSurface=orders(?:&orderId=" + UUID + ")?$"),
    new RegExp("^\\/ai\\?openSurface=ads(?:&adId=" + UUID + ")?$"),
    new RegExp("^\\/ai\\?openSurface=offers$"),
    new RegExp("^\\/ai\\?openSurface=deliveries$"),
    new RegExp("^\\/ai\\?openSurface=plan$"),
    new RegExp("^\\/ai\\?openSurface=connect(?:&integrationId=" + UUID + ")?$"),
    new RegExp("^\\/ai\\?openSurface=admin$"),
    new RegExp("^\\/account$"),
    new RegExp("^\\/offers\\/" + UUID + "$"),
  ];
  function safePushLink(link) {
    if (typeof link !== "string") return "/ai";
    return SAFE_PATTERNS.some(function (re) { return re.test(link); }) ? link : "/ai";
  }
  if (root && typeof root === "object") {
    root.JassimPushLinks = { SAFE_PATTERNS: SAFE_PATTERNS, safePushLink: safePushLink };
  }
})(typeof self !== "undefined" ? self : globalThis);
