'use strict';
var assert = require('assert');
var local = require('./service/local-activity');
var active = {}, completeCalls = 0, realCalls = 0;
var manager = {
  useDummyActivity:false, exitOnTimeout:true,
  _createDummy:function (name, cb) {
    var a = {isDummyActivity:true, activityId:'dummy_1'};
    active[a.activityId] = a; cb(a);
  },
  create:function (name, cb) {
    if (this.useDummyActivity) this._createDummy(name,cb);
    else { realCalls++; cb({returnValue:false}); }
  },
  complete:function (a, options, cb) {
    completeCalls++; delete active[a.activityId]; cb();
  }
};
assert.strictEqual(local.enable(null),false);
assert.strictEqual(local.enable({useDummyActivity:false}),false);
assert.strictEqual(local.enable(manager),true);
assert.strictEqual(manager.exitOnTimeout,true);
local.create(manager,function (a) {
  assert.strictEqual(a.isDummyActivity,true);
  assert.strictEqual(Object.keys(active).length,1);
  manager.complete(a,{},function () {});
});
assert.strictEqual(Object.keys(active).length,0);
assert.strictEqual(realCalls,0);
assert.strictEqual(completeCalls,1);
manager.create=function (name, cb) { cb({activityId:42}); };
local.create(manager,function (a) { assert.strictEqual(a,null); });
assert.strictEqual(completeCalls,2);
manager.useDummyActivity=false;
local.create(manager,function (a) { assert.strictEqual(a,null); });
console.log('Local activity compatibility tests passed');
