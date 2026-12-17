(() => {
  'use strict';
  const studio = !!document.getElementById('stage');
  const recipient = 'ywu3@lbl.gov';
  const discussion = new URL('comments.json', document.currentScript.src);
  const dialog = document.createElement('dialog');
  dialog.id='feedbackBox';
  dialog.setAttribute('aria-labelledby','feedbackTitle');
  dialog.innerHTML=`
    <div class="fbHeading"><h2 id="feedbackTitle">Comments</h2><button id="fbClose">Close</button></div>
    <div class="fbTabs"><button id="fbWrite" aria-pressed="true">Add comment</button><button id="fbBrowse" aria-pressed="false">Public comments</button></div>
    <div id="fbEditor">
      <p id="fbContext"></p>
      <label for="fbText">What would you change or add?</label>
      <textarea id="fbText" rows="5" maxlength="1200" placeholder="Describe your suggestion and why it matters."></textarea>
      <div class="fbRow"><small id="fbStatus" role="status"></small><button id="fbClear">Clear draft</button></div>
      <p class="fbInfo">This opens an email to <strong>${recipient}</strong>. Press <strong>Send</strong> in your mail app. After review, the comment and context above may appear publicly. Leave names, contact details and sensitive information out of your comment.</p>
      <div class="fbRow"><button class="fbPrimary" id="fbMail">Open email draft</button><button id="fbCopy">Copy email</button></div>
      <p id="fbResult" role="status"></p>
      <div id="fbManual" hidden><label for="fbCopyText">Copy into your email app</label><textarea id="fbCopyText" readonly rows="6"></textarea></div>
    </div>
    <div id="fbReader" hidden>
      <div class="fbRow"><label for="fbFilter">Show comments for</label><select id="fbFilter"><option>All topics</option><option>Hess Creek</option><option>Coldfoot</option><option>Tok</option><option>Data layers</option><option>Portal</option></select></div>
      <div id="fbFeed" aria-live="polite"></div>
    </div>`;
  document.body.append(dialog);
  const get=id=>dialog.querySelector('#fb'+id);
  const input=get('Text');
  const id=()=>Array.from(crypto.getRandomValues(new Uint8Array(6)),b=>b.toString(16).padStart(2,'0')).join('').toUpperCase();
  let topic, note, key, token, items=[];
  function context(where){
    if(where==='portal')return ['Portal','NGEE 2 Alaska · General feedback'];
    if(where==='map'){
      const name=current?.map?.title || document.querySelector('#layer option:checked')?.textContent || 'Map';
      return ['Data layers',[name,document.querySelector('#view option:checked')?.textContent,pin?coordinates(pin):''].filter(Boolean).join(' · ')];
    }
    const k=view==='candidate'?regionKey:'hess',p=plotOf(k),[lon,lat]=geoAt(k,p.e,p.n);
    const place=lat.toFixed(5)+'° N, '+Math.abs(lon).toFixed(5)+'° W · bearing '+p.b+'°';
    const what=view==='candidate'?(regionFocus?'Footprint':'Landscape'):design.mode+' · '+(document.getElementById(view)?.textContent.trim()||view);
    const selected=chosen();
    const item=selected && (['detail','geo','remote','access','flux'].includes(view)||(['site','plan'].includes(view)&&!initialScreen&&tab==='single'))?
      C[selected.k].name+' #'+selected.id+' · plot X '+selected.x+' m, Y '+selected.n+' m':'';
    return [siteNames[k],[what,place,item].filter(Boolean).join(' · ')];
  }
  function letter(){
    const subject='NGEE2 feedback ['+token+']';
    const body=['BEGIN NGEE2 '+token,topic,note,'BEGIN COMMENT',input.value.trim(),'END NGEE2 '+token].join('\r\n');
    return {subject,body,href:'mailto:'+recipient+'?subject='+encodeURIComponent(subject)+'&body='+encodeURIComponent(body)};
  }
  function update(save){
    const empty=!input.value.trim();
    let status='Draft stays in this browser';
    try{
      if(save){
        if(input.value) localStorage.setItem(key,JSON.stringify({text:input.value,token}));
        else localStorage.removeItem(key);
      }
    }catch{status='Local storage unavailable. Copy before closing.'}
    get('Status').textContent=empty?'Up to 1,200 characters':status+' · '+input.value.length+'/1200';
    get('Manual').hidden=true;
    get('Clear').disabled=!input.value;
    const reserved=/BEGIN NGEE2|END NGEE2|BEGIN COMMENT|@/i.test(input.value);
    const long=letter().href.length>1900;
    get('Mail').disabled=empty||reserved||long;
    get('Copy').disabled=empty||reserved;
    get('Result').textContent=reserved?'Remove email addresses, @ signs or reserved markers.':long?'For a longer message, use Copy email and paste it into your mail app.':'';
  }
  function editor(write){
    get('Editor').hidden=!write;get('Reader').hidden=write;
    get('Write').setAttribute('aria-pressed',String(write));get('Browse').setAttribute('aria-pressed',String(!write));
    if(!write) load();
  }
  function show(where){
    [topic,note]=context(where);
    note=note.replace(/\s+/g,' ').slice(0,350);
    key='ngee2-feedback-v1:'+topic+':'+note;
    token=id();input.value='';
    try{
      const d=JSON.parse(localStorage.getItem(key));
      if(d && typeof d.text==='string' && /^[A-F0-9]{12}$/.test(d.token)){input.value=d.text.slice(0,1200);token=d.token}
    }catch{}
    get('Context').textContent=topic+' · '+note;
    get('Filter').value='All topics';update(false);editor(true);dialog.showModal();dialog.scrollTop=0;
  }
  function renderList(){
    const filter=get('Filter').value, feed=get('Feed');
    feed.replaceChildren();
    for(const item of items){
      if(filter!=='All topics' && item.topic!==filter)continue;
      const row=document.createElement('article');
      for(const [tag,text] of [['strong',item.topic+' · '+item.published],['small',item.context],['p',item.comment]]){
        const el=document.createElement(tag);el.textContent=text;row.append(el);
      }
      feed.append(row);
    }
    if(!feed.childElementCount) feed.textContent='No approved comments yet for this selection.';
  }
  async function load(){
    get('Feed').textContent='Loading comments…';get('Filter').disabled=true;
    try{
      const r=await fetch(discussion,{cache:'no-store'});
      if(!r.ok)throw Error();
      items=(await r.json()).slice().reverse();
      renderList();get('Filter').disabled=false;
    }catch{get('Feed').textContent='Comments could not be loaded. Reopen Public comments to try again.'}
  }
  get('Close').onclick=()=>dialog.close();
  get('Filter').onchange=renderList;
  get('Browse').onclick=()=>editor(false);
  get('Write').onclick=()=>editor(true);
  input.oninput=()=>update(true);
  get('Clear').onclick=()=>{input.value='';token=id();update(true);input.focus()};
  get('Mail').onclick=()=>{
    get('Result').textContent='Send the message from your email app. If it did not open, use Copy email. Clear the draft after sending.';
    location.href=letter().href;
  };
  get('Copy').onclick=async()=>{
    const {subject,body}=letter();
    const text='To: '+recipient+'\nSubject: '+subject+'\n\n'+body;
    get('Manual').hidden=false;get('CopyText').value=text;
    try{await navigator.clipboard.writeText(text);get('Result').textContent='Copied. Use the address and subject shown, then send the message with the markers intact.'}
    catch{get('CopyText').select();get('Result').textContent='Copy the address, subject and message below, including the markers.'}
  };
  for(const button of document.querySelectorAll('[data-feedback]'))button.onclick=()=>show(button.dataset.feedback);
})();