function dec(n) { return 'global:' + n; }
function run() {
  function inner() { function dec(n) { return 'inner:' + n; } return dec(1); }
  function param(dec) { return dec(1); }
  function catcher() { try { throw (n) => 'catch:' + n; } catch (dec) { return dec(1); } }
  function block() { { let dec = (n) => 'block:' + n; return dec(1); } }
  var obj = { dec: function(n) { return 'obj:' + n; } };
  return [inner(), param((n) => 'param:' + n), catcher(), block(), obj.dec(1)];
}
