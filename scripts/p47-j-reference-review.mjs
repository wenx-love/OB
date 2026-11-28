// J's independent checks on the archived H references. No product imports or writes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';

const traverse = traverseModule.default ?? traverseModule;
const fixtures = new URL('../test/fixtures/real-ob-sites/', import.meta.url);
const read = p => readFileSync(new URL(p, fixtures), 'utf8');
const json = p => JSON.parse(read(p));
const sha = text => createHash('sha256').update(text).digest('hex');
const key = (line, col) => line + ':' + col;
const ownKey = s => key(s.lineNumber, s.columnNumber);
const entry = 'l1-qccqcc-hangzhou/run-20261110T1458Z/';
const source = read(entry + 'script.js');
const ref = json(entry + 'reference/call-sites.json');
const stored = json(entry + 'reference/call-sites.vm.json');
const l1 = json(entry + 'reference/expected-classification.json');
const ast = parse(source);
const nodes = new Map();
traverse(ast, { CallExpression(p) {
  const n = p.node;
  if (n.callee.type === 'Identifier') nodes.set(key(n.loc.start.line - 1, n.loc.start.column), n);
} });
const imports = parse(readFileSync(new URL('./p47-h1-vm-reference.mjs', import.meta.url), 'utf8'), {sourceType:'module'}).program.body
  .filter(n => n.type === 'ImportDeclaration').map(n => n.source.value);
assert.deepEqual(imports, ['node:fs','node:url','node:vm','node:crypto','@babel/parser','@babel/traverse','@babel/types','@babel/generator']);
assert.equal(stored.source.sha256, sha(source));
assert.equal(l1.sourceSha256, sha(source));
function index(items, getKey) {
  const result = new Map(items.map(x => [getKey(x), x]));
  assert.equal(result.size, items.length, 'duplicate reference position');
  return result;
}
const vmRows = index(stored.sites, ownKey);
const classes = index(l1.sites, s => ownKey(s.position));
const truth = index(ref.sites, ownKey);
assert.deepEqual([...vmRows.keys()].sort(), [...truth.keys()].sort());
assert.deepEqual([...classes.keys()].sort(), [...truth.keys()].sort());
assert.equal(truth.size, 823);
const bootstrap = ast.program.body.find(n => n.type === 'ExpressionStatement' && source.slice(n.start,n.end).includes('while(!![]') && source.slice(n.start,n.end).includes('_0x3a3a'));
assert.ok(bootstrap);
const rotation = [];
for (const [k, s] of truth) {
  const n = nodes.get(k);
  assert.equal(n?.callee.name, s.callee, k);
  assert.deepEqual(n.arguments.map(a => ({type:typeof a.value, value:a.value})), s.args, k);
  const v = vmRows.get(k), cl = classes.get(k);
  assert.equal(v.callText, s.callText, k);
  assert.deepEqual(v.args, s.args, k);
  assert.deepEqual(v.vmReturnValue, s.returnValue, k);
  assert.deepEqual(cl.referenceValue, s.returnValue, k);
  assert.deepEqual(cl.vmValue, v.vmReturnValue, k);
  const inside = n.start >= bootstrap.start && n.end <= bootstrap.end;
  assert.equal(cl.category, inside ? 'safe-rejection' : 'correct-replacement', k);
  assert.equal(v.phase, inside ? 'rotation' : 'app', k);
  if (inside) rotation.push(n);
}
assert.equal(rotation.length, 13);
// Preserve the original program's order and exceptions. Retain every attempt instead of only the last value.
let statement = source.slice(bootstrap.start, bootstrap.end);
const traces = new Map(rotation.map(n => [n.start, { calls:0, throws:0, values:new Set(), last:undefined }]));
for (const n of [...rotation].sort((a,b) => b.start-a.start)) {
  const a = n.start-bootstrap.start, b=n.end-bootstrap.start;
  statement=statement.slice(0,a)+'record('+n.start+',()=>('+statement.slice(a,b)+'))'+statement.slice(b);
}
const ctx = vm.createContext({window:{}, record(id, fn) {
  const row = traces.get(id);
  row.calls++;
  try { const v=fn(); row.values.add(v); row.last=v; return v; }
  catch(e) { row.throws++; throw e; }
}});
const decls = ast.program.body.filter(n => n.type === 'FunctionDeclaration' && ['_0x374d','_0x3a3a'].includes(n.id.name) ||
  n.type === 'VariableDeclaration' && n.declarations.some(d => d.id.name === '_0xodf'));
