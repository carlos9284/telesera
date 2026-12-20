/* Compatibility for LG's webos-service 0.0.1 ActivityManager.
 * The manager is per service in unified mode; do not alter global arguments,
 * permissions, exitOnTimeout, or the firmware library.
 */
'use strict';
exports.enable = function (manager) {
  if (!manager || typeof manager.useDummyActivity !== 'boolean' ||
      typeof manager._createDummy !== 'function' ||
      typeof manager.create !== 'function' ||
      typeof manager.complete !== 'function') return false;
  manager.useDummyActivity = true;
  return manager.useDummyActivity === true;
};
exports.create = function (manager, callback) {
  if (!manager || manager.useDummyActivity !== true) { callback(null); return; }
  manager.create('telesera-engine', function (activity) {
    if (!activity || activity.isDummyActivity !== true ||
        typeof activity.activityId !== 'string' ||
        !/^dummy_[0-9]+$/.test(activity.activityId) ||
        activity.returnValue === false) {
      // If an unexpected activity was actually allocated, release it.
      if (activity && activity.activityId !== undefined) {
        try { manager.complete(activity, {}, function () {}); } catch (_) {}
      }
      callback(null); return;
    }
    callback(activity);
  });
};
