/* webOS 3 / Node.js 0.12.2. No shell, arbitrary commands, or caller paths. */
'use strict';
var Service = require('webos-service');
var fs = require('fs'), path = require('path'), crypto = require('crypto'), net = require('net');
var spawn = require('child_process').spawn;
var allowed = require('./identity');
var service = new Service('it.ennio.telesera.autonomous.service');
// Older LG webos-service 0.0.1 supports an in-process activity that stops its idle timer.
// Select it only on this service's ActivityManager instance, not via global argv or LS2 rules.
var localActivity = require('./local-activity');
var activityMode = localActivity.enable(service.activityManager) ? 'local' : 'unsupported';
var root = '/media/internal/.telesera-autonomous-private';
var port = 3191, run = null, version = '0.2.1';
var engine = path.join(__dirname,'telesera-engine'), ui = path.join(__dirname,'ui');

function privateEntry(p, directory) {
  var st = fs.lstatSync(p);
  return (directory ? st.isDirectory() : st.isFile()) &&
    st.uid === process.getuid() && (st.mode & 511) === (directory ? 448 : 384);
}
function getCredentials() {
  var file = path.join(root,'credentials.json'), dataDir = path.join(root,'data');
  if (!privateEntry(root,true) || !privateEntry(file,false)) throw new Error('STORAGE_UNSAFE');
  var raw = JSON.parse(fs.readFileSync(file,'utf8'));
  if (typeof raw.api_id !== 'number' || raw.api_id <= 0 || raw.api_id > 2147483647 ||
      Math.floor(raw.api_id) !== raw.api_id || typeof raw.api_hash !== 'string' ||
      !/^[a-f0-9]{32}$/i.test(raw.api_hash)) throw new Error('CONFIG_REQUIRED');
  try { fs.mkdirSync(dataDir,448); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  if (!privateEntry(dataDir,true)) throw new Error('STORAGE_UNSAFE');
  ['session.json','session.new'].forEach(function (name) {
    try { if (!privateEntry(path.join(dataDir,name),false)) throw new Error('STORAGE_UNSAFE'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  });
  return {api_id:raw.api_id,api_hash:raw.api_hash,data_dir:dataDir};
}
function respondError(message,code) {
  message.respond({returnValue:false,code:code,errorText:code});
}
function finishActivity(activity) {
  if (!activity || activity.activityId === undefined) return;
  try { service.activityManager.complete(activity,{},function () {}); } catch (_) {}
}
function stopChild(r) {
  if (!r.child) return;
  try { r.child.kill('SIGINT'); } catch (_) {}
  r.killTimer = setTimeout(function () {
    if (run === r && r.child) { try { r.child.kill('SIGKILL'); } catch (_) {} }
  },7000);
}
function reply(r, result) {
  if (r.replied) return;
  r.replied = true;
  try { r.message.respond(result); } catch (_) {}
  r.message = null;
}
function removeConfig(r) {
  if (!r.config) return;
  try { fs.unlinkSync(r.config); r.config = null; } catch (_) {}
}
function cleanup(r) {
  clearTimeout(r.timer); clearTimeout(r.killTimer);
  removeConfig(r);
  finishActivity(r.activity);
  r.activity = null; r.token = null;
  if (run === r) run = null;
}
function fail(r, code) {
  if (run !== r) return;
  clearTimeout(r.timer);
  reply(r,{returnValue:false,code:code,errorText:code});
  if (r.child) { r.ready = false; stopChild(r); }
  else cleanup(r);
}
function launch(r, credentials) {
  if (run !== r) return;
  try {
    r.token = crypto.randomBytes(32).toString('hex');
    var configPath = path.join(root,'run-' + crypto.randomBytes(16).toString('hex') + '.json');
    fs.writeFileSync(configPath,JSON.stringify({
      api_id:credentials.api_id,api_hash:credentials.api_hash,token:r.token,
      data_dir:credentials.data_dir,ui_dir:ui,port:port,lease_timeout_secs:90
    }),{mode:384,flag:'wx'});
    r.config = configPath;
    var stdout = '';
    r.child = spawn(engine,['--config',r.config],{stdio:['ignore','pipe','pipe']});
    r.child.stderr.on('data',function () {}); // Never export credentials or logs via Luna.
    r.child.stdout.on('data',function (data) {
      if (run !== r || r.replied) return;
      stdout = (stdout + String(data)).slice(-4096);
      if (stdout.indexOf('ready on loopback:' + port) !== -1) {
        r.ready = true;
        clearTimeout(r.timer); removeConfig(r);
        reply(r,{returnValue:true,port:port,token:r.token});
      }
    });
    r.child.on('error',function () {
      r.child = null;
      fail(r,'ENGINE_START_FAILED');
    });
    r.child.on('close',function () {
      r.child = null;
      if (!r.replied) reply(r,{returnValue:false,code:'ENGINE_START_FAILED',errorText:'ENGINE_START_FAILED'});
      cleanup(r);
    });
  } catch (_) { fail(r,'ENGINE_START_FAILED'); }
}
service.register('ping',function (message) {
  message.respond({returnValue:true,version:version,uid:process.getuid(),gid:process.getgid(),
    running:!!(run && run.ready),activityMode:activityMode,callerAuthorized:allowed(message)});
});
service.register('start',function (message) {
  if (!allowed(message)) { respondError(message,'CALLER_DENIED'); return; }
  if (activityMode !== 'local') { respondError(message,'ACTIVITY_UNSUPPORTED'); return; }
  if (run) {
    if (run.ready) message.respond({returnValue:true,port:port,token:run.token});
    else respondError(message,'ENGINE_BUSY');
    return;
  }
  var credentials;
  try { credentials = getCredentials(); } catch (e) {
    respondError(message,e.message === 'STORAGE_UNSAFE' ? 'STORAGE_UNSAFE' : 'CONFIG_REQUIRED');
    return;
  }
  var r = {message:message,ready:false,replied:false,child:null,activity:null,config:null,token:null};
  run = r;
  r.timer = setTimeout(function () { fail(r,'START_TIMEOUT'); },18000);
  // Reserve the fixed port briefly before creating a session; the Rust engine also binds
  // before opening its session, so an orphan cannot race with a replacement.
  var check = net.createServer();
  check.on('error',function () { fail(r,'PORT_BUSY'); });
  try {
    check.listen(port,'127.0.0.1',function () {
      check.close(function () {
        if (run !== r) return;
        try {
          localActivity.create(service.activityManager,function (activity) {
            if (run !== r) { finishActivity(activity); return; }
            if (!activity) { fail(r,'ACTIVITY_FAILED'); return; }
            r.activity = activity;
            launch(r,credentials);
          });
        } catch (_) { fail(r,'ACTIVITY_FAILED'); }
      });
    });
  } catch (_) { fail(r,'PORT_BUSY'); }
});
process.on('exit',function () {
  if (run && run.child) { try { run.child.kill('SIGKILL'); } catch (_) {} }
});
