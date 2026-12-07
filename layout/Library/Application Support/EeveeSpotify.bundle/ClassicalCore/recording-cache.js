// Large album fingerprints belong in IndexedDB, not Spotify's small localStorage.
(function(root){
 'use strict';
 if (root.SpotifyClassicalRecordingCache && typeof module === "undefined") return;
 function create(owner=root){
  let opening=null;const memory=new Map();
  function open(){
   if(!owner.indexedDB)return Promise.resolve(null);
   opening ||= new Promise((resolve,reject)=>{const r=owner.indexedDB.open('spotifyClassical.recordings',1);
    r.onupgradeneeded=()=>r.result.createObjectStore('entries',{keyPath:'key'}).createIndex('at','at');
    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(Error('recording-cache-unavailable'));r.onblocked=()=>reject(Error('recording-cache-blocked'));
   }).catch(()=>null);return opening;
  }
  async function read(key){
   if(memory.has(key))return memory.get(key);
   const db=await open();if(!db)return null;
   return new Promise(resolve=>{try{const tx=db.transaction('entries','readonly'),r=tx.objectStore('entries').get(key);r.onsuccess=()=>resolve(r.result||null);r.onerror=()=>resolve(null);}catch(_){resolve(null);}});
  }
  async function put(key,value,at=Date.now()){
   const entry={key,value,at};memory.set(key,entry);while(memory.size>160)memory.delete(memory.keys().next().value);
   const db=await open();if(!db)return false;
   return new Promise(resolve=>{try{const tx=db.transaction('entries','readwrite');tx.objectStore('entries').put(entry);tx.oncomplete=()=>resolve(true);tx.onerror=()=>resolve(false);tx.onabort=()=>resolve(false);}catch(_){resolve(false);}});
  }
  return {read,put};
 }
 const api={create};root.SpotifyClassicalRecordingCache=api;if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof globalThis==='undefined'?this:globalThis);
