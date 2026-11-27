var flag = true;
function dec(n) { return n + 10; }
function run() {
  var pair = [dec(1), dec(1)];
  var ternary = flag ? dec(1) : dec(2);
  var nested = dec(dec(0));
  var fv = f();
  var gv = g();
  return [pair, ternary, nested, fv, gv];
}
function f() { return dec(3); }
function g() { return dec(4); }
function later() { return dec(1); }
