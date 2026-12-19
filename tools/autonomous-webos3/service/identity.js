/* Verify bus-provided application identity, never an identity from payload. */
'use strict';
var APP = 'it.ennio.telesera.autonomous';
function matches(value) {
  return typeof value === 'string' &&
    (value === APP || /^it\.ennio\.telesera\.autonomous [0-9]+$/.test(value));
}
module.exports = function (message) {
  try {
    if (message.ls2Message && typeof message.ls2Message.applicationID === 'function') {
      // If the native API supplies an identity, do not fall back on a service name.
      return matches(message.ls2Message.applicationID());
    }
    return matches(message.sender);
  } catch (_) { return false; }
};
