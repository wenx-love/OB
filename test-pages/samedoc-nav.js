// 受控页脚本：内容足够长，面板才会收进脚本列表（短于 100 字符的脚本会被忽略）
var samedocNavTable = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta'];
function samedocNavPick(i) { return samedocNavTable[i % samedocNavTable.length]; }
window.samedocNavReady = samedocNavPick(1) + '-' + samedocNavPick(2);
