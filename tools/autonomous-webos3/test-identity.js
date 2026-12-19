'use strict';
var assert = require('assert');
var allowed = require('./service/identity');
var id = 'it.ennio.telesera.autonomous';
function native(value,sender) { return {sender:sender,ls2Message:{applicationID:function () { return value; }}}; }
assert.strictEqual(allowed(native(id,'unknown')),true);
assert.strictEqual(allowed(native(id+' 8832','unknown')),true);
assert.strictEqual(allowed(native('other.app',id)),false);
assert.strictEqual(allowed(native('',id)),false);
assert.strictEqual(allowed(native(id+'-123',id)),false);
assert.strictEqual(allowed({sender:id}),true);
assert.strictEqual(allowed({sender:id+' 123'}),true);
assert.strictEqual(allowed({sender:id+'-123'}),false);
assert.strictEqual(allowed({sender:'other',payload:{appId:id}}),false);
assert.strictEqual(allowed({sender:id,ls2Message:{applicationID:function(){throw Error('missing');}}}),false);
console.log('Caller identity tests passed');
