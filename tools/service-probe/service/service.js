/* Diagnostic service for webOS 3 / Node.js 0.12. No arbitrary commands. */
'use strict';
var Service = require('webos-service');
var fs = require('fs');
var net = require('net');
var spawn = require('child_process').spawn;
var service = new Service('it.ennio.telesera.probe.service');
var root = '/media/developer/telesera-test';
var engine = root + '/candidato-bd80094/telesera-engine';
var config = root + '/private/config.json';
var bundledEngine = require('path').join(__dirname, 'telesera-engine');
var crypto = require('crypto');

function storageTest() {
  var dir, file, result = {};
  try {
    dir = '/media/internal/.telesera-probe-' + crypto.randomBytes(12).toString('hex');
    fs.mkdirSync(dir, 448); // 0700, isolated disposable directory
    file = dir + '/test';
    fs.writeFileSync(file, 'probe', {mode:384, flag:'wx'});
    result.writeRead = fs.readFileSync(file, 'utf8') === 'probe' ? 'OK' : 'MISMATCH';
    result.dirMode = (fs.statSync(dir).mode & 511).toString(8);
    result.fileMode = (fs.statSync(file).mode & 511).toString(8);
  } catch (e) { result.writeRead = e.code || 'ERROR'; }
  finally {
    if (file) { try { fs.unlinkSync(file); } catch (_) {} }
    if (dir) { try { fs.rmdirSync(dir); result.cleanup = 'OK'; } catch (e) { result.cleanup = e.code || 'ERROR'; } }
  }
  return result;
}

// Public diagnostic contains no credentials, paths, or privileged operations.
service.register('ping', function(message) {
  message.respond({returnValue:true, version:'0.1.3', reply:'pong'});
});

function readable(path) {
  try { var fd = fs.openSync(path, 'r'); fs.closeSync(fd); return 'OK'; }
  catch (e) { return e.code || 'ERROR'; }
}
function access(path, mode) {
  if (typeof fs.accessSync !== 'function') return 'UNKNOWN';
  try { fs.accessSync(path, mode); return 'OK'; }
  catch (e) { return e.code || 'ERROR'; }
}

service.register('probe', function (message) {
  var report = {
    returnValue: true,
    version: '0.1.3',
    packagedEngineReadable: readable(bundledEngine),
    packagedEngineExecutable: access(bundledEngine, 1),
    disposableStorageTest: storageTest(),
    node: process.version,
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    gid: typeof process.getgid === 'function' ? process.getgid() : null,
    configReadable: readable(config),
    configWritable: access(config, 2),
    privateDirectoryWritable: access(root + '/private', 3),
    engineExecutable: access(engine, 1),
    uiReadable: readable(root + '/ui/index.html')
  };
  var pending = 2, done = false;
  function complete() {
    pending--;
    if (!pending && !done) { done = true; clearTimeout(deadline); message.respond(report); }
  }
  var deadline = setTimeout(function () {
    if (!done) { done = true; report.timedOut = true; message.respond(report); }
  }, 4000);

  // The engine rejects this argument before reading config or opening a session.
  var child, childFinished = false, childTimer;
  function childDone(value) {
    if (childFinished) return;
    childFinished = true; clearTimeout(childTimer); report.engineLaunch = value; complete();
  }
  try {
    child = spawn(bundledEngine, ['--help'], {stdio:'ignore'});
    child.on('error', function (e) { childDone(e.code || 'ERROR'); });
    child.on('exit', function (code, signal) { childDone(code === 1 ? 'OK: expected usage exit 1' : 'exit=' + code + ' signal=' + signal); });
    childTimer = setTimeout(function () { try { child.kill(); } catch (_) {} childDone('TIMEOUT'); }, 2000);
  } catch (e) { childDone(e.code || 'ERROR'); }

  // Bind an ephemeral loopback port, never the existing Telesera port.
  var server = net.createServer(), netFinished = false, netTimer;
  function netDone(value) {
    if (netFinished) return;
    netFinished = true; clearTimeout(netTimer); report.loopbackBind = value;
    try { server.close(); } catch (_) {}
    complete();
  }
  server.on('error', function (e) { netDone(e.code || 'ERROR'); });
  netTimer = setTimeout(function () { netDone('TIMEOUT'); }, 2000);
  try { server.listen(0, '127.0.0.1', function () { netDone('OK'); }); }
  catch (e) { netDone(e.code || 'ERROR'); }
});

require('./smoke')(service, bundledEngine);
