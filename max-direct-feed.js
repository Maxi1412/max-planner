/* Private appointment delivery: ECDH P-256 + HKDF-SHA256 + AES-256-GCM.
   The existing device-only Mum sync key derives a separate private key.
   Only ephemeral public keys and authenticated ciphertext are published. */
(function(root){
  'use strict';
  const enc=new TextEncoder(), context='Max Planner direct feed v1';
  const domain='Max Planner direct feed private key v1';
  const order=BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
  const bytes=h=>Uint8Array.from(h.match(/.{2}/g),s=>parseInt(s,16));
  const b64=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(s.length/4)*4,'=')),c=>c.charCodeAt(0));
  const url64=a=>btoa(String.fromCharCode(...a)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  async function decrypt(envelope,hex,subtle=root.crypto.subtle){
    if(!/^[a-f0-9]{64}$/i.test(hex||'')||envelope?.version!==1||envelope.cipher!=='P256-HKDF-SHA256-AES-256-GCM'||
       !envelope.recipient||!['x','y'].every(k=>/^[A-Za-z0-9_-]{43}$/.test(envelope.recipient[k]||''))||
       !['ephemeral','salt','iv','ciphertext'].every(k=>typeof envelope[k]==='string')||envelope.ciphertext.length>5000000)
      throw new Error('Invalid encrypted personal feed');
    const master=await subtle.importKey('raw',bytes(hex),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const hash=new Uint8Array(await subtle.sign('HMAC',master,enc.encode(domain)));
    const hashHex=Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
    const scalar=(BigInt('0x'+hashHex)%(order-1n))+1n;
    const d=url64(bytes(scalar.toString(16).padStart(64,'0')));
    const local=await subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:envelope.recipient.x,y:envelope.recipient.y,d,ext:true},{name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
    const ephemeral=b64(envelope.ephemeral),salt=b64(envelope.salt),iv=b64(envelope.iv);
    if(ephemeral.length!==65||salt.length!==32||iv.length!==12)throw new Error('Invalid encryption parameters');
    const peer=await subtle.importKey('raw',ephemeral,{name:'ECDH',namedCurve:'P-256'},false,[]);
    const shared=await subtle.deriveBits({name:'ECDH',public:peer},local,256);
    const material=await subtle.importKey('raw',shared,'HKDF',false,['deriveKey']);
    const key=await subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt,info:enc.encode(context)},material,{name:'AES-GCM',length:256},false,['decrypt']);
    const plaintext=await subtle.decrypt({name:'AES-GCM',iv,additionalData:enc.encode(context)},key,b64(envelope.ciphertext));
    return JSON.parse(new TextDecoder().decode(plaintext));
  }
  if(typeof module!=='undefined'&&module.exports){module.exports={decrypt};return;}
  const KEY='mum-private-feed-key-v1';
  const URL='https://raw.githubusercontent.com/Maxi1412/max-planner/main/max-appointments.enc.json';
  let busy=false,lastCipher='';
  const getKey=()=>localStorage.getItem(KEY)||'';
  const isConfigured=()=>/^[a-f0-9]{64}$/i.test(getKey());
  const status=message=>{const el=document.getElementById('maxDirectFeedStatus');if(el)el.textContent=message;};
  async function refresh({force=false}={}){
    if(busy||document.visibilityState==='hidden'||!isConfigured())return;
    if(localStorage.getItem('max-direct-feed-paused-v1')==='true')return;
    busy=true;
    try{
      const response=await fetch(URL+'?r='+Date.now(),{cache:'no-store'});
      if(!response.ok)throw new Error('Encrypted feed unavailable');
      const encrypted=await response.json();
      if(!force&&encrypted.ciphertext===lastCipher)return;
      const snapshot=await decrypt(encrypted,getKey());
      if(!root.MaxPlannerDirectAppointments)throw new Error('Planner not ready');
      const summary=root.MaxPlannerDirectAppointments.apply(snapshot,{force});
      lastCipher=encrypted.ciphertext;
      status(summary.skippedStale?'Personal appointments: newer data already saved.':'Personal appointments: synced automatically · '+summary.total+' events');
      return summary;
    }catch(_){status('Personal appointments: private refresh unavailable; existing entries kept.');}
    finally{busy=false;}
  }
  function setup(){
    if(!isConfigured())return;
    const el=document.getElementById('maxDirectFeedStatus');
    if(el)el.textContent='Personal appointments: checking private sync…';
    refresh();
    setInterval(refresh,5*60*1000);
    window.addEventListener('focus',refresh);
    window.addEventListener('online',refresh);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refresh();});
  }
  root.MaxPlannerDirectFeed=Object.freeze({refresh,isConfigured});
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',setup,{once:true});else setup();
})(typeof window==='undefined'?globalThis:window);
