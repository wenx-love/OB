function run() {
  var undefined = 5;
  var a = undefined + 1;
  if (false) { var x = 1; }
  if (true) { let y = 2; }
  while (false) { function f() {} }
  return [a, typeof x, typeof y, typeof f];
}
