// Standalone, offline replay. Embed only the generated benchmark, never Freehand session data.
export function render(report) {
  const data = JSON.stringify(report).replaceAll('<','\\u003c')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Freehand Code Mode / Local replay</title>
<style>
:root{--bg:#f5f5ee;--ink:#112c24;--accent:#cafd6a;--green:#076744;--muted:#53665e;--line:#c9d2c8;--mono:ui-monospace,'SFMono-Regular',Consolas,monospace}
*{box-sizing:border-box}body{margin:0 auto;background:var(--bg);color:var(--ink);max-width:1150px;padding:0 4vw 44px;font:16px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
button,select{font:inherit;color:inherit;border:1px solid var(--line);background:none;padding:7px 13px;cursor:pointer;border-radius:7px}button:hover,select:hover{border-color:var(--ink)}:focus-visible{outline:3px solid #dd7400;outline-offset:3px}
nav,.flex,footer,.tabs,.row,.track,.brand{display:flex;align-items:center}nav,.flex,footer{justify-content:space-between;gap:14px;flex-wrap:wrap}nav{padding:24px 0;border-bottom:1px solid var(--line)}
.brand{gap:10px;font-weight:700;font-size:18px;letter-spacing:-.5px}.logo{background:var(--ink);color:var(--accent);padding:7px;border-radius:8px;font:700 16px var(--mono)}
.kicker,.tag,code,.num,.stamp{font:13px/1.5 var(--mono)}.kicker{letter-spacing:1.5px;font-size:11px;font-weight:700;text-transform:uppercase;color:var(--green)}.stamp{margin-left:auto;color:var(--muted)}
header{display:grid;grid-template-columns:1.42fr 1fr;gap:30px;align-items:center;margin:44px 0}
h1{font-size:clamp(40px,5.2vw,68px);letter-spacing:-.062em;line-height:1.03;margin:14px 0 18px}html[lang=zh] h1{letter-spacing:-.055em;line-height:1.15}h1 em{font-style:normal;color:var(--green)}
p{color:var(--muted);margin:8px 0;max-width:60ch}aside{padding:25px 28px;background:var(--ink);color:white;border-radius:18px;position:relative;overflow:hidden}aside:before{content:'';position:absolute;inset:0;background:radial-gradient(#abd28344 .7px,transparent .8px);background-size:9px 9px;mask-image:linear-gradient(120deg,transparent 25%,black);pointer-events:none}
aside .kicker,aside strong{color:var(--accent)}aside strong{display:block;font:600 clamp(53px,6.5vw,88px)/1.25 var(--mono);letter-spacing:-.08em}aside small{display:block;color:#c7dbcc;margin-top:18px}
section{border:1px solid var(--line);border-radius:18px;padding:26px;background:#fffefa}h2{font-size:22px;letter-spacing:-.03em;margin:0}.tabs{gap:3px;border-radius:10px;background:var(--bg);padding:4px}.tabs button{font-size:14px;border:none}.tabs button[aria-pressed=true]{background:var(--ink);color:white}
.row{display:grid;grid-template-columns:185px 1fr 110px;gap:16px;margin:21px 0}.label{display:flex;align-items:center;gap:11px;font-size:14px;font-weight:600}.tag{font-weight:bold;border:1px solid var(--line);padding:2px 8px;border-radius:5px;background:var(--bg)}.row[data-arm=D] .tag{background:var(--accent);border-color:var(--accent)}
.track{background:var(--bg);height:20px;border-radius:4px;overflow:hidden}.track div{background:#90a59c;height:100%;border-radius:4px;transition:width .35s}.row[data-arm=C] .track div{background:#339b76}.row[data-arm=D] .track div{background:var(--green)}.row[data-arm=G] .track div{background:repeating-linear-gradient(120deg,#786b99 0 3px,#aa9ec3 3px 5px)}.num{text-align:right;font-size:15px;font-weight:650}
#compare{margin-top:25px;border-bottom:1px solid var(--line);padding-bottom:15px}#tip{font-size:14px;max-width:none}#grade{font-size:14px;font-weight:600;color:var(--green)}details{margin-top:18px;border-top:1px solid var(--line);padding-top:16px}summary{cursor:pointer;font-weight:600}.scroll{overflow-x:auto}table{white-space:nowrap;border-collapse:collapse;width:100%;margin-top:16px;font:13px var(--mono);text-align:right}td,th{padding:11px;border-bottom:1px solid var(--line)}td:first-child,th:first-child{text-align:left}details p{max-width:none;font-size:14px}footer{margin-top:24px}code{background:var(--ink);color:var(--accent);padding:13px 18px;overflow-wrap:anywhere;border-radius:8px}
@media(max-width:740px){header{grid-template-columns:1fr;margin:26px 0;gap:14px}aside,section{padding:17px}.stamp{display:none}.row{grid-template-columns:1fr auto;gap:5px;margin:14px 0}.row .track{grid-column:1/-1;grid-row:2;height:11px}.num{font-size:13px}.brand{font-size:16px}nav{padding:16px 0}button,select{padding:7px 9px;max-width:100%}footer{gap:8px}aside small{margin-top:8px}#compare{margin-top:14px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}@media print{body{background:white}aside,.track,code{print-color-adjust:exact}button{display:none}}
</style></head><body>
<nav><div class="brand"><span class="logo">&gt;_</span> Freehand Code Mode</div><span class="stamp">LOCAL REPLAY &nbsp;/&nbsp; 01</span><button id="lang">中文</button></nav>
<header><div><div class="kicker" id="lead"></div><h1><span id="line1"></span><br><em id="line2"></em></h1><p id="sub"></p></div><aside><div class="kicker" id="stat"></div><strong id="saving"></strong><div class="num" style="text-align:left" id="versus"></div><small id="note"></small></aside></header>
<section><div class="flex"><h2 id="title"></h2><div class="tabs" id="metrics"></div></div>
<div class="flex" id="compare"><select id="task" aria-label="Task / 任务"></select><span id="grade" aria-live="polite"></span></div>
<div id="chart" aria-live="polite"></div><p id="tip"></p>
<details><summary id="how"></summary><div class="scroll"><table id="table"></table></div><p id="design"></p><p id="limits"></p></details></section>
<footer><span class="kicker" id="rerun"></span><code>node cli.js demo --html replay.html</code></footer>
<script>
const report=${data};
const $=id=>document.getElementById(id),fmt=n=>n.toLocaleString('en-US');
const {totals,rows}=report,tasks=[...new Set(rows.map(r=>r.task))];
const labels=['小配置','三个服务','日志中段','中文与表情','超过 64 KiB','需要全文'];
let zh=navigator.language.startsWith('zh'),metric='bytes',selected=-1;
const t=(a,b)=>zh?b:a,put=(id,a,b)=>$(id).textContent=t(a,b);
function draw(){
 document.documentElement.lang=zh?'zh':'en';put('lang','中文','English');
 put('lead','6 local tasks · 0 model calls','6 道本地任务 · 0 次模型调用');
 put('line1','Keep the answer.','答案带回来。');put('line2','Leave the noise.','噪声留在本地。');
 put('sub','Run the same files five ways. Check exact answers, command output and the cost of a second look.','同一组文件，五种读法。对照答案是否正确、回传了多少内容，以及取回原文的代价。');
 put('stat','All tasks / output reduction · A → D','全部任务 / 回传量减少 · A → D');
 $('saving').textContent=totals[0].solved===tasks.length&&totals[3].solved===tasks.length?((1-totals[3].bytes/totals[0].bytes)*100).toFixed(1)+'%':'—';
 $('versus').textContent=fmt(totals[0].bytes)+' B  →  '+fmt(totals[3].bytes)+' B';
 put('note','CLI bytes only. Not tokens, billing or agent quality.','仅指终端输出字节，不等于 token、费用或模型能力。');
 put('title','Replay explorer','任务对照');put('how','Inspect measurements & method','查看测量明细与实验方法');
 const names=zh?['逐个读取','批量读取','批量 + 折叠','折叠 + 筛选经验','直接 grep']:totals.map(r=>r.name);
 const titles={bytes:t('Bytes','字节'),calls:t('Calls','调用'),ms:t('Time','耗时')};
 $('metrics').replaceChildren(...Object.entries(titles).map(([key,title])=>{const b=document.createElement('button');b.textContent=title;b.setAttribute('aria-pressed',String(metric===key));b.onclick=()=>{metric=key;draw();$('metrics').querySelector('[aria-pressed=true]').focus()};return b}));
 $('task').replaceChildren(...[t('All tasks','全部任务'),...(zh?labels:tasks)].map((s,i)=>new Option(s,i-1)));$('task').value=selected;
 const items=selected<0?totals:rows.filter(r=>r.task===tasks[selected]);const max=Math.max(1,...items.map(r=>r[metric]));
 const wins=r=>r.solved??Number(r.pass),tries=r=>r.trials??1;
 $('grade').textContent=items.reduce((n,r)=>n+wins(r),0)+' / '+items.reduce((n,r)=>n+tries(r),0)+t(' exact answers',' 个答案完全匹配');
 $('chart').innerHTML=items.map((r,i)=>'<div class="row" data-arm="'+r.arm+'"><div class="label"><span class="tag">'+r.arm+'</span>'+names[i]+'</div><div class="track"><div style="width:'+100*r[metric]/max+'%"></div></div><div class="num">'+fmt(r[metric])+({bytes:' B',ms:' ms',calls:'×'})[metric]+'</div></div>').join('');
 put('tip','Know the literal? Try grep first. Folding helps when you need a second look without running the source again.','关键词明确，先试 grep。输出大小难预估、又要回查时，折叠可避免重跑原命令。');
 const headers=zh?['方案','答对','字节','调用','取回','重读','毫秒']:['Mode','Correct','Bytes','Calls','Restores','Rereads','ms'];
 $('table').innerHTML='<thead><tr>'+headers.map(s=>'<th>'+s+'</th>').join('')+'</tr></thead><tbody>'+items.map((r,i)=>'<tr><td>'+r.arm+' · '+names[i]+'</td><td>'+wins(r)+'/'+tries(r)+'</td>'+['bytes','calls','restores','rereads','ms'].map(k=>'<td>'+fmt(r[k])+'</td>').join('')+'</tr>').join('')+'</tbody>';
 put('design','A reads each file with cat. B batches and retries with a filter on overflow. C folds at 4,096 bytes and reopens omitted data. D also reads one rule: filter first when a selector is known. G uses a literal grep, or cat for full content.','A 用 cat 逐文件读；B 批读，超限后筛选重试；C 在 4,096 字节折叠并取回省略内容；D 额外读取一条经验：有关键词就先筛选。G 用 grep 搜索，需全文时用 cat。');
 put('limits','Synthetic, scripted, one run per case. All command stdout + stderr count, including retries and restores. Time includes process startup. No model, no network, no inferred cost.','合成数据，固定脚本，每题一次。统计所有命令的标准输出与错误输出，含重试和取回。耗时包含进程启动，不代表长期平均。未调用模型、未联网、不推算费用。');
 put('rerun','Reproduce from the repo · Node 22+','在仓库根目录复现 · Node 22+');
}
$('lang').onclick=()=>{zh=!zh;draw()};$('task').onchange=e=>{selected=Number(e.target.value);draw()};draw();
</script></body></html>`
}
