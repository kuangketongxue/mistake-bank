/* 错题库 · 渲染 / 答案遮罩 / 评分（1~10）/ 评分同步私有仓 */
(function () {
  'use strict';
  var LS_RATE = 'mistake-bank:ratings:v1';
  var LS_TOK = 'mistake-bank:gh:token';
  var REPO = { owner: 'kuangketongxue', repo: 'mistake-bank', path: 'data/mistake-ratings.json', branch: 'main' };
  var API = 'https://api.github.com';
  var syncTimer = null, syncing = null;

  function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function token(){try{return localStorage.getItem(LS_TOK)||'';}catch(e){return '';}}
  function loadRates(){try{return JSON.parse(localStorage.getItem(LS_RATE)||'{}');}catch(e){return {};}}
  function saveRates(o){try{localStorage.setItem(LS_RATE,JSON.stringify(o));}catch(e){}}

  function pushRates(){
    if(!token()) return Promise.resolve(false);
    var url = API + '/repos/' + REPO.owner + '/' + REPO.repo + '/contents/' + REPO.path;
    var h = { 'Authorization':'Bearer '+token(), 'Accept':'application/vnd.github+json' };
    return fetch(url+'?ref='+REPO.branch,{headers:h,cache:'no-store'})
      .then(function(r){return r.ok?r.json():null;})
      .then(function(cur){
        var remote={};
        if(cur&&cur.content){try{remote=JSON.parse(decodeURIComponent(escape(atob(cur.content.replace(/\n/g,'')))))||{};}catch(e){remote={};}}
        var merged=Object.assign({},remote,loadRates());
        var payload={message:'update mistake ratings '+new Date().toISOString().slice(0,10),content:btoa(unescape(encodeURIComponent(JSON.stringify(merged)))),branch:REPO.branch};
        if(cur&&cur.sha) payload.sha=cur.sha;
        return fetch(url,{method:'PUT',headers:Object.assign({'Content-Type':'application/json'},h),body:JSON.stringify(payload)});
      })
      .then(function(r){if(!r.ok) throw new Error('HTTP '+r.status);return true;});
  }
  /* 令牌入口：URL 带 ?t=xxx 直接注入，或点右上角状态手动输入。存 localStorage，不上传任何地方。 */
  function askToken(){
    var cur=token()||'';
    var v=prompt('粘贴 GitHub 令牌（需对私有仓有 Contents 读写权限）。\n只存在本机浏览器，不会发到别处。\n清空表示断开。', cur);
    if(v===null) return;
    v=v.trim();
    try{ if(v) localStorage.setItem(LS_TOK,v); else localStorage.removeItem(LS_TOK); }catch(e){}
    var stat=document.getElementById('cloud-stat');
    if(stat) stat.textContent = v? '已连接云端（未同步）' : '未连接云端';
    if(v) scheduleSync();
  }
  function initToken(){
    try{
      var u=new URLSearchParams(location.search).get('t');
      if(u){ localStorage.setItem(LS_TOK,u.trim()); }
    }catch(e){}
    var stat=document.getElementById('cloud-stat');
    if(stat){
      stat.addEventListener('click',function(ev){ev.preventDefault();askToken();});
      stat.textContent = token()? '已连接云端' : '未连接云端';
    }
    /* 2026-12-08 补：光有令牌不够 —— 本地存着的评分只有「再点一次评分」才会推。
       打开页面就补推一次，历史评分才不会永远躺在 localStorage 里。 */
    if(token()){
      var r=loadRates();
      if(Object.keys(r).length) scheduleSync();
    }
  }

  function scheduleSync(){
    var stat=document.getElementById('cloud-stat');
    if(!token()){ if(stat) stat.textContent='未连接云端'; return; }
    clearTimeout(syncTimer);
    syncTimer=setTimeout(function(){
      if(syncing) return;
      if(stat) stat.textContent='正在同步…';
      syncing=pushRates().then(function(){ if(stat) stat.textContent='✓ 已同步'; })
        .catch(function(e){ if(stat) stat.textContent='同步失败：'+(e.message||''); })
        .then(function(){ syncing=null; });
    },700);
  }

  function lightbox(src){
    var lb=document.querySelector('.lightbox');
    if(!lb){lb=document.createElement('div');lb.className='lightbox';lb.innerHTML='<img alt="">';document.body.appendChild(lb);
      lb.addEventListener('click',function(){lb.classList.remove('on');});}
    lb.querySelector('img').src=src;lb.classList.add('on');
  }

  function render(items, meta){
    var list=document.getElementById('list');
    list.innerHTML='';
    var sub=document.getElementById('hero-sub');
    if(sub) sub.textContent = '本次 '+ (meta.new_count||0) +' 道新题 · 累计 '+(meta.count||0)+' 道 · 生成于 '+(meta.generated||'').replace('T',' ');
    if(!items.length){ list.innerHTML='<div class="loading">今天还没有抓题，等下次抓取。</div>'; return; }
    var rates=loadRates();
    items.forEach(function(it){
      var div=document.createElement('article');
      div.className='item';
      var badges='';
      if(it.warn) badges+='<span class="it-badge warn">⚠️ 重点</span>';
      if(it.level) badges+='<span class="it-badge lv">第 '+esc(it.level)+' 级</span>';
      if(it.subject) badges+='<span class="it-badge sub">'+esc(it.subject)+'</span>';
      var cur=Number(rates[it.id]||0);
      var dots='';
      for(var i=1;i<=10;i++) dots+='<button class="rd'+(i<=cur?' on':'')+'" data-v="'+i+'" aria-label="'+i+' 分"></button>';
      div.innerHTML=
        '<div class="it-head"><span class="it-src">'+esc(it.source||'未标注出处')+'</span>'+badges+
          '<span class="it-date">'+esc(it.grabbed||'')+'</span></div>'+
        '<div class="figs">'+
          '<div class="fig q"><div class="fig-label"><span>题目</span><span>点击放大</span></div>'+
            '<img src="'+esc(it.q_img)+'" alt="题目" loading="lazy"></div>'+
          '<div class="fig a"><div class="fig-label"><span>答案</span><span class="ans-hint">已遮罩</span></div>'+
            '<div class="ansbox"><img src="'+esc(it.a_img)+'" alt="答案" loading="lazy">'+
            '<div class="mask"><button class="reveal" type="button">看答案</button></div></div></div>'+
        '</div>'+
        '<div class="rate"><span class="rl">这题质量</span><span class="dots-s">'+dots+'</span>'+
          '<span class="rv">'+(cur?cur+'/10':'未评')+'</span></div>';

      // 题目图放大
      div.querySelector('.fig.q img').addEventListener('click',function(){lightbox(it.q_img);});
      // 答案：点看答案才展开
      var figA=div.querySelector('.fig.a');
      figA.querySelector('.reveal').addEventListener('click',function(){figA.classList.add('revealed');});
      figA.querySelector('img').addEventListener('click',function(){ if(figA.classList.contains('revealed')) lightbox(it.a_img); });
      // 评分
      var rv=div.querySelector('.rv'), sdots=div.querySelectorAll('.rd');
      sdots.forEach(function(btn){
        btn.addEventListener('click',function(){
          var v=Number(btn.getAttribute('data-v'));
          var all=loadRates(); var now=Number(all[it.id]||0);
          var next=(now===v)?0:v;
          if(next>0) all[it.id]=next; else delete all[it.id];
          saveRates(all);
          sdots.forEach(function(b,i2){b.classList.toggle('on',i2<next);});
          rv.textContent=next?next+'/10':'未评';
          scheduleSync();
        });
      });
      list.appendChild(div);
    });
  }

  initToken();

  fetch('data/items.json?t='+Date.now())
    .then(function(r){return r.ok?r.json():null;})
    .then(function(d){
      if(!d){document.getElementById('list').innerHTML='<div class="loading">读不到题目数据。</div>';return;}
      render(d.items||[], d);
    })
    .catch(function(){document.getElementById('list').innerHTML='<div class="loading">读取失败，请刷新重试。</div>';});
})();
