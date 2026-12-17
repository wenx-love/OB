const status = document.getElementById("rt-debugger-status");
if (status) {
  status.textContent = "连接中...";
  status.className = "rt-value rt-badge connecting";
}
const pill = document.getElementById("btn-rt-details");
if (pill) pill.dataset.state = "connecting";
const btn = document.getElementById("btn-rt-connect");
if (btn) btn.disabled = true;
