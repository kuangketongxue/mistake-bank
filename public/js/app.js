/* 错题库 · 渲染 / 答案遮罩 / 评分（1~10）/ 评分同步云端
   2026-12-08 改造：不再需要 GitHub 令牌。
   · 题目与图片：同目录 data/items.json + img/*（本站由抓题机每轮重新发布）
   · 评分：POST 到 MB_API（Cloudflare Worker + KV，免费额度内），
     云端再每天两次把评分回写飞书「质量评分」。
   · 云端不可用时评分只落本机 localStorage，下次打开自动补推。 */
(function () {
  'use strict';
  var LS_RATE = 'mistake-bank:ratings:v1';
  var LS_Q = 'mistake-bank:pushq:v1';
  var API_URL = (typeof MB_API === 'string') ? MB_API.replace(/\/+$/, '') : '';
  var VER = (typeof MB_VER === 'string') ? MB_VER : '';
  /* 拼装脚本没注入（例如直接开 public/index.head.html 调试）时，不当作云端可用 */
  var syncTimer = null, syncing = null;

  function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function loadRates(){try{return JSON.parse(localStorage.getItem(LS_RATE)||'{}');}catch(e){return {};}}
  function saveRates(o){try{localStorage.setItem(LS_RATE,JSON.stringify(o));}catch(e){}}
  function loadQ(){try{return JSON.parse(localStorage.getItem(LS_Q)||'{}');}catch(e){return {};}}
  function saveQ(o){try{localStorage.setItem(LS_Q,JSON.stringify(o));}catch(e){}}

  /* 待推队列：只攒「有变动的题」，同步成功才清掉；失败的留到下次打开继续推。
     这样 Cloudflare 误拦、断网、手机切后台都不会丢分。 */
  function markDirty(id){
    var q=loadQ(); q[id]=1; saveQ(q);
  }
  function pendingCount(){ return Object.keys(loadQ()).length; }

  function pushRates(){
    if(!API_URL) return Promise.reject(new Error('云端未配置'));
    var q=loadQ();
    var ids=Object.keys(q).filter(function(id){return /^rec[A-Za-z0-9]+$/.test(id);});
    if(!ids.length) return Promise.resolve(0);
    var rates=loadRates(), payload={ratings:{}};
    ids.forEach(function(id){
      var v=Number(rates[id]||0);
      /* 0 表示撤销评分：照样上报，云端会把它从飞书字段里清掉 */
      payload.ratings[id]= v>0 ? Math.min(10,v) : 0;
    });
    payload.ver=VER;
    return fetch(API_URL+'/rate',{
      method:'POST',
      headers:{'Content-Type':'text/plain;charset=UTF-8'},
      body:JSON.stringify(payload),
      cache:'no-store'
    }).then(function(r){
      if(!r.ok) throw new Error('HTTP '+r.status);
      return r.json().catch(function(){return {};});
    }).then(function(d){
      var q2=loadQ();
      ids.forEach(function(id){ delete q2[id]; });
      saveQ(q2);
      return d && d.taken ? {n:ids.length, taken:d.taken} : {n:ids.length, taken:0};
    });
  }

  function scheduleSync(){
    var stat=document.getElementById('cloud-stat');
    if(!API_URL){ if(stat) stat.textContent='离线评分（仅存本机）'; return; }
    clearTimeout(syncTimer);
    syncTimer=setTimeout(function(){
      /* 若已有一轮在飞：标脏要求续跑，而不是静默丢掉这一批 */
      if(syncing){ syncing.again=true; return; }
      var n=pendingCount();
      if(stat) stat.textContent='正在同步 '+n+' 题…';
      var p=pushRates().then(function(res){
        if(stat) stat.textContent = (res.taken? '✓ 已同步（云上 '+res.taken+' 题）' : '✓ 已同步');
      })
        .catch(function(e){ if(stat) stat.textContent='同步失败：'+(e.message||'')+'（分已存本机）'; })
        .then(function(){
          var again=p.again; syncing=null;
          if(again && pendingCount()) scheduleSync();
        });
      syncing=p;
    },700);
  }

  function initCloud(){
    var stat=document.getElementById('cloud-stat');
    if(stat){
      stat.addEventListener('click',function(ev){
        ev.preventDefault();
        if(!API_URL){ alert('这一版还没接上云端接口：评分只存本机。等下一轮抓题会自动带上。'); return; }
        if(pendingCount()) scheduleSync();
        else alert('云端已连接：'+API_URL);
      });
    }
    if(!API_URL){ if(stat) stat.textContent='离线评分（仅存本机）'; return; }
    if(pendingCount()){
      if(stat) stat.textContent='有 '+pendingCount()+' 题待同步…';
      scheduleSync();
    }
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
          markDirty(it.id);
          sdots.forEach(function(b,i2){b.classList.toggle('on',i2<next);});
          rv.textContent=next?next+'/10':'未评';
          scheduleSync();
        });
      });
      list.appendChild(div);
    });
  }

  initCloud();

  fetch('data/items.json?t='+Date.now())
    .then(function(r){return r.ok?r.json():null;})
    .then(function(d){
      if(!d){document.getElementById('list').innerHTML='<div class="loading">读不到题目数据。</div>';return;}
      render(d.items||[], d);
    })
    .catch(function(){document.getElementById('list').innerHTML='<div class="loading">读取失败，请刷新重试。</div>';});
})();
