// TIZ V111 - sincroniza CT/OT aprobadas con la planilla madre TIZ 2026 Base de Datos.
(function(){
'use strict';

const VERSION='BASE-MADRE-SYNC-V122-AUTO-RETRY-20260923';
const BACKEND_URL='https://us-central1-tiz---app.cloudfunctions.net/sincronizarBaseMadreV120';
const SPREADSHEET_ID='1mOhuPKcMG8PO3QsY3g84WL4p3o43t4ilK8Jx1DHjF5M';
const SHEET='Base de datos';
const SHEET_SCOPE='https://www.googleapis.com/auth/spreadsheets';
const CACHE_KEY='tiz-master-sheet-oauth-v118';
const FIREBASE_CONFIG={apiKey:'AIzaSyBkTVxyE0Qd6SBTw5jf-hdn1aCP5Y9g42E',authDomain:'tiz---app.firebaseapp.com',projectId:'tiz---app',storageBucket:'tiz---app.firebasestorage.app',messagingSenderId:'52620104053',appId:'1:52620104053:web:d62bf8b7ca296581f1833c',measurementId:'G-EXPT46ZFJT'};
let authPromise=null, syncPromise=null;

const T=v=>String(v??'').trim();
const norm=v=>T(v).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
const base=v=>{const m=T(v).match(/\d{4,7}/);return m?String(Number(m[0])):''};
const N=v=>Number(v)||0;
const approved=v=>norm(v)==='aprobado'||norm(v)==='aprobada'||norm(v).startsWith('aprob');
const escSheetName=s=>"'"+String(s).replace(/'/g,"''")+"'";

function cachedToken(){
  try{
    const raw=sessionStorage.getItem(CACHE_KEY)||localStorage.getItem(CACHE_KEY)||'null';
    const x=JSON.parse(raw);
    if(!x?.token||!x?.ts)return'';
    if(Date.now()-Number(x.ts)>50*60*1000){sessionStorage.removeItem(CACHE_KEY);localStorage.removeItem(CACHE_KEY);return''}
    return x.token;
  }catch(_){return''}
}
function cacheToken(token,email){
  const value=JSON.stringify({token,ts:Date.now(),email:email||''});
  try{sessionStorage.setItem(CACHE_KEY,value)}catch(_){}
  try{localStorage.setItem(CACHE_KEY,value)}catch(_){}
}

async function authApi(){
  if(authPromise)return authPromise;
  authPromise=(async()=>{
    const [{getApps,initializeApp},{getAuth,GoogleAuthProvider,reauthenticateWithPopup}]=await Promise.all([
      import('https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js')
    ]);
    const apps=getApps(),app=apps.length?apps[0]:initializeApp(FIREBASE_CONFIG),auth=getAuth(app);
    if(typeof auth.authStateReady==='function')await auth.authStateReady();
    return{auth,GoogleAuthProvider,reauthenticateWithPopup};
  })();
  return authPromise;
}
async function validateToken(token){
  if(!token)return {ok:false,error:'No se obtuvo token de Google'};
  try{
    await sheetsFetch('/values/'+encodeURIComponent(escSheetName(SHEET)+'!A1:A2')+'?majorDimension=ROWS',token);
    return {ok:true,error:''};
  }catch(e){
    console.warn('[TIZ V115] token Sheets invalido o sin acceso',e);
    return {ok:false,error:e?.message||String(e)};
  }
}
async function getToken(interactive=true){
  const cached=cachedToken(),cachedCheck=cached?await validateToken(cached):{ok:false,error:''};
  if(cached&&cachedCheck.ok)return cached;
  if(cached){try{sessionStorage.removeItem(CACHE_KEY)}catch(_){}try{localStorage.removeItem(CACHE_KEY)}catch(_){}}
  if(!interactive)throw new Error(cachedCheck.error||'Falta autorizar Google Sheets');
  const {auth,GoogleAuthProvider,reauthenticateWithPopup}=await authApi(),u=auth.currentUser;
  if(!u)throw new Error('Sesion de Google no iniciada');
  const p=new GoogleAuthProvider();
  p.addScope(SHEET_SCOPE);
  p.setCustomParameters({login_hint:u.email||''});
  const result=await reauthenticateWithPopup(u,p),cred=GoogleAuthProvider.credentialFromResult(result),token=cred?.accessToken||'';
  if(!token)throw new Error('Google no entrego autorizacion para la planilla madre');
  const check=await validateToken(token);
  if(!check.ok)throw new Error(check.error||'Google Sheets rechazo el acceso a TIZ 2026 Base de Datos');
  cacheToken(token,result.user?.email||u.email||'');return token;
}

async function sheetsFetch(path,token,options={}){
  const r=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+SPREADSHEET_ID+path,{
    ...options,
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',...(options.headers||{})}
  });
  const d=await r.json().catch(()=>({}));
  if(!r.ok){const msg=d?.error?.message||'No se pudo actualizar TIZ 2026 Base de Datos';throw new Error('Google Sheets: '+msg)}
  return d;
}
function fmtDate(d=new Date()){
  return new Intl.DateTimeFormat('es-AR',{day:'2-digit',month:'2-digit',year:'2-digit'}).format(d);
}
function isoWeek(d=new Date()){
  const x=new Date(Date.UTC(d.getFullYear(),d.getMonth(),d.getDate()));
  const day=x.getUTCDay()||7;x.setUTCDate(x.getUTCDate()+4-day);
  const yearStart=new Date(Date.UTC(x.getUTCFullYear(),0,1));
  return Math.ceil((((x-yearStart)/86400000)+1)/7);
}
function totalBudget(p){
  if(Array.isArray(p?.items)&&p.items.length){
    const s=p.items.reduce((a,it)=>a+N(it?.precio||it?.unitario)*N(it?.cant||it?.cantidad||1),0);
    if(s>0)return s;
  }
  return N(p?.importe||p?.neto||p?.total);
}
function payloadFromBudget(p={}){
  const e=p.entregaLogistica||p.logistica||{},neto=totalBudget(p),ivaPct=N(p.ivaPct||p.iva||21)||21;
  return{
    ot:base(p.nro||p.nroPresupuesto||p.cotizacionBase),
    descripcion:T(p.desc||p.descripcion),
    contacto:T(e.contacto||e.retira||p.contacto),
    cliente:T(p.cliente),
    neto,
    bruto:Math.round(neto*(1+ivaPct/100)*100)/100,
    estado:'Pendiente'
  };
}
async function sheetLayout(token){
  const d=await sheetsFetch('/values/'+encodeURIComponent(escSheetName(SHEET)+'!A2:AL2'),token);
  if(!window.TIZBaseMadreLayoutV1)throw Error('Falta cargar el mapa de columnas de Base Madre');
  const core=window.TIZBaseMadreLayoutV1;
  return core.layout(d.values?.[0]||[],core.approvalNames);
}
async function findRow(ot,token,layout){
  if(!ot)return null;
  layout=layout||await sheetLayout(token);
  const col=window.TIZBaseMadreLayoutV1.column(layout.ot);
  const d=await sheetsFetch('/values/'+encodeURIComponent(escSheetName(SHEET)+'!'+col+'3:'+col),token);
  const matches=(d.values||[]).map((r,i)=>base(r?.[0])===base(ot)?i+3:0).filter(Boolean);
  if(matches.length>1)throw Error('La OT '+ot+' tiene varias filas en Base Madre. Revisá antes de sincronizar.');
  return matches[0]||null;
}
function dateIso(v){
  const s=T(v);if(!s)return'';
  if(/^\d{4}-\d{2}-\d{2}$/.test(s))return s;
  const m=s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);if(!m)return'';
  let y=Number(m[3]);if(y<100)y+=2000;
  return `${y}-${String(m[2]).padStart(2,'0')}-${String(m[1]).padStart(2,'0')}`;
}
function sheetDate(v){const s=dateIso(v);if(!s)return'';const [y,m,d]=s.split('-');return `${d}/${m}/${y}`}
function weekFromIso(v){const s=dateIso(v);if(!s)return'';const [y,m,d]=s.split('-').map(Number);return String(isoWeek(new Date(y,m-1,d)))}
function invoiceNumber(x={}){return T(x.numeroCompleto||x.nroFactura||x.numero||x.cbteNro)}
function invoiceList(o={}){
  const all=[...(Array.isArray(o.comprobantesArca)?o.comprobantesArca:[]),...(Array.isArray(o.facturasArca)?o.facturasArca:[]),...(Array.isArray(o.facturasManual)?o.facturasManual:[])];
  if(o.facturaArca)all.push(o.facturaArca);
  const seen=new Set();return all.filter(x=>{const k=invoiceNumber(x).replace(/\D/g,'');if(!k||seen.has(k))return false;seen.add(k);return true}).sort((a,b)=>dateIso(a.fecha).localeCompare(dateIso(b.fecha)));
}
function billingPayload(o={}){
  const invoices=invoiceList(o),payments=Array.isArray(o.cobros)?o.cobros:[],last=invoices[invoices.length-1]||{},lastPay=[...payments].sort((a,b)=>dateIso(a.fecha).localeCompare(dateIso(b.fecha))).pop()||{};
  const dueDates=invoices.map(x=>dateIso(x.fechaPrevistaCobro||x.fechaVencimientoPago)).filter(Boolean).sort();
  const due=dueDates[0]||dateIso(o.fechaPrevistaCobro||o.finanzas?.fechaPrevistaCobro);
  const numbers=invoices.map(invoiceNumber).filter(Boolean).join(' / ');
  const paid=payments.reduce((a,x)=>a+N(x.importe)+N(x.retenciones),0),invoiced=invoices.reduce((a,x)=>a+N(x.total||x.neto),0);
  const signature=[numbers||T(o.nrfc),last.fecha||o.ffc||'',due||'',payments.length,paid,o.cobranzaEstadoManual||'',o.estadoGestionFactCob||''].join('|');
  return{ot:base(o.ot||o.nroCotizacion||o.infoPresupuesto?.nro),fechaFactura:sheetDate(last.fecha||o.ffc),numeroFactura:numbers||T(o.nrfc),fechaProyectada:sheetDate(due),semanaProyectada:weekFromIso(due),semanaConfirmada:lastPay.fecha?weekFromIso(lastPay.fecha):'',paid,invoiced,cobrado:invoiced>0&&paid>=invoiced-.01,cobroParcial:paid>0,signature};
}
async function syncBilling(obraOrId,{interactive=true,silent=false,token=''}={}){
  const o=typeof obraOrId==='string'?(window.DB?.obras||[]).find(x=>x.id===obraOrId||base(x.ot)===base(obraOrId)):obraOrId;
  if(!o)throw new Error('No se encontró la OT para sincronizar Facturación/Cobranzas');
  const p=billingPayload(o);if(!p.ot)throw new Error('La OT no tiene número válido');
  token=token||await getToken(interactive);const layout=await sheetLayout(token),row=await findRow(p.ot,token,layout);if(!row)throw new Error('La OT '+p.ot+' no existe en Base de datos');
  const data=[];
  if(p.numeroFactura)data.push({range:escSheetName(SHEET)+'!R'+row+':S'+row,majorDimension:'ROWS',values:[[p.fechaFactura,p.numeroFactura]]});
  if(p.fechaProyectada)data.push({range:escSheetName(SHEET)+'!T'+row+':U'+row,majorDimension:'ROWS',values:[[p.fechaProyectada,p.semanaProyectada]]});
  if(p.semanaConfirmada)data.push({range:escSheetName(SHEET)+'!V'+row,majorDimension:'ROWS',values:[[p.semanaConfirmada]]});
  if(p.cobrado)data.push({range:escSheetName(SHEET)+'!'+window.TIZBaseMadreLayoutV1.column(layout.status)+row,majorDimension:'ROWS',values:[['Cobrado']]});
  else if(p.cobroParcial)data.push({range:escSheetName(SHEET)+'!'+window.TIZBaseMadreLayoutV1.column(layout.status)+row,majorDimension:'ROWS',values:[['Cobrado pendiente']]});
  if(!data.length)return{ok:true,row,skipped:true,payload:p};
  await sheetsFetch('/values:batchUpdate',token,{method:'POST',body:JSON.stringify({valueInputOption:'USER_ENTERED',data})});
  const actual=await readRow(row,token);
  if(p.numeroFactura&&T(actual[18])!==p.numeroFactura)throw new Error('La verificación de Nro FC falló en la fila '+row);
  const mark={baseMadreFactCobSyncAt:new Date().toISOString(),baseMadreFactCobSignature:p.signature,baseMadreRow:row,baseMadreFactCobSyncVersion:VERSION};
  if(o.id&&typeof window.updateDoc_==='function')try{await window.updateDoc_('obras',o.id,mark);Object.assign(o,mark)}catch(e){console.warn('[TIZ V117] No se pudo guardar marca de sincronización',e)}
  if(!silent)window.showToast?.('Facturación/Cobranzas de OT '+p.ot+' sincronizada con la planilla ✓');
  return{ok:true,row,payload:p,actual:{fechaFactura:actual[17],numeroFactura:actual[18],fechaProyectada:actual[19],semanaProyectada:actual[20],semanaConfirmada:actual[21],estado:actual[layout.status]}};
}
async function readRow(row,token){
  const range=encodeURIComponent(escSheetName(SHEET)+'!A'+row+':AD'+row);
  const d=await sheetsFetch('/values/'+range+'?valueRenderOption=UNFORMATTED_VALUE',token);
  return d.values?.[0]||[];
}
async function verifyRow(row,payload,token,layout){
  layout=layout||await sheetLayout(token);
  const values=await readRow(row,token);
  const ot=base(values[layout.ot]),cliente=norm(values[layout.cliente]),neto=N(values[layout.neto]),estado=norm(values[layout.status]);
  const errors=[];
  if(ot!==base(payload.ot))errors.push('OT distinta');
  if(cliente!==norm(payload.cliente))errors.push('cliente distinto');
  if(Math.abs(neto-N(payload.neto))>0.01)errors.push('neto distinto');
  if(!['pendiente','entregado','cobrado','cobrado pendiente'].includes(estado))errors.push('estado operativo inválido');
  if(errors.length)throw new Error('Base Madre escribió la fila '+row+' pero la verificación falló: '+errors.join(', '));
  return {ok:true,row,ot,cliente:values[layout.cliente],neto,estado:values[layout.status]};
}
async function updateExisting(row,payload,token,layout){
  layout=layout||await sheetLayout(token);
  const old=await readRow(row,token),fecha=T(old[layout.fecha])||fmtDate(),sem=T(old[layout.semana])||String(isoWeek());
  if(norm(old[layout.cliente])!==norm(payload.cliente))throw Error('El cliente de Base Madre no coincide con la OT');
  const data=window.TIZBaseMadreLayoutV1.approvalData(SHEET,row,payload,fecha,sem,layout);
  await sheetsFetch('/values:batchUpdate',token,{method:'POST',body:JSON.stringify({valueInputOption:'USER_ENTERED',data})});
  return row;
}
async function appendNew(payload,token,layout){
  layout=layout||await sheetLayout(token);
  const col=window.TIZBaseMadreLayoutV1.column(layout.ot);
  const lookup=await sheetsFetch('/values/'+encodeURIComponent(escSheetName(SHEET)+'!'+col+'3:'+col),token);
  const values=lookup.values||[];let row=3;
  for(let i=values.length-1;i>=0;i--)if(T(values[i]?.[0])){row=i+4;break}
  const core=window.TIZBaseMadreLayoutV1;
  row=await core.nextFreeRow(row,{
    getGrid:async()=>{
      const result=await sheetsFetch('?includeGridData=true&ranges='+encodeURIComponent(escSheetName(SHEET)+'!A3:A')+'&fields=sheets(properties(sheetId,title,gridProperties),data(startRow,rowMetadata(hiddenByUser)))',token);
      const sheet=result.sheets?.find(s=>s.properties.title===SHEET),properties=sheet?.properties;
      const hiddenRows=(sheet?.data||[]).flatMap(d=>(d.rowMetadata||[]).flatMap((r,i)=>r.hiddenByUser?[d.startRow+i+1]:[]));
      return {...properties?.gridProperties,sheetId:properties?.sheetId,hiddenRows};
    },
    readRows:async(first,last,count)=>{
      const result=await sheetsFetch('/values/'+encodeURIComponent(escSheetName(SHEET)+'!A'+first+':'+core.column(count-1)+last)+'?valueRenderOption=FORMULA',token);
      return result.values||[];
    },
    appendRows:async(sheetId,length)=>sheetsFetch(':batchUpdate',token,{method:'POST',body:JSON.stringify({requests:[{appendDimension:{sheetId,dimension:'ROWS',length}}]})})
  });
  const data=window.TIZBaseMadreLayoutV1.approvalData(SHEET,row,payload,fmtDate(),isoWeek(),layout);
  data.push({range:escSheetName(SHEET)+'!'+window.TIZBaseMadreLayoutV1.column(layout.status)+row,values:[[payload.estado]]});
  await sheetsFetch('/values:batchUpdate',token,{method:'POST',body:JSON.stringify({valueInputOption:'USER_ENTERED',data})});
  return row;
}
async function persistSync(p,row){
  const at=new Date().toISOString(),patch={baseMadreSyncAt:at,baseMadreRow:row||null,baseMadreSpreadsheetId:SPREADSHEET_ID,baseMadreSyncVersion:VERSION};
  if(p?.id&&typeof window.updateDoc_==='function'){
    try{await window.updateDoc_('presupuestos',p.id,patch);Object.assign(p,patch)}catch(e){console.warn('[TIZ V111] No se pudo guardar marca en presupuesto',e)}
  }
  const ot=base(p?.nro||p?.cotizacionBase),o=(window.DB?.obras||[]).find(x=>base(x?.ot||x?.nroCotizacion||x?.infoPresupuesto?.nro)===ot);
  if(o?.id&&typeof window.updateDoc_==='function'){
    try{await window.updateDoc_('obras',o.id,patch);Object.assign(o,patch)}catch(e){console.warn('[TIZ V111] No se pudo guardar marca en obra',e)}
  }
}
async function syncBudget(p,{interactive=true,silent=false,token=''}={}){
  if(!p||!approved(p.estado))return{ok:false,skipped:true,reason:'no aprobado'};
  const payload=payloadFromBudget(p);if(!payload.ot||!payload.cliente||payload.neto<=0)throw new Error('Faltan OT, cliente o importe para sincronizar la planilla madre');
  token=token||await getToken(interactive);
  const layout=await sheetLayout(token);
  const existing=await findRow(payload.ot,token,layout);
  const row=existing?await updateExisting(existing,payload,token,layout):await appendNew(payload,token,layout);
  const verified=await verifyRow(row,payload,token,layout);
  await persistSync(p,row);
  if(!silent)window.showToast?.('OT '+payload.ot+' sincronizada con TIZ 2026 Base de Datos ✓');
  return{ok:true,row,updated:!!existing,payload,verified};
}
async function syncBudgetBackend(p,{silent=false,exact=true}={}){
  if(!p||!approved(p.estado||p.status||p.estadoRevision))return{ok:false,skipped:true,reason:'no aprobado'};
  const ot=base(p.nro||p.nroPresupuesto||p.cotizacionBase);if(!ot)throw new Error('La OT no tiene número válido');
  const pending=p.baseMadrePrecioPendiente;
  const {auth}=await authApi(),user=auth.currentUser;if(!user)throw new Error('Sesión de TIZ no iniciada');
  const idToken=await user.getIdToken();
  const response=await fetch(BACKEND_URL,{method:'POST',headers:{Authorization:'Bearer '+idToken,'Content-Type':'application/json'},body:JSON.stringify({ot,...(exact&&p.id?{presupuestoId:p.id}:{})})});
  const result=await response.json().catch(()=>({}));if(!response.ok||!result.ok)throw new Error(result.error||'No se pudo sincronizar la Base Madre');
  if(exact&&Number.isFinite(p.importe)&&Math.round(result.payload?.neto*100)!==Math.round(p.importe*100)){
    throw new Error('El importe sincronizado no coincide con el presupuesto aprobado');
  }
  const mark={baseMadreSyncAt:result.syncedAt||new Date().toISOString(),baseMadreRow:result.row||null,baseMadreSpreadsheetId:SPREADSHEET_ID,baseMadreSyncVersion:'BACKEND-V120'};
  if(p.baseMadrePrecioPendiente===pending)Object.assign(p,mark,{baseMadrePrecioPendiente:null});
  if(!silent)window.showToast?.('OT '+ot+' sincronizada con TIZ 2026 Base de Datos ✓');
  return result;
}
async function syncBillingBackend(obraOrId,{silent=false}={}){
  const o=typeof obraOrId==='string'?(window.DB?.obras||[]).find(x=>x.id===obraOrId||base(x.ot)===base(obraOrId)):obraOrId;
  if(!o)throw new Error('No se encontró la OT para sincronizar Facturación/Cobranzas');
  const ot=base(o.ot||o.nroCotizacion||o.infoPresupuesto?.nro);if(!ot)throw new Error('La OT no tiene número válido');
  const {auth}=await authApi(),user=auth.currentUser;if(!user)throw new Error('Sesión de TIZ no iniciada');
  const idToken=await user.getIdToken();
  const response=await fetch(BACKEND_URL,{method:'POST',headers:{Authorization:'Bearer '+idToken,'Content-Type':'application/json'},body:JSON.stringify({mode:'billing',ot,obraId:o.id||''})});
  const result=await response.json().catch(()=>({}));if(!response.ok||!result.ok)throw new Error(result.error||'No se pudo sincronizar Facturación/Cobranzas');
  if(!silent)window.showToast?.('Facturación/Cobranzas de OT '+ot+' sincronizada ✓');return result;
}
window.sincronizarBaseMadreBackendV120=syncBudgetBackend;
window.sincronizarFacturacionBaseMadreTIZV117=syncBillingBackend;
window.leerFacturacionBaseMadreTIZV123=async function(){
  const {auth}=await authApi(),user=auth.currentUser;
  if(!user)throw new Error('Sesión de TIZ no iniciada');
  const response=await fetch(BACKEND_URL,{method:'POST',headers:{Authorization:'Bearer '+await user.getIdToken(),'Content-Type':'application/json'},body:JSON.stringify({mode:'read-billing'})});
  const result=await response.json().catch(()=>({}));
  if(!response.ok||!result.ok)throw new Error(result.error||'No se pudo leer la Base Madre');
  return result;
};
// Compatibilidad: cualquier módulo antiguo también usa el backend y no abre OAuth de Sheets.
window.sincronizarBaseMadreTIZV111=syncBudgetBackend;
let billingMonitorBusy=false;
let repairMonitorBusy=false;
const approvalRetryAt=new Map();
const billingRetryAt=new Map();
async function syncPendingBilling(){
  if(billingMonitorBusy)return;
  const pending=(window.DB?.obras||[]).find(o=>{const p=billingPayload(o);return (billingRetryAt.get(o.id)||0)<Date.now()&&p.numeroFactura&&p.signature!==T(o.baseMadreFactCobSignature)});
  if(!pending)return;billingMonitorBusy=true;
  try{await syncBillingBackend(pending,{silent:true});billingRetryAt.delete(pending.id)}catch(e){billingRetryAt.set(pending.id,Date.now()+300000);console.warn('[TIZ V121 monitor]',e)}finally{billingMonitorBusy=false}
}
setInterval(syncPendingBilling,5000);
function savedAfterSync(p, linkedWorks){
  const work=linkedWorks.get(p.obraId);
  return !!work && (work.presupuestoId||work.cotizacionId)===p.id &&
    !work.bajaObra?.activa && !work.archivado && norm(work.estado)!=='baja' && work.revisionOperativa!==false &&
    Date.parse(p.promovidoEn)>Date.parse(p.baseMadreSyncAt);
}
async function repairPendingApproved(){
  if(repairMonitorBusy||window.__tizPresupuestoGuardando)return;
  const works=new Map((window.DB?.obras||[]).map(work=>[work.id,work]));
  const p=(window.DB?.presupuestos||[])
    .filter(x=>approved(x?.estado||x?.status||x?.estadoRevision)&&
      (x.baseMadrePrecioPendiente||savedAfterSync(x,works)||(!x.baseMadreSyncAt&&!x.baseMadreRow))&&
      (approvalRetryAt.get(x.id)||0)<Date.now())
    .sort((a,b)=>T(b.baseMadrePrecioPendiente).localeCompare(T(a.baseMadrePrecioPendiente))||
      N(base(b.nro||b.cotizacionBase))-N(base(a.nro||a.cotizacionBase))||
      T(b.revision).localeCompare(T(a.revision),undefined,{numeric:true}))[0];
  if(!p)return;
  repairMonitorBusy=true;
  try{
    await syncBudgetBackend(p,{silent:true,exact:!!p.baseMadrePrecioPendiente||savedAfterSync(p,works)});
    approvalRetryAt.delete(p.id);
  }catch(e){
    approvalRetryAt.set(p.id,Date.now()+60000);
    console.warn('[TIZ reintento Base Madre]',e);
  }finally{repairMonitorBusy=false}
}
setInterval(repairPendingApproved,7000);
window.autorizarBaseMadreTIZV111=async function(){throw new Error('La Base Madre se sincroniza automáticamente desde Firebase')};
window.verificarBaseMadreTIZV116=async function(idOrNro){
  const key=base(idOrNro),p=(window.DB?.presupuestos||[]).find(x=>x.id===idOrNro)||(window.DB?.presupuestos||[]).filter(x=>base(x?.nro||x?.cotizacionBase)===key).sort((a,b)=>String(b?.revision||'').localeCompare(String(a?.revision||''),undefined,{numeric:true}))[0];
  if(!p)throw new Error('No se encontro la cotizacion');
  const token=await getToken(true),payload=payloadFromBudget(p),layout=await sheetLayout(token),row=await findRow(payload.ot,token,layout);
  if(!row)return{ok:false,row:null,reason:'no existe en Base Madre',payload};
  const values=await readRow(row,token);
  return{ok:true,row,payload,actual:{fecha:values[layout.fecha],semana:values[layout.semana],ot:values[layout.ot],descripcion:values[layout.descripcion],contacto:values[layout.contacto],cliente:values[layout.cliente],neto:values[layout.neto],bruto:values[layout.bruto],estado:values[layout.status]}};
};
window.repararBaseMadreAprobadaV111=async function(idOrNro){
  const key=base(idOrNro),p=(window.DB?.presupuestos||[]).find(x=>x.id===idOrNro)||(window.DB?.presupuestos||[]).filter(x=>base(x?.nro||x?.cotizacionBase)===key).sort((a,b)=>String(b?.revision||'').localeCompare(String(a?.revision||''),undefined,{numeric:true}))[0];
  if(!p)throw new Error('No se encontro la cotizacion');
  if(!approved(p.estado||p.status||p.estadoRevision))throw new Error('La cotizacion no esta aprobada');
  return syncBudgetBackend(p,{silent:false});
};

function currentBudgetFromForm(){
  const nro=T(document.getElementById('pp-nro')?.value),revision=T(document.getElementById('pp-revision')?.value||'1.1');
  const exact=(window.DB?.presupuestos||[]).find(p=>base(p.nro)===base(nro)&&T(p.revision||'1.1')===revision);
  return exact||(window.DB?.presupuestos||[]).find(p=>base(p.nro)===base(nro))||null;
}
function formSnapshot(){
  const items=Array.isArray(window.ppItems)?window.ppItems:[];
  return{
    id:window.editingId?.presupuesto||'',
    nro:T(document.getElementById('pp-nro')?.value),
    revision:T(document.getElementById('pp-revision')?.value||'1.1'),
    cliente:T(document.getElementById('pp-cliente')?.value),
    desc:T(document.getElementById('pp-desc')?.value),
    estado:T(document.getElementById('pp-estado')?.value),
    vendedor:T(document.getElementById('pp-vendedor')?.value),
    importe:items.reduce((a,it)=>a+N(it?.precio)*N(it?.cant||1),0),
    items:items.map(x=>({...x})),
    entregaLogistica:window.collectEntregaLogisticaPP?.()||{}
  };
}
function wrapSave(){
  const old=window.guardarPresupuestoCompleto;if(typeof old!=='function'||old.__baseMadreSyncV111)return;
  const wrapped=async function(){
    const snap=formSnapshot(),current=currentBudgetFromForm(),shouldSync=approved(snap.estado),needsSync=shouldSync&&(!current?.baseMadreSyncAt||!current?.baseMadreRow);
    let token='',authError=null;
    if(needsSync){
      try{token=await getToken(true)}
      catch(e){authError=e;console.warn('[TIZ V111.2] Aprobacion/sync sin autorizacion de planilla madre',e)}
    }
    const result=await old.apply(this,arguments);
    if(needsSync){
      const p=currentBudgetFromForm()||{...snap,id:window.editingId?.presupuesto||snap.id};
      Object.assign(p,{...snap,id:p.id||window.editingId?.presupuesto||snap.id,estado:'Aprobado'});
      if(token){
        try{await syncBudget(p,{interactive:false,silent:false,token})}
        catch(e){console.error('[TIZ V111] No se pudo sincronizar planilla madre',e);window.showToast?.('Presupuesto aprobado; quedó pendiente sincronizar la planilla madre: '+(e.message||e))}
      }else if(authError)window.showToast?.('Presupuesto aprobado; falta autorizar Google Sheets para actualizar la planilla madre');
    }
    return result;
  };
  wrapped.__baseMadreSyncV111=true;wrapped.__baseMadreSyncOriginal=old;window.guardarPresupuestoCompleto=wrapped;
}
function wrapEnsure(){
  const old=window.ensureObraFromPresupuestoV358;if(typeof old!=='function'||old.__baseMadreSyncV111)return;
  const wrapped=async function(presupuestoId,data){
    const r=await old.apply(this,arguments);
    if(approved(data?.estado||'Aprobado')){
      const p={...(data||{}),id:presupuestoId,estado:'Aprobado'};
      const token=cachedToken();
      if(token)syncBudget(p,{interactive:false,silent:true,token}).catch(e=>console.warn('[TIZ V111 ensure]',e));
    }
    return r;
  };
  wrapped.__baseMadreSyncV111=true;window.ensureObraFromPresupuestoV358=wrapped;
}

function budgetById(id){return (window.DB?.presupuestos||[]).find(p=>p.id===id)||null}
function wrapFirestoreWrites(){
  const oldUpdate=window.updateDoc_;
  if(typeof oldUpdate==='function'&&!oldUpdate.__baseMadreSyncV1111){
    const wrapped=async function(collection,id,data){
      if(collection!=='presupuestos'||!approved(data?.estado))return oldUpdate.apply(this,arguments);
      const prev=budgetById(id),wasApproved=approved(prev?.estado||prev?.status||prev?.estadoRevision);
      const needsSync=!wasApproved||!prev?.baseMadreSyncAt||!prev?.baseMadreRow;
      let token='';
      if(needsSync){try{token=await getToken(true)}catch(e){console.warn('[TIZ V111.2] No se pudo autorizar Sheets antes de sincronizar',e)}}
      const result=await oldUpdate.apply(this,arguments);
      const merged={...(prev||{}),...(data||{}),id,estado:data?.estado||prev?.estado||'Aprobado'};
      if(needsSync){
        if(token)syncBudget(merged,{interactive:false,silent:false,token}).catch(e=>{console.error('[TIZ V111.2 update]',e);window.showToast?.('Aprobado, pero no se pudo actualizar la planilla madre: '+(e.message||e))});
        else window.showToast?.('Aprobado; falta autorizar Google Sheets para cargar la planilla madre');
      }
      return result;
    };
    wrapped.__baseMadreSyncV1111=true;wrapped.__baseMadreSyncOriginal=oldUpdate;window.updateDoc_=wrapped;
  }
  const oldAdd=window.addDoc_;
  if(typeof oldAdd==='function'&&!oldAdd.__baseMadreSyncV1111){
    const wrapped=async function(collection,data){
      if(collection!=='presupuestos'||!approved(data?.estado))return oldAdd.apply(this,arguments);
      let token='';try{token=await getToken(true)}catch(e){console.warn('[TIZ V111.1] No se pudo autorizar Sheets antes de crear aprobada',e)}
      const result=await oldAdd.apply(this,arguments);
      const p={...(data||{}),id:result?.id||'',estado:data?.estado||'Aprobado'};
      if(token)syncBudget(p,{interactive:false,silent:false,token}).catch(e=>{console.error('[TIZ V111.1 add]',e);window.showToast?.('Aprobado, pero no se pudo actualizar la planilla madre: '+(e.message||e))});
      else window.showToast?.('Aprobado; falta autorizar Google Sheets para cargar la planilla madre');
      return result;
    };
    wrapped.__baseMadreSyncV1111=true;wrapped.__baseMadreSyncOriginal=oldAdd;window.addDoc_=wrapped;
  }
}
function install(){/* V112: sincronizacion disparada explicitamente por sectorizacionV35 al guardar. */}
window.__TIZ_BASE_MADRE_SYNC_V111={version:VERSION,spreadsheetId:SPREADSHEET_ID,sheet:SHEET,syncBudget,syncBudgetBackend,payloadFromBudget};
})();