assert.equal(decls.length,3);
vm.runInContext(decls.map(n=>source.slice(n.start,n.end)).join('\n')+'\n'+statement,ctx,{timeout:12000});
for (const [k,s] of truth) {
  const node = nodes.get(k), trace=traces.get(node.start);
  const value = trace ? trace.last : ctx._0x374d(...node.arguments.map(a=>a.value));
  assert.deepEqual({type:typeof value,value}, s.returnValue, k);
}
const l3 = {};
for(const dir of readdirSync(new URL('l3-controlled-scenarios/', fixtures)).filter(d=>/^s[0-6]-/.test(d)).sort()){
  const p='l3-controlled-scenarios/'+dir+'/run-001/', text=read(p+'script.js'), cls=json(p+'reference/expected-classification.json');
  const listed=index(cls.sites,s=>ownKey(s.position)), calls=[];
  traverse(parse(text), { CallExpression(path) {
    const n=path.node;
    if(n.callee.name==='dec') calls.push({n,fn:path.getFunctionParent()?.node.id?.name, key:key(n.loc.start.line-1,n.loc.start.column)});
  }});
  assert.equal(sha(text),cls.sourceSha256);
  assert.equal(calls.length,listed.size);
  const id=dir.slice(0,2), events=[];
  let probe=text;
  for(const {n,key:k} of [...calls].sort((a,b)=>b.n.start-a.n.start)){
    const expr=text.slice(n.start,n.end);
    assert.equal(listed.get(k)?.callText,expr,k);
    probe=probe.slice(0,n.start)+'note('+JSON.stringify(k)+','+expr+')'+probe.slice(n.end);
  }
  const local=vm.createContext({note(k,v){events.push([k,v]);return v;}});
  vm.runInContext(probe+'\nrun();',local,{timeout:1000});
  const expectedSequences={s0:['alpha','alpha','beta','beta'],s1:['beta','beta'],s2:['world','world','hello','world'],s3:['0_1','0_2'],s4:['a','a','b'],s5:['alpha','alpha','beta','beta'],s6:['alpha','alpha','beta','beta']};
  assert.deepEqual(events.map(e=>e[1]),expectedSequences[id],id);
  if(id==='s5') assert.equal(local.report(),4);
  if(id==='s6'){
    const v2=text.replace("['alpha', 'beta', 'gamma', 'delta', 'epsilon']","['epsilon', 'delta', 'gamma', 'beta', 'alpha']");
    assert.notEqual(sha(text),sha(v2));
    assert.equal(sha(v2),json(p+'meta.json').observedSha256);
    assert.equal(cls.versionMismatchSites,4);
  }
  const counts = {'correct-replacement':0,'safe-rejection':0,'insufficient-evidence':0};
  for(const {fn,key:k} of calls){
    const category=id==='s6' || id==='s1'&&fn==='later' ? 'insufficient-evidence' :
      id==='s0' || id==='s1'&&fn==='run' ? 'correct-replacement':'safe-rejection';
    assert.equal(listed.get(k).category,category,dir+' '+k);
    if(category==='correct-replacement') assert.equal(listed.get(k).referenceValue,events.find(e=>e[0]===k)[1]);
    counts[category]++;
  }
  if(id==='s1'){assert.equal(local.later(),'beta');assert.equal(local.shadowed(),'X1');}
  assert.deepEqual(counts,cls.counts);
  l3[id]=counts;
}
console.log(JSON.stringify({ imports, sourceSha256:sha(source), referencesMatched:truth.size, businessPositions:truth.size-rotation.length,
  rotationRange:[bootstrap.start,bootstrap.end], rotation:[...traces].map(([column,r])=>({column,attempts:r.calls,throws:r.throws,distinctSuccessfulReturns:r.values.size})), l3 },null,2));
