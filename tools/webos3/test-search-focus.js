/* Verify that focus alone never opens the editable search field. */
'use strict';
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');
var vm = require('node:vm');
var root = path.join(__dirname, '../..');
var source = fs.readFileSync(path.join(root, 'ui/app.js'), 'utf8');
var html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
assert.match(html, /<button id="search-button"[^>]*>/);
assert.match(html, /<input id="search"[^>]* hidden>/);
var first = source.indexOf('  function beginSearch()');
var last = source.indexOf('  function renderChats()', first);
assert.ok(first >= 0 && last > first);
var doc = { activeElement:null };
var nodes = {
  'search-button': {hidden:false, textContent:'Search chats', focus:function () { doc.activeElement = this; }},
  search: {hidden:true, value:'', focus:function () { doc.activeElement = this; }, blur:function () { doc.activeElement = null; context.finishSearch(false); }}
};
var context = vm.createContext({document:doc, searchEditing:false, $:function(id) { return nodes[id]; }, show:function(node,visible) { node.hidden = !visible; }, setFocus:function(node) { node.focus(); }, t:function(s) { return s; }});
vm.runInContext(source.slice(first,last),context);
nodes['search-button'].focus();
assert.equal(nodes.search.hidden,true);
assert.equal(context.searchEditing,false);
context.beginSearch();
assert.equal(nodes.search.hidden,false);
assert.equal(nodes['search-button'].hidden,true);
assert.equal(doc.activeElement,nodes.search);
nodes.search.value = 'PL1';
context.finishSearch(true);
assert.equal(nodes.search.hidden,true);
assert.equal(nodes['search-button'].hidden,false);
assert.equal(nodes['search-button'].textContent,'PL1');
assert.equal(doc.activeElement,nodes['search-button']);
context.beginSearch();
assert.equal(nodes.search.value,'PL1');
nodes.search.value = '';
nodes.search.blur();
assert.equal(nodes.search.hidden,true);
assert.equal(nodes['search-button'].textContent,'Search chats');
assert.equal(context.searchEditing,false);
assert.match(source, /\$\('search-button'\)\.onclick = beginSearch/);
assert.match(source, /else if \(searchEditing\) finishSearch\(true\)/);
console.log('Search focus tests passed');
