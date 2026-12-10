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
  /* MB_API 注入为空 = 本站没配运行时接口（纯静态托管）：直接按离线处理，
     不再偷偷 POST /api/rate 拿一堆 405，也不再把状态永远停在「正在检查云端…」 */
  var API_SET = !!(typeof MB_API === 'string' && MB_API);
  var API_URL = API_SET ? MB_API.replace(/\/+$/, '') : '/api';
  var VER = (typeof MB_VER === 'string') ? MB_VER : '';
  var syncTimer = null, syncing = null, apiOffline = false;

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
      if(!r.ok){ var err=new Error('HTTP '+r.status); err.status=r.status; throw err; }
      return r.json().catch(function(){return {};});
    }).then(function(d){
      var q2=loadQ();
      ids.forEach(function(id){ delete q2[id]; });
      saveQ(q2);
      return d && d.taken ? {n:ids.length, taken:d.taken} : {n:ids.length, taken:0};
    });
  }

  function setStat(text, tip){
    var stat=document.getElementById('cloud-stat');
    if(!stat) return;
    stat.textContent=text;
    if(tip) stat.title=tip;
  }
  function offlineText(){
    var n=pendingCount();
    return n ? ('离线评分 · '+n+' 题待同步') : '离线评分（仅存本机）';
  }

  function scheduleSync(){
    clearTimeout(syncTimer);
    syncTimer=setTimeout(function(){
      /* 静态托管没有运行时（405/404）时不要再反复请求，只如实显示离线状态；
         队列仍保留，接口恢复后下次打开会继续补推。 */
      if(apiOffline){ setStat(offlineText(), '本站无运行时接口，评分存在本机浏览器，接口恢复后自动补推'); return; }
      /* 若已有一轮在飞：标脏要求续跑，而不是静默丢掉这一批 */
      if(syncing){ syncing.again=true; return; }
      var n=pendingCount();
      setStat('正在同步 '+n+' 题…');
      var p=pushRates().then(function(res){
        setStat(res.taken? '✓ 已同步（云上 '+res.taken+' 题）' : '✓ 已同步');
      })
        .catch(function(e){
          if(e && (e.status===404 || e.status===405)){
            apiOffline=true;
            setStat(offlineText(), '云端接口不可用（'+e.message+'）');
          } else {
            setStat('同步失败：'+((e&&e.message)||'')+'（分已存本机）');
          }
        })
        .then(function(){
          var again=p.again; syncing=null;
          if(again && pendingCount()) scheduleSync();
        });
      syncing=p;
    },700);
  }

  /* 开场探一次接口（Worker 的 GET /api/rate 会回统计），比「瞎猜」更诚实；
     超时/失败都按离线处理，不影响本机打分。 */
  function probeCloud(){
    var ctl=(typeof AbortController==='function')?new AbortController():null;
    var to=ctl?setTimeout(function(){try{ctl.abort();}catch(e){}},5000):null;
    setStat('正在检查云端…');
    fetch(API_URL+'/rate',{cache:'no-store',signal:ctl?ctl.signal:undefined})
      .then(function(r){ if(!r.ok){var e=new Error('HTTP '+r.status);e.status=r.status;throw e;} return r.json().catch(function(){return {};}); })
      .then(function(d){
        setStat('✓ 云端已连接'+(d&&d.count?('（云上 '+d.count+' 题）'):''), '评分会自动同步并回写飞书「质量评分」');
      })
      .catch(function(e){
        if(e && (e.status===404 || e.status===405)){
          apiOffline=true;
          setStat(offlineText(), '本站无运行时接口，评分存在本机浏览器');
        } else {
          setStat('云端未连接（仅存本机）', '接口探测失败：'+((e&&e.message)||''));
        }
      })
      .then(function(){
        if(to) clearTimeout(to);
        if(pendingCount() && !apiOffline) scheduleSync();
      });
  }

  function initCloud(){
    var stat=document.getElementById('cloud-stat');
    if(stat){
      stat.addEventListener('click',function(ev){
        ev.preventDefault();
        if(pendingCount()) scheduleSync();
        else alert(API_SET ? ('云端接口：'+API_URL) : '本站是纯静态托管，没有运行时接口：评分只存在本机浏览器。');
      });
    }
    if(!API_SET){
      apiOffline=true;
      setStat(offlineText(), '本站无运行时接口，评分存在本机浏览器，接口恢复后自动补推');
      return;
    }
    if(pendingCount()){ setStat('有 '+pendingCount()+' 题待同步…'); scheduleSync(); return; }
    probeCloud();
  }

  function closeLightbox(lb){
    lb.classList.remove('on');
    document.documentElement.style.overflow='';
    if(lb._trigger && lb._trigger.focus) lb._trigger.focus();
  }
  function lightbox(src,trigger){
    var lb=document.querySelector('.lightbox');
    if(!lb){
      lb=document.createElement('div');lb.className='lightbox';
      lb.setAttribute('role','dialog');lb.setAttribute('aria-modal','true');
      lb.setAttribute('aria-label','图片放大预览（点任意处或按 Esc 关闭）');lb.tabIndex=-1;
      lb.innerHTML='<img alt="放大后的图片">';document.body.appendChild(lb);
      lb.addEventListener('click',function(){closeLightbox(lb);});
      document.addEventListener('keydown',function(ev){
        if(ev.key==='Escape' && lb.classList.contains('on')) closeLightbox(lb);
      });
    }
    lb._trigger=trigger||null;
    lb.querySelector('img').src=src;lb.classList.add('on');
    /* 打开时锁住背景滚动，关掉再放开（手机上尤其明显） */
    document.documentElement.style.overflow='hidden';
    lb.focus();
  }

  function render(items, meta){
    var list=document.getElementById('list');
    list.innerHTML='';
    var sub=document.getElementById('hero-sub');
    if(sub) sub.textContent = '本次 '+ (meta.new_count||0) +' 道新题 · 累计 '+(meta.count||0)+' 道 · 生成于 '+(meta.generated||'').replace('T',' ').slice(0,16);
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
      for(var i=1;i<=10;i++) dots+='<button type="button" class="rd'+(i<=cur?' on':'')+'" data-v="'+i+'" aria-label="'+i+' 分" aria-pressed="'+(i<=cur?'true':'false')+'"></button>';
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
        '<div class="rate" role="group" aria-label="这题质量评分（1~10 分，再点同一格取消）"><span class="rl">这题质量</span><span class="dots-s">'+dots+'</span>'+
          '<span class="rv" aria-live="polite">'+(cur?cur+'/10':'未评')+'</span></div>';

      // 题目图放大：鼠标与键盘（Enter / 空格）都能触发
      var qimg=div.querySelector('.fig.q img');
      qimg.setAttribute('tabindex','0');qimg.setAttribute('role','button');
      qimg.setAttribute('aria-label','点击放大题目图片');
      qimg.addEventListener('click',function(){lightbox(it.q_img,qimg);});
      qimg.addEventListener('keydown',function(ev){
        if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();lightbox(it.q_img,qimg);}
      });
      // 答案：点看答案才展开；展开后图片才允许放大/聚焦
      var figA=div.querySelector('.fig.a');
      var reveal=figA.querySelector('.reveal'), aimg=figA.querySelector('img');
      reveal.setAttribute('aria-expanded','false');
      aimg.tabIndex=-1;
      aimg.setAttribute('role','button');aimg.setAttribute('aria-label','点击放大答案图片（展开后可用）');
      reveal.addEventListener('click',function(){
        figA.classList.add('revealed');
        reveal.setAttribute('aria-expanded','true');
        aimg.tabIndex=0;
      });
      aimg.addEventListener('click',function(){ if(figA.classList.contains('revealed')) lightbox(it.a_img,aimg); });
      aimg.addEventListener('keydown',function(ev){
        if(figA.classList.contains('revealed')&&(ev.key==='Enter'||ev.key===' ')){
          ev.preventDefault();lightbox(it.a_img,aimg);
        }
      });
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
          sdots.forEach(function(b,i2){
            b.classList.toggle('on',i2<next);
            b.setAttribute('aria-pressed',i2<next?'true':'false');
          });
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
