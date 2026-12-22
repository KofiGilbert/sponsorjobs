// The coded tour on the home page: a drawing of the real app in HTML (index.html #td-root) that
// plays four short scenes, Jobs, a tailored resume, Autofill and a practice interview, under tabs measured on
// intercom.com. On phones the tabs stack and the open one shows a square view that pans to the action.
(function(){
const $=id=>document.getElementById(id);
const root=$('td-root');if(!root)return;
const Q=s=>root.querySelector(s),QA=s=>[...root.querySelectorAll(s)];
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const NAV=[['Home','<path d="M4 11l8-6 8 6v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>'],['Resumes','<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/>'],['Jobs','<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 12h18"/>'],['Tracker','<rect x="4" y="4" width="5" height="14" rx="1"/><rect x="11" y="4" width="5" height="9" rx="1"/><rect x="18" y="4" width="3" height="6" rx="1"/>'],['Projects','<path d="M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/>'],['Interview','<path d="M4 5h16v11H9l-5 4z"/>']];
const navHTML=on=>NAV.map(([n,p])=>`<div class="nav${n===on?' on':''}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">${p}</svg>${n}</div>`).join('')+'<div class="nav acct"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/></svg>Account</div>';
QA('.side').forEach(s=>s.innerHTML=navHTML(s.dataset.on));

const LOGO={"google": "img/tdemo-google-d9845fa9.png", "pinterest": "img/tdemo-pinterest-ad3dfde9.png", "nvidia": "img/tdemo-nvidia-8466cc5e.png", "nutanix": "img/tdemo-nutanix-7e37f86d.png", "walmart": "img/tdemo-walmart-7610788f.png", "borgwarner": "img/tdemo-borgwarner-aeecc8f4.png"};
const JOBS=[['google','Google','Senior Staff Software Engineer, AI Edge','Sunnyvale, CA','H-1B','3 days ago'],['pinterest','Pinterest','Staff Software Engineer, Content Team','Chicago, IL','H-1B','3 days ago'],['nvidia','NVIDIA','Senior Staff FinOps Engineer','Santa Clara, CA','H-1B','4 days ago'],['walmart','Walmart','Staff, Software Engineer, FullStack Java','Sunnyvale, CA','STEM OPT','4 days ago'],['nutanix','Nutanix','Sr. Staff Software Engineer, Security','San Jose, CA','H-1B','5 days ago'],['pinterest','Pinterest','Staff Machine Learning Engineer, Content Understanding','San Francisco, CA','H-1B','5 days ago'],['nvidia','NVIDIA','Staff Software Engineer, Full Stack','Santa Clara, CA','H-1B','6 days ago']];
$('td-list').innerHTML=JOBS.map((j,i)=>`<div class="row${i===0?' sel':''}" data-i="${i}"><img src="${esc(LOGO[j[0]])}" alt=""><div class="tds17"><div class="co">${esc(j[1])}</div><div class="t">${esc(j[2])}</div><div class="m"><span>${esc(j[3])}</span><span class="badge">${esc(j[4])}</span></div><div class="m">${esc(j[5])}</div></div></div>`).join('');

/* bullets: before (plain) and after (tailored, as in the app's tour resume) */
const BUL=[['Built an open-source library for matching transactions.','Built an open-source library that matches millions of daily transactions and cut manual review time by roughly 80 percent.'],
  ['Built an internal tool for deployments.','Designed an internal deployment tool adopted by 12 teams, reducing release lead time from days to under an hour.'],
  ['Worked on the core ledger service.','Built and scaled the core ledger service handling billions in annual transaction volume with 99.98 percent uptime.'],
  ['Helped move services to an event-driven setup.','Led the migration to an event-driven architecture, cutting settlement latency from hours to minutes across the platform.']];

const SKL=[['Languages &amp; Tools:','Python, Go, JavaScript, TypeScript, SQL, Bash, Git, Docker, Kubernetes, Terraform',['C++','PyTorch','TensorFlow Lite','Java','Rust','gRPC','Linux']],
  ['Data &amp; Cloud:','AWS, GCP, PostgreSQL, Redis, Kafka, Airflow, Spark, Snowflake, BigQuery',['Vertex AI','Pub/Sub','Dataflow','dbt','Cassandra','Bigtable','Flink']],
  ['Practices:','REST &amp; gRPC API design, CI/CD, automated testing, observability, code review, agile delivery',['system design','on-call','A/B tests','SLOs']],
  ['Machine Learning:','model deployment, model evaluation, quantization, fine tuning, data processing',['on-device inference','ML infrastructure','debugging','distributed training','model serving']]];
$('td-skl').innerHTML=SKL.map(([h,b,x])=>`<div class="skl"><b>${h}</b> ${b}${x.map(w=>`<span class="add">, ${esc(w)}</span>`).join('')}</div>`).join('');
/* keep only the added words that fit on one line, so every line ends at the right margin */
let sklFit=false;
function fitSkl(){if(sklFit)return;sklFit=true;QA('#td-skl .skl').forEach(l=>{const was=l.classList.contains('full');l.classList.add('full');l.style.whiteSpace='nowrap';const adds=[...l.querySelectorAll('.add')];
  while(adds.length&&l.scrollWidth>l.clientWidth+1)adds.pop().remove();l.style.whiteSpace='';l.classList.toggle('full',was)})}
const FIELDS=[['First name','John','in'],['Last name','Doe','in'],['Email','john.doe@example.com','in'],['Phone','(000) 000-0000','in'],['Location (city)','Anytown, ST','in'],['LinkedIn profile','https://www.linkedin.com/in/johndoe','in'],['Resume','John Doe Resume.pdf','file'],['Authorized to work in the US','0','radio'],['Visa sponsorship','0','radio'],['At least 18','Yes','sel'],['How did you hear','Other','sel']];
const SCROLL={6:250,9:560};


const fit=$('td-fit'),vis=$('td-vis');
const phq=matchMedia('(max-width:900px)'),sec=root,pane=$('td-pane');
let phone=false,camX=0,cur=0;
const size=()=>{if(phone){const w=fit.clientWidth,s=w/651;fit.style.height=w+'px';vis.style.transform=`scale(${s}) translateX(${-camX}px)`}
  else{const s=fit.clientWidth/1444;vis.style.transform=`scale(${s})`;fit.style.height=(651*s)+'px'}};
/* phone only: the square view pans to where the action is (x in picture pixels, view is 651 wide) */
const cam=(x,instant)=>{camX=Math.max(0,Math.min(1444-651,x));vis.style.transition=instant?'none':'transform .9s cubic-bezier(.45,.05,.25,1)';size()};
const CAM=[[[0,500],[300,520],[2400,400],[3000,690],[4200,0],[5800,700]],
  [[0,0],[1700,560],[4950,60],[6000,793]],
  [[0,0],[350,620],[1400,540],[11000,0]],
  [[0,0],[300,520],[5900,0],[7900,560]]];
const ro=new ResizeObserver(size);ro.observe(fit);size();

const ptr=$('td-ptr');
const pos=(el,dx=.5,dy=.5)=>{const a=vis.getBoundingClientRect(),r=el.getBoundingClientRect(),s=a.width/1444;return[(r.left-a.left+r.width*dx)/s,(r.top-a.top+r.height*dy)/s]};
const move=(el,dx,dy)=>{const[x,y]=pos(el,dx,dy);ptr.style.transform=`translate(${x-4}px,${y-2}px)`};
const jump=(x,y)=>{ptr.style.transition='none';ptr.style.transform=`translate(${x}px,${y}px)`;void ptr.offsetWidth;ptr.style.transition=''};
const click=()=>{ptr.classList.remove('click');void ptr.offsetWidth;ptr.classList.add('click')};
const label=t=>{if(t){$('td-plbl').textContent=t;ptr.classList.add('lab')}else ptr.classList.remove('lab')};
const press=el=>{el.classList.add('press');timers.push(setTimeout(()=>el.classList.remove('press'),200))};
let run=0,timers=[];
const later=(ms,f)=>timers.push(setTimeout(f,ms));
const countTo=(el,to,ms)=>{const my=run,t0=performance.now();const f=t=>{if(run!==my)return;const p=Math.min(1,(t-t0)/ms);el.textContent=Math.round(to*(1-Math.pow(1-p,3))).toLocaleString('en-US');if(p<1)requestAnimationFrame(f)};requestAnimationFrame(f)};
const type=(el,txt,ms)=>{const my=run,t0=performance.now();const f=t=>{if(run!==my)return;const p=Math.min(1,(t-t0)/ms);el.textContent=txt.slice(0,Math.ceil(txt.length*p));if(p<1)requestAnimationFrame(f)};requestAnimationFrame(f)};
const fEl=i=>Q(`#td-s2 [data-f="${i}"]`);
const setField=(i,typed)=>{const [,v,k]=FIELDS[i],el=fEl(i);
  if(k==='in'){el.classList.remove('ph');typed?type(el,v,300):el.textContent=v}
  else if(k==='file')$('td-fname').textContent=v;
  else if(k==='radio')el.querySelectorAll('.rad').forEach((r,j)=>r.classList.toggle('on',String(j)===v));
  else{el.classList.remove('ph');el.textContent=v}};
const visaOn=()=>{$('td-c0').classList.add('show');QA('#td-c0 .fill').forEach(f=>f.style.width=f.dataset.w+'%')};

const RESET=[
 ()=>{$('td-menu').classList.remove('show');$('td-dd').classList.remove('open');$('td-bx').classList.remove('on');$('td-mi').classList.remove('hl');$('td-chip').classList.remove('show');$('td-clr').classList.remove('show');$('td-ddn').textContent='';$('td-cnt').textContent='1,126 of 1,307 roles';
   QA('#td-list .row').forEach(r=>r.classList.remove('gone'));$('td-gv').classList.remove('hl');$('td-c0').classList.remove('show','ping');
   QA('#td-c0 .fill').forEach(f=>f.style.width='0');$('td-n1').textContent='0';$('td-n2').textContent='0';label();jump(820,560)},
 ()=>{$('td-c1').classList.remove('show');QA('#td-c1 .step').forEach(s=>s.classList.remove('done'));$('td-addw').classList.remove('show');
   QA('#td-s1 [data-b]').forEach(li=>{li.textContent=BUL[li.dataset.b][0];li.classList.remove('hi')});QA('#td-skl .skl').forEach(l=>l.classList.remove('full'));QA('#td-skl .add').forEach(a=>a.classList.remove('hi'));label();jump(1200,560)},
 ()=>{$('td-c2').classList.remove('show');$('td-form').style.transform='';$('td-autob').textContent='Autofill this page';$('td-autob').classList.remove('busy');
   QA('#td-s2 .in,#td-s2 .file,#td-s2 .radios').forEach(f=>f.classList.remove('on'));
   FIELDS.forEach((f,i)=>{const el=fEl(i);if(f[2]==='in'){el.textContent=i===5?'https://www.linkedin.com/in/':'';el.classList.toggle('ph',i===5)}else if(f[2]==='sel'){el.textContent='Select...';el.classList.add('ph')}});
   $('td-fname').textContent='No file chosen';QA('#td-s2 .rad').forEach(r=>r.classList.remove('on'));$('td-why').classList.remove('on');
   $('td-pill').textContent='Filling';$('td-pill').classList.remove('turn');$('td-yt').classList.remove('show');$('td-ring').classList.remove('show');label();jump(1000,420)}];

const STEPS=[
 [[200,()=>{visaOn();countTo($('td-n1'),23197,1300);countTo($('td-n2'),1612,1300)}],[300,()=>move($('td-dd'),.5,.55)],[950,()=>{click();$('td-dd').classList.add('open');$('td-menu').classList.add('show')}],
  [1450,()=>move($('td-mi'),.3,.5)],[2050,()=>{click();$('td-mi').classList.add('hl');$('td-bx').classList.add('on')}],
  [2600,()=>{$('td-menu').classList.remove('show');$('td-dd').classList.remove('open');$('td-chip').classList.add('show');$('td-clr').classList.add('show');$('td-ddn').textContent=' (1)';$('td-cnt').textContent='1,099 of 1,307 roles';Q('#td-list .row[data-i="3"]').classList.add('gone')}],
  [3100,()=>move($('td-gv'),.55,.35)],[3750,()=>{click();$('td-gv').classList.add('hl');const c=$('td-c0');c.classList.remove('ping');void c.offsetWidth;c.classList.add('ping')}],
  [6000,()=>move($('td-tail'),.5,.55)],[6700,()=>{click();press($('td-tail'))}]],
 [[200,()=>$('td-c1').classList.add('show')],
  [700,()=>Q('#td-c1 .step[data-s="0"]').classList.add('done')],
  [1400,()=>Q('#td-c1 .step[data-s="1"]').classList.add('done')],
  ...BUL.map((b,i)=>[1900+i*750,()=>{const li=Q(`#td-s1 [data-b="${i}"]`);li.classList.add('hi');later(260,()=>{li.textContent=b[1]});later(1000,()=>li.classList.remove('hi'))}]),
  [4500,()=>{QA('#td-skl .skl').forEach(l=>l.classList.add('full'));QA('#td-skl .add').forEach(a=>a.classList.add('hi'));later(1100,()=>QA('#td-skl .add').forEach(a=>a.classList.remove('hi')))}],
  [4900,()=>Q('#td-c1 .step[data-s="2"]').classList.add('done')],
  [5400,()=>Q('#td-c1 .step[data-s="3"]').classList.add('done')],
  [5800,()=>$('td-addw').classList.add('show')],
  [6200,()=>move($('td-applyb'),.5,.55)],[6900,()=>{click();press($('td-applyb'))}]],
 [[200,()=>$('td-c2').classList.add('show')],
  [400,()=>move($('td-autob'),.5,.6)],[1050,()=>{click();press($('td-autob'));$('td-autob').textContent='Filling...';$('td-autob').classList.add('busy')}],
  ...FIELDS.map((f,i)=>{const t=1500+i*560+(i>=6?900:0)+(i>=9?900:0);return[t,()=>{
     if(SCROLL[i]!==undefined)$('td-form').style.transform=`translateY(-${SCROLL[i]}px)`;
     later(SCROLL[i]!==undefined?450:0,()=>{const el=fEl(i);label('Filling: '+f[0]);move(el,f[2]==='radio'?.06:.3,.6);
       later(380,()=>{QA('#td-s2 .in,#td-s2 .file,#td-s2 .radios').forEach(x=>x.classList.remove('on'));el.classList.add('on');setField(i,true)})})}]}),
  [10000,()=>{QA('#td-s2 .in,#td-s2 .file,#td-s2 .radios').forEach(x=>x.classList.remove('on'));$('td-why').classList.add('on');move($('td-why'),.2,.55);label('Only you can answer this');$('td-ring').classList.add('show');$('td-autob').textContent='Autofill this page';$('td-autob').classList.remove('busy');$('td-pill').textContent='Your turn';$('td-pill').classList.add('turn');$('td-yt').classList.add('show')}]]];
STEPS.push([[200,()=>$('td-c3').classList.add('show')],
  [450,()=>{move($('td-ivrole'),.25,.5);label('The role you are interviewing for')}],
  [1150,()=>{click();label();const r=$('td-ivrole');r.classList.add('on');r.classList.remove('ph');type(r,'Senior Staff Software Engineer, AI Edge',700)}],
  [2150,()=>{move($('td-ivjd'),.2,.3);label('Paste the job description')}],
  [2850,()=>{click();label();$('td-ivrole').classList.remove('on');$('td-ivjd').classList.add('on');ivJob()}],
  ...[0,1,2,3,4].map(k=>[3100+k*170,()=>Q(`#td-c3 .iq[data-q="${k}"]`).classList.add('seen')]),
  [4050,()=>{move($('td-ivatt'),.5,.55);label('Attach the resume you used')}],
  [4750,()=>{click();label();press($('td-ivatt'));$('td-ivjd').classList.remove('on');const f=$('td-ivfile');f.textContent='John Doe Resume.pdf';f.classList.add('got')}],
  [5250,()=>move($('td-ivgo'),.5,.55)],[5900,()=>{click();press($('td-ivgo'))}],
  ...[0,1,2,3,4].map(k=>[6200+k*320,()=>Q(`#td-c3 .iq[data-q="${k}"]`).classList.add('done')]),
  [7900,()=>ivReport(true)],
  [9400,()=>{move($('td-ivfix'),.35,.4);later(700,()=>$('td-ivfix').classList.add('hl'))}]]);
const IVJD="Senior Staff Software Engineer, AI Edge. Minimum qualifications: Bachelor's degree or equivalent practical experience. 8 years of experience designing, building, and operating large-scale distributed systems, with a focus on scalability, fault tolerance, and reliability. 7 years of experience leading technical project strategy, ML design and optimizing end-to-end Machine Learning. 5 years of experience with ML infrastructure. Preferred: experience with on-device Machine Learning, computer vision and Natural Language Processing.";
const ivReset=()=>{const r=$('td-ivrole'),j=$('td-ivjd');$('td-ivset').classList.remove('off');$('td-ivrep').classList.remove('on');
  r.textContent="Role you\u2019re interviewing for, e.g. Data Analyst";r.classList.add('ph');r.classList.remove('on');j.textContent='Paste the job description';j.classList.add('ph');j.classList.remove('on');
  $('td-ivfile').textContent='PDF, DOCX, or an image. Optional, it sharpens the questions.';$('td-ivfile').classList.remove('got');
  $('td-c3').classList.remove('show');$('td-ivwait').classList.remove('off');QA('#td-c3 .iq').forEach(q=>q.classList.remove('seen','done'));$('td-ivdone').classList.remove('show');
  ['td-iv0','td-iv1','td-iv2','td-iv3'].forEach(id=>$(id).textContent='0');QA('#td-ivrep .a2bar b').forEach(b=>b.style.width='0');$('td-ivfix').classList.remove('hl')};
const ivJob=()=>{const j=$('td-ivjd');j.textContent=IVJD;j.classList.remove('ph');$('td-ivwait').classList.add('off')};
const ivReport=(anim)=>{$('td-ivset').classList.add('off');$('td-ivrep').classList.add('on');$('td-ivdone').classList.add('show');
  [[0,78],[1,148],[2,2],[3,4]].forEach(([k,v])=>anim?countTo($('td-iv'+k),v,1200):$('td-iv'+k).textContent=String(v));
  QA('#td-ivrep .a2bar b').forEach(b=>b.style.width=b.dataset.w+'%')};
RESET.push(()=>{ivReset();label();jump(760,300)});
const DUR=[8400,8400,12800,11800];

function endState(i){
  if(i===0){$('td-chip').classList.add('show');$('td-clr').classList.add('show');$('td-ddn').textContent=' (1)';$('td-bx').classList.add('on');Q('#td-list .row[data-i="3"]').classList.add('gone');visaOn();$('td-n1').textContent='23,197';$('td-n2').textContent='1,612'}
  if(i===1){$('td-c1').classList.add('show');QA('#td-c1 .step').forEach(s=>s.classList.add('done'));$('td-addw').classList.add('show');QA('#td-s1 [data-b]').forEach(li=>li.textContent=BUL[li.dataset.b][1]);QA('#td-skl .skl').forEach(l=>l.classList.add('full'))}
  if(i===3){$('td-c3').classList.add('show');const r=$('td-ivrole');r.textContent='Senior Staff Software Engineer, AI Edge';r.classList.remove('ph');ivJob();QA('#td-c3 .iq').forEach(q=>q.classList.add('seen','done'));ivReport(false)}
  if(i===2){$('td-c2').classList.add('show');FIELDS.forEach((f,k)=>setField(k,false));$('td-form').style.transform='translateY(-560px)';$('td-pill').textContent='Your turn';$('td-pill').classList.add('turn');$('td-yt').classList.add('show')}
  ptr.style.opacity=0;
}
const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
function play(i){
  run++;timers.forEach(clearTimeout);timers=[];cur=i;
  if(phone){Q(`#td-tab${i}`).after(pane);cam(CAM[i][0][1],true)}
  QA('.tab').forEach((t,k)=>{t.classList.toggle('on',k===i);t.querySelector('.tx').setAttribute('aria-selected',String(k===i));const p=t.querySelector('.prog');p.style.transition='none';p.style.width='0'});
  QA('.scene').forEach((s,k)=>s.hidden=k!==i);
  if(i===1)fitSkl();
  RESET[i]();ptr.style.opacity=1;
  if(reduce){endState(i);return}
  const p=Q(`#td-tab${i} .prog`);void p.offsetWidth;p.style.transition=`width ${DUR[i]}ms linear`;p.style.width='100%';
  STEPS[i].forEach(([t,f])=>later(t,f));
  if(phone)CAM[i].slice(1).forEach(([t,x])=>later(t,()=>cam(x)));
  later(DUR[i]+300,()=>play(phone?i:(i+1)%STEPS.length));
}
QA('.tab').forEach((t,k)=>t.addEventListener('click',e=>{if(!e.target.closest('a')){started=true;io.disconnect();play(k)}}));
const setMode=()=>{phone=phq.matches;sec.classList.toggle('ph',phone);
  if(!phone){$('td-tabs').before(pane);camX=0;vis.style.transition='none'}size()};
setMode();phq.addEventListener('change',()=>{setMode();if(started)play(cur)});
let started=false;
// it plays once it is on screen and flat: scroll-fx.js tilts it open and sets data-flat (no data-flat: no tilt, play)
let seen=false;const go=()=>{if(!started&&seen&&pane.dataset.flat!=='0'){io.disconnect();started=true;play(0)}};
/* desktop scroll-up: tilting back pauses it where it is; flat again picks up the same tab, or the first one after the very top */
let paused=false,rewind=false;
const pause=()=>{if(!started||paused)return;paused=true;run++;timers.forEach(clearTimeout);timers=[];
  const p=Q(`#td-tab${cur} .prog`);if(p){const w=getComputedStyle(p).width;p.style.transition='none';p.style.width=w}};
addEventListener('td-tilt',pause);
addEventListener('td-top',()=>{if(started){pause();rewind=true}});
addEventListener('td-flat',()=>{if(started&&paused){paused=false;const k=rewind?0:cur;rewind=false;play(k)}});
const io=new IntersectionObserver(es=>{seen=es.some(e=>e.isIntersecting);go()},{threshold:.3});io.observe(fit);addEventListener('td-flat',go);

/* Watch the tour: Maud's narrated tour in a pop-up, with sound, captions and the player's own controls. */
const tourBtns=[...document.querySelectorAll('#td-tour,.nav-tour')],dlg=document.getElementById('td-dlg'),tv=document.getElementById('tvVideo');
if(tourBtns.length&&dlg&&dlg.showModal){
  const openTour=()=>{dlg.showModal();tv.currentTime=0;const p=tv.play();if(p&&p.catch)p.catch(()=>{})};
  tourBtns.forEach(b=>b.addEventListener('click',e=>{e.preventDefault();openTour()}));
  if(location.hash==='#tour'){history.replaceState(null,'',location.pathname+location.search);openTour()}  /* the header link from other pages */
  document.getElementById('td-dlg-x').addEventListener('click',()=>dlg.close());
  dlg.addEventListener('click',e=>{if(e.target===dlg)dlg.close()});
  dlg.addEventListener('close',()=>tv.pause());
}
})();
